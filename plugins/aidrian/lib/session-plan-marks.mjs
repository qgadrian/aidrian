// The plans a session marked: `plans.jsonl` in its session folder (lib/session-folder.mjs APPENDED_FILES), a row
// `{ at, kind: "plan", plan }` for each mark an `aidrian plan set` or `aidrian plan record` that exited 0 makes
// (lib/plan-cli.mjs), every mark appended (recordPlanMark), `plan` the
// plan's file name in the state folder's `plans/`. The `progress` section of `aidrian session snapshot` reads it, through
// markedGroups, and the warning of `aidrian plan` reads it, through otherMarks; nothing refuses by it.
// docs/project-folder.md#marking-a-plan, docs/handoff.md#plan-progress. This file names no host: the caller gives the
// session its host named.

import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { readLog } from './dispatch-log.mjs';
import { foldCase } from './fs.mjs';
import { BRIEF_FILE, openStore, readContainedBrief, SESSION_ID } from './handoff-markers.mjs';
import { hasHidden } from './hidden-text.mjs';
import { existingSessionFolder, sessionFolder, sessionFolderNames } from './session-folder.mjs';
import { AHEAD_MS, lineage } from './session-links.mjs';
import { appendRows, readRows } from './session-rows.mjs';

export { MAX_MEMBERS } from './session-family.mjs';

export const PLANS = 'plans.jsonl';
export const PLANS_MAX_BYTES = 16 * 1024;
const PLAN_KEYS = ['at', 'kind', 'plan'];
// How recent another session's mark of a plan must be for `aidrian plan` to name it (otherMarks). recordPlanMark appends
// every mark, so a driver is named for this long after its last one.
export const OTHER_MARK_WINDOW_MS = 2 * 60 * 60 * 1000;
// The most handoff briefs otherMarks names.
const MAX_BRIEFS = 3;
// What otherMarks names in `unread` when the sessions folder itself cannot be listed.
export const SESSION_FOLDERS = 'the session folders';
// What otherMarks names in `unread` when the handoff store is refused, so neither its briefs nor the lineage are read.
export const HANDOFF_STORE = 'the handoff store';
export const DISPATCH_LOG = 'the dispatch log';

// A plan's file name as the plans folder holds it: a `.md` name of one path part, within 255 bytes, with no hidden
// character, so a row never names a path or drives a terminal.
const isPlanName = (name) => typeof name === 'string' && name.endsWith('.md') && !/[/\\]/u.test(name)
  && Buffer.byteLength(name) <= 255 && !hasHidden(name);

// Whether `row` is a plan row of the shape the writer writes, every field checked: `at` an ISO time, `kind` "plan",
// `plan` a plan's file name, and no other key.
export const isPlanRow = (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === PLAN_KEYS.length && PLAN_KEYS.every((key) => Object.hasOwn(row, key))
  && row.kind === 'plan' && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) && isPlanName(row.plan);

// Records the mark of the plan `plan`, a file name, in the plans record of `session` under the state folder `state`,
// whose folder resolves inside none of `checkouts`, through sessionFolder and appendRows. Every mark appends its row,
// so the newest row of a plan is its last mark, which otherMarks reads, and its first is the one an ancestor's handoff
// cut reads. Readers apply their own limits: the snapshot ignores rows more than 60 seconds ahead of its clock
// (session-links.mjs AHEAD_MS), and an ancestor's rows count only up to its handoff time. An append that would pass
// PLANS_MAX_BYTES rewrites the record as the new row plus the newest earlier rows that fit in half of it, counted as
// serialized JSON lines, which can drop old rows, a plan's only mark included, and a session's repeats of one plan can
// bring that rewrite on: another plan's row of p bytes goes once k repeat rows of r bytes after it pass
// k * r + p > PLANS_MAX_BYTES / 2. `aidrian plan` can mark a name of up to 238 bytes repeatedly, through
// lock generation 99, where `<name>.lock.99.released` fills a 255-byte file name (an edit: 229 bytes for a
// seven-digit process id), so as few as 16 repeats can drop it: 235 `"` and `.md` make a 531-byte row. Longer
// serialized rows give lower floors, so 16 is the lowest `aidrian plan` can reach (docs/project-folder.md#marking-a-plan).
// Returns whether the record holds the mark. Never throws.
export function recordPlanMark({ state, checkouts, session, plan, now = new Date() }) {
  try {
    const row = { at: now.toISOString(), kind: 'plan', plan };
    if (!isPlanRow(row)) return false;
    const folder = sessionFolder(state, session, { checkouts });
    return folder !== null && appendRows(folder, PLANS, [row], { maxBytes: PLANS_MAX_BYTES });
  } catch {
    return false;
  }
}

