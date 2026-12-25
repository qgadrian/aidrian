import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { findProject, stateDir, stateRoot } from '../plugins/aidrian/lib/project.mjs';
import { isolateProject, verify, verifyEnforcement } from '../scripts/opencode-mcp-proof.mjs';

const { events } = JSON.parse(readFileSync(new URL('./fixtures/opencode-mcp-identity.json', import.meta.url), 'utf8'));

test('a probe nested under an aidrian project shadows its tracker, telemetry and state', () => {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'ancestor-')));
  const dir = mkdtempSync(path.join(parent, 'probe-'));
  mkdirSync(path.join(parent, '.aidrian'));
  const outside = path.join(parent, 'ancestor-state');
  writeFileSync(path.join(parent, '.aidrian', 'config.json'), JSON.stringify({
    version: 1, tracker: { enabled: true }, telemetry: { enabled: true }, state: { dir: outside },
  }));
  assert.equal(stateDir(findProject(dir)), outside);
  const env = isolateProject(dir);
  const project = findProject(dir);
  const { config } = loadConfig(project);
  assert.equal(config.tracker.enabled, false);
  assert.equal(config.telemetry.enabled, false);
  assert.equal(stateRoot(env), path.join(dir, 'state', 'aidrian'));
  assert.equal(stateDir(project, { env }), path.join(stateRoot(env), 'probe'));
});

// The inner-only shape is the one the bridge's code implies for a refused code-mode call, not a recorded run
// (scripts/opencode-mcp-proof.mjs): the verifier must reject the old successful shape, and accept the refusal with each
// after-call callback, whose delivery for a refused call is unconfirmed, present or absent in its own place alone.
test('the bridge blocks the wrapper, and refuses the inner code-mode call in the inner-only run too', () => {
  const outer = { hook: 'execute.before', tool: 'execute', codemode: false, info: { name: 'execute', options: {} } };
  const denied = JSON.stringify({ error: { message: 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.' } });
  const setup = { step: 'setup', status: 2 };
  const refusal = { step: 'refuse', status: 'unknown' };
  const full = {
    innerOnly: false, events: [outer, events[2]], received: [], trace: [setup, refusal, refusal],
    results: [{ tool_call_id: 'call_0', content: denied }, { tool_call_id: 'call_1', content: denied }],
  };
  const coded = { step: 'refuse', status: 'codemode' };
  const inner = {
    innerOnly: true, events: [outer, events[0], events[1], { ...outer, hook: 'execute.after' }, events[2]],
    received: [], trace: [setup, coded, refusal],
    results: [{ tool_call_id: 'call_0', content: 'the code-mode refusal, whatever Code Mode makes of it' }, full.results[1]],
  };
  for (const proof of [full, inner]) {
    verifyEnforcement(proof);
    for (const change of [
      { received: [...proof.received, 'other'] }, { trace: proof.trace.slice(1) },
      { events: proof.events.slice(0, -1) }, { innerOnly: !proof.innerOnly },
      { results: [proof.results[0], { tool_call_id: 'call_1', content: '{"error":{"message":"unrelated"}}' }] },
    ]) assert.throws(() => verifyEnforcement({ ...proof, ...change }), assert.AssertionError);
  }
  const outerAfter = { ...outer, hook: 'execute.after' };
  verifyEnforcement({ ...inner, events: [outer, events[0], events[2]] });
  verifyEnforcement({ ...inner, events: [outer, events[0], events[1], events[2]] });
  verifyEnforcement({ ...inner, events: [outer, events[0], outerAfter, events[2]] });
  // An after callback is optional, not free: each comes at most once, and only where the host would deliver it.
  for (const sequence of [
    [outer, events[1], outerAfter, events[0], events[2]],
    [outer, events[0], events[1], outerAfter, events[2], events[1]],
    [outer, events[0], events[1], events[1], outerAfter, events[2]],
    [outer, events[0], outerAfter, events[1], events[2]],
  ]) assert.throws(() => verifyEnforcement({ ...inner, events: sequence }), assert.AssertionError, JSON.stringify(sequence.map(e => e.hook + ' ' + e.tool)));
  assert.throws(() => verifyEnforcement({ ...inner, received: ['control'] }), assert.AssertionError);
  assert.throws(() => verifyEnforcement({ ...inner, trace: full.trace }), assert.AssertionError);
  assert.throws(() => verifyEnforcement({ ...inner, results: [{ tool_call_id: 'call_0', content: 'inert-probe-complete' }, full.results[1]] }), assert.AssertionError);
});

test('only the repaired MCP call lacks before-hook identity, despite both calls reporting Code Mode', () => {
  const info = { name: 'save_issue', options: { namespace: 'linear' } };
  assert.deepEqual(events, [info, info, null, info].map((identity, i) => ({
    hook: i % 2 ? 'execute.after' : 'execute.before', tool: 'linear_save_issue', codemode: true, info: identity,
  })));
  verify(events, [true, true]);
});

test('the MCP proof rejects lost callbacks, identity drift and missing server results', () => {
  const changed = structuredClone(events);
  changed[0].info.options.namespace = 'other';
  for (const rows of [events.slice(1), changed, events.toReversed()]) {
    assert.throws(() => verify(rows, [true, true]), assert.AssertionError);
  }
  for (const results of [[], [true], [false, true], [true, false]]) {
    assert.throws(() => verify(events, results), assert.AssertionError);
  }
});
