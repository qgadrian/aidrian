import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatches } from '../scripts/opencode-child-brief-proof.mjs';

const child = { id: 'ses_child', parentID: 'ses_root', agent: 'general' };
const parent = { id: child.parentID };
const input = { agent: child.agent, prompt: 'original' };
const metadata = { sessionID: child.id, status: 'running' };
const state = { input, metadata, status: 'completed' };
const tool = { type: 'tool', name: 'subagent', state };
const followUp = { ...tool, state: { ...state, input: { ...input, prompt: 'resume', sessionID: child.id } } };
const trace = (...content) => ({ child, parent, messages: [{ type: 'assistant', agent: 'build', content }] });

test('grandchild prompts come from its immediate dispatcher and both links lead to the root', () => {
  const root = { id: 'ses_build' };
  const middle = { ...parent, parentID: root.id, agent: 'general', created: 12 };
  const outer = { ...tool, id: 'delegate', time: { ran: 11, completed: 13 }, state: {
    ...state, metadata: { ...metadata, sessionID: middle.id },
    input: { ...input, prompt: 'Delegate the assignment.\nMIDDLE_BRIEF' },
  } };
  const event = { child, parent: middle, root, rootMessages: trace(outer).messages,
    messages: [{ type: 'assistant', agent: 'general', content: [tool, followUp] }] };
  assert.deepEqual(dispatches(event, true).map(call => call.prompt), ['original', 'resume']);
  for (const change of [
    { root: { id: 'ses_other' } }, { root: { ...root, parentID: 'ses_higher' } },
    { parent: { ...middle, id: 'ses_other' } }, { rootMessages: trace(tool).messages },
    { messages: event.rootMessages }, { messages: trace(tool).messages },
    { rootMessages: [{ ...event.rootMessages[0], agent: 'general' }] },
    { rootMessages: trace({ ...outer, state: { ...outer.state, input } }).messages },
  ]) assert.throws(() => dispatches({ ...event, ...change }, true), assert.AssertionError);
});

test('only structured completed subagent calls returning this child identify its prompts', () => {
  const text = JSON.stringify({ ...tool, state: { ...state, input: { ...input, prompt: 'decoy' } } });
  const event = trace(
    { type: 'text', text },
    { ...tool, name: 'shell', state: { ...state, content: [{ type: 'text', text }] } },
    { ...tool, state: { ...state, metadata: { sessionID: 'ses_child2' } } },
    { ...tool, state: { ...state, status: 'running' } },
    { ...tool, state: { ...state, content: [{ type: 'text', text }] } },
    followUp,
  );
  event.messages.unshift({ type: 'user', content: [tool] });
  assert.deepEqual(dispatches(event).map(c => [c.resumed, c.prompt]), [[false, 'original'], [true, 'resume']]);
});

test('missing or ambiguous origins and inconsistent attribution fail the proof', () => {
  for (const event of [
    trace(followUp), trace(tool, tool), trace(followUp, tool),
    trace({ ...tool, state: { ...state, metadata: {}, content: [{ type: 'text', text: child.id }] } }),
    trace(tool, { ...tool, state: { ...state, input: { ...input, sessionID: 'ses_other' } } }),
    { ...trace(tool), child: { ...child, agent: 'other' } },
    { ...trace(tool), parent: { id: 'ses_other' } },
    { ...trace(tool), parent: { ...parent, parentID: 'ses_ancestor' } },
  ]) assert.throws(() => dispatches(event), assert.AssertionError);
});