// What the warning of `aidrian plan` names (lib/plan-cli.mjs) for the plan `plan`, a file name, under the state folder
// `state`: { marks, briefs, unread }. Information only: nothing refuses by it.
//   marks   [{ session, lastMark }], newest first: each other root session whose family marked the plan within
//           OTHER_MARK_WINDOW_MS before `now`, no more than AHEAD_MS after it, `lastMark` its newest such mark as an ISO
//           time. A session's root is the session an OpenCode child was dispatched from, by the dispatch log's
//           `dispatch` rows, `agent_id` to `session_id`, both passing SESSION_ID, and itself when no row maps it. The
//           caller's root, `session`'s, and the sessions its root was handed off from (lineage) are left out: the
//           lineage only drops marks, and none of its ids or times is returned. The log is read only once a mark
//           from another session's folder is found, and a session folder only when its `plans.jsonl` changed within
//           the window.
//   briefs  the paths of at most MAX_BRIEFS handoff briefs, `<state>/handoffs/<BRIEF_FILE>`, changed within the window,
//           newest first, whose text names the plan's file name whole (namesFile), each read through readContainedBrief, which refuses a
//           symlink, another user's file, and one of BRIEF_CAP bytes or more. A brief names no writer session, so
//           none is tied to a mark.
//   unread  what could not be read: a session id, SESSION_FOLDERS, DISPATCH_LOG, also for a log read only in part,
//           a brief's path, or HANDOFF_STORE,
//           which the brief read names when the store is refused or its folder cannot be listed. A refused store
//           also gives the lineage no ancestors, so none is dropped; that read names nothing of its own.
// Ids compare in the case the disk folds to, as lineage compares them. Never throws.
export function otherMarks({ state, checkouts, session, plan, project, config, now = new Date(), readDispatch = () => readLog(project, config) }) {
  const unread = [];
  const note = (what) => {
    if (!unread.includes(what)) unread.push(what);
  };
  const at = now.getTime();
  const since = at - OTHER_MARK_WINDOW_MS;
  const recent = (time) => time >= since && time <= at + AHEAD_MS;
  const caller = typeof session === 'string' && SESSION_ID.test(session) ? session : null;
  let store;
  const storeOf = () => (store ??= openStore(state, { checkouts }));
  let marks = [];
  let briefs = [];
  try {
    const { names, found } = markedRows({ state, checkouts, caller, plan, recent, since, note });
    if (found.length) marks = othersOf(found, { caller, names, store: storeOf, at, rootOf: rootReader(readDispatch, note) });
  } catch {
    note(SESSION_FOLDERS);
  }
  try {
    briefs = briefsNaming(storeOf(), plan, recent, note);
  } catch {
    note(HANDOFF_STORE);
  }
  return { marks, briefs, unread };
}

// The newest recent mark of `plan` in each session folder but the caller's: { names, found }, `names` the folder names
// listed, `found` [{ id, lastMark }], `lastMark` a time in milliseconds. A folder that cannot be read is noted.
function markedRows({ state, checkouts, caller, plan, recent, since, note }) {
  const names = sessionFolderNames(state, { checkouts });
  if (names === null) {
    note(SESSION_FOLDERS);
    return { names: [], found: [] };
  }
  const found = [];
  for (const id of names) {
    if (caller !== null && foldCase(id) === foldCase(caller)) continue;
    const lastMark = newestMark({ state, checkouts, id, plan, recent, since });
    if (lastMark === null) note(id);
    else if (lastMark !== undefined) found.push({ id, lastMark });
  }
  return { names, found };
}

// The newest time of a recent row of `plan` in the folder of the session `id`: undefined for none, or when its
// `plans.jsonl` is not there or last changed before `since`, which costs no folder check, and null when it cannot be read.
function newestMark({ state, checkouts, id, plan, recent, since }) {
  try {
    const stat = lstatSync(path.join(state, 'sessions', id, PLANS), { throwIfNoEntry: false });
    if (stat === undefined || stat.mtimeMs < since) return undefined;
    const { folder, refused } = existingSessionFolder(state, id, { checkouts });
    if (refused) return null;
    if (folder === null) return undefined;
    const rows = readRows(folder, PLANS, { maxBytes: PLANS_MAX_BYTES });
    if (rows === null) return null;
    const times = rows.filter((row) => isPlanRow(row) && row.plan === plan).map((row) => Date.parse(row.at)).filter(recent);
    return times.length ? Math.max(...times) : undefined;
  } catch {
    return null;
  }
}

// The marks of `found` whose root is neither the caller's root nor one of the sessions that root was handed off from,
// one entry a root, with its newest mark, newest first.
function othersOf(found, { caller, names, store, at, rootOf }) {
  const own = caller === null ? null : rootOf(caller);
  const dropped = new Set(own === null ? [] : [foldCase(own)]);
  const rooted = found.map((mark) => ({ ...mark, root: rootOf(mark.id) })).filter(({ root }) => !dropped.has(foldCase(root)));
  // A refused store gives no ancestors (lineage); briefsNaming names it unread.
  if (rooted.length && own !== null) for (const { id } of lineage(store(), own, { now: at, sessionNames: () => names })) dropped.add(foldCase(id));
  const groups = new Map();
  for (const { root, lastMark } of rooted.filter(({ root }) => !dropped.has(foldCase(root)))) {
    const held = groups.get(foldCase(root));
    if (!held || lastMark > held.lastMark) groups.set(foldCase(root), { session: held?.session ?? root, lastMark });
  }
  return [...groups.values()].sort((a, b) => b.lastMark - a.lastMark).map(({ session, lastMark }) => ({ session, lastMark: new Date(lastMark).toISOString() }));
}

