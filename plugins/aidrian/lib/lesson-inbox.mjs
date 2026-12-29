// The lesson inbox: a JSON Lines log in the state folder (lessons/inbox.jsonl), shared by every worktree and clone of the
// repository. A lesson whose target is `plugin` lands in the plugin's inbox instead: the inbox of the plugin's own
// repository on this machine, where its triage reads it, with the project it came from on its rows. Capturing a lesson is one command, cheap enough to run the moment something goes wrong; deciding what it
// becomes is the lesson-triage skill's job, later. docs/lessons.md describes the whole loop. This file reads and folds
// the inbox; lesson-cli.mjs is the `aidrian lesson` command.
//
// The file is only ever appended to, so no session's write can drop another's. Each row is one event on one lesson:
// `add` starts it, `seen` records it again, `update` changes its tier, kind, or target or records its triage, `amend`
// corrects what its note or expect line says without replacing either, `resolve`
// closes it, and `move` takes it out of this inbox after its rows were copied to another (moveLessons).
// fold() replays the rows into the current state of every lesson. An `add` whose `key` an earlier lesson holds is that
// lesson seen again, so automatic signals dedupe without reading the file first. One that also repeats an earlier row's
// `once` is the same event observed again, and adds nothing.

import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { runGit } from './git.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { appendRow, readRows, realFile, sameFile, withLocks } from './jsonl.mjs';
import { pluginProjectId, projectId, stateDir, stateRoot } from './project.mjs';

// P1 blocks or loses work, P2 costs time or tokens, P3 is polish.
export const TIERS = ['P1', 'P2', 'P3'];
// bug: something in place misbehaves. gap: nothing covers the case. improvement: it works and could cost less.
// rule: a judgment worth writing down.
export const KINDS = ['bug', 'gap', 'improvement', 'rule'];
// Who fixes it: this plugin (its agents, skills, hooks, commands) or the project (its knowledge, config, code).
export const TARGETS = ['plugin', 'project'];
// mechanism and rule are fixes; issue hands the work to the tracker; merged names the lesson it repeats.
export const OUTCOMES = ['mechanism', 'rule', 'issue', 'merged', 'rejected'];
// The outcomes that are fixes: the ones `stats` re-checks and counts as held or recurred.
export const FIX_OUTCOMES = new Set(['mechanism', 'rule']);
// An occurrence after one of these reopens the lesson: the fix did not hold, or the rejection was wrong.
// An issue keeps counting without reopening: the tracker owns that work.
const REOPENS = new Set(['mechanism', 'rule', 'rejected']);
// The first version's outcome names.
const RENAMED_OUTCOMES = { duplicate: 'merged', dropped: 'rejected' };
const TITLE_CHARS = 120;
// Lessons whose words match this much are named as similar: cosine of word weights, each word's count damped by a log and
// weighted by how rare it is in the inbox. On 73 real lessons, it put a true duplicate among the top three for 19 of the
// 20 lessons that had one.
const SIMILAR = 0.18;
const DAY_MS = 86_400_000;
// How many days a lesson's triage record stays worth reusing: `--json` shows an older one as null.
export const TRIAGE_FRESH_DAYS = 14;

// The project's own inbox. `config` is the project's config when the caller has it; stateDir reads it otherwise.
export function inboxPath(project, config) {
  return stateInbox(stateDir(project, { config }));
}

// The inbox in the state folder `state`, for a caller that resolved that folder already.
export const stateInbox = (state) => path.join(state, 'lessons', 'inbox.jsonl');

// The inbox of the project `id` in the default state root, or null without an id.
export const projectInboxPath = (id, env = process.env) => (id ? path.join(stateRoot(env), 'projects', id, 'lessons', 'inbox.jsonl') : null);

// The plugin's inbox: the inbox of the plugin's own repository (its manifest's `repository`) in the default state root,
// so a project's plugin lessons reach the plugin's triage from any project on the machine. Null when the manifest names
// no repository; plugin lessons then stay in each project's own inbox.
export const pluginInboxPath = (env = process.env) => projectInboxPath(pluginProjectId(), env);

