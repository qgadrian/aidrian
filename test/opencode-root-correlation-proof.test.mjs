import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { correlationProbe, overlapGate, verify } from '../scripts/opencode-root-correlation-proof.mjs';

async function fixture(concurrent = false) {
  const probe = correlationProbe(concurrent);
  const hooks = {};
  await probe.observe({ hook(name, fn) { hooks[name] = fn; } });
  const result = { id: 'ses_a', ready: true, events: ['closed'], idle: [], reads: [] };
  const requests = [];
  let created = false;
  const host = {
    sessions: {
      create({ location }) {
        created = true;
        return { id: 'ses_b', location };
      },
      prompt({ sessionID, text }) {
        assert.ok(created);
        hooks.prompt({ sessionID, messageID: `msg_${text[0]}`, prompt: { text } });
        hooks.context({ sessionID, messages: [{ role: 'user', content: [{ type: 'text', text }] }] });
        const headers = new Headers();
        probe.primary({ sessionID, request: { headers } });
        requests.push({ kind: 'primary', correlation: headers.get('x-proof-correlation'),
          messages: [{ role: 'user', content: text }] });
        result.reads.push(sessionID);
        result.idle.push(sessionID);
        if (concurrent) return Promise.resolve().then(() => assert.equal(requests.length, 2));
      },
    },
    message: { list({ sessionID }) {
      const id = sessionID === 'ses_a' ? 'msg_A' : 'msg_B';
      return { data: [{ type: 'user', id }, { type: 'idle', outcome: 'succeeded' }] };
    } },
  };
  await probe.run(host, { id: result.id }, result);
  return { result, requests };
}

test('concurrent evidence joins independently by root and exact overlap pair', async () => {
  const { result, requests } = await fixture(true);
  const overlap = requests.map(row => row.correlation);
  const check = () => verify(result, requests, { concurrent: true, overlap });
  for (const rows of [result.prompts, result.contexts, result.http, result.stored, requests,
    result.idle, result.reads, overlap]) {
    rows.reverse();
    check();
    rows.reverse();
    const last = rows.pop();
    assert.throws(check);
    rows.push(rows[0]);
    assert.throws(check);
    rows[1] = last;
  }
  assert.throws(() => verify(result, requests, { concurrent: true }), assert.AssertionError);
  [requests[0].messages, requests[1].messages] = [requests[1].messages, requests[0].messages];
  assert.throws(check, assert.AssertionError);
});

function barrier(t) {
  const gate = overlapGate();
  t.after(gate.close);
  const released = [];
  function receive(correlation = crypto.randomUUID()) {
    const res = Object.assign(new EventEmitter(), { writable: true, destroy() { this.destroyed = true; } });
    gate.withhold('primary', [{ correlation }], res, () => released.push(gate.evidence()));
    return { res, correlation };
  }
  return { gate, receive, released };
}

test('only two live primary receipts release, with the pair recorded first', t => {
  const { gate, receive, released } = barrier(t);
  const first = receive();
  assert.equal(gate.withhold('title'), false);
  assert.deepEqual(released, []);
  const second = receive();
  const pair = [first.correlation, second.correlation];
  assert.deepEqual(released, [pair, pair]);
  assert.equal(first.res.listenerCount('close'), 0);
  assert.ok(receive().res.destroyed);
  assert.throws(gate.evidence, /extra/);
});

for (const reason of ['disconnect', 'timeout', 'headersSent', 'writableEnded', 'duplicate', 'invalid']) {
  test(`held primary fails closed: ${reason}`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { gate, receive, released } = barrier(t);
    const { res, correlation } = receive();
    if (reason === 'disconnect') res.emit('close');
    if (reason === 'timeout') {
      t.mock.timers.tick(9999);
      assert.equal(res.destroyed, undefined);
      t.mock.timers.tick(1);
    }
    if (reason === 'headersSent' || reason === 'writableEnded') {
      res[reason] = true;
      receive();
    }
    if (reason === 'duplicate') receive(correlation);
    if (reason === 'invalid') receive('not-a-uuid');
    assert.ok(res.destroyed);
    assert.ok(receive().res.destroyed);
    assert.throws(gate.evidence);
    assert.deepEqual(released, []);
  });
}

test('only primary receipts count', async () => {
  const { result, requests } = await fixture();
  verify(result, [{ kind: 'title' }, ...requests, { kind: 'summary' }]);
});

for (const key of ['prompts', 'contexts', 'http', 'stored', 'requests', 'idle', 'reads']) {
  test(`${key}: missing, extra, swapped and foreign evidence fails`, async () => {
    const original = await fixture();
    for (const change of [rows => rows.pop(), rows => rows.push(rows[0]), rows => rows.reverse(),
      rows => { rows[1] = rows[0]; }, rows => {
        if (key === 'requests') rows[0].correlation = 'foreign';
        else if (typeof rows[0] === 'string') rows[0] = 'ses_foreign';
        else rows[0].sessionID = 'ses_foreign';
      }]) {
      const { result, requests } = structuredClone(original);
      change(result[key] ?? requests);
      assert.throws(() => verify(result, requests), assert.AssertionError);
    }
  });
}

test('matching prompt and stored IDs cannot reuse the first root’s message ID', async () => {
  const { result, requests } = await fixture();
  const first = result.prompts[0].messageID;
  result.prompts[1].messageID = first;
  result.stored[1].ids[0] = first;
  assert.throws(() => verify(result, requests), assert.AssertionError);
});

test('correct root order cannot hide wrong content, reused headers or failed idle', async () => {
  for (const change of [
    r => { r.prompts[0].text = 'Blue probe'; },
    r => { r.contexts[0].users = r.contexts[1].users; },
    (r, requests) => { requests[0].messages[0].content += ' extra'; },
    (r, requests) => { requests[0].correlation = r.http[0].correlation = r.http[1].correlation; },
    r => { r.stored[0].ids = r.stored[1].ids; },
    r => { r.stored[0].outcome = 'failed'; },
  ]) {
    const { result, requests } = await fixture();
    change(result, requests);
    assert.throws(() => verify(result, requests), assert.AssertionError);
  }
});
