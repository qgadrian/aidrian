import { dispatchedChild, dispatchRunning, sessionId } from '../lib/hosts/opencode-dispatch.mjs';
import { handoffMarkers, reportRequest } from '../lib/brief-markers.mjs';
import { sessionCall } from './call.mjs';

// Keep only parsed markers for the lifetime of this setup. A later resume cannot create
// or replace the original request. A missed launch therefore grants no marker handling.
export async function rememberBrief(runner, { event, root, agent }) {
  const { input, result, sessionID } = event;
  if (!sessionId(root) || !sessionId(sessionID) || !input || Object.hasOwn(input, 'sessionID') ||
      typeof input.prompt !== 'string' || input.prompt.length > 65536 || !input.agent ||
      !dispatchRunning(result)) return;
  const id = dispatchedChild(result, input, root, agent);
  if (!id) return;
  const cache = runner.briefs;
  if (cache.has(id)) {
    cache.set(id, null);
    return;
  }
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  const pending = { root, parent: sessionID };
  cache.set(id, pending);
  const markers = handoffMarkers(input.prompt);
  if (!markers.length) return;
  const who = await sessionCall(runner, id);
  if (cache.get(id) !== pending || !who.dir || !who.rootDir || who.agent !== id ||
      who.parent !== sessionID || who.root !== root || who.dispatcher !== input.agent ||
      !reportRequest({ handoff_request: { markers, started_at: who.created } }) || !Number.isSafeInteger(who.rootCreated) ||
      who.rootCreated <= 0 || who.created < who.rootCreated) return;
  cache.set(id, { ...pending, dir: who.dir, rootDir: who.rootDir, role: who.dispatcher,
    created: who.created, rootCreated: who.rootCreated, markers });
}

// The handoff request for the child session `who` is going idle, or `{}` when this setup holds no brief whose every
// identity field still matches the session read: a dispatch it cannot tie to the launch it parsed supplies no markers
// at all, so nothing is reported for it and nothing is written. `settled`, which the caller takes from the same idle
// snapshot the report comes from (call.mjs settledTurn), is the vouch that authorizes the delivery write
// (lib/brief-markers.mjs deliveryRequest); without it the request permits reporting alone, which is what an
// unsettled turn of a verified dispatch gets.
export function briefFor(runner, who, { settled = false } = {}) {
  const entry = runner.briefs?.get(who.agent);
  if (!entry?.markers || entry.dir !== who.dir || entry.rootDir !== who.rootDir ||
      entry.root !== who.root || entry.parent !== who.parent || entry.role !== who.dispatcher ||
      entry.created !== who.created || entry.rootCreated !== who.rootCreated) return {};
  return { handoff_request: { markers: entry.markers, started_at: entry.created, ...(settled === true && { settled: true }) } };
}

// How many dispatches a root the bridge keeps. It is the continuation record's own cap (lib/handoff-markers.mjs
// DISPATCH_CAP), declared again because the bridge never loads the marker store: carrying more than the record can hold
// would name a brief the record then drops, and the session would hear it again. A test holds the two equal.
export const LAUNCH_CAP = 8;

// Keeps the dispatches a root session made until its next idle, each as { child, marker }: the child session and the
// absolute handoff file its brief named, which the Stop hook records in the continuation store so they outlive this
// process (lib/continuation.mjs). Several a root, oldest first, since a root that dispatched twice before one idle has
// to retire the work the newer brief superseded, which needs both named; the list is deduplicated at each dispatch's
// last mention and capped at LAUNCH_CAP, in a map cleared whole once it holds `cap` roots, so a root whose idle never
// comes costs a bounded amount. Nothing is removed at an idle: the record, not this map, keeps a brief from being named
// twice, so a send-back an earlier check preempted still names it at the next idle. The entries are kept whether or not
// the child-idle routes are on: the record is the root's own, and parses the prompt the dispatcher wrote, never the
// child's report.
//
// A resume counts here, unlike in rememberBrief above: the two answer different questions. rememberBrief holds the
// files a child may write, which its original launch fixed and no later brief replaces, while this map holds the briefs
// the root issued, and replacing a brief is done by resuming the child that already has one. A map that kept first
// launches alone left the root's newest brief out of its own record, so a parent that compacted was told neither which
// obligation remained nor which file it had to retire (#587 criterion 9, docs/hooks.md#the-dispatch-record).
export function noteLaunch(runner, { event, root, agent }, cap) {
  const { input, result, sessionID } = event;
  if (!sessionId(root) || !sessionId(sessionID) || !input ||
      typeof input.prompt !== 'string' || input.prompt.length > 65536 || !input.agent ||
      !dispatchRunning(result)) return;
  const child = dispatchedChild(result, input, root, agent);
  const marker = child ? handoffMarkers(input.prompt).find((each) => each.startsWith('/')) : null;
  if (!marker || !runner.launched) return;
  if (runner.launched.size >= cap && !runner.launched.has(root)) runner.launched.clear();
  const kept = (runner.launched.get(root) ?? []).filter((each) => each.child !== child || each.marker !== marker);
  runner.launched.set(root, [...kept, { child, marker }].slice(-LAUNCH_CAP));
}

// The dispatches of the root session `id` the bridge still holds, oldest first, or null when it holds none.
export const launchOf = (runner, id) => {
  const kept = runner.launched?.get(id);
  return kept?.length ? kept : null;
};

export function dropBriefs(runner, id) {
  runner.launched?.delete(id);
  runner.briefs?.delete(id);
  for (const [child, entry] of runner.briefs ?? []) {
    if (entry?.root === id || entry?.parent === id) runner.briefs.delete(child);
  }
}