// The inbox a lesson belongs in, the one rule that add, the automatic signals, update, and migrate all follow:
// { file, project }. A lesson with `target: plugin` belongs in the plugin's inbox; any other in the inbox of the project
// it came from, `from` (a project id; null for the project the command runs in). The project the command runs in uses
// its own inbox, wherever its config.json `state.dir` puts it; another project's is found in the state root, so a move
// back to it respects its `state.dir` only when it runs from that project. `project` is the id to stamp on rows written
// to the plugin's inbox, so triage there knows where each came from; null for any other inbox. The plugin's own
// checkout, whose inbox is the plugin's inbox, stamps its rows there too. `file` is a real path (realFile), so two
// spellings of one inbox, such as a `state.dir` through a symlink, compare equal.
export function homeInbox(project, config, { target = null, from = null } = {}, env = process.env) {
  const plugin = pluginInboxPath(env);
  const here = projectId(project);
  const origin = from ?? here;
  let file;
  if (target === 'plugin' && plugin) file = plugin;
  else if (origin === here) file = inboxPath(project, config);
  else file = projectInboxPath(origin, env);
  file = realFile(file);
  return { file, project: plugin && file === realFile(plugin) ? origin : null };
}

// Leading `title: <text>` and `evidence: <ref>` lines, in any order, blank lines between them allowed; then the note,
// verbatim. A title is for a note whose first line is not one.
export function parseCapture(raw) {
  const lines = raw.split('\n');
  const evidence = [];
  let title = null;
  let index = 0;
  for (; index < lines.length; index += 1) {
    const match = /^(evidence|title):\s*(.*\S)\s*$/u.exec(lines[index]);
    if (match?.[1] === 'evidence') evidence.push(match[2]);
    else if (match) title = match[2];
    else if (lines[index].trim() !== '' || (evidence.length === 0 && title === null)) break;
  }
  return { note: lines.slice(index).join('\n').trim(), evidence, ...(title ? { title } : {}) };
}

// Where a row was written from: the session, the agent, the branch, and the worktree, so triage can find the context.
export function origin({ cwd = process.cwd(), env = process.env } = {}) {
  const git = (args) => {
    const { status, stdout } = runGit(args, cwd);
    return status === 0 ? stdout.trim() || null : null;
  };
  return {
    ...sessionIdentity(env),
    branch: git(['branch', '--show-current']),
    worktree: git(['rev-parse', '--show-toplevel']),
  };
}

// A new lesson's `add` row. `title` is for a lesson whose note does not start with one, such as an automatic signal.
// `once` names the event a keyed row reports, so the same event recorded twice is one occurrence.
export function addRow({ note, evidence = [], tier = 'P2', kind = null, target = null, key = null, once = null, title, source = 'manual', now = new Date(), ...where }) {
  return { event: 'add', id: newId(), at: now.toISOString(), tier, kind, target, key, ...(key && once ? { once } : {}), source, ...(title ? { title } : {}), note, evidence, ...where };
}

export const newId = () => randomBytes(4).toString('hex');

// An id this store will carry. `newId` makes eight hex characters, but the inbox is a file: a row's id is whatever is
// written there, and every id a session ever handles comes back out of it through `fold` rather than out of the
// generator. Ids reach command lines - `aidrian lesson list <id>`, and the OpenCode body whose one permitted
// substitution is an id - so the shape is enforced where rows are read and where a command takes one as an argument,
// not where they are made. Deliberately wider than `newId`'s output, since older rows and project fixtures hold shorter
// and hyphenated ids, and narrow enough that no id can carry a character a shell reads as syntax, a leading `-` that
// would be read as an option, or a path segment.
const ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/u;
export const safeId = (id) => typeof id === 'string' && ID.test(id) && !id.includes('..');

