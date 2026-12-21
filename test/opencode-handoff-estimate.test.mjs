import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { handoffEstimate } from '../plugins/aidrian-opencode-mod/handoff-estimate.mjs';

const reply = input => ({
  id: `private${input}`, type: 'assistant', model: { providerID: 'private', id: 'private' },
  content: [{ text: 'private' }], tokens: { input, output: 1, cache: { read: 0, write: 0 } },
});

function fixture() {
  const state = {
    route: { type: 'session', sessionID: 'ses_private' }, root: { id: 'ses_private' }, status: 'idle',
    queries: [], alerts: [], data: [reply(1000), { type: 'compaction', status: 'completed', id: 'private' }, reply(90000)],
  };
  state.command = handoffEstimate({
    ui: { router: { current: () => state.route }, dialog: { alert: value => state.alerts.push(value) } },
    data: { session: { get: () => state.root, status: () => state.status } },
    client: { message: { list(query) {
      state.queries.push(query);
      state.during?.();
      return state.pages?.shift() ?? { data: state.data, cursor: { next: null } };
    } } },
  });
  return state;
}

test('only an explicit run reads the root and displays only aggregate usage and defaults', async () => {
  const state = fixture();
  assert.deepEqual(state.queries, []);
  await state.command.run();
  assert.deepEqual(state.queries, [{ sessionID: 'ses_private', order: 'asc', limit: 100 }]);
  assert.deepEqual(state.alerts, [{ title: 'Handoff estimate', message: [
    'Context tokens: first 1000, latest 90000',
    'Calls: 2 · Compactions: 1',
    'Recorded root replies (tokens):',
    'Uncached input: 91000 · Output incl. reasoning: 2',
    'Cache read: 0 · Cache write: 0',
    'Current vs fresh: ~2.00× · Break-even: ~32 more calls',
    'Defaults: 8 brief calls, 44000 resume tokens',
  ].join('\n') }]);
});

test('one traversal totals recorded replies across models without exposing history', async () => {
  const state = fixture();
  const [first, boundary, last] = state.data;
  last.model.id = 'private-other';
  first.tokens.cache = { read: 3, write: 4 };
  last.tokens.cache = { read: 5, write: 6 };
  last.tokens.reasoning = 7;
  state.pages = [
    { data: [first, boundary], cursor: { next: 'private-page' } },
    { data: [last], cursor: { next: null } },
  ];
  await state.command.run();
  assert.deepEqual(state.queries, [
    { sessionID: 'ses_private', order: 'asc', limit: 100 },
    { sessionID: 'ses_private', cursor: 'private-page', limit: 100 },
  ]);
  assert.match(state.alerts[0].message, /Uncached input: 91000 · Output incl\. reasoning: 9\nCache read: 8 · Cache write: 10\n/u);
  assert.doesNotMatch(JSON.stringify(state.alerts), /private|USD|\$|5m|1h/u);
});

function pricedFixture() {
  const state = fixture();
  state.data[0].model = { providerID: 'openai', id: 'gpt-5.5' };
  state.data[2].model = { providerID: 'openai', id: 'gpt-6.3-astra' };
  return state;
}

test('recorded USD combines exact models and cache hits trigger the whole-request long tier', async () => {
  const state = pricedFixture();
  const last = state.data[2];
  last.tokens.input = 270000;
  last.tokens.cache.read = 10000;
  await state.command.run();
  assert.equal(state.queries.length, 1);
  const { message } = state.alerts[0];
  // Standard 0.00503 plus long input 4.32, cache 0.008 and output 0.00006.
  assert.match(message, /Recorded root replies \(tokens\): Est\. USD 4\.3331\n/u);
  assert.doesNotMatch(message, /private|openai|gpt|astra/u);
});

test('no partial price for unknowns, aliases, variants, ambiguous IDs or unpriced writes', async () => {
  for (const [providerID, id, write = 0] of [
    ['private', 'private'], ['gateway', 'gpt-5.5'], ['openai', 'gpt-5.5#high'],
    ['openai', 'gpt-5.5-latest'], ['gateway/openai', 'gpt-5.5'], ['openai', 'gpt-6.3-astra', 1],
  ]) {
    const state = pricedFixture();
    state.data[2].model = { providerID, id };
    state.data[2].tokens.cache.write = write;
    await state.command.run();
    const { message } = state.alerts[0];
    assert.match(message, /Uncached input: 91000/u);
    assert.match(message, /Break-even:/u);
    assert.doesNotMatch(message, /USD|\$|private|gateway|gpt/u);
  }
});

test('a tiny positive recorded estimate never displays zero', async () => {
  const state = pricedFixture();
  state.data = [state.data[0]];
  state.data[0].tokens.input = 1;
  await state.command.run();
  assert.match(state.alerts[0].message, /Est\. USD <0\.0001\n/u);
});

test('safe reply counts cannot overflow a displayed total', async () => {
  for (const field of ['input', 'output', 'read', 'write']) {
    const state = fixture();
    const middle = reply(2);
    state.data.splice(1, 0, middle);
    for (const { tokens } of [middle, state.data[0]]) {
      const counts = field in tokens ? tokens : tokens.cache;
      counts[field] = tokens === middle.tokens ? Number.MAX_SAFE_INTEGER : 1;
    }
    await state.command.run();
    assert.match(state.alerts[0].message, /^Unavailable/u, field);
  }
});

test('invalid roots decline before any request and changes during the read discard usage', async () => {
  for (const change of [
    s => { s.route = null; }, s => { s.root = null; }, s => { s.root.parentID = 'private'; },
    s => { s.root.revert = {}; }, s => { s.status = 'running'; }, s => { s.root.id = 'ses_other'; },
    s => { s.root.id = s.route.sessionID = 'invalid'; },
    s => { s.root.fork = { sessionID: 'ses_source' }; },
  ]) {
    for (const before of [true, false]) {
      const state = fixture();
      if (before) change(state);
      else state.during = () => change(state);
      await state.command.run();
      assert.equal(state.queries.length, before ? 0 : 1);
      assert.match(state.alerts[0].message, /^Unavailable/u);
    }
  }
});

test('no usage, failed reads and a switch to another eligible root reveal no details', async () => {
  for (const options of [
    { data: [reply(90000), { ...reply(42), finish: 'stop', tokens: undefined }] },
    { data: [] }, { data: [reply(0)] }, { during() { throw Error('private'); } },
    { during() { this.root.id = this.route.sessionID = 'ses_other'; } },
  ]) {
    const state = Object.assign(fixture(), options);
    await state.command.run();
    assert.match(state.alerts[0].message, /^Unavailable/u);
    assert.doesNotMatch(JSON.stringify(state.alerts), /private|ses_|90000/u);
  }
});
