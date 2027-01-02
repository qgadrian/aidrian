// Who one OpenCode event's hooks run for, and where: for a tool event, the folder the script is spawned in, the folder the
// call runs in, and who made the call (callOf), and for a session event, the session's root and the two folders its hooks
// run in (sessionCall), from the event and the session reads, and for a session's end, whether it is a root and its last
// folder, from what the bridge kept (endCall). bridge.mjs and session-hooks.mjs build the payload and spawn
// from this. It imports node: built-ins alone, so it loads in OpenCode's Bun and under `node --test` alike.
//
// A blocking route (execute.before) never skips a call for a reason the call's input controls: a `workdir` that names no
// folder, or an input of another shape, still sends the call, with the session's folder as its `cwd`. Only a call with no
// session id, which OpenCode sets and the input cannot, sends nothing. A record-only route (execute.after) runs, as a
// hook of a host that reads hooks.json does, only after a call that completed, on a Bash call only with a string
// command, and only when it knows the folder the call ran in: the session's folder, read and on disk, or one an
// absolute or `~` workdir names. Only a Bash call has a workdir: OpenCode's shell tool alone runs where that field says,
// and another tool's input, such as an MCP call's, may hold a field of that name. A session folder that is gone or could not be read is never replaced there by the
// plugin's folder or the service's, which may be another checkout.

import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { reviewEvidence, reviewPreflight } from '../lib/review-dispatch.mjs';

// How many sessions the root walk reads at most, how many parent links, the last used, and root folders the bridge keeps,
// and how long all the session reads of one call may take together: past that the call is sent with what was read.
const PARENT_STEPS = 8;
const ROOTS_MAX = 256;
export const READ_MS = 2000;

