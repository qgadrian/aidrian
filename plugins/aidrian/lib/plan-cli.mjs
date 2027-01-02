// `aidrian plan`: a local plan's status marks, and the records that change no slice.
//
//   aidrian plan set FILE SLICE pending|in_progress|complete|blocked [--note TEXT]
//   aidrian plan set FILE --plan in-progress|complete|blocked
//   aidrian plan record FILE --by WHO (--text TEXT | --text-file FILE)
//   aidrian plan marks FILE
//   aidrian plan adopt FILE
//   aidrian plan status FILE [--json]
//
// `set` changes one slice's `status` line, and with `--note` adds to its `notes` field, or the frontmatter's `status`. `record`
// appends one dated entry to `## Revision history`. Neither touches another byte: the edit works on the plan's own text,
// and never writes YAML again. What a slice must do is planning-agent's, and so are the statuses `ready` and
// `open-questions`, which say a plan is decision-complete, and every plan git tracks.
// For `set` and `record`, exit 0 prints the lines it changed, old and new, and records the session the host names as one that marked the plan
// (markSession), which never changes the plan, the output, or the exit status, then warns on stderr of the other
// sessions that marked the plan recently (warnOthers), which changes neither either. `marks` prints that warning on
// stdout, and takes no lock and writes nothing. `adopt` changes no byte of the plan and takes no lock: it only records
// the session's mark, as a session resuming a handoff brief does for the plan the brief names, so the plan's progress
// shows before its first `set`, then warns as `set` does. It refuses a file and an operand as the others do; with no
// session the host names, or a record refused or not written, it exits 1 with one line, since the record is all it
// does (adoptPlan). `status` reads the plan as `set` finds its slices, takes no lock and writes nothing, and prints
// the frontmatter's status and each slice's id and status, in the plan's order, or with --json one object of them
// (showStatus): the one reader of slice state, so no session parses the file by hand. Exit 2 gives the reason, and writes nothing. An unknown option, an
// invalid config.json, a plan another process keeps locked, or a write the system refuses exits 1, and leaves the plan
// as it was. docs/project-folder.md#marking-a-plan has the rules. Which plan a session no Human attends may edit is the
// write guard's to judge, before the command runs (unattended-shell.mjs planTarget).

import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { today } from './audits.mjs';
import { commandConfig } from './config.mjs';
import { isFile, joinSpelled, readOnce, SESSION_ID, systemPath } from './fs.mjs';
import { runGit, underGit, withoutLocation } from './git.mjs';
import { hasHidden, HIDDEN, plainLine } from './hidden-text.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { LOCKED, withLocks } from './jsonl.mjs';
import { fenceOf, LIST_ITEM } from './markdown-sections.mjs';
import { apply, EMPTY, fieldAt, lineEnd, oneLineValue, outline, ownBlock, refuse, REFUSED, sectionEnd, sliceName, slices, SLICE_STATUSES, statusOf, uncommented } from './plan-file.mjs';
import { projectAt, projectCheckouts, stateDir } from './project.mjs';
import { isPlanRow, OTHER_MARK_WINDOW_MS, otherMarks, recordPlanMark, SESSION_FOLDERS } from './session-plan-marks.mjs';
import { usageLines } from './usage.mjs';

// Without `ready` and `open-questions`: they say the plan is decision-complete, which planning-agent alone asserts.
const PLAN_STATUSES = ['in-progress', 'complete', 'blocked'];

const HISTORY = /^revision history$/iu;
const word = { type: 'string' };
const ACTIONS = {
  set: { options: { project: word, note: word, plan: word }, edit: setEdit },
  record: { options: { project: word, by: word, text: word, 'text-file': word }, edit: recordEdit },
  // Reads alone: no edit, so no lock, and no mark.
  marks: { options: { project: word }, edit: null },
  // No edit and no lock either: the session's mark alone.
  adopt: { options: { project: word }, edit: null },
  // A read of the plan's own text: no lock, no mark, no warning.
  status: { options: { project: word, json: { type: 'boolean' } }, edit: null },
};

