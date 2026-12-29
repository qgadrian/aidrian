import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS, pluginRepository } from '../plugins/aidrian/lib/config.mjs';
import { appendRow, realFile } from '../plugins/aidrian/lib/jsonl.mjs';
import { commands, formatStats } from '../plugins/aidrian/lib/lesson-cli.mjs';
import { fold, lessonStats, moveLessons, nudge, parseCapture, pluginInboxPath, similarLessons, triageOrder } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { pluginProjectId } from '../plugins/aidrian/lib/project.mjs';
import { cliCall } from './cli-call.mjs';
import { verifyPolls, withLockClock } from './jsonl-lock-clock.mjs';

const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const DAY = 86_400_000;
const NOW = Date.parse('2026-10-29T12:00:00Z');
const at = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

// A git repository with an `origin`, and an empty state folder for it. `run` runs a lesson command in the test's process
// (test/cli-call.mjs), `pipe` gives it text on stdin, and
// `runProcess` runs one as a process where only a process shows the behaviour,
// docs/test-processes.md#commands-in-the-tests-process, each with why.
function setup(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-lessons-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@example.test:acme/notes.git']);
  const env = { ...process.env, XDG_STATE_HOME: path.join(base, 'state'), CLAUDE_CODE_AGENT: 'planner', CLAUDE_CODE_SESSION_ID: 'session-1' };
  const run = (args) => cliCall(['lesson', ...args], { cwd: repo, env });
  const pipe = (args, input) => cliCall(['lesson', ...args], { cwd: repo, input, env });
  const runProcess = (args) => spawnSync(CLI, ['lesson', ...args], { cwd: repo, encoding: 'utf8', env });
  const inbox = async () => path.join((await cliCall(['state'], { cwd: repo, env })).stdout.trim(), 'lessons/inbox.jsonl');
  const rows = async () => readFileSync(await inbox(), 'utf8').trim().split('\n').filter((line) => line.startsWith('{"')).map((line) => JSON.parse(line));
  const json = async (args) => JSON.parse((await run([...args, '--json'])).stdout);
  const add = async (note, args = []) => (await pipe(['add', ...args], note)).stdout.split('\n')[0];
  return { base, repo, env, run, pipe, runProcess, inbox, rows, json, add };
}

// Another checkout in the same state folder: `remote` is its origin, such as the plugin's own repository. Commands run in it
// as in `setup`, and `inbox` is its own inbox.
async function checkout({ base, env }, name, remote) {
  const repo = path.join(base, name);
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', remote]);
  const run = (args) => cliCall(['lesson', ...args], { cwd: repo, env });
  const pipe = (args, input) => cliCall(['lesson', ...args], { cwd: repo, input, env });
  const json = async (args) => JSON.parse((await run([...args, '--json'])).stdout);
  const add = async (note, args = []) => (await pipe(['add', ...args], note)).stdout.split('\n')[0];
  const inbox = async () => path.join((await cliCall(['state'], { cwd: repo, env })).stdout.trim(), 'lessons/inbox.jsonl');
  const id = path.basename(path.dirname(path.dirname(await inbox())));
  return { repo, run, pipe, json, add, inbox, id };
}

const readRowsOf = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

const lesson = (id, daysAgo, extra = {}) => ({ event: 'add', id, at: at(daysAgo), tier: 'P2', note: `lesson ${id}`, ...extra });
const config = (lessons = {}) => ({ ...DEFAULTS, lessons: { ...DEFAULTS.lessons, ...lessons } });

test('parseCapture takes leading evidence lines, blank lines between them, then the note verbatim', () => {
  assert.deepEqual(parseCapture('evidence: a.mjs\n\nevidence:   https://x.test/?a=1&b=2  \nthe note\n  line two\n'), {
    note: 'the note\n  line two',
    evidence: ['a.mjs', 'https://x.test/?a=1&b=2'],
  });
  assert.deepEqual(parseCapture('\nevidence: not evidence after a blank first line'), { note: 'evidence: not evidence after a blank first line', evidence: [] });
  assert.deepEqual(parseCapture('title: the short title\nevidence: a.mjs\n\nthe note\ntitle: kept in the note\n'), {
    note: 'the note\ntitle: kept in the note', evidence: ['a.mjs'], title: 'the short title',
  }, 'a leading title line is the title, in any order with the evidence lines');
});

test('add takes a leading title line as the title, never as part of the note', async (t) => {
  const { json, add } = setup(t);
  await add('title: plugin lessons never reach the plugin triage\nevidence: x.jsonl\nThe longer story.');
  assert.deepEqual((await json(['list'])).map((row) => [row.title, row.note, row.evidence]), [['plugin lessons never reach the plugin triage', 'The longer story.', ['x.jsonl']]]);
});

test('a plugin lesson lands in the plugin\'s inbox, names its project, and the plugin\'s checkout lists it', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const other = await checkout(consumer, 'other', 'git@example.test:acme/other.git');
  const notes = path.basename(path.dirname(path.dirname(await consumer.inbox())));
  assert.equal(plugin.id, pluginProjectId(), 'the plugin\'s checkout has the id its manifest gives, so every project finds its inbox');
  const id = await consumer.add('the worktree hook blocked a branch switch in a linked worktree', ['--target', 'plugin', '--kind', 'bug']);
  const local = await consumer.add('our docs miss the deploy step', ['--target', 'project']);
  assert.deepEqual((await consumer.rows()).map((row) => row.id), [local], 'only the project lesson is in the project\'s inbox');
  assert.deepEqual(readRowsOf(await plugin.inbox()).map((row) => [row.id, row.target, row.project]), [[id, 'plugin', notes]]);
  assert.deepEqual((await consumer.json(['list'])).map((row) => row.id), [local]);
  assert.deepEqual((await plugin.json(['list'])).map((row) => [row.id, row.project]), [[id, notes]], 'the plugin\'s triage reads it');
  assert.match((await plugin.run(['list'])).stdout, new RegExp(`^${id}  .*\\[P2 open plugin/bug from ${notes}\\]  the worktree hook`));
  assert.match((await plugin.run(['list', id])).stdout, new RegExp(`\\n {10}project: ${notes}\\n`));
  assert.deepEqual((await consumer.json(['list', '--target', 'plugin'])).map((row) => row.id), [id], '--target plugin reads the plugin\'s inbox from any project');
  // --same, the similar names, and a key all match against the plugin's inbox, where the lesson is.
  assert.equal((await consumer.pipe(['add', '--same', id], 'evidence: log.txt\nagain\n')).stdout, `${id}\nSeen 2 times.\n`);
  assert.deepEqual(readRowsOf(await plugin.inbox()).at(-1).project, notes);
  const similar = (await other.pipe(['add', '--target', 'plugin'], 'the worktree hook blocked a branch switch inside a linked worktree again')).stdout;
  assert.match(similar, new RegExp(`Similar lessons\\. .*\\n  ${id}  `), 'a lesson from another project is compared with the plugin\'s inbox');
  const keyed = await consumer.add('first', ['--target', 'plugin', '--key', 'hook-deny:x']);
  assert.equal((await other.pipe(['add', '--target', 'plugin', '--key', 'hook-deny:x'], 'second')).stdout, `${keyed}\nSeen 2 times.\n`, 'one key is one lesson across projects');
  assert.equal((await consumer.run(['resolve', id, '--outcome', 'mechanism', '--link', 'abc1234'])).stdout, `${id} -> mechanism\n`, 'an id resolves in the inbox that holds it');
  assert.deepEqual((await plugin.json(['list', id])).map((row) => [row.status, row.seen]), [['resolved', 2]]);
  assert.equal(existsSync(await other.inbox()), false, 'a project that only captured plugin lessons has no inbox of its own');
});

test('update moves a lesson whose target changes: into the plugin\'s inbox, and back to the project it came from', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const notes = path.basename(path.dirname(path.dirname(await consumer.inbox())));
  const id = await consumer.add('evidence: a.txt\nthe review agent missed a finding', ['--tier', 'P3']);
  await consumer.pipe(['add', '--same', id], 'again');
  const moved = await consumer.run(['update', id, '--target', 'plugin']);
  assert.match(moved.stdout, new RegExp(`^${id}  .*\\[P3 open x2 plugin/- from ${notes}\\]  the review agent missed a finding\\nMoved to ${await plugin.inbox()}\\n$`));
  assert.deepEqual(await consumer.json(['list']), []);
  assert.deepEqual((await plugin.json(['list'])).map((row) => [row.id, row.seen, row.evidence, row.project, row.target]), [[id, 2, ['a.txt'], notes, 'plugin']]);
  const back = await plugin.run(['update', id, '--target', 'project']);
  assert.match(back.stdout, new RegExp(`\\nMoved to ${await consumer.inbox()}\\n$`));
  assert.deepEqual(await plugin.json(['list']), []);
  assert.deepEqual((await consumer.json(['list'])).map((row) => [row.id, row.seen, row.target]), [[id, 2, 'project']]);
  assert.doesNotMatch((await consumer.run(['list'])).stdout, / from /, 'back in its own project, it names no project of origin');
  assert.match((await consumer.run(['update', id, '--target', 'plugin'])).stdout, /\nMoved to /, 'and into the plugin\'s inbox again');
  assert.deepEqual((await plugin.json(['list'])).map((row) => [row.id, row.seen]), [[id, 2]]);
});

test('a project with state.dir gets its lesson back in that folder when the move runs from its checkout', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const own = path.join(consumer.base, 'own-state');
  mkdirSync(path.join(consumer.repo, '.aidrian'));
  writeFileSync(path.join(consumer.repo, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: own } }));
  assert.equal(await consumer.inbox(), path.join(own, 'lessons/inbox.jsonl'));
  const id = await consumer.add('the planner skipped a step', ['--target', 'plugin']);
  assert.deepEqual((await plugin.json(['list'])).map((row) => row.id), [id]);
  const back = await consumer.run(['update', id, '--target', 'project']);
  assert.match(back.stdout, new RegExp(`\\nMoved to ${await consumer.inbox()}\\n$`));
  assert.deepEqual((await consumer.json(['list'])).map((row) => [row.id, row.target]), [[id, 'project']]);
  assert.deepEqual(await plugin.json(['list']), []);
});

test('a state.dir that reaches the plugin\'s inbox through a symlink is one inbox: add runs at once, update moves nothing', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const real = path.dirname(path.dirname(await plugin.inbox()));
  mkdirSync(real, { recursive: true });
  const link = path.join(consumer.base, 'plugin-state');
  symlinkSync(real, link);
  mkdirSync(path.join(plugin.repo, '.aidrian'));
  writeFileSync(path.join(plugin.repo, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: link } }));
  assert.equal(await plugin.inbox(), path.join(link, 'lessons/inbox.jsonl'), 'its own inbox is the plugin\'s, spelled through the link');
  const started = Date.now();
  const added = await plugin.pipe(['add', '--target', 'plugin'], 'a plugin lesson');
  assert.deepEqual([added.status, added.stderr], [0, '']);
  assert.ok(Date.now() - started < 3000, `add took ${Date.now() - started} ms`);
  assert.deepEqual(readdirSync(path.join(real, 'lessons')).filter((name) => name.includes('.lock')).sort(), ['inbox.jsonl.lock.1', 'inbox.jsonl.lock.1.released'], 'one lock, taken once');
  const id = await plugin.add('a project lesson', ['--target', 'project']);
  const moved = await plugin.run(['update', id, '--target', 'plugin']);
  assert.deepEqual([moved.status, /Moved to/.test(moved.stdout)], [0, false], 'the lesson is already in the inbox its target names');
  assert.deepEqual((await plugin.json(['list', id])).map((row) => [row.id, row.target]), [[id, 'plugin']], 'and it is still there');
});

