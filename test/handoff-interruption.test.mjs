import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CLAIM_AGE, claimBusy, claimStart, dropClaim, isStartClaimId, keepClaim, openStore, sweep } from '../plugins/aidrian/lib/handoff-markers.mjs';

test('a start claim id is exactly 32 lowercase hexadecimal characters', () => {
  const id = '0123456789abcdef'.repeat(2);
  assert.equal(isStartClaimId(id), true);
  for (const invalid of [null, undefined, [id], id.toUpperCase(), id.slice(1), `${id}0`, `${id}\n`, 'x'.repeat(32)]) {
    assert.equal(isStartClaimId(invalid), false);
  }
});

const markers = new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url);
const interrupted = `
  import { claimStart, keepClaim, openStore } from ${JSON.stringify(markers.href)};
  const [state, session, phase] = process.argv.slice(1);
  const store = openStore(state, {});
  const { claimId } = claimStart(store, session);
  if (!claimId) throw Error('Missing claim');
  if (phase === 'launch' && !keepClaim(store, session, { claimId, starting: true })) throw Error('Missing hold');
  process.exit(17);
`;

test('a process interrupted after retaining its launch claim blocks retries beyond the initial claim window', t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-interruption-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  for (const phase of ['initial', 'launch']) {
    const session = `ses_${phase}`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', interrupted, state, session, phase],
      { encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 17, result.stderr);
    const store = openStore(state, {});
    const file = join(store.dir, `claim-${session}.json`);
    const written = Math.floor(statSync(file).mtimeMs);
    const { claimId } = JSON.parse(readFileSync(file, 'utf8'));
    const retry = elapsed => claimStart(store, session, { now: written + elapsed });
    assert.deepEqual(retry(CLAIM_AGE), { busy: 'running' });
    if (phase === 'initial') {
      assert.equal(retry(CLAIM_AGE + 1).claimed, true);
      continue;
    }
    assert.deepEqual(retry(CLAIM_AGE + 1), { busy: 'kept' });
    const day = 24 * 60 * 60 * 1000;
    sweep(store, written + day);
    assert.deepEqual(retry(day), { busy: 'kept' });
    sweep(store, written + day + 1);
    assert.equal(claimBusy(store, session, { now: written + day + 1 }), 'kept');
    assert.deepEqual(retry(day + 1), { busy: 'kept' });
    assert.equal(dropClaim(store, session, { claimId }), true);
    assert.equal(retry(day + 1).claimed, true);
  }
});

test('preflight, sweep and acquisition preserve unreadable or inconsistent claims', t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-unreadable-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const store = openStore(state, {});
  const session = 'ses_unknown';
  const file = join(store.dir, `claim-${session}.json`);
  assert.equal(claimStart(store, session).claimed, true);
  for (const bytes of ['{', '{"kept":false}', '{"at":1,"kept":false,"starting":true}', '{"at":1,"kept":false,"claimId":"bad"}']) {
    writeFileSync(file, bytes);
    const written = Math.floor(statSync(file).mtimeMs);
    assert.equal(claimBusy(store, session, { now: written + 5000 }), 'running');
    assert.equal(claimBusy(store, session, { now: written + 5001 }), 'kept');
    const now = written + 90 * 86400000;
    sweep(store, now);
    assert.equal(claimBusy(store, session, { now }), 'kept');
    assert.deepEqual(claimStart(store, session, { now }), { busy: 'kept' });
    assert.equal(claimBusy(store, session, { now, unread: true }), null);
  }
});

test('expired, missing and stale owners cannot promote or release a claim; legacy holds survive', t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-owner-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const store = openStore(state, {});
  const session = 'ses_owner';
  const file = join(store.dir, `claim-${session}.json`);
  const first = claimStart(store, session);
  assert.match(first.claimId, /^[a-f0-9]{32}$/u);
  utimesSync(file, 1, 1);
  assert.equal(keepClaim(store, session, { ...first, starting: true }), null);
  const second = claimStart(store, session);
  assert.notEqual(second.claimId, first.claimId);
  assert.ok(keepClaim(store, session, second));
  const bytes = readFileSync(file, 'utf8');
  for (const stale of [undefined, first, { claimId: 'bad' }]) {
    assert.equal(keepClaim(store, session, stale), null);
    assert.equal(dropClaim(store, session, stale), false);
    assert.equal(readFileSync(file, 'utf8'), bytes);
  }
  assert.equal(dropClaim(store, session, second), true);
  assert.equal(keepClaim(store, session, second), null);
  writeFileSync(file, '{"at":1,"kept":true}');
  utimesSync(file, 1, 1);
  assert.equal(claimStart(store, session).busy, 'kept');
  assert.equal(dropClaim(store, session, second), false);
  assert.equal(keepClaim(store, session, second), null);
  writeFileSync(file, '{"at":1,"kept":false}');
  assert.equal(claimBusy(store, session), 'running');
  utimesSync(file, 1, 1);
  assert.equal(claimStart(store, session).claimed, true);
});

test('a busy store lock refuses claim mutations without disturbing the current owner', t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-locked-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const store = openStore(state, {});
  const owner = claimStart(store, 'ses_owner');
  assert.ok(owner.claimed);
  const lock = join(store.dir, '.launch-claims.lock.2');
  writeFileSync(lock, JSON.stringify({ host: hostname(), pid: process.pid }));
  const clear = ['armed', 'ready', 'taken'].map(kind => join(store.dir, `${kind}-old.json`));
  const unrelated = join(store.dir, 'tasks-old.json');
  for (const file of [...clear, unrelated]) {
    writeFileSync(file, 'old');
    utimesSync(file, 1, 1);
  }
  sweep(store);
  for (const file of clear) assert.equal(readFileSync(file, 'utf8'), 'old');
  assert.throws(() => statSync(unrelated), { code: 'ENOENT' });
  assert.deepEqual(claimStart(store, 'ses_other'), { busy: 'unknown' });
  assert.equal(keepClaim(store, 'ses_owner', owner), null);
  assert.equal(dropClaim(store, 'ses_owner', owner), false);
  rmSync(lock);
  sweep(store);
  for (const file of clear) assert.throws(() => statSync(file), { code: 'ENOENT' });
  assert.ok(keepClaim(store, 'ses_owner', owner));
  assert.ok(dropClaim(store, 'ses_owner', owner));
});