// Moves the lessons `ids` from the inbox `from` to the inbox `to`: copies every row that belongs to each, the rows of the
// ids keyed or merged into it included, in their order, then appends a `move` row for each to `from`, which takes it out
// of that inbox. `project` is stamped on each copied row that names none. A row a lesson in `to` already holds is not
// copied again, so a move cut short and run again copies nothing twice; a lesson moved out of `to` earlier holds none
// there, so it moves back whole.
// The move holds the lock of both inboxes (withLocks) from its first read to its last `move` row, and so does every
// writer of a lesson inbox from the read its row depends on to its append: a row for a moving lesson lands before the
// move reads `from`, and travels with it, or after the move, where its writer finds the lesson in `to`.
// A lesson whose key a lesson in `to` already holds joins that lesson: only its occurrences go, its `add` rows (each
// carrying the key, so they land on the holder) and its `seen` rows. Its own updates, amendments, and resolutions stay behind, so the
// holder keeps its labels, amendments, and status; an occurrence dated after the holder's fix reopens it, as any occurrence does.
// A holder that is the moving lesson itself, its rows copied by a move cut short, is no other lesson: the move resumes
// and copies the rest.
// Returns the ids moved.
export function moveLessons(from, to, ids, { project = null, now = new Date() } = {}) {
  // One inbox under two spellings is no move: its `move` rows would take the lessons out of the only inbox they are in.
  if (sameFile(from, to) || !ids.length) return [];
  return withLocks([from, to], () => {
    const { rows } = readRows(from);
    const { find } = fold(rows);
    const moving = new Set(ids.filter((id) => find(id)?.id === id));
    const there = readRows(to).rows;
    const { lessons: thereLessons, find: held } = fold(there);
    const present = new Set(there.filter((row) => row.event !== 'move' && typeof row.id === 'string' && held(row.id)).map((row) => JSON.stringify(row)));
    const joining = new Map([...moving].map((id) => find(id)).map((lesson) => [lesson.id, joinedKey(lesson, thereLessons, find)]).filter(([, key]) => key));
    // A lesson that left this inbox before and came back holds its rows twice: before its last `move` row, and as the
    // copies after it. Only the copies are its current rows.
    const started = new Set();
    const lastMove = new Map(rows.map((row, index) => [row, index]).filter(([row]) => row.event === 'move').map(([row, index]) => [row.id, index]));
    rows.forEach((row, index) => {
      const owner = typeof row.id === 'string' && row.event !== 'move' ? find(row.id)?.id : null;
      if (!moving.has(owner) || index < (lastMove.get(owner) ?? -1)) return;
      // A first-version row with no `event` is its id's `add` when it is the first row of that id, and a resolution after.
      const event = row.event ?? (started.has(row.id) ? 'resolve' : 'add');
      started.add(row.id);
      const key = joining.get(owner);
      if (key && event !== 'add' && event !== 'seen') return;
      const joined = key && event === 'add' ? { ...row, event, key, status: undefined } : row;
      const copy = JSON.stringify(project && !joined.project ? { ...joined, project } : joined);
      if (present.has(copy)) return;
      appendRow(to, JSON.parse(copy));
      present.add(copy);
    });
    const into = path.basename(path.dirname(path.dirname(to)));
    for (const id of moving) appendRow(from, { event: 'move', id, at: now.toISOString(), to: into });
    return [...moving];
  });
}

// The key by which `lesson`, from an inbox whose fold gives `find`, joins a live lesson among `held`, the lessons of
// another inbox; null when none there holds its key, or the one that does is this lesson itself: an id that leads to it
// here, copied there by a move cut short.
function joinedKey(lesson, held, find) {
  if (!lesson.key) return null;
  const holder = held.find((other) => other.key === lesson.key && !other.mergedInto);
  return holder && find(holder.id)?.id !== lesson.id ? lesson.key : null;
}

// Every lesson in capture order, as fold() leaves it.
export function lessons(file) {
  return fold(readRows(file).rows).lessons;
}