export const commands = {
  plan: {
    usage: `set FILE SLICE ${SLICE_STATUSES.join('|')} [--note TEXT] [--project DIR] | set FILE --plan ${PLAN_STATUSES.join('|')} [--project DIR] ` +
      '| record FILE --by WHO (--text TEXT | --text-file FILE) [--project DIR] | adopt FILE [--project DIR] | status FILE [--json] [--project DIR] | marks FILE [--project DIR]',
    about: 'mark a slice or a local plan with its status, or record an outcome that changes no slice in its revision history; --note adds to the notes a slice has, and an empty one clears them; any other line stays as it is; marks names the other sessions that marked the plan recently, and refuses nothing; adopt records this session as one working on the plan and changes no byte of it; status prints the plan\'s status and each slice\'s id and status, and writes nothing',
    run: planCommand,
  },
};

export function planCommand([action, ...args]) {
  try {
    if (!Object.hasOwn(ACTIONS, action ?? '')) refuse(...usageLines('plan', commands.plan.usage, 'usage: '));
    const { options, edit } = ACTIONS[action];
    const { values, positionals: [given, ...rest] } = parseArgs({ args, allowPositionals: true, options });
    if (!given) refuse(`plan ${action} needs the plan file`);
    if (edit === null && rest.length) refuse(`unexpected argument: ${rest[0]}`);
    // Before the project is looked up, which asks git: a bad argument costs no process.
    const make = edit && edit(rest, values);
    const project = projectAt(path.resolve(values.project ?? '.'));
    const config = commandConfig(project);
    const state = stateDir(project, { config });
    const file = planFile(given, state);
    if (action === 'adopt') return adoptPlan(project, config, state, file);
    if (action === 'status') return showStatus(file, values.json === true);
    if (edit === null) return showMarks(project, config, state, file);
    const changes = change(file, make);
    console.log(visible([file, ...(changes.length ? changes.flatMap(shown) : ['nothing to change: the plan holds that already'])]));
    const session = markSession(project, state, file);
    warnOthers(project, config, state, file, session);
    return 0;
  } catch (error) {
    const refused = error.code === REFUSED;
    // A lock held past its wait, or a write the system refuses: the plan is as it was.
    if (!refused && error.code !== LOCKED && error.syscall === undefined) throw error;
    console.error(visible(error.lines ?? [error.message]));
    return refused ? 2 : 1;
  }
}

// Records that the session the host names marked the plan `file`, in its folder under `state` (lib/session-plan-marks.mjs).
// Fail-open: a record that cannot be written changes neither the plan, the output, nor the exit status, and gets one
// line on stderr naming the session. A shell whose host names no session, or an id that fails SESSION_ID, records
// nothing and says nothing, as test-run.mjs reads it: the host names no session to this shell. Returns the session, or
// null when none was read.
function markSession(project, state, file) {
  const session = hostSession();
  if (session === null) return null;
  const failed = recordMark(project, state, file, session);
  if (failed) console.error(visible([`the plan is marked, and not recorded for session ${session}: ${failed}`]));
  return session;
}

// Records the mark of `session` on the plan `file`, the one writer `set`, `record`, and `adopt` share. Returns null
// once the record holds it, else which read or write refused it, in words: recordPlanMark says only whether it holds
// the mark, so the two reads it can fail on are taken first and named apart from the write. Never throws.
function recordMark(project, state, file, session) {
  const plan = path.basename(file);
  if (!isPlanRow({ at: new Date().toISOString(), kind: 'plan', plan })) return 'the session record takes no plan of this file name';
  let checkouts = null;
  try {
    checkouts = projectCheckouts(project);
  } catch {
    // Stays null, and is said below.
  }
  if (!Array.isArray(checkouts)) return 'git could not list the checkouts of the project';
  try {
    if (recordPlanMark({ state, checkouts, session, plan })) return null;
  } catch {
    // Said below, as the write that failed.
  }
  return `this shell cannot write the session's folder under ${state}`;
}

