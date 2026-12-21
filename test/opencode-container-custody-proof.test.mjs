import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { dockerCommand, prove } from '../scripts/opencode-container-custody-proof.mjs';
import { inspect } from 'node:util';
import { observeColima } from '../scripts/opencode-container-observer.mjs';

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
    if (command === 'image') return JSON.stringify({ Id: image, Architecture: 'arm64', Config: overrides.config ?? {},
      RepoDigests: overrides.digests ?? ['node@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20'] });
    if (command === 'create') {
      nonce = rest.at(-1);
      id = overrides.id ?? (id ? 'c' : 'b').repeat(64);
      exit = undefined;
      return id;
    }
    if (command === 'exec') {
      assert.deepEqual(rest.slice(0, 4), ['-i', id, 'node', '-e']);
      assert.ok(Buffer.isBuffer(rest.at(-1).archives));
      if (overrides.transferError) throw Error('short transfer');
      return;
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
  for (const invalid of [[], ['--context', '-x'], [...args, '--privileged'], [...args, '--observe-colima']]) {
    await assert.rejects(prove(invalid, () => { contacted = true; }));
  }
  assert.equal(contacted, false);
  for (const options of [{ host: 'ssh://remote' }, { info: 'linux/1' }, { config: { Volumes: { '/data': {} } } }]) {
    const { calls, docker } = fixture(options);
    await assert.rejects(prove(args, docker));
    assert.ok(!calls.some(([cmd]) => cmd === 'create'));
  }
});

const vmArgs = ['--context', 'colima', '--observe-colima'];
test('reader check takes no SDK inputs and uses only the pinned offline container', async () => {
  const args = [...vmArgs, '--reader-check'];
  const unexpected = () => assert.fail('unexpected SDK, observer or Docker access');
  for (const invalid of [[...args, '--lock', 'x'], [...args, '--sdk'], ['--context', 'local', '--reader-check']])
    await assert.rejects(prove(invalid, unexpected, unexpected, unexpected, unexpected), /--context colima/);
  await assert.rejects(prove(args, fixture({ digests: [] }).docker, unexpected, unexpected, unexpected), /image digest/);
  const { docker, calls } = fixture();
  await prove(args, docker, unexpected, unexpected, scan => scan(Buffer.from('opaque'), 'synthetic'));
  assert.deepEqual(calls.map(([cmd]) => cmd), ['info', 'image', 'create', 'start', 'exec', 'rm']);
  assertSingleLog(calls[2]);
  assert.ok(calls[2].some(arg => arg.includes('noexec,nosuid,nodev')));
  assert.equal(calls[4][5], 'synthetic');
});

const stageArgs = [...vmArgs, '--stage-only', '--lock', 'reviewed', '--sha256', 'a'.repeat(64)];
const bundle = () => ({ record: { fingerprint: 'a'.repeat(64), bytes: 1, files: 1 }, input: Buffer.from('a') });

function assertSingleLog(args) {
  assert.equal(args[args.indexOf('--log-driver') + 1], 'local');
  assert.deepEqual(args.filter((_, i) => args[i - 1] === '--log-opt'), ['max-size=1m', 'max-file=1', 'compress=false']);
}

test('stage-only uses the pinned offline image and cleans up before returning without an SDK turn', async () => {
  const prepare = extract => { extract(Buffer.from('opaque')); return bundle(); };
  for (const options of [{}, { transferError: true }, { digests: [] }]) {
    const { docker, calls } = fixture(options);
    const result = prove(stageArgs, docker, undefined, prepare);
    if (options.digests) {
      await assert.rejects(result, /image digest/);
      assert.ok(!calls.some(([cmd]) => cmd === 'create'));
      continue;
    }
    if (options.transferError) await assert.rejects(result, /short transfer/);
    else assert.deepEqual((await result).dependencies, bundle().record);
    assert.deepEqual(calls.map(([cmd]) => cmd), ['info', 'image', 'create', 'start', 'exec', 'rm']);
    const create = calls[2];
    assertSingleLog(create);
    assert.equal(create[create.indexOf('--network') + 1], 'none');
    assert.match(create[create.indexOf('--tmpfs') + 1], /^\/tmp:rw,noexec,nosuid,nodev,size=768m,/);
    for (const flag of ['--read-only', '--cpus', '--memory', '--pids-limit', 'no-new-privileges', '65534:65534', image])
      assert.ok(create.includes(flag));
    assert.deepEqual(calls.at(-1), ['rm', '--force', 'b'.repeat(64)]);
  }
});

test('offline start and extraction failures survive exact-ID cleanup timeout without binary output', async () => {
  const id = 'b'.repeat(64);
  for (const phase of ['start', 'exec', 'cleanup']) {
    const { docker } = fixture();
    const times = [];
    const run = (...argv) => {
      if (!['start', 'exec', 'rm'].includes(argv[4])) return docker(...argv);
      return dockerCommand(argv, (_, command, options) => {
        times.push(options.timeout);
        if (command[4] === 'rm') {
          assert.deepEqual(command.slice(4), ['rm', '--force', id]);
          throw Error('cleanup timeout');
        }
        if (phase === command[4]) {
          if (phase === 'start') throw Error('start timeout');
          throw Object.assign(Error('binary-secret'), { code: 'ETIMEDOUT', output: [Buffer.from('binary-secret')] });
        }
        return command[4] === 'start' ? id : Buffer.alloc(0);
      });
    };
    await assert.rejects(prove(stageArgs, run, undefined, extract => extract(Buffer.from('opaque'))), error => {
      if (phase === 'cleanup') return error.message === 'cleanup timeout' && !(error instanceof AggregateError);
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      assert.match(error.errors[0].message, phase === 'start' ? /start timeout/ : /ETIMEDOUT/);
      assert.equal(error.errors[1].message, 'cleanup timeout');
      assert.doesNotMatch(inspect(error, { depth: null }), /binary-secret|<Buffer/);
      return true;
    });
    assert.deepEqual(times, phase === 'start' ? [8000, 30000] : [8000, 90000, 30000]);
  }
});