const absolute = (value) => typeof value === 'string' && path.isAbsolute(value);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
// A read gave the session `id` only when it is an object whose own `id` is that id, as OpenCode 2.4.1's Session.Info
// always carries; any other object, such as {} or an error's, counts as a failed read.
const isSession = (value, id) => isObject(value) && value.id === id;
const isFolder = (dir) => {
  try {
    return absolute(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

// What one event of the standard tool `name` sends, { base, cwd, event, root, agent, info, started }, or { skip: <why> }:
// `base` the folder the script is spawned in, `cwd` the payload's, `root` the root of the calling session's tree, and
// `agent` the calling session's id when the call is not the root session's own, or when who made it could not be read,
// and `started` when the root was created, on a guarded shell call whose walk to the root finished.
export async function callOf(runner, { blocking, name, event, info }) {
  if (!blocking && event.status !== 'completed') return { skip: 'status' };
  if (!blocking && name === 'Bash' && typeof event.input?.command !== 'string') return { skip: 'command' };
  if (typeof event.sessionID !== 'string' || event.sessionID === '') return { skip: 'session' };
  const reads = readsOf(runner.context, READ_MS);
  let session;
  let identity;
  let turn;
  try {
    [session, identity] = await Promise.all([sessionOf(runner, reads.get, event.sessionID, blocking),
      blocking && name === 'Bash' ? reads.identity(event) : undefined]);
    if (!blocking && name === 'Bash' && session.agent && !session.failed && runner.events?.SubagentStop) {
      turn = await reads.turn(event);
    }
  } finally {
    reads.end();
  }
  // The session's folder is looked up on disk once: `base`, the cwd of a call with no workdir, and `known` all come from
  // that one answer, so a folder that comes or goes between two looks can neither record a call under the plugin's
  // folder nor drop one.
  const sessionFolder = isFolder(session.dir) ? session.dir : null;
  const own = runner.context.location?.directory;
  const base = sessionFolder ?? (isFolder(own) ? own : process.cwd());
  const home = absolute(runner.env?.HOME) ? runner.env.HOME : homedir();
  const workdir = name === 'Bash' && isObject(event.input) ? event.input.workdir : undefined;
  const given = workdir !== undefined && workdir !== null && workdir !== '';
  const cwd = given ? folderOf(workdir, absolute(session.dir) ? session.dir : base, home) : base;
  // The call's folder is known when the session's folder is one, or when the workdir names a folder by itself: a
  // record-only route never records a call under the plugin's folder or the service's in its place.
  const known = sessionFolder !== null || (typeof workdir === 'string' && path.isAbsolute(expandedOf(workdir, home)));
  if (!blocking && (cwd === null || !known)) return { skip: 'cwd' };
  const dispatcher = !blocking && name === 'Agent' ? session.dispatcher : undefined;
  const started = blocking && name === 'Bash' && Number.isSafeInteger(session.rootCreated) ? session.rootCreated : undefined;
  return { base, cwd: cwd ?? base, event, root: session.root, agent: session.agent, dispatcher, info, identity, turn, started };
}

// Traces a `skip` for each route of a call sent nothing, and gives that call.
export function skipped(runner, routes, call) {
  for (const route of routes) runner.trace('skip', { script: route.script, status: call.skip });
  return call;
}

// The `opencode` mark of a payload: the plugin context's `app.version` when it is text, as OpenCode 2.4.0's plugin
// context names it, and `fields`.
export function markOf(context, fields) {
  const version = context?.app?.version;
  return typeof version === 'string' ? { version, ...fields } : { ...fields };
}

// A workdir with `~` and `~/` taken from `home`, as OpenCode 2.4.1's shell tool expands them.
const expandedOf = (workdir, home) => (workdir === '~' || workdir.startsWith('~/') ? path.join(home, workdir.slice(1)) : workdir);

// The folder a shell call's `workdir` names, as OpenCode 2.4.1's shell tool resolves it: `~` and `~/` from `home`,
// then the result resolved against `dir`, the session's folder, by path alone, an absolute one included, so its dot
// segments are normalized; null for one that is no text or names no folder, as another machine's `name:/path` does
// here.
export function folderOf(workdir, dir, home) {
  if (typeof workdir !== 'string') return null;
  const folder = path.resolve(dir, expandedOf(workdir, home));
  return isFolder(folder) ? folder : null;
}

// The calling session `sessionID`'s { root, agent, dir, rootDir, failed? }: its own folder and its root's, and its root by
// its parents, all read on every call, as a session can move, PARENT_STEPS reads at most. Each parent a read named is kept
// as a link in `runner.roots`, the child's id to its parent's, so a session a read once named a parent for is a child for
// that setup, whatever a later read gives. The walk finishes at a session whose read names no parent and that holds no
// link, and that is the root: the call is the root session's own only when the walk finished with no step taken. Any other
// walk, one whose read fails, comes too late, or gives no session of the id asked for, one that runs out of steps, and one
// that ends at a linked session, sets `failed`: the call is sent as a subagent's, with `agent` the calling id and `root`
// where the links lead, never as the root session's own. A link drops any folder kept for the child as a root, and a
// finished walk keeps its root's for its end (endCall). A walk is resolved by the links held with its own, and only then,
// past ROOTS_MAX, do the least recently stored or followed go. Nothing is awaited between the last read and the last store, so two calls
// in flight cannot undo each other's.
async function sessionOf(runner, get, sessionID, blocking = false, tokenTotal) {
  // Only idle supplies the counter reader. Never pass it to the ancestor walk or cache its result.
  const own = await readOf(get, sessionID, tokenTotal);
  const links = [];
  let id = sessionID;
  let last = own;
  while (last !== null && last.parent !== null) {
    links.push([id, last.parent]);
    // Deletion can overtake the parent read. Protect the known ancestry now,
    // including descendants of a previously unreadable middle session.
    observeLink(runner, id, last.parent, blocking);
    id = last.parent;
    last = links.length < PARENT_STEPS ? await readOf(get, id) : null;
  }
  // Eviction can leave a new provisional root behind. Transfer only its live record.
  for (const [child, parent] of links) {
    if (runner.folders.has(child)) observeLink(runner, child, parent, blocking);
    else use(runner, child, parent);
  }
  const finished = last !== null && !runner.roots.has(id);
  const root = finished ? id : linkedRoot(runner, sessionID);
  for (const oldest of runner.roots.keys()) {
    if (runner.roots.size <= ROOTS_MAX) break;
    runner.roots.delete(oldest);
  }
  const dir = own?.dir ?? null;
  // A child deletion does not prove that a guarded tool has settled. Use the same
  // uncertain-descendants marker as overflow, including on a provisional root.
  const guardedChild = blocking && (links.length || root !== sessionID);
  remember(runner, root, finished ? last.dir : null, guardedChild ? [null] : []);
  if (!finished) return { root, agent: sessionID, dir, rootDir: null, failed: true };
  return { root, agent: links.length === 0 ? null : sessionID, dir, rootDir: last.dir, childTokens: own.childTokens,
    dispatcher: links.length ? own?.role : undefined, parent: own?.parent, created: own?.created, rootCreated: last.created };
}

// Transfer live descendants once. Replaying a snapshot after a read would restore
// a leaf deleted during that read. Only uncertainty survives every leaf deletion.
function observeLink(runner, child, parent, blocking) {
  use(runner, child, parent);
  const previous = runner.folders.get(child);
  runner.folders.delete(child);
  const uncertain = blocking || previous?.children === null;
  const descendants = uncertain ? [null] : [child, ...(previous?.children ?? [])];
  remember(runner, linkedRoot(runner, parent), null, descendants, true);
  if (runner.roots.size > ROOTS_MAX) runner.roots.delete(runner.roots.keys().next().value);
}

// What one read gave of the session `id`, { parent, dir }, `parent` null when it names none or itself, or null when the
// read failed, came late, or gave no such session.
async function readOf(get, id, tokenTotal) {
  try {
    const session = await get(id);
    if (!isSession(session, id)) return null;
    const { parentID } = session;
    const names = typeof parentID === 'string' && parentID !== '' && parentID !== id;
    const role = typeof session.agent === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(session.agent)
      ? session.agent : undefined;
    const childTokens = names ? tokenTotal?.(session.tokens) : undefined;
    return { parent: names ? parentID : null, dir: session.location?.directory ?? null, role, created: session.time?.created, childTokens };
  } catch {
    return null;
  }
}

// Where the kept links lead from the session `id`, PARENT_STEPS of them at most, each then the last used: `id` itself when
// it holds none.
function linkedRoot(runner, id) {
  let root = id;
  for (let step = 0; step < PARENT_STEPS && runner.roots.has(root); step += 1) {
    const parent = runner.roots.get(root);
    use(runner, root, parent);
    root = parent;
  }
  return root;
}

// Keeps the link from `child` to `parent` as the last used, the newest of the map's order.
function use(runner, child, parent) {
  runner.roots.delete(child);
  runner.roots.set(child, parent);
}

// Keeps `dir`, the folder a finished walk gave the root session `root`, for its SessionEnd (endCall), which runs once the
// session can no longer be read. Even an incomplete walk can identify descendants.
function remember(runner, root, dir, descendants, pending = false) {
  if (runner.historyLost) return;
  const previous = runner.folders.get(root);
  if (!absolute(dir) && !descendants.length && !previous?.pending) return;
  // Promote the live record only when the walk ends, including an unreadable
  // parent. A concurrent walk must never demote an already retained root.
  if (!pending && previous?.pending) runner.folders.delete(root);
  if (!runner.folders.has(root) && runner.folders.size >= ROOTS_MAX) {
    const peers = [...runner.folders].filter(([, record]) => record.pending === pending);
    if (peers.length >= ROOTS_MAX) {
      const empty = !pending && peers.find(([, record]) => record.children?.size === 0);
      if (!empty) {
        runner.historyLost = true;
        runner.folders.clear();
        return;
      }
      runner.folders.delete(empty[0]);
    }
  }
  const record = previous ?? { children: new Set(), pending };
  if (!pending) record.pending = false;
  // The host can remove a whole tree from session.list before the bridge consumes the root's deletion.
  // Keep the observed descendants until their own deletion events. On overflow leave cleanup to the sweep.
  for (const child of descendants) {
    record.children?.add(child);
    if (child === null || record.children?.size > ROOTS_MAX) record.children = null;
  }
  if (absolute(dir)) record.dir = dir;
  runner.folders.set(root, record);
}

// What a session's `session.deleted` event sends its SessionEnd routes: { base, cwd, root, agent: null }, or { skip }.
// The session may no longer be readable. Query its children without fetching the deleted session:
// the session runs SessionEnd only when it holds no parent link and a finished walk, its own or a child's, kept its folder,
// and that folder, the last one, is on disk. `skip` is `session` for no id, `subagent` for a session that holds a link,
// `read` for one with no folder kept, as one the bridge never read or one it forgot, and `cwd` for a folder not on disk. A
// child's end never runs its root's SessionEnd, which would delete the root's records while the root runs on.
export async function endCall(runner, sessionID) {
  if (typeof sessionID !== 'string' || sessionID === '') return { skip: 'session' };
  if (runner.roots.has(sessionID)) return { skip: 'subagent' };
  if (!runner.folders.has(sessionID)) return { skip: 'read' };
  const record = runner.folders.get(sessionID);
  const { dir } = record;
  if (!dir) return { skip: 'read' };
  if (!isFolder(dir)) return { skip: 'cwd' };
  if (record.children?.size !== 0) return { skip: 'children' };
  // OpenCode publishes a root deletion before removing its children. The parent cache is bounded and may
  // never have seen a child. Only a complete, empty first page permits eager cleanup.
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), READ_MS); });
    const page = await Promise.race([runner.context.session.list({ parentID: sessionID, limit: 1 }), late]);
    if (!Array.isArray(page?.data) || !isObject(page.cursor)) return { skip: 'read' };
    if (page.data.length || page.cursor.next != null || page.cursor.previous != null) return { skip: 'children' };
  } catch {
    return { skip: 'read' };
  } finally {
    clearTimeout(timer);
  }
  if (runner.roots.has(sessionID) || runner.folders.get(sessionID) !== record || record.dir !== dir) return { skip: 'read' };
  if (record.children?.size !== 0) return { skip: 'children' };
  return { base: dir, cwd: dir, root: sessionID, agent: null };
}