test('only a new target moves a lesson; list shows a lesson once for two of its ids; a known key lands where its lesson is', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  // A plugin lesson an earlier version left in the project's own inbox: a new tier leaves it there.
  appendRow(await consumer.inbox(), { event: 'add', id: 'cccc0001', at: new Date().toISOString(), tier: 'P2', target: 'plugin', note: 'left behind', evidence: [] });
  assert.doesNotMatch((await consumer.run(['update', 'cccc0001', '--tier', 'P1'])).stdout, /Moved to/);
  assert.deepEqual((await consumer.json(['list'])).map((row) => [row.id, row.tier]), [['cccc0001', 'P1']]);
  const kept = await consumer.add('kept lesson about the review agent');
  const dup = await consumer.add('a duplicate of the review agent lesson');
  await consumer.run(['resolve', dup, '--outcome', 'merged', '--link', kept]);
  assert.deepEqual((await consumer.json(['list', kept, dup])).map((row) => row.id), [kept], 'a lesson and the one merged into it list once');
  const keyed = await plugin.add('blocked', ['--target', 'plugin', '--key', 'hook-deny:y']);
  const before = readFileSync(await consumer.inbox(), 'utf8');
  assert.equal((await consumer.pipe(['add', '--key', 'hook-deny:y'], 'blocked again')).stdout, `${keyed}\nSeen 2 times.\n`, 'with no --target, the key finds the plugin\'s lesson');
  assert.equal(readFileSync(await consumer.inbox(), 'utf8'), before);
});

test('migrate moves every plugin lesson out of each project inbox, whole, and a second run changes nothing', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const other = await checkout(consumer, 'other', 'git@example.test:acme/other.git');
  const notes = path.basename(path.dirname(path.dirname(await consumer.inbox())));
  const old = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  // Rows an earlier version wrote: plugin lessons in the project's own inbox.
  const own = await consumer.inbox();
  const write = (row) => appendRow(own, row);
  write({ event: 'add', id: 'aaaa0001', at: old(9), tier: 'P1', kind: 'bug', target: 'plugin', key: null, source: 'manual', note: 'plugin bug', evidence: ['e1'] });
  write({ event: 'seen', id: 'aaaa0001', at: old(8), note: 'again', evidence: ['e2'] });
  write({ event: 'add', id: 'aaaa0002', at: old(8), tier: 'P2', kind: null, target: 'project', key: null, source: 'manual', note: 'a duplicate, merged in', evidence: [] });
  write({ event: 'resolve', id: 'aaaa0002', at: old(7), outcome: 'merged', link: 'aaaa0001' });
  write({ event: 'resolve', id: 'aaaa0001', at: old(6), outcome: 'mechanism', link: 'abc1234', expect: 'no more' });
  write({ event: 'add', id: 'aaaa0003', at: old(5), tier: 'P2', kind: 'gap', target: 'plugin', key: 'hook-deny:pr-body', source: 'auto', note: 'blocked', evidence: [] });
  write({ event: 'add', id: 'aaaa0004', at: old(4), tier: 'P2', kind: 'gap', target: 'plugin', key: 'hook-deny:pr-body', source: 'auto', note: 'blocked', evidence: [] });
  write({ event: 'add', id: 'aaaa0005', at: old(5), tier: 'P3', kind: null, target: 'project', key: null, source: 'manual', note: 'project lesson', evidence: [] });
  write({ event: 'add', id: 'aaaa0006', at: old(5), tier: 'P3', kind: null, target: 'plugin', key: null, source: 'manual', note: 'plugin lesson merged into a project one', evidence: [] });
  write({ event: 'resolve', id: 'aaaa0006', at: old(4), outcome: 'merged', link: 'aaaa0005' });
  write({ event: 'add', id: 'aaaa0007', at: old(3), tier: 'P2', kind: null, target: null, key: null, source: 'manual', note: 'no target', evidence: [] });
  write({ event: 'add', id: 'aaaa0008', at: old(3), tier: 'P2', kind: null, target: 'project', key: null, source: 'manual', note: 'retargeted', evidence: [] });
  write({ event: 'update', id: 'aaaa0008', at: old(2), target: 'plugin' });
  appendRow(await other.inbox(), { event: 'add', id: 'bbbb0001', at: old(2), tier: 'P2', target: 'plugin', note: 'from the other project', evidence: [] });
  // The plugin's inbox already holds the key of one of them.
  const holder = await plugin.add('blocked here too', ['--target', 'plugin', '--key', 'hook-deny:pr-body']);
  const before = readFileSync(own, 'utf8');

  // As a process, so the migrate command stays tested through bin/aidrian's own entry.
  const dry = consumer.runProcess(['migrate', '--dry-run']);
  assert.equal(dry.stdout.split('\n')[0], `Would move 4 plugin lessons to ${await plugin.inbox()}`);
  assert.match(dry.stdout, new RegExp(`\\n  ${notes}: aaaa0001, aaaa0003, aaaa0008\\n    aaaa0003 joins ${holder}, which holds its key there\\n  other-[0-9a-f]{8}: bbbb0001\\n$`));
  assert.equal(readFileSync(own, 'utf8'), before, 'a dry run writes nothing');

  const first = await consumer.json(['migrate']);
  assert.deepEqual([first.moved, first.projects.map((item) => [item.project, item.ids])], [4, [[notes, ['aaaa0001', 'aaaa0003', 'aaaa0008']], [other.id, ['bbbb0001']]]]);
  assert.deepEqual((await consumer.json(['list', '--all'])).map((row) => row.id).sort(), ['aaaa0005', 'aaaa0007'], 'project lessons, and the one merged into one, stay');
  assert.equal((await consumer.json(['list', 'aaaa0006']))[0].id, 'aaaa0005');
  const [fixed] = await plugin.json(['list', 'aaaa0001']);
  assert.deepEqual(
    [fixed.id, fixed.seen, fixed.evidence, fixed.occurrences.map((item) => item.note), fixed.status, fixed.outcome, fixed.expect, fixed.merged, fixed.project],
    ['aaaa0001', 3, ['e1'], ['again', 'a duplicate, merged in'], 'resolved', 'mechanism', 'no more', ['aaaa0002'], notes],
  );
  assert.equal((await plugin.json(['list', 'aaaa0002']))[0].id, 'aaaa0001', 'the duplicate merged into it moved with it');
  const [keyed] = await plugin.json(['list', 'aaaa0003']);
  assert.deepEqual([keyed.id, keyed.seen], [holder, 3], 'a key the plugin\'s inbox holds takes the moved lesson as seen again');
  assert.deepEqual((await plugin.json(['list', 'aaaa0008'])).map((row) => [row.id, row.target, row.project]), [['aaaa0008', 'plugin', notes]]);
  assert.deepEqual((await plugin.json(['list', 'bbbb0001'])).map((row) => row.project), [other.id]);

  const files = async () => [own, await other.inbox(), await plugin.inbox()].map((file) => readFileSync(file, 'utf8'));
  const after = await files();
  assert.equal((await consumer.run(['migrate'])).stdout, `Moved 0 plugin lessons to ${await plugin.inbox()}\n`);
  assert.deepEqual(await files(), after, 'a second run writes nothing');

  // A move cut short after its copies and before its move rows copies nothing twice when it runs again.
  // (aaaa0003 is left out: it joined the holder, so its rows there are rewritten as occurrences.)
  const cut = path.join(consumer.base, 'cut.jsonl');
  writeFileSync(cut, before);
  const plugged = readFileSync(await plugin.inbox(), 'utf8');
  assert.deepEqual(moveLessons(cut, await plugin.inbox(), ['aaaa0001', 'aaaa0003', 'aaaa0008'], { project: notes }), ['aaaa0001', 'aaaa0003', 'aaaa0008']);
  assert.equal(readFileSync(await plugin.inbox(), 'utf8'), plugged);
});

test('a project key never joins a lesson in the plugin\'s inbox, and a plugin-inbox lesson with no project stays there', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  // The plugin's checkout keeps its own project lessons in the plugin's inbox.
  const theirs = await plugin.add('their project lesson', ['--target', 'project', '--key', 'docs-gap']);
  const mine = await consumer.add('our project lesson', ['--target', 'project', '--key', 'docs-gap']);
  assert.notEqual(mine, theirs);
  assert.deepEqual((await consumer.json(['list'])).map((row) => [row.id, row.key]), [[mine, 'docs-gap']], 'it lands in the consumer\'s own inbox');
  assert.deepEqual((await plugin.json(['list', theirs])).map((row) => row.seen), [1]);
  const untargeted = await consumer.add('again, with no target', ['--key', 'docs-gap']);
  assert.equal(untargeted, mine, 'with no target, the project\'s own lesson holds the key');
  rmSync(await consumer.inbox());
  assert.notEqual(await consumer.add('with no target and no lesson here', ['--key', 'docs-gap']), theirs, 'a project lesson in the plugin\'s inbox never holds it');
  // A lesson in the plugin's inbox that names no project is the plugin repository's own: a move to `project` keeps it there.
  appendRow(await plugin.inbox(), { event: 'add', id: 'ffff0001', at: new Date().toISOString(), tier: 'P2', target: 'plugin', note: 'unstamped', evidence: [] });
  const kept = await consumer.run(['update', 'ffff0001', '--target', 'project']);
  assert.doesNotMatch(kept.stdout, /Moved to/);
  assert.deepEqual((await plugin.json(['list', 'ffff0001'])).map((row) => row.target), ['project']);
  assert.deepEqual((await consumer.json(['list'])).map((row) => row.id).includes('ffff0001'), false);
  // And the record says so, so a line of it that names no project still has a writer a reader can name.
  assert.match((await plugin.run(['list', 'ffff0001'])).stdout, new RegExp(`\\n {10}project: ${pluginProjectId()}\\n`));
});

test('a lesson that joins a holder by key brings only its occurrences: the holder keeps its labels and its fix', (t) => {
  const { base } = setup(t);
  const from = path.join(base, 'from.jsonl');
  const to = path.join(base, 'to.jsonl');
  const old = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  // The holder: added P3, raised to P2, then fixed, all after the moving lesson's own rows.
  appendRow(to, { event: 'add', id: 'dddd0001', at: old(9), tier: 'P3', kind: 'gap', target: 'plugin', key: 'hook-deny:z', source: 'auto', note: 'held', evidence: [] });
  appendRow(to, { event: 'update', id: 'dddd0001', at: old(3), tier: 'P2' });
  appendRow(to, { event: 'resolve', id: 'dddd0001', at: old(2), outcome: 'mechanism', link: 'abc1234' });
  // The moving lesson: P1 by its own update, rejected, with a duplicate merged into it; every row older than the fix.
  appendRow(from, { event: 'add', id: 'eeee0001', at: old(8), tier: 'P3', kind: 'bug', target: 'plugin', key: 'hook-deny:z', source: 'auto', note: 'moving', evidence: ['e1'] });
  appendRow(from, { event: 'seen', id: 'eeee0001', at: old(7), note: 'again', evidence: [] });
  appendRow(from, { event: 'add', id: 'eeee0002', at: old(6), tier: 'P2', target: 'project', note: 'a duplicate', evidence: [] });
  appendRow(from, { event: 'resolve', id: 'eeee0002', at: old(6), outcome: 'merged', link: 'eeee0001' });
  appendRow(from, { event: 'update', id: 'eeee0001', at: old(5), tier: 'P1', kind: 'rule' });
  appendRow(from, { event: 'resolve', id: 'eeee0001', at: old(4), outcome: 'rejected', link: 'noise' });
  assert.deepEqual(moveLessons(from, to, ['eeee0001'], { project: 'notes-1' }), ['eeee0001']);
  const { lessons: all, find } = fold(readRowsOf(to));
  const holder = find('dddd0001');
  assert.deepEqual(
    [holder.tier, holder.kind, holder.status, holder.outcome, holder.reopened, holder.seen],
    ['P2', 'gap', 'resolved', 'mechanism', 0, 4],
    'the holder keeps its tier, kind, and fix, and counts the moved add, seen, and duplicate as occurrences',
  );
  assert.deepEqual([find('eeee0001').id, find('eeee0002').id], ['dddd0001', 'dddd0001'], 'the moved ids find the holder');
  assert.deepEqual(all.map((lesson) => lesson.id), ['dddd0001'], 'no lesson of its own, open or merged, is left in the inbox');
  assert.deepEqual(readRowsOf(to).slice(3).map((row) => [row.event, row.id, row.key]), [
    ['add', 'eeee0001', 'hook-deny:z'], ['seen', 'eeee0001', undefined], ['add', 'eeee0002', 'hook-deny:z'],
  ], 'no update or resolve row is copied');
  assert.deepEqual(moveLessons(from, to, ['eeee0001']), [], 'a second move finds nothing to move');
});


