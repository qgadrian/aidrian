// The warning that another session marked the same local plan recently (lib/session-plan-marks.mjs otherMarks), as
// `aidrian plan marks` prints it and `aidrian plan set` and `record` add it on stderr (lib/plan-cli.mjs). Information
// only: it refuses nothing.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { foldCase } from '../plugins/aidrian/lib/fs.mjs';
import { noteFrom, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { commands, planCommand } from '../plugins/aidrian/lib/plan-cli.mjs';
import { DISPATCH_LOG, HANDOFF_STORE, OTHER_MARK_WINDOW_MS, otherMarks, PLANS, recordPlanMark, SESSION_FOLDERS } from '../plugins/aidrian/lib/session-plan-marks.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { cliCall } from './cli-call.mjs';

const PLAN = 'abc-483-implementation.md';
const PLAN_TEXT = '---\nstatus: "ready"\n---\n\n## Slices\n\n### Slice S1\n\n```yaml\nslice_id: "S1"\nstatus: "pending"\n```\n';
// A little after the clock, so every file the case writes now is dated before it, as a floor's time must be.
const NOW = Date.now() + 5000;
const ago = (minutes) => new Date(NOW - minutes * 60 * 1000);
const iso = (minutes) => ago(minutes).toISOString();
const POSIX = process.platform === 'win32' && `${SKIP_REQUIRES}POSIX folder modes and symlinks`;

// A project whose state folder is apart from it, with the plan in it. `mark` writes a session's mark as `aidrian plan`
// does; `read` asks otherMarks as the caller `session`, over the dispatch rows of `dispatch`.
function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-other-marks-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'project');
  const state = path.join(root, 'state');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(path.join(state, 'plans'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  const file = path.join(state, 'plans', PLAN);
  writeFileSync(file, PLAN_TEXT);
  const dispatch = [];
  const mark = (session, minutes, plan = PLAN) => assert.equal(recordPlanMark({ state, checkouts: [], session, plan, now: ago(minutes) }), true, `${session} marked`);
  const read = (session, extra = {}) => otherMarks({ state, checkouts: [], session, plan: PLAN, now: new Date(NOW), readDispatch: () => ({ rows: dispatch }), ...extra });
  const rows = (session) => readFileSync(path.join(state, 'sessions', session, PLANS), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const brief = (name, text, minutes = 0) => {
    const at = path.join(state, 'handoffs', name);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text);
    if (minutes) utimesSync(at, ago(minutes), ago(minutes));
    return at;
  };
  const as = (session, ...args) => cliCall(['plan', ...args], { cwd: dir, env: { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: session } });
  return { root, dir, state, file, dispatch, mark, read, rows, brief, as };
}

const child = (agent, session) => ({ event: 'dispatch', ts: iso(60), session_id: session, agent_id: agent, agent_type: 'general-purpose' });

test('another session`s mark within the window is named, and one older than the window, or the caller`s own, is not', (t) => {
  const fx = fixture(t);
  fx.mark('ses_A', 5);
  fx.mark('ses_B', 30);
  fx.mark('ses_C', 150);
  fx.mark('ses_D', 30, 'other-plan.md');
  assert.deepEqual(fx.read('ses_A'), { marks: [{ session: 'ses_B', lastMark: iso(30) }], briefs: [], unread: [] });
  assert.deepEqual(fx.read('ses_B').marks, [{ session: 'ses_A', lastMark: iso(5) }], 'the caller`s own mark is never its warning');
});

test('a child of the caller`s root, by a dispatch row, and the caller`s root seen from its child, are the caller`s own', (t) => {
  const fx = fixture(t);
  fx.dispatch.push(child('ses_kid', 'ses_A'));
  fx.mark('ses_kid', 10);
  fx.mark('ses_A', 20);
  fx.mark('ses_B', 30);
  assert.deepEqual(fx.read('ses_A').marks, [{ session: 'ses_B', lastMark: iso(30) }], 'the root reads past its child');
  assert.deepEqual(fx.read('ses_kid').marks, [{ session: 'ses_B', lastMark: iso(30) }], 'the child reads past its root');
});

test('a session the caller`s root was handed off from is left out, and none of the lineage is printed', (t) => {
  const fx = fixture(t);
  const store = openStore(fx.state, { checkouts: [], maxChain: 3 });
  assert.ok(noteFrom(store, 'ses_A', { slug: 'task', chain: 1, brief: path.join(store.handoffs, '2026-12-31-task.md'), route: 'clear', parent: 'ses_P' }, { now: NOW - 60_000 }));
  fx.mark('ses_P', 40);
  fx.mark('ses_B', 30);
  fx.mark('ses_A', 10);
  assert.deepEqual(fx.read('ses_A'), { marks: [{ session: 'ses_B', lastMark: iso(30) }], briefs: [], unread: [] });
  assert.deepEqual(fx.read('ses_B').marks.map(({ session }) => session), ['ses_A', 'ses_P'], 'another session reads both');
});

test('the marks of one root and its child are one entry with the newer time, and two roots are two', (t) => {
  const fx = fixture(t);
  fx.dispatch.push(child('ses_Rkid', 'ses_R'));
  fx.mark('ses_R', 50);
  fx.mark('ses_Rkid', 20);
  fx.mark('ses_S', 40);
  fx.mark('ses_S', 35);
  assert.deepEqual(fx.read('ses_A').marks, [{ session: 'ses_R', lastMark: iso(20) }, { session: 'ses_S', lastMark: iso(35) }]);
});

test('a session whose first mark is older than the window and who marks again is named with its new time; every mark is a row', (t) => {
  const fx = fixture(t);
  fx.mark('ses_B', 180);
  assert.deepEqual(fx.read('ses_A').marks, [], 'the old mark alone');
  fx.mark('ses_B', 10);
  assert.deepEqual(fx.read('ses_A').marks, [{ session: 'ses_B', lastMark: iso(10) }]);
  fx.mark('ses_C', 50);
  fx.mark('ses_C', 20);
  fx.mark('ses_C', 15);
  assert.deepEqual(fx.rows('ses_C').map(({ at }) => at), [iso(50), iso(20), iso(15)], 'each mark appends its own row');
  assert.deepEqual(fx.read('ses_A').marks.find(({ session }) => session === 'ses_C'), { session: 'ses_C', lastMark: iso(15) });
});

// A mark made soon after the first is the newest one a reader must see: dropped, the first mark ages out of the window
// while the session marked the plan well inside it.
test('a second mark soon after the first keeps the session named once the first is older than the window', (t) => {
  const fx = fixture(t);
  fx.mark('ses_B', 121);
  fx.mark('ses_B', 62);
  assert.deepEqual(fx.read('ses_A').marks, [{ session: 'ses_B', lastMark: iso(62) }]);
});

test('a dispatch row whose session_id is no session id maps nothing, and that id never reaches the output', (t) => {
  const fx = fixture(t);
  fx.dispatch.push(child('ses_kid', 'bad/id\u001b[31m'), { event: 'stop', agent_id: 'ses_kid2', session_id: 'ses_A' });
  fx.mark('ses_kid', 10);
  fx.mark('ses_kid2', 15);
  const read = fx.read('ses_A');
  assert.deepEqual(read.marks, [{ session: 'ses_kid', lastMark: iso(10) }, { session: 'ses_kid2', lastMark: iso(15) }], 'only a dispatch row maps');
  assert.doesNotMatch(JSON.stringify(read), /bad\/id/u);
});

test('a root that differs from the caller`s only in letter case is the caller`s own where the disk folds case', (t) => {
  const fx = fixture(t);
  fx.dispatch.push(child('ses_kid', 'SES_ROOT'));
  fx.mark('ses_kid', 10);
  const folds = foldCase('A') === foldCase('a');
  assert.deepEqual(fx.read('ses_root').marks, folds ? [] : [{ session: 'SES_ROOT', lastMark: iso(10) }]);
});

test('the dispatch log is read only once another session`s mark is found, and a log that cannot be read is named', (t) => {
  const fx = fixture(t);
  let reads = 0;
  const readDispatch = () => {
    reads += 1;
    throw new Error('the log is read');
  };
  fx.mark('ses_A', 10);
  assert.deepEqual(fx.read('ses_A', { readDispatch }), { marks: [], briefs: [], unread: [] });
  assert.equal(reads, 0, 'no candidate: no read');
  fx.mark('ses_B', 10);
  assert.deepEqual(fx.read('ses_A', { readDispatch }), { marks: [{ session: 'ses_B', lastMark: iso(10) }], briefs: [], unread: [DISPATCH_LOG] });
  assert.equal(reads, 1);
});

// readLog says when it read the log only in part: a line it skipped, or a rotated part that moved on every try. The
// edge that maps a child to its root may be the row it lost, so the warning names the log while it maps what it read.
test('a dispatch log read only in part maps the rows it holds and is named', (t) => {
  for (const partial of [{ skipped: 1, torn: false }, { skipped: 0, torn: true }]) {
    const fx = fixture(t);
    fx.mark('ses_kid', 10);
    fx.mark('ses_B', 20);
    const readDispatch = () => ({ rows: [child('ses_kid', 'ses_A')], ...partial });
    assert.deepEqual(fx.read('ses_A', { readDispatch }), { marks: [{ session: 'ses_B', lastMark: iso(20) }], briefs: [], unread: [DISPATCH_LOG] }, JSON.stringify(partial));
  }
  const whole = fixture(t);
  whole.mark('ses_B', 20);
  assert.deepEqual(whole.read('ses_A', { readDispatch: () => ({ rows: [], skipped: 0, torn: false }) }).unread, [], 'a whole read names nothing');
});

test('a brief names the plan only by its whole file name: a longer name that ends with it is another plan', { skip: POSIX }, (t) => {
  const fx = fixture(t);
  const longer = [4, 3, 2].map((minutes) => fx.brief(`2026-12-31-new-${minutes}.md`, `Resume new-${PLAN} and x${PLAN}, or ${PLAN}x.md, or ${PLAN}.bak.`, minutes));
  const whole = [
    fx.brief('2026-12-31-path.md', `Resume <state>/plans/${PLAN}.`, 10),
    fx.brief('2026-12-31-code.md', `Resume \`${PLAN}\`, slice S2`, 11),
  ];
  assert.equal(longer.length, 3);
  assert.deepEqual(fx.read('ses_A').briefs, whole, 'the three newer briefs name other plans and fill no slot');
});

// A plan name may hold `+`, `.`, `-` or `_`, so a name that ends or starts with another plan's, joined by one of
// them, is a plan of its own: only a path's `/`, whitespace, a quote, a backtick, a bracket, or the text's ends bound it.
test('a brief names the plan only at a bound: a name joined to it by `+`, `.`, `-` or `_` is another plan', { skip: POSIX }, (t) => {
  const plan = 'release-plan.md';
  // Whether a brief of `text` alone names the plan.
  const names = (text) => {
    const fx = fixture(t);
    const brief = fx.brief('2026-12-31-take.md', text, 1);
    const { briefs } = otherMarks({ state: fx.state, checkouts: [], session: 'ses_A', plan, now: new Date(NOW), readDispatch: () => ({ rows: [] }) });
    return briefs.length === 1 && briefs[0] === brief;
  };
  for (const joint of ['+', '.', '-', '_']) {
    const texts = [`Resume v2${joint}${plan} now`, `Resume ${plan}${joint}v2 now`, `Resume ${joint}${plan}${joint}`];
    assert.deepEqual(texts.map(names), [false, false, false], `${joint}: a joined name is another plan`);
  }
  const bounds = ['/', ' ', '\t', '\n', "'", '"', '`', '(', ')', '[', ']', '{', '}', '<', '>', '“', '”', '*'];
  const texts = [...bounds.map((edge) => `x${edge}${plan}${edge}x`), plan, `Resume ${plan}.`, `Resume ${plan}. Then S2.`,
    `Resume **${plan}**.`, `Resume *${plan}*, then S2`];
  assert.deepEqual(texts.map(names), texts.map(() => true), 'each bound, the text`s ends, and a sentence`s end name the plan');
});

test('recent briefs that name the plan are listed newest first, at most three; a symlinked one is unread, and an old one left out', { skip: POSIX }, (t) => {
  const fx = fixture(t);
  const named = [4, 3, 2, 1].map((minutes) => fx.brief(`2026-12-31-take-${minutes}.md`, `Resume ${PLAN} at S2.`, minutes));
  fx.brief('2026-12-31-other.md', 'Resume other-plan.md.');
  fx.brief('2026-12-30-old.md', `Resume ${PLAN}.`, 150);
  fx.brief('notes.md', `Resume ${PLAN}.`);
  const outside = path.join(fx.root, 'outside.md');
  writeFileSync(outside, `Resume ${PLAN}.`);
  const link = path.join(fx.state, 'handoffs', '2026-12-31-link.md');
  symlinkSync(outside, link);
  const read = fx.read('ses_A');
  assert.deepEqual(read.briefs, [named[3], named[2], named[1]]);
  assert.deepEqual(read.unread, [link], 'the symlink is a read that failed, through the store`s own brief reader');
});

// The brief read is the one read that names a refused store: with no other session's mark the lineage is never asked,
// and the store is still named; with one, the lineage gives no ancestor and names nothing more.
test('a handoff store that is refused is named by the brief read, and its lineage drops nothing', { skip: POSIX }, (t) => {
  const fx = fixture(t);
  mkdirSync(path.join(fx.state, 'handoffs'), { recursive: true });
  mkdirSync(path.join(fx.root, 'elsewhere'));
  symlinkSync(path.join(fx.root, 'elsewhere'), path.join(fx.state, 'handoffs', '.continue'));
  fx.mark('ses_A', 10);
  let reads = 0;
  const readDispatch = () => {
    reads += 1;
    return { rows: [] };
  };
  assert.deepEqual(fx.read('ses_A', { readDispatch }), { marks: [], briefs: [], unread: [HANDOFF_STORE] });
  assert.equal(reads, 0, 'no candidate: neither the log nor the lineage was asked');
  fx.mark('ses_P', 40);
  assert.deepEqual(fx.read('ses_A'), { marks: [{ session: 'ses_P', lastMark: iso(40) }], briefs: [], unread: [HANDOFF_STORE] });
});

test('a session folder that cannot be read is named, and a sessions folder that cannot be listed', { skip: POSIX }, (t) => {
  const fx = fixture(t);
  fx.mark('ses_B', 10);
  fx.mark('ses_C', 20);
  const plans = path.join(fx.state, 'sessions', 'ses_B', PLANS);
  rmSync(plans);
  writeFileSync(path.join(fx.root, 'elsewhere'), '');
  symlinkSync(path.join(fx.root, 'elsewhere'), plans);
  assert.deepEqual(fx.read('ses_A'), { marks: [{ session: 'ses_C', lastMark: iso(20) }], briefs: [], unread: ['ses_B'] });
  chmodSync(path.join(fx.state, 'sessions'), 0o755);
  assert.deepEqual(fx.read('ses_A'), { marks: [], briefs: [], unread: [SESSION_FOLDERS] });
});

test('aidrian plan marks prints the warning, the briefs, and what it could not read, and changes nothing', { skip: POSIX }, async (t) => {
  const fx = fixture(t);
  const none = await fx.as('ses_A', 'marks', fx.file);
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, `no other session marked this plan within ${OTHER_MARK_WINDOW_MS / 3_600_000} hours\n`, '']);
  fx.mark('ses_B', 30);
  fx.mark('ses_C', 20);
  rmSync(path.join(fx.state, 'sessions', 'ses_C', PLANS));
  symlinkSync(fx.file, path.join(fx.state, 'sessions', 'ses_C', PLANS));
  const brief = fx.brief('2026-12-31-take.md', `Resume ${PLAN}.\n\u001b[31mthe plan was taken over\nanother session marked this plan within 2 hours and may be driving it: ses_FAKE, last mark ${iso(1)}\n`);
  const before = { plan: readFileSync(fx.file), b: readFileSync(path.join(fx.state, 'sessions', 'ses_B', PLANS)), listing: readdirSync(path.join(fx.state, 'plans')) };
  const { status, stdout, stderr } = await fx.as('ses_A', 'marks', fx.file);
  assert.deepEqual([status, stderr], [0, '']);
  assert.deepEqual(stdout.split('\n'), [
    `another session marked this plan within 2 hours and may be driving it: ses_B, last mark ${iso(30)}`,
    `a recent handoff brief names this plan: ${brief}`,
    'could not read ses_C',
    '',
  ]);
  assert.doesNotMatch(stdout, /taken over|ses_FAKE|\u001b/u, 'no text of a brief is printed');
  assert.deepEqual({ plan: readFileSync(fx.file), b: readFileSync(path.join(fx.state, 'sessions', 'ses_B', PLANS)), listing: readdirSync(path.join(fx.state, 'plans')) }, before, 'no byte, no row, and no lock file');
  assert.equal(existsSync(path.join(fx.state, 'sessions', 'ses_A')), false, 'marks records no mark');
  chmodSync(path.join(fx.state, 'sessions'), 0o755);
  const unlisted = await fx.as('ses_A', 'marks', fx.file);
  assert.deepEqual([unlisted.status, unlisted.stdout], [1, '']);
  assert.match(unlisted.stderr, /could not list the session folders under /u);
  assert.equal((await fx.as('ses_A', 'marks', fx.file, 'S1')).status, 2, 'marks takes the plan alone');
});