// The session the host names to this shell when it passes SESSION_ID, else null, also when the adapter throws.
function hostSession() {
  try {
    const { session } = sessionIdentity(process.env);
    return typeof session === 'string' && SESSION_ID.test(session) ? session : null;
  } catch {
    return null;
  }
}

// The lines that name what otherMarks found for the plan `file`, and whether the sessions folder could be listed.
// Fail-open: a reader that throws reads as one that found nothing, which it never does (otherMarks never throws).
function otherLines(project, config, state, file, session) {
  let checkouts = null;
  try {
    checkouts = projectCheckouts(project);
  } catch {
    // otherMarks then refuses every folder, and says so.
  }
  const { marks, briefs, unread } = otherMarks({ state, checkouts, session, plan: path.basename(file), project, config });
  const lines = [
    ...marks.map(({ session: id, lastMark }) => `another session marked this plan within ${WINDOW} and may be driving it: ${id}, last mark ${lastMark}`),
    ...briefs.map((brief) => `a recent handoff brief names this plan: ${brief}`),
    ...unread.map((what) => `could not read ${what}`),
  ];
  return { lines, listed: !unread.includes(SESSION_FOLDERS) };
}

const WINDOW = `${OTHER_MARK_WINDOW_MS / (60 * 60 * 1000)} hours`;

// After a mark: the lines of otherLines on stderr, which change neither stdout nor the exit status. Fail-open by its
// own catch: the edit is done, so nothing thrown here, a stderr write that fails included, reaches planCommand's.
function warnOthers(project, config, state, file, session) {
  try {
    const { lines } = otherLines(project, config, state, file, session);
    if (lines.length) console.error(visible(lines));
  } catch {
    // The warning is information; the finished edit stays exit 0.
  }
}

// `aidrian plan marks`: the lines of otherLines on stdout, or that no other session marked the plan. Exit 1 only when
// the sessions folder cannot be listed, said on stderr.
function showMarks(project, config, state, file) {
  const { lines, listed } = otherLines(project, config, state, file, hostSession());
  if (!listed) {
    console.error(visible([`could not list the session folders under ${state}`]));
    return 1;
  }
  console.log(visible(lines.length ? lines : [`no other session marked this plan within ${WINDOW}`]));
  return 0;
}

// `aidrian plan adopt`: the record markSession writes, through the same recordMark, then the warning `set` gives, and
// nothing else. Recording is the whole command, so a shell whose host names no session, and a record refused or not
// written, each exit 1 with one line naming which, rather than passing for a mark.
function adoptPlan(project, config, state, file) {
  const session = hostSession();
  if (session === null) {
    console.error(visible([`${file}: not adopted: the host names no session to this shell`]));
    return 1;
  }
  const failed = recordMark(project, state, file, session);
  if (failed) {
    console.error(visible([`${file}: not adopted for session ${session}: ${failed}`]));
    return 1;
  }
  console.log(visible([file, `adopted for session ${session}`]));
  warnOthers(project, config, state, file, session);
  return 0;
}

// `aidrian plan status`: the plan's frontmatter status, null when it has none, and each slice's id and status, found as
// `set` finds them (ownBlock, statusOf), so a slice `set` would refuse to mark is refused here too, with its reason.
// Text: the file, `plan: <status>`, then one `<id> <status>` line a slice; --json: { file, status, slices: [{ id, status }] }.
function showStatus(file, json) {
  const plan = outline(readPlan(file).text);
  const status = plan.front && fieldAt(plan, plan.front, 'status', 'the frontmatter') !== null ? statusOf(plan, plan.front, 'the frontmatter').value : null;
  const found = slices(plan).map((slice) => ({ id: slice.id, status: statusOf(plan, ownBlock(plan, slice), sliceName(slice)).value }));
  if (json) {
    console.log(JSON.stringify({ file, status, slices: found }));
    return 0;
  }
  console.log(visible([file, `plan: ${status ?? '(none)'}`, ...(found.length ? found.map((slice) => `${slice.id} ${slice.status || '(empty)'}`) : ['no slice'])]));
  return 0;
}

