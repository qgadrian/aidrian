// The ready checks hold: no draft is marked ready while a check on its head has not finished, or while a check its last
// edit re-queues has not shown yet (lib/rules/github/ready-checks.mjs). Every gh here is test/fixtures/ready-checks/gh.mjs,
// in-process through gh's exec seam under the real forge adapter, or as a program on PATH: nothing reaches GitHub. Each
// repository is a temporary one, with no GIT_DIR.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runGh } from '../plugins/aidrian/lib/forges/github-cli.mjs';
import { createGithubForge } from '../plugins/aidrian/lib/forges/github.mjs';
import { runReadyWait } from '../plugins/aidrian/lib/pr-ready-wait.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check, checkMcp, EDIT_WINDOW_MS, SAME_COMMAND_REASON } from '../plugins/aidrian/lib/rules/github/ready-checks.mjs';
import { OVERRIDE } from '../plugins/aidrian/lib/rules/github/ready-hold.mjs';
import { answer, URL7 } from './fixtures/ready-checks/gh.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const FAKE_GH = path.join(ROOT, 'test/fixtures/ready-checks/gh.mjs');
const NOW = Date.parse('2026-11-11T12:00:00Z');
const at = (ms) => new Date(NOW + ms).toISOString().replace(/\.000Z$/u, 'Z');
const LONG_AGO = at(-3_600_000);

// A temporary aidrian project with an origin on acme/notes, and its state folder beside it.
function repo(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-ready-checks-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  writeFileSync(path.join(dir, '.gitignore'), 'bin/\nspec.json\ngh.log\n');
  mkdirSync(path.join(root, 'state/tmp'), { recursive: true });
  return dir;
}

const run = (name, startedAt, status = 'COMPLETED', conclusion = 'SUCCESS') =>
  ({ __typename: 'CheckRun', name, status, conclusion: status === 'COMPLETED' ? conclusion : '', startedAt, workflowName: 'CI' });
const status = (context, state, startedAt) => ({ __typename: 'StatusContext', context, state, startedAt });

// The view of draft 7: opened long ago, with the checks `rollup` on its head.
const draft = (rollup, more = {}) => ({ url: URL7, number: 7, isDraft: true, createdAt: LONG_AGO, statusCheckRollup: rollup, ...more });
const GREEN = [run('Check (Node 22)', at(-600_000)), run('Conventional Commit title', at(-590_000))];

// The hold's forge seam over gh's exec seam: the real adapter and runner, with only gh's process replaced.
function seam(spec) {
  const calls = [];
  const exec = (file, args, options) => {
    assert.equal(file, 'gh');
    assert.equal(options.killSignal, 'SIGKILL');
    calls.push(args);
    return answer(args, spec);
  };
  const forge = (cwd, options) => createGithubForge({ ...options, cwd, run: (args, given) => runGh(args, { ...given, exec }) });
  return { calls, forge };
}

const judge = (dir, spec, command = 'gh pr ready 7', more = {}) => {
  const { calls, forge } = seam(spec);
  return { calls, reason: check(command, { cwd: dir, env: {}, forge, now: () => NOW, ...more }) };
};