// The root of a session id: the session the dispatch log's `dispatch` rows say each child was dispatched from, followed
// up, or the id itself. A row maps only when both its ids pass SESSION_ID. A log that cannot be read maps nothing, noted;
// one read only in part, a line that is no row skipped or a part that rotated on every try (readLog `torn`), maps the
// rows it holds, noted too, since a missing row may leave a child's root unknown.
function rootReader(readDispatch, note) {
  const parents = new Map();
  try {
    const log = readDispatch();
    if (log.torn === true || log.skipped > 0) note(DISPATCH_LOG);
    for (const row of log.rows) {
      if (row.event !== 'dispatch' || typeof row.agent_id !== 'string' || !SESSION_ID.test(row.agent_id)) continue;
      if (typeof row.session_id === 'string' && SESSION_ID.test(row.session_id)) parents.set(foldCase(row.agent_id), row.session_id);
    }
  } catch {
    note(DISPATCH_LOG);
  }
  return (id) => {
    let root = id;
    const seen = new Set();
    while (!seen.has(foldCase(root)) && parents.has(foldCase(root))) {
      seen.add(foldCase(root));
      root = parents.get(foldCase(root));
    }
    return root;
  };
}

// The briefs of the store's handoffs folder that changed recently and name `plan`, newest first, at most MAX_BRIEFS.
function briefsNaming(store, plan, recent, note) {
  if (store.refused) {
    note(HANDOFF_STORE);
    return [];
  }
  let names;
  try {
    names = readdirSync(store.handoffs);
  } catch (error) {
    if (error.code !== 'ENOENT') note(HANDOFF_STORE);
    return [];
  }
  const fresh = names.filter((name) => BRIEF_FILE.test(name) && !hasHidden(name)).flatMap((name) => {
    const file = path.join(store.handoffs, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return stat !== undefined && recent(stat.mtimeMs) ? [{ file, mtimeMs: stat.mtimeMs }] : [];
  }).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const named = [];
  const naming = namesFile(plan);
  for (const { file } of fresh) {
    if (named.length === MAX_BRIEFS) break;
    const read = readContainedBrief(store, file);
    if (read.problem) note(file);
    else if (naming.test(read.bytes.toString('utf8'))) named.push(file);
  }
  return named;
}

// Whether a text names the file `name` whole: right before it the start of the text or a BOUND, a path's `/`,
// whitespace, a quote, a backtick, a bracket, or a Markdown emphasis `*`, so `new-a.md` and `v2+a.md` are no
// reference to `a.md`, while `**a.md**` is, and `_`, a file name's character, is no bound; right after
// it a BOUND, the end of the text, or a `.` that ends a sentence, one the end or a BOUND follows, as in
// `Resume <state>/plans/a.md.`, where `a.md.bak` is another file.
const BOUND = '[\\s/\'"`‘’“”()[\\]{}<>*]';
function namesFile(name) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(String.raw`(?<=^|${BOUND})` + literal + String.raw`(?=$|${BOUND}|\.(?:$|${BOUND}))`, 'u');
}

// The marked candidate groups the `progress` section tries after the checkout and link groups (lib/session-plan-checkouts.mjs
// planCheckouts): the plans the session's own record and its family's name, then each handoff ancestor's handed-down
// rows, nearest first, as `rows`, the snapshot's rowReader, gives them, each read only as its group is pulled. A group
// is `{ marked, listed }`: `marked()` is the Set of plan file names its rows hold, one entry a name, null where the
// session's own file cannot be read, and `listed()` the checkouts `{ path, branch }` git lists, which a marked plan's
// review tie is taken from. No time orders the names: a row's `at` only cuts an ancestor's rows at its hop.
// `members` are the session ids of the session's family its caller names, as the OpenCode cockpit names the sessions
// it loaded (`--member`): their rows join the session's own in the first group, one family, each read through
// `rows.member`, so it passes the checks the session's own rows pass. A member that cannot be read names `progress` in
// `errors`, and the group holds the rows of those that could be.
export function* markedGroups(rows, listed, { members = [], errors = new Set() } = {}) {
  yield { marked: () => familyNames(rows, members, errors), listed };
  for (let index = 0; ; index += 1) {
    const group = rows.ancestor(index, PLANS);
    if (group === null) return;
    yield { marked: () => planNames(group), listed };
  }
}

const planNames = (group) => (group === null ? null : new Set(group.map((row) => row.plan)));

// The plan names of the session's own record and of each member's, null where the session's own cannot be read.
function familyNames(rows, members, errors) {
  const own = rows.own(PLANS);
  if (own === null) return null;
  const read = members.map((id) => rows.member(id, PLANS));
  if (read.includes(null)) errors.add('progress');
  return planNames([own, ...read.filter((group) => group !== null)].flat());
}