// Replays the rows into { lessons, find }. find(id) follows merges and keyed occurrences to the lesson that holds the id.
// Rows from the first version have no `event`: the first row of an id adds the lesson, and one with `status: resolved`
// resolves it, whether it is the same row or a later one.
export function fold(rows) {
  const byId = new Map();
  const alias = new Map();
  const byKey = new Map();
  // Every `key` and `once` pair already recorded: a later row with the same pair is the same event.
  const events = new Set();
  // Rows this fold would not take, counted so a reader hears about them. See the refusal below.
  let refused = 0;
  const find = (id) => {
    let current = id;
    for (let hops = 0; alias.has(current) && hops < 100; hops += 1) current = alias.get(current);
    return byId.get(current) ?? null;
  };
  // A moved lesson leaves this inbox whole: every id that leads to it, the lessons merged into it, their keys, and their
  // events, so its rows copied back later start it again.
  const forget = (lesson) => {
    const members = [...alias.keys()].filter((id) => find(id) === lesson);
    for (const gone of [lesson, ...members.map((id) => byId.get(id)).filter(Boolean)]) {
      if (gone.key && byKey.get(gone.key) === gone.id) byKey.delete(gone.key);
      if (gone.key) for (const item of events) if (item.startsWith(`${gone.key}\n`)) events.delete(item);
    }
    for (const id of members) {
      alias.delete(id);
      byId.delete(id);
    }
    byId.delete(lesson.id);
  };
  for (const row of rows) {
    // Fails closed on the shape: a row whose id could carry shell syntax never becomes a lesson, so it can never be
    // listed, resolved, dispatched or substituted into a command. The inbox is a file, and this is the only path out of
    // it, so this is where the guarantee every id-bearing command depends on is actually made.
    // Counted, not silent. Failing closed is right; vanishing without a word is not, in the one store whose purpose is
    // that a problem is not lost and which every project on the machine writes into. `readRows` already returns the
    // count of lines it could not parse, and this follows it: a count, never a per-row error and never the row's own
    // contents, since another project wrote them. At zero it costs nothing and makes a future non-zero visible.
    // A row with no id at all is a structurally incomplete row, not an id that failed the shape: it is skipped as it
    // always was, and it is not counted below, because the count's line says an id was refused and that would be false
    // of it. The torn and idless rows a reader can already see are `readRows`' own `skipped`.
    if (typeof row.id !== 'string' || row.id === '') continue;
    if (!safeId(row.id)) {
      refused += 1;
      continue;
    }
    const event = row.event ?? (byId.has(row.id) || alias.has(row.id) ? null : 'add');
    if (event === 'add' && !byId.has(row.id) && !alias.has(row.id)) {
      const owner = typeof row.key === 'string' && byKey.has(row.key) ? find(byKey.get(row.key)) : null;
      const once = typeof row.key === 'string' && typeof row.once === 'string' && row.once ? `${row.key}\n${row.once}` : null;
      if (owner) {
        alias.set(row.id, owner.id);
        if (!events.has(once)) {
          addOccurrence(owner, occurrence(row));
          staleTriage(owner, row);
        }
        if (once) events.add(once);
      } else if (typeof row.note === 'string') {
        const lesson = newLesson(row);
        byId.set(lesson.id, lesson);
        if (lesson.key) byKey.set(lesson.key, lesson.id);
        if (once) events.add(once);
      }
    } else if (event === 'seen') {
      const lesson = find(row.id);
      if (lesson) {
        addOccurrence(lesson, occurrence(row));
        staleTriage(lesson, row);
      }
    } else if (event === 'update') {
      const lesson = find(row.id);
      if (lesson) {
        // A new target is another owner's call: the triage made for the old one no longer holds.
        if (TARGETS.includes(row.target) && row.target !== lesson.target) lesson.triage = null;
        Object.assign(lesson, labels(row, lesson));
        if (isRecord(row.triage)) lesson.triage = row.triage;
      }
    } else if (event === 'amend') {
      // A correction to what the record says, read beside what it corrects. It is not a second resolution and never
      // stands in for one: it writes only `amendments`, so the note, the expect line, the outcome, the link, the status
      // and every resolution row stay exactly as they were, and a reader sees the original, the correction, and the
      // date of each. An amendment on a lesson that was never resolved corrects its note alone; `expect` then has
      // nothing to correct yet, and the row still records what the writer found.
      const lesson = find(row.id);
      // `after` is the fix the correction belongs to, by replay order rather than by its date, so two rows written in
      // the same millisecond still belong where they were written; null for a lesson with no fix yet. It is the latest
      // fix, not the latest resolution: an expect line is read by a re-check, and `stats` re-checks the fixes, so a
      // correction recorded while an `issue` or a rejection stands corrects the fix that line came from.
      // `project` is the project whose session wrote the correction, kept because the plugin's inbox holds the rows of
      // every project on the machine: a reader of a correction sees whose it is, as it does for the lesson itself.
      const amendment = {
        at: row.at ?? null,
        expect: amendText(row.expect),
        note: amendText(row.note),
        after: lesson ? lastFix(lesson) : null,
        project: typeof row.project === 'string' && row.project ? row.project : null,
      };
      if (lesson && (amendment.expect || amendment.note)) {
        lesson.amendments.push(amendment);
        // A corrected note names another cause, so the triage made on the old one no longer holds: the next triage reads
        // the lesson again, as it does after an occurrence later than the record (staleTriage).
        if (amendment.note) lesson.triage = null;
      }
    } else if (event === 'move') {
      const lesson = byId.get(row.id);
      if (lesson && !lesson.mergedInto) forget(lesson);
    }
    if (event === 'resolve' || (row.event === undefined && row.status === 'resolved')) {
      const lesson = byId.get(row.id);
      if (lesson && !lesson.mergedInto) applyResolution(lesson, row, find, alias);
    }
  }
  return { lessons: [...byId.values()], find, refused };
}