test('a check on the head that has not finished holds the draft, and the deny names it and the route', (t) => {
  const dir = repo(t);
  const pending = [
    [run('Conventional Commit title', '0001-01-01T00:00:00Z', 'QUEUED')],
    [run('Check (Node 22)', at(-5_000), 'IN_PROGRESS')],
    [run('Deploy', at(-5_000), 'WAITING')],
    [status('ci/legacy', 'PENDING', at(-5_000))],
    [status('required/e2e', 'EXPECTED', null)],
  ];
  for (const rows of pending) {
    // The quoted spellings the shell runs as `gh pr ready 7`, which the ready hold's parser reads, are judged the same.
    for (const command of ['gh pr ready 7', `gh pr ready ${URL7}`, 'gh pr ready', 'gh -R acme/notes pr ready 7', 'git push && gh pr ready 7',
      'gh pr re""ady 7', 'gh pr rea\\dy 7', "gh pr 'ready' 7", 'gh pr r""eady 7', 'gh pr rea""""dy 7', 'gh pr re""""ady 7', 'gh pr r\\e\\a\\d\\y 7',
      // A backslash and a line break inside the word, which the shell drops.
      'gh pr r\\\neady 7']) {
      const { reason, calls } = judge(dir, { view: draft([...GREEN, ...rows]) }, command);
      assert.match(reason ?? '', /^Blocked: pull request #7 has checks that have not finished/u, `${command}: ${JSON.stringify(rows)}`);
      assert.ok(reason.includes(rows[0].name ?? rows[0].context), reason);
      // A call that names the repository, by `-R` or a URL, gets the pull request's URL in the commands the deny names.
      const ref = command.includes(URL7) || command.includes('-R') ? URL7 : '7';
      assert.ok(reason.includes(`\`gh pr checks ${ref} --watch\``), `${command}: ${reason}`);
      assert.ok(reason.includes(`\`gh pr ready ${ref}\` in a separate call`), `${command}: ${reason}`);
      assert.equal(calls.length, 1, 'one view of the pull request, and no edit read while a check is pending');
    }
  }
  // A help flag gh reads as false runs the ready: it is held like any other.
  assert.match(judge(dir, { view: draft([run('CI', at(-1_000), 'IN_PROGRESS')]) }, 'gh pr ready 7 --help=false').reason ?? '', /#7 has checks that have not finished/u);
  // A check that finished and failed is not pending: the ready runs, and the failure is the review's to read.
  assert.equal(judge(dir, { view: draft([...GREEN, run('Lint', at(-500_000), 'COMPLETED', 'FAILURE')]), edits: {} }).reason, null);
});

test('a draft whose last edit no check has started since is held for the window, then runs', (t) => {
  const dir = repo(t);
  // The body was edited five seconds ago, and every check started before it: the re-queued title check has not shown.
  const edited = judge(dir, { view: draft(GREEN), edits: { lastEditedAt: at(-5_000) } });
  assert.match(edited.reason ?? '', /^Blocked: pull request #7 had its body edited at 2026-11-11T11:59:55Z, and no check has started since/u);
  // The route is a wait that ends once the new run shows: `gh pr checks --watch` reads the old run and returns at once.
  assert.match(edited.reason, /`gh pr checks 7 --watch` returns at once and a ready sent after it is refused again/u);
  assert.match(edited.reason, /Wait with `aidrian pr ready-wait 7`/u);
  assert.match(edited.reason, /`gh pr ready 7` in a separate call/u);
  assert.ok(edited.reason.includes(at(-5_000 + EDIT_WINDOW_MS)), 'the deny says when the hold lifts with no check to wait for');
  assert.equal(edited.calls.length, 2);
  // A title renamed after the body edit is the newer change.
  assert.match(judge(dir, { view: draft(GREEN), edits: { lastEditedAt: at(-20_000), renamedAt: at(-3_000) } }).reason ?? '', /had its title changed at/u);
  // A draft opened seconds ago is held with no edit read.
  const opened = judge(dir, { view: draft([], { createdAt: at(-4_000) }) });
  assert.match(opened.reason ?? '', /was opened at/u);
  assert.equal(opened.calls.length, 1);
  // A check that started after the edit has shown: done, it runs; still running, it is pending.
  assert.equal(judge(dir, { view: draft([...GREEN, run('Conventional Commit title', at(-2_000))]), edits: { lastEditedAt: at(-5_000) } }).reason, null);
  // Past the window, or an edit time ahead of this clock by more than the window, it runs.
  assert.equal(judge(dir, { view: draft(GREEN), edits: { lastEditedAt: at(-EDIT_WINDOW_MS - 1) } }).reason, null);
  assert.equal(judge(dir, { view: draft(GREEN), edits: { lastEditedAt: at(EDIT_WINDOW_MS + 1_000) } }).reason, null);
  assert.equal(judge(dir, { view: draft(GREEN), edits: { lastEditedAt: null } }).reason, null);
});

test('a command that edits a title or body, or opens a pull request, and marks one ready is refused with no gh call', (t) => {
  const dir = repo(t);
  for (const command of [
    'gh pr edit 7 --body-file body.md && gh pr ready 7',
    'gh pr edit 7 -F body.md; gh pr ready 7',
    'gh pr edit 7 --title "fix: x" && gh pr ready 7',
    'gh pr ready 7 && gh pr edit 7 -b "new body"',
    'gh pr create --draft --title "fix: x" --body-file b.md && gh pr ready',
    'gh pr edit 7 --body-file body.md && gh pr re""ady 7',
  ]) {
    const { reason, calls } = judge(dir, { view: draft(GREEN), edits: {} }, command);
    assert.equal(reason, SAME_COMMAND_REASON, command);
    assert.equal(calls.length, 0, command);
  }
  // An edit of labels or reviewers re-queues nothing.
  assert.equal(judge(dir, { view: draft(GREEN), edits: {} }, 'gh pr edit 7 --add-label bug && gh pr ready 7').reason, null);
});

test('the hold lets the command run when it cannot read the checks, with no draft, with the override, and outside a project', (t) => {
  const dir = repo(t);
  assert.equal(judge(dir, { view: null }).reason, null, 'a view that fails');
  assert.equal(judge(dir, { view: draft(GREEN, { createdAt: at(-1_000) }), edits: null }).reason !== null, true, 'opened just now needs no edit read');
  assert.equal(judge(dir, { view: draft(GREEN), edits: null }).reason, null, 'an edit read that fails');
  assert.equal(judge(dir, { view: draft('not a list') }).reason, null, 'a rollup it cannot read');
  assert.equal(judge(dir, { view: { ...draft([run('CI', at(-1), 'IN_PROGRESS')]), isDraft: false } }).reason, null, 'not a draft: nothing to hold');
  for (const command of ['gh pr ready 7 --undo', 'gh pr ready "$PR"', 'echo done']) {
    const { reason, calls } = judge(dir, { view: draft([run('CI', at(-1), 'IN_PROGRESS')]) }, command);
    assert.equal(reason, null, command);
    assert.equal(calls.length, 0, command);
  }
  const lifted = check('gh pr ready 7', { cwd: dir, env: { [OVERRIDE]: '1' }, forge: seam({}).forge, now: () => NOW });
  assert.equal(lifted, null, 'the ready hold\'s override lifts this hold too');
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-ready-checks-none-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const none = judge(outside, { view: draft([run('CI', at(-1), 'IN_PROGRESS')]) });
  assert.deepEqual([none.reason, none.calls.length], [null, 0], 'a folder in no project');
  // A call past its deadline lets it run.
  const late = seam({ view: draft([run('CI', at(-1), 'IN_PROGRESS')]) });
  assert.equal(check('gh pr ready 7', { cwd: dir, env: {}, forge: late.forge, now: () => NOW, startedAt: NOW - 5_000 }), null);
  assert.equal(late.calls.length, 0);
});

// Lesson a6361b08: a lane marked a draft ready on green checks three commits past the head its review record covered.
test('a draft whose review record covers another head is held, and one it covers, none_needed included, or with no record runs', (t) => {
  // No git: the record is keyed by the repository the view's URL names, and the project is found by its config alone.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-ready-checks-head-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  const HEAD = 'a'.repeat(40);
  const OLD = 'b'.repeat(40);
  const record = (status, head) => {
    const state = emptyState(7, 'acme/notes');
    state.rounds.push({ head });
    state.outcome = { status, head, at: '2026-11-11T11:00:00.000Z' };
    writeLocalState(projectAt(dir), state);
  };
  const view = draft(GREEN, { headRefOid: HEAD });
  assert.equal(judge(dir, { view, edits: {} }).reason, null, 'no record: a person\'s ready is theirs');
  record('extension_check', OLD);
  const held = judge(dir, { view, edits: {} }).reason;
  assert.match(held ?? '', /^Blocked: this marks pull request #7 ready at aaaaaaa, and the last review covered bbbbbbb, not head aaaaaaa/u);
  assert.ok(held.includes('`aidrian pr reviewed-head 7`'), held);
  const mcp = checkMcp({ owner: 'acme', repo: 'notes', pullNumber: 7, draft: false }, { cwd: dir, env: {}, forge: seam({ view, edits: {} }).forge, now: () => NOW });
  assert.equal(mcp, held, 'the MCP form is held the same');
  // An attempt on the head that reviewed nothing, such as too_large or error, is no coverage: held.
  for (const status of ['too_large', 'error']) {
    record(status, HEAD);
    assert.match(judge(dir, { view, edits: {} }).reason ?? '', new RegExp(`ended \`${status}\`, which is no review of it`, 'u'), status);
  }
  record('none_needed', HEAD);
  assert.equal(judge(dir, { view, edits: {} }).reason, null, 'none_needed on the head is a covered head');
  record('received', HEAD);
  assert.equal(judge(dir, { view, edits: {} }).reason, null);
  assert.equal(judge(dir, { view: { ...view, isDraft: false }, edits: {} }).reason, null, 'not a draft');
});

test('the MCP form holds draft false while a check is pending, and refuses a body edit in the same call', (t) => {
  const dir = repo(t);
  const given = { owner: 'acme', repo: 'notes', pullNumber: 7 };
  const mcp = (input, spec) => {
    const { calls, forge } = seam(spec);
    return { calls, reason: checkMcp(input, { cwd: dir, env: {}, forge, now: () => NOW }) };
  };
  const held = mcp({ ...given, draft: false }, { view: draft([run('CI', at(-1_000), 'IN_PROGRESS')]) });
  assert.match(held.reason ?? '', /#7 has checks that have not finished/u);
  assert.deepEqual(held.calls[0].slice(0, 3), ['pr', 'view', '7']);
  assert.ok(held.calls[0].includes('acme/notes'), 'the repository the call names');
  assert.equal(mcp({ ...given, draft: true }, { view: draft([run('CI', at(-1_000), 'IN_PROGRESS')]) }).reason, null);
  const both = mcp({ ...given, draft: false, body: 'new body' }, {});
  assert.deepEqual([both.reason, both.calls.length], [SAME_COMMAND_REASON, 0]);
  assert.equal(mcp({ ...given, draft: false }, { view: draft(GREEN), edits: {} }).reason, null);
});

// `aidrian pr ready-wait`, the route the edit hold names: it polls the view the hold reads until the hold lifts.
test('ready-wait waits until the run an edit re-queues has shown and finished, and times out while held', async (t) => {
  const dir = repo(t);
  // `viewMs`: how long each view read takes on the test's clock.
  const wait = async (argv, steps, { start = NOW, viewMs = 0 } = {}) => {
    let clock = start;
    let step = 0;
    const spec = { ...steps[0] };
    const { calls, forge } = seam(spec);
    const out = [];
    const sleep = async (ms) => {
      clock += ms;
      step = Math.min(step + 1, steps.length - 1);
      Object.assign(spec, steps[step]);
    };
    const budgets = [];
    const forgeAt = (options) => {
      const real = forge(dir, options);
      return {
        change: (...args) => {
          budgets.push(['view', options.timeoutMs]);
          clock += viewMs;
          return real.change(...args);
        },
        changeEdits: (...args) => {
          budgets.push(['edits', options.timeoutMs]);
          return real.changeEdits(...args);
        },
      };
    };
    const code = await runReadyWait(argv, { forgeAt, now: () => clock, sleep, cwd: dir, log: (line) => out.push(line), error: (line) => out.push(line) });
    return { code, out, calls, budgets, polls: step + 1 };
  };
  const edits = { lastEditedAt: at(-2_000) };
  // Edited two seconds ago with only the old run: held; the re-queued title check shows, runs, and passes.
  const shown = await wait(['7'], [
    { view: draft(GREEN), edits },
    { view: draft(GREEN), edits },
    { view: draft([...GREEN, run('Conventional Commit title', at(1_000), 'IN_PROGRESS')]), edits },
    { view: draft([...GREEN, run('Conventional Commit title', at(1_000))]), edits },
  ]);
  assert.equal(shown.code, 0, shown.out.join('\n'));
  assert.equal(shown.polls, 4);
  // No review record, as for a pull request reviewed by hand: the hook's review hold lets ready run, so the clear line
  // names no reviewed-head, which exits 2 on no record and would send the session round a loop.
  assert.match(shown.out.at(-1), /^clear: .*: mark it ready with `gh pr ready 7`$/u);
  assert.ok(!shown.out.at(-1).includes('reviewed-head'), shown.out.at(-1));
  // Still held when the timeout ends: exit 2, naming the hold. The last sleep is cut short, so the last poll reads with
  // two seconds left, and a check that clears before the timeout is seen.
  const held = await wait(['7', '--timeout-sec', '10'], [{ view: draft([run('CI', at(-1_000), 'IN_PROGRESS')]), edits }]);
  assert.equal(held.code, 2);
  assert.match(held.out.at(-1), /^held at the 10 s timeout: pull request #7 has checks that have not finished on its head: CI/u);
  assert.deepEqual(held.budgets, [['view', 10_000], ['view', 5_000], ['view', 2_000]]);
  const short = await wait(['7', '--timeout-sec', '4'], [{ view: draft([run('CI', at(-1_000), 'IN_PROGRESS')]), edits }, { view: draft(GREEN), edits: {} }]);
  assert.deepEqual([short.code, short.budgets], [0, [['view', 4_000], ['view', 2_000], ['edits', 2_000]]]);
  // The view and the edit-time read share one deadline: a slow view leaves the edit read only what is left.
  const slow = await wait(['7', '--timeout-sec', '10'], [{ view: draft(GREEN), edits }], { viewMs: 4_000 });
  assert.deepEqual(slow.budgets.slice(0, 2), [['view', 10_000], ['edits', 6_000]]);
  // A call that names another repository, by `-R` or by a URL, an Enterprise one included, is named by the URL gh gave.
  const other = await wait(['7', '-R', 'acme/notes'], [{ view: draft(GREEN), edits: {} }]);
  assert.ok(other.out.at(-1).endsWith(`\`gh pr ready ${URL7}\``), other.out.at(-1));
  const enterprise = 'https://github.example/acme/notes/pull/7';
  const linked = await wait([enterprise, '--timeout-sec', '1'], [{ view: draft([run('CI', at(-1_000), 'IN_PROGRESS')], { url: enterprise }), edits }]);
  assert.ok(linked.out.at(-1).includes(`\`gh pr checks ${enterprise} --watch\``) && linked.out.at(-1).includes(`\`aidrian pr ready-wait ${enterprise}\` again`), linked.out.at(-1));
  assert.equal((await wait(['7', '-R', 'github.example/acme/notes'], [{ view: draft(GREEN), edits: {} }])).code, 0, 'a host in -R');
  // A review record of another head: clear of CI, and the line names a review round and reviewed-head before the ready,
  // with the repository as the call named it, its Enterprise host kept, by a URL and by -R alike.
  const HEAD = 'a'.repeat(40);
  const state = emptyState(7, 'acme/notes');
  state.rounds.push({ head: 'b'.repeat(40) });
  state.outcome = { status: 'received', head: 'b'.repeat(40), at: '2026-11-11T11:00:00.000Z' };
  writeLocalState(projectAt(dir), state);
  const stale = await wait(['7'], [{ view: draft(GREEN, { headRefOid: HEAD }), edits: {} }]);
  assert.equal(stale.code, 0);
  assert.match(stale.out.at(-1), /^clear of CI: .*does not cover its head aaaaaaa\. Run a review round on this head, then `aidrian pr reviewed-head 7` until it exits 0, then mark it ready with `gh pr ready 7`$/u);
  const reviewedBy = async (argv, url) => (await wait(argv, [{ view: draft(GREEN, { headRefOid: HEAD, url }), edits: {} }])).out.at(-1);
  for (const argv of [[enterprise], ['7', '-R', 'github.example/acme/notes']]) {
    const line = await reviewedBy(argv, enterprise);
    assert.ok(line.includes('`aidrian pr reviewed-head 7 --repo github.example/acme/notes`') && line.endsWith(`\`gh pr ready ${enterprise}\``), line);
  }
  assert.ok((await reviewedBy(['7', '-R', 'acme/notes'], URL7)).includes('`aidrian pr reviewed-head 7 --repo acme/notes`'), 'github.com needs no host');
  state.outcome = { status: 'received', head: HEAD, at: '2026-11-11T12:00:00.000Z' };
  writeLocalState(projectAt(dir), state);
  assert.match(await reviewedBy(['7'], URL7), /^clear: .*: mark it ready with `gh pr ready 7`$/u, 'a record of the head names no review step');
  // Not a draft: clear at once. A view gh cannot read, or a bad argument: exit 3.
  assert.equal((await wait(['7'], [{ view: { ...draft(GREEN), isDraft: false } }])).code, 0);
  // Merged, or closed: no draft either, but no clear, since its head is frozen and nothing pushed after counts.
  for (const state of ['MERGED', 'CLOSED']) {
    const ended = await wait(['7'], [{ view: { ...draft(GREEN), isDraft: false, state, headRefOid: 'c'.repeat(40) } }]);
    assert.equal(ended.code, 3, state);
    assert.match(ended.out.at(-1), /^aidrian pr ready-wait: pull request #7 is (?:merged|closed), and its head is frozen(?: while it stays closed)? at ccccccccc\. A push to its branch reaches neither it nor its base/u);
  }
  assert.equal((await wait(['7'], [{ view: null }])).code, 3);
  for (const argv of [[], ['seven'], ['7', '--timeout-sec', '0'], ['7', '-R', '--json']]) assert.equal((await wait(argv, [{}])).code, 3, argv.join(' '));
});

// One hook run with the fake gh first on PATH, its calls logged. The hook runs under test/fixtures/frozen-clock.mjs, so
// the ready hold's deadline (deadlineForge, from the hook's start) gives each gh call its whole time however slowly a
// loaded machine starts the hook: these tests check what the hold decides, and test/ready-hold.test.mjs its deadline.
function hookRun(dir, script, payload, spec) {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec));
  const log = path.join(dir, 'gh.log');
  writeFileSync(log, '');
  const result = spawnSync(process.execPath, ['--import', path.join(ROOT, 'test/fixtures/frozen-clock.mjs'), path.join(ROOT, 'plugins/aidrian/scripts', script)], {
    input: JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', ...payload, cwd: dir }),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, READY_CHECKS_SPEC: path.join(dir, 'spec.json'), READY_CHECKS_LOG: log, AIDRIAN_TELEMETRY: '0' },
  });
  return { ...result, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

test('the Bash and GitHub MCP hooks hold a ready while a check is pending, in a project without product feedback', (t) => {
  const dir = repo(t);
  // Real time, since the hooks read the clock: the checks started a minute ago and the draft is old.
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const pending = { view: draft([run('Conventional Commit title', minuteAgo, 'IN_PROGRESS')], { createdAt: hourAgo }) };
  const bash = hookRun(dir, 'hook-bash.mjs', { tool_name: 'Bash', tool_input: { command: 'gh pr ready 7' } }, pending);
  assert.equal(bash.status, 2, bash.stderr);
  assert.match(bash.stderr, /Conventional Commit title/u);
  const mcp = hookRun(dir, 'hook-mcp-github.mjs', { tool_name: 'mcp__github__update_pull_request_draft_state', tool_input: { owner: 'acme', repo: 'notes', pullNumber: 7, draft: false } }, pending);
  assert.equal(mcp.status, 2, mcp.stderr);
  assert.match(mcp.stderr, /#7 has checks that have not finished/u);
  const green = hookRun(dir, 'hook-bash.mjs', { tool_name: 'Bash', tool_input: { command: 'gh pr ready 7' } },
    { view: draft([run('Conventional Commit title', minuteAgo)], { createdAt: hourAgo }), edits: { lastEditedAt: hourAgo } });
  assert.equal(green.status, 0, green.stderr);
  assert.equal(green.calls.length, 2, green.calls.join('\n'));
});
