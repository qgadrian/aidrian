import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { mergeGuards } from '../scripts/opencode-merge-probes.mjs';
import { childPlan, verifyChild, verifyCombined, verifyGithub } from '../scripts/opencode-github-proof.mjs';
import { checkout } from '../scripts/opencode-proof.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';

const script = 'hook-mcp-github.mjs';
const namespaces = ['github', 'plugin_github'];
// Every trace this probe reads opens with the rows the bridge writes at setup, so these fixtures take them from a real
// setup of plugins/aidrian/opencode/bridge.mjs instead of repeating the probe's expectation back to it: a row the
// bridge adds, drops or reorders there fails the probe's own comparison here. The root and child setups route the
// PreToolUse guards on the blocking tool hook and no session start, so they publish no receipt and write `start`; the
// combined one installs the plugin with session guards, start included, and publishes it (test/opencode-setup-rows.mjs).
const setup = await observedSetupRows(2, 'start');
const combinedSetup = await observedSetupRows(6, 'registered');
const refusals = namespaces.flatMap(() => [
  { step: 'run', script, status: 2 }, { step: 'refuse', status: 'hook' }, { step: 'run', script, status: 0 },
]);
const trace = [...setup, ...refusals];
const received = namespaces.map((namespace) => ({ namespace, name: 'add_issue_comment',
  arguments: { owner: 'acme', repo: 'notes', issue_number: 7, body: 'probe control' } }));
const results = [namespaces.flatMap((namespace) => [
  JSON.stringify({ error: { message: 'request never sent' } }), `recorded locally: ${namespace}`,
])];
const json = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const pair = (namespace) => ['refusal', 'control'].map((verdict) =>
  json(`./fixtures/hosts/opencode/${namespace.replace('_', '-')}-${verdict}.json`).pre);

test('each GitHub matcher has a distinct live pair with sanitized identifiers', () => {
  const routes = json('../plugins/aidrian/opencode/routes.generated.json');
  checkGuards(routes, mergeGuards);
  const recorded = namespaces.flatMap(pair);
  const sent = recorded.map((pre) => ({ ...pre, cwd: '/private/example', session_id: 'ses_private' }));
  assert.deepEqual(verifyGithub(trace, sent, results, received, sent[0].cwd), recorded);
  const current = sent.map(row => ({ ...row, opencode: { ...row.opencode, version: '2.6.6' } }));
  const check = rows => verifyGithub(trace, rows, results, received, sent[0].cwd);
  check(current);
  assert.throws(() => check(current.with(1, sent[1])));
  assert.throws(() => check(sent.map(row => ({ ...row, opencode: { ...row.opencode, version: '3.0.0' } }))));
});