function newLesson(row) {
  const note = row.note.trim();
  return {
    id: row.id,
    at: row.at ?? null,
    title: cut(typeof row.title === 'string' && row.title.trim() ? row.title : firstLine(note)),
    note,
    ...labels(row, { tier: 'P2', kind: null, target: null }),
    key: typeof row.key === 'string' && row.key ? row.key : null,
    source: row.source === 'auto' ? 'auto' : 'manual',
    evidence: texts(row.evidence),
    session: row.session ?? null,
    agent: row.agent ?? row.role ?? null,
    branch: row.branch ?? null,
    worktree: row.worktree ?? null,
    project: typeof row.project === 'string' && row.project ? row.project : null,
    status: 'open',
    seen: 1,
    lastAt: row.at ?? null,
    occurrences: [],
    merged: [],
    mergedInto: null,
    outcome: null,
    link: null,
    expect: null,
    resolvedAt: null,
    reopened: 0,
    resolutions: [],
    amendments: [],
    triage: null,
  };
}

// The text an `amend` row carries for a field, or null: an amendment says something, so an empty string corrects nothing.
const amendText = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// An occurrence later than the lesson's triage record makes the record stale: triage reads the lesson again.
function staleTriage(lesson, row) {
  if (lesson.triage && typeof row.at === 'string' && !(row.at <= lesson.triage.at)) lesson.triage = null;
}

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// The tier, kind, and target a row sets, each only when valid; `base` keeps the rest.
function labels(row, base) {
  return {
    tier: TIERS.includes(row.tier) ? row.tier : base.tier,
    kind: KINDS.includes(row.kind) ? row.kind : base.kind,
    target: TARGETS.includes(row.target) ? row.target : base.target,
  };
}

function occurrence(row) {
  const note = typeof row.note === 'string' ? row.note.trim() : '';
  return { id: row.id, at: row.at ?? null, note: note || null, evidence: texts(row.evidence), session: row.session ?? null, agent: row.agent ?? null, project: row.project ?? null };
}

// One more occurrence. Every occurrence after the latest resolution counts against it, including those after it reopened
// the lesson; the first one after a fix or a rejection reopens it. Occurrences merged in from an older lesson keep their
// own time, so an old duplicate never reopens a fix.
function addOccurrence(lesson, item) {
  lesson.occurrences.push(item);
  lesson.seen += item.seen ?? 1;
  if (item.at && (!lesson.lastAt || item.at > lesson.lastAt)) lesson.lastAt = item.at;
  const last = lesson.resolutions.at(-1);
  if (!last || !item.at || item.at <= last.at) return;
  last.recurred += 1;
  if (lesson.status !== 'resolved' || !REOPENS.has(last.outcome)) return;
  Object.assign(lesson, { status: 'open', outcome: null, link: null, expect: null, resolvedAt: null, reopened: lesson.reopened + 1 });
}

function applyResolution(lesson, row, find, alias) {
  const outcome = RENAMED_OUTCOMES[row.outcome] ?? row.outcome;
  if (!OUTCOMES.includes(outcome)) return;
  const at = row.resolvedAt ?? row.at ?? null;
  const link = typeof row.link === 'string' && row.link ? row.link : null;
  if (outcome === 'merged') {
    const target = link ? find(link) : null;
    if (target && target !== lesson) {
      alias.set(lesson.id, target.id);
      lesson.mergedInto = target.id;
      target.merged.push(lesson.id);
      // Accepted residual: a merged lesson's own corrections stay on its record, as its updates and resolutions do, so
      // the holder shows the note it was captured with and not the correction to it. Carrying them over would need each
      // one to name the occurrence it belongs to, a mechanism for a case a correction answers better: amend the holder.
      // The merged lesson and its occurrences are occurrences of the target: any later than its triage record clears it.
      const items = [{ id: lesson.id, at: lesson.at, note: lesson.note, evidence: lesson.evidence, session: lesson.session, agent: lesson.agent, seen: 1 }];
      // Moved, not copied: each occurrence lives on one lesson, so totals over every lesson count it once.
      items.push(...lesson.occurrences.splice(0));
      for (const item of items) {
        addOccurrence(target, item);
        staleTriage(target, item);
      }
    }
  }
  const expect = typeof row.expect === 'string' && row.expect ? row.expect : null;
  // `project` is the project whose session resolved it, kept for the same reason an amendment keeps it: in the plugin's
  // inbox another project may have recorded this fix, and its expect line is a line a re-check reads.
  const project = typeof row.project === 'string' && row.project ? row.project : null;
  lesson.resolutions.push({ at, outcome, link, expect, project, recurred: 0 });
  Object.assign(lesson, { status: 'resolved', outcome, link, expect, resolvedAt: at, triage: null });
}