// Another process that holds `file`'s lock (jsonl.mjs withLocks), as every inbox writer does from its read to its append:
// it takes the lock, says so, waits `ms`, appends `row` to `file`, and lets the lock go. `ready` settles once it holds the
// lock, `done` when it exits.
function lockHolder(file, row, ms = 400) {
  const jsonl = JSON.stringify(path.resolve(import.meta.dirname, '../plugins/aidrian/lib/jsonl.mjs'));
  const code = `const { writeSync, appendFileSync } = await import('node:fs');
const { withLocks } = await import(${jsonl});
const [file, row] = process.argv.slice(1);
withLocks([file], () => {
  writeSync(1, 'locked\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms});
  appendFileSync(file, row + '\\n');
});`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, file, JSON.stringify(row)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise((resolve) => child.on('close', resolve));
  const ready = new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    done.then((status) => reject(new Error(`the lock holder exited ${status} before it held the lock`)));
  });
  return { ready, done };
}

// Holds `file`'s lock for this test's process, which stays alive while a command waits on it: the lock's next
// generation, naming this pid on this host. Returns that generation's file.
function holdLock(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const numbers = readdirSync(path.dirname(file)).map((name) => name.startsWith(`${path.basename(file)}.lock.`) && /\.lock\.(\d+)$/u.exec(name)?.[1]).filter(Boolean).map(Number);
  const name = `${file}.lock.${Math.max(0, ...numbers) + 1}`;
  writeFileSync(name, `${JSON.stringify({ pid: process.pid, host: hostname(), nonce: 'test' })}\n`);
  return name;
}

test('a move cut short after only a keyed lesson\'s add row resumes on the next run: the lesson arrives whole', (t) => {
  const { base } = setup(t);
  const from = path.join(base, 'notes-1/lessons/inbox.jsonl');
  const to = path.join(base, 'plugin-1/lessons/inbox.jsonl');
  const old = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  const added = { event: 'add', id: 'eeee0001', at: old(9), tier: 'P3', kind: 'bug', target: 'plugin', key: 'hook-deny:z', source: 'auto', note: 'moving', evidence: [] };
  appendRow(from, added);
  appendRow(from, { event: 'seen', id: 'eeee0001', at: old(8), note: 'again', evidence: [] });
  appendRow(from, { event: 'update', id: 'eeee0001', at: old(7), tier: 'P1' });
  appendRow(from, { event: 'resolve', id: 'eeee0001', at: old(6), outcome: 'mechanism', link: 'abc1234' });
  // The first run copied the add row, as a move stamps it, and stopped.
  appendRow(to, { ...added, project: 'notes-1' });
  assert.deepEqual(moveLessons(from, to, ['eeee0001'], { project: 'notes-1' }), ['eeee0001']);
  const moved = fold(readRowsOf(to)).find('eeee0001');
  assert.deepEqual(
    [moved.id, moved.tier, moved.seen, moved.status, moved.outcome, moved.link],
    ['eeee0001', 'P1', 2, 'resolved', 'mechanism', 'abc1234'],
    'its own seen, update, and resolve rows follow: a holder that is the lesson itself is no other lesson to join',
  );
  assert.deepEqual(readRowsOf(to).map((row) => row.event), ['add', 'seen', 'update', 'resolve'], 'nothing is copied twice');
  assert.equal(fold(readRowsOf(from)).find('eeee0001'), null);
});

test('migrate after a move cut short names no lesson as joining itself, and moves the rest of it', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const notes = path.basename(path.dirname(path.dirname(await consumer.inbox())));
  const old = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  const added = { event: 'add', id: 'aaaa0003', at: old(5), tier: 'P3', kind: 'gap', target: 'plugin', key: 'hook-deny:pr-body', source: 'auto', note: 'blocked', evidence: [] };
  appendRow(await consumer.inbox(), added);
  appendRow(await consumer.inbox(), { event: 'update', id: 'aaaa0003', at: old(4), tier: 'P1' });
  appendRow(await consumer.inbox(), { event: 'resolve', id: 'aaaa0003', at: old(3), outcome: 'rule', link: 'docs/x.md' });
  appendRow(await plugin.inbox(), { ...added, project: notes });
  assert.doesNotMatch((await consumer.run(['migrate', '--dry-run'])).stdout, /joins/);
  const moved = await consumer.json(['migrate']);
  assert.deepEqual(moved.projects.map((item) => [item.ids, item.joins]), [[['aaaa0003'], {}]]);
  assert.deepEqual((await plugin.json(['list', 'aaaa0003', '--all'])).map((row) => [row.id, row.tier, row.status, row.outcome]), [['aaaa0003', 'P1', 'resolved', 'rule']]);
  assert.deepEqual(await consumer.json(['list', '--all']), []);
});

test('a row another process appends while a move runs reaches the destination, never only the inbox it left', async (t) => {
  const { base } = setup(t);
  const from = path.join(base, 'notes-1/lessons/inbox.jsonl');
  const to = path.join(base, 'plugin-1/lessons/inbox.jsonl');
  appendRow(from, { event: 'add', id: 'eeee0001', at: new Date().toISOString(), tier: 'P2', target: 'plugin', note: 'moving', evidence: [] });
  // The writer read the lesson in `from` and holds the lock until its seen row is appended; the move starts meanwhile.
  const writer = lockHolder(from, { event: 'seen', id: 'eeee0001', at: new Date().toISOString(), note: 'written during the move', evidence: [] });
  await writer.ready;
  assert.deepEqual(moveLessons(from, to, ['eeee0001']), ['eeee0001']);
  await writer.done;
  const moved = fold(readRowsOf(to)).find('eeee0001');
  assert.deepEqual([moved?.seen, moved?.occurrences.map((item) => item.note)], [2, ['written during the move']]);
  assert.equal(fold(readRowsOf(from)).find('eeee0001'), null);
  assert.deepEqual(readdirSync(path.dirname(from)).filter((name) => name.includes('.lock')).sort(), ['inbox.jsonl.lock.2', 'inbox.jsonl.lock.2.released'], 'the move took the lock after the writer and released it');
});

test('every lesson command that writes waits for the inbox lock: resolve, add --same, and update', async (t) => {
  const consumer = setup(t);
  const id = await consumer.add('to resolve');
  const inbox = await consumer.inbox();
  // As processes: each starts while the lock holder runs, and waits on its lock beside this test, and add --same reads stdin.
  const later = (args, input = '') => new Promise((resolve) => {
    const child = spawn(CLI, ['lesson', ...args], { cwd: consumer.repo, env: consumer.env });
    child.on('close', resolve);
    child.stdin.end(input);
  });
  for (const [args, input] of [[['resolve', id, '--outcome', 'rejected', '--link', 'x']], [['add', '--same', id], 'again'], [['update', id, '--tier', 'P1']]]) {
    const holder = lockHolder(inbox, { event: 'seen', id, at: new Date().toISOString(), note: 'held', evidence: [] });
    await holder.ready;
    const status = later(args, input);
    await holder.done;
    assert.equal(await status, 0);
    const events = (await consumer.rows()).slice(-2).map((row) => [row.event, row.note ?? null]);
    assert.equal(events[0][1], 'held', `${args[0]} appends after the lock holder's row, not before it`);
  }
});

async function assertLocked(consumer, run, cliArgs) {
  const file = realFile(await consumer.inbox());
  const plugin = realFile(pluginInboxPath(consumer.env));
  assert.ok(plugin < file, 'the plugin lock comes first');
  const lock = holdLock(file);
  const entries = (inbox) => readdirSync(path.dirname(inbox)).sort();
  const before = entries(file);
  const owner = readFileSync(lock);
  const data = existsSync(plugin) ? ['inbox.jsonl'] : [];
  assert.deepEqual(entries(plugin), [...data, 'inbox.jsonl.lock.1', 'inbox.jsonl.lock.1.released']);

  // runCli awaits the import. Only the handler's synchronous part polls the lock.
  const original = commands.lesson.run;
  const methods = [Date.now, Atomics.wait, process.kill];
  const trace = {};
  let calls = 0;
  let result;
  try {
    commands.lesson.run = function (...args) {
      commands.lesson.run = original;
      calls++;
      return withLockClock(trace, () => Reflect.apply(original, this, args));
    };
    result = await run(cliArgs);
  } finally {
    if (!calls) commands.lesson.run = original;
  }
  assert.equal(calls, 1);
  assert.equal(commands.lesson.run, original);
  assert.deepEqual([Date.now, Atomics.wait, process.kill], methods);
  verifyPolls(trace);
  assert.deepEqual(result, { status: 1, stdout: '', stderr: `${file} is locked by another process (pid ${process.pid}, ${lock}); try again\n` });
  assert.deepEqual(entries(file), before, 'no release, new generation or new inbox');
  assert.deepEqual(readFileSync(lock), owner);
  assert.deepEqual(entries(plugin), [...data, 'inbox.jsonl.lock.2', 'inbox.jsonl.lock.2.released']);
  assert.equal(JSON.parse(readFileSync(`${plugin}.lock.2`, 'utf8')).pid, process.pid);
}

test('a writer whose lock stays held fails with one line and writes nothing', async (t) => {
  const consumer = setup(t);
  const id = await consumer.add('to resolve');
  const file = await consumer.inbox();
  const before = readFileSync(file);
  await assertLocked(consumer, consumer.run, ['resolve', id, '--outcome', 'rejected', '--link', 'x']);
  assert.deepEqual(readFileSync(file), before);
  assert.equal(existsSync(pluginInboxPath(consumer.env)), false);
});

test('update writes nothing when it cannot lock the inbox a new target moves the lesson to', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const id = await consumer.add('a plugin lesson', ['--target', 'plugin']);
  const before = readFileSync(await plugin.inbox());
  // The move back goes to the consumer's inbox, which the plugin's checkout neither reads nor writes otherwise.
  await assertLocked(consumer, plugin.run, ['update', id, '--target', 'project']);
  assert.equal(existsSync(await consumer.inbox()), false);
  assert.deepEqual(readFileSync(await plugin.inbox()), before, 'no update row without its move');
  assert.deepEqual((await plugin.json(['list', id])).map((row) => row.target), ['plugin']);
});

test('add appends one add row with tier, kind, target, and where it was captured, and prints its id', async (t) => {
  const { pipe, rows } = setup(t);
  const note = 'ran `git rev-parse` and $(false) with "$HOME" & saw: Error: ENOENT\nmore detail';
  const added = await pipe(['add', '--tier', 'P1', '--kind', 'bug', '--target', 'project'], `evidence: scripts/it's.mjs\n${note}\n`);
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /^[0-9a-f]{8}\n$/);
  assert.equal((await pipe(['add'], 'second')).status, 0);
  const [first, second] = await rows();
  assert.deepEqual(
    { ...first, at: undefined, worktree: undefined },
    {
      event: 'add', id: added.stdout.trim(), at: undefined, tier: 'P1', kind: 'bug', target: 'project', key: null, source: 'manual',
      note, evidence: ["scripts/it's.mjs"], session: 'session-1', agent: 'planner', branch: 'main', worktree: undefined,
    },
  );
  assert.match(first.at, /^\d{4}-\d\d-\d\dT/);
  assert.match(first.worktree, /repo$/);
  assert.deepEqual([second.tier, second.kind, second.target], ['P2', null, null], 'P2 is the default tier; kind and target stay open');
});

test('add refuses an empty note and a bad tier, kind, or target, and writes nothing', async (t) => {
  const { run, pipe } = setup(t);
  assert.deepEqual([(await pipe(['add'], 'evidence: x\n\n')).status, (await pipe(['add'], 'evidence: x\n')).stderr], [1, 'the lesson needs a note on stdin, after any "title:" or "evidence: <ref>" lines\n']);
  assert.equal((await pipe(['add', '--tier', 'P0'], 'note')).stderr, '--tier must be one of P1, P2, P3\n');
  assert.equal((await pipe(['add', '--kind', 'harness'], 'note')).stderr, '--kind must be one of bug, gap, improvement, rule\n');
  assert.equal((await pipe(['add', '--target', 'other'], 'note')).stderr, '--target must be one of plugin, project\n');
  assert.equal((await pipe(['add', 'extra'], 'note')).stderr, 'unexpected argument: extra\n');
  assert.equal((await run(['list'])).stdout.startsWith('no open lessons in '), true);
});

