// The session-length reminder behind the Stop hook and the plan-approval offer: what continuing a Claude Code session
// costs against a fresh one started from a handoff brief, read from its transcript, and what the hooks tell the agent
// once config.json `session.handoff` says it is time. docs/handoff.md describes the cost model and its constants.
// Both texts follow the route the session goes on by after its handoff, `session.handoff.continue` as the host can do it
// (continuation); with `none` they are what they were before the routes existed.

import path from 'node:path';

import { SESSION_ID } from './handoff-markers.mjs';
import { continueRoutes } from './hosts/index.mjs';
import { CACHE_READ_MULT, CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, priceFor } from './model-prices.mjs';
import { hookCountsFolder } from './project.mjs';
import { RESUME_TOKENS } from './resume-tokens.mjs';
import { aggregateUsage } from './transcript.mjs';

// B, the tokens a fresh session reads to resume from a brief, is per project: lib/resume-tokens.mjs resolvedHandoff sets
// `handoff.resumeTokens`, and RESUME_TOKENS is the value when nothing set it.
export { RESUME_TOKENS };
// H: the calls the long session spends writing the brief, from the measured quartiles.
export const BRIEF_CALLS = 8;
// The brief's output, in tokens, and what an output token costs in input tokens.
const BRIEF_OUTPUT_TOKENS = 3_000;
const OUTPUT_MULT = 5;

const contextOf = (usage = {}) =>
  (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
const oneHourOf = (usage) => usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;

// The Stop hook's marker of the session `sessionId`, `aidrian-session-length-<session id>` in the hooks' counts folder,
// or null when the id fails SESSION_ID or no counts folder resolves: the hook and `aidrian session snapshot` both build
// the path here. hook-stop.mjs reads and writes it as this user's own file (fs.mjs readOwnText, writeOwnText), and
// hook-session-end.mjs removes it.
export function stopMarkerPath(sessionId, { env = process.env } = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  try {
    return path.join(hookCountsFolder(env), `aidrian-session-length-${sessionId}`);
  } catch {
    return null;
  }
}
// The same path under the name the project-run guards use.
export const sessionLengthMarker = stopMarkerPath;

// The file beside the marker that holds the figure the Stop hook last priced, for a display alone (shownStatus):
// `aidrian-session-length-<session id>.shown`, or null where stopMarkerPath gives none. hook-stop.mjs writes it on a host
// that sends samples and never rewrites the marker for it, so a display write cannot undo a decision another Stop
// recorded; `aidrian session snapshot` reads it, and hook-session-end.mjs removes it with the marker.
export function shownPath(sessionId, options) {
  const marker = stopMarkerPath(sessionId, options);
  return marker === null ? null : `${marker}.shown`;
}

// The fold sessionUsage reads a transcript with, and the usage cache (lib/session-usage-cache.mjs) keeps between reads:
// { requests, compactions }. `requests` is aggregateUsage's Map of each request's { model, usage } in first-seen order,
// keyed by its id, or by a Symbol for a line with no id; `compactions` counts the compact_boundary entries.
export const newUsageFold = () => ({ requests: new Map(), compactions: 0 });

// Folds the whole lines of `text` into `fold`, and returns it. Text split at a line feed folds as the whole would.
export function foldUsage(fold, text) {
  aggregateUsage(text, { firstTs: null, lastTs: null, requests: fold.requests, tools: new Map(), effort: null, efforts: new Set() }, false);
  for (const line of text.split('\n')) {
    if (!line.includes('compact_boundary')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'system' && entry.subtype === 'compact_boundary') {
        fold.compactions += 1;
        fold.boundary = boundaryID(entry.boundary) ? entry.boundary : null;
      }
    } catch {
      // A line that is not JSON is no compaction.
    }
  }
  return fold;
}

