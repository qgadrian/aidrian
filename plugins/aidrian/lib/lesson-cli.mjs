// `aidrian lesson`: capture a lesson from stdin, then list, resolve, re-tier, or count the lessons in the inbox
// (lesson-inbox.mjs), keep what triage found on a lesson, print the session-start line, and move the plugin lessons of every project on the machine to the
// plugin's inbox. A lesson for the plugin lands in the plugin's inbox; an id is looked up in the project's own inbox,
// then in the plugin's. docs/lessons.md describes every subcommand.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { commandConfig } from './config.mjs';
import { appendRow, readRows, realFile, withLocks } from './jsonl.mjs';
import {
  addRow, ageDays, days, firstLine, FIX_OUTCOMES, fold, homeInbox, inboxPath, KINDS, lastFix, lessons, lessonStats, moveLessons, nudge, oldestText, origin, OUTCOMES, parseCapture,
  pluginInboxPath, projectInboxPath, safeId, similarLessons, TARGETS, TIERS, TRIAGE_FRESH_DAYS, triageOrder, writtenBy,
} from './lesson-inbox.mjs';
import { pluginProjectId, projectAt, projectId, stateRoot } from './project.mjs';
import { usageLines } from './usage.mjs';

const SHOWN_OCCURRENCES = 5;
// What `update --triage -` reads on stdin: what triage found. The first three are required, the rest null when absent.
// The command stamps `at`, `project`, and `target` itself.
const TRIAGE_KEYS = ['existing', 'proposed_end', 'owner', 'expect', 'verdict', 'reason'];
const TRIAGE_REQUIRED = TRIAGE_KEYS.slice(0, 3);
// The fields the command stamps. A record resent from `list --json` carries them; the command's own stamps replace them.
const TRIAGE_STAMPS = ['at', 'project', 'target'];
const ENDS = ['Fix now', 'Issue', 'Merge', 'Reject'];
const VERDICTS = ['declined', 'failed'];

const OPTIONS = {
  project: { type: 'string' },
  tier: { type: 'string' },
  kind: { type: 'string' },
  target: { type: 'string' },
  key: { type: 'string' },
  same: { type: 'string' },
  status: { type: 'string' },
  all: { type: 'boolean' },
  source: { type: 'string' },
  limit: { type: 'string' },
  json: { type: 'boolean' },
  outcome: { type: 'string' },
  link: { type: 'string' },
  expect: { type: 'string' },
  note: { type: 'string' },
  since: { type: 'string' },
  triage: { type: 'string' },
  'dry-run': { type: 'boolean' },
};

const ACTIONS = { add, list, resolve, update, stats, nudge: printNudge, migrate };

export const commands = {
  lesson: {
    usage:
      `add [--tier ${TIERS.join('|')}] [--kind ${KINDS.join('|')}] [--target ${TARGETS.join('|')}] [--key KEY] [--same ID] ` +
      '| list [ID...] [--status open|resolved|all] [--tier T] [--kind K] [--target T] [--source auto|manual] [--limit N] [--json] ' +
      `| resolve ID --outcome ${OUTCOMES.join('|')} --link REF|- [--expect TEXT] ` +
      '| update ID ([--tier T] [--kind K] [--target T] | --expect TEXT|- | --note TEXT|- | --triage -) ' +
      '| stats [--since 30d] [--json] | nudge | migrate [--dry-run] [--json]',
    about: 'capture a lesson from stdin (leading "title:" and "evidence: <ref>" lines, then the note), list, resolve, re-tier, or count them',
    async run(args) {
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
      const [action, ...ids] = positionals;
      if (!Object.hasOwn(ACTIONS, action ?? '')) return fail(usageLines('lesson', commands.lesson.usage, 'usage: ').join('\n'));
      // The same shape the read path enforces, at the one place an id arrives from outside: refused before any inbox is
      // opened, so the answer says nothing about which ids exist, and so no command further in handles one that could
      // carry shell syntax (lesson-inbox.mjs safeId).
      const unsafe = ids.find((id) => !safeId(id));
      if (unsafe !== undefined) return fail(`not a lesson id: ${JSON.stringify(unsafe)}`);
      const project = projectAt(path.resolve(values.project ?? '.'));
      const config = commandConfig(project);
      // Real paths, as homeInbox returns, so one inbox is one string here whatever symlinks its folder goes through.
      const file = realFile(inboxPath(project, config));
      const plugin = pluginInboxPath();
      return ACTIONS[action]({ values, ids, file, plugin: plugin ? realFile(plugin) : file, project, config });
    },
  },
};

