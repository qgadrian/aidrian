import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentModel, CLAUDE_CONTEXT_CAP, contextBreakdown, contextUsage, matchesContextCap, meter, meterVisible, promptCache, sessionTokenLabel, tokenLabel } from '../plugins/aidrian-opencode-mod/meter.mjs';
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
  assert.deepEqual(usage, { tokens: 1023, capacity: 10000, percent: 10.23, cached: 99.9, cold: false, capMatch: null });
  assert.equal(tokenLabel(usage), '1K / 10K tokens');
  assert.equal(contextUsage([reply], []).percent, undefined);
  const cold = { ...reply, tokens: { ...reply.tokens, cache: { read: 0, write: 0 } } };
  assert.equal(contextUsage([cold], []).cached, undefined);
  assert.equal(contextUsage([reply, cold], []).cold, true);
});

test("a window matching OpenCode's context caps is reported as a match, and no other", () => {
  // The figures each built-in plugin writes, live on 2.6.7: docs/providers/opencode.md#built-in-context-caps.
  const matches = [
    { family: 'claude-opus', limit: { context: CLAUDE_CONTEXT_CAP, output: 0 } },
    { family: 'claude-sonnet', limit: { context: 432_000 } },
    { family: 'gpt-astra', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    { family: 'gpt-sol', limit: { context: 628_000, input: 500_000, output: 128_000 } },
    // The plugin writes min(existing context, input + output), so a lower context keeps its own figure.
    { family: 'gpt-sol', limit: { context: 600_000, input: 500_000, output: 128_000 } },
    // The ceiling can come from the provider and the credential alone, with no family on the model.
    { providerID: 'openai', id: 'gpt-6.3-astra', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    // A claude family does not rule an OpenAI listing out: the Claude non-match falls through to the OpenAI check.
    { providerID: 'openai', family: 'claude-proxy', limit: { context: 628_000, input: 500_000, output: 128_000 } },
    // A price-tier cap that lands on a recognised ceiling matches too, as an OpenRouter Sol listing does at 272,000.
    { providerID: 'openrouter', family: 'gpt-sol', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    // OpenCode identifies a GPT model by the local ID or the upstream one as well, so a listing with no family at all
    // is still capped, and still matches, in both of its shapes.
    { providerID: 'openrouter', id: 'gpt-6.2-sol', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    { providerID: 'openrouter', id: 'sol', modelID: 'openai/gpt-6.2-sol', limit: { context: 400_000, input: 272_000, output: 128_000 } },
    // A value match is not provenance: these two are labelled though no plugin touched them.
    { family: 'claude-opus', limit: { context: 432_000, output: 64_000 } },
    { providerID: 'openai', id: 'overridden', limit: { context: 628_000, input: 500_000, output: 128_000 } },
  ];
  const free = [
    undefined,
    { limit: { context: 432_000 } },
    { family: 'claude-opus', limit: { context: 1_000_000, output: 0 } },
    { family: 'claude-opus', limit: { context: 200_000, output: 0 } },
    // An uncapped family whose context happens to be its input plus its output, with a real input of 983,040.
    { family: 'hy-flash-free', limit: { context: 1_048_576, input: 983_040, output: 65_536 } },
    // The uncapped GPT catalog window satisfies the equation too, so the ceiling itself has to match.
    { family: 'gpt-astra', limit: { context: 1_050_000, input: 922_000, output: 128_000 } },
    { family: 'gpt-astra', limit: { context: 400_000, output: 128_000 } },
    // A gpt model held to a cost tier away from both ceilings gets an arbitrary size, which matches nothing.
    { family: 'gpt-4', providerID: 'openrouter', limit: { context: 128_000, input: 100_000, output: 28_000 } },
    // A context above input + output is no figure this plugin writes.
    { family: 'gpt-sol', limit: { context: 700_000, input: 500_000, output: 128_000 } },
    // A ceiling-sized input is not enough on its own: neither plugin would have touched this listing.
    { providerID: 'openrouter', id: 'llama-4', limit: { context: 628_000, input: 500_000, output: 128_000 } },
    // An ID that only contains "gpt" is not one OpenCode treats as a GPT model.
    { providerID: 'openrouter', id: 'gptx-sol', family: 'gptx', limit: { context: 400_000, input: 272_000, output: 128_000 } },
  ];
  for (const model of matches) assert.ok(matchesContextCap(model), model.family ?? model.id);
  for (const model of free) assert.equal(matchesContextCap(model), null, model?.family ?? model?.id ?? 'no family');

  // Claude matches on the context figure the row already shows, so the badge names no other number.
  const claude = { providerID: 'provider', id: 'm', family: 'claude-opus', limit: { context: 432_000, output: 0 } };
  const onClaude = contextUsage([{ ...reply, model: claude }], [claude]);
  assert.deepEqual(onClaude.capMatch, { input: null });
  // The label states the match and never the cause.
  assert.equal(tokenLabel(onClaude), "1K / 432K tokens · matches OpenCode's cap");

  // An OpenAI cap matches on limit.input, which the row never shows, so the badge carries that figure instead.
  const gpt = { providerID: 'openai', id: 'gpt-6.3-astra', family: 'gpt-astra', limit: { context: 400_000, input: 272_000, output: 128_000 } };
  const at = { ...reply, model: gpt, tokens: { input: 231_200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  const onGpt = contextUsage([at], [gpt]);
  assert.deepEqual(onGpt.capMatch, { input: 272_000 });
  assert.equal(onGpt.capacity, 400_000, 'the denominator stays the context limit');
  assert.equal(tokenLabel(onGpt), "231.2K / 400K tokens · matches OpenCode's 272K input cap");
  // An unknown capacity has no window to compare.
  assert.equal(tokenLabel({ tokens: 1023, capacity: undefined, capMatch: { input: 272_000 } }), '1K tokens');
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

test('the context breakdown shares the estimate between skills, MCP and the harness documents', () => {
  // A reading as OpenCode's experimental context usage returns it, with the buckets the rows read
  // and ones they fold into no row.
  const info = {
    estimatedTotal: 20_000,
    buckets: [
      { id: 'skills', tokens: 4000, count: 2, items: [] },
      { id: 'mcp', tokens: 1000, count: 1, items: [] },
      { id: 'agents_global', tokens: 2500, count: 1, items: [] },
      { id: 'agents_local', tokens: 500, count: 1, items: [] },
      { id: 'files', tokens: 8000, count: 3, items: [] },
      { id: 'chat', tokens: 4000, count: 9, items: [] },
    ],
  };
  assert.deepEqual(contextBreakdown(info), [
    { label: 'Skills', tokens: 4000, percent: 20 },
    { label: 'MCP', tokens: 1000, percent: 5 },
    // Both instruction buckets are harness documents: the global and the project ones together.
    { label: 'Harness', tokens: 3000, percent: 15 },
  ]);

  // A source with nothing in the context keeps no row, and a reading with no source at all has none.
  const withoutMcp = info.buckets.filter(bucket => bucket.id !== 'mcp');
  assert.deepEqual(contextBreakdown({ ...info, buckets: withoutMcp }).map(row => row.label), ['Skills', 'Harness']);
  assert.equal(contextBreakdown({ ...info, buckets: [{ id: 'chat', tokens: 20_000, count: 1, items: [] }] }), undefined);

  // Without an estimate to divide by there is no share to show, and the sidebar keeps its plain rows.
  for (const estimatedTotal of [undefined, 0, -1, NaN]) assert.equal(contextBreakdown({ ...info, estimatedTotal }), undefined);
  assert.equal(contextBreakdown(undefined), undefined);
  assert.equal(contextBreakdown({ estimatedTotal: 20_000 }), undefined);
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