// The usage numbers of one request the fold reads, flat, as the usage cache stores them.
export const USAGE_FIELDS = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'ephemeral_1h_input_tokens'];
export const storedUsage = (usage) => ({
  input_tokens: usage.input_tokens ?? 0,
  cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
  cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
  ephemeral_1h_input_tokens: oneHourOf(usage),
});
// A stored request's usage as the fold reads it: storedUsage's inverse on every number the fold reads.
export const usageFromStored = (stored) => ({
  input_tokens: stored.input_tokens,
  cache_read_input_tokens: stored.cache_read_input_tokens,
  cache_creation_input_tokens: stored.cache_creation_input_tokens,
  cache_creation: { ephemeral_1h_input_tokens: stored.ephemeral_1h_input_tokens },
});

// What the cost model reads from a fold: { calls, first, last, model, oneHourCache, compactions }.
// `first` and `last` are the context of the first and the last model call; `model` is the last call's model;
// `oneHourCache` is whether any call wrote 1-hour cache; `compactions` counts the compact_boundary entries.
export function foldedUsage({ requests: byKey, compactions }) {
  const requests = [...byKey.values()];
  return {
    calls: requests.length,
    first: contextOf(requests[0]?.usage),
    last: contextOf(requests.at(-1)?.usage),
    model: requests.at(-1)?.model ?? null,
    oneHourCache: requests.some(({ usage }) => oneHourOf(usage) > 0),
    compactions,
  };
}

// foldedUsage of a main-session transcript's text.
export const sessionUsage = (text) => foldedUsage(foldUsage(newUsageFold(), text));

// The cost of continuing against handing off, in input tokens of the last call's model: { ratio, breakEven }.
// `ratio` is r = C / (W + B), what each call here costs against one in a fresh session; 0 with no calls.
// `breakEven` is N, about how many calls the work left must take before a handoff pays back, or null when C ≤ W + B.
// `briefCalls` is H; 0 leaves out the calls that write the brief. `resumeTokens` is B, RESUME_TOKENS when null or unset,
// as in a `session.handoff` no resolvedHandoff resolved.
export function handoffCost({ calls, first, last, model, oneHourCache }, { briefCalls = BRIEF_CALLS, resumeTokens = null } = {}) {
  if (!calls) return { ratio: 0, breakEven: null };
  const fresh = first + (resumeTokens ?? RESUME_TOKENS);
  const ratio = last / fresh;
  if (last <= fresh) return { ratio, breakEven: null };
  const read = priceFor(model)?.cacheRead ?? CACHE_READ_MULT;
  const write = oneHourCache ? CACHE_WRITE_1H_MULT : CACHE_WRITE_5M_MULT;
  const cost = write * fresh + OUTPUT_MULT * BRIEF_OUTPUT_TOKENS + briefCalls * read * last;
  return { ratio, breakEven: cost / (read * (last - fresh)) };
}

// The ratio at which the cost trigger fires next: costRatio while it has not fired since the last reset (`lastRatio` 0),
// then, in `ask` mode, twice the ratio of its last firing, and never below costRatio, which config.json may raise
// mid-session. Anchored on the ratio the session actually reached, so a session that keeps going is asked a few times at
// most, and a jump far past costRatio comes back at twice where it landed.
// In `auto` mode a skipped firing costs the Human nothing, so the reminder comes back a step above its last firing, not
// at double: the step is costRatio − 1, at least 1, so 2, 3, 4 by default. A step of 1 is one more fresh session's worth
// of context, about 74,000 more tokens at a 30,000-token baseline, so even a costRatio of 1.1 does not fire at nearly
// every stop.
export const nextRatio = (costRatio, lastRatio, mode = 'ask') => {
  if (!(lastRatio > 0)) return costRatio;
  const next = mode === 'auto' ? lastRatio + Math.max(costRatio - 1, 1) : 2 * lastRatio;
  return Math.max(costRatio, next);
};

// The context at which the token ceiling fires after `fired` firings; 0 is off.
export const tokenCeiling = (maxTokens, fired) => maxTokens * 2 ** fired;