// The lesson that holds `id`, from the project's own inbox, else the plugin's: { file, lesson, all, find }, or null.
function locate(id, { file, plugin }) {
  for (const inbox of new Set([file, plugin])) {
    const { lessons: all, find } = fold(readRows(inbox).rows);
    const lesson = find(id);
    if (lesson) return { file: inbox, lesson, all, find };
  }
  return null;
}

// The project id stamped on a row written to `inbox`: rows in the plugin's inbox name the project they came from.
const stampFor = (inbox, ctx) => (inbox === ctx.plugin ? { project: projectId(ctx.project) } : {});

// The inbox whose live lesson holds `key`, or null: the project's own first, then the plugin's, which holds a key for
// this lesson only when it is a plugin lesson, by `--target plugin` or, with no target, by the holder's own target.
// A project lesson never joins a lesson in the plugin's inbox: in the plugin's own checkout that inbox holds its project
// lessons too.
function keyHolder(key, target, { file, plugin }) {
  const holder = (inbox) => lessons(inbox).find((lesson) => lesson.key === key && !lesson.mergedInto);
  if (holder(file)) return file;
  if (plugin === file || (target ?? 'plugin') !== 'plugin') return null;
  const there = holder(plugin);
  return there && (target === 'plugin' || there.target === 'plugin') ? plugin : null;
}

function add({ values, ids, ...ctx }) {
  if (ids.length) return fail(`unexpected argument: ${ids[0]}`);
  const problem = badLabel(values);
  if (problem) return fail(problem);
  const { note, evidence, title } = parseCapture(readFileSync(0, 'utf8'));
  if (values.same !== undefined) {
    if (['tier', 'kind', 'target', 'key'].some((name) => values[name] !== undefined)) {
      return fail('--same records the lesson again and takes no --tier, --kind, --target, or --key; change those with `aidrian lesson update`');
    }
    const where = origin();
    const found = writing(ctx, () => {
      const lesson = locate(values.same, ctx);
      if (lesson) appendRow(lesson.file, { event: 'seen', id: lesson.lesson.id, at: new Date().toISOString(), note, evidence, ...where, ...stampFor(lesson.file, ctx) });
      return lesson;
    });
    if (!found) return fail(`no lesson with id ${values.same}`);
    return report(found.file, found.lesson.id, values.json, found.file === ctx.plugin, ctx);
  }
  if (!note) return fail('the lesson needs a note on stdin, after any "title:" or "evidence: <ref>" lines');
  const from = origin();
  // A known key lands where its lesson is, as --same does; anything else where its target belongs.
  const { where, row } = writing(ctx, () => {
    const held = values.key === undefined ? null : keyHolder(values.key, values.target, ctx);
    const home = held ? { file: held, project: stampFor(held, ctx).project ?? null } : homeInbox(ctx.project, ctx.config, { target: values.target });
    const added = addRow({
      note, evidence, title, tier: values.tier ?? 'P2', kind: values.kind ?? null, target: values.target ?? null, key: values.key ?? null, ...from,
      ...(home.project ? { project: home.project } : {}),
    });
    appendRow(home.file, added);
    return { where: home, row: added };
  });
  return report(where.file, row.id, values.json, where.file === ctx.plugin, ctx);
}

// Runs `write` holding the lock of the project's own inbox and the plugin's, the two that locate and keyHolder read, so
// no lesson move between them runs while it reads and appends (moveLessons).
const writing = (ctx, write) => withLocks([ctx.file, ctx.plugin], write);

// The one line a refused row earns: a count, never the row itself, since another project wrote its contents
// (lesson-inbox.mjs, the refusal in `fold`). Nothing is printed when nothing was refused, so the line is a signal.
export const refusedLine = (refused) =>
  (refused ? `${refused} row${refused === 1 ? '' : 's'} refused in this inbox: an id that is not a lesson id. Report it; it is not triage.` : null);

// Prints where a captured row landed: its lesson's id first, then how often it was seen and what it resembles.
function report(file, id, json, fromPlugin, ctx) {
  const { lessons: all, find } = fold(readRows(file).rows);
  const lesson = find(id);
  const similar = (similarLessons(all, [lesson]).get(lesson.id) ?? []).map(find);
  if (json) {
    console.log(JSON.stringify({ ...view(lesson, ctx), similar: similar.map((other) => other.id) }));
    return 0;
  }
  const lines = [lesson.id];
  if (lesson.seen > 1) lines.push(`Seen ${lesson.seen} times${lesson.reopened && lesson.status === 'open' ? '; it was reopened: the fix did not hold' : ''}.`);
  if (lesson.seen === 1 && similar.length) {
    lines.push(`Similar lessons. If one is the same problem, merge this one into it: aidrian lesson resolve ${lesson.id} --outcome merged --link <id>`);
    for (const other of similar) lines.push(`  ${summary(other, fromPlugin)}`);
  }
  console.log(lines.join('\n'));
  return 0;
}