// One change as the command prints it.
const shown = ({ at, old, now }) => [`line ${at + 1}:`, ...old.map((line) => `- ${line}`), ...now.map((line) => `+ ${line}`)];
// Every line the command prints, on either stream: a character that does not show is left out, so no text of a plan, a
// path, or a lock drives a terminal or starts a line of its own.
const visible = (lines) => lines.map((line) => line.replace(HIDDEN, '')).join('\n');

// The plan `given` names, where the system lands through every link, or a refusal. A local plan is a Markdown file directly
// in `<state>/plans/` itself: a subfolder, or a `plans` folder that is a link elsewhere, holds none.
function planFile(given, state) {
  const root = systemPath(path.resolve(state));
  const plans = path.join(root ?? path.resolve(state), 'plans');
  const file = systemPath(joinSpelled(process.cwd(), given));
  if (!file || path.dirname(file) !== plans) refuse(`${given} is not a plan directly in ${plans}: planning-agent edits any other plan, such as one git tracks`);
  if (!isFile(file) || path.extname(file) !== '.md') refuse(`${given} names no plan: no .md file is there`);
  if (tracked(file)) refuse(`${given} may be a file git tracks, and planning-agent edits a plan git tracks`);
  return file;
}

// Whether git tracks `file`, true when git cannot say. `state.dir` may put the state folder inside a checkout.
function tracked(file) {
  if (!underGit(path.dirname(file))) return false;
  const { status } = runGit(['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', path.basename(file)], path.dirname(file), { env: withoutLocation() });
  return status !== 1;
}

// Runs `edit` on the plan's text and writes what it gives, then returns its changes. `edit` runs once before the lock is
// taken, so a refusal leaves no lock file either, and again on the text the lock protects, so a mark another process
// made in between stays.
function change(file, edit) {
  edit(readPlan(file).text);
  return withLocks([file], () => {
    const before = readPlan(file);
    const { text, changes } = edit(before.text);
    if (text !== before.text) replaceFile(file, text, before.mode);
    return changes;
  });
}

// The text of the plan `file`, exactly as its bytes read, and its mode, from one open that follows no link and never
// waits. Bytes that are no UTF-8 would not write back as they were.
function readPlan(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    const text = stat.isFile() ? decoded(readFileSync(fd)) : undefined;
    if (text !== undefined) return { text, mode: stat.mode & 0o777 };
  } catch {
    // Not there, or a link.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return refuse(`${file} cannot be read as a file of UTF-8 text`);
}