// The ceiling's firing count after a firing at `value`: past every doubling `value` reached, so a context that jumped
// two of them in one turn is not reminded again at the next turn's end. Computed, not counted step by step; the guard
// only corrects the rounding of the logarithm, so it runs at most a few times.
function passed(value, fired, estimate, at) {
  let next = Math.max(fired + 1, estimate);
  while (value >= at(next)) next += 1;
  return next;
}
const tokensPassed = (context, maxTokens, fired) =>
  passed(context, fired, Math.floor(Math.log2(context / maxTokens)) + 1, (n) => tokenCeiling(maxTokens, n));

// What a marker holds: { lastRatio, tokens, compactions }, the cost ratio at the last cost firing (0 for none), the
// ceiling's firing count, and the compactions seen. No marker is none. A marker older versions wrote reads as follows.
// A mode word or one count is one firing of each trigger, the cost one at `costRatio`, at the session's current
// `compactions`. A JSON marker from v0.28.0 to v0.47.0 keeps its own `tokens` and `compactions`, and its `ratio`
// count reads as a cost firing at `costRatio` when above 0, or as no cost firing at 0. So an old marker that recorded a
// cost firing brings the cost reminder back at the next firing after costRatio in the current mode (nextRatio): twice
// costRatio in `ask`, a step above it in `auto`.
export function readMarker(text, compactions, costRatio) {
  if (text === null || text === undefined) return { lastRatio: 0, tokens: 0, compactions: 0 };
  let marker;
  try {
    marker = JSON.parse(text);
  } catch {
    marker = null;
  }
  if (marker === null || typeof marker !== 'object' || Array.isArray(marker)) return { lastRatio: costRatio, tokens: 1, compactions };
  const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0);
  const { lastRatio } = marker;
  const last = Number.isFinite(lastRatio) && lastRatio > 0 ? lastRatio : count(marker.ratio) > 0 ? costRatio : 0;
  const counts = { lastRatio: last, tokens: count(marker.tokens), compactions: count(marker.compactions) };
  // An opaque ID gives no ordinal. Learn the first history count without inferring a reset.
  if (marker.boundary === null || boundaryID(marker.boundary)) {
    counts.boundary = marker.boundary;
    if (marker.compactions === undefined) counts.compactions = null;
  }
  return counts;
}

const round = (value) => String(Number(value.toFixed(2)));
const kTokens = (tokens) => `${Math.round(tokens / 1000)}k tokens of context`;
const costLine = ({ ratio, breakEven }) =>
  `each call costs ${ratio.toFixed(1)} times what it would in a fresh session started from a handoff brief, ` +
  `and a handoff pays back after about ${Math.round(breakEven)} more model calls, an estimate`;

// Whether the plan offer's threshold holds: { byCost, byTokens }. Halfway from a fresh session's 1 to costRatio,
// r ≥ 1 + (costRatio − 1) / 2, with a break-even, or half of maxTokens when the ceiling is set. `cost` is handoffCost's.
function offerReached(handoff, usage, cost) {
  return {
    byCost: cost.breakEven !== null && cost.ratio >= 1 + (handoff.costRatio - 1) / 2,
    byTokens: handoff.maxTokens > 0 && usage.last >= Math.ceil(handoff.maxTokens / 2),
  };
}

// The one trigger decision the Stop hook and any reader share, from sessionUsage's `usage`, config.json
// `session.handoff` as resolvedHandoff gives it, with the project's B in `resumeTokens`, and the marker's text or null:
// { ratio, breakEven, level, nextRatio, context, ceiling, byCost, byTokens, counts }. `counts` is the marker after the compaction reset: a compaction since the marker resets both
// triggers. `byCost` and `byTokens` say whether each trigger fires on its own; `nextRatio` is the ratio the cost trigger
// fires at, `ceiling` the context the token one fires at, or null when it is off. It reads `mode` only for the step of
// nextRatio, as the Stop hook does, so `off` is the caller's to honour. `level` names the first that holds of:
// - `ceiling`: the token trigger fires; `due`: the cost trigger fires.
// - `reminded`: the marker records a firing, and the trigger that fired still holds at its first threshold, the ratio at
//   or past costRatio with a break-even, or the context at or past maxTokens.
// - `offer`: the plan offer's threshold holds; `quiet`: none does.
export function handoffStatus(usage, handoff, markerText) {
  return statusFromCounts(usage, handoff, readMarker(markerText, usage.compactions, handoff.costRatio));
}