function list({ values, ids, ...ctx }) {
  const status = values.all ? 'all' : values.status ?? (ids.length ? 'all' : 'open');
  if (!['open', 'resolved', 'all'].includes(status)) return fail('--status must be open, resolved, or all');
  const problem = badLabel(values) ?? (values.source !== undefined && !['auto', 'manual'].includes(values.source) ? '--source must be auto or manual' : null);
  if (problem) return fail(problem);
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (limit !== Infinity && !(Number.isInteger(limit) && limit > 0)) return fail('--limit takes a whole number above 0');
  // Plugin lessons live in the plugin's inbox; every other list reads the project's own.
  const file = values.target === 'plugin' ? ctx.plugin : ctx.file;
  let chosen;
  let refused = 0;
  const similar = new Map();
  // The lessons read from the plugin's inbox, which show the project each came from.
  const fromPlugin = new Set();
  if (ids.length) {
    const found = ids.map((id) => locate(id, ctx));
    const missing = ids.filter((id, index) => !found[index]);
    if (missing.length) return fail(`no lesson with id ${missing.join(', ')}`);
    // Each lookup folds its inbox afresh, so two ids of one lesson are the same file and id, not the same object.
    const unique = [...new Map(found.map((item) => [`${item.file}\n${item.lesson.id}`, item])).values()];
    chosen = unique.map((item) => item.lesson);
    for (const item of unique) {
      similar.set(item.lesson.id, similarLessons(item.all, [item.lesson]).get(item.lesson.id));
      if (item.file === ctx.plugin) fromPlugin.add(item.lesson);
    }
  } else {
    const folded = fold(readRows(file).rows);
    const { lessons: all } = folded;
    refused = folded.refused;
    chosen = all.filter((lesson) => !lesson.mergedInto && (status === 'all' || lesson.status === status))
      .filter((lesson) => ['tier', 'kind', 'target', 'source'].every((name) => values[name] === undefined || lesson[name] === values[name]))
      .sort(triageOrder)
      .slice(0, limit);
    for (const [id, list] of similarLessons(all, chosen)) similar.set(id, list);
    if (file === ctx.plugin) for (const lesson of chosen) fromPlugin.add(lesson);
  }
  if (values.json) {
    const here = projectId(ctx.project);
    console.log(JSON.stringify(chosen.map((lesson) => ({ ...view(lesson, { here }), similar: similar.get(lesson.id) ?? [] }))));
  } else if (!chosen.length) {
    console.log(`no ${status === 'all' ? '' : `${status} `}lessons in ${file}`);
  } else {
    console.log(chosen.map((lesson) => (ids.length ? detail(lesson, similar.get(lesson.id), fromPlugin.has(lesson)) : summary(lesson, fromPlugin.has(lesson)))).join('\n'));
  }
  // After the rows, so it reads as a note about the inbox rather than as one of them. Printed on the empty listing too:
  // an inbox whose every row was refused would otherwise read as an inbox with nothing in it.
  if (!values.json) {
    const line = refusedLine(refused);
    if (line) console.log(line);
  }
  return 0;
}

function resolve({ values, ids, ...ctx }) {
  if (ids.length !== 1) return fail(ids.length ? `unexpected argument: ${ids[1]}` : 'resolve needs the lesson id');
  const [id] = ids;
  if (!OUTCOMES.includes(values.outcome)) return fail(`resolve needs --outcome ${OUTCOMES.join('|')}`);
  const link = values.link === '-' ? readFileSync(0, 'utf8').trim() : values.link?.trim();
  if (values.link === '-' && !link) return fail('--link - read nothing from stdin; pipe the link in or pass --link <ref>');
  if (!link) return fail('resolve needs --link: the commit, pull request, issue, lesson id, or reason it ends in');
  const { problem, file } = writing(ctx, () => {
    const found = locate(id, ctx);
    const lesson = found?.all.find((each) => each.id === id && each.status === 'open');
    if (!lesson) return { problem: `no open lesson with id ${id}` };
    const { find } = found;
    if (values.outcome === 'merged') {
      const target = find(link);
      if (!target) {
        const elsewhere = locate(link, ctx);
        return { problem: elsewhere ? `${link} is in another inbox (${elsewhere.file}); a lesson merges only into one in its own inbox` : `merged needs --link to name a lesson; no lesson with id ${link}` };
      }
      if (target === lesson) return { problem: 'a lesson cannot be merged into itself' };
    }
    appendRow(found.file, { event: 'resolve', id, at: new Date().toISOString(), outcome: values.outcome, link, ...(values.expect ? { expect: values.expect } : {}), ...stampFor(found.file, ctx) });
    return { file: found.file };
  });
  if (problem) return fail(problem);
  if (values.json) console.log(JSON.stringify(view(fold(readRows(file).rows).find(id), ctx)));
  else console.log(`${id} -> ${values.outcome}`);
  return 0;
}