// The text of `bytes`, every character as it is encoded, or undefined when they are no UTF-8.
function decoded(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

// Writes `text` over `file` in one rename, with the mode `mode`, set on the open file so no path decides whose it is.
function replaceFile(file, text, mode) {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

const statusEdit = (status, value) => (status.value === value ? [] : [{ at: status.at, remove: 1, insert: [status.write(value)] }]);

// The edit that adds `note` to a block's `notes`, right after its status line when it has none. What the field holds
// stays, as the only record of what earlier sessions found; an empty note alone clears it.
function noteEdit(plan, block, status, note, where) {
  const eol = lineEnd(plan.lines[status.at]);
  const line = `notes: ${JSON.stringify(note)}${eol}`;
  const at = fieldAt(plan, block, 'notes', where);
  if (at === null) return [{ at: status.at + 1, remove: 0, insert: [line] }];
  let end = at + 1;
  while (end < block.to && /^(?:$|[ \t]|-(?:[ \t]|$))/u.test(plan.texts[end])) end += 1;
  if (end < block.to && !/^(?:#|[\w"'][^:]*:(?![^ \t]))/u.test(plan.texts[end])) refuse(`${where} has a notes: field whose end cannot be told`);
  while (plan.texts[end - 1].trim() === '') end -= 1;
  const whole = (insert) => (plan.lines.slice(at, end).join('') === insert ? [] : [{ at, remove: end - at, insert: [insert] }]);
  const value = uncommented(plan.texts[at].slice('notes:'.length).trim());
  const rest = plan.texts.slice(at + 1, end);
  if (note === '' || (rest.length === 0 && EMPTY.test(value))) return whole(line);
  if (rest.length === 0) {
    const old = oneLineValue(value) ?? refuse(cannotAdd(where));
    return old.split('\n').at(-1) === note ? [] : whole(`notes: ${JSON.stringify(old ? `${old}\n${note}` : note)}${eol}`);
  }
  const added = addedLines(value, rest, note) ?? refuse(cannotAdd(where));
  const item = /^ *- +(.*)$/u.exec(rest.at(-1))?.[1];
  return rest.at(-1) === added.at(-1) || (value === '' && item && oneLineValue(uncommented(item)) === note) ? [] : [{ at: end, remove: 0, insert: added.map((text) => `${text}${eol}`) }];
}

const cannotAdd = (where) => `${where} has a notes: value a line cannot be added to; planning-agent edits it, or --note '' clears it first`;

// The lines that add `note` after `rest`, the lines of a list or of a `|` or `>` block. Null for any other value, and for a
// note that would close the code fence the block stands in.
function addedLines(value, rest, note) {
  const first = rest.find((text) => text.trim() !== '');
  const indent = /^ */u.exec(first)[0];
  if (value === '' && /^ *-(?: |$)/u.test(first)) return [`${indent}- ${JSON.stringify(note)}`];
  const text = `${indent}${note.trim()}`;
  if (!/^[|>][+-]?$/u.test(value) || !indent || !note.trim() || fenceOf(text) || !rest.at(-1).startsWith(indent)) return null;
  // `>` joins a line to the one before it, unless an empty line stands between.
  return value.startsWith('>') ? ['', text] : [text];
}

function setEdit(rest, { note, plan: planStatus }) {
  if (planStatus !== undefined) {
    if (rest.length || note !== undefined) refuse('plan set takes --plan STATUS, or a slice and its status, never both, and --note with a slice alone');
    if (!PLAN_STATUSES.includes(planStatus)) refuse(`--plan takes ${PLAN_STATUSES.join(', ')}, not ${JSON.stringify(planStatus)}; planning-agent sets any other`);
    return (text) => planEdit(outline(text), planStatus);
  }
  const [id, value, ...more] = rest;
  if (!id || more.length) refuse('plan set takes one slice and its status, or --plan STATUS');
  if (!SLICE_STATUSES.includes(value)) refuse(`a slice's status is ${SLICE_STATUSES.join(', ')}, not ${JSON.stringify(value ?? '')}`);
  if (note !== undefined && hasHidden(note)) refuse(oneLine('--note'));
  return (text) => sliceEdit(outline(text), id, value, note);
}

const oneLine = (name) => `${name} is one line of text: no line break, tab, or other character that does not show`;

function planEdit(plan, value) {
  if (!plan.front) refuse('the plan has no frontmatter');
  const status = statusOf(plan, plan.front, 'the frontmatter');
  // `in-progress` reads as ready to implement, so it starts only from a plan that is.
  if (value === 'in-progress' && !['ready', 'in-progress'].includes(status.value)) {
    refuse(`--plan in-progress is taken from ready or in-progress, not ${JSON.stringify(status.value)}; planning-agent sets ready`);
  }
  if (value === 'complete') {
    const open = slices(plan).filter((slice) => statusOf(plan, ownBlock(plan, slice), sliceName(slice)).value !== 'complete');
    if (open.length) refuse(`not complete: ${open.map(sliceName).join(', ')}`);
    if (slices(plan).length === 0) refuse('the plan has no slice to read as complete');
  }
  return apply(plan, statusEdit(status, value));
}

function sliceEdit(plan, id, value, note) {
  const all = slices(plan);
  const found = all.filter((slice) => slice.id === id);
  if (found.length === 0) refuse(`the plan has no ${sliceName({ id })}; it has ${all.map((slice) => slice.id).join(', ') || 'none'}`);
  if (found.length > 1) refuse(`the plan has ${found.length} slices named ${JSON.stringify(id)}`);
  const block = ownBlock(plan, found[0]);
  const status = statusOf(plan, block, sliceName({ id }));
  return apply(plan, [...statusEdit(status, value), ...(note === undefined ? [] : noteEdit(plan, block, status, note, sliceName({ id })))]);
}

function recordEdit(rest, { by, text, 'text-file': from }) {
  if (rest.length) refuse(`unexpected argument: ${rest[0]}`);
  if ((text === undefined) === (from === undefined)) refuse('plan record takes --text or --text-file, one of them');
  const who = plainLine(by)?.trim() ?? refuse(`--by names who decided or did what is recorded. ${oneLine('--by')}`);
  const words = text === undefined ? fileWords(from) : textWords(text);
  const entry = [`- ${today()}, ${who}: ${words[0]}`, ...words.slice(1).map((line) => line && `  ${line}`)];
  const html = htmlIn(entry);
  if (html) refuse(`a record takes no HTML tag or comment outside a code span, which could hide what follows it: ${html.trim()}`);
  return (before) => historyEdit(outline(before), entry);
}

function textWords(text) {
  if (text.trim() === '') refuse('the record is empty');
  return [plainLine(text)?.trim() ?? refuse(`${oneLine('--text')}; --text-file takes more lines`)];
}

// A line that would open a heading or a code fence, or underline a heading, even behind list or quote markers.
const MARKERS = /^(?:\s|>|(?:[-*+]|\d+[.)])(?=\s))+/u;
const opensBlock = (line) => /^[\s>]*(?:=+|-+)\s*$/u.test(line) || /^(?:#{1,6}(?:\s|$)|`{3}|~{3})/u.test(line.replace(MARKERS, ''));

// The first line of a record that opens an HTML tag or comment, at its start or in its text, or undefined: raw HTML can hide
// the sections after it. A code span, a pair of single backticks on one line, shows it as text; a record with any other
// backtick has no line whose spans can be told.
function htmlIn(entry) {
  const bare = entry.map((line) => line.replace(/(?<!\\)`[^`]+`/gu, ' '));
  const read = bare.some((line) => line.includes('`')) ? entry : bare;
  return entry.find((_, at) => /<[a-z/!?]/iu.test(read[at]));
}

// The lines of a record's text file. They go in one list item, each after the first indented, so none starts an entry.
function fileWords(from) {
  const { bytes, missing } = readOnce(path.resolve(from));
  const text = bytes && decoded(bytes);
  if (text === undefined) refuse(missing ? `${from} is no file` : `${from} cannot be read as UTF-8 text`);
  if (text.trim() === '') refuse('the record is empty');
  return text.trim().split(/\r?\n/u).map((raw) => {
    const line = raw.trimEnd();
    if (hasHidden(line)) refuse(`${from} holds a tab or another character that does not show`);
    if (opensBlock(line)) refuse(`${from} holds a heading, a code fence, or a line of only dashes or equals signs, which a record takes none of: ${line.trim()}`);
    return line;
  });
}

function historyEdit(plan, entry) {
  const found = plan.headings.filter((heading) => heading.level === 2 && HISTORY.test(heading.title));
  if (found.length > 1) refuse('the plan has more than one Revision history section');
  const end = lineEnd(plan.lines[0]);
  let at = found.length ? sectionEnd(plan, found[0]) : plan.lines.length;
  while (found.length && plan.texts[at - 1].trim() === '') at -= 1;
  const before = plan.texts[at - 1];
  const gap = found.length ? !LIST_ITEM.test(before) && !/^[ \t]+\S/u.test(before) : before.trim() !== '';
  const title = found.length ? [] : ['## Revision history', ''];
  const insert = [...(gap ? [''] : []), ...title, ...entry];
  const result = apply(plan, [{ at, remove: 0, insert: insert.map((line) => `${line}${end}`) }]);
  // A fence the plan leaves open would take the entry, and the new section's heading, as code.
  if (outline(result.text).code.slice(at, at + insert.length).includes(true)) refuse('the plan leaves a code fence open before its end, so a record there would read as code');
  return result;
}
