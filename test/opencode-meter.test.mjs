import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { agentModel, CLAUDE_CONTEXT_CAP, contextBreakdown, contextBuckets, contextReader, contextRequestKey, contextUsage, matchesContextCap, meter, meterVisible, promptCache, sessionTokenLabel, tokenLabel } from '../plugins/aidrian-opencode-mod/meter.mjs';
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
  assert.deepEqual(usage, { id: undefined, tokens: 1023, capacity: 10000, percent: 10.23, cached: 99.9, cold: false, capMatch: null });
  assert.equal(contextUsage([{ ...reply, id: 'measured' }], [model]).id, 'measured', 'the reading names the reply it measured');
  assert.equal(tokenLabel(usage), '1K / 10K tokens · 9K free');
  // A full or overrun window is the reading to show, so the line says `0 free` instead of dropping it.
  assert.equal(tokenLabel({ tokens: 10_000, capacity: 10_000 }), '10K / 10K tokens · 0 free');
  assert.equal(tokenLabel({ tokens: 12_000, capacity: 10_000 }), '12K / 10K tokens · 0 free');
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
  assert.equal(tokenLabel(onClaude), "1K / 432K tokens · 431K free · matches OpenCode's cap");

  // An OpenAI cap matches on limit.input, which the row never shows, so the badge carries that figure instead.
  const gpt = { providerID: 'openai', id: 'gpt-6.3-astra', family: 'gpt-astra', limit: { context: 400_000, input: 272_000, output: 128_000 } };
  const at = { ...reply, model: gpt, tokens: { input: 231_200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  const onGpt = contextUsage([at], [gpt]);
  assert.deepEqual(onGpt.capMatch, { input: 272_000 });
  assert.equal(onGpt.capacity, 400_000, 'the denominator stays the context limit');
  assert.equal(tokenLabel(onGpt), "231.2K / 400K tokens · 168.8K free · matches OpenCode's 272K input cap");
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

// A reading as OpenCode's experimental context usage returns it, shaped on a real project session:
// every bucket the sidebar groups, one it names in no group, and one no release has defined yet.
const bucket = (id, tokens, count = 1) => ({ id, tokens, count, items: [] });
const reading = {
  estimatedTotal: 20_000,
  window: { measured: 19_000, limit: 100_000, lastOutput: 0, lastReasoning: 0 },
  buckets: [
    bucket('compaction', 6000), bucket('skills', 4000, 7), bucket('files', 2000, 15),
    bucket('shell', 1600, 9), bucket('codemode', 400, 3), bucket('mcp', 1000),
    bucket('cm_catalog', 800), bucket('baseline', 600, 5), bucket('agents_local', 1000),
    bucket('agents', 700, 4), bucket('agents_global', 1000), bucket('chat', 600, 6),
    bucket('reasoning', 100, 5), bucket('notices', 100), bucket('a_later_release', 100),
  ],
};

test('the breakdown groups every bucket of the estimate, in one fixed order, with a remainder', () => {
  assert.deepEqual(contextBreakdown(reading), [
    { label: 'System', tokens: 600, percent: 3 },
    { label: 'Tools', tokens: 800, percent: 4 },
    { label: 'MCP', tokens: 1000, percent: 5 },
    { label: 'Skills', tokens: 4000, percent: 20 },
    // The global and project instruction documents together, and nothing else: a project's
    // knowledge docs arrive as file reads and count under Work.
    { label: 'Memory', tokens: 2000, percent: 10 },
    { label: 'Work', tokens: 4000, percent: 20 },
    { label: 'Chat', tokens: 1400, percent: 7 },
    { label: 'Summary', tokens: 6000, percent: 30 },
    // Notices and the bucket from a later release, so the rows account for the whole estimate.
    { label: 'Other', tokens: 200, percent: 1 },
  ]);
  const shares = contextBreakdown(reading).reduce((sum, row) => sum + row.percent, 0);
  assert.equal(shares, 100, 'the rows divide the estimate whole');

  // A group with nothing in the context keeps no row, and a reading with no bucket at all has none.
  assert.deepEqual(contextBreakdown({ ...reading, buckets: [bucket('skills', 20_000, 7)] })
    .map(row => row.label), ['Skills']);
  assert.equal(contextBreakdown({ ...reading, buckets: [bucket('skills', 0)] }), undefined);

  // Without an estimate to divide by there is no share to show, and the sidebar keeps its plain rows.
  for (const estimatedTotal of [undefined, 0, -1, NaN]) {
    assert.equal(contextBreakdown({ ...reading, estimatedTotal }), undefined);
    assert.deepEqual(contextBuckets({ ...reading, estimatedTotal }), []);
  }
  assert.equal(contextBreakdown(undefined), undefined);
  assert.equal(contextBreakdown({ estimatedTotal: 20_000 }), undefined);
  // A reading whose buckets are not a list is no reading at all, and no exception either.
  for (const buckets of [{}, 'buckets', 7]) {
    assert.equal(contextBreakdown({ estimatedTotal: 20_000, buckets }), undefined);
    assert.deepEqual(contextBuckets({ estimatedTotal: 20_000, buckets }), []);
  }
});

test('a view reads the breakdown once per measured reply, and never behind a revert or a switch', () => {
  const on = { enabled: true, reverted: false };
  const first = contextUsage([{ ...reply, id: 'first' }], [model]);
  // Two replies, the same total, different sources: the later one must still be read.
  const spread = { input: 500, output: 20, reasoning: 3, cache: { read: 500, write: 0 } };
  const later = contextUsage([{ ...reply, id: 'later', tokens: spread }], [model]);
  assert.equal(first.tokens, later.tokens, 'the totals match, so a total alone cannot tell them apart');
  assert.notEqual(contextRequestKey(first, on), contextRequestKey(later, on));
  assert.equal(contextRequestKey(first, on), contextRequestKey(contextUsage([{ ...reply, id: 'first' }], []), on),
    'the same reply is read once, whatever the window says');

  // Nothing to read: the breakdown is off, a revert is staged, or no reply has been measured.
  assert.equal(contextRequestKey(first, { enabled: false, reverted: false }), null);
  assert.equal(contextRequestKey(first, { enabled: true, reverted: true }), null);
  for (const absent of [undefined, contextUsage([], [])]) assert.equal(contextRequestKey(absent, on), null);

});

test('a late reading cannot restore the breakdown the view stopped wanting', async () => {
  const shown = [];
  const reads = [];
  const owed = [];
  const deferred = sessionID => {
    reads.push(sessionID);
    return new Promise((resolve, reject) => owed.push({ resolve, reject }));
  };
  const mount = read => contextReader(info => shown.push(info), read);
  const settle = async (index, info) => {
    owed[index].resolve(info);
    await setImmediate();
  };
  const view = mount(deferred);

  view.update('ses', 'first:1023', 0);
  view.update('ses', 'first:1023', 0);
  assert.deepEqual(reads, ['ses'], 'the same reply, session and refresh read once');
  view.update('ses', 'first:1023', 1);
  assert.deepEqual(reads, ['ses', 'ses'], 'an explicit refresh reads the same reply again');

  // A revert is staged, so the view stops reading and abandons the answers owed to both reads.
  view.update('ses', null, 1);
  assert.deepEqual(shown, [undefined]);
  await settle(0, { estimatedTotal: 10 });
  await settle(1, { estimatedTotal: 20 });
  assert.deepEqual(shown, [undefined], 'neither late reading comes back');

  // The reply that follows the cleared revert is read and shown, and then the view goes away.
  view.update('ses', 'later:2048', 1);
  await settle(2, { estimatedTotal: 30 });
  assert.deepEqual(shown, [undefined, { estimatedTotal: 30 }]);
  view.update('ses', 'latest:4096', 1);
  view.dispose();
  await settle(3, { estimatedTotal: 40 });
  assert.deepEqual(shown.at(-1), { estimatedTotal: 30 }, 'a disposed view takes no further reading');

  // A refused reading clears the breakdown, and a refusal owed to a disposed view clears nothing.
  const refused = mount(deferred);
  refused.update('ses', 'first:1023', 0);
  owed.at(-1).reject(new Error('no such reading'));
  await setImmediate();
  assert.deepEqual(shown.at(-1), undefined);
  refused.update('ses', 'later:2048', 0);
  refused.dispose();
  owed.at(-1).reject(new Error('no such reading'));
  await setImmediate();
  assert.equal(shown.length, 3, 'the refusal owed to the disposed view changes nothing');

  // A reading the view cannot apply ends at the plain meter, not at an unhandled rejection.
  const applied = [];
  const brittle = contextReader(info => {
    applied.push(info);
    if (info) throw new TypeError('the view could not draw this reading');
  }, deferred);
  brittle.update('ses', 'first:1023', 0);
  owed.at(-1).resolve({ estimatedTotal: 10, buckets: {} });
  await setImmediate();
  assert.deepEqual(applied, [{ estimatedTotal: 10, buckets: {} }, undefined], 'the fallback cleared the breakdown');

  // A server without the experimental reading stops the view exactly as a withdrawn key does.
  const started = reads.length;
  const unsupported = mount(undefined);
  unsupported.update('ses', 'first:1023', 0);
  assert.deepEqual(shown.slice(3), [undefined], 'the view is told there is nothing to show');
  assert.equal(reads.length, started, 'and no read was started without a reading to call');
});

test('the cockpit lists every bucket on its own, largest first, named or as it comes', () => {
  const listed = contextBuckets(reading);
  assert.deepEqual(listed.slice(0, 3).map(row => [row.label, row.tokens, row.text]), [
    ['Compaction summary', 6000, '6K · 30%'],
    ['Skills', 4000, '4K · 20%'],
    ['File reads', 2000, '2K · 10%'],
  ]);
  assert.equal(listed.length, reading.buckets.length, 'every counted bucket is listed');
  assert.deepEqual(listed.at(-1), { id: 'a_later_release', label: 'a_later_release', tokens: 100, percent: 0.5, text: '100 · 1%' });
  assert.deepEqual(contextBuckets({ ...reading, buckets: [bucket('skills', 0)] }), []);
  assert.deepEqual(contextBuckets(undefined), []);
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
