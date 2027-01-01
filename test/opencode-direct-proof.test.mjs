import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { findProject, stateDir, stateRoot } from '../plugins/aidrian/lib/project.mjs';
import { directProject, verifyAmbiguous, verifyCalls, verifyDirect } from '../scripts/opencode-direct-proof.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';

// The setup rows a real bridge setup writes: the probe's own routes, PreToolUse guards and no start, publish no receipt;
// the combined run's plugin install, with session guards and the start, publishes it (test/opencode-setup-rows.mjs).
const rootSetup = await observedSetupRows(2, 'start');
const guardedSetup = await observedSetupRows(6, 'registered');

test('live direct MCP fixtures reproduce both tracker decisions without using ancestor policy or state', () => {
  const routes = JSON.parse(readFileSync(new URL('../plugins/aidrian/opencode/routes.generated.json', import.meta.url)));
  checkGuards(routes, [{ event: 'PreToolUse', script: 'hook-tracker-pre.mjs', fixture: 'tracker' }]);
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'ancestor-')));
  const dir = mkdtempSync(path.join(parent, 'probe-'));
  const outside = path.join(parent, 'ancestor-state');
  mkdirSync(path.join(parent, '.aidrian'));
  writeFileSync(path.join(parent, '.aidrian/config.json'), JSON.stringify({
    version: 1, tracker: { enabled: false }, telemetry: { enabled: true }, state: { dir: outside },
  }));
  assert.equal(stateDir(findProject(dir)), outside);
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...directProject(dir),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const project = findProject(dir);
  const { config, errors } = loadConfig(project);
  assert.deepEqual(errors, []);
  assert.equal(config.telemetry.enabled, false);
  assert.equal(config.tracker.enabled, true);
  assert.equal(stateRoot(env), path.join(dir, 'state', 'aidrian'));
  assert.equal(stateDir(project, { env }), path.join(stateRoot(env), 'probe'));
  const calls = ['refusal', 'control'].map(verdict => {
    const file = new URL(`./fixtures/hosts/opencode/tracker-${verdict}.json`, import.meta.url);
    const { pre } = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(pre.cwd, '<cwd>');
    return { ...pre, cwd: dir };
  });
  verifyCalls(calls, dir);
  const current = calls.map(row => ({ ...row, opencode: { ...row.opencode, version: '2.6.6' } }));
  verifyCalls(current, dir);
  assert.throws(() => verifyCalls(current.with(1, calls[1]), dir));
  const hook = fileURLToPath(new URL('../plugins/aidrian/scripts/hook-tracker-pre.mjs', import.meta.url));
  const [denied, allowed] = calls.map(call => spawnSync(process.execPath, [hook], {
    cwd: dir, env, input: JSON.stringify(call), encoding: 'utf8', timeout: 10000,
  }));
  assert.equal(denied.status, 2, denied.stderr);
  assert.match(denied.stderr, /workspace is "wrong", and tracker\.workspace\.expect is "probe"/u);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(existsSync(outside), false);
});

test('both direct tracker calls must carry the observed dispatch root and its general child', () => {
  const dir = '/probe';
  const root = 'ses_root';
  const child = 'ses_child';
  const calls = ['refusal', 'control'].map(verdict => {
    const file = new URL(`./fixtures/hosts/opencode/tracker-${verdict}.json`, import.meta.url);
    return { ...JSON.parse(readFileSync(file, 'utf8')).pre, cwd: dir, session_id: root, agent_id: child };
  });
  const sessions = [
    { sessionID: root, id: root, tool: 'subagent', agent: 'build' },
    ...calls.map(() => ({ sessionID: child, id: child, parentID: root, tool: 'linear_save_issue', agent: 'general' })),
  ];
  verifyCalls(calls, dir, sessions);
  const resumed = [sessions[0], { ...sessions[0], resume: child }, ...sessions.slice(1)];
  verifyCalls(calls, dir, resumed, '--resumed');
  assert.throws(() => verifyCalls(calls, dir, resumed.with(1, { ...sessions[0], resume: root }), '--resumed'));
  const parent = 'ses_middle';
  const nested = [sessions[0], { sessionID: parent, id: parent, parentID: root, tool: 'subagent', agent: 'general' },
    ...sessions.slice(1).map(row => ({ ...row, parentID: parent }))];
  verifyCalls(calls, dir, nested, '--nested');
  assert.throws(() => verifyCalls(calls, dir, nested.with(2, sessions[1]), '--nested'));
  assert.throws(() => verifyCalls(calls.map(call => ({ ...call, agent_id: parent })), dir, nested, '--nested'));
  assert.throws(() => verifyCalls(calls, dir));
  assert.throws(() => verifyCalls(calls, dir, sessions.slice(1)));
  assert.throws(() => verifyCalls(calls, dir, sessions.with(0, { ...sessions[0], parentID: 'ses_other' })));
  for (const [i, call] of calls.entries()) {
    for (const change of [{ session_id: child }, { agent_id: undefined }, { agent_id: root }, { agent_id: 'ses_other' }]) {
      assert.throws(() => verifyCalls(calls.with(i, { ...call, ...change }), dir, sessions));
    }
    for (const change of [{ parentID: 'ses_other' }, { id: root }, { agent: 'build' }]) {
      assert.throws(() => verifyCalls(calls, dir, sessions.with(i + 1, { ...sessions[i + 1], ...change })));
    }
  }
});

