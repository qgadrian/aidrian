import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paginatedRecovery, receiptReady, releaseShell, verify, verifyGroup, verifyRecovery, verifyStart, verifyToolReceipt } from '../scripts/opencode-embedded-continuation-proof.mjs';
import { isProofEntry } from '../scripts/opencode-embedded-history-proof.mjs';
import { firstTurnStatus } from '../plugins/aidrian/lib/hosts/opencode-recovery.mjs';

test('early Node 22 fallback requires a resolved script and excludes eval and print', () => {
  const { filename } = import.meta;
  assert.equal(isProofEntry({ filename }, '', []), false);
  assert.equal(isProofEntry({ filename }, `${filename}/missing`, []), false);
  assert.equal(isProofEntry({ filename }, filename, []), true);
  for (const flag of ['-e', '-p', '-pe', '--eval', '--eval=code', '--print', '--print=code']) {
    assert.equal(isProofEntry({ filename }, filename, [flag]), false, flag);
  }
  assert.equal(isProofEntry({ filename, main: false }, filename, []), false);
  assert.equal(isProofEntry({ filename, main: true }, '', []), true);
});

function invokeProof(...args) {
  return spawnSync(process.execPath, [...args, '--paginated', '--interrupt'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, PATH: '' }, encoding: 'utf8',
  });
}

test('eval importing the proof with its path as the first argument does not run it', () => {
  const relative = './scripts/opencode-embedded-continuation-proof.mjs';
  const absolute = join(import.meta.dirname, '..', relative);
  for (const entry of [absolute, relative]) {
    const result = invokeProof('-e', 'import(process.argv[1]).then(() => console.log("imported"))', entry);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'imported');
    const cli = invokeProof(entry);
    assert.equal(cli.status, 1, cli.stderr);
    assert.match(cli.stderr, /--paginated requires the orderly completed turn/);
  }
});

test('a symlinked proof validates conflicting flags before starting the SDK', t => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const alias = join(dir, 'checkout');
  symlinkSync(new URL('../', import.meta.url), alias, 'dir');
  const entry = join(alias, 'scripts', 'opencode-embedded-continuation-proof.mjs');
  assert.equal(isProofEntry({ filename: entry }, entry, ['--preserve-symlinks-main']), true);
  for (const options of [[], ['--preserve-symlinks-main']]) {
    const result = invokeProof(...options, entry);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /--paginated requires the orderly completed turn/);
  }
});

test('paginated control requires two fresh SDK starts and follows each native cursor', async t => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queries = [];
  let next;
  const list = (query, { signal }) => {
    queries.push(query);
    assert.ok(signal instanceof AbortSignal);
    if (!query.cursor) {
      next = `opaque:${queries.length}`;
      return { data: [{ id: 'a', type: 'user', text: 'brief' }], cursor: { next } };
    }
    assert.equal(query.cursor, next);
    return { data: [
      { id: 'b', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'done' }] },
      { id: 'c', type: 'idle', outcome: 'succeeded' },
    ], cursor: { next: null } };
  };
  const host = { message: { list } };
  assert.equal(await paginatedRecovery(firstTurnStatus, host, 'ses_probe', 'brief'), 'succeeded');
  const start = { sessionID: 'ses_probe', order: 'asc', limit: 1 };
  assert.deepEqual(queries, [start, { sessionID: 'ses_probe', cursor: 'opaque:1', limit: 100 },
    start, { sessionID: 'ses_probe', cursor: 'opaque:3', limit: 100 }]);
  await assert.rejects(paginatedRecovery(() => 'succeeded', host, 'ses_probe', 'brief'), /two fresh/);
});

test('the detached shell must match the spawned PID and have its own process group', () => {
  const probes = [];
  const probe = pid => probes.push(pid);
  verifyGroup(123, 123, probe);
  for (const [child, spawned] of [[123, 456], [1, 1], [0, 0], [-123, -123]]) {
    assert.throws(() => verifyGroup(child, spawned, probe), assert.AssertionError);
  }
  assert.deepEqual(probes, [-123]);
  assert.throws(() => verifyGroup(123, 123, () => { throw Error('missing group'); }), /missing group/);
});