// A lesson whose target changes moves to the inbox homeInbox names for it: the plugin's for `plugin`, and for `project`
// the inbox of the project it came from, which respects that project's `state.dir` when the command runs from there.
// A tier or kind alone moves nothing. `--triage -` records what triage found instead, and changes no label.
// `--expect` and `--note` amend a lesson whose record says something the work since disproved, resolved or not: the
// correction is appended beside what it corrects, with its own date, and nothing is replaced. That is why it lives here
// and not in `resolve`: `resolve` refuses a lesson that is already resolved, and that refusal is what keeps a second
// outcome from being written over the first. An amendment is no second resolution, so it writes no outcome, no link,
// and no resolution row.
function update({ values, ids, ...ctx }) {
  if (ids.length !== 1) return fail(ids.length ? `unexpected argument: ${ids[1]}` : 'update needs the lesson id');
  const problem = badLabel(values);
  if (problem) return fail(problem);
  const changes = Object.fromEntries(['tier', 'kind', 'target'].filter((name) => values[name] !== undefined).map((name) => [name, values[name]]));
  let triage = null;
  let amendment = null;
  if (AMEND_KEYS.some((name) => values[name] !== undefined)) {
    if (values.triage !== undefined) return fail('--expect and --note amend the lesson and take no --triage; record what triage found in an update of its own');
    if (Object.keys(changes).length) return fail('--expect and --note amend the lesson and take no --tier, --kind, or --target; change those in an update of their own');
    const read = readAmendment(values);
    if (read.problem) return fail(read.problem);
    amendment = read.fields;
  } else if (values.triage !== undefined) {
    if (values.triage !== '-') return fail('--triage takes -: pipe the JSON record in on stdin');
    if (Object.keys(changes).length) return fail('--triage - takes no --tier, --kind, or --target; change those in an update of their own');
    const read = readTriage();
    if (read.problem) return fail(read.problem);
    triage = { ...read.record, project: projectId(ctx.project) };
  } else if (!Object.keys(changes).length) {
    return fail('update needs --tier, --kind, --target, --expect, --note, or --triage -');
  }
  // The inbox a target change moves the lesson `held` to, as homeInbox names it, or null when it stays.
  // A lesson in this project's own inbox came from this project, whatever its rows say; one in the plugin's inbox that
  // names no project is the plugin repository's own.
  const destination = (held) => {
    if (!held || !changes.target) return null;
    const from = held.file === ctx.plugin ? held.lesson.project ?? pluginProjectId() : null;
    const home = homeInbox(ctx.project, ctx.config, { target: changes.target, from });
    return home.file === held.file ? null : home;
  };
  // The update row and the move are one write: it holds the locks of the inboxes it reads and of the destination from
  // its read to the move's last row, so a destination it cannot lock leaves nothing written. The destination depends on
  // what the read finds, so a first read names the locks to take in order; should the read under them name another,
  // that lock is taken too before anything is written.
  const guess = destination(locate(ids[0], ctx));
  const result = withLocks([ctx.file, ctx.plugin, guess?.file], () => {
    const held = locate(ids[0], ctx);
    if (!held) return { held };
    const home = destination(held);
    return withLocks([home?.file], () => {
      // An expect line belongs to a fix, the resolution a re-check reads: a lesson with none, whether it was never
      // resolved or ended in an issue or a rejection, has nothing for this correction to reach. The note is correctable
      // whatever the lesson's status.
      if (amendment?.expect && lastFix(held.lesson) === null) {
        return { held, problem: `--expect corrects the expect line of a fix, and ${held.lesson.id} has none: correct its note with --note, or record the line when you resolve it as a fix` };
      }
      const at = new Date().toISOString();
      // Stamps the target the triage saw, for the raw rows; fold() drops the record when the target changes.
      const fields = triage ? { triage: { ...triage, at, target: held.lesson.target } } : amendment ?? changes;
      // An amendment is its own event, so no reader of the raw rows can take it for a label change or a resolution.
      appendRow(held.file, { event: amendment ? 'amend' : 'update', id: held.lesson.id, at, ...fields, ...stampFor(held.file, ctx) });
      const moved = home ? moveLessons(held.file, home.file, [held.lesson.id], { project: home.project }).length > 0 : false;
      const to = moved ? home.file : held.file;
      // The answer is read here, under the locks this write holds, not after them: once they are released another
      // session may move the lesson out of `to`, and a read then would find nothing to report for a row already written.
      return { held, moved, to, now: fold(readRows(to).rows).find(held.lesson.id) };
    });
  });
  if (!result.held) return fail(`no lesson with id ${ids[0]}`);
  if (result.problem) return fail(result.problem);
  const { moved, to, now } = result;
  if (values.json) console.log(JSON.stringify(view(now, ctx)));
  // An amendment shows every correction the lesson now carries, each naming the fix it corrects: what the record said is
  // still in it, so the writer reads the correction next to it and can tell that nothing was overwritten.
  else console.log([summary(now, to === ctx.plugin), ...(amendment ? correctionLines(now) : []), ...(moved ? [`Moved to ${to}`] : [])].join('\n'));
  return 0;
}