function statusFromCounts(usage, handoff, counts) {
  const changed = usage.boundary && counts.boundary && usage.boundary !== counts.boundary;
  if (changed || (counts.compactions !== null && usage.compactions > counts.compactions)) {
    counts = { lastRatio: 0, tokens: 0, compactions: usage.compactions };
  } else if (counts.compactions === null) counts = { ...counts, compactions: usage.compactions };
  if (usage.boundary && counts.boundary !== usage.boundary) counts = { ...counts, boundary: usage.boundary };
  const cost = handoffCost(usage, { resumeTokens: handoff.resumeTokens });
  const next = nextRatio(handoff.costRatio, counts.lastRatio, handoff.mode);
  const ceiling = handoff.maxTokens > 0 ? tokenCeiling(handoff.maxTokens, counts.tokens) : null;
  const byCost = cost.breakEven !== null && cost.ratio >= next;
  const byTokens = ceiling !== null && usage.last >= ceiling;
  const held = (counts.lastRatio > 0 && cost.breakEven !== null && cost.ratio >= handoff.costRatio) ||
    (counts.tokens > 0 && handoff.maxTokens > 0 && usage.last >= handoff.maxTokens);
  const offer = offerReached(handoff, usage, cost);
  const level = [[byTokens, 'ceiling'], [byCost, 'due'], [held, 'reminded'], [offer.byCost || offer.byTokens, 'offer']]
    .find(([holds]) => holds)?.[1] ?? 'quiet';
  return { ...cost, level, nextRatio: next, context: usage.last, ceiling, byCost, byTokens, counts };
}

// What the Stop hook does, or null: { reason, marker }. `handoff` is config.json `session.handoff`, `markerText` the
// marker's text or null; handoffStatus decides whether a trigger fires. A firing changes only what the trigger that fired
// holds: the cost one records its ratio, the ceiling raises its count past every doubling it reached. `continuation` is
// the hooks' { route, how, capped }: at the chain cap the firing is recorded with a null `reason`, so the hook sends no
// turn back to ask for a handoff the gate would not continue, and the reminder backs off as after a skipped firing.
export function stopReminder(text, handoff, markerText, continuation = {}, reconcileSamples = false) {
  const fold = foldUsage(newUsageFold(), text);
  return foldedReminder(fold, handoff, markerText, continuation, reconcileSamples);
}

// Both text and uncached file callers use this calculation, including the boundary reconciliation.
export function foldedReminder(fold, handoff, markerText, continuation = {}, reconcileSamples = false) {
  const usage = { ...foldedUsage(fold), boundary: fold.boundary };
  if (!usage.calls) return null;
  const previous = readMarker(markerText, usage.compactions, handoff.costRatio);
  const status = statusFromCounts(usage, handoff, previous);
  const { ratio, breakEven, byCost, byTokens } = status;
  let { counts } = status;
  // On a host that also sends samples, a whole read is the one source of the first call's context a sample is priced by
  // (sampleReminder), so it is saved whenever the saved one differs, firing or not. A sample never writes it.
  const saved = reconcileSamples ? savedFirst(markerText) : null;
  // A first call measured at 0 is a value, as handoffCost prices it; only a missing one is null.
  const first = reconcileSamples && usage.first !== saved ? usage.first : null;
  const reconciled = reconcileSamples && markerText && previous !== counts;
  if (reconcileSamples && (first ?? saved) !== null) counts = { ...counts, first: first ?? saved };
  if (!byCost && !byTokens) {
    if (reconciled || first !== null) return { marker: counts, reason: null };
    return null;
  }
  const marker = {
    ...counts,
    lastRatio: byCost ? ratio : counts.lastRatio,
    tokens: byTokens ? tokensPassed(usage.last, handoff.maxTokens, counts.tokens) : counts.tokens,
    compactions: usage.compactions,
  };
  const cost = byCost ? { ratio, breakEven } : null;
  const tokens = byTokens ? usage.last : null;
  return reminder(handoff, marker, tokens, cost, continuation, counts.lastRatio > 0 || counts.tokens > 0);
}