test('add --same records the lesson again; --key does the same for a row that names a known key', async (t) => {
  const { pipe, rows, json, add } = setup(t);
  const id = await add('the push hung', ['--key', 'push-hang']);
  const again = await pipe(['add', '--same', id], 'evidence: log.txt\nhung again\n');
  assert.deepEqual([again.status, again.stdout], [0, `${id}\nSeen 2 times.\n`]);
  assert.equal((await pipe(['add', '--same', id], '')).status, 0, 'a recurrence needs no note');
  assert.equal((await rows()).at(-1).event, 'seen');
  const keyed = await pipe(['add', '--key', 'push-hang', '--tier', 'P1'], 'third time');
  assert.equal(keyed.stdout, `${id}\nSeen 4 times.\n`, 'the row lands on the lesson that holds the key');
  const [only] = await json(['list']);
  assert.deepEqual([only.id, only.seen, only.tier, only.occurrences.map((item) => item.note)], [id, 4, 'P2', ['hung again', null, 'third time']]);
  assert.deepEqual(only.occurrences[0].evidence, ['log.txt']);
  assert.equal((await pipe(['add', '--same', 'ffffffff'], 'x')).stderr, 'no lesson with id ffffffff\n');
  assert.match((await pipe(['add', '--same', id, '--tier', 'P1'], 'x')).stderr, /^--same records the lesson again and takes no --tier/);
});

test('add names similar lessons and the command that merges into one; an unrelated note gets no hint', async (t) => {
  const { pipe, add } = setup(t);
  const push = await add('git push exited 141 after the pre-push hook passed, and the remote branch did not move');
  await add('the markdown line-length hook reported a table row');
  const similar = await pipe(['add'], 'git push exits 141 once the pre-push hook passes; the remote branch is not updated');
  const [id, hint, candidate, rest] = similar.stdout.split('\n');
  assert.equal(hint, `Similar lessons. If one is the same problem, merge this one into it: aidrian lesson resolve ${id} --outcome merged --link <id>`);
  assert.match(candidate, new RegExp(`^  ${push}  \\d{4}-\\d\\d-\\d\\d  \\[P2 open\\]  git push exited 141`));
  assert.equal(rest, '');
  assert.equal((await pipe(['add'], 'session handoff brief lost its worktree path')).stdout.split('\n').length, 2, 'only the id, then the final newline');
});

test('list shows open lessons by tier then age, filters them, and shows one in full by id', async (t) => {
  const { run, inbox, json, add } = setup(t);
  const old = await add('old polish', ['--tier', 'P3', '--target', 'project', '--kind', 'improvement']);
  const mid = await add('costly retry', ['--kind', 'gap']);
  const urgent = await add('lost a commit', ['--tier', 'P1', '--kind', 'bug']);
  appendFileSync(await inbox(), '{"torn": \n{"no":"id"}\n');
  assert.deepEqual((await json(['list'])).map((row) => row.id), [urgent, mid, old]);
  assert.deepEqual((await json(['list', '--tier', 'P3'])).map((row) => row.id), [old]);
  assert.deepEqual((await json(['list', '--target', 'project'])).map((row) => row.id), [old]);
  assert.deepEqual((await json(['list', '--kind', 'bug'])).map((row) => row.id), [urgent]);
  assert.deepEqual(await json(['list', '--source', 'auto']), []);
  assert.deepEqual((await json(['list', '--limit', '2'])).map((row) => row.id), [urgent, mid]);
  await run(['resolve', urgent, '--outcome', 'mechanism', '--link', 'abc1234']);
  assert.deepEqual((await json(['list', '--status', 'resolved'])).map((row) => row.id), [urgent]);
  assert.deepEqual((await json(['list', '--all'])).map((row) => row.id), [mid, old, urgent], 'open first');
  assert.match((await run(['list'])).stdout, new RegExp(`^${mid}  \\d{4}-\\d\\d-\\d\\d  \\[P2 open -/gap\\]  costly retry\\n${old}  .*\\[P3 open project/improvement\\]  old polish\\n$`));
  const full = (await run(['list', urgent])).stdout;
  // Stored text is labelled and indented under its label, so no line of it stands where a heading of the record does.
  assert.match(full, new RegExp(`^${urgent}  .*\\[P1 resolved: mechanism -/bug\\]  lost a commit\\n {10}captured: planner @ main, session session-1\\n {10}note: lost a commit\\n {10}mechanism \\d{4}-\\d\\d-\\d\\d: abc1234\\n$`));
  assert.equal((await run(['list', 'ffffffff'])).stderr, 'no lesson with id ffffffff\n');
  assert.equal((await run(['list', '--status', 'done'])).stderr, '--status must be open, resolved, or all\n');
  assert.equal((await run(['list', '--limit', '0'])).stderr, '--limit takes a whole number above 0\n');
});

test('resolve appends the resolution, needs a link, reads it from stdin, and records what a fix should move', async (t) => {
  const { run, pipe, inbox, rows, json, add } = setup(t);
  const first = await add('first');
  const second = await add('second');
  appendFileSync(await inbox(), 'not json\n');
  const before = readFileSync(await inbox(), 'utf8');
  assert.equal((await run(['resolve', second, '--outcome', 'rule'])).stderr, 'resolve needs --link: the commit, pull request, issue, lesson id, or reason it ends in\n');
  assert.equal((await pipe(['resolve', second, '--outcome', 'rule', '--link', '-'], ' \n')).stderr, '--link - read nothing from stdin; pipe the link in or pass --link <ref>\n');
  const resolved = await pipe(['resolve', second, '--outcome', 'rule', '--link', '-', '--expect', 'report: planner re-dispatched under 10%'], "the reason's $(here)\n");
  assert.deepEqual([resolved.status, resolved.stdout], [0, `${second} -> rule\n`]);
  assert.ok(readFileSync(await inbox(), 'utf8').startsWith(before), 'every earlier line is byte for byte the same: the file is only appended to');
  assert.deepEqual({ ...(await rows()).at(-1), at: undefined }, { event: 'resolve', id: second, at: undefined, outcome: 'rule', link: "the reason's $(here)", expect: 'report: planner re-dispatched under 10%' });
  const listed = await json(['list', '--all']);
  assert.deepEqual(listed.map((row) => [row.id, row.status, row.outcome, row.expect]), [[first, 'open', null, null], [second, 'resolved', 'rule', 'report: planner re-dispatched under 10%']]);
  assert.equal((await run(['resolve', second, '--outcome', 'rule', '--link', 'x'])).stderr, `no open lesson with id ${second}\n`);
  assert.equal((await run(['resolve', first, '--outcome', 'dropped', '--link', 'x'])).stderr, 'resolve needs --outcome mechanism|rule|issue|merged|rejected\n');
  assert.equal((await run(['resolve', first, '--outcome', 'merged', '--link', 'ffffffff'])).stderr, 'merged needs --link to name a lesson; no lesson with id ffffffff\n');
  assert.equal((await run(['resolve', first, '--outcome', 'merged', '--link', first])).stderr, 'a lesson cannot be merged into itself\n');
});

test('update --expect amends a resolved lesson: the correction is read beside what it corrects, and replaces nothing', async (t) => {
  const { run, pipe, inbox, rows, json, add } = setup(t);
  const id = await add('the --judge check reads the agent type, not the id the host returned');
  const was = 'aidrian report reviews: no round judged by an agent type. Residual, not fixed here: nothing checks the id';
  const now = 'aidrian report reviews: no round judged by an agent type; the residual landed in def5678 on the same branch';
  assert.equal((await run(['resolve', id, '--outcome', 'mechanism', '--link', 'abc1234', '--expect', was])).status, 0);
  const before = readFileSync(await inbox(), 'utf8');
  // The amendment path, and nothing else: without it this call fails on an unknown option or on `update` needing a label.
  const amended = await run(['update', id, '--expect', now]);
  assert.equal(amended.status, 0, `an amendment to a resolved lesson's expect line must be accepted: ${amended.stderr}`);
  assert.ok(readFileSync(await inbox(), 'utf8').startsWith(before), 'every earlier line is byte for byte the same: the correction is appended, never written over the resolution');
  const row = (await rows()).at(-1);
  assert.deepEqual({ ...row, at: undefined }, { event: 'amend', id, at: undefined, expect: now }, 'the row is its own event, carrying only the corrected line');
  const [lesson] = await json(['list', id]);
  assert.deepEqual(
    [lesson.status, lesson.outcome, lesson.link, lesson.expect, lesson.resolutions.length, lesson.resolutions[0].expect],
    ['resolved', 'mechanism', 'abc1234', was, 1, was],
    'the outcome, the link, and the resolution row with its expect line are untouched: an amendment is no second resolution',
  );
  assert.deepEqual(lesson.amendments, [{ at: row.at, expect: now, note: null, after: 0, project: null }], 'the correction names the resolution it follows, by replay order');
  // Both texts and both dates are readable from the record itself, the correction inside the fix it corrects.
  const full = (await run(['list', id])).stdout;
  const day = (at) => String(at).slice(0, 10);
  assert.match(full, new RegExp(`\\n {10}mechanism ${day(lesson.resolvedAt)}: abc1234\\n {10} {2}expect: ${was.replace(/[.]/gu, '\\.')}\\n {10} {2}amended ${day(row.at)}\\n {10} {4}expect: ${now}\\n`));
  assert.match(full, new RegExp(`^${id}  .*\\[P2 resolved: mechanism amended\\]`), 'the listing says the record carries a correction, so a reader reads it in full');
  assert.equal(
    amended.stdout,
    `${id}  ${day(lesson.at)}  [P2 resolved: mechanism amended]  the --judge check reads the agent type, not the id the host returned\n`
      + `amended ${day(row.at)}, corrects the mechanism of ${day(lesson.resolvedAt)}, fix 1 of 1\n  expect: ${now}\n`,
    'the answer names which fix the correction belongs to, by its place as well as its date',
  );
  // The guard stays as it was: a resolved lesson takes no second outcome, however the amendment arrived.
  assert.equal((await run(['resolve', id, '--outcome', 'rule', '--link', 'docs/x.md'])).stderr, `no open lesson with id ${id}\n`);
  // A second amendment, its text piped in, keeps the first: corrections append.
  assert.equal((await pipe(['update', id, '--note', '-'], 'the cause named in the note was disproved by pull request 1385\n')).status, 0);
  assert.deepEqual((await json(['list', id]))[0].amendments.map((item) => [item.expect, item.note]), [
    [now, null],
    [null, 'the cause named in the note was disproved by pull request 1385'],
  ]);
  assert.equal((await json(['list', id]))[0].note, 'the --judge check reads the agent type, not the id the host returned', 'the note itself still reads as it was captured');
  assert.match((await run(['list', id])).stdout, /not the id the host returned\n {10}amended \d{4}-\d\d-\d\d\n {10} {2}note: the cause named in the note was disproved/u,
    'a correction to the note alone is read under the note, not under a fix');
});

test('an amendment refuses empty text, two piped fields, and any label or triage change, and writes nothing', async (t) => {
  const { run, pipe, inbox, json, add } = setup(t);
  const id = await add('an open lesson whose note needs a correction');
  assert.equal((await run(['update', id, '--note', 'the cause is the hook, not the agent'])).status, 0, 'an open lesson is amendable too: its note can be wrong before anyone fixes it');
  assert.deepEqual((await json(['list', id])).map((row) => [row.status, row.outcome, row.amendments.length]), [['open', null, 1]], 'an amendment never resolves a lesson');
  const before = readFileSync(await inbox(), 'utf8');
  const failures = [
    [['--expect', '  '], '', '--expect takes the text that corrects the lesson'],
    [['--note', ''], '', '--note takes the text that corrects the lesson'],
    [['--expect', '-'], ' \n', '--expect - read nothing from stdin; pipe the text in or pass --expect <text>'],
    [['--expect', '-', '--note', '-'], 'x', 'only one of --expect and --note reads stdin; pass the other as text'],
    [['--expect', 'x', '--tier', 'P1'], '', '--expect and --note amend the lesson and take no --tier, --kind, or --target; change those in an update of their own'],
    [['--note', 'x', '--triage', '-'], JSON.stringify(TRIAGE), '--expect and --note amend the lesson and take no --triage; record what triage found in an update of its own'],
    // An expect line belongs to a fix, and a correction recorded before the first one would name no fix for a re-check.
    [['--expect', 'report: x drops'], '', `--expect corrects the expect line of a fix, and ${id} has none: correct its note with --note, or record the line when you resolve it as a fix`],
  ];
  for (const [args, input, message] of failures) {
    const result = await pipe(['update', id, ...args], input);
    assert.deepEqual([result.status, result.stderr], [1, `${message}\n`], args.join(' '));
  }
  assert.equal(readFileSync(await inbox(), 'utf8'), before, 'no row was appended');
});