// For each lesson in `targets`, the ids of up to three others among `all` whose words match it, best first.
export function similarLessons(all, targets = all) {
  const pool = all.filter((lesson) => !lesson.mergedInto);
  const docs = new Map(pool.map((lesson) => [lesson.id, words(lesson.source === 'auto' ? `${lesson.title}\n${lesson.note}` : lesson.note)]));
  const df = new Map();
  for (const terms of docs.values()) for (const term of new Set(terms)) df.set(term, (df.get(term) ?? 0) + 1);
  const vectors = new Map();
  for (const [id, terms] of docs) {
    const tf = new Map();
    for (const term of terms) tf.set(term, (tf.get(term) ?? 0) + 1);
    const vector = new Map([...tf].map(([term, n]) => [term, (1 + Math.log(n)) * Math.log(1 + docs.size / df.get(term))]));
    vectors.set(id, { vector, norm: Math.hypot(...vector.values()) });
  }
  const cosine = (a, b) => {
    let dot = 0;
    for (const [term, weight] of a.vector) dot += weight * (b.vector.get(term) ?? 0);
    return a.norm && b.norm ? dot / (a.norm * b.norm) : 0;
  };
  const out = new Map();
  for (const lesson of targets) {
    const mine = vectors.get(lesson.id);
    const scored = mine ? pool.filter((other) => other.id !== lesson.id).map((other) => [other.id, cosine(mine, vectors.get(other.id))]) : [];
    out.set(lesson.id, scored.filter(([, score]) => score >= SIMILAR).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id));
  }
  return out;
}

const STOP_WORDS = new Set(
  ('the and that this with for from was were are but not its into when what which then than have has had also only each any all ' +
    'one two three four five six they them their there here after before while would could should because about over under same ' +
    'other more most less very been being does did done just like can will must never always still even yet such per via onto ' +
    'upon our your').split(' '),
);
const words = (text) => (String(text).toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []).filter((word) => !STOP_WORDS.has(word));