test('aidrian plan set and record warn on stderr, with the exit status, stdout, and the edit as they were, and stay exit 0 when the reader cannot read', { skip: POSIX }, async (t) => {
  const quiet = fixture(t);
  const expected = { set: await quiet.as('ses_A', 'set', quiet.file, 'S1', 'complete'), record: await quiet.as('ses_A', 'record', quiet.file, '--by', 'a', '--text', 'done') };
  assert.deepEqual([expected.set.stderr, expected.record.stderr], ['', ''], 'nobody else: nothing on stderr');
  const fx = fixture(t);
  fx.mark('ses_B', 30);
  const warning = `another session marked this plan within 2 hours and may be driving it: ses_B, last mark ${iso(30)}\n`;
  const set = await fx.as('ses_A', 'set', fx.file, 'S1', 'complete');
  assert.deepEqual([set.status, set.stdout.replaceAll(fx.file, quiet.file), set.stderr], [0, expected.set.stdout, warning]);
  const record = await fx.as('ses_A', 'record', fx.file, '--by', 'a', '--text', 'done');
  assert.deepEqual([record.status, record.stdout.replaceAll(fx.file, quiet.file), record.stderr], [0, expected.record.stdout, warning]);
  assert.equal(readFileSync(fx.file, 'utf8'), readFileSync(quiet.file, 'utf8'), 'the same edits');
  chmodSync(path.join(fx.state, 'sessions'), 0o755);
  const unread = await fx.as('ses_A', 'set', fx.file, 'S1', 'blocked');
  assert.equal(unread.status, 0);
  assert.match(unread.stderr, /^could not read the session folders$/mu);
  assert.match(readFileSync(fx.file, 'utf8'), /status: "blocked"/u);
});

