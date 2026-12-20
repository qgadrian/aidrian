import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { firstTurnStatus } from '../plugins/aidrian/lib/hosts/opencode-recovery.mjs';

test('only the exact prompt and a successful terminal reply establish first-turn success', async t => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prompt = 'Checked brief\nResume';
  const user = { id: 'a', type: 'user', text: prompt };
  const reply = { id: 'b', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'done' }] };
  const idle = { id: 'c', type: 'idle', outcome: 'succeeded' };
  const read = list => firstTurnStatus({ message: { list } }, 'ses_probe', prompt);
  const status = data => read(() => ({ data, cursor: { next: null } }));
  assert.equal(await status([user]), 'prompt-only');
  assert.equal(await status([user, reply, idle]), 'succeeded');
  assert.equal(await read(({ cursor }) => cursor === 'next'
    ? { data: [reply, idle], cursor: { next: null } }
    : { data: [user], cursor: { next: 'next' } }), 'succeeded');
  for (const data of [[], [null], [{ ...user, text: prompt + ' ' }], [user, reply], [user, idle],
    [user, { ...reply, finish: 'length' }, idle], [user, reply, idle, user],
    [user, reply, { ...idle, error: {} }], [user, reply, { type: 'idle' }]]) {
    assert.equal(await status(data), 'unknown');
  }
  for (const outcome of ['failed', 'interrupted']) {
    assert.equal(await status([user, reply, { ...idle, outcome }]), 'unknown');
  }
  for (const cursor of [undefined, {}, { next: 'more' }]) {
    assert.equal(await read(() => ({ data: [user, reply, idle], cursor })), 'unknown');
  }
  assert.equal(await status([user, { ...reply, content: [{ type: 'tool' }] }, idle]), 'unknown');
  assert.equal(await read(() => { throw Error('unavailable'); }), 'unknown');
});
