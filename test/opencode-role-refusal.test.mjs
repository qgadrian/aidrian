import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ABSENT, PRESENT, advertised, refusalMessage, verifyRefusals } from '../scripts/opencode-role-refusal-proof.mjs';

// One run as OpenCode 2.6.7 answered it: the advertised catalog, both sides' offered tools, the two refused results
// and the three rows the plugin's own hook saw. The live probe reads these from the host; the cases below change one
// at a time, so each assertion of the probe must refuse something a host could do instead.
const root = 'ses_aaaaaaaaaaaaaaaaaaaaaaaaaa';
const child = 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbb';
const version = '2.6.7';
const catalog = `Spawns an agent in a child session to work on the specified task.

Available subagents:
- ${PRESENT}: Product compliance gate. Checks a request, plan, or change against the project's documented product rules.
- explore: Read-only search agent for broad searches.
- general: General-purpose agent for researching complex questions and executing multi-step tasks.`;
const refused = message => JSON.stringify({ error: { type: 'tool.execution', message }, content: [] });
const receipt = `The subagent is working in the background (sessionID: ${child}).`;

const observed = () => ({
  turns: {
    catalog,
    rootTools: ['edit', 'glob', 'grep', 'question', 'read', 'shell', 'skill', 'subagent', 'webfetch', 'websearch', 'write', 'execute'],
    childTools: ['glob', 'grep', 'question', 'read', 'skill', 'subagent', 'webfetch', 'websearch', 'execute'],
    unknown: refused(`Unknown agent: ${ABSENT}`),
    denied: refused('No tool named "shell" is currently available. Please use a tool from the available tool list.'),
  },
  events: [
    { version, sessionID: root, agent: 'build', tool: 'subagent', target: ABSENT, status: 'error' },
    { version, sessionID: root, agent: 'build', tool: 'subagent', target: PRESENT, status: 'completed', outputID: child },
    { version, sessionID: root, agent: 'build', tool: 'shell', status: 'completed' },
  ],
  wrote: 'step-ran',
  attempted: false,
});

test('the catalog the session reads lists one agent a line', () => {
  assert.deepEqual(advertised(catalog), [PRESENT, 'explore', 'general']);
  assert.throws(() => advertised('Spawns an agent with no list at all.'), /advertises no agent list/u);
  assert.throws(() => advertised(null), assert.AssertionError);
});

test('a result with content, or with no error, is no refusal', () => {
  assert.equal(refusalMessage(refused('Unknown agent: x')), 'Unknown agent: x');
  for (const result of [JSON.stringify({ error: { type: 'tool.execution', message: 'x' }, content: [{ text: 'ran' }] }),
    JSON.stringify({ content: [] }), JSON.stringify({ error: { type: 'other', message: 'x' }, content: [] }),
    JSON.stringify({ error: { type: 'tool.execution' }, content: [] })]) {
    assert.throws(() => refusalMessage(result), assert.AssertionError);
  }
});

test('a missing role is refused by name, and a denied tool refused in fact', () => {
  const result = verifyRefusals(observed());
  assert.deepEqual([result.version, result.refused_dispatch, result.denied_tool],
    [version, `Unknown agent: ${ABSENT}`, 'shell']);
  assert.deepEqual(result.advertised, [PRESENT, 'explore', 'general']);
});

const turn = change => {
  const payload = observed();
  Object.assign(payload.turns, change);
  return payload;
};
const rows = events => ({ ...observed(), events });

test('every way a host could answer instead is refused', () => {
  const [first, second, third] = observed().events;
  for (const [why, payload] of Object.entries({
    // The install's catalog. A session that is told the role it lacks is available reads a false catalog.
    'the uninstalled role is advertised': turn({ catalog: `${catalog}\n- ${ABSENT}: Implements backend and API work.` }),
    'the installed role is not advertised': turn({ catalog: catalog.replace(`- ${PRESENT}:`, '- other:') }),
    'the uninstalled role is named elsewhere in the tool': turn({ catalog: catalog.replace('specified task', `task, such as one for ${ABSENT}`) }),
    // The dispatch. A host that takes the name, or stands another agent in for it, answers with a session id.
    'the dispatch was accepted': turn({ unknown: receipt }),
    'the dispatch was refused for another reason': turn({ unknown: refused('Unknown agent: other') }),
    'the refusal came with a child session': turn({ unknown: refused(`Unknown agent: ${ABSENT}, using ${child}`) }),
    // The denied step. A list that omits the tool, with a call that runs anyway, is no denial.
    'the denied step ran': { ...observed(), attempted: true },
    'the denied call was accepted': turn({ denied: 'step-ran' }),
    'the denied tool was offered to the role': turn({ childTools: [...observed().turns.childTools, 'shell'] }),
    'the role lost the tools it keeps': turn({ childTools: ['glob', 'grep'] }),
    'the role could write instead': turn({ childTools: [...observed().turns.childTools, 'write'] }),
    'no session had the tool the step needs': turn({ rootTools: ['read', 'subagent'] }),
    'the agent that has the tool never ran the step': { ...observed(), wrote: '' },
    // The rows the hook saw: one refused dispatch that started nothing, one child, and the step run by its owner.
    'the refused dispatch started a session': rows([{ ...first, outputID: child }, second, third]),
    'the refused dispatch reported success': rows([{ ...first, status: 'completed' }, second, third]),
    'another role ran in place of the missing one': rows([{ ...first, target: 'general' }, second, third]),
    'the denied call reached a tool': rows([...observed().events, { version, sessionID: child, agent: PRESENT, tool: 'shell', status: 'error' }]),
    'the child reused the root session': rows([first, { ...second, outputID: root }, third]),
    'the step ran in no session of this run': rows([first, second, { ...third, sessionID: 'build' }]),
    'nothing was recorded': rows([]),
  })) {
    assert.throws(() => verifyRefusals(payload), assert.AssertionError, why);
  }
});

test('the rule that answers the host\'s advice to substitute stays in the skill every agent preloads', () => {
  // OpenCode 2.6.7 tells the model, in the `agent` parameter of its subagent tool, that a name which is not
  // available most likely means a model, and to pick a suitable agent instead. This one line is what stands
  // against it in every session; opencode-planning-proof checks that it arrives verbatim on that host.
  const skill = readFileSync(new URL('../plugins/aidrian/skills/knowledge/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /If one is missing, say so in `blockers`; never replace it with a generic agent\./u);
});
