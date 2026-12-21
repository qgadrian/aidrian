import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { prove } from '../scripts/opencode-container-custody-proof.mjs';

const args = ['--context', 'local'];
const image = `sha256:${'a'.repeat(64)}`;
const host = 'unix:///fixture/docker.sock';

function fixture(overrides = {}) {
  const calls = [];
  let id, nonce, exit;
  function docker(...argv) {
    if (argv[0] === 'context') return overrides.host ?? host;
    assert.equal(argv[0], '--config');
    assert.deepEqual(argv.slice(2, 4), ['--host', host]);
    const [command, ...rest] = argv.slice(4);
    calls.push([command, ...rest]);
    if (command === 'info') return overrides.info ?? 'linux/2';
    if (command === 'image') return JSON.stringify({ Id: image, Config: overrides.config ?? {} });
    if (command === 'create') {
      nonce = rest.at(-1);
      id = overrides.id ?? (id ? 'c' : 'b').repeat(64);
      exit = undefined;
      return id;
    }
    assert.equal(rest.at(-1) === id || (command === 'top' && rest[0] === id), true);
    if (command === 'logs') return `reaped ${nonce}\nadopted ${overrides.marker ?? nonce} 8`;
    if (command === 'top') {
      if (exit === undefined) return overrides.rows ?? 'PID PPID SID STAT\n20 10 20 S\n22 20 22 Ss';
      if (overrides.topSucceeded) return '';
      throw Object.assign(new Error(), { status: 1, stderr: overrides.stderr ?? `Container ${id} is not running` });
    }
    if (command === 'stop') exit = 0;
    if (command === 'kill') exit = 137;
    if (command === 'inspect') {
      if (exit === undefined) return '20';
      return JSON.stringify({ Status: 'exited', Running: false, Pid: 0, ExitCode: exit, OOMKilled: false, ...overrides.state });
    }
    assert.ok(['start', 'stop', 'kill', 'rm'].includes(command));
  }
  return { calls, docker };
}

test('requires explicit local context, Linux v2 and a cached volume-free image before create', async () => {
  let contacted = false;
  for (const invalid of [[], ['--context', '-x'], [...args, '--privileged']]) {
    await assert.rejects(prove(invalid, () => { contacted = true; }));
  }
  assert.equal(contacted, false);
  for (const options of [{ host: 'ssh://remote' }, { info: 'linux/1' }, { config: { Volumes: { '/data': {} } } }]) {
    const { calls, docker } = fixture(options);
    await assert.rejects(prove(args, docker));
    assert.ok(!calls.some(([cmd]) => cmd === 'create'));
  }
});

test('isolated cached image, distinct receipts, exact owned IDs and both exit paths', async () => {
  const { calls, docker } = fixture();
  const results = await prove(args, docker);
  assert.deepEqual(results.map(r => [r.mode, r.exitCode, r.cgroupEmpty]), [
    ['stop', 0, 'unverified'], ['kill', 137, 'unverified'],
  ]);
  assert.notEqual(results[0].active.nonce, results[1].active.nonce);
  for (const call of calls.filter(([cmd]) => cmd === 'create')) {
    assert.deepEqual(call.slice(0, -4), ['create', '--pull=never', '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '65534:65534',
      '--pids-limit', '16', '--memory', '128m', '--init=false', '--log-driver', 'local',
      '--entrypoint', 'node', image, '-e']);
  }
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'rm'), results.map(r => ['rm', '--force', r.id]));
});

test('never target ambiguous IDs, even for cleanup', async () => {
  const { calls, docker } = fixture({ id: 'short' });
  await assert.rejects(prove(args, docker));
  assert.equal(calls.at(-1)[0], 'create');
});

test('reject absent session leader, live PID, OOM, accessible top or unrelated daemon failure; always remove', async () => {
  for (const options of [
    { marker: 'stale' },
    { rows: 'PID PPID SID STAT\n20 10 20 S\n22 20 20 S' },
    { state: { Pid: 20 } }, { state: { OOMKilled: true } },
    { topSucceeded: true }, { stderr: 'daemon unavailable' },
  ]) {
    const { calls, docker } = fixture(options);
    await assert.rejects(prove(args, docker));
    assert.deepEqual(calls.at(-1), ['rm', '--force', 'b'.repeat(64)]);
  }
});
