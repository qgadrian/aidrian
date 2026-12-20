import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { probe } from '../scripts/opencode-variant-proof.mjs';

function replay(configured, first, resume, variants, resumedID = 'ses_child') {
  const proof = probe(configured, first, resume);
  const prompts = ['start', 'child', '<background-result sessionID="ses_child">', 'again'];
  const calls = prompts.map((content, index) => proof.turn({
    model: 'probe', proof_variant: variants[index],
    messages: [{ role: 'user', content }],
    tools: [{ function: { name: index % 2 ? 'read' : 'subagent' } }],
  }, 'start'));
  const events = calls.map(([tool, input], index) => {
    if (tool === 'read') return ['2.6.6', index === 1 ? 'ses_child' : resumedID, tool, 'worker', null];
    assert.equal(input.agent, 'worker');
    const explicit = index === 0 ? first : resume;
    assert.equal(input.model, explicit ? 'localprobe/probe#explicit' : undefined);
    return ['2.6.6', 'ses_root', tool, 'build', input.sessionID ?? null];
  });
  proof.verify(null, events);
}

test('native dispatch and resume select variants independently', () => {
  replay(false, false, false, ['parent', 'parent', 'parent', 'parent']);
  replay(true, false, false, ['parent', 'agent', 'parent', 'agent']);
  replay(true, true, false, ['parent', 'explicit', 'parent', 'explicit']);
  replay(true, false, true, ['parent', 'agent', 'parent', 'explicit']);
});

test('correct tool arguments cannot mask a dropped variant or replacement session', () => {
  assert.throws(() => replay(true, true, false, ['parent', 'explicit', 'parent', 'agent']), assert.AssertionError);
  assert.throws(() => replay(false, false, false, ['parent', undefined, 'parent', 'parent']), assert.AssertionError);
  assert.throws(() => replay(true, false, true, ['parent', 'agent', 'parent', 'explicit'], 'ses_new'), assert.AssertionError);
});
