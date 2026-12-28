// Two records of one pull request that grew apart on this machine, as when a session on an older plugin keeps writing the
// review record under its old name while a newer one writes the repository's own file (state.mjs readLocalState,
// writeAt), or a newer copy on the pull request was built by a writer that never read this machine's record
// (state.mjs readRecord). Neither may lose what the other holds of the Human: a sign-off, an overrule, an acceptance, a
// waiver, an extension, a delegation at the round limit, or a stage sign-off is the Human's word, and nothing in the
// engine takes one back; nor does it take back a stand-in full autonomy recorded in the Human's place, or what that stand-in's judge was given and answered.
// keepHuman adds those; keepWork adds the review's own progress, the passes, rounds, and id counter, for two copies of
// one record on one machine; keepRecorded adds the passes another command recorded while a writer held the copy it read
// (state.mjs writeState). Each mutates `base`, so a caller that writes or posts it carries the result.
// Both act only on two copies of one review, the same first round (sameReview): a review that started over, from an
// empty record, dropped the earlier review's entries on purpose, as an override line is filled only into its own review.

import { isObject } from '../fs.mjs';
import { isDeepStrictEqual } from 'node:util';
import { STOPS_KEPT } from './quota.mjs';

const list = (state, key) => (Array.isArray(state?.[key]) ? state[key].filter(isObject) : []);
const later = (a, b) => String(b?.at ?? '') > String(a?.at ?? '');
const keyOf = (entry, keys) => JSON.stringify(keys.map((key) => entry[key] ?? null));
const sameHead = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && (a.startsWith(b) || b.startsWith(a));

// Passes are indivisible evidence. A timestamp is not an ordering of concurrent recordings.
// Compare the values actually read, including absence, before changing any pass.
export function reconcilePasses(candidate, disk, baseline, selected = baseline) {
  const ours = candidate.passes ?? {};
  const theirs = disk?.passes ?? {};
  const before = baseline?.passes ?? {};
  const changes = [];
  for (const id of new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(before)])) {
    const changedHere = !isDeepStrictEqual(ours[id], selected?.passes?.[id]);
    const changedThere = !isDeepStrictEqual(theirs[id], before[id]);
    if (!changedThere || isDeepStrictEqual(ours[id], theirs[id])) continue;
    if (changedHere) throw new Error(`the review record changed pass ${id} while this command ran; nothing was recorded. Run the command again`);
    changes.push(id);
  }
  for (const id of changes) {
    if (theirs[id] === undefined) delete ours[id];
    else ours[id] = structuredClone(theirs[id]);
  }
  return changes;
}

// Whether `a` and `b` are copies of one review: the same first round, by its head and time. A quiet push moves a round
// to the new head and time and keeps where it was in its `quiet` list (stages.mjs runStages), so a copy written before
// that push holds an earlier identity of the same round: they match when either copy's first identity, its first
// `quiet` entry or else its head and time, is one the other's round held, in its `quiet` list or now.
// Accepted limit: a record with no round yet, such as a quota stop before the first reviewer returned, with the Human's
// fallback choice and stage sign-off, has no identity, so two copies of it that grew apart are not merged. Only a mixed
// set of plugin versions lets them, which is rare, and it fails closed: the Human is asked again, and no choice they did
// not make is kept.
export function sameReview(a, b) {
  const [ours, theirs] = [identities(a?.rounds?.[0]), identities(b?.rounds?.[0])];
  if (!ours.length || !theirs.length) return false;
  const held = (one, all) => all.some((each) => sameHead(each.head, one.head) && each.at === one.at);
  return held(ours[0], theirs) || held(theirs[0], ours);
}

// The identities a round held, oldest first: each it moved from on a quiet push, then its head and time now.
export function identities(round) {
  if (!isObject(round)) return [];
  const moved = Array.isArray(round.quiet) ? round.quiet.filter(isObject).map((each) => ({ head: each.from, at: each.at })) : [];
  return [...moved, { head: round.head, at: round.at }];
}

