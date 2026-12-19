// Two project runs on one machine whose drivers start a session at the same moment: each gate filed its pending mark, and
// each mark holds both new sessions until their own are filed. The mark of the start whose clone the call runs in holds
// the session (lib/unattended-mark.mjs pendingHold), then proves its attempt by that run's ledger as with one start
// (test/project-start-first-write.test.mjs). Each case lays that moment out on disk; no start and no host runs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { anchorClones, attemptClone } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { markInStart, projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { appendToRun, initRun, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { confinedShellVars, writeShellVars } from '../plugins/aidrian/lib/project-start.mjs';
import { ATTEMPT_ENV } from '../plugins/aidrian/lib/project-registries.mjs';
import { markFolder, markPending, PENDING_AGE, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-agent-gates.mjs';
import { DRIVER, ORIGIN, OTHER, runFixture } from './project-start-fixture.mjs';

const SESSION = '0199a7f1-0000-7000-8000-00000000f157';

// Two projects on one machine, each with a run of its own driver and one start written ahead: the marks of both lie in
// the first one's state root, where the hook reads them.
function twoStarts(t) {
  const fx = runFixture(t);
  // A temporary folder of its own: an issue session may write there, and both projects lie in the test's.
  const env = { ...fx.env, HOME: fx.home, TMPDIR: path.join(fx.root, 'tmp') };
  mkdirSync(env.TMPDIR);
  const beside = runFixture(t, { init: false });
  const file = path.join(beside.root, 'second.json');
  writeFileSync(file, JSON.stringify({ issues: [{ key: 'ENG-9', branch: 'feat/eng-9-share', status: 'unstarted', priority: 1 }] }));
  const made = initRun({ project: beside.project, config: beside.config, run: 'second', file, session: OTHER, env: beside.as(OTHER), home: beside.home });
  assert.equal(made.exitCode, 0, made.err.join('\n'));
  const at = new Date().toISOString();
  const starts = [[fx, 'launch', 'ENG-1', DRIVER, 'feat/eng-1-export'], [beside, 'second', 'ENG-9', OTHER, 'feat/eng-9-share']].map(([{ dir, state }, run, key, driver, branch]) => {
    const folder = path.join(runFolder(state, run), 'attempts', `${key}.1`);
    const [work, drop] = [path.join(folder, 'work'), path.join(folder, 'drop')];
    for (const each of [drop, path.join(folder, 'cache')]) mkdirSync(each, { recursive: true });
    execFileSync('git', ['clone', '-q', `--separate-git-dir=${path.join(folder, 'git')}`, dir, work], { stdio: 'pipe' });
    execFileSync('git', ['config', '--file', path.join(folder, 'git', 'config'), 'remote.origin.url', ORIGIN]);
    const append = (...rows) => assert.equal(appendToRun(state, run, () => ({ rows })).problem, undefined);
    append(
      { event: 'start', key, attempt: 1, session: driver, name: `${run} · ${key} · 1`, cwd: work, branch, drop, pushUrl: ORIGIN, at, outcome: 'uncertain', pending: true },
      { event: 'issue', key, state: 'running', at },
    );
    const pending = ({ session = driver, ...more } = {}) => {
      const marked = markPending(session, { cwd: work, root: dir, known: [], env, ...more });
      assert.ok(marked);
      return marked;
    };
    return { root: dir, run, key, driver, branch, folder, work, append, pending };
  });
  // The folder of the marks as both gates left it before either read its session's id.
  const overlap = () => {
    rmSync(markFolder(env), { recursive: true, force: true });
    return starts.map((start) => start.pending());
  };
  const read = (cwd) => readUnattendedMark(SESSION, { env, home: fx.home, cwd });
  const held = (cwd) => markInStart(read(cwd), cwd, { reread: () => read(cwd), home: fx.home });
  const call = (input, cwd) => callHook(handle, { session_id: SESSION, hook_event_name: 'PreToolUse', cwd, ...input }, { cwd, env: { ...env, CLAUDE_CODE_SESSION_ID: SESSION } });
  // Each start with the other one, so every case runs with the session's own mark listed first and listed second.
  const [first, second] = starts;
  return { ...fx, env, starts, pairs: [[first, second], [second, first]], overlap, read, held, call };
}

// One call that writes a new file in each of `folders`.
const write = (...folders) => ({ tool_name: 'Bash', tool_input: { command: folders.map((folder) => `echo x > '${path.join(folder, 'new.txt')}'`).join(' && ') } });

test('two starts at once: each session is held by the mark of the start whose clone it works in', (t) => {
  const fx = twoStarts(t);
  // One read of each clone's and each project's git facts serves every case: none changes one.
  return withGitFacts(async () => {
    await t.test('through the hook, its first writes in its own attempt pass, and a push of the other issue\'s branch is refused', async () => {
      fx.overlap();
      for (const [own] of fx.pairs) {
        const passed = await fx.call(write(own.work, path.join(own.folder, 'drop')), own.work);
        assert.equal(passed.status, 0, `${own.run}: ${passed.stderr}`);
      }
      // With the other one's mark listed first. No write to the other's clone: where the test's folder lies in /tmp, as
      // on Linux, any issue session may write there.
      const [other, own] = fx.starts;
      const push = ({ branch }) => fx.call({ tool_name: 'Bash', tool_input: { command: `git push origin HEAD:refs/heads/${branch}` } }, own.work);
      const refused = await push(other);
      assert.equal(refused.status, 2, own.run);
      assert.ok(refused.stderr.includes(own.branch), refused.stderr);
    });

    await t.test('so beside a background continuation another session of the same project starts, whichever mark is listed first', async () => {
      const [own] = fx.starts;
      for (const gate of ['ffffffff-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000a001']) {
        fx.overlap();
        own.pending({ session: gate, cwd: own.root });
        assert.deepEqual(fx.held(own.work), { root: own.root, cwd: own.work, project: own.run, issue: own.key }, gate);
        assert.equal(fx.held(own.root).pending, true, gate);
      }
      // Through the hook, with the continuation's mark listed first.
      const passed = await fx.call(write(own.work), own.work);
      assert.equal(passed.status, 0, passed.stderr);
    });

    await t.test('a session in neither clone, and one beside its clone, keep the hold of the first mark', () => {
      fx.overlap();
      const first = fx.read();
      assert.equal(first.pending, true);
      for (const cwd of [fx.dir, ...fx.starts.map(({ folder }) => path.join(folder, 'drop'))]) assert.deepEqual(fx.held(cwd), first, cwd);
    });

    await t.test('a mark that does not hold the session is never chosen: one whose gate listed it, or one that lapsed', () => {
      for (const [own, other] of fx.pairs) {
        const left = { root: other.root, cwd: other.work, pending: true };
        fx.overlap();
        const marked = own.pending({ known: [SESSION] });
        assert.deepEqual(fx.held(own.work), left, `${own.run} listed`);
        own.pending();
        const lapsed = new Date(Date.now() - PENDING_AGE - 1000);
        utimesSync(marked, lapsed, lapsed);
        assert.deepEqual(fx.held(own.work), left, `${own.run} lapsed`);
      }
    });

    await t.test('a pending mark nobody can read leaves the hold the first mark gives, whatever the call\'s folder', () => {
      const { starts: [own, other] } = fx;
      // Listed second, it leaves the first mark's hold, which is the session's own.
      const [, unreadable] = fx.overlap();
      writeFileSync(unreadable, 'not json');
      assert.deepEqual(fx.held(own.work), { root: own.root, cwd: own.work, project: own.run, issue: own.key });
      // Listed first, it holds every session.
      const [hidden] = fx.overlap();
      writeFileSync(hidden, 'not json');
      for (const { work } of fx.starts) assert.deepEqual(fx.held(work), { root: null, pending: true }, work);
      // A third start's, listed last: neither session is held by a mark picked by its folder.
      fx.overlap();
      writeFileSync(path.join(markFolder(fx.env), 'pending.zzz-third-driver.json'), 'not json', { mode: 0o600 });
      const first = fx.read();
      assert.deepEqual([first.pending, first.cwd], [true, own.work]);
      assert.deepEqual(fx.read(other.work), first);
      assert.equal(fx.held(other.work).pending, true);
    });

    await t.test('each session gets its shell environment, and the confine rule admits it from its own clone alone', () => {
      fx.overlap();
      for (const own of fx.starts) {
        // What the SessionStart hook hands the session, without which its proof never runs.
        const vars = { [ATTEMPT_ENV]: `${own.run}/${own.key}.1` };
        assert.equal(writeShellVars(own.folder, vars), null);
        assert.deepEqual(confinedShellVars({ session: SESSION, cwd: own.work, env: fx.env, home: fx.home }), vars, own.run);
        const call = { session_id: SESSION, tool_name: 'Bash', tool_input: { command: `aidrian project confine ${own.run} ${own.key}` } };
        const confine = (cwd) => projectCommandDenial({ ...call, cwd }, { names: { human: 'the Human' } }, { home: fx.home });
        assert.equal(confine(own.work), null, own.run);
        assert.match(confine(own.root)?.reason ?? '', /not that one/u, own.run);
      }
    });

    await t.test('a clone links to its own run\'s main checkout, though the other start\'s mark is listed first', () => {
      fx.overlap();
      anchorClones({ session: SESSION, env: fx.env, home: fx.home });
      try {
        const [other, own] = fx.starts;
        assert.equal(fx.read().cwd, other.work);
        const { main, unlinked } = attemptClone(own.work);
        assert.deepEqual([main, unlinked], [realpathSync(own.root), undefined]);
      } finally {
        anchorClones(null);
      }
    });

    await t.test('the ledger still proves the chosen mark: a halt of its run leaves the pending hold, and the other run\'s halt does not', () => {
      fx.overlap();
      const [own, other] = fx.starts;
      other.append({ event: 'halt', kind: 'proof', cause: 'a start failed', key: other.key, attempt: 1, at: new Date().toISOString() });
      assert.deepEqual(fx.held(own.work), { root: own.root, cwd: own.work, project: own.run, issue: own.key });
      assert.deepEqual(fx.held(other.work), { root: other.root, cwd: other.work, pending: true });
    });
  });
});