// Every correction a lesson carries, each with the resolution it corrects named, for a listing that does not print it
// beneath that resolution itself. A correction to the note alone names none: a note is the lesson's, not a resolution's.
const correctionLines = (lesson) => lesson.amendments
  .flatMap((item) => amendmentLines(lesson, item, { corrects: item.expect ? lesson.resolutions[item.after] ?? null : null }));

// Which fix the resolution at `index` is, counting the fixes alone, from 1.
const fixesUpTo = (lesson, index) => lesson.resolutions.slice(0, index + 1).filter((each) => FIX_OUTCOMES.has(each.outcome)).length;

// The fields `--expect` and `--note` amend. `-` reads the text from stdin, for a correction with newlines in it.
const AMEND_KEYS = ['expect', 'note'];

// The correction an amending update records: { fields }, or { problem } when a field carries no text.
function readAmendment(values) {
  const given = AMEND_KEYS.filter((name) => values[name] !== undefined);
  if (given.filter((name) => values[name] === '-').length > 1) return { problem: 'only one of --expect and --note reads stdin; pass the other as text' };
  const fields = {};
  for (const name of given) {
    const piped = values[name] === '-';
    const text = (piped ? readFileSync(0, 'utf8') : values[name]).trim();
    if (!text) {
      return { problem: piped ? `--${name} - read nothing from stdin; pipe the text in or pass --${name} <text>` : `--${name} takes the text that corrects the lesson` };
    }
    fields[name] = text;
  }
  return { fields };
}

async function stats({ values, ids, file }) {
  if (ids.length) return fail(`unexpected argument: ${ids[0]}`);
  const since = values.since ?? '30d';
  const { parseSince } = await import('./report.mjs');
  let sinceMs;
  try {
    sinceMs = parseSince(since);
  } catch (error) {
    return fail(error.message);
  }
  const { lessons: all, refused } = fold(readRows(file).rows);
  const summary = lessonStats(all, { sinceMs });
  if (values.json) console.log(JSON.stringify({ file, since, refused, ...summary }));
  else console.log(formatStats(summary, { file, since, refused }));
  return 0;
}

export function formatStats(summary, { file, since, refused = 0 }) {
  const { open, window, fixes } = summary;
  const lines = [`Lesson inbox ${file}`];
  if (open.count) {
    const extra = [open.auto && `${open.auto} automatic`, open.reopened && `${open.reopened} reopened`].filter(Boolean);
    lines.push(
      `Open: ${open.count} (${TIERS.map((tier) => `${tier} ${open.tiers[tier]}`).join(', ')}); ` +
        `plugin ${open.targets.plugin}, project ${open.targets.project}, no target ${open.targets.none}` +
        `${extra.length ? `; ${extra.join(', ')}` : ''}; ${oldestText(open.oldest_days)}.`,
    );
  } else {
    lines.push('Open: none.');
  }
  const outcomes = OUTCOMES.filter((outcome) => window.outcomes[outcome]).map((outcome) => `${outcome} ${window.outcomes[outcome]}`);
  const speed = window.median_days_to_resolve === null ? '' : `, median ${Math.round(window.median_days_to_resolve * 10) / 10} days to resolve`;
  lines.push(`Since ${since}: ${window.added} added, ${window.seen_again} seen again, ${window.resolved} resolved${outcomes.length ? ` (${outcomes.join(', ')})` : ''}${speed}.`);
  const held = fixes.filter((fix) => !fix.recurred).length;
  lines.push(`Fixes since ${since}: ${fixes.length}${fixes.length ? `; ${held} held, ${fixes.length - held} recurred` : ''}.`);
  for (const fix of fixes) {
    const verdict = fix.recurred ? `recurred ${fix.recurred === 1 ? 'once' : `${fix.recurred} times`}` : `held ${days(fix.held_days)}`;
    // One fix is one row, and a row is one line: the text each column holds is folded and made visible (oneLine), so no
    // title or expect line can read as a row of its own or act on the terminal.
    lines.push(`  ${fix.id}  ${fix.outcome}  ${day(fix.at)}  ${verdict}  ${oneLine(fix.title)}`);
    // A line names the project whose session wrote it when that is not the one the lesson came from: the plugin's inbox
    // holds the rows of every project on the machine, so a line a re-check reads is never certainly this project's own.
    // An unnamed one is the lesson's own project's, which `list <id>` prints. The name is a row's own text, so it is one
    // display field like the rest (oneLine).
    const by = (from) => (from ? ` from ${oneLine(from)}` : '');
    if (fix.expect) lines.push(`            expect${by(fix.from)}: ${oneLine(fix.expect)}`);
    for (const item of fix.amendments ?? []) lines.push(`            amended ${day(item.at)}${by(item.from)}: ${oneLine(item.expect)}`);
  }
  const line = refusedLine(refused);
  if (line) lines.push(line);
  return lines.join('\n');
}