// The Human's entries of `other` that `base` lacks, added to `base`. A flow's sign-off and an overrule or acceptance of one
// invariant on one head keep the later of the two; the other lists gain each entry they do not hold. With `lineage`, as
// for keepRecorded, the caller has told the two copies of one review already; `extensions` false leaves those alone.
export function keepHuman(base, other, { lineage = false, extensions = true } = {}) {
  if (!isObject(base) || !isObject(other) || (!lineage && !sameReview(base, other))) return base;
  if (!isObject(base.signoffs)) base.signoffs = {};
  for (const [flow, signoff] of Object.entries(isObject(other.signoffs) ? other.signoffs : {})) {
    if (isObject(signoff) && (!isObject(base.signoffs[flow]) || later(base.signoffs[flow], signoff))) base.signoffs[flow] = { ...signoff };
  }
  keepLatest(base, other, 'overrulings', ['flow', 'invariant', 'head']);
  keepLatest(base, other, 'acceptances', ['flow', 'invariant', 'head']);
  keepEach(base, other, 'waivers', ['head', 'kind', 'at']);
  keepEach(base, other, 'delegations', ['head', 'kind', 'at']);
  keepStandIns(base, other);
  // Accepted limit: an extension both copies hold keeps `base`'s decision fields, so one the other copy approved may be
  // asked again. Only two copies a mixed set of plugin versions let grow apart are merged, which is rare, and a second
  // ask costs the Human one answer, never a grant they did not give. A write that takes in another command's write
  // (state.mjs writeState) leaves the extensions to its own rule: `extensions` false.
  if (extensions) keepEach(base, other, 'extensions', ['source', 'round', 'head', 'at']);
  const overrides = Array.isArray(other.overrides) ? other.overrides.filter((line) => typeof line === 'string') : [];
  if (overrides.length) base.overrides = [...new Set([...(Array.isArray(base.overrides) ? base.overrides : []), ...overrides])];
  keepStops(base, other);
  return base;
}

// What stood in for the Human under full autonomy (review/round-cap-filed.mjs, review/residual-filed.mjs), and each judge's
// brief and answer for a head, which keep that head to one judge and its refusal final: every entry of `other` that `base`
// lacks, and each field an entry of `base` lacks, as one read back from a posted copy does (publish.mjs withoutEvidence).
// Each names its own head and time, and its kind when it is not the residuals', so no shared first round is asked: nothing here may be lost to a review that
// started over.
export function keepStandIns(base, other) {
  const keys = ['kind', 'head', 'at'];
  for (const key of ['substitutes', 'residualBriefs', 'residualVerdicts']) {
    const held = new Map(list(other, key).map((entry) => [keyOf(entry, keys), entry]));
    if (held.size && Array.isArray(base[key])) base[key] = base[key].map((entry) => (isObject(entry) ? { ...held.get(keyOf(entry, keys)), ...entry } : entry));
    keepEach(base, other, key, keys);
  }
}

// The review's progress `other` holds that `base` lacks, added to `base`: each pass it alone holds, or the one on the
// head `base` last reviewed where `base`'s pass is on another; each round past `base`'s last; the higher id counter, so no
// id is minted twice; and the higher revision and later write time, so the result is the newer record.
export function keepWork(base, other) {
  if (!isObject(base) || !isObject(other) || !sameReview(base, other)) return base;
  const current = base.planNote?.head ?? base.rounds?.at(-1)?.head ?? null;
  if (!isObject(base.passes)) base.passes = {};
  for (const [id, pass] of Object.entries(isObject(other.passes) ? other.passes : {})) {
    const ours = base.passes[id];
    if (!isObject(pass)) continue;
    if (!isObject(ours) || (current !== null && pass.head === current && ours.head !== current)) base.passes[id] = pass;
  }
  const rounds = Array.isArray(other.rounds) ? other.rounds : [];
  if (Array.isArray(base.rounds) && rounds.length > base.rounds.length) base.rounds = [...base.rounds, ...rounds.slice(base.rounds.length)];
  // Accepted limit: a finding each copy minted under the same id is not told apart; the higher counter only stops a
  // third. Two copies stepping apart from mixed plugin versions are rare, and each finding is still re-reviewed on its head.
  if (Number.isSafeInteger(other.idCounter) && other.idCounter > (Number.isSafeInteger(base.idCounter) ? base.idCounter : 0)) base.idCounter = other.idCounter;
  base.revision = Math.max(base.revision ?? 0, other.revision ?? 0);
  if (String(other.updatedAt ?? '') > String(base.updatedAt ?? '')) base.updatedAt = other.updatedAt;
  return base;
}

// The Human's choice of what replaces a reviewer out of quota, and the stage sign-off that answers it, from `other`'s
// quota stops onto `base`'s. A stop is one per head, stage, and reviewer (quota.mjs recordStop), and the choice, its time,
// and the sign-off travel together: the review step clears the sign-off when the Human changes the choice
// (step.mjs), and a stage counts as signed only on a stop whose choice is the Human's (record.mjs recordStageSignoff).
// - The same stop, by its time, in both: the later choice, by `chosen_at`, with its own sign-off; where both hold one
//   choice, the later sign-off.
// - A stop only `other` holds, with a choice or a sign-off: added, unless `base` holds a later stop for that head, stage,
//   and reviewer, which a stop recorded again replaced on purpose, its choice with it. A push leaves a stop on its
//   own head, where nothing reads it for the new head, so a stop of an earlier head is kept, not revived for a later one.
// - At most the latest STOPS_KEPT, by time, as recordStop keeps: a stop `base` let go for being old stays gone.
function keepStops(base, other) {
  const theirs = list(other, 'quotaStops').filter((stop) => chosen(stop) || isObject(stop.signoff));
  if (!theirs.length) return;
  const ours = list(base, 'quotaStops');
  const slot = (a, b) => sameHead(a.head, b.head) && a.stage === b.stage && a.reviewer === b.reviewer;
  for (const stop of theirs) {
    const same = ours.find((each) => slot(each, stop) && each.at === stop.at);
    if (same) {
      takeChoice(same, stop);
      continue;
    }
    if (ours.some((each) => slot(each, stop) && String(each.at ?? '') > String(stop.at ?? ''))) continue;
    const replaced = ours.filter((each) => slot(each, stop));
    for (const each of replaced) ours.splice(ours.indexOf(each), 1);
    ours.push({ ...stop, ...(isObject(stop.signoff) ? { signoff: { ...stop.signoff } } : {}) });
  }
  base.quotaStops = inTimeOrder(ours).slice(-STOPS_KEPT);
}

