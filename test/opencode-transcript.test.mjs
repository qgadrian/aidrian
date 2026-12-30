import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readClientUsage, readTranscript } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';
import { sessionUsage } from '../plugins/aidrian/lib/session-length.mjs';
import { aggregateUsage, estimateCostUsd } from '../plugins/aidrian/lib/transcript.mjs';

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

functional('the terminal client reads one session with a shared signal through the empty page', async () => {
  const calls = [];
  const client = { message: { list(query, { signal }) {
    calls.push({ query, signal });
    return query.cursor ? page([]) : page([assistant], 'opaque+/=');
  } } };
  const text = await readClientUsage(client, sessionID);
  assert.equal(sessionUsage(text).first, 32);
  assert.doesNotMatch(text, /private/u);
  assert.deepEqual(calls.map(c => c.query), [
    { sessionID, limit: 100, order: 'asc' }, { sessionID, limit: 100, cursor: 'opaque+/=' },
  ]);
  assert.equal(calls[0].signal, calls[1].signal);
  assert.ok(calls[0].signal.aborted);
});

functional('invalid session, missing terminal client or failed continuation gives no usage', async () => {
  let calls = 0;
  const client = { message: { async list(query) {
    calls++;
    if (query.cursor) throw Error('private');
    return page([assistant], 'next');
  } } };
  assert.equal(await readClientUsage(client, 'ses_../other'), null);
  assert.equal(calls, 0);
  assert.equal(await readClientUsage({}, sessionID), null);
  assert.equal(await readClientUsage(client, sessionID), null);
  assert.equal(calls, 2);
});

functional('a finished reply without usage invalidates earlier context', async () => {
  const missing = { ...assistant, id: 'msg_b', finish: 'stop', tokens: undefined };
  assert.equal(await read(() => page([assistant, missing])), null);
});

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
  assert.match(text, /"boundary":"msg_c"/u);
  assert.deepEqual(sessionUsage(text), {
    calls: 2, first: 32, last: 92, model: 'local/probe', oneHourCache: false, compactions: 1,
  });
  assert.equal(aggregateUsage(text).perModel['local/probe'].output, 10);
  assert.equal(await read(() => page([])), '');
});

functional('historical estimates bill separate reasoning once as output without increasing prompt size', async () => {
  const project = (reasoning) => read(() => page([{ ...assistant, model: { providerID: 'openai', id: 'gpt-5.5' },
    tokens: { input: 1000, output: 1000, reasoning, cache: { read: 0, write: 0 } } }]));
  const text = await project(2000);
  assert.equal(sessionUsage(text).first, 1000);
  assert.equal(estimateCostUsd(aggregateUsage(text).perModel).total, 0.095);
  assert.equal(estimateCostUsd(aggregateUsage(await project(undefined)).perModel).total, 0.035);
  for (const invalid of [null, -1, 0.5, '2', Number.MAX_SAFE_INTEGER]) assert.equal(await project(invalid), null);
});