test('only an exact bounded offline diagnostic survives EPIPE; never forward bytes or arbitrary codes', () => {
  function reject(stderr, expected, code = 'EPIPE') {
    const args = ['exec', { archives: Buffer.from('private-data') }];
    assert.throws(() => dockerCommand(args, (_, argv, options) => {
      assert.equal(options.timeout, 90000);
      throw Object.assign(Error('private-data'), { code, stderr: Buffer.from(stderr), stdout: Buffer.from('private-data') });
    }), error => {
      assert.equal(error.message, `Offline extraction failed (${expected})`);
      assert.doesNotMatch(inspect(error, { depth: null }), /private-data|<Buffer/);
      return true;
    });
  }
  reject('HEADER 2 3 120\n', 'HEADER archive=2 entry=3 type=120');
  for (const invalid of ['HEADER 2 3 120\nprivate-data', 'HEADER 2 3 120\n\n', 'HEADER 2 3 120',
    'HEADER 2 3 256\n', 'HEADER 514 3 120\n', 'HEADER 2 60002 120\n', 'HEADER 02 3 120\n',
    'UNKNOWN 2 3 120\n', 'private-data'.repeat(10), '']) reject(invalid, 'EPIPE');
  reject('private-data', 'FAILED', 'private-data');
});

test('Staging requires explicit Colima arguments before staging or Docker access', async () => {
  let called = false;
  const unexpected = () => { called = true; };
  for (const invalid of [stageArgs.map(a => a === '--stage-only' ? '--sdk' : a), [...args, '--stage-only'], ['--context', 'colima', '--stage-only'], [...args, '--observe-colima', '--stage-only'],
    [...vmArgs, '--stage-only'], stageArgs.slice(0, -2), [...stageArgs.slice(0, -1), 'bad']])
    await assert.rejects(prove(invalid, unexpected, unexpected, unexpected));
  assert.equal(called, false);
});

function fakeObserver(ready, outcome, code = 0) {
  return (id, rows, stop) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    const key = `${id} 20 22`;
    function finish() {
      child.exitCode = code;
      child.stdout.end(`terminated ${key} ${outcome}\n`);
      child.emit('close', code);
    }
    child.kill = finish;
    return observeColima(id, rows, () => {
      stop();
      finish();
    }, (command, argv, options) => {
      assert.equal(command, 'colima');
      assert.deepEqual(argv.slice(0, 5), ['ssh', '--', 'python3', '-u', '-c']);
      assert.deepEqual(argv.slice(-3), [id, '20', '22']);
      assert.equal(options.timeout, 20000);
      child.exitCode = null;
      child.stdout.write(`ready ${ready ?? key}\n`);
      return child;
    });
  };
}

test('deadline-forced EOF rejects valid receipts after client exit and removes the container', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, docker } = fixture();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdout.once('close', () => child.emit('close', 0));
  const monitor = (id, rows, stop) => observeColima(id, rows, () => {
    stop();
    child.stdout.write(`terminated ${id} 20 22 zero\n`);
    child.exitCode = 0;
    child.emit('exit', 0);
    // Let readline consume both receipts. An SSH helper still holds the pipe.
    setImmediate(() => t.mock.timers.tick(21000));
  }, () => {
    assert.ok(!child.stdout.destroyed, 'unexpected second probe after observer timeout');
    child.stdout.write(`ready ${id} 20 22\n`);
    return child;
  });
  await assert.rejects(prove(vmArgs, docker, monitor), /Colima observer deadline exceeded/);
  assert.ok(child.stdout.destroyed);
  assert.deepEqual(calls.at(-1), ['rm', '--force', 'b'.repeat(64)]);
});

test('only an explicit zero read verifies emptiness; removal preserves both pidfd exits', async () => {
  for (const outcome of ['zero', 'unverified']) {
    const results = await prove(vmArgs, fixture().docker, fakeObserver(null, outcome));
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.deepEqual(result.pidfdExits, ['20', '22']);
      assert.equal(result.cgroupEmpty, outcome === 'zero' ? 'observed' : 'unverified');
    }
  }
});

test('wrong VM readiness prevents stop; malformed or failed observer never passes; cleanup still runs', async () => {
  for (const [ready, outcome, code] of [['wrong', 'zero', 0], [null, 'missing', 0], [null, 'zero', 1]]) {
    const { docker, calls } = fixture();
    await assert.rejects(prove(vmArgs, docker, fakeObserver(ready, outcome, code)));
    assert.equal(calls.some(([command]) => command === 'stop'), !ready);
    assert.deepEqual(calls.at(-1), ['rm', '--force', 'b'.repeat(64)]);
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
      '--pids-limit', '32', '--memory', '128m', '--init=false', '--log-driver', 'local',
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