// An opaque boundary identifies the most recent completed compaction, never its ordinal.
// Retain the last known ID across missing observations, including a firing with no ID.
const boundaryID = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\s\p{Cc}]/u.test(value);

// The first call's context a whole history read saved in the marker's text, or null when none is saved or the text is no
// marker: a non-negative safe integer, 0 included, since a whole read prices a first call measured at 0.
// Only sampleReminder and foldedReminder read it. The bridge never reads the marker: it keeps its own first per root in
// process, from its own history reads, and the saved one wins here.
export function savedFirst(markerText) {
  let marker;
  try {
    marker = JSON.parse(markerText);
  } catch {
    return null;
  }
  const first = marker?.first;
  return Number.isSafeInteger(first) && first >= 0 ? first : null;
}

// What the Stop hook does with a context sample, `{ tokens, boundary, model, first }`, when the whole history read
// answered nothing, or null. The token ceiling reads `tokens` alone. The cost trigger reads the same handoffCost as a
// whole read, as one call from the first call's context to `tokens`, on the reply's `model` and 5-minute cache, with
// `handoff.resumeTokens` as B: `first` is the marker's, saved by an earlier whole read, else the sample's own, which
// the bridge learned from its history reads and which is used for this stop and never saved. With neither, only the
// ceiling applies.
export function sampleReminder(sample, handoff, markerText, continuation = {}) {
  if (handoff.mode === 'off') return null;
  if (!Number.isSafeInteger(sample?.tokens) || sample.tokens <= 0 ||
      (sample.boundary !== null && !boundaryID(sample.boundary))) return null;
  let previous;
  try {
    previous = JSON.parse(markerText);
  } catch {
    return null;
  }
  const saved = savedFirst(markerText);
  const first = saved ?? (Number.isSafeInteger(sample.first) && sample.first >= 0 ? sample.first : null);
  const ceilingOn = handoff.maxTokens > 0;
  if (!ceilingOn && first === null) return null;
  const known = boundaryID(previous?.boundary) ? previous.boundary : null;
  const boundary = sample.boundary ?? known;
  // A positive history count already includes a compaction whose ID may be new to us.
  const reset = boundary !== known && (known !== null || !(previous?.compactions > 0));
  const fired = !reset && Number.isSafeInteger(previous?.tokens) && previous.tokens > 0 ? previous.tokens : 0;
  // A confirmed change invalidates both the old count and its cost backoff, never the first call's context.
  const marker = reset ? { boundary, tokens: fired, ...(saved === null ? {} : { first: saved }) } : { ...previous, boundary, tokens: fired };
  const lastRatio = !reset && Number.isFinite(previous?.lastRatio) && previous.lastRatio > 0 ? previous.lastRatio : 0;
  const cost = first === null ? null : handoffCost(sampleUsage(sample, first), { resumeTokens: handoff.resumeTokens });
  const byCost = cost !== null && cost.breakEven !== null && cost.ratio >= nextRatio(handoff.costRatio, lastRatio, handoff.mode);
  const byTokens = ceilingOn && sample.tokens >= tokenCeiling(handoff.maxTokens, fired);
  if (!byCost && !byTokens) return boundary !== known ? { marker, reason: null } : null;
  if (byTokens) marker.tokens = tokensPassed(sample.tokens, handoff.maxTokens, fired);
  if (byCost) marker.lastRatio = cost.ratio;
  return reminder(handoff, marker, byTokens ? sample.tokens : null, byCost ? cost : null, continuation, lastRatio > 0 || fired > 0);
}

