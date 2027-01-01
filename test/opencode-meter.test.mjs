import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { knowledgeDocs, knowledgePaths } from '../plugins/aidrian-opencode-mod/knowledge.mjs';
import { agentModel, CLAUDE_CONTEXT_CAP, contextBreakdown, contextBuckets, contextReader, contextRequestKey, contextUsage, cacheClockLabel, cacheReadKey, knowledgeIndex, knowledgeReader, matchesContextCap, meter, meterVisible, promptCache, sessionTokenLabel, tokenLabel } from '../plugins/aidrian-opencode-mod/meter.mjs';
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

// A reading as OpenCode's experimental raw context index returns it, shaped on a real project
// session: every category the sidebar groups, one it names in no group, one no release has defined
// yet, and the file reads a project's knowledge docs arrive as.
const part = (category, tokens, title, toolName, role = 'tool') => ({
  category, tokens, title, index: 0, slot: 'messages', wire: 'm0', role, chars: tokens * 4, offsetTokens: 0,
  ...(toolName ? { ref: { kind: 'part', toolName } } : {}),
});
const reading = {
  sessionID: 'ses_example', throughSeq: 9, source: 'estimated', measuredPrompt: 19_000,
  parts: [
    part('compaction', 6000), part('skills', 4000, 'skill-guidance', 'skill'),
    part('files', 1200, 'docs/rules/core/invariants-card.md', 'read'),
    part('files', 460, 'src/server.ts', 'read'),
    part('files', 300, '/p/docs/rules/shared/pull-requests.md', 'grep'),
    part('files', 40, 'docs/rules/core/invariants-card.md', 'read', 'assistant'),
    part('shell', 1600, 'cat docs/rules/core/invariants-card.md', 'shell'),
    part('codemode', 400, 'execute', 'execute'),
    part('mcp', 1000, 'mcp-guidance'), part('cm_catalog', 800, 'Tool definitions (12)'),
    part('baseline', 600, 'Model system prompt'), part('agents_local', 1000, '/p/AGENTS.md'),
    part('agents', 700, 'Run WORKER', 'subagent'), part('agents_global', 1000, '/global/CLAUDE.md'),
    part('chat', 600, 'Make some changes'), part('reasoning', 100, 'Encrypted thinking'),
    part('notices', 100, 'notice'), part('a_later_release', 100, 'something new'),
  ],
};
// The project's knowledge index, as `aidrian-knowledge index` lists it: paths from the project root.
const paths = ['docs/rules/core/invariants-card.md', 'docs/rules/shared/pull-requests.md', 'docs/rules/unread.md'];
const docs = { docs: paths, directory: '/p', root: '/p' };
// The prefix of the one refusal that means a directory has no project folder, pinned by a test below.
const noProject = 'no project folder at or above';