// Forgets the folder the bridge keeps of the session `sessionID`, once its end ran. Its parent link stays, so a late call
// of it, or of its own child, stays a subagent's under its root.
export function forgetSession(runner, sessionID) {
  runner.folders.delete(sessionID);
  for (const [root, record] of runner.folders) {
    record.children?.delete(sessionID);
    // A pending read has no folder yet. Only live descendants or uncertainty need a slot.
    if (record.pending && record.children?.size === 0) runner.folders.delete(root);
  }
}

// Who a hook that is not a tool hook (start, stop, compaction, prompt) runs for, and in which folder, for the session
// `sessionID`: { root, agent, dir, rootDir }, each folder one on disk or null, or { skip } to run nothing. `dir` is the
// session's own folder, which a child's `--subagent` start runs in, and `rootDir` its root's, which every other such
// hook runs in, from the one walk. `skip` is `session` for no id, and `read` for a walk that did not finish
// (sessionOf). A missing folder is never replaced by the plugin's or the service's, which may be another checkout.
export async function sessionCall(runner, sessionID, tokenTotal) {
  if (typeof sessionID !== 'string' || sessionID === '') return { skip: 'session' };
  const reads = readsOf(runner.context, READ_MS);
  try {
    const session = await sessionOf(runner, reads.get, sessionID, false, tokenTotal);
    if (session.failed) return { skip: 'read' };
    const folder = (dir) => (isFolder(dir) ? dir : null);
    return { root: session.root, agent: session.agent, dispatcher: session.dispatcher, dir: folder(session.dir),
      ...(session.childTokens != null && { childTokens: session.childTokens }),
      rootDir: folder(session.rootDir), parent: session.parent, created: session.created, rootCreated: session.rootCreated };
  } catch {
    return { skip: 'read' };
  } finally {
    reads.end();
  }
}

