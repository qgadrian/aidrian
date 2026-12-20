import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { firstTurnStatus } from '../plugins/aidrian/lib/hosts/opencode-recovery.mjs';

test('paginated recovery rejects a same-ID prompt edit between pages', async t => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const user = { id: 'a', type: 'user', text: 'brief' };
  const list = ({ cursor }) => {
    if (!cursor) return { data: [user], cursor: { next: 'more' } };
    user.text = 'edited';
    const reply = { id: 'b', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'done' }] };
    const idle = { id: 'c', type: 'idle', outcome: 'succeeded' };
    return { data: [reply, idle], cursor: { next: null } };
  };
  assert.equal(await firstTurnStatus({ message: { list } }, 'ses_probe', 'brief'), 'unknown');
});

test('only matching complete paginated evidence counts within one read budget', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const user = { id: 'a', type: 'user', text: 'brief' };
  const reply = { id: 'b', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'done' }] };
  const idle = { id: 'c', type: 'idle', outcome: 'succeeded' };
  let calls;
  const read = (data, change = () => {}, pages = 2) => {
    calls = 0;
    now = 0;
    const list = ({ cursor }) => {
      calls++;
      const index = Number(cursor ?? 0);
      const next = index + 1 === pages ? null : String(index + 1);
      const page = { data: index ? [] : data, cursor: { next } };
      change(page, calls);
      return page;
    };
    return firstTurnStatus({ message: { list } }, 'ses_probe', 'brief');
  };
  assert.equal(await read([user], undefined, 1), 'prompt-only');
  assert.equal(calls, 1);
  assert.equal(await read([user]), 'prompt-only');
  assert.equal(calls, 4);
  assert.equal(await read([user, reply, idle], (_, n) => {
    if (n === 2) reply.content[0].text = 'also valid';
  }), 'unknown');
  assert.equal(await read([user], (page, n) => {
    if (n === 3) page.data = [{ ...user, id: 'other' }];
  }), 'unknown');
  assert.equal(await read([user, reply, idle], (page, n) => {
    if (n === 3) page.data = [user];
  }), 'unknown');
  assert.equal(await read([user], (_, n) => {
    if (n === 4) throw Error('unavailable');
  }), 'unknown');
  assert.equal(calls, 4);
  assert.equal(await read([user], () => { now += 300; }), 'unknown');
  assert.equal(await read([user], undefined, 11), 'unknown');
  assert.equal(calls, 20);
  assert.equal(await read([user], page => { page.padding = 'x'.repeat(2 ** 21); }), 'unknown');
});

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
