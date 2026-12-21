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
      return { data: state.data, cursor: { next: null } };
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
    'Current vs fresh: ~2.00× · Break-even: ~32 more calls',
    'Defaults: 8 brief calls, 44000 resume tokens',
  ].join('\n') }]);
});

test('invalid roots decline before any request and changes during the read discard usage', async () => {
  for (const change of [
    s => { s.route = null; }, s => { s.root = null; }, s => { s.root.parentID = 'private'; },
    s => { s.root.revert = {}; }, s => { s.status = 'running'; }, s => { s.root.id = 'ses_other'; },
    s => { s.root.id = s.route.sessionID = 'invalid'; },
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