// Read once for both the last reply and the current context size. OpenCode gives messages since the latest
// compaction, with no cap of its own, so the bridge's cap is the read's only bound.
export async function idleContext(context, sessionID, ms = READ_MS) {
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const messages = await Promise.race([Promise.resolve().then(() => context.session.context({ sessionID })), late]);
    if (!Array.isArray(messages)) return null;
    return messages;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The message types that begin a turn for the Stop route's review step: OpenCode delivers a dispatched child's
// background result as a `synthetic` message, which wakes the root and begins its next turn exactly as a prompt does,
// and the bridge's own send-back is synthetic too. A root that ran the review loop after its child's latest result
// therefore has its turn opened by that result, so reading `user` alone left every such root with no readable turn,
// and so with no review evidence and no dispatch record — the one case the record exists for (#587 criterion 9,
// live: docs/providers/opencode.md). A `user` message is still the Human's own, so one between the review loop's
// steps ends that turn as before. Child evidence keeps the stricter rule: a reply is attributed to a prompt alone.
const WOKEN = Object.freeze(['user', 'synthetic']);

// The synthetic message OpenCode adds inside a turn when a call first reaches a folder with its own instructions file,
// such as a task worktree's AGENTS.md: `metadata` holds `instruction` alone, whose `paths` name the files, and the text
// opens with `Instructions from: `. Live on OpenCode 2.7.0, a child's first read in a worktree put one six seconds after
// its prompt. It carries no prompt, no task result, and no send-back (each of those has other metadata or none), so it
// neither begins a turn nor ends one: read as either, every later call of the turn lost its turn id.
export const instructionNote = (message) => message?.type === 'synthetic' && isObject(message.metadata) &&
  Object.keys(message.metadata).length === 1 && isObject(message.metadata.instruction) &&
  Array.isArray(message.metadata.instruction.paths) && typeof message.text === 'string' &&
  message.text.startsWith('Instructions from: ');

// A tool ID can repeat across resumes. Scope it to the assistant message that made the call.
// Never cross a compaction boundary or attribute an older reply to a newer prompt. An instruction note (instructionNote)
// is passed over: it is part of the turn it arrived in.
export function childTurn(messages, event, kinds = ['user']) {
  if (!Array.isArray(messages)) return null;
  const index = messages.findLastIndex(m => m?.type === 'assistant');
  if (index < 0) return null;
  const assistant = messages[index];
  const valid = id => typeof id === 'string' && /^msg_[a-zA-Z0-9]{1,124}$/u.test(id);
  if (!valid(assistant.id) || messages.filter(m => m?.id === assistant.id).length !== 1) return null;
  if (event) {
    if (typeof event.id !== 'string' || !event.id.trim() || assistant.id !== event.messageID) return null;
    const parts = Array.isArray(assistant.content) ? assistant.content.filter(p => p?.type === 'tool' && p.id === event.id) : [];
    if (parts.length !== 1 || parts[0].name !== event.tool) return null;
  }
  const start = messages.findLastIndex(m => kinds.includes(m?.type) && !instructionNote(m));
  const boundary = messages[start];
  if (start < 0 || start >= index || !valid(boundary.id)) return null;
  for (const message of messages.slice(start + 1)) {
    if (instructionNote(message)) continue;
    if (message?.type !== 'assistant' || !valid(message.id)) return null;
  }
  return messages.filter(m => m?.id === boundary.id).length === 1 ? boundary.id : null;
}

// Use the idle snapshot already read for Stop. Only a final, single successful
// shell call in an uninterrupted review turn can leave a review step pending. An instruction note (instructionNote)
// interrupts nothing, so the turn is read with every note left out, wherever it landed.
export function reviewDispatch(snapshot) {
  const messages = Array.isArray(snapshot) ? snapshot.filter((message) => !instructionNote(message)) : snapshot;
  const end = messages?.at(-1);
  if (end?.type !== 'assistant' || end.finish !== 'stop' || end.error || end.retry ||
      !Array.isArray(end.content) || end.content.some(p => p?.type === 'tool')) return null;
  const last = messages.at(-2);
  if (last?.finish !== 'tool-calls' || !Array.isArray(last.content)) return null;
  const tools = last.content.filter(p => p?.type === 'tool');
  const state = tools[0]?.state;
  if (tools.length !== 1 || tools[0].name !== 'shell' || state?.status !== 'completed' ||
      state.metadata?.exit !== 0 || state.metadata.truncated !== false || state.metadata.status !== 'completed' ||
      !Array.isArray(state.content) || state.content.length !== 1 || state.content[0]?.type !== 'text') return null;
  const evidence = reviewEvidence(state.input?.command, state.content[0].text);
  const turn = evidence && childTurn(messages, undefined, WOKEN);
  if (!turn) return null;
  const ids = new Set([end.id]);
  for (let i = messages.length - 2; i >= 0 && messages[i].type === 'assistant'; i--) {
    const m = messages[i];
    if (ids.has(m.id) || m.finish !== 'tool-calls' || m.error || m.retry || !Array.isArray(m.content)) return null;
    ids.add(m.id);
    const calls = m.content.filter(p => p?.type === 'tool');
    if (calls.length !== 1) return null;
    const part = calls[0];
    if (part.state?.status !== 'completed') return null;
    if (part.name === 'skill') {
      const id = part.state.input?.id;
      if (reviewPreflight(id)) continue;
      return id === 'pr-review-loop' ? { evidence, turn } : null;
    }
    if (part.name !== 'shell' && part.name !== 'read') return null;
  }
  return null;
}

// Whether the idle snapshot's last assistant message ends a turn the model finished: `finish: 'stop'` with no error and
// no retry. On OpenCode 2.7.0 a child's final message carries exactly that, and the message that only called a tool
// carries `finish: 'tool-calls'` (docs/providers/opencode.md, the delivery write at a child's idle). Anything else is none, a snapshot that
// could not be read included, so a delivery that rests on this is withheld rather than written from a partial report.
// It reads only the message the report itself came from (lastAssistantText), so a send-back's synthetic message earlier
// in the snapshot does not make the corrected turn unsettled.
export function settledTurn(messages) {
  if (!Array.isArray(messages)) return false;
  const last = messages.findLast((message) => isObject(message) && message.type === 'assistant');
  return isObject(last) && last.finish === 'stop' && !last.error && !last.retry;
}

export function lastAssistantText(messages) {
  const last = messages?.findLast((message) => isObject(message) && message.type === 'assistant');
  const content = Array.isArray(last?.content) ? last.content : [];
  const texts = content.filter((part) => isObject(part) && part.type === 'text' && typeof part.text === 'string').map((part) => part.text);
  return texts.length > 0 ? texts.join('\n\n') : null;
}

// The session reads of one call under one timer of `ms`: `get(id)` gives what `context.session.get` gives, and throws,
// as a failed read does, for a read that throws or rejects and for one not settled by then. `end` stops the timer.
export function readsOf(context, ms) {
  let timer = null;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('the session reads ran out of time')), ms);
  });
  late.catch(() => {});
  const get = (sessionID) => Promise.race([Promise.resolve().then(() => context.session.get({ sessionID })), late]);
  // Match the exact assistant request. A newer message, the parent's model or a tool argument cannot identify this call.
  const identity = async ({ sessionID, messageID }) => {
    if (typeof messageID !== 'string' || !messageID) return;
    try {
      const messages = await Promise.race([context.session.context({ sessionID }), late]);
      const model = messages.find((m) => m?.type === 'assistant' && m.id === messageID)?.model;
      return modelIdentity(model);
    } catch {
      return undefined;
    }
  };
  const turn = async event => {
    try {
      return childTurn(await Promise.race([context.session.context({ sessionID: event.sessionID }), late]), event);
    } catch {
      return null;
    }
  };
  return { get, identity, turn, end: () => clearTimeout(timer) };
}

export function modelIdentity(model) {
  const safe = (value) => typeof value === 'string' && /^[a-zA-Z0-9._:/@-]{1,256}$/u.test(value);
  return { ...(safe(model?.id) && { model: model.id }), ...(safe(model?.providerID) && { provider: model.providerID }) };
}