test('direct MCP proof requires native identity, a policy refusal at the model and only the allowed dispatch', () => {
  const script = 'hook-tracker-pre.mjs';
  const message = 'aidrian: this tracker write is refused because workspace is "wrong", and tracker.workspace.expect is "probe".';
  const proof = {
    events: ['wrong', 'probe'].map(workspace => ({
      tool: 'linear_save_issue', name: 'save_issue', namespace: 'linear', codemode: false, workspace,
    })),
    received: ['probe'],
    trace: [...rootSetup, { step: 'run', script, status: 2 },
      { step: 'refuse', status: 'hook' }, { step: 'run', script, status: 0 }],
    results: [{ tool_call_id: 'call_0', content: JSON.stringify({ error: { message } }) },
      { tool_call_id: 'call_1', content: 'inert-probe-complete' }],
  };
  verifyDirect(proof);
  const gate = { step: 'run', script: 'hook-agent-gates.mjs', status: 0 };
  const combined = { ...proof, trace: [
    ...guardedSetup, { step: 'run', script: 'hook-session-start.mjs', status: 0 },
    { step: 'run', script: 'names-reminder.mjs', status: 0 },
    gate, proof.trace[2], proof.trace[3], gate, proof.trace[4],
    { step: 'run', script: 'hook-tracker-post.mjs', status: 0 }, { step: 'run', script: 'hook-stop.mjs', status: 0 },
  ] };
  verifyDirect(combined, true);
  for (const index of [4, 7]) {
    const swap = i => combined.trace.with(i, combined.trace[i + 1]).with(i + 1, combined.trace[i]);
    verifyDirect({ ...combined, trace: swap(index) }, true);
    assert.throws(() => verifyDirect({ ...combined, trace: swap(index + 1) }, true), /^AssertionError.*Session tracker guard trace failed/u);
    const trace = combined.trace.with(index + 1, { step: 'run', script, status: 1 });
    assert.throws(() => verifyDirect({ ...combined, trace }, true), assert.AssertionError);
  }
  assert.throws(() => verifyDirect(proof, true));
  for (const i of combined.trace.keys()) {
    assert.throws(() => verifyDirect({ ...combined, trace: combined.trace.toSpliced(i, 1) }, true));
  }
  const ambiguous = {
    events: [...proof.events, ...['linear_', 'linear__team'].map(namespace => ({
      ...proof.events[1], namespace, tool: `${namespace}_save_issue`,
    })), { ...proof.events[1], tool: 'renamed_save_issue', workspace: 'rename' }],
    trace: [...proof.trace, ...[2, 3, 4].map(() => ({ step: 'refuse', status: 'unknown' }))],
    received: proof.received,
    results: [...proof.results, ...[2, 3, 4].map(i => ({ tool_call_id: `call_${i}`, content: JSON.stringify({
      error: { message: 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.' },
    }) }))],
  };
  verifyAmbiguous(ambiguous);
  for (const key of ['events', 'results', 'trace']) {
    assert.throws(() => verifyAmbiguous({ ...ambiguous, [key]: ambiguous[key].slice(0, -1) }));
  }
  assert.throws(() => verifyAmbiguous({ ...ambiguous, received: ['probe', 'probe'] }));
  for (const change of [
    { received: [] }, { received: ['other', 'probe'] }, { trace: proof.trace.slice(1) },
    { events: proof.events.map(event => ({ ...event, codemode: true })) },
    { events: proof.events.map(event => ({ ...event, namespace: undefined })) },
    { results: [{ tool_call_id: 'call_0', content: '{"error":{"message":"unknown tool"}}' }, proof.results[1]] },
    { results: [proof.results[0], { tool_call_id: 'call_1', content: 'failed' }] },
  ]) {
    assert.throws(() => verifyDirect({ ...proof, ...change }), assert.AssertionError);
    assert.throws(() => verifyDirect({ ...combined, ...change }, true), assert.AssertionError);
  }
});
