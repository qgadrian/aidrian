import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readTranscript } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';
import { sessionUsage } from '../plugins/aidrian/lib/session-length.mjs';
import { aggregateUsage } from '../plugins/aidrian/lib/transcript.mjs';

// Synthetic V2 SessionMessagesResponse pages, with only the fields relevant to this projection.
const sessionID = 'ses_probe';
const page = (data, next = null) => ({ data, cursor: { previous: null, next } });
const assistant = {
  id: 'msg_a', type: 'assistant', model: { providerID: 'local', id: 'probe' },
  content: [{ type: 'reasoning', text: 'private' }, { type: 'tool', state: { input: { command: 'private' } } }],
  tokens: { input: 20, output: 4, reasoning: 1, cache: { read: 10, write: 2 } },
};
const functional = (title, run) => test(title, async (t) => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await run();
});
const read = (readPage) => readTranscript({ sessionID, readPage });

functional('the shared handoff fold sees the whole session in order, without message bodies', async () => {
  const requests = [];
  const text = await read((request) => {
    requests.push(request);
    if (!request.cursor) return page([{ type: 'user', id: 'msg_u', text: 'private' }, assistant], 'opaque+/=');
    return page([
      { type: 'compaction', id: 'msg_c', status: 'completed', summary: 'private' },
      { type: 'compaction', id: 'msg_f', status: 'failed' },
      { ...assistant, id: 'msg_b', tokens: { ...assistant.tokens, input: 80 } },
      { ...assistant, id: 'msg_pending', tokens: undefined },
    ]);
  });
  assert.deepEqual(requests, [
    { sessionID, limit: 100, order: 'asc' }, { sessionID, limit: 100, cursor: 'opaque+/=' },
  ]);
  assert.doesNotMatch(text, /private/u);
  assert.deepEqual(sessionUsage(text), {
    calls: 2, first: 32, last: 92, model: 'local/probe', oneHourCache: false, compactions: 1,
  });
  assert.equal(aggregateUsage(text).perModel['local/probe'].output, 8);
  assert.equal(await read(() => page([])), '');
});

// OpenCode 2.6.4 standalone, scripted OpenAI-compatible model: even a short page ending
// in idle had a next cursor. Only the following empty page returned next: null.
functional('a live-shaped short final page still leads to the empty terminal page', async () => {
  const reply = (id) => ({
    type: 'assistant', id, model: { id: 'probe', providerID: 'localprobe', variant: 'default' },
    tokens: { input: 90, output: 12, reasoning: 0, cache: { read: 30, write: 0 } },
  });
  const pages = [
    page([{ type: 'user', id: 'msg_u' }, reply('msg_a'), reply('msg_b')], 'second'),
    page([reply('msg_c'), { type: 'idle', id: 'msg_idle' }], 'end'),
    page([]),
  ];
  const text = await read(() => pages.shift());
  assert.equal(pages.length, 0);
  assert.deepEqual(sessionUsage(text), {
    calls: 3, first: 120, last: 120, model: 'localprobe/probe', oneHourCache: false, compactions: 0,
  });
});

functional('invalid selection, malformed data and interrupted pagination never yield a partial transcript', async () => {
  let called = false;
  assert.equal(await readTranscript({ sessionID: 'ses_../other', readPage: () => { called = true; } }), null);
  assert.equal(called, false);
  for (const result of [
    { data: [] }, page([null]), page([assistant]), page([], 'again'),
    page([{ ...assistant, id: 'msg_b', tokens: { ...assistant.tokens, input: -1 } }]),
    page([{ ...assistant, id: 'msg_b', model: null }]),
  ]) {
    assert.equal(await read(({ cursor }) => cursor ? result : page([assistant], 'again')), null);
  }
  assert.equal(await read(async () => { throw new Error('unavailable'); }), null);
});

functional('page and byte limits bound the read even when the source keeps going', async () => {
  let calls = 0;
  assert.equal(await read(() => page([], String(++calls))), null);
  assert.equal(calls, 20);
  assert.equal(await read(() => page([{ type: 'user', id: 'msg_long', text: 'é'.repeat(4 * 1024 * 1024) }])), null);
});

test('the real deadline aborts an unresponsive source', async () => {
  let signal;
  const readPage = (_, current) => {
    signal = current;
    return new Promise(() => {});
  };
  assert.equal(await readTranscript({ sessionID, readPage, ms: 10 }), null);
  assert.equal(signal.aborted, true);
});