test('the breakdown groups every part of the reading, in one fixed order, with a remainder', () => {
  assert.deepEqual(contextBreakdown(reading, docs), [
    { label: 'System', tokens: 600, percent: 3 },
    { label: 'Tools', tokens: 800, percent: 4 },
    { label: 'MCP', tokens: 1000, percent: 5 },
    { label: 'Skills', tokens: 4000, percent: 20 },
    // The global and project instruction documents together, and nothing else.
    { label: 'Memory', tokens: 2000, percent: 10 },
    // The two knowledge docs this session read, one by a path from the project root and one by an
    // absolute path, counted apart from the rest of the file reads.
    { label: 'Knowledge', tokens: 1500, percent: 7.5 },
    // What is left of the file reads, the shell output and the code-mode results: the call that asked
    // for a doc, which carries the path and not the doc; and the shell command that printed one,
    // which is the command's whole output.
    { label: 'Work', tokens: 2500, percent: 12.5 },
    { label: 'Chat', tokens: 1400, percent: 7 },
    { label: 'Summary', tokens: 6000, percent: 30 },
    // Notices and the category from a later release, so the rows account for the whole reading.
    { label: 'Other', tokens: 200, percent: 1 },
  ]);
  const shares = contextBreakdown(reading, docs).reduce((sum, row) => sum + row.percent, 0);
  assert.equal(shares, 100, 'the rows divide the reading whole');

  // The Knowledge row is carved out of Work, never added to it: the total is the same either way,
  // and a project with no knowledge index has no row and loses no tokens.
  const plain = contextBreakdown(reading, { docs: [], directory: '/p' });
  assert.deepEqual(plain.map(row => row.label).includes('Knowledge'), false);
  assert.equal(plain.find(row => row.label === 'Work').tokens, 4000);
  const sum = rows => rows.reduce((total, row) => total + row.tokens, 0);
  assert.equal(sum(plain), sum(contextBreakdown(reading, docs)));
  assert.equal(contextBreakdown(reading).find(row => row.label === 'Work').tokens, 4000,
    'and a reading taken before the index was read counts them as ordinary reads');

  // A project with an index whose session read no doc yet still shows the row, at 0%, so a missing
  // row never stands for a count of nothing.
  const unread = contextBreakdown({ parts: [part('chat', 100, 'hello')] }, docs);
  assert.deepEqual(unread.find(row => row.label === 'Knowledge'), { label: 'Knowledge', tokens: 0, percent: 0 });
  assert.equal(unread.reduce((total, row) => total + row.percent, 0), 100, 'and the rows still divide the reading whole');

  // A view that moved keeps the last directory's answer until the next arrives. That answer counts
  // only for the directory it came from, so the destination shows no Knowledge row or unread notice.
  const answer = { root: '/p', docs: paths, from: '/p' };
  const chat = { parts: [part('chat', 100, 'hello')] };
  assert.deepEqual(contextBreakdown(chat, knowledgeIndex(answer, '/p')), unread, 'the answer counts in its own directory');
  const moved = knowledgeIndex({ ...answer, unavailable: true }, '/q');
  assert.equal(contextBreakdown(chat, moved).some(row => row.label === 'Knowledge'), false, 'and not in the next one');
  assert.equal(moved.unavailable, undefined, 'nor does an unread answer say so there');

  // What is not a read of this project's doc, each of which leaves its tokens in Work.
  // An indexed project keeps its Knowledge row at 0, so a part left in Work reads as no tokens here.
  const only = (parts, index) => contextBreakdown({ parts }, index).find(row => row.label === 'Knowledge')?.tokens || undefined;
  const doc = paths[0];
  assert.equal(only([part('files', 10, doc, 'read')], docs), 10, 'the read this is measured against');
  assert.equal(only([part('files', 10, doc, 'edit')], docs), undefined, 'an edit is no read of the doc');
  assert.equal(only([part('files', 10, doc, 'write')], docs), undefined);
  assert.equal(only([part('files', 10, doc, 'glob')], docs), undefined, 'a glob names a pattern, not a doc');
  assert.equal(only([part('files', 10, doc)], docs), undefined, 'nor is a part whose tool is unnamed');
  assert.equal(only([part('chat', 10, doc, 'read')], docs), undefined, 'nor a part of another category');

  // The call that asked for the doc carries the path; the result carries the doc. Only the result
  // counts, so a read's request and a search that matched nothing stay in Work.
  assert.equal(only([part('files', 10, doc, 'read', 'assistant')], docs), undefined);

  // Both sides become absolute paths: the title against the session's directory, each doc against the
  // root the index numbered it from. Nothing is matched by suffix.
  assert.equal(only([part('files', 10, `/p/${doc}`, 'read')], docs), 10, 'the same doc, spelled absolute');
  assert.equal(only([part('files', 10, `/elsewhere/${doc}`, 'read')], docs), undefined, 'another tree');
  assert.equal(only([part('files', 10, `/p/vendor/copy/${doc}`, 'read')], docs), undefined,
    'a nested checkout of the same doc is another project\'s copy');
  // A session opened in a subfolder of its project: the root the index counted from still decides.
  const nested = { docs: paths, directory: '/p/src', root: '/p' };
  assert.equal(only([part('files', 10, `/p/${doc}`, 'read')], nested), 10);
  assert.equal(only([part('files', 10, `../${doc}`, 'read')], nested), 10, 'and a path written from there');
  assert.equal(only([part('files', 10, `./${doc}`, 'read')], docs), 10);
  assert.equal(only([part('files', 10, `/p/src/${doc}`, 'read')], nested), undefined,
    'while a copy under the session directory is not the indexed doc');
  // A nested project's own index cannot claim its parent's doc of the same name.
  assert.equal(only([part('files', 10, `/a/${doc}`, 'read')], { docs: paths, directory: '/a/p', root: '/a/p' }), undefined);
  // Without both the session's directory and the index's root there is nothing to resolve against.
  for (const partial of [{ docs: paths }, { docs: paths, directory: '/p' }, { docs: paths, root: '/p' }]) {
    assert.equal(only([part('files', 10, doc, 'read')], partial), undefined);
  }
  // A doc of a local source outside the project is listed by its absolute path, which resolves whole.
  assert.equal(only([part('files', 10, '/shared/rules.md', 'read')],
    { docs: ['/shared/rules.md'], directory: '/p', root: '/p' }), 10);

  // A group with nothing in the context keeps no row, and a reading with no part at all has none.
  assert.deepEqual(contextBreakdown({ parts: [part('skills', 20_000, 'skill-guidance')] })
    .map(row => row.label), ['Skills']);
  assert.equal(contextBreakdown({ parts: [part('skills', 0, 'skill-guidance')] }), undefined);
  assert.equal(contextBreakdown(undefined), undefined);
  assert.equal(contextBreakdown({ measuredPrompt: 20_000 }), undefined);
  // A reading whose parts are not a list is no reading at all, and no exception either.
  for (const parts of [{}, 'parts', 7]) {
    assert.equal(contextBreakdown({ parts }), undefined);
    assert.deepEqual(contextBuckets({ parts }), []);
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

test('the knowledge index is read once per project and refresh, and a project without one has none', async () => {
  const calls = [];
  const index = {
    root: '/p',
    docs: [
      'docs/rules/core/invariants-card.md',
      'docs/rules/shared/pull-requests.md',
      'docs/rules/core/invariants-card.md',
    ],
  };
  const exec = async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd, timeout: options.timeout });
    return { stdout: `${JSON.stringify(index)}\n`, stderr: '' };
  };
  // The command beside the binary the cockpit was given, asked about that project, with a bound.
  assert.deepEqual(await knowledgePaths('/opt/aidrian/bin/aidrian', '/p', exec),
    { root: '/p', docs: ['docs/rules/core/invariants-card.md', 'docs/rules/shared/pull-requests.md'] });
  assert.deepEqual(calls, [{
    command: '/opt/aidrian/bin/aidrian-knowledge',
    args: ['index', '--json', '--project', '/p'],
    cwd: '/p',
    timeout: 10000,
  }]);
  // An answer this reader cannot use is no answer: the row goes, and the cockpit says the total is unread.
  for (const stdout of ['', 'not json', '{}', '{"root":"/p"}', '{"docs":[]}', '{"root":"","docs":[]}']) {
    assert.deepEqual(await knowledgePaths('/bin/a', '/p', async () => ({ stdout })),
      { docs: [], unavailable: true }, stdout);
  }

  // A directory with no project folder is told apart from a read that could not answer: the first
  // has no knowledge to count, the second leaves the total unknown and says so.
  const refuse = stderr => async () => { throw Object.assign(new Error('failed'), { stderr }); };
  assert.deepEqual(await knowledgePaths('/bin/a', '/p', refuse(`${noProject} /p; run aidrian init`)), { docs: [] });
  for (const stderr of ['', undefined, 'spawn ENOENT', 'docs/x.md: "summary" is 184 characters']) {
    assert.deepEqual(await knowledgePaths('/bin/a', '/p', refuse(stderr)), { docs: [], unavailable: true }, String(stderr));
  }

  // One read per project and refresh; a later refresh reads again, since the project may have changed.
  const reads = [];
  const read = async (binary, directory) => {
    reads.push(`${binary} ${directory}`);
    return { docs: ['docs/one.md'] };
  };
  assert.deepEqual(await knowledgeDocs('/bin/a', '/p', 0, read), { docs: ['docs/one.md'] });
  await knowledgeDocs('/bin/a', '/p', 0, read);
  assert.deepEqual(reads, ['/bin/a /p']);
  await knowledgeDocs('/bin/a', '/other', 0, read);
  await knowledgeDocs('/bin/a', '/p', 1, read);
  assert.deepEqual(reads, ['/bin/a /p', '/bin/a /other', '/bin/a /p']);

  // A reader that rejects outright leaves the total unknown rather than failing the sidebar.
  const broken = async () => { throw new Error('no such file'); };
  assert.deepEqual(await knowledgeDocs('/bin/a', '/p', 2, broken), { docs: [], unavailable: true });
  // Nothing to ask about, and nothing to ask with, are the same answer: no knowledge, no complaint.
  assert.deepEqual(await knowledgeDocs('/bin/a', undefined, 0, read), { docs: [] });
  assert.deepEqual(await knowledgeDocs(undefined, '/p', 0, read), { docs: [] });
});

