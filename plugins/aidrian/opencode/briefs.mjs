import { dispatchedChild, sessionId } from '../lib/hosts/opencode-dispatch.mjs';
import { handoffMarkers, reportRequest } from '../lib/brief-markers.mjs';
import { sessionCall } from './call.mjs';

// Keep only parsed markers for the lifetime of this setup. A later resume cannot create
// or replace the original request. A missed launch therefore grants no marker handling.
export async function rememberBrief(runner, { event, root, agent }) {
  const { input, result, sessionID } = event;
  if (!sessionId(root) || !sessionId(sessionID) || !input || Object.hasOwn(input, 'sessionID') ||
      typeof input.prompt !== 'string' || input.prompt.length > 65536 || !input.agent ||
      result?.output?.status !== 'running' || result.metadata?.status !== 'running') return;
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

export function dropBriefs(runner, id) {
  runner.briefs?.delete(id);
  for (const [child, entry] of runner.briefs ?? []) {
    if (entry?.root === id || entry?.parent === id) runner.briefs.delete(child);
  }
}