// The usage a context sample is priced as: one call from the first call's context `first` to the sample's `tokens`, on
// the reply's `model` and the 5-minute cache. sampleReminder prices the cost trigger from it, and the Stop hook the
// figure it records (shownStatus), so both read one shape.
export const sampleUsage = (sample, first) => ({
  calls: 1, first, last: sample.tokens, model: typeof sample.model === 'string' ? sample.model : null, oneHourCache: false,
});

// The figure the Stop hook records for a display after a settled idle, from the usage its decision read, the handoff it
// decided with, and the marker's text as this stop left it: handoffStatus's { ratio, breakEven, level, nextRatio,
// context, ceiling }, and `at`, an ISO time. Null with no call or no first call's context, where no ratio is computable;
// a first measured at 0 is a value, as savedFirst reads it. A fresh session that costs nothing, a first of 0 with a B of
// 0, under a positive last context makes the ratio positive infinity, which JSON cannot hold: it is recorded as null, an
// unbounded ratio, at the level handoffStatus gave. The Stop hook passes the marker its firing just wrote, with the
// ceiling raised past the context, so that level is due even where the token ceiling fired too. Any other ratio
// that is no finite number, as 0 over a zero baseline gives NaN, has no meaning and records no figure. Display data only: it is kept in its own file (shownPath),
// which no decision reads.
export function shownStatus(usage, handoff, markerText, at) {
  if (!(usage?.calls > 0) || !Number.isSafeInteger(usage.first) || usage.first < 0) return null;
  const { ratio, breakEven, level, nextRatio: next, context, ceiling } = handoffStatus(usage, handoff, markerText);
  if (!Number.isFinite(ratio) && ratio !== Infinity) return null;
  return { ratio: ratio === Infinity ? null : ratio, breakEven, level, nextRatio: next, context, ceiling, at };
}

// `again` says the marker this firing read already records a firing since the last compaction, a cost ratio or a ceiling
// count: from that second firing on, the reminder no longer defers to running work (notWorthIt).
function reminder(handoff, marker, tokens, cost, continuation, again) {
  if (continuation.capped === true) return { reason: null, marker };
  const next = [];
  if (tokens !== null) next.push(`the context reaches ${Math.round(tokenCeiling(handoff.maxTokens, marker.tokens) / 1000)}k tokens`);
  if (cost) next.push(`each call costs ${round(nextRatio(handoff.costRatio, marker.lastRatio, handoff.mode))} times what a fresh session's would`);
  return {
    reason: handoffReason(handoff.mode, { cost, tokens, next, again, ...continuation }),
    marker,
  };
}

// What the user said that makes a handoff not worth it: a fresh session needs someone to start it. With mode "auto" on
// the background route it starts itself, and on the compact route this session goes on, so only a word to finish here
// counts; `ask` still asks someone who is there.
const userSaid = (route, mode) => (mode === 'auto' && ['background', 'compact'].includes(route)
  ? 'the user already said to finish here'
  : 'the user already said to finish here or that they are not watching');

// When a handoff costs more than it saves, and what the agent does then: nothing. The agent judges these; the hook cannot
// see them. A running job defers only the first firing: a session that always has one, such as an orchestrator, would
// otherwise never hand off, so from the second (`again`) it no longer waits for one. On the clear and background routes,
// which leave this session, it drains them first, and hands off with nothing still running; on none and compact, where
// this session keeps their results, the session-handoff skill lists them under Still running (docs/handoff.md, The drain).
const notWorthIt = (cost, next, said, again, route) => 'Judge first whether a handoff is worth it. It is not when the task is done or nearly done, ' +
  (cost ? 'or the work left takes fewer model calls than the handoff needs to pay back, ' : '') +
  (again ? '' : 'when a subagent or background job is still running and its result comes back to this session, ') +
  `or when ${said}: then end this turn without mentioning this reminder, ` +
  `which comes back once ${next.join(' or ')}. ` +
  (!again ? ''
    : ['clear', 'background'].includes(route)
      ? 'A subagent or background job still running is no reason to wait any more: before the handoff, dispatch no new work, ' +
        'wait for every running one to return, and stop any that never ends on its own, such as a watch or a dev server. '
      : 'A subagent or background job still running is no reason to wait any more. ');