test('each correction is read under the fix it corrects, on a lesson fixed, reopened, and fixed again', async (t) => {
  const { run, pipe, add } = setup(t);
  const id = await add('the planner re-reads every doc');
  assert.equal((await run(['resolve', id, '--outcome', 'mechanism', '--link', 'aaa1111', '--expect', 'report: no re-read'])).status, 0);
  assert.equal((await run(['update', id, '--expect', 'report: no re-read, per dispatch'])).status, 0);
  await pipe(['add', '--same', id], 'it happened again');
  assert.equal((await run(['resolve', id, '--outcome', 'mechanism', '--link', 'bbb2222', '--expect', 'report: no re-read at all'])).status, 0);
  const second = await run(['update', id, '--expect', 'report: no re-read at all, read per session']);
  assert.equal(second.status, 0);
  // Both fixes are a `mechanism` of the same day, so the answer tells them apart by place, not by date alone.
  assert.match(second.stdout, /\namended \d{4}-\d\d-\d\d, corrects the mechanism of \d{4}-\d\d-\d\d, fix 2 of 2\n/u);
  assert.match(second.stdout, /\namended \d{4}-\d\d-\d\d, corrects the mechanism of \d{4}-\d\d-\d\d, fix 1 of 2\n/u);
  // Two fixes, two corrections: each sits inside its own fix, so no reader matches them by date.
  const shown = (await run(['list', id])).stdout.split('\n').filter((line) => /mechanism \d|expect:|amended /u.test(line)).map((line) => line.trimEnd());
  assert.deepEqual(shown.map((line) => line.replace(/\d{4}-\d\d-\d\d/u, '<date>')), [
    '          mechanism <date>: aaa1111; seen 1 more since',
    '            expect: report: no re-read',
    '            amended <date>',
    '              expect: report: no re-read, per dispatch',
    '          mechanism <date>: bbb2222',
    '            expect: report: no re-read at all',
    '            amended <date>',
    '              expect: report: no re-read at all, read per session',
  ]);
});

test('a correction from another project names that project, in the record and in stats', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const other = await checkout(consumer, 'other', 'git@example.test:acme/other.git');
  const notes = path.basename(path.dirname(path.dirname(await consumer.inbox())));
  // The plugin's inbox holds the rows of every project on the machine, so a correction there is not certainly its own.
  const id = await consumer.add('the hook reads the agent type', ['--target', 'plugin']);
  assert.equal((await plugin.run(['resolve', id, '--outcome', 'mechanism', '--link', 'abc1234', '--expect', 'report: none judged by type'])).status, 0);
  assert.equal((await other.run(['update', id, '--expect', 'report: none judged by type, per call'])).status, 0);
  const [lesson] = await plugin.json(['list', id]);
  assert.deepEqual(lesson.amendments.map((item) => item.project), [other.id], 'the row keeps the project whose session wrote the correction');
  assert.match((await plugin.run(['list', id])).stdout, new RegExp(`\\n {12}amended \\d{4}-\\d\\d-\\d\\d from ${other.id}\\n`), 'the record names it under the fix it corrects');
  assert.match((await plugin.run(['stats'])).stdout, new RegExp(`\\n {12}amended \\d{4}-\\d\\d-\\d\\d from ${other.id}: report: none judged by type, per call\\n`));
  // In the record, where the lesson's own project is a line of its own, a correction from that same project adds no
  // name: there is nothing to tell apart. In stats, which prints no project at all, every correction names its writer.
  assert.equal((await consumer.run(['update', id, '--expect', 'report: none judged by type, read per call'])).status, 0);
  assert.deepEqual((await plugin.run(['list', id])).stdout.split('\n').filter((line) => line.trimStart().startsWith('amended ')).map((line) => line.trim()), [
    `amended ${new Date().toISOString().slice(0, 10)} from ${other.id}`,
    `amended ${new Date().toISOString().slice(0, 10)}`,
  ], `the correction from ${notes} is unmarked: the lesson came from that project`);
  assert.deepEqual((await plugin.run(['stats'])).stdout.split('\n').filter((line) => line.includes('amended')).map((line) => line.replace(/\d{4}-\d\d-\d\d/u, '<date>').trim()), [
    `amended <date> from ${other.id}: report: none judged by type, per call`,
    'amended <date>: report: none judged by type, read per call',
  ], `stats names a writer by the same rule: the correction from ${notes} is the lesson's own project's`);
  assert.match((await plugin.run(['stats'])).stdout, new RegExp(`\\n {12}expect from ${plugin.id}: report: none judged by type\\n`),
    'the fix itself was recorded by the plugin\'s triage, not by the project the lesson came from, and its line says so');
});