test('the no-project refusal the knowledge reader tells apart is the one the plugin prints', () => {
  // Matched by its text, so this pins the message the reader branches on. Calling noProjectMessage
  // would read the checkout with git, which this file spends no process on.
  const source = readFileSync(new URL('../plugins/aidrian/lib/project.mjs', import.meta.url), 'utf8');
  assert.match(source, /export function noProjectMessage\(start\) \{\n {2}const where = `no project folder at or above \$\{start\}`;/u);
  assert.match(source, new RegExp(`\`${noProject} \\$\\{start\\}\``, 'u'));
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

test('a read is handed the key it answers for and the refresh it was asked at', async () => {
  const asked = [];
  const view = contextReader(() => {}, (...args) => {
    asked.push(args);
    return Promise.resolve();
  });
  view.update('ses', 'claude-session row-1', 0);
  view.update('ses', 'claude-session row-1', 0);
  view.update('ses', 'claude-session row-1', 3);
  await setImmediate();
  assert.deepEqual(asked, [['ses', 'claude-session row-1', 0], ['ses', 'claude-session row-1', 3]]);
});

test('a view that moved shows the destination knowledge index only once its own answer lands', async () => {
  // The sidebar and the cockpit both draw what this reader shows: the Knowledge row or bucket from
  // the index, and the unread notice from its `unavailable`. The view hands the reader its signal's
  // setter as it is (pinned below), so `held` here is exactly what both views read.
  // This drives knowledgeReader and pins the view's wiring by source, not the mounted ContextMeter:
  // mounting it needs a Solid JSX build step and the OpenTUI renderer packages, which this repository does not carry.
  let held = { docs: [] };
  const owed = [];
  const reads = [];
  const view = knowledgeReader(next => { held = next; }, dir => {
    reads.push(dir);
    return new Promise(resolve => owed.push(resolve));
  });
  const read = title => ({ category: 'files', role: 'tool', ref: { toolName: 'read' }, title, tokens: 50 });
  const session = { parts: [{ category: 'chat', role: 'user', title: 'hello', tokens: 100 }, read('docs/a.md'), read('notes/b.md')] };
  // What each mode draws from the held index, as tui.tsx's ContextMeter does.
  const modes = {
    sidebar: () => {
      const rows = contextBreakdown(session, held);
      return { knowledge: rows.some(row => row.label === 'Knowledge'), unread: Boolean(rows.length && held.unavailable) };
    },
    cockpit: () => {
      const buckets = contextBuckets(session, held);
      return { knowledge: buckets.some(row => row.id === 'knowledge'), unread: Boolean(buckets.length && held.unavailable) };
    },
  };
  const both = (expected, message) => {
    for (const [mode, drawn] of Object.entries(modes)) assert.deepEqual(drawn(), expected, `${mode}: ${message}`);
  };
  const settle = async (at, answer) => {
    owed[at](answer);
    await setImmediate();
  };

  view.update('/p', 0);
  await settle(0, { root: '/p', docs: ['docs/a.md'], unavailable: true });
  both({ knowledge: true, unread: true }, 'the first directory counts its own index and says it went unread');

  // A refresh in the same directory keeps the answer it has until the next lands.
  view.update('/p', 1);
  both({ knowledge: true, unread: true }, 'a refresh does not blank the row it is refreshing');
  await settle(1, { root: '/p', docs: ['docs/a.md'], unavailable: true });
  both({ knowledge: true, unread: true }, 'the refreshed answer is still unread');

  // The view moves while the destination's answer is still owed, holding an unread answer from /p.
  // The index it gets has no root, and still replaces the previous directory's.
  view.update('/q', 1);
  assert.deepEqual(reads, ['/p', '/p', '/q']);
  assert.deepEqual([held.directory, held.root], ['/q', undefined], 'the pending index belongs to the destination');
  both({ knowledge: false, unread: false }, 'no Knowledge attribution or unread notice from the previous directory');

  await settle(2, { root: '/q', docs: ['notes/b.md'], unavailable: true });
  assert.deepEqual([held.directory, held.root, held.docs], ['/q', '/q', ['notes/b.md']], 'the destination\'s own index once it lands');
  both({ knowledge: true, unread: true }, 'with its own Knowledge attribution and unread notice');

  // A destination that answers without a root, as a project with no knowledge does, clears the
  // index both while its answer is owed and once it lands.
  view.update('/r', 1);
  both({ knowledge: false, unread: false }, 'a pending move off an indexed directory clears it');
  await settle(3, { docs: [] });
  assert.deepEqual([held.directory, held.root, held.docs], ['/r', undefined, []]);
  both({ knowledge: false, unread: false }, 'a root-less answer leaves it clear');

  // A view with no directory, as with the detail off, counts against no index at all.
  view.update('/q', 2);
  await settle(4, { root: '/q', docs: ['notes/b.md'], unavailable: true });
  both({ knowledge: true, unread: true }, 'back on an indexed directory');
  view.update(undefined, 2);
  assert.equal(held.root, undefined);
  both({ knowledge: false, unread: false }, 'a view with no directory clears it');
  view.dispose();

  // The view keeps no filter of its own between the reader and the index both modes read.
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(source, /knowledgeReader\(\s*setIndex,\s*binary && /, 'the reader receives the bare setter');
  assert.equal(source.match(/\bsetIndex\b/g).length, 2, 'and nothing else sets the index');
});

test('the cockpit lists every bucket on its own, largest first, named or as it comes', () => {
  const listed = contextBuckets(reading, docs);
  assert.deepEqual(listed.slice(0, 4).map(row => [row.label, row.tokens, row.text]), [
    ['Compaction summary', 6000, '6K · 30%'],
    ['Skills', 4000, '4K · 20%'],
    ['Shell output', 1600, '1.6K · 8%'],
    ['Project knowledge', 1500, '1.5K · 8%'],
  ]);
  // Every category the parts name, with the knowledge reads as their own and the rest of the file
  // reads as theirs: the one list the sidebar's rows are grouped from.
  assert.deepEqual(listed.map(row => row.id).toSorted(), [...new Set(reading.parts.map(p => p.category))]
    .concat('knowledge').toSorted());
  assert.deepEqual(listed.at(-1), { id: 'a_later_release', label: 'a_later_release', tokens: 100, percent: 0.5, text: '100 · 1%' });
  assert.equal(contextBuckets(reading).find(row => row.id === 'knowledge'), undefined, 'with no index, no such row');
  assert.deepEqual(contextBuckets({ parts: [part('skills', 0, 'x')] }), []);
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
  assert.deepEqual(promptCache([measured], {}, lifetimes, now), { ttl: 3600000, left: 3360000, measured: false });
  assert.equal(promptCache([measured], child, { root: lifetimes.root }, now), undefined);
  assert.deepEqual(promptCache([measured, { type: 'assistant', model }], child, lifetimes, now), { ttl: 300000, left: 60000, measured: false });
  assert.equal(promptCache([measured, { type: 'assistant', model: { ...model, id: 'other' } }], child, lifetimes, now), undefined);
  assert.equal(promptCache([measured, { type: 'compaction', status: 'completed' }], child, lifetimes, now), undefined);
  const { left, ttl } = promptCache([measured], child, lifetimes, now);
  assert.equal(cacheWords(left, 'unknown', ' left'), '1m left');
  assert.deepEqual([ttl, ttl / 4, ttl / 10, 0].map(value => cacheTone(value, ttl)), ['warm', 'warning', 'error', 'cold']);
});

// The live store's shape in OpenCode 2.7.0: a text part has no `native` (its `session.text.ended` handler returns before
// it copies it), reasoning and tool parts do, and the reply's own `native` is the provider's rate limit alone.
const claudeModel = { ...model, providerID: 'claude-agent' };
const liveClaude = (id, content) => ({
  ...reply, id, model: claudeModel, time: { created: 1000 }, native: { rateLimit: { status: 'allowed' } }, content,
});

test('a lifetime measured for this very reply wins over the estimate, and a failed read is named, never a value', () => {
  const native = { sessionID: 'claude-session', messageID: 'row-2' };
  const claude = liveClaude('msg_one', [
    { type: 'reasoning', text: 'r', native: { ...native, messageID: 'row-1' } }, { type: 'text', text: 'a' }, { type: 'tool', native },
  ]);
  const lifetimes = { root: { 'claude-agent': 300 } };
  const now = 241000;
  const key = cacheReadKey([claude], {});
  assert.equal(key, 'claude-session row-2', 'the key is the last part that names a transcript row');

  const measured = promptCache([claude], {}, lifetimes, now, { key, ttl: 3_600_000 });
  assert.deepEqual(measured, { ttl: 3_600_000, left: 3_360_000, measured: true });
  assert.equal(cacheClockLabel(measured), '56m left', 'a measured lifetime carries no estimate mark');

  const estimate = promptCache([claude], {}, lifetimes, now, { key, failure: 'transcript not found' });
  assert.deepEqual(estimate, { ttl: 300_000, left: 60_000, measured: false }, 'a failed read falls back to the configured estimate');
  assert.equal(cacheClockLabel(estimate), 'est. 1m left');

  for (const [failure, label] of [['transcript not found', 'TTL unknown · transcript not found'], ['reply not in transcript', 'TTL unknown · reply not in transcript']]) {
    const unknown = promptCache([claude], {}, undefined, now, { key, failure });
    assert.deepEqual(unknown, { failure });
    assert.equal(cacheClockLabel(unknown), label);
  }

  // An answer owed to the reply before this one is never shown for it: the clock waits for its own read.
  const newer = liveClaude('msg_two', [{ type: 'tool', native: { ...native, messageID: 'row-3' } }]);
  assert.equal(promptCache([claude, newer], {}, undefined, now, { key, ttl: 3_600_000 }), undefined);
  assert.equal(cacheClockLabel(promptCache([claude, newer], {}, undefined, now, { key, ttl: 3_600_000 })), 'TTL unknown');
  assert.deepEqual(promptCache([claude, newer], {}, lifetimes, now, { key, ttl: 3_600_000 }), { ttl: 300_000, left: 60_000, measured: false });

  // A reply with no transcript row, as from another provider, reads nothing and keeps the estimate alone.
  assert.equal(cacheReadKey([reply], {}), null);
  assert.equal(cacheReadKey([{ ...reply, content: [{ type: 'text', native: { sessionID: '../etc', messageID: 'x' } }] }], {}), null, 'a session ID that could leave projects/ is refused');
});

test('a live text-only Claude reply is read through its stored copy, and its lifetime is never another reply`s', () => {
  const textOnly = liveClaude('msg_text', [{ type: 'text', text: 'done' }]);
  const key = cacheReadKey([textOnly], {});
  assert.equal(key, 'stored msg_text', 'the reply names no row live, so the key names the stored reply');
  assert.deepEqual(promptCache([textOnly], {}, undefined, 241000, { key, ttl: 3_600_000 }), { ttl: 3_600_000, left: 3_360_000, measured: true });
  assert.deepEqual(promptCache([textOnly], {}, undefined, 241000, { key, failure: 'reply names no transcript row' }), { failure: 'reply names no transcript row' });

  // The anchored reply before it must not lend it its lifetime.
  const anchored = liveClaude('msg_tool', [{ type: 'tool', native: { sessionID: 'claude-session', messageID: 'row-1' } }]);
  assert.equal(promptCache([anchored, textOnly], {}, undefined, 241000, { key: 'claude-session row-1', ttl: 3_600_000 }), undefined);

  // Another provider's text-only reply reads nothing, and an ID that is not plain is never a key.
  assert.equal(cacheReadKey([{ ...textOnly, model }], {}), null);
  assert.equal(cacheReadKey([{ ...textOnly, id: '../msg' }], {}), null);
});