// The warning runs after the edit is written, so a throw in it, here a stderr write that fails as a closed pipe does,
// would otherwise reach planCommand's catch, which reads a failed write as a plan left as it was and exits 1.
test('a warning that throws after the edit leaves the finished mark at exit 0', (t) => {
  const fx = fixture(t);
  fx.mark('ses_B', 30);
  t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', (text) => {
    if (String(text).includes('another session marked this plan')) throw Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE', syscall: 'write' });
  });
  assert.equal(planCommand(['set', fx.file, 'S1', 'complete', '--project', fx.dir]), 0);
  assert.ok(errors.mock.calls.some(({ arguments: [text] }) => String(text).includes('another session marked this plan')), 'the warning was tried');
  assert.match(readFileSync(fx.file, 'utf8'), /status: "complete"/u);
});

test('plan-implement`s re-entry and planning-agent`s revision step run the command the CLI has, and refuse nothing by it', () => {
  const action = /\| (marks) FILE \[--project DIR\]$/u.exec(commands.plan.usage)?.[1];
  assert.equal(action, 'marks');
  const read = (rel) => readFileSync(path.resolve(import.meta.dirname, '../plugins/aidrian/skills', rel), 'utf8');
  const reentry = /\n5\. \*\*Re-entry\*\*[^\n]*(?:\n {3}[^\n]*)*/u.exec(read('plan-implement/SKILL.md'))?.[0] ?? '';
  const revision = /\n2\. [^\n]*(?:\n {3}[^\n]*)*/u.exec(read('planning-agent/SKILL.md').split('## Workflow')[1] ?? '')?.[0] ?? '';
  for (const [name, step] of [['plan-implement', reentry], ['planning-agent', revision]]) {
    // The sentence that names the command says it refuses nothing, and the step puts what it names in the risks.
    const sentence = new RegExp(`[^.]*\`aidrian plan ${action} <plan>\`[^.]*\\.`, 'u').exec(step)?.[0] ?? '';
    assert.match(sentence, /refuses nothing/u, name);
    assert.match(step.slice(step.indexOf(sentence)), /risks/u, name);
    // The command takes a plan of the state folder's plans/ alone (below), so each step runs it only for such a plan.
    assert.match(sentence, /`<state>\/plans\/`/u, `${name}: the step names only a plan the command takes`);
  }
});

// plan-implement also runs a design import's committed plan, which `aidrian plan marks` refuses as no local plan.
test('aidrian plan marks refuses a plan outside the state folder`s plans/, such as a design import`s', async (t) => {
  const fx = fixture(t);
  const design = path.join(fx.dir, 'docs', 'design-imports', 'shop', 'plan.md');
  mkdirSync(path.dirname(design), { recursive: true });
  writeFileSync(design, PLAN_TEXT);
  const { status, stderr } = await fx.as('ses_A', 'marks', design);
  assert.equal(status, 2);
  assert.match(stderr, /is not a plan directly in /u);
});
