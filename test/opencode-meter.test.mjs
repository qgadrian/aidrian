import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentModel, cappedWindow, CLAUDE_CONTEXT_CAP, contextUsage, meter, meterVisible, promptCache, sessionTokenLabel, tokenLabel } from '../plugins/aidrian-opencode-mod/meter.mjs';
import { cacheTone, cacheWords } from '../plugins/aidrian-claude-mod/lib/cache-clock.mjs';

const model = { providerID: 'provider', id: 'm', limit: { context: 10000 } };
const reply = { type: 'assistant', model, tokens: { input: 1, output: 20, reasoning: 3, cache: { read: 999, write: 0 } } };

test('session tokens include summary usage even without loaded replies, never descendants', () => {
  const tokens = { input: 132, output: 19, reasoning: 0, cache: { read: 18, write: 0 } };
  const child = { parentID: 'root', tokens: reply.tokens };
  const zero = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  for (const [session, expected] of [
    [{ tokens, children: [child], messages: [] }, 'Session tokens: 169'],
    [child, 'Session tokens: 1K'],
    [{ tokens: zero }, 'Session tokens: 0'],
  ]) {
    const label = sessionTokenLabel(session);
    assert.equal(label, expected);
    assert.equal(meterVisible(contextUsage([], []), label, 0), true);
  }
});

test('ambiguous history and incomplete or unsafe counters hide the session total', () => {
  const invalid = [undefined, -1, 0.1, '1', Infinity, Number.MAX_SAFE_INTEGER]
    .map(input => ({ tokens: { ...reply.tokens, input } }));
  for (const session of [undefined, { messages: [reply] }, { ...reply, fork: {} }, { ...reply, revert: {} }, ...invalid]) {
    const label = sessionTokenLabel(session);
    assert.equal(label, undefined);
    assert.equal(meterVisible(contextUsage([], []), label, 0), false);
  }
});

test('context or positive spend alone shows the meter without adding session tokens', () => {
  const label = sessionTokenLabel({ messages: [reply] });
  assert.equal(label, undefined);
  assert.equal(meterVisible(contextUsage([reply], [model]), label, 0), true);
  assert.equal(meterVisible(contextUsage([], []), label, 0.01), true);
  assert.equal(meterVisible(contextUsage([], []), label, -1), false);
});

test('context uses the reply model, all token categories and prompt-only cache hits', () => {
  const usage = contextUsage([reply], [{ ...model, providerID: 'other', limit: { context: 1 } }, model]);
  assert.deepEqual(usage, { tokens: 1023, capacity: 10000, percent: 10.23, cached: 99.9, cold: false, capped: false });
  assert.equal(tokenLabel(usage), '1K / 10K tokens');
  assert.equal(contextUsage([reply], []).percent, undefined);
  const cold = { ...reply, tokens: { ...reply.tokens, cache: { read: 0, write: 0 } } };
  assert.equal(contextUsage([cold], []).cached, undefined);
  assert.equal(contextUsage([reply, cold], []).cold, true);
});

test("a window OpenCode's context caps resolved is labelled, and no other", () => {
  // The signature each built-in plugin writes, live on 2.6.7: docs/providers/opencode.md#built-in-context-caps.
  const capped = [
    { family: 'claude-opus', limit: { context: CLAUDE_CONTEXT_CAP, output: 0 } },
    { family: 'claude-sonnet', limit: { context: 432_000 } },
    { family: 'gpt-astra', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    { family: 'gpt-sol', limit: { context: 628_000, input: 500_000, output: 128_000 } },
  ];
  const free = [
    undefined,
    { limit: { context: 432_000 } },
    { family: 'claude-opus', limit: { context: 1_000_000, output: 0 } },
    { family: 'claude-opus', limit: { context: 200_000, output: 0 } },
    // An uncapped family whose context happens to be its input plus its output.
    { family: 'hy-flash-free', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    // The uncapped GPT catalog window satisfies the equation too, so the ceiling itself has to match.
    { family: 'gpt-astra', limit: { context: 1_050_000, input: 922_000, output: 128_000 } },
    { family: 'gpt-astra', limit: { context: 400_000, output: 128_000 } },
    { family: 'gpt-astra', limit: { context: 300_000, input: 272_000, output: 128_000 } },
  ];
  for (const model of capped) assert.equal(cappedWindow(model), true, model.family);
  for (const model of free) assert.equal(cappedWindow(model), false, model?.family ?? 'no family');

  const model = { providerID: 'provider', id: 'm', family: 'claude-opus', limit: { context: 432_000, output: 0 } };
  const usage = contextUsage([{ ...reply, model }], [model]);
  assert.equal(usage.capped, true);
  assert.equal(tokenLabel(usage), '1K / 432K tokens · OpenCode cap');
  // An unknown capacity has no window to label.
  assert.equal(tokenLabel({ tokens: 1023, capacity: undefined, capped: true }), '1K tokens');
});

test('completed compaction and unknown revert boundaries suppress obsolete usage', () => {
  const messages = [reply, { type: 'compaction', id: 'cut', status: 'completed' }];
  assert.equal(contextUsage(messages, []), undefined);
  assert.equal(meterVisible(contextUsage(messages, []), sessionTokenLabel(reply), 0), true);
  assert.equal(contextUsage(messages, [], 'missing'), undefined);
  assert.equal(contextUsage(messages, [], 'cut').tokens, 1023);
  assert.equal(contextUsage([...messages, reply], []).tokens, 1023);
});

test('context levels follow the Claude mod and keep a fixed width above capacity', () => {
  assert.deepEqual([0, 19.9, 20, 39.9, 40, 69.9, 70, 120].map(p => meter(p).level), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.equal(meter(120).filled.length, 16);
  assert.equal(meter(120).label, '120%');
  assert.equal(meter(0).empty.length, 16);
});

test('agent rows prefer the actual reply model and effort, with selection as a fallback', () => {
  const selected = { model: { ...model, variant: 'low' } };
  const observed = { ...reply, id: 'reply', model: { ...model, variant: 'high' } };
  assert.equal(agentModel([], selected).variant, 'low');
  assert.equal(agentModel([observed], selected).variant, 'high');
  assert.equal(agentModel([observed, { type: 'compaction', status: 'completed' }], selected).variant, 'high');
  assert.equal(agentModel([observed], { ...selected, revert: { messageID: 'reply' } }).variant, 'low');
});

test('prompt cache countdown needs a measured reply and an explicit lifetime for its session type', () => {
  const measured = { ...reply, time: { created: 1000 } };
  const lifetimes = { root: { provider: 3600 }, child: { provider: 300 } };
  const child = { parentID: 'root' };
  const now = 241000;
  assert.deepEqual(promptCache([measured], {}, lifetimes, now), { ttl: 3600000, left: 3360000 });
  assert.equal(promptCache([measured], child, { root: lifetimes.root }, now), undefined);
  assert.deepEqual(promptCache([measured, { type: 'assistant', model }], child, lifetimes, now), { ttl: 300000, left: 60000 });
  assert.equal(promptCache([measured, { type: 'assistant', model: { ...model, id: 'other' } }], child, lifetimes, now), undefined);
  assert.equal(promptCache([measured, { type: 'compaction', status: 'completed' }], child, lifetimes, now), undefined);
  const { left, ttl } = promptCache([measured], child, lifetimes, now);
  assert.equal(cacheWords(left, 'unknown', ' left'), '1m left');
  assert.deepEqual([ttl, ttl / 4, ttl / 10, 0].map(value => cacheTone(value, ttl)), ['warm', 'warning', 'error', 'cold']);
});
