// The first calls of a project run's issue session, made before `aidrian project start` has read the session's id: only
// the gate's pending mark holds it then, beside the start row written ahead of the launch (lib/project-run-guard.mjs
// markInStart). Each case lays that moment out on disk, then asks which mark holds the session or runs the agent gate
// hook in this process, as each host calls it; no start and no host runs. test/project-start-codex.test.mjs plays the same moment through a whole start.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CONFINE_PLAN } from '../plugins/aidrian/lib/project-confine.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { markInStart } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { appendToRun, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { markFolder, markPending, markUnattended, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-agent-gates.mjs';
import { DRIVER, ORIGIN, runFixture } from './project-start-fixture.mjs';
import { anchorClones, attemptClone } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { check as mainCheckoutCheck } from '../plugins/aidrian/lib/rules/main-checkout.mjs';

const SESSION = '0199a7f1-0000-7000-8000-00000000f157';
const OWN_BRANCH = 'feat/eng-1-export';

// The fixture's run with the folder of ENG-1's attempt 1, and what a case needs of it. `window` puts the disk back as it
// is from the launch until the start reads the session's id: the row written ahead, the issue running, the pending mark.
function firstWrites(t) {
  const fx = runFixture(t);
  const env = { ...fx.env, HOME: fx.home };
  const attempts = path.join(runFolder(fx.state, 'launch'), 'attempts');
  const folder = (n, key = 'ENG-1') => path.join(attempts, `${key}.${n}`);
  for (const name of ['drop', 'cache']) mkdirSync(path.join(folder(1), name), { recursive: true });
  execFileSync('git', ['clone', '-q', `--separate-git-dir=${path.join(folder(1), 'git')}`, fx.dir, path.join(folder(1), 'work')], { stdio: 'pipe' });
  execFileSync('git', ['config', '--file', path.join(folder(1), 'git', 'config'), 'remote.origin.url', ORIGIN]);
  for (const name of ['work', 'drop']) mkdirSync(path.join(folder(2), name), { recursive: true });
  const ledger = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl');
  const before = readFileSync(ledger);
  const append = (...rows) => assert.equal(appendToRun(fx.state, 'launch', () => ({ rows })).problem, undefined);
  const at = () => new Date().toISOString();
  const start = (more = {}, n = 1) => ({ event: 'start', key: 'ENG-1', attempt: n, session: DRIVER, name: `launch · ENG-1 · ${n}`, cwd: path.join(folder(n), 'work'), branch: OWN_BRANCH, drop: path.join(folder(n), 'drop'), pushUrl: ORIGIN, at: at(), outcome: 'uncertain', ...more });
  const issue = (state) => ({ event: 'issue', key: 'ENG-1', state, at: at() });
  const pending = (cwd = path.join(folder(1), 'work')) => assert.ok(markPending(DRIVER, { cwd, root: fx.dir, known: [], env }));
  const ownMark = () => assert.ok(markUnattended(SESSION, { root: fx.dir, cwd: path.join(folder(1), 'work'), env, tags: { project: 'launch', issue: 'ENG-1' } }));
  const reset = () => {
    rmSync(markFolder(env), { recursive: true, force: true });
    rmSync(path.join(folder(1), CONFINE_PLAN), { force: true });
    writeFileSync(ledger, before);
  };
  const window = () => {
    reset();
    pending();
    append(start({ pending: true }), issue('running'));
  };
  const work = path.join(folder(1), 'work');
  // The agent gate hook for one call, as the host `host` sends it from the folder `cwd`.
  const call = (host, input, cwd = work) => {
    const { CLAUDECODE, CLAUDE_CODE_SESSION_ID, CLAUDE_CONFIG_DIR, ...plain } = env;
    const own = host === 'codex' ? { ...plain, CODEX_THREAD_ID: SESSION } : { ...env, CLAUDE_CODE_SESSION_ID: SESSION };
    return callHook(handle, { session_id: SESSION, ...(host === 'codex' ? { turn_id: 'turn-1' } : {}), hook_event_name: 'PreToolUse', cwd, ...input }, { cwd, env: own });
  };
  return { ...fx, env, folder, work, ledger, append, start, issue, pending, ownMark, reset, window, call };
}