functional('historical usage keeps providers separate while sharing the same model price', async () => {
  const opus = (id, providerID, input) => ({
    type: 'assistant', id, model: { providerID, id: 'claude-opus-5-5' },
    tokens: { input, output: 1000, cache: { read: 10_000, write: 2000 } },
  });
  const text = await read(() => page([
    opus('msg_b', 'anthropic', 5000), assistant, opus('msg_c', 'gateway', 20_000),
  ]));
  assert.deepEqual(sessionUsage(text), {
    calls: 3, first: 17_000, last: 32_000, model: 'gateway/claude-opus-5-5', oneHourCache: false, compactions: 0,
  });
  const { perModel } = aggregateUsage(text);
  assert.deepEqual(perModel['gateway/claude-opus-5-5'], {
    calls: 1, input: 20_000, output: 1000, cacheRead: 10_000, cacheWrite5m: 2000, cacheWrite1h: 0,
  });
  assert.deepEqual(estimateCostUsd(perModel), {
    total: 0.164, unknownModels: ['local/probe'],
    byModel: { 'anthropic/claude-opus-5-5': 0.052, 'gateway/claude-opus-5-5': 0.112 },
  });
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

functional('the reader reports why it stopped, once, and returns what it returned without a listener', async () => {
  const errored = { id: 'msg_err', type: 'assistant', finish: 'error' };
  let calls = 0;
  const cases = [
    ['session-id', 'not-a-session', () => page([])],
    ['request-failed', sessionID, async () => { throw new Error('unavailable'); }],
    ['request-failed', sessionID, () => { throw new Error('unavailable'); }],
    ['malformed', sessionID, () => ({ data: 'none' })],
    ['malformed', sessionID, () => null],
    ['too-large', sessionID, () => page([{ type: 'user', id: 'msg_long', text: 'é'.repeat(4 * 1024 * 1024) }])],
    ['rejected', sessionID, () => page([errored])],
    ['rejected', sessionID, ({ cursor }) => page([{ id: 'msg_same', type: 'user' }], cursor ? null : 'next')],
    ['rejected', sessionID, () => page([{ type: 'user' }])],
    ['cursor-missing', sessionID, () => ({ data: [] })],
    ['cursor-missing', sessionID, () => page([], '')],
    ['cursor-repeated', sessionID, () => page([], 'same')],
    ['page-bound', sessionID, () => page([], String(++calls))],
    ['error', sessionID, () => { const data = []; data.push({ id: 'msg_loop', type: 'user', self: data }); return { data }; }],
  ];
  for (const [reason, id, readPage] of cases) {
    calls = 0;
    const heard = [];
    const quiet = await readTranscript({ sessionID: id, readPage });
    calls = 0;
    const told = await readTranscript({ sessionID: id, readPage, onStop: (why) => heard.push(why) });
    assert.equal(quiet, null, reason);
    assert.equal(told, quiet, reason);
    assert.deepEqual(heard, [reason], reason);
  }
  // A complete read hears nothing and keeps its lines, and a listener that throws changes no outcome.
  const heard = [];
  const whole = () => page([assistant]);
  assert.equal(await readTranscript({ sessionID, readPage: whole, onStop: (why) => heard.push(why) }), await read(whole));
  assert.deepEqual(heard, []);
  assert.equal(await readTranscript({ sessionID, readPage: () => page([errored]), onStop: () => { throw new Error('x'); } }), null);
});

test('a listener whose promise rejects changes no outcome and leaves no unhandled rejection', async t => {
  const unhandled = [];
  const listen = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', listen);
  t.after(() => process.off('unhandledRejection', listen));
  let settled = false;
  const onStop = () => new Promise((_, reject) => setImmediate(() => { settled = true; reject(new Error('listener failed')); }));
  assert.equal(await readTranscript({ sessionID, readPage: () => page([{ id: 'msg_err', type: 'assistant', finish: 'error' }]),
    onStop }), null);
  // The read returned before the listener settled: it never waits for one.
  assert.equal(settled, false);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, true);
  assert.deepEqual(unhandled, []);
});

test('the reader reports its deadline as the stop, while a page is awaited and after one came', async t => {
  const heard = [];
  assert.equal(await readTranscript({ sessionID, ms: 10, readPage: () => new Promise(() => {}),
    onStop: (why) => heard.push(why) }), null);
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 2000));
  assert.equal(await readTranscript({ sessionID, readPage: () => page([], 'more'), onStop: (why) => heard.push(why) }), null);
  assert.deepEqual(heard, ['deadline', 'deadline']);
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

functional('standalone V2 history uses only the named home and follows opaque cursors', async () => {
  const { readStandalone } = await import('../plugins/aidrian/lib/hosts/opencode-history.mjs');
  const directory = '/private/probe';
  const calls = [];
  const text = await readStandalone({ directory, sessionID }, (file, args, options) => {
    calls.push({ file, args, options });
    const response = calls.length === 1 ? page([assistant], '+/=') : page([{ id: 'c', type: 'compaction', status: 'completed' }]);
    return { stdout: JSON.stringify(response) };
  });
  assert.match(text, /input_tokens.*compact_boundary/su);
  assert.deepEqual(calls.map(call => call.args), [
    ['api', '--standalone', 'get', '/api/session/ses_probe/message?limit=100&order=asc'],
    ['api', '--standalone', 'get', '/api/session/ses_probe/message?limit=100&cursor=%2B%2F%3D'],
  ]);
  for (const { file, options } of calls) {
    assert.equal(file, 'opencode');
    assert.equal(options.cwd, directory);
    assert.equal(options.env.HOME, directory);
    assert.equal(options.env.XDG_DATA_HOME, `${directory}/data`);
    assert.equal(options.maxBuffer, 8 * 1024 * 1024);
    assert.ok(options.signal.aborted);
  }
});

functional('standalone history refuses implicit homes and discards a prefix on CLI failure', async () => {
  const { readStandalone } = await import('../plugins/aidrian/lib/hosts/opencode-history.mjs');
  let calls = 0;
  const run = () => {
    calls += 1;
    if (calls === 1) return { stdout: JSON.stringify(page([assistant], 'more')) };
    throw new Error('private stderr');
  };
  assert.equal(await readStandalone({ sessionID }, run), null);
  assert.equal(calls, 0);
  assert.equal(await readStandalone({ directory: '/private/probe', sessionID }, run), null);
  assert.equal(calls, 2);
});
