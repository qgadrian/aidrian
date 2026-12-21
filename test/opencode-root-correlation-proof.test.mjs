import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { correlationProbe, verify } from '../scripts/opencode-root-correlation-proof.mjs';

async function fixture() {
  const probe = correlationProbe();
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