const patch = (file) => ({ tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch` } });
const write = (file) => ({ tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

test('the first calls of an issue session, before the start has read its id', async (t) => {
  const fx = firstWrites(t);
  const inWork = path.join(fx.work, 'new.txt');
  const read = () => readUnattendedMark(SESSION, { env: fx.env, home: fx.home });
  const held = (cwd = fx.work) => markInStart(read(), cwd, { reread: read, home: fx.home });

  await t.test('the mark that holds them is the very one the gate files next, so every guard answers the same from then on', () => {
    fx.window();
    assert.deepEqual(read(), { root: fx.dir, cwd: fx.work, pending: true });
    const first = held();
    const below = path.join(fx.work, '.aidrian');
    assert.deepEqual(held(below), first, 'from a folder below the clone\'s root too');
    fx.ownMark();
    assert.deepEqual(first, read());
    assert.equal(first.pending, undefined);
  });

  await t.test('through the hook, it writes its own attempt, and neither the ledger, another issue\'s plan, nor another branch', () => withGitFacts(async () => {
    fx.window();
    for (const [host, input, status] of [
      ['codex', patch('new.txt'), 0], ['claude', write(inWork), 0],
      ['codex', bash('git push origin HEAD:refs/heads/feat/eng-2-import'), 2],
      ['claude', write(path.join(fx.state, 'plans', 'eng-2-import.md')), 2], ['codex', patch(fx.ledger), 2],
    ]) {
      const ran = await fx.call(host, input);
      assert.equal(ran.status, status, `${host} ${JSON.stringify(input.tool_input)}: ${ran.stderr}`);
    }
  }));

  await t.test('through the hook, a session that works elsewhere writes nothing in the attempt while the start runs', async () => {
    fx.window();
    const ran = await fx.call('claude', write(inWork), fx.dir);
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /the folder of the project runs/u);
  });

  await t.test('a start that proves the sandbox still holds it to that proof first', async () => {
    fx.window();
    writeFileSync(path.join(fx.folder(1), CONFINE_PLAN), '{}');
    const ran = await fx.call('claude', write(inWork));
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /before it proves its sandbox/u);
  });

  const at = new Date().toISOString();
  const refused = {
    'a call from the attempt\'s folder beside the clone': () => path.join(fx.folder(1), 'drop'),
    'a pending mark that starts a session in another attempt\'s clone': () => fx.pending(path.join(fx.folder(2), 'work')),
    'a start not written ahead': () => {
      fx.reset();
      fx.pending();
    },
    'an attempt given back': () => fx.append(fx.start({ outcome: 'void' }), fx.issue('open')),
    'an attempt that ended': () => fx.append({ event: 'ended', key: 'ENG-1', attempt: 1, reason: 'stopped', at }, fx.issue('open')),
    'a halted run': () => fx.append({ event: 'halt', kind: 'proof', cause: 'a start failed', key: 'ENG-1', attempt: 1, at }),
    'a start superseded by a later attempt': () => fx.append(fx.start({ pending: true }, 2)),
    'a start settled as one the gate cannot name': () => fx.append(fx.start({ stopped: false })),
    'a ledger that cannot be read': () => writeFileSync(fx.ledger, 'not a ledger\n'),
  };
  await t.test('a state that proves no attempt of the session\'s leaves it the pending mark\'s hold', () => withGitFacts(() => {
    for (const [name, lay] of Object.entries(refused)) {
      fx.window();
      const cwd = lay();
      assert.equal(held(typeof cwd === 'string' ? cwd : fx.work)?.pending, true, name);
    }
  }));

  await t.test('a start that settles between the two reads leaves the session\'s own mark, which a second read finds', () => {
    fx.window();
    const first = read();
    fx.ownMark();
    fx.append(fx.start({ outcome: 'started', id: 'pid-1', child: SESSION }));
    const now = markInStart(first, fx.work, { reread: read, home: fx.home });
    assert.deepEqual([now.pending, now.project, now.issue], [undefined, 'launch', 'ENG-1']);
  });
});

// A linked clone is the half the unlinked case cannot speak for. There `roots.main` is the run's own main checkout, not
// the clone, so the reader that judges a target holding the main checkout (checkout.mjs holdsMainDenial) must still
// refuse removing that checkout from inside the clone: it is the one every session of the project shares. The clone's
// own folders do not lie inside it, so it loses nothing. `removalDenial` calls that reader with no guardedMain gate,
// so the Bash entry really arrives at it.
test('a linked clone may clear its own folders, and may never remove the run`s main checkout', (t) => {
  const fx = firstWrites(t);
  fx.window();
  fx.ownMark();
  anchorClones({ session: SESSION, env: fx.env, home: fx.home });
  t.after(() => anchorClones(null));
  // The precondition: with no link this would be the unlinked case again, which answers differently by design.
  const linked = attemptClone(fx.work);
  assert.deepEqual([linked?.main, linked?.unlinked], [realpathSync(fx.dir), undefined], JSON.stringify(linked));
  // The guard is this reader's first condition, and it reads the project at the call's own folder, which is the clone.
  const config = path.join(fx.work, '.aidrian/config.json');
  const team = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...team, git: { ...team.git, mainCheckout: { guard: true } } }));
  const guard = (command) => mainCheckoutCheck(command, { cwd: fx.work, env: fx.env });
  const removeMain = guard(`rm -rf ${fx.dir}`);
  assert.match(removeMain ?? '', /which holds the main checkout/u, `the run's main checkout by its path: ${removeMain}`);
  // And the clone's own folders stay the session's to clear.
  for (const command of [`rm -rf ${fx.work}`, 'rm -rf .', 'rm -rf ..', `rm -rf ${fx.folder(1)}`]) {
    assert.equal(guard(command), null, command);
  }
});