const chosen = (stop) => typeof stop?.choice === 'string' && stop.choice !== '';

// `stop`'s choice, its time, and its sign-off, from `theirs` where it chose later or `stop` chose nothing; where both
// made one choice at one time, `theirs`'s sign-off where it is the later or `stop` has none.
function takeChoice(stop, theirs) {
  const [ourAt, theirAt] = [String(stop.chosen_at ?? ''), String(theirs.chosen_at ?? '')];
  if (chosen(theirs) && (!chosen(stop) || theirAt > ourAt)) {
    Object.assign(stop, { choice: theirs.choice, chosen_at: theirs.chosen_at ?? null, signoff: isObject(theirs.signoff) ? { ...theirs.signoff } : null });
    return;
  }
  if (stop.choice !== theirs.choice || ourAt !== theirAt || !isObject(theirs.signoff)) return;
  if (!isObject(stop.signoff) || later(stop.signoff, theirs.signoff)) stop.signoff = { ...theirs.signoff };
}

// `base[key]` with each entry of `other[key]` whose `keys` it does not hold, and, where both hold one, the later; in time
// order (inTimeOrder).
function keepLatest(base, other, key, keys) {
  const theirs = list(other, key);
  if (!theirs.length) return;
  const out = new Map(list(base, key).map((entry) => [keyOf(entry, keys), entry]));
  for (const entry of theirs) {
    const at = keyOf(entry, keys);
    if (!out.has(at) || later(out.get(at), entry)) out.set(at, { ...entry });
  }
  base[key] = inTimeOrder([...out.values()]);
}

// The ids of the passes `other` recorded after `since`, the time of the write `base` was read from: each `base` lacks,
// and each `base` holds recorded earlier, by their `at` (findings.mjs recordResult). A pass in the record `base` was read
// from, which `base` dropped on purpose, is not one; nor is one with no `at`.
function recordedPasses(base, other, since) {
  const ours = isObject(base?.passes) ? base.passes : {};
  return Object.entries(isObject(other?.passes) ? other.passes : {}).filter(([id, pass]) => {
    if (!isObject(pass) || typeof pass.at !== 'string') return false;
    return isObject(ours[id]) ? pass.at > String(ours[id].at ?? '') : pass.at > String(since ?? '');
  }).map(([id]) => id);
}

// Those passes (recordedPasses), from `other` into `base`; returns their ids. With `lineage`, the caller has told the
// two copies of one review already, as a record read with no round yet and the write that opened its first.
export function keepRecorded(base, other, since, { lineage = false } = {}) {
  if (!isObject(base) || !isObject(other) || (!lineage && !sameReview(base, other))) return [];
  if (!isObject(base.passes)) base.passes = {};
  const taken = recordedPasses(base, other, since);
  for (const id of taken) base.passes[id] = structuredClone(other.passes[id]);
  return taken;
}

// `base[key]` with each entry of `other[key]` whose `keys` it does not hold, in time order (inTimeOrder).
function keepEach(base, other, key, keys) {
  const theirs = list(other, key);
  if (!theirs.length) return;
  const held = new Set(list(base, key).map((entry) => keyOf(entry, keys)));
  base[key] = inTimeOrder([...(Array.isArray(base[key]) ? base[key] : []), ...theirs.filter((entry) => !held.has(keyOf(entry, keys))).map((entry) => ({ ...entry }))]);
}

// `entries` by their `at`, ties in the order given. Readers take the last entry as the latest word, as a refuse after a
// waive withdraws it (waiver.mjs waiverFor) and the last extension is the one waiting (extension.mjs waiting), so an
// older entry the other copy adds goes before a newer one `base` holds, never after it.
const inTimeOrder = (entries) => entries.map((entry, i) => [entry, i])
  .sort(([a, i], [b, j]) => String(a?.at ?? '').localeCompare(String(b?.at ?? '')) || i - j).map(([entry]) => entry);