test('nested shell disappearance requires both distinct, related PIDs to be gone', async t => {
  const check = (ids, live) => {
    const cwd = mkdtempSync(join(tmpdir(), 'nested-release-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, 'shell-pid'), ids);
    writeFileSync(join(cwd, 'parent-pid'), '222');
    return releaseShell(cwd, async () => {}, pid => {
      if (pid !== live) throw Object.assign(Error('gone'), { code: 'ESRCH' });
    }, true);
  };
  assert.equal(await check('111 222'), 'gone');
  for (const live of [111, 222]) await assert.rejects(check('111 222', live), /Shell outcome unknown/);
  for (const ids of ['111', '111 333', '222 222', '0 222']) await assert.rejects(check(ids), assert.AssertionError);
});

test('only a new receipt after release proves a shell write after host exit', async t => {
  const dir = () => {
    const cwd = mkdtempSync(join(tmpdir(), 'shell-release-'));
    writeFileSync(join(cwd, 'shell-pid'), '123');
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    return cwd;
  };
  const cwd = dir();
  const receipt = join(cwd, 'tool-receipt');
  assert.equal(receiptReady(receipt), false);
  for (const contents of ['', 'rec', 'recordedrecorded', 'recorded']) {
    writeFileSync(receipt, contents);
    assert.equal(receiptReady(receipt), contents === 'recorded');
  }
  const alive = pid => assert.equal(pid, 123);
  assert.equal(await releaseShell(cwd, async () => {
    assert.ok(existsSync(join(cwd, 'released')));
    writeFileSync(join(cwd, 'after-exit'), 'finished');
  }, alive), 'wrote');
  await assert.rejects(releaseShell(cwd, async () => {}, alive), assert.AssertionError);
  await assert.rejects(releaseShell(dir(), async () => {}, alive), /Shell outcome unknown/);
  const fail = code => () => { throw Object.assign(Error(code), { code }); };
  assert.equal(await releaseShell(dir(), async () => {}, fail('ESRCH')), 'gone');
  const late = dir();
  await assert.rejects(releaseShell(late, async () => {}, () => {
    writeFileSync(join(late, 'shell-timeout'), 'timeout');
    fail('ESRCH')();
  }), /Shell timed out/);
  const expired = dir();
  writeFileSync(join(expired, 'shell-timeout'), 'timeout');
  await assert.rejects(releaseShell(expired, async () => {}, fail('ESRCH')), /Shell timed out/);
  assert.equal(existsSync(join(expired, 'released')), false);
  await assert.rejects(releaseShell(dir(), async () => {}, fail('EPERM')), /EPERM/);
});

const directory = '/fixture';
const brief = 'Synthetic brief.\n\n';
const source = 'ses_a';
const destination = 'ses_b';
test('only the exact recorded destination and checked brief identify a start', () => {
  const fixture = { file: '/state/2026-12-19-roundtrip.md', sha: 'a'.repeat(64) };
  const value = { id: destination, session: destination, cwd: directory, name: null, at: 123,
    slug: 'roundtrip', brief: fixture.file, sha256: fixture.sha, chain: 1 };
  const check = (v, unread = false) => verifyStart({ value: v, unread }, destination, directory, fixture);
  check(value);
  assert.throws(() => check(null));
  assert.throws(() => check(value, true));
  for (const change of [{ id: source }, { session: source }, { cwd: '/' }, { chain: 2 },
    { brief: '/other/2026-12-19-roundtrip.md' }, { sha256: 'b'.repeat(64) }]) {
    assert.throws(() => check({ ...value, ...change }));
  }
});
const original = 'Finish the synthetic source turn. Reply done without using tools.';
const fresh = brief + 'Resume the synthetic fixture. Reply done without using tools.';
const root = id => ({ id, parent: null, directory });
const history = text => [['user', text], 'assistant', 'idle'];
const result = {
  source, destination, refused: true, afterRefusal: [root(source)],
  duringLaunch: 'running', afterCompletion: 'kept',
  roots: [root(source), root(destination)], idle: [source, destination],
  original: history(original), fresh: history(fresh),
};
const request = content => ({ kind: 'primary', messages: [{ role: 'user', content }] });
const requests = [request(original), request([{ type: 'text', text: fresh }])];

test('a shell write interrupted before tool acknowledgement cannot count as completed', () => {
  verifyToolReceipt(destination, destination, 'recorded');
  for (const [owner, contents] of [[source, 'recorded'], [destination, ''], [destination, 'recordedrecorded']]) {
    assert.throws(() => verifyToolReceipt(destination, owner, contents));
  }
  const { afterCompletion, fresh: completed, ...rest } = result;
  const snapshot = { ...rest, idle: [source] };
  verify(snapshot, requests, directory, brief, 'tool');
  assert.throws(() => verify(result, requests, directory, brief, 'tool'));
  assert.throws(() => verify(snapshot, [...requests, requests[1]], directory, brief, 'tool'));
  const expected = completed.slice(0, 2);
  const recovered = { roots: result.roots, destination, history: expected };
  verifyRecovery(recovered, snapshot, expected);
  for (const history of [[], completed.slice(0, 1), completed]) {
    assert.throws(() => verifyRecovery({ ...recovered, history }, snapshot, expected));
  }
});

test('exit before submission leaves an empty destination and only the source request', () => {
  const { afterCompletion, fresh: completed, ...rest } = result;
  const snapshot = { ...rest, idle: [source] };
  const check = rows => verify(snapshot, rows, directory, brief, 'before-prompt');
  check([requests[0]]);
  assert.throws(() => check(requests));
  assert.throws(() => check([requests[1]]));
  const recovered = { roots: result.roots, destination, history: [] };
  verifyRecovery(recovered, snapshot, []);
  for (const history of [completed.slice(0, 1), completed]) {
    assert.throws(() => verifyRecovery({ ...recovered, history }, snapshot, []));
  }
});

test('a pending request reached the provider but has no destination idle or completion claim', () => {
  const { afterCompletion, fresh: completed, ...rest } = result;
  const pending = { ...rest, idle: [source] };
  verify(pending, requests, directory, brief, 'pending');
  const recovered = { roots: result.roots, destination, history: [['user', fresh]] };
  verifyRecovery(recovered, pending, [['user', fresh]]);
  for (const history of [[], [['user', original]], completed.slice(0, 2), completed, [...recovered.history, ...recovered.history]]) {
    assert.throws(() => verifyRecovery({ ...recovered, history }, pending, [['user', fresh]]));
  }
  for (const change of [{ afterCompletion }, { fresh: completed }, { idle: result.idle }]) {
    assert.throws(() => verify({ ...pending, ...change }, requests, directory, brief, 'pending'));
  }
  for (const rows of [requests.slice(0, 1), [...requests, requests[1]]]) {
    assert.throws(() => verify(pending, rows, directory, brief, 'pending'));
  }
});

test('a fresh process must find the same roots and exact completed destination prompt', () => {
  const actual = { roots: result.roots, destination, history: result.fresh };
  verifyRecovery(actual, result);
  for (const change of [{ roots: [] }, { roots: [...actual.roots, root('ses_extra')] },
    { destination: source }, { history: result.original }, { history: result.fresh.slice(0, 2) }]) {
    assert.throws(() => verifyRecovery({ ...actual, ...change }, result), assert.AssertionError);
  }
});

test('duplicate attempts must encounter the shared claim at both stages', () => {
  for (const change of [{ duringLaunch: 'unknown' }, { afterCompletion: 'running' }, { afterCompletion: undefined }]) {
    assert.throws(() => verify({ ...result, ...change }, requests, directory, brief), assert.AssertionError);
  }
});

test('changed copy leaves only the original root; both completed turns stay in the project', () => {
  verify(result, requests, directory, brief);
  for (const change of [
    { destination: source }, { refused: false }, { afterRefusal: result.roots },
    { roots: [{ ...root(source), directory: '/elsewhere' }, root(destination)] },
    { roots: [root(source), { ...root(destination), directory: '/elsewhere' }] },
    { roots: [root(source), { ...root(destination), parent: source }] },
    { idle: [destination, source] }, { idle: [source] },
    { original: history(original).slice(0, 2) }, { fresh: history(fresh).slice(0, 2) },
  ]) assert.throws(() => verify({ ...result, ...change }, requests, directory, brief), assert.AssertionError);
});

test('both histories and both primary requests must match the exact synthetic prompts', () => {
  const altered = fresh.replace('\n\n', '\n');
  for (const change of [{ original: history(fresh) }, { fresh: history(altered) }]) {
    assert.throws(() => verify({ ...result, ...change }, requests, directory, brief), assert.AssertionError);
  }
  for (const traffic of [requests.slice(1), [...requests, request(fresh)], requests.with(1, request(altered))]) {
    assert.throws(() => verify(result, traffic, directory, brief), assert.AssertionError);
  }
});
