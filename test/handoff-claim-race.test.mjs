import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claimStart, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';

const markers = new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url);
const contender = `
  import { claimStart, keepClaim, openStore } from ${JSON.stringify(markers.href)};
  const store = openStore(process.argv[1], {});
  process.once('message', session => {
    const result = claimStart(store, session);
    if (result.claimed && !keepClaim(store, session, { starting: true })) throw Error('Cannot retain claim');
    process.send(result, () => process.disconnect());
  });
  process.send('ready');
`;

test('two processes competing for a fresh continuation leave one launch claim after exit', async t => {
  const state = mkdtempSync(join(tmpdir(), 'handoff-race-'));
  const session = 'ses_source';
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
  const replies = children.map(c => c.receive());
  for (const { child } of children) child.send(session);
  const results = await Promise.all(replies);
  assert.deepEqual(await Promise.all(children.map(c => c.closed)), [[0, null], [0, null]]);
  assert.deepEqual(results.filter(r => r.claimed), [{ claimed: true }]);
  assert.deepEqual(results.filter(r => r.busy), [{ busy: 'running' }]);
  assert.deepEqual(claimStart(openStore(state, {}), session), { busy: 'running' });
});