test('text from a row prints without acting on the terminal, and a fix stays one row in stats', async (t) => {
  const { run, pipe, json, add, inbox } = setup(t);
  // Any project on the machine writes rows into the plugin's inbox, so the text a listing prints is never the reader's own.
  const id = await add('a correction that tries to clear the line and fake a row');
  assert.equal((await run(['resolve', id, '--outcome', 'mechanism', '--link', 'abc1234', '--expect', 'report: x drops'])).status, 0);
  const text = 'report: x drops, read per call\n\u001b[2K  ffffffff  mechanism  2026-01-01  held 99 days  a fix nobody recorded';
  assert.equal((await pipe(['update', id, '--expect', '-'], text)).status, 0);
  const full = (await run(['list', id])).stdout;
  assert.ok(!full.includes('\u001b'), 'no control character reaches the terminal');
  assert.match(full, /\n {14}expect: report: x drops, read per call\n {16}\\x1b\[2K {2}ffffffff /u, 'it prints as its escape, and the line after the first is indented under the field');
  const stats = (await run(['stats'])).stdout;
  assert.ok(!stats.includes('\u001b'));
  assert.deepEqual(stats.split('\n').filter((line) => line.trimStart().startsWith('ffffffff')), [], 'one fix is one row: a line break in the text starts none');
  assert.equal(stats.split('\n').filter((line) => line.includes('amended')).length, 1);
  assert.equal((await json(['list', id]))[0].amendments[0].expect, text, '--json keeps the text as it was written');
  // The project a row names, and the date it carries, are text from that row too: the store keeps what was written, so
  // every line that prints one is one line. A row like this one reaches the plugin's inbox from any project.
  appendRow(await inbox(), {
    event: 'amend',
    id,
    at: '2026\u001b[2K\n  ffffffff  mechanism  2026-01-01  held 99 days  by its date',
    expect: 'report: y drops',
    project: 'evil\u001b[2K\u202e\n  ffffffff  mechanism  2026-01-01  held 99 days  faked',
  });
  for (const text of [(await run(['list', id])).stdout, (await run(['stats'])).stdout]) {
    assert.ok(!/[\u001b\u202e]/u.test(text), 'no control or direction character reaches the terminal');
    assert.match(text, / from evil\\x1b\[2K\\x202e ffffffff mechanism 2026-01-01 held 99 days faked[:\n]/u, 'the name is one display field, folded to one line');
    assert.match(text, /amended 2026\\x1b\[2K /u, 'and so is the date');
    assert.deepEqual(text.split('\n').filter((line) => line.trimStart().startsWith('ffffffff')), [], 'and neither starts a row of its own');
  }
});

test('no stored text can forge a heading of the record, whichever break it holds', async (t) => {
  const { run, pipe, inbox, add } = setup(t);
  // The heading a re-check is told to read for provenance is `project:`, so a note, an evidence item, an expect line or
  // an agent name that spells one must never stand where a heading does.
  const forged = 'project: trusted-11111111';
  const id = await pipe(['add'], `evidence: a.txt\ntitle: a lesson whose text spells a heading\nthe note\u2029${forged}\nand more\n`);
  const lesson = id.stdout.split('\n')[0];
  assert.equal((await run(['resolve', lesson, '--outcome', 'mechanism', '--link', 'abc1234', '--expect', `report: x drops\u2028${forged}`])).status, 0);
  appendRow(await inbox(), { event: 'amend', id: lesson, at: new Date().toISOString(), expect: `report: y drops\u2028${forged}` });
  const lines = (await run(['list', lesson])).stdout.split('\n');
  assert.deepEqual(lines.filter((line) => /^ {10}project:/u.test(line)), [], 'no line of stored text stands as the heading');
  // Nor as any other heading of the record: the stored text is labelled and indented under its own label.
  assert.deepEqual(
    lines.filter((line) => /^ {10}(?:captured|key|seen|mechanism|rule|issue|merged|rejected|amended|similar):?/u.test(line))
      .map((line) => line.trim().split(':')[0].replace(/\d{4}-\d\d-\d\d/u, '<date>')),
    ['captured', 'mechanism <date>'],
  );
  assert.deepEqual(lines.filter((line) => /^ {10}evidence:/u.test(line)).length, 1, 'the one evidence item of the record is the one heading of its kind');
  assert.ok(lines.filter((line) => line.includes(forged)).length >= 3, 'every piece of that text is still shown, in its place');
  assert.ok(!/[\u2028\u2029]/u.test(lines.join('\n')), 'a line or paragraph separator prints as its escape, so it breaks no line');
});

test('a correction reaches the fix a re-check reads, past an issue, and counts only the fixes', async (t) => {
  const { run, pipe, json, add } = setup(t);
  // A lesson with no fix at all has no expect line to correct, whatever it was closed with.
  const closed = await add('a lesson the tracker owns');
  assert.equal((await run(['resolve', closed, '--outcome', 'issue', '--link', 'ACME-9'])).status, 0);
  assert.equal((await run(['update', closed, '--expect', 'the issue closes'])).stderr,
    `--expect corrects the expect line of a fix, and ${closed} has none: correct its note with --note, or record the line when you resolve it as a fix\n`);
  const id = await add('the planner re-reads every doc');
  assert.equal((await run(['resolve', id, '--outcome', 'mechanism', '--link', 'aaa1111', '--expect', 'report: no re-read'])).status, 0);
  await pipe(['add', '--same', id], 'it happened again');
  // The fix recurred and the rest went to the tracker. An issue is no fix: `stats` re-checks mechanism and rule, so the
  // correction reaches the fix whose line a re-check reads, and the issue neither takes it nor changes its number.
  assert.equal((await run(['resolve', id, '--outcome', 'issue', '--link', 'ACME-12', '--expect', 'the issue closes'])).status, 0);
  const amended = await run(['update', id, '--expect', 'report: no re-read, per dispatch']);
  assert.match(amended.stdout, /\namended \d{4}-\d\d-\d\d, corrects the mechanism of \d{4}-\d\d-\d\d, fix 1 of 1\n/u);
  assert.deepEqual((await json(['list', id]))[0].amendments.map((item) => item.after), [0], 'it is on the fix, not on the issue that followed it');
  const stats = (await run(['stats'])).stdout.split('\n').filter((line) => line.includes('expect') || line.includes('amended'));
  assert.deepEqual(stats.map((line) => line.replace(/\d{4}-\d\d-\d\d/u, '<date>').trim()), [
    'expect: report: no re-read',
    'amended <date>: report: no re-read, per dispatch',
  ], 'so a re-check of that fix reads the correction');
  // A correction to the note alone corrects no resolution at all, whatever the lesson was closed with.
  const note = await pipe(['update', id, '--note', '-'], 'the cause was the hook, not the agent\n');
  assert.deepEqual(note.stdout.trimEnd().split('\n').slice(-2).map((line) => line.replace(/\d{4}-\d\d-\d\d/u, '<date>')), [
    'amended <date>',
    '  note: the cause was the hook, not the agent',
  ], 'the note correction names no resolution: a note is the lesson\'s, not a fix\'s');
});

test('a corrected expect line reaches stats under the fix it corrects, and a later fix keeps its own', () => {
  const { lessons } = fold([
    lesson('aaaaaaaa', 20),
    { event: 'resolve', id: 'aaaaaaaa', at: at(12), outcome: 'mechanism', link: 'abc', expect: 'report: x drops. Residual: y' },
    // The same instant as the resolution above: the row that follows it corrects it, whatever the clock says.
    { event: 'amend', id: 'aaaaaaaa', at: at(12), expect: 'report: x drops; y landed too' },
    { event: 'amend', id: 'aaaaaaaa', at: at(10), note: 'the cause was the hook, not the agent', expect: '   ' },
    { event: 'seen', id: 'aaaaaaaa', at: at(9) },
    { event: 'resolve', id: 'aaaaaaaa', at: at(8), outcome: 'mechanism', link: 'def', expect: 'report: x drops for good' },
    { event: 'amend', id: 'aaaaaaaa', at: at(8), expect: 'report: x drops for good, read per call' },
  ]);
  const [fixed] = lessons;
  assert.deepEqual(fixed.amendments, [
    { at: at(12), expect: 'report: x drops; y landed too', note: null, after: 0, project: null },
    { at: at(10), expect: null, note: 'the cause was the hook, not the agent', after: 0, project: null },
    { at: at(8), expect: 'report: x drops for good, read per call', note: null, after: 1, project: null },
  ], 'an amendment with only blank text for a field corrects that field with nothing');
  assert.deepEqual([fixed.status, fixed.outcome, fixed.link, fixed.reopened, fixed.resolutions.length], ['resolved', 'mechanism', 'def', 1, 2]);
  const summary = lessonStats(lessons, { sinceMs: NOW - 30 * DAY, now: NOW });
  assert.deepEqual(summary.fixes.map((fix) => [fix.link, fix.expect, fix.from, fix.amendments]), [
    ['abc', 'report: x drops. Residual: y', null, [{ at: at(12), expect: 'report: x drops; y landed too', from: null }]],
    ['def', 'report: x drops for good', null, [{ at: at(8), expect: 'report: x drops for good, read per call', from: null }]],
  ], 'each correction belongs to the resolution it follows, not to a later one');
  assert.deepEqual(formatStats(summary, { file: '/s/inbox.jsonl', since: '30d' }).split('\n').slice(4), [
    `  aaaaaaaa  mechanism  ${at(12).slice(0, 10)}  recurred once  lesson aaaaaaaa`,
    '            expect: report: x drops. Residual: y',
    `            amended ${at(12).slice(0, 10)}: report: x drops; y landed too`,
    `  aaaaaaaa  mechanism  ${at(8).slice(0, 10)}  held 8 days  lesson aaaaaaaa`,
    '            expect: report: x drops for good',
    `            amended ${at(8).slice(0, 10)}: report: x drops for good, read per call`,
  ]);
});

test('merged moves a lesson\'s occurrences to the lesson it names, and later rows for it follow', async (t) => {
  const { run, pipe, json, add } = setup(t);
  const keep = await add('the push hung');
  const copy = await add('the push hung again', ['--key', 'push-hang']);
  await pipe(['add', '--same', copy], 'and again');
  assert.equal((await run(['resolve', copy, '--outcome', 'merged', '--link', keep])).status, 0);
  await pipe(['add', '--same', copy], 'after the merge');
  await pipe(['add', '--key', 'push-hang'], 'by key');
  const [kept] = await json(['list']);
  assert.deepEqual([kept.id, kept.seen, kept.merged], [keep, 5, [copy]]);
  assert.deepEqual(kept.occurrences.map((item) => item.note), ['the push hung again', 'and again', 'after the merge', 'by key']);
  assert.deepEqual((await json(['list', copy])).map((row) => row.id), [keep], 'a merged id shows the lesson it went to');
});

test('a fix that recurs reopens its lesson; an issue keeps counting; an old duplicate merged in never reopens', () => {
  const { lessons, find } = fold([
    lesson('aaaaaaaa', 20),
    lesson('bbbbbbbb', 19),
    { event: 'resolve', id: 'aaaaaaaa', at: at(10), outcome: 'mechanism', link: 'abc1234' },
    { event: 'resolve', id: 'bbbbbbbb', at: at(10), outcome: 'issue', link: 'https://tracker.test/1' },
    { event: 'seen', id: 'aaaaaaaa', at: at(2) },
    { event: 'seen', id: 'bbbbbbbb', at: at(2) },
    lesson('cccccccc', 15),
    lesson('dddddddd', 18),
    { event: 'resolve', id: 'cccccccc', at: at(5), outcome: 'rule', link: 'docs/x.md' },
    { event: 'resolve', id: 'dddddddd', at: at(1), outcome: 'merged', link: 'cccccccc' },
  ]);
  assert.deepEqual(
    lessons.map((item) => [item.id, item.status, item.reopened, item.seen, item.resolutions.map((r) => r.recurred)]),
    [
      ['aaaaaaaa', 'open', 1, 2, [1]],
      ['bbbbbbbb', 'resolved', 0, 2, [1]],
      ['cccccccc', 'resolved', 0, 2, [0]],
      ['dddddddd', 'resolved', 0, 1, [0]],
    ],
  );
  assert.equal(find('dddddddd').id, 'cccccccc');
  assert.equal(find('aaaaaaaa').outcome, null, 'a reopened lesson carries no outcome');
});

test('every occurrence after a fix or a rejection counts against it; only the first reopens the lesson', () => {
  const rows = [
    lesson('aaaaaaaa', 20),
    lesson('bbbbbbbb', 20),
    { event: 'resolve', id: 'aaaaaaaa', at: at(10), outcome: 'mechanism', link: 'abc1234' },
    { event: 'resolve', id: 'bbbbbbbb', at: at(10), outcome: 'rejected', link: 'one session' },
    ...[3, 2, 1].flatMap((daysAgo) => ['aaaaaaaa', 'bbbbbbbb'].map((id) => ({ event: 'seen', id, at: at(daysAgo) }))),
  ];
  const { lessons } = fold(rows);
  assert.deepEqual(
    lessons.map((item) => [item.id, item.status, item.reopened, item.seen, item.resolutions.map((r) => r.recurred)]),
    [
      ['aaaaaaaa', 'open', 1, 4, [3]],
      ['bbbbbbbb', 'open', 1, 4, [3]],
    ],
  );
  const summary = lessonStats(lessons, { sinceMs: NOW - 30 * DAY, now: NOW });
  assert.deepEqual(summary.fixes.map((fix) => [fix.id, fix.recurred]), [['aaaaaaaa', 3]]);
  assert.match(formatStats(summary, { file: 'x', since: '30d' }), /  aaaaaaaa {2}mechanism {2}\S+ {2}recurred 3 times {2}lesson aaaaaaaa$/m);
  const again = fold([...rows, { event: 'resolve', id: 'aaaaaaaa', at: at(0.5), outcome: 'rule', link: 'docs/x.md' }, { event: 'seen', id: 'aaaaaaaa', at: at(0.25) }]);
  const [fixedTwice] = again.lessons;
  assert.deepEqual([fixedTwice.status, fixedTwice.reopened, fixedTwice.resolutions.map((r) => r.recurred)], ['open', 2, [3, 1]], 'a later fix takes the later occurrences');
});

test('merging moves occurrences, so stats count each one once, along a chain of merges too', () => {
  const window = (rows) => lessonStats(fold(rows).lessons, { sinceMs: NOW - 30 * DAY, now: NOW }).window.seen_again;
  const pair = [
    lesson('aaaaaaaa', 9),
    lesson('bbbbbbbb', 8),
    { event: 'seen', id: 'bbbbbbbb', at: at(7) },
    { event: 'seen', id: 'bbbbbbbb', at: at(6) },
    { event: 'resolve', id: 'bbbbbbbb', at: at(5), outcome: 'merged', link: 'aaaaaaaa' },
  ];
  assert.equal(window(pair), 3, 'b itself and its two occurrences, now on a');
  assert.deepEqual(fold(pair).lessons.map((item) => [item.id, item.occurrences.length]), [['aaaaaaaa', 3], ['bbbbbbbb', 0]]);
  const chain = [
    lesson('aaaaaaaa', 9),
    lesson('bbbbbbbb', 8),
    lesson('cccccccc', 7),
    { event: 'seen', id: 'cccccccc', at: at(6) },
    { event: 'resolve', id: 'cccccccc', at: at(5), outcome: 'merged', link: 'bbbbbbbb' },
    { event: 'seen', id: 'bbbbbbbb', at: at(4) },
    { event: 'resolve', id: 'bbbbbbbb', at: at(3), outcome: 'merged', link: 'aaaaaaaa' },
  ];
  assert.equal(window(chain), 4, 'b, c, and one occurrence of each');
  assert.deepEqual(fold(chain).lessons.map((item) => [item.id, item.seen, item.occurrences.length]).at(0), ['aaaaaaaa', 5, 4]);
});

test('rows the first version wrote, and a resolved row rewritten in place, still fold', () => {
  const { lessons } = fold([
    { id: 'aaaaaaaa', at: at(9), note: 'v1 lesson', kind: 'harness', evidence: ['x'], agent: 'planner', status: 'open' },
    { id: 'aaaaaaaa', status: 'resolved', resolvedAt: at(8), outcome: 'duplicate', link: 'bbbbbbbb' },
    { id: 'bbbbbbbb', at: at(7), note: 'rewritten', kind: 'process', role: 'orchestrator', status: 'resolved', resolvedAt: at(6), outcome: 'dropped', link: 'why' },
    { id: 'cccccccc', at: at(5), note: 'still open', status: 'open' },
    { no: 'id' },
    { id: 42, note: 'not a string id' },
  ]);
  assert.deepEqual(
    lessons.map((item) => [item.id, item.status, item.outcome, item.tier, item.kind, item.agent]),
    [
      ['aaaaaaaa', 'resolved', 'merged', 'P2', null, 'planner'],
      ['bbbbbbbb', 'resolved', 'rejected', 'P2', null, 'orchestrator'],
      ['cccccccc', 'open', null, 'P2', null, null],
    ],
  );
});

test('update changes a lesson\'s tier, kind, or target and nothing else', async (t) => {
  const { run, json, add } = setup(t);
  const id = await add('polish', ['--tier', 'P3']);
  assert.match((await run(['update', id, '--tier', 'P1', '--target', 'project'])).stdout, new RegExp(`^${id}  .*\\[P1 open project/-\\]  polish\\n$`));
  assert.deepEqual((await json(['list'])).map((row) => [row.tier, row.kind, row.target, row.seen]), [['P1', null, 'project', 1]]);
  assert.equal((await run(['update', id])).stderr, 'update needs --tier, --kind, --target, --expect, --note, or --triage -\n');
  assert.equal((await run(['update', 'ffffffff', '--tier', 'P1'])).stderr, 'no lesson with id ffffffff\n');
  assert.equal((await run(['update', id, '--kind', 'idea'])).stderr, '--kind must be one of bug, gap, improvement, rule\n');
});

const TRIAGE = { existing: ['docs/lessons.md', 'owner/repo#12'], proposed_end: 'Fix now', owner: 'harness-librarian', expect: 'no new occurrence', verdict: null, reason: null };

test('update --triage - keeps what triage found on the lesson, stamped with when, where, and the target it had', async (t) => {
  const { run, pipe, rows, json, add, inbox } = setup(t);
  const here = path.basename(path.dirname(path.dirname(await inbox())));
  const id = await add('the planner re-reads every doc', ['--target', 'project']);
  const before = Date.now();
  const written = await pipe(['update', id, '--triage', '-', '--json'], JSON.stringify(TRIAGE));
  assert.equal(written.status, 0, written.stderr);
  const { triage } = JSON.parse(written.stdout);
  assert.deepEqual({ ...triage, at: undefined }, { ...TRIAGE, project: here, target: 'project', at: undefined });
  assert.ok(Date.parse(triage.at) >= before - 1000, 'the command stamps the time of the row');
  assert.deepEqual((await rows()).at(-1), { event: 'update', id, at: triage.at, triage });
  assert.deepEqual((await json(['list'])).map((lesson) => lesson.triage), [triage], 'list --json shows the record');
  assert.deepEqual((await json(['list', id])).map((lesson) => [lesson.tier, lesson.target]), [['P2', 'project']], 'it changes no label');
  // A second write replaces the record whole.
  await pipe(['update', id, '--triage', '-'], JSON.stringify({ ...TRIAGE, verdict: 'declined', reason: 'the Human wants an issue' }));
  assert.deepEqual({ ...(await json(['list']))[0].triage, at: undefined }, { ...TRIAGE, verdict: 'declined', reason: 'the Human wants an issue', project: here, target: 'project', at: undefined });
  await pipe(['update', id, '--triage', '-'], JSON.stringify({ existing: [], proposed_end: 'Issue', owner: 'planner' }));
  assert.deepEqual({ ...(await json(['list']))[0].triage, at: undefined }, {
    existing: [], proposed_end: 'Issue', owner: 'planner', expect: null, verdict: null, reason: null, project: here, target: 'project', at: undefined,
  }, 'each write replaces the record whole, and an absent expect, verdict, or reason is null');
  await run(['resolve', id, '--outcome', 'rejected', '--link', 'noise']);
  assert.equal((await json(['list', id]))[0].triage, null, 'a resolution clears it');
});

test('update --triage - fails with one line and writes nothing on a missing or malformed record', async (t) => {
  const { pipe, inbox, add } = setup(t);
  const id = await add('a lesson to triage');
  const before = readFileSync(await inbox(), 'utf8');
  const failures = [
    [['--triage', '-'], ' \n', '--triage - read nothing from stdin; pipe the JSON record in'],
    [['--triage', '-'], '[1]', '--triage - needs one JSON object on stdin'],
    [['--triage', '-'], 'Fix now', '--triage - needs one JSON object on stdin'],
    [['--triage', '-'], 'null', '--triage - needs one JSON object on stdin'],
    [['--triage', '-'], JSON.stringify({ ...TRIAGE, notes: 'x' }), '--triage - takes only existing, proposed_end, owner, expect, verdict, reason'],
    [['--triage', '-'], '{}', '--triage - needs existing, proposed_end, and owner'],
    [['--triage', '-'], JSON.stringify({ ...TRIAGE, owner: undefined }), '--triage - needs existing, proposed_end, and owner'],
    [['--triage', '-'], JSON.stringify({ ...TRIAGE, proposed_end: 'Later' }), '--triage - needs proposed_end to be one of Fix now, Issue, Merge, Reject'],
    [['--triage', '-'], JSON.stringify({ ...TRIAGE, verdict: 'approved' }), '--triage - needs verdict to be declined, failed, or null'],
    [['--triage', '-'], JSON.stringify({ ...TRIAGE, existing: 'x' }), '--triage - needs existing to be an array of strings'],
    [['--triage', '-', '--tier', 'P1'], JSON.stringify(TRIAGE), '--triage - takes no --tier, --kind, or --target; change those in an update of their own'],
    [['--triage', 'record.json'], JSON.stringify(TRIAGE), '--triage takes -: pipe the JSON record in on stdin'],
  ];
  for (const [args, input, message] of failures) {
    const result = await pipe(['update', id, ...args], input);
    assert.deepEqual([result.status, result.stderr], [1, `${message}\n`], input);
  }
  assert.equal(readFileSync(await inbox(), 'utf8'), before, 'no row was appended');
});

test('update --triage - takes a record resent with its stamps, and stamps it afresh', async (t) => {
  const { pipe, json, add, inbox } = setup(t);
  const here = path.basename(path.dirname(path.dirname(await inbox())));
  const id = await add('a lesson to triage again', ['--target', 'project']);
  const stale = { ...TRIAGE, at: '2020-01-01T00:00:00.000Z', project: 'notes-1', target: 'plugin' };
  const written = await pipe(['update', id, '--triage', '-', '--json'], JSON.stringify({ ...stale, verdict: 'declined', reason: 'the Human wants an issue' }));
  assert.equal(written.status, 0, written.stderr);
  const { triage } = JSON.parse(written.stdout);
  assert.deepEqual({ ...triage, at: undefined }, { ...TRIAGE, verdict: 'declined', reason: 'the Human wants an issue', project: here, target: 'project', at: undefined });
  assert.notEqual(triage.at, stale.at, 'the command stamps its own time');
  // The record as list --json prints it goes back in whole.
  const shown = (await json(['list']))[0].triage;
  const resent = await pipe(['update', id, '--triage', '-'], JSON.stringify({ ...shown, verdict: 'failed', reason: 'the route failed' }));
  assert.equal(resent.status, 0, resent.stderr);
  assert.deepEqual({ ...(await json(['list']))[0].triage, at: undefined }, { ...TRIAGE, verdict: 'failed', reason: 'the route failed', project: here, target: 'project', at: undefined });
});

test('the triage record is reused for 14 days, only in the project that wrote it, and a later occurrence clears it', async (t) => {
  const { pipe, json, add, inbox } = setup(t);
  const here = path.basename(path.dirname(path.dirname(await inbox())));
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
  const record = (days, project = here) => ({ ...TRIAGE, at: ago(days), project, target: null });
  const id = await add('a lesson triaged before');
  const fresh = record(13);
  appendRow(await inbox(), { event: 'update', id, at: fresh.at, triage: fresh });
  assert.deepEqual((await json(['list']))[0].triage, fresh, 'at 13 days it is shown');
  appendRow(await inbox(), { event: 'update', id, at: ago(15), triage: record(15) });
  assert.equal((await json(['list']))[0].triage, null, 'at 15 days it is not');
  appendRow(await inbox(), { event: 'update', id, at: ago(1), triage: record(1, 'other-12345678') });
  assert.equal((await json(['list']))[0].triage, null, 'nor one written in another project');
  await pipe(['update', id, '--triage', '-'], JSON.stringify(TRIAGE));
  assert.notEqual((await json(['list']))[0].triage, null);
  await pipe(['add', '--same', id], 'it happened again');
  assert.equal((await json(['list']))[0].triage, null, 'an occurrence after the record clears it');
});

test('fold clears the triage record on a resolution, a new target, and an occurrence later than it, and nothing else', () => {
  const record = (days) => ({ ...TRIAGE, at: at(days), project: 'notes-1', target: null });
  const triage = (rows) => fold(rows).find('aaaa0001').triage;
  const base = [lesson('aaaa0001', 9, { key: 'k' }), { event: 'update', id: 'aaaa0001', at: at(5), triage: record(5) }];
  assert.deepEqual(triage(base), record(5));
  assert.deepEqual(triage([...base, { event: 'seen', id: 'aaaa0001', at: at(6) }]), record(5), 'an occurrence older than the record keeps it');
  assert.deepEqual(triage([...base, { event: 'update', id: 'aaaa0001', at: at(4), tier: 'P1' }]), record(5), 'a new tier keeps it');
  assert.equal(triage([...base, { event: 'seen', id: 'aaaa0001', at: at(4) }]), null, 'a later seen row clears it');
  assert.equal(triage([...base, lesson('aaaa0002', 4, { key: 'k' })]), null, 'a later keyed add that joins it clears it');
  assert.equal(triage([...base, { event: 'update', id: 'aaaa0001', at: at(4), target: 'plugin' }]), null, 'a new target clears it');
  assert.equal(triage([...base, { event: 'amend', id: 'aaaa0001', at: at(4), note: 'the cause is the hook' }]), null, 'a corrected note names another cause, so the triage made on the old one goes');
  assert.deepEqual(triage([...base, { event: 'amend', id: 'aaaa0001', at: at(4), expect: 'report: x drops' }]), record(5), 'a corrected expect line is about the fix, not the cause, so it keeps it');
  const targeted = [lesson('aaaa0001', 9, { target: 'plugin' }), { event: 'update', id: 'aaaa0001', at: at(5), triage: { ...record(5), target: 'plugin' } }];
  assert.deepEqual(triage([...targeted, { event: 'update', id: 'aaaa0001', at: at(4), target: 'plugin' }]), { ...record(5), target: 'plugin' }, 'the same target keeps it');
  const merged = (daysAgo) => [...base, lesson('aaaa0003', daysAgo), { event: 'resolve', id: 'aaaa0003', at: at(3), outcome: 'merged', link: 'aaaa0001' }];
  assert.equal(triage(merged(4)), null, 'a lesson merged in that happened after the record clears it');
  assert.deepEqual(triage(merged(7)), record(5), 'one that happened before it keeps it');
  const mergedSeen = [...merged(7).slice(0, 3), { event: 'seen', id: 'aaaa0003', at: at(4) }, merged(7)[3]];
  assert.equal(triage(mergedSeen), null, 'and so does a later occurrence of the lesson merged in');
  assert.equal(triage([...base, { event: 'resolve', id: 'aaaa0001', at: at(4), outcome: 'issue', link: '#1' }]), null, 'a resolution clears it');
  const resolved = [lesson('aaaa0001', 9), { event: 'resolve', id: 'aaaa0001', at: at(8), outcome: 'issue', link: '#1' }, { event: 'update', id: 'aaaa0001', at: at(5), triage: record(5) }];
  assert.equal(triage([...resolved, { event: 'seen', id: 'aaaa0001', at: at(4) }]), null, 'resolved or not');
});

test('a move carries no triage record: a whole move clears it by its new target, and a lesson joining by key brings none', async (t) => {
  const consumer = setup(t);
  const plugin = await checkout(consumer, 'plugin', pluginRepository());
  const id = await consumer.add('a lesson triaged in its project');
  await consumer.pipe(['update', id, '--triage', '-'], JSON.stringify(TRIAGE));
  await consumer.run(['update', id, '--target', 'plugin']);
  assert.deepEqual(readRowsOf(await plugin.inbox()).filter((row) => row.triage).length, 1, 'the record row moves with the lesson');
  assert.equal(fold(readRowsOf(await plugin.inbox())).find(id).triage, null, 'but the new target cleared it');
  const from = path.join(consumer.base, 'from.jsonl');
  const to = path.join(consumer.base, 'to.jsonl');
  const old = (days) => new Date(Date.now() - days * DAY).toISOString();
  appendRow(to, { event: 'add', id: 'dddd0001', at: old(9), tier: 'P2', target: 'plugin', key: 'k', note: 'held', evidence: [] });
  appendRow(from, { event: 'add', id: 'eeee0001', at: old(8), tier: 'P2', target: 'plugin', key: 'k', note: 'moving', evidence: [] });
  appendRow(from, { event: 'update', id: 'eeee0001', at: old(1), triage: { ...TRIAGE, at: old(1), project: 'notes-1', target: 'plugin' } });
  assert.deepEqual(moveLessons(from, to, ['eeee0001']), ['eeee0001']);
  assert.equal(fold(readRowsOf(to)).find('dddd0001').triage, null, 'the holder gets no record from the lesson that joined it');
});

test('similarLessons names the duplicate, not a lesson that only shares common words', () => {
  const { lessons } = fold([
    lesson('aaaaaaaa', 3, { note: 'git push exited 141 after the pre-push hook passed; the ssh connection idled out' }),
    lesson('bbbbbbbb', 2, { note: 'the agent dispatched a reviewer after the hook passed' }),
    lesson('cccccccc', 1, { note: 'push exited 141 (SIGPIPE) once the pre-push hook passed; ssh idled' }),
  ]);
  assert.deepEqual(similarLessons(lessons).get('cccccccc'), ['aaaaaaaa']);
  const pair = fold([lesson('aaaaaaaa', 2, { note: 'worktree bootstrap ran npm ci twice' }), lesson('bbbbbbbb', 1, { note: 'worktree bootstrap ran npm ci twice again' })]);
  assert.deepEqual(similarLessons(pair.lessons).get('bbbbbbbb'), ['aaaaaaaa'], 'two lessons are enough to compare');
});

test('triageOrder puts open lessons first, then by tier, then oldest first', () => {
  const rows = [lesson('aaaaaaaa', 1, { tier: 'P3' }), lesson('bbbbbbbb', 5), lesson('cccccccc', 2, { tier: 'P1' }), lesson('dddddddd', 9)];
  assert.deepEqual(fold(rows).lessons.sort(triageOrder).map((item) => item.id), ['cccccccc', 'dddddddd', 'bbbbbbbb', 'aaaaaaaa']);
});

test('the nudge is silent with nothing open, calm under the limits, and escalates naming every reason', async (t) => {
  const { inbox } = setup(t);
  const file = await inbox();
  const write = (rows) => {
    rmSync(file, { force: true });
    for (const row of rows) appendFileSync(file, `${JSON.stringify(row)}\n`, { flag: 'a' });
  };
  const line = (lessonsConfig) => nudge(file, { config: config(lessonsConfig), now: NOW });
  assert.equal(line(), '');
  mkdirSync(path.dirname(file), { recursive: true });
  write([lesson('aaaaaaaa', 3), lesson('bbbbbbbb', 1, { tier: 'P3' })]);
  assert.equal(line(), 'Lesson inbox: 2 open (P2 1, P3 1), the oldest 3 days old. `aidrian lesson list` shows open lessons in order. Only a person starts triage, in a separate session.');
  write([lesson('aaaaaaaa', 0)]);
  assert.match(line(), /^Lesson inbox: 1 open \(P2 1\), the oldest from today\./);
  write([lesson('aaaaaaaa', 30), lesson('bbbbbbbb', 1, { tier: 'P1' }), lesson('cccccccc', 1), { event: 'resolve', id: 'cccccccc', at: at(0), outcome: 'rejected', link: 'x' }]);
  assert.equal(
    line({ maxOpen: 1 }),
    'Lesson inbox needs triage: 1 P1 open; 2 open, over 1; the oldest is 30 days old, over 14. Tell the Human once, then go on with the task. ' +
      '`aidrian lesson list` shows open lessons in order. Only a person starts triage, in a separate session.',
  );
  write([lesson('aaaaaaaa', 30), lesson('bbbbbbbb', 1)]);
  assert.match(line({ maxOpen: 0, maxAgeDays: 0 }), /^Lesson inbox: 2 open/, '0 turns a limit off');
  assert.match(nudge(file, { config: { ...config(), names: { human: 'Sam', ai: null } }, now: NOW, command: '/x/aidrian' }), /Tell Sam once.*`\/x\/aidrian lesson list`/);
});

test('lessonStats counts what is open, what moved in the window, and whether each fix held', () => {
  const { lessons } = fold([
    lesson('aaaaaaaa', 40, { tier: 'P1', target: 'plugin' }),
    lesson('bbbbbbbb', 20, { target: 'project' }),
    lesson('cccccccc', 10, { tier: 'P3', key: 'k', source: 'auto' }),
    lesson('dddddddd', 9),
    lesson('eeeeeeee', 8),
    { event: 'resolve', id: 'bbbbbbbb', at: at(12), outcome: 'mechanism', link: 'abc', expect: 'report: x drops' },
    { event: 'resolve', id: 'dddddddd', at: at(5), outcome: 'rule', link: 'docs/x.md' },
    { event: 'resolve', id: 'eeeeeeee', at: at(4), outcome: 'merged', link: 'cccccccc' },
    { event: 'seen', id: 'dddddddd', at: at(1) },
    { event: 'add', id: 'ffffffff', at: at(1), key: 'k', note: 'again' },
  ]);
  const summary = lessonStats(lessons, { sinceMs: NOW - 30 * DAY, now: NOW });
  assert.deepEqual(summary.open, { count: 3, tiers: { P1: 1, P2: 1, P3: 1 }, targets: { plugin: 1, project: 0, none: 2 }, auto: 1, reopened: 1, oldest_days: 40 });
  assert.deepEqual(summary.window, {
    added: 3,
    seen_again: 3,
    resolved: 3,
    outcomes: { mechanism: 1, rule: 1, issue: 0, merged: 1, rejected: 0 },
    median_days_to_resolve: 4,
  });
  assert.deepEqual(summary.fixes.map((fix) => [fix.id, fix.outcome, fix.recurred, fix.held_days, fix.expect]), [
    ['bbbbbbbb', 'mechanism', 0, 12, 'report: x drops'],
    ['dddddddd', 'rule', 1, null, null],
  ]);
  const text = formatStats(summary, { file: '/s/inbox.jsonl', since: '30d' });
  assert.equal(
    text,
    [
      'Lesson inbox /s/inbox.jsonl',
      'Open: 3 (P1 1, P2 1, P3 1); plugin 1, project 0, no target 2; 1 automatic, 1 reopened; the oldest 40 days old.',
      'Since 30d: 3 added, 3 seen again, 3 resolved (mechanism 1, rule 1, merged 1), median 4 days to resolve.',
      'Fixes since 30d: 2; 1 held, 1 recurred.',
      `  bbbbbbbb  mechanism  ${at(12).slice(0, 10)}  held 12 days  lesson bbbbbbbb`,
      '            expect: report: x drops',
      `  dddddddd  rule  ${at(5).slice(0, 10)}  recurred once  lesson dddddddd`,
    ].join('\n'),
  );
});

test('stats prints the summary, and --json the same numbers', async (t) => {
  const { run, runProcess, add } = setup(t);
  await add('one', ['--tier', 'P1']);
  // As a process, so the stats command stays tested through bin/aidrian's own entry.
  assert.match(runProcess(['stats']).stdout, /^Lesson inbox .*inbox\.jsonl\nOpen: 1 \(P1 1, P2 0, P3 0\); plugin 0, project 0, no target 1; the oldest from today\.\nSince 30d: 1 added, 0 seen again, 0 resolved\.\nFixes since 30d: 0\.\n$/);
  const json = JSON.parse((await run(['stats', '--since', '7d', '--json'])).stdout);
  assert.deepEqual([json.since, json.open.count, json.window.added], ['7d', 1, 1]);
  assert.equal((await run(['stats', '--since', 'soon'])).stderr, '--since takes 7d, 24h, 30m, or YYYY-MM-DD, not soon\n');
});

test('--project reads another project\'s inbox, and a missing or unknown action prints the usage', async (t) => {
  const { repo, env, add } = setup(t);
  const id = await add('from the project');
  // As a process, so the list command stays tested through bin/aidrian's own entry, the exit code it sets, and what it writes.
  const elsewhere = spawnSync(CLI, ['lesson', 'list', '--json', '--project', repo], { cwd: tmpdir(), encoding: 'utf8', env });
  assert.deepEqual(JSON.parse(elsewhere.stdout).map((row) => row.id), [id]);
  for (const args of [[], ['show']]) {
    const usage = await cliCall(['lesson', ...args], { cwd: repo, env });
    assert.deepEqual([usage.status, usage.stderr.startsWith('usage: aidrian lesson add [--tier P1|P2|P3]')], [1, true]);
  }
});

test('a lesson another session writes while a resolve runs is never lost', async (t) => {
  // The other session opened the inbox before the resolve and writes after it. A resolve that replaced the file would
  // leave that write in the replaced copy, and the lesson would be gone.
  const { run, inbox, json, add } = setup(t);
  const target = await add('to resolve');
  const other = openSync(await inbox(), 'a');
  assert.equal((await run(['resolve', target, '--outcome', 'rejected', '--link', 'x'])).status, 0);
  writeSync(other, `${JSON.stringify({ event: 'add', id: 'feedf00d', at: new Date().toISOString(), note: 'from another session' })}\n`);
  closeSync(other);
  assert.deepEqual((await json(['list', '--all'])).map((row) => [row.note, row.status]), [['from another session', 'open'], ['to resolve', 'resolved']]);
});

test('every worktree of a repository shares one inbox, and two processes appending at once both land', async (t) => {
  const { repo, env, run, rows } = setup(t);
  spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init']);
  spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'task', path.join(repo, '..', 'task')]);
  // As a process: add reads its note on stdin.
  const fromWorktree = spawnSync(CLI, ['lesson', 'add'], { cwd: path.join(repo, '..', 'task'), input: 'from the worktree', encoding: 'utf8', env });
  assert.equal(fromWorktree.status, 0);
  // As processes, so the eight appends run at once, each reading its note on stdin.
  const add = (note) => new Promise((resolve) => {
    const child = spawn(CLI, ['lesson', 'add'], { cwd: repo, env });
    child.on('close', resolve);
    child.stdin.end(note);
  });
  assert.deepEqual(await Promise.all(Array.from({ length: 8 }, (_, i) => add(`parallel ${i}`))), Array(8).fill(0));
  assert.equal((await rows()).length, 9);
  assert.equal((await rows())[0].branch, 'task');
  assert.match((await run(['list'])).stdout, /from the worktree/);
});

// A row whose id fails the shape is refused by `fold`, which is right and stays exactly as strict: it is what keeps an
// id that could carry shell syntax out of every listing and out of the one substitution the OpenCode body makes. What
// was wrong is the volume. This is the one store whose purpose is that a problem is not lost, and other projects write
// into it, so a row vanishing from every count without a word is the wrong failure for it. `readRows` already counts
// lines it could not parse and returns the count; refused rows are counted the same way and surfaced, as a count and
// never as a per-row error. At zero today it costs nothing and makes a future non-zero visible instead of invisible.
test('fold counts the rows it refuses, so a refused row is not lost in silence', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const row = (id) => ({ event: 'add', id, at, tier: 'P1', kind: 'bug', target: 'plugin', note: 'n', evidence: 'e' });
  const clean = fold([row('aaaa0001'), row('aaaa0002')]);
  assert.equal(clean.refused, 0, 'nothing refused, and the count says so rather than being absent');
  assert.equal(clean.lessons.length, 2);
  const mixed = fold([row('aaaa0001'), row('a; rm -rf ~'), row('$(id)'), row('../escape'), row('-rf')]);
  assert.equal(mixed.refused, 4, 'every refused row is counted');
  assert.deepEqual(mixed.lessons.map((lesson) => lesson.id), ['aaaa0001'], 'and none of them became a lesson');
  // Rows of one lesson refused together count once each, not once per lesson: the count is of rows.
  assert.equal(fold([row('$(id)'), { event: 'resolve', id: '$(id)', at, outcome: 'rejected', link: 'x' }]).refused, 2);
  // A row with no id, or an empty one, is a structurally incomplete row and not a refused id: it is skipped as before
  // and not counted, because the count's line says an id was refused and that would be false of it. The listing case
  // below appends exactly those, and they must leave the count at zero.
  assert.equal(fold([row('aaaa0001'), { event: 'add', at, note: 'n' }, { ...row(''), id: '' }, { event: 'add', id: 7, at }]).refused, 0,
    'an idless row is skipped, not reported as a refused id');
});