function printNudge({ file, config }) {
  const line = nudge(file, { config });
  if (line) console.log(line);
  return 0;
}

// Moves every open or resolved plugin lesson out of each project inbox on this machine, the projects in the state root
// and this project's own wherever config.json puts it, into the plugin's inbox. Safe to run again: a moved lesson is
// gone from its project's inbox, and moveLessons never copies a row twice.
function migrate({ values, ids, file, plugin, project, config }) {
  if (ids.length) return fail(`unexpected argument: ${ids[0]}`);
  if (plugin === file && !pluginProjectId()) return fail('the plugin\'s manifest names no repository, so there is no plugin inbox to move lessons to');
  const sources = new Map();
  const root = path.join(stateRoot(), 'projects');
  for (const id of existsSync(root) ? readdirSync(root).sort() : []) {
    const inbox = realFile(projectInboxPath(id));
    if (inbox !== plugin && existsSync(inbox)) sources.set(inbox, id);
  }
  if (file !== plugin && existsSync(file) && !sources.has(file)) sources.set(file, projectId(project));
  const keys = new Map(lessons(plugin).filter((lesson) => lesson.key && !lesson.mergedInto).map((lesson) => [lesson.key, lesson.id]));
  const moves = [];
  for (const [inbox, from] of sources) {
    const { lessons: all, find } = fold(readRows(inbox).rows);
    const chosen = all.filter((lesson) => !lesson.mergedInto && lesson.target === 'plugin');
    if (!chosen.length) continue;
    // A lesson whose key holder there is itself, its rows copied by a move cut short, joins nothing (moveLessons).
    const joins = Object.fromEntries(chosen.filter((lesson) => keys.has(lesson.key) && find(keys.get(lesson.key))?.id !== lesson.id).map((lesson) => [lesson.id, keys.get(lesson.key)]));
    const home = homeInbox(project, config, { target: 'plugin', from });
    const ids = values['dry-run'] ? chosen.map((lesson) => lesson.id) : moveLessons(inbox, home.file, chosen.map((lesson) => lesson.id), { project: home.project });
    for (const lesson of chosen) if (lesson.key && !keys.has(lesson.key)) keys.set(lesson.key, lesson.id);
    moves.push({ project: from, inbox, ids, joins });
  }
  const count = moves.reduce((sum, item) => sum + item.ids.length, 0);
  if (values.json) {
    console.log(JSON.stringify({ plugin, dry_run: Boolean(values['dry-run']), moved: count, projects: moves }));
    return 0;
  }
  const verb = values['dry-run'] ? 'Would move' : 'Moved';
  const lines = [`${verb} ${count} plugin ${count === 1 ? 'lesson' : 'lessons'} to ${plugin}`];
  for (const item of moves) {
    lines.push(`  ${item.project}: ${item.ids.join(', ')}`);
    for (const [id, holder] of Object.entries(item.joins)) lines.push(`    ${id} joins ${holder}, which holds its key there`);
  }
  console.log(lines.join('\n'));
  return 0;
}