// The route the hooks word a handoff for, from config.json `session.handoff` and the session's host: { route, how },
// where `how` is the host's phrase for what the route takes from the Human (its adapter's `steps[route]`). The gate's
// module, which decides the route for the command too, loads only when the config asks for a route the host has. The
// background route reads `project`'s switches, and the state.dir of `working`, its loaded config, as the gate does, so a
// handoff it would send by the clear route is worded so. A hook reads no forge: for a machine that follows the team's
// `solo`, it words the reminder by the base branch's local ref alone, and the gate reads the forge before it starts
// anything. `capped` says the chain of `session`, the hook's session id, is at the cap of that route, the gate's own
// check (handoff-continue.mjs sessionAtChainCap): the gate would continue its brief by no route, so neither hook asks
// for a handoff then, when every route the gate could take is at its cap. A route the hook took by trusting the local ref's `solo` may be one the forge refuses at the gate,
// which then goes on by the route a refused background gate takes: `capped` then holds only when that route is at its cap
// too, so a guess never silences a handoff the gate would continue.
export async function continuation(handoff, host, project, working, session = null) {
  if ((handoff.continue ?? 'none') === 'none' || !continueRoutes(host).length) return { route: 'none', how: null, capped: false };
  const { backgroundGate, effectiveRoute, sessionAtChainCap } = await import('./handoff-continue.mjs');
  let trusted = false;
  const routeBy = (forgeSolo) => effectiveRoute(handoff.continue, host, undefined, () => backgroundGate(project, working, undefined, { forgeSolo }));
  const routed = routeBy(() => {
    trusted = true;
    return true;
  });
  const { route } = routed;
  const atCap = (each) => sessionAtChainCap(each, project, working, session);
  return {
    route,
    how: route === 'none' ? null : host.capabilities.handoffContinue.steps?.[route] ?? null,
    capped: atCap(routed) && (!trusted || atCap(routeBy(() => false))),
  };
}

// With the clear route, the session-handoff skill's continue step arms the continuation after the brief and prints the
// line for the Human, who then clears the session; with the background route it starts the new session itself, and
// prints where the work goes on; with the compact route the host compacts this session once the turn ends.
const continues = ({ route, how }) => ['clear', 'background', 'compact'].includes(route) && typeof how === 'string';
const SET_UP = 'to write the brief and set up the continuation: its continue step prints what to tell the user. Say that in one line';
// What the auto reminder adds on the background route, where nothing the Human types follows the turn's end.
const goesOn = (route) => (route === 'background' ? ': a new session goes on with the work in the background, and this one does nothing more' : '');
// The auto ending on the compact route, which carries the host's own `how`, by what the gate's continue step printed.
// `continue: compact`: the turn ends and the host compacts this session. `continue: none`: the skill's continue step is
// the one source of which lines end the turn (one that may have compacted, MAY_HAVE_COMPACTED, or that another session
// may own the work, OWNED_ELSEWHERE), so the reminder defers to it; on any other nobody would resume an ended turn, and
// the session keeps working here instead, `stay` (docs/handoff.md, The reminder defers to the skill's continue step).
const compactEnding = (how, { end, stay }) => `When it prints \`continue: compact\`, ${end}: ${how}. ` +
  'When it prints `continue: none`, follow that step: it ends this turn when the session may still compact or another session may own the work. ' +
  `On any other \`continue: none\`, nothing compacts this session and nobody resumes the brief: say so in one line, and ${stay}`;
const askHow = (how) => `Say in it what a handoff takes from them: ${how}. `;