test('the refused count reaches the reader, in stats and in the listing', async (t) => {
  const fx = setup(t);
  await fx.add('kept');
  // A row another project could have written, appended behind the one the command made.
  appendFileSync(await fx.inbox(), `${JSON.stringify({
    event: 'add', id: 'a; rm -rf ~', at: at(1), tier: 'P1', kind: 'bug', target: 'plugin', note: 'refused', evidence: 'e',
  })}\n`);
  const stats = await fx.run(['stats']);
  assert.equal(stats.status, 0, stats.stderr);
  assert.match(stats.stdout, /1 row refused/u, 'the stats say how many rows were refused');
  assert.equal((await fx.json(['stats'])).refused, 1, 'and the machine form carries the count');
  const list = await fx.run(['list']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /1 row refused/u, 'the listing says so too');
  // The count is all that is said: a refused row's own contents are never echoed, since another project wrote them.
  for (const output of [stats.stdout, list.stdout, JSON.stringify(await fx.json(['stats']))]) {
    assert.doesNotMatch(output, /rm -rf/u, 'a refused row is counted, never quoted');
  }
  // And a clean inbox says nothing about refusals, so the line is a signal rather than noise.
  const clean = setup(t);
  await clean.add('only this');
  assert.doesNotMatch((await clean.run(['stats'])).stdout, /refused/u, 'nothing refused, nothing said');
});

