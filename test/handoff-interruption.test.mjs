import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CLAIM_AGE, claimBusy, claimStart, dropClaim, openStore, sweep } from '../plugins/aidrian/lib/handoff-markers.mjs';

const markers = new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url);
const interrupted = `
  import { claimStart, keepClaim, openStore } from ${JSON.stringify(markers.href)};
  const [state, session, phase] = process.argv.slice(1);
  const store = openStore(state, {});
  if (!claimStart(store, session).claimed) throw Error('Missing claim');
  if (phase === 'launch' && !keepClaim(store, session, { starting: true })) throw Error('Missing hold');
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
    const retry = elapsed => claimStart(store, session, { now: written + elapsed });
    assert.deepEqual(retry(CLAIM_AGE), { busy: 'running' });
    if (phase === 'initial') {
      assert.deepEqual(retry(CLAIM_AGE + 1), { claimed: true });
      continue;
    }
    assert.deepEqual(retry(CLAIM_AGE + 1), { busy: 'kept' });
    const day = 24 * 60 * 60 * 1000;
    sweep(store, written + day);
    assert.deepEqual(retry(day), { busy: 'kept' });
    sweep(store, written + day + 1);
    assert.equal(claimBusy(store, session, { now: written + day + 1 }), 'kept');
    assert.deepEqual(retry(day + 1), { busy: 'kept' });
    dropClaim(store, session);
    assert.deepEqual(retry(day + 1), { claimed: true });
  }
});

test('preflight, sweep and acquisition preserve unreadable or inconsistent claims', t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-unreadable-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const store = openStore(state, {});
  const session = 'ses_unknown';
  const file = join(store.dir, `claim-${session}.json`);
  assert.deepEqual(claimStart(store, session), { claimed: true });
  for (const bytes of ['{', '{"kept":false}', '{"at":1,"kept":false,"starting":true}']) {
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
