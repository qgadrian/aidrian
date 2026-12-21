import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claimStart, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';

const markers = new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url);
const contender = `
  import { claimStart, keepClaim, openStore } from ${JSON.stringify(markers.href)};
  const store = openStore(process.argv[1], {});
  process.on('message', ({ session, last }) => {
    const result = claimStart(store, session);
    if (result.claimed && !keepClaim(store, session, { claimId: result.claimId, starting: true })) throw Error('Cannot retain claim');
    process.send(result, () => { if (last) process.disconnect(); });
  });
  process.send('ready');
`;

test('two processes competing for fresh and expired claims leave one owner apiece after exit', async t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-race-'));
  const store = openStore(state, {});
  const expired = claimStart(store, 'ses_expired');
  assert.equal(expired.claimed, true);
  utimesSync(join(store.dir, 'claim-ses_expired.json'), 1, 1);
  const children = [];
  t.after(async () => {
    for (const { child } of children) if (child.exitCode === null && !child.signalCode) child.kill();
    await Promise.allSettled(children.map(c => c.closed));
    rmSync(state, { recursive: true, force: true });
  });
  for (let i = 0; i < 2; i++) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', contender, state],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 15000 });
    const closed = once(child, 'close');
    const receive = () => Promise.race([once(child, 'message'), closed]).then(([message]) => message);
    children.push({ child, closed, receive, ready: receive() });
  }
  assert.deepEqual(await Promise.all(children.map(c => c.ready)), ['ready', 'ready']);
  for (const session of ['ses_source', 'ses_expired']) {
    const replies = children.map(c => c.receive());
    for (const { child } of children) child.send({ session, last: session === 'ses_expired' });
    const results = await Promise.all(replies);
    const winners = results.filter(r => r.claimed);
    assert.equal(winners.length, 1);
    assert.match(winners[0].claimId, /^[a-f0-9]{32}$/u);
    assert.notEqual(winners[0].claimId, expired.claimId);
    assert.deepEqual(results.filter(r => r.busy), [{ busy: 'running' }]);
  }
  assert.deepEqual(await Promise.all(children.map(c => c.closed)), [[0, null], [0, null]]);
  for (const session of ['ses_source', 'ses_expired']) assert.deepEqual(claimStart(openStore(state, {}), session), { busy: 'running' });
});