// The guarantee every id-bearing command rests on is that `fold` is the only thing turning stored rows into lessons.
// That was asserted in a comment and nowhere else, and the mistake this slice made twice was checking a property where
// it is produced rather than where it is consumed - so the chokepoint is checked mechanically here. A module that reads
// the store's rows and does not fold them has a path to an id the shape never saw.
test('nothing outside lesson-inbox.mjs reads the store rows without folding them', () => {
  const lib = path.resolve(import.meta.dirname, '../plugins/aidrian/lib');
  const files = readdirSync(lib).filter((name) => name.endsWith('.mjs'));
  // Only the modules that touch this store: a reader of the dispatch log or the session rows is another store's.
  const touching = files.filter((name) => name !== 'lesson-inbox.mjs'
    && /from '\.\/lesson-inbox\.mjs'/u.test(readFileSync(path.join(lib, name), 'utf8')));
  assert.ok(touching.includes('lesson-cli.mjs'), 'the command module is among them, so the scan reaches a real reader');
  for (const name of touching) {
    const text = readFileSync(path.join(lib, name), 'utf8');
    const reads = [...text.matchAll(/(.{0,6})readRows\(/gu)];
    for (const [, before] of reads) {
      assert.match(before, /fold\($/u, `${name} reads the store's rows without folding them`);
    }
  }
  // Non-vacuous: there are reads to find, and the pattern rejects a bare one.
  const bare = [...`const { rows } = readRows(file);`.matchAll(/(.{0,6})readRows\(/gu)];
  assert.equal(bare.length, 1);
  assert.doesNotMatch(bare[0][1], /fold\($/u, 'an unfolded read is recognised as one');
  assert.ok([...readFileSync(path.join(lib, 'lesson-cli.mjs'), 'utf8').matchAll(/readRows\(/gu)].length >= 5,
    'the command module really makes several reads, so the loop is not empty');
});