// The triage record on stdin: { record }, or { problem } when it is missing or malformed.
function readTriage() {
  const raw = readFileSync(0, 'utf8').trim();
  if (!raw) return { problem: '--triage - read nothing from stdin; pipe the JSON record in' };
  let record = null;
  try {
    record = JSON.parse(raw);
  } catch {
    // Not JSON: the check below names what it needs.
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return { problem: '--triage - needs one JSON object on stdin' };
  if (Object.keys(record).some((key) => !TRIAGE_KEYS.includes(key) && !TRIAGE_STAMPS.includes(key))) return { problem: `--triage - takes only ${TRIAGE_KEYS.join(', ')}` };
  if (TRIAGE_REQUIRED.some((key) => record[key] === undefined)) return { problem: '--triage - needs existing, proposed_end, and owner' };
  // Every record holds all six keys, so a reader never tells a missing one from a null one.
  const full = Object.fromEntries(TRIAGE_KEYS.map((key) => [key, record[key] ?? null]));
  const textOrNull = (value) => value === null || typeof value === 'string';
  const bad = [
    ['existing', 'an array of strings', Array.isArray(full.existing) && full.existing.every((item) => typeof item === 'string')],
    ['proposed_end', `one of ${ENDS.join(', ')}`, ENDS.includes(full.proposed_end)],
    ['owner', 'a string', typeof full.owner === 'string'],
    ['expect', 'a string or null', textOrNull(full.expect)],
    ['verdict', `${VERDICTS.join(', ')}, or null`, full.verdict === null || VERDICTS.includes(full.verdict)],
    ['reason', 'a string or null', textOrNull(full.reason)],
  ].find(([, , ok]) => !ok);
  return bad ? { problem: `--triage - needs ${bad[0]} to be ${bad[1]}` } : { record: full };
}

function badLabel(values) {
  if (values.tier !== undefined && !TIERS.includes(values.tier)) return `--tier must be one of ${TIERS.join(', ')}`;
  if (values.kind !== undefined && !KINDS.includes(values.kind)) return `--kind must be one of ${KINDS.join(', ')}`;
  if (values.target !== undefined && !TARGETS.includes(values.target)) return `--target must be one of ${TARGETS.join(', ')}`;
  return null;
}

// The lesson as `--json` prints it: the latest occurrences only; `seen` counts them all. Its triage record only while it is
// worth reusing: written in this checkout's project, `here` (projectId, computed from `project` when not given), less than
// TRIAGE_FRESH_DAYS ago.
function view(lesson, { here, project, now = Date.now() }) {
  const { triage } = lesson;
  const fresh = triage && ageDays(triage.at, now) < TRIAGE_FRESH_DAYS && triage.project === (here ?? projectId(project));
  return { ...lesson, occurrences: lesson.occurrences.slice(-SHOWN_OCCURRENCES), triage: fresh ? triage : null };
}

// Text from a row as a terminal may show it: every character a reader treats as more than a character - a control
// character, a format character such as a direction mark, and the line and paragraph separators - as its escape, with
// the newline and the tab kept, since the caller lays those out. Every row of these stores is written
// by a session of some project, and the plugin's inbox holds the rows of every project on the machine, so the text a
// listing prints is never this reader's own. The row keeps what was written; `--json` gives it whole.
const visibleText = (text) => String(text)
  .replace(/(?=[\p{Cc}\p{Cf}\p{Zl}\p{Zp}])[^\n\t]/gu, (ch) => `\\x${ch.codePointAt(0).toString(16).padStart(2, '0')}`);

// The same, folded to one line, for a field printed in a row of a table, where a line break of its own would read as
// another row.
const oneLine = (text) => visibleText(text).replace(/\s+/gu, ' ').trim();

// The day a row's `at` names, as a listing shows it. The store takes whatever a row holds, this one included, so the
// date is a display field like any other: ten characters, on one line, with nothing a terminal acts on.
const day = (at) => oneLine(String(at).slice(0, 10));

// `fromPlugin`: the lesson was read from the plugin's inbox, so it names the project it came from.
function summary(lesson, fromPlugin = false) {
  const labels = [lesson.tier, lesson.status === 'open' ? (lesson.reopened ? 'reopened' : 'open') : `resolved: ${lesson.outcome}`];
  if (lesson.seen > 1) labels.push(`x${lesson.seen}`);
  if (lesson.target || lesson.kind) labels.push([lesson.target ?? '-', lesson.kind ?? '-'].join('/'));
  if (lesson.source === 'auto') labels.push('auto');
  if (fromPlugin && lesson.project && lesson.project !== pluginProjectId()) labels.push(`from ${oneLine(lesson.project)}`);
  // Last, where no count can be read into it: it tells a reader of the list that the note or the expect line of this
  // lesson has a correction, so a line it would otherwise follow is read in full first (`list <id>`).
  if (lesson.amendments?.length) labels.push('amended');
  return `${lesson.id}  ${day(lesson.at)}  [${labels.join(' ')}]  ${oneLine(lesson.title)}`;
}

// One correction, as `list <id>` and an amending `update` both print it: its date, the project that wrote it when that
// is not the lesson's own, and the fields it corrects, beside what it corrects rather than over it.
// `corrects` names the resolution the correction belongs to, for a caller that does not print it beneath that
// resolution already.
function amendmentLines(lesson, item, { corrects = null, indent = '' } = {}) {
  // A correction keeps its line breaks, and every line after the first is indented under its field, so a multi-line
  // one reads as one correction and never as another entry (visibleText). `indent` reaches every line of every entry,
  // continuation lines included, so a correction printed under its resolution sits whole inside it.
  const nest = (text) => text.split('\n').map((line) => `${indent}${line}`).join('\n');
  const field = (label, text) => `  ${label}: ${visibleText(text).split('\n').join('\n    ')}`;
  // Whose correction it is, when the plugin's inbox collected it from another project than the lesson came from. The
  // name comes off a row another project wrote, so it is one display field like any other (oneLine).
  const from = writtenBy(lesson, item.project) ? ` from ${oneLine(item.project)}` : '';
  // Which fix it corrects, by its place among the lesson's fixes as well as its outcome and date: two fixes of one day
  // are told apart by nothing else, and the link is free text. The count is of fixes alone, the resolutions `stats`
  // re-checks, so an issue or a rejection between two fixes renumbers neither.
  const fixes = lesson.resolutions.filter((each) => FIX_OUTCOMES.has(each.outcome)).length;
  const about = corrects ? `, corrects the ${corrects.outcome} of ${day(corrects.at)}, fix ${fixesUpTo(lesson, item.after)} of ${fixes}` : '';
  return [
    `amended ${day(item.at)}${from}${about}`,
    ...(item.expect ? [field('expect', item.expect)] : []),
    ...(item.note ? [field('note', item.note)] : []),
  ].map(nest);
}

function detail(lesson, similar = [], fromPlugin = false) {
  // Every line of the record goes through this, so each is indented to the record's column, continuation lines of a
  // multi-line note or correction included, and no text another project wrote can act on the reader's terminal or start
  // a line of its own (visibleText).
  const pad = (text) => visibleText(text).split('\n').map((line) => `          ${line}`.trimEnd()).join('\n');
  const lines = [summary(lesson, fromPlugin)];
  // A header is one line, so every field it holds is one too (oneLine). Only the note, the evidence and the corrections
  // below keep their own line breaks, under the indent `pad` gives them.
  const where = [lesson.agent, lesson.branch].filter(Boolean).map(oneLine).join(' @ ');
  // Labelled, like every other heading of the record, so no stored value can read as one.
  if (where || lesson.session) lines.push(pad(`captured: ${[where, lesson.session && `session ${oneLine(lesson.session)}`].filter(Boolean).join(', ')}`));
  // In the plugin's inbox a lesson that names no project is the plugin repository's own, as every writer there reads it
  // (homeInbox, update's move). With no repository in the manifest there is no plugin inbox at all, so there is nothing
  // to read and nothing to print: such a lesson is its own project's, the one the command runs in.
  if (fromPlugin && (lesson.project || pluginProjectId())) lines.push(pad(`project: ${oneLine(lesson.project ?? pluginProjectId())}`));
  if (lesson.key) lines.push(pad(`key: ${oneLine(lesson.key)}`));
  // Stored text goes under a label, with every line of it indented below that label: a line of a note or an expect line
  // is then never at the column of a heading of this record, so none can read as one.
  const field = (label, text, indent = '') => pad(`${indent}${label}: ${visibleText(text).split('\n').join(`\n${indent}  `)}`);
  lines.push(field('note', lesson.note));
  // A correction to the note alone goes under the note it corrects; one that carries an expect line goes under the
  // resolution it corrects, below, with both its fields, so no reader has to match a correction to a fix by its date.
  const corrections = (keep, indent = '') => lesson.amendments.filter(keep).flatMap((item) => amendmentLines(lesson, item, { indent })).map(pad);
  lines.push(...corrections((item) => !item.expect));
  for (const item of lesson.evidence) lines.push(field('evidence', item));
  for (const item of lesson.occurrences.slice(-SHOWN_OCCURRENCES)) {
    const head = `seen ${day(item.at)}${item.session ? `, session ${oneLine(item.session)}` : ''}${item.note ? `: ${oneLine(firstLine(item.note))}` : ''}`;
    lines.push(pad(head), ...item.evidence.map((ref) => field('evidence', ref, '  ')));
  }
  for (const [index, item] of lesson.resolutions.entries()) {
    // The project that recorded the fix, when another one did: its expect line is a line a re-check reads, so whose it
    // is belongs beside it.
    const by = writtenBy(lesson, item.project) ? ` from ${oneLine(item.project)}` : '';
    lines.push(pad(`${item.outcome} ${day(item.at)}${by}: ${oneLine(item.link)}${item.recurred ? `; seen ${item.recurred} more since` : ''}`));
    if (item.expect) lines.push(field('expect', item.expect, '  '));
    lines.push(...corrections((each) => each.expect && each.after === index, '  '));
  }
  // A correction an older version of the record left with no resolution to sit under is still shown, last.
  lines.push(...corrections((item) => item.expect && lesson.resolutions[item.after] === undefined));
  if (similar.length) lines.push(pad(`similar: ${similar.join(', ')}`));
  return lines.join('\n');
}

function fail(message) {
  console.error(message);
  return 1;
}