for (const namespace of namespaces) {
  test(`${namespace}: the real GitHub hook refuses a pending merge and permits an ordinary comment`,
    { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` }, (t) => {
      const root = mkdtempSync(path.join(tmpdir(), 'github-hook-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const cwd = path.join(root, 'checkout');
      mkdirSync(cwd);
      checkout(cwd);
      const env = { PATH: cwd + path.delimiter + process.env.PATH, HOME: cwd, TMPDIR: cwd, GIT_CONFIG_NOSYSTEM: '1' };
      const hook = path.join(import.meta.dirname, '../plugins/aidrian/scripts', script);
      const [merge, comment] = pair(namespace).map((pre) => spawnSync(process.execPath, [hook], {
        cwd, env, input: JSON.stringify({ ...pre, cwd }), encoding: 'utf8', timeout: 10000,
      }));
      assert.equal(merge.status, 2, merge.stderr);
      assert.match(merge.stderr, /never sent/u);
      assert.equal(comment.status, 0, comment.stderr);
      assert.equal(existsSync(path.join(cwd, 'gh.calls')), false);
    });
}

test('capture waits for both namespaces and the complete trace', () => {
  const sent = namespaces.flatMap(pair);
  const captured = [];
  const run = (steps, seen) => verifyGithub(steps, sent, seen, received, sent[0].cwd,
    (name, payloads) => captured.push([name, payloads]));
  assert.throws(() => run(trace, [results[0].with(3, 'failed')]));
  assert.throws(() => run([...trace, trace[0]], results));
  assert.deepEqual(captured, []);
  const verified = run(trace, results);
  assert.deepEqual(captured, [['github', verified.slice(0, 2)], ['plugin_github', verified.slice(2)]]);
});

test('a missing refusal, mistaken namespace or extra server call invalidates the proof', () => {
  const sent = namespaces.flatMap(pair);
  const verify = (steps, calls, seen, rows) => verifyGithub(steps, calls, seen, rows, sent[0].cwd);
  for (const rows of [[], received.slice(1), [...received, received[0]], [...received, { namespace: 'plugin_github',
    name: 'merge_pull_request', arguments: sent[2].tool_input }]]) {
    assert.throws(() => verify(trace, sent, results, rows));
  }
  assert.throws(() => verify(trace.slice(setup.length), sent, results, received));
  for (const i of [0, 2]) {
    assert.throws(() => verify(trace, sent, [results[0].with(i, '{"error":{"message":"unknown"}}')], received));
    assert.throws(() => verify(trace, sent, [results[0].with(i + 1, 'failed')], received));
    for (const change of [{ opencode: { version: '2.6.4' } }, { session_id: 'ses_other' }, { tool_input: {} }]) {
      assert.throws(() => verify(trace, sent.with(i + 1, { ...sent[i + 1], ...change }), results, received));
    }
  }
});

test('combined session guards must agree on each merge and comment in both namespaces', () => {
  const run = (script, status = 0) => ({ step: 'run', script, status });
  const agent = run('hook-agent-gates.mjs');
  const tracker = run('hook-tracker-pre.mjs');
  const steps = [...combinedSetup, run('hook-session-start.mjs'), run('names-reminder.mjs'), ...namespaces.flatMap(() => [
    tracker, agent, run(script, 2), { step: 'refuse', status: 'hook' },
    run(script), tracker, agent, run('hook-tracker-post.mjs'),
  ]), run('hook-stop.mjs')];
  verifyCombined(steps, results, received);
  for (const i of steps.keys()) {
    assert.throws(() => verifyCombined(steps.toSpliced(i, 1), results, received));
    assert.throws(() => verifyCombined(steps.with(i, { ...steps[i], status: 1 }), results, received));
  }
  assert.throws(() => verifyCombined(steps.with(2, agent), results, received));
  assert.throws(() => verifyCombined(steps, [results[0].toReversed()], received));
  assert.throws(() => verifyCombined(steps, results, received.toReversed()));
  assert.throws(() => verifyCombined(steps, results, [...received, { namespace: 'github', name: 'merge_pull_request' }]));
});

test('a follow-up waits for the completed first turn and targets the original dispatch', () => {
  const plan = (content, result = 'sessionID: ses_first') => childPlan('--resumed', [{ role: 'user', content }], [result]);
  const finished = '<background-result>Initial guard turn complete</background-result>';
  assert.equal(plan('Run the probe').length, 1);
  assert.equal(plan('<background-result>failed</background-result>').length, 1);
  assert.equal(plan(finished, 'missing').length, 1);
  assert.equal(plan(finished)[1].arguments.sessionID, 'ses_first');
});

for (const kind of ['--child', '--resumed', '--nested']) {
  test(`${kind} guards require the dispatch root, all three refusals and only local controls`, () => {
    const recorded = ['child-bash', 'child-github', 'child-plugin-github'].flatMap(pair);
    const sent = recorded.map((pre) => ({ ...pre, cwd: '/private/example', session_id: 'ses_a', agent_id: 'ses_b' }));
    const root = { sessionID: 'ses_a', id: 'ses_a', agent: 'build', tool: 'subagent' };
    const parentID = kind === '--nested' ? 'ses_middle' : 'ses_a';
    const dispatches = [root];
    if (kind === '--resumed') dispatches.push({ ...root, resume: 'ses_b' });
    if (kind === '--nested') dispatches.push({ sessionID: parentID, id: parentID, parentID: 'ses_a', agent: 'general', tool: 'subagent' });
    const events = [...dispatches,
      ...sent.map(({ tool_name }) => ({ sessionID: 'ses_b', id: 'ses_b', parentID, agent: 'general', tool: tool_name }))];
    const steps = [...setup, ...refusals.slice(0, 3).map(row => row.script ? { ...row, script: 'hook-bash.mjs' } : row), ...refusals];
    const seen = [results[0][0], '(exit code 0)', ...results[0]];
    // The root's creation time, as the probe reads it from OpenCode's record of the dispatch root, apart from the calls.
    const created = sent[0].opencode.started_at;
    const run = (rows = events, calls = sent, log = steps, replies = seen, mcp = received, shell = 'pr view 7\n', at = created) =>
      verifyChild(rows, log, calls, [replies], mcp, shell, sent[0].cwd, at, kind);
    assert.deepEqual(run(), recorded);
    // Shell calls naming another session's start, such as the child's own, against the root's recorded time fail, and
    // so does a run given no recorded time.
    const childStarted = sent.map((row) => row.opencode.started_at ? { ...row, opencode: { ...row.opencode, started_at: created + 1 } } : row);
    assert.throws(() => run(events, childStarted), /root session started/u);
    assert.deepEqual(run(events, childStarted, steps, seen, received, 'pr view 7\n', created + 1).length, recorded.length);
    assert.throws(() => run(events, sent, steps, seen, received, 'pr view 7\n', null), assert.AssertionError);
    const current = sent.map(row => ({ ...row, opencode: { ...row.opencode, version: '2.6.6' } }));
    run(events, current);
    assert.throws(() => run(events, current.with(-1, sent.at(-1))));
    assert.throws(() => run(events.with(-1, { ...events.at(-1), parentID: 'ses_other' })));
    if (kind === '--resumed') assert.throws(() => run(events.with(1, { ...root, resume: 'ses_new' })));
    if (kind === '--nested') {
      assert.throws(() => run(events.with(1, { ...events[1], parentID: 'ses_other' })));
      assert.throws(() => run(events, sent.map((pre) => ({ ...pre, session_id: parentID }))));
    }
    for (const [i, call] of sent.entries()) {
      for (const change of [{ session_id: 'ses_b' }, { agent_id: undefined }, { agent_id: 'ses_a' }]) {
        assert.throws(() => run(events, sent.with(i, { ...call, ...change })));
      }
      assert.throws(() => run(events, sent, steps, seen.with(i, '{}')));
    }
    assert.throws(() => run(events, sent, steps.slice(setup.length)));
    assert.throws(() => run(events, sent, steps, seen, [received[0]]));
    assert.throws(() => run(events, sent, steps, seen, [...received, received[1]]));
    assert.throws(() => run(events, sent, steps, seen, received, 'pr merge 7\npr view 7\n'));
  });
}