// The message that sends the agent back for one more turn, in `ask` or `auto` mode. Doing nothing is a valid answer.
// `cost` is handoffCost's result when the cost trigger fired, `tokens` the context when the ceiling did, and `next`
// says when each comes back. `route` and `how` are continuation's; `again` is reminder's.
export function handoffReason(mode, { cost = null, tokens = null, next, route = 'none', how = null, again = false }) {
  const found = [tokens !== null && kTokens(tokens), cost && costLine(cost)].filter(Boolean).join(', and ');
  const why = cost ? '' : 'A fresh session started from a handoff brief works from a smaller context. ';
  const head = `This session is long: ${found}. ${why}${notWorthIt(cost, next, userSaid(route, mode), again, route)}`;
  const clear = continues({ route, how });
  if (mode === 'auto') {
    if (clear && route === 'compact') {
      return `${head}Otherwise run the session-handoff skill now ${SET_UP}. ${compactEnding(how, { end: 'end this turn', stay: 'keep working here, in this turn' })}.`;
    }
    if (clear) return `${head}Otherwise run the session-handoff skill now ${SET_UP}, then end this turn${goesOn(route)}.`;
    return `${head}Otherwise run the session-handoff skill now to write the brief, ` +
      'then tell the user in one line that you wrote it, its path, and that the session-continue skill resumes it.';
  }
  return `${head}Otherwise end this turn with one short question to the user: hand off now, or keep going? ` +
    (clear ? askHow(how) : '') +
    'If they choose to hand off, run the session-handoff skill; if they keep going, carry on.';
}

// What the plan hook adds once the Human approves a plan, or null. Halfway to costRatio is enough here: the plan is on
// disk and nothing is in flight, so a handoff costs least at this moment, and the build would carry the whole planning
// context. It fires at r ≥ 1 + (costRatio − 1) / 2, halfway from a fresh session's 1 to costRatio, or at half of
// maxTokens when the ceiling is set (offerReached, which handoffStatus's `offer` reads too). `continuation` is the hooks'
// { route, how, capped }: with the clear route the build starts in the session the clear begins, and with the background
// route in the session the gate starts, never here. With `capped`, continuation's answer, it offers nothing.
export function planApprovedContext(handoff, usage, { route = 'none', how = null, capped = false } = {}) {
  if (handoff.mode === 'off' || !usage.calls || capped) return null;
  const cost = handoffCost(usage, { resumeTokens: handoff.resumeTokens });
  const { byCost, byTokens } = offerReached(handoff, usage, cost);
  if (!byCost && !byTokens) return null;
  const found = [byTokens && `this session already carries ${kTokens(usage.last)}`, byCost && costLine(cost)].filter(Boolean).join(', and ');
  const head = `The plan is approved, and ${found}. ` +
    'Building in a fresh session that reads the plan costs less per turn, and now no worktree, branch, or running agent needs a brief. ';
  const clear = continues({ route, how });
  const said = userSaid(route, handoff.mode);
  if (handoff.mode === 'auto') {
    if (clear && route === 'compact') {
      return `${head}Build here when the rest takes a few calls, or when ${said}. ` +
        `Otherwise, before the first build step, run the session-handoff skill ${SET_UP}. ` +
        `${compactEnding(how, { end: 'end this turn, and do not start the build here', stay: 'start the build here, in this turn' })}.`;
    }
    if (clear) {
      return `${head}Build here when the rest takes a few calls, or when ${said}. ` +
        `Otherwise, before the first build step, run the session-handoff skill ${SET_UP}, end this turn, and do not start the build here${goesOn(route)}.`;
    }
    return `${head}Before the first build step, run the session-handoff skill to write the brief, then tell the user its path and that ` +
      `the session-continue skill resumes it. Build here instead when the rest takes a few calls, or when ${said}.`;
  }
  return `${head}Before the first build step, ask the user one short question: hand off now, or build here? ` +
    (clear ? askHow(how) : '') +
    `Skip the question when the rest takes a few calls, or when ${said}.`;
}
