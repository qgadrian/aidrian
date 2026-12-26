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

export function briefFor(runner, who) {
  const entry = runner.briefs?.get(who.agent);
  if (!entry?.markers || entry.dir !== who.dir || entry.rootDir !== who.rootDir ||
      entry.root !== who.root || entry.parent !== who.parent || entry.role !== who.dispatcher ||
      entry.created !== who.created || entry.rootCreated !== who.rootCreated) return {};
  return { handoff_request: { markers: entry.markers, started_at: entry.created } };
}

// Keeps the dispatch a root session just made until its next idle, as { child, marker }: the child session and the
// absolute handoff file its brief named, which the Stop hook records in the continuation store so it outlives this
// process (lib/continuation.mjs). One entry a root, the latest, in a map cleared whole once it holds `cap` roots, so a
// root whose idle never comes costs a bounded amount. It is kept whether or not the child-idle routes are on: the
// record is the root's own, and parses the prompt the dispatcher wrote, never the child's report.
export function noteLaunch(runner, { event, root, agent }, cap) {
  const { input, result, sessionID } = event;
  if (!sessionId(root) || !sessionId(sessionID) || !input || Object.hasOwn(input, 'sessionID') ||
      typeof input.prompt !== 'string' || input.prompt.length > 65536 || !input.agent ||
      !dispatchRunning(result)) return;
  const child = dispatchedChild(result, input, root, agent);
  const marker = child ? handoffMarkers(input.prompt).find((each) => each.startsWith('/')) : null;
  if (!marker || !runner.launched) return;
  if (runner.launched.size >= cap && !runner.launched.has(root)) runner.launched.clear();
  runner.launched.set(root, { child, marker });
}

// The dispatch of the root session `id` the bridge still holds, or null.
export const launchOf = (runner, id) => runner.launched?.get(id) ?? null;

export function dropBriefs(runner, id) {
  runner.launched?.delete(id);
  runner.briefs?.delete(id);
  for (const [child, entry] of runner.briefs ?? []) {
    if (entry?.root === id || entry?.parent === id) runner.briefs.delete(child);
  }
}