// Open lessons first, then by tier, then oldest first.
export function triageOrder(a, b) {
  return (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || String(a.at).localeCompare(String(b.at));
}

// The SessionStart line, or '' when no lesson is open. It escalates, naming why, when a P1 is open, when more than
// `lessons.maxOpen` are open, or when the oldest is older than `lessons.maxAgeDays`; 0 turns either limit off.
export function nudge(file, { command = 'aidrian', config, now = Date.now() } = {}) {
  const open = lessons(file).filter((lesson) => lesson.status === 'open');
  if (!open.length) return '';
  const { maxOpen, maxAgeDays } = config.lessons;
  const oldest = Math.max(0, ...open.map((lesson) => ageDays(lesson.at, now)).filter(Number.isFinite));
  const p1 = open.filter((lesson) => lesson.tier === 'P1').length;
  const reasons = [];
  if (p1) reasons.push(`${p1} P1 open`);
  if (maxOpen && open.length > maxOpen) reasons.push(`${open.length} open, over ${maxOpen}`);
  if (maxAgeDays && oldest > maxAgeDays) reasons.push(`the oldest is ${days(oldest)} old, over ${maxAgeDays}`);
  const notice = reasons.length
    ? `Lesson inbox needs triage: ${reasons.join('; ')}. Tell ${config.names.human} once, then go on with the task.`
    : `Lesson inbox: ${open.length} open (${tierCounts(open)}), ${oldestText(oldest)}.`;
  return `${notice} \`${command} lesson list\` shows open lessons in order. Only a person starts triage, in a separate session.`;
}

export const ageDays = (at, now) => Math.floor((now - Date.parse(at)) / DAY_MS);
export const days = (n) => (n === 1 ? '1 day' : `${n} days`);
export const oldestText = (n) => (n ? `the oldest ${days(n)} old` : 'the oldest from today');
const tierCounts = (list) => TIERS.map((tier) => [tier, list.filter((lesson) => lesson.tier === tier).length]).filter(([, n]) => n).map(([tier, n]) => `${tier} ${n}`).join(', ');

// Counts for `aidrian lesson stats`: what is open, what moved since `sinceMs`, and whether the fixes since then held.
export function lessonStats(all, { sinceMs = 0, now = Date.now() } = {}) {
  const live = all.filter((lesson) => !lesson.mergedInto);
  const open = live.filter((lesson) => lesson.status === 'open');
  const after = (at) => Date.parse(at) >= sinceMs;
  const resolutions = all.flatMap((lesson) => lesson.resolutions.map((resolution, index) => ({ lesson, index, ...resolution }))).filter((item) => after(item.at));
  const toResolve = resolutions.map((item) => (Date.parse(item.at) - Date.parse(item.lesson.at)) / DAY_MS).filter(Number.isFinite);
  const fixes = resolutions.filter((item) => FIX_OUTCOMES.has(item.outcome));
  return {
    open: {
      count: open.length,
      tiers: Object.fromEntries(TIERS.map((tier) => [tier, open.filter((lesson) => lesson.tier === tier).length])),
      targets: { plugin: open.filter((l) => l.target === 'plugin').length, project: open.filter((l) => l.target === 'project').length, none: open.filter((l) => !l.target).length },
      auto: open.filter((lesson) => lesson.source === 'auto').length,
      reopened: open.filter((lesson) => lesson.reopened).length,
      oldest_days: open.length ? Math.max(...open.map((lesson) => ageDays(lesson.at, now)).filter(Number.isFinite), 0) : null,
    },
    window: {
      added: live.filter((lesson) => after(lesson.at)).length,
      seen_again: live.flatMap((lesson) => lesson.occurrences).filter((item) => after(item.at)).length,
      resolved: resolutions.length,
      outcomes: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, resolutions.filter((item) => item.outcome === outcome).length])),
      median_days_to_resolve: median(toResolve),
    },
    fixes: fixes.map((item) => ({
      id: item.lesson.id,
      title: item.lesson.title,
      outcome: item.outcome,
      at: item.at,
      link: item.link,
      expect: item.expect,
      // The project whose session wrote this line, when that is not the one the lesson came from; null otherwise, which
      // a reader reads as the lesson's own project (`writtenBy`).
      from: writtenBy(item.lesson, item.project),
      // The corrections to this fix's expect line: the amendments written after it and before the next resolution, if
      // any. The line itself stays as it was recorded, so a reader sees what was expected and what it became.
      amendments: expectAmendments(item),
      recurred: item.recurred,
      held_days: item.recurred ? null : ageDays(item.at, now),
    })),
  };
}

// The expect lines that correct the resolution `item`, oldest first: each amendment names the index of the fix that was
// the latest when the rows were replayed (`after`), so no two rows of one millisecond, and no clock, decide which fix it
// belongs to.
const expectAmendments = (item) => item.lesson.amendments
  .filter((amendment) => amendment.expect && amendment.after === item.index)
  .map(({ at, expect, project }) => ({ at, expect, from: writtenBy(item.lesson, project) }));

// The index of the lesson's latest fix among its resolutions, or null when it has none: what an expect line corrects.
export const lastFix = (lesson) => {
  for (let index = lesson.resolutions.length - 1; index >= 0; index -= 1) if (FIX_OUTCOMES.has(lesson.resolutions[index].outcome)) return index;
  return null;
};

// The project to name on a line of the record: the one whose session wrote it, when that is not the project the lesson
// came from; null when it is, or when the row names none, which is the same thing. A project's own inbox is written by
// that project alone, and every row in the plugin's inbox carries its project, so an unnamed writer is the lesson's own
// project in both.
export const writtenBy = (lesson, project) => (project && project !== lesson.project ? project : null);

export const firstLine = (text) => String(text).split('\n').find((line) => line.trim() !== '')?.trim() ?? '';
const cut = (text) => (text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text);
const texts = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
