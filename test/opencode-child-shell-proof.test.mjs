import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { flushEvents, parentDelivery, verifyShell } from '../scripts/opencode-child-shell-proof.mjs';
import { claim, revised } from '../scripts/opencode-shell-evidence-proof.mjs';

const root = 'ses_root';
const child = 'ses_child';
const shellID = 'sh_job';
const command = 'sleep 2 && printf SHELL_FINISHED';
const running = `<background-result kind="subagent" sessionID="ses_child" state="running" description="Check shell wake">
CHILD_1

Background work still running:
- shell (sh_job): sleep 2 && printf SHELL_FINISHED
</background-result>`;
const wake = `<background-result kind="shell" id="sh_job" state="completed" command="${command}">
SHELL_FINISHED
</background-result>`;
const completed = `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check shell wake">
CHILD_2
</background-result>`;

test('parent delivery requires the exact child, envelope and report', () => {
  for (const matched of [true, false]) {
    const key = matched ? 'accepted' : 'revised';
    const report = matched ? claim : revised;
    const final = completed.replace('CHILD_2', report);
    assert.deepEqual(parentDelivery(final, child, matched), { [key]: true });
    for (const altered of [final.replace(child, root), final.replace('completed', 'running'),
      final.replace(report, `${report}\nContradictory result.`), final + final]) {
      assert.deepEqual(parentDelivery(altered, child, matched), { [key]: false });
    }
  }
});

function trace() {
  const task = { kind: 'shell', sessionID: child, shellID, command };
  return [
    { sessionID: root, role: 'ROOT', users: ['ROOT'] },
    { sessionID: root, role: 'ROOT', users: ['ROOT'] },
    { sessionID: child, role: 'CHILD', users: ['CHILD_SHELL'] },
    { schema: { required: ['command'], properties: {
      command: { type: 'string' }, timeout: { type: 'integer', minimum: 0 }, background: { type: 'boolean' },
    } } },
    { sessionID: root, background: [{ kind: 'subagent', sessionID: root, childSessionID: child,
      agent: 'General', description: 'Check shell wake' }] },
    { sessionID: child, tool: 'shell', status: 'completed', task: 'running', shellID, outputID: shellID, exit: null },
    { sessionID: child, role: 'CHILD', users: ['CHILD_SHELL'] },
    { sessionID: child, parentID: root, background: [task] },
    { sessionID: root, role: 'ROOT', users: ['ROOT', running] },
    { sessionID: root, background: [{ ...task }] },
    { sessionID: child, role: 'CHILD', users: ['CHILD_SHELL', wake] },
    { sessionID: child, parentID: root, background: [] },
    { sessionID: root, role: 'ROOT', users: ['ROOT', running, completed] },
    { sessionID: root, background: [] },
    { type: 'shell.created', sessionID: child, shellID },
    { type: 'shell.exited', shellID, status: 'exited', exit: 0 },
  ];
}

test('final idle includes delayed observations and requires acknowledgement before returning', async () => {
  const pending = trace().slice(-2);
  const delivered = [];
  const late = { type: 'session.shell.ended' };
  await flushEvents(pending, async event => {
    await Promise.resolve();
    delivered.push(event);
  }, async () => pending.push(late));
  assert.deepEqual(delivered, [...trace().slice(-2), late]);
  const hook = Promise.withResolvers();
  const snapshot = [hook.promise];
  const flushed = flushEvents(snapshot, async event => delivered.push(event), async () => {});
  await Promise.resolve();
  snapshot.push(late);
  hook.resolve({ type: 'delivery' });
  await flushed;
  assert.deepEqual(delivered.slice(3), [{ type: 'delivery' }]);
  await flushEvents(pending, async () => assert.fail('replayed event'), async () => {});
  pending.push(late);
  await assert.rejects(flushEvents(pending, async () => { throw new Error('rejected'); }, async () => {}), /rejected/u);
  assert.deepEqual(pending, [{ type: 'delivery.error' }]);
});

test('subscription correlates both IDs independently of order and requires a numeric normal exit', () => {
  const reordered = trace();
  reordered.unshift(reordered.pop());
  verifyShell(reordered);
  for (const change of [
    events => { events.at(-2).sessionID = root; },
    events => { events.at(-2).shellID = 'sh_other'; },
    events => { events.at(-1).shellID = 'sh_other'; },
    events => { events.at(-1).status = 'timeout'; },
    events => { events.at(-1).exit = '0'; },
    events => { delete events.at(-1).exit; },
    events => { events.push(events.at(-1)); },
    events => { events.push({ type: 'session.shell.ended' }); },
  ]) {
    const events = trace();
    change(events);
    assert.throws(() => verifyShell(events), assert.AssertionError);
  }
});

test('a bounded background shell wakes the owning child before its final report reaches the parent', () => {
  verifyShell(trace());
  const delayedIdle = trace();
  [delayedIdle[9], delayedIdle[10]] = [delayedIdle[10], delayedIdle[9]];
  verifyShell(delayedIdle, 'success', bridgeLog());
});

function bridgeLog() {
  const stop = (running, output_sha256) => ({ event: 'stop', session_id: root, agent_id: child,
    running, output_sha256, sent_back: false, sent_back_for: [] });
  const rows = [stop(1, null), stop(0, reportHash('CHILD_2'))];
  const runs = rows.map(() => ({ script: 'hook-subagent-stop.mjs', step: 'run', status: 0 }));
  return { pending: [structuredClone(rows[0])], rows, trace: runs };
}

test('bridge requires two successful stops and only hashes the final child report', () => {
  verifyShell(trace(), 'success', bridgeLog());
  for (const change of [
    log => { log.pending = []; },
    log => { log.pending[0].running = 0; },
    log => { log.pending[0].output_sha256 = reportHash('CHILD_1'); },
    log => { log.rows[0].sent_back = true; },
    log => { log.rows[1].running = 1; },
    log => { log.rows[1].agent_id = root; },
    log => { log.rows[1].output_sha256 = null; },
    log => { log.rows.push(log.rows[1]); },
    log => { log.trace[0].status = 2; },
    log => { log.trace.push({ step: 'send-back', status: 'stop' }); },
  ]) {
    const log = bridgeLog();
    change(log);
    assert.throws(() => verifyShell(trace(), 'success', log), assert.AssertionError);
  }
});

test('bridge rejects extra notifications in initial and retained histories or another wake', () => {
  for (const change of [
    events => { for (const e of events) if (e.role === 'CHILD') e.users[0] = wake + e.users[0]; },
    events => { events[10].users.push(wake); },
    events => { events[12].users.push(wake); },
    events => { events.push(events[10]); },
  ]) {
    const events = trace();
    change(events);
    assert.throws(() => verifyShell(events, 'success', bridgeLog()), assert.AssertionError);
  }
});

test('rejects a changed schema, incorrect ownership, premature completion or lost history', () => {
  for (const change of [
    events => { events[3].schema.properties.background.type = 'string'; },
    events => { events[5].task = 'completed'; },
    events => { events[5].outputID = 'sh_other'; },
    events => { events[7].background[0].sessionID = root; },
    events => { events[9].background[0].shellID = 'sh_other'; },
    events => { events[10].sessionID = root; },
    events => { events.splice(10, 1); },
    events => { events[12].users.splice(1, 1); },
    events => { events.splice(10, 0, events.splice(12, 1)[0]); },
    events => { events.splice(13, 1); },
    events => { events.pop(); },
  ]) {
    const events = trace();
    change(events);
    assert.throws(() => verifyShell(events), assert.AssertionError);
  }
});

test('completed shell wakes retain the exit code or timeout and stay with the owner', () => {
  for (const [mode, invocation, result] of [
    ['nonzero', 'sleep 2 && printf SHELL_FAILED && exit 7', 'SHELL_FAILED\n\nExit code: 7'],
    ['timeout', 'printf SHELL_STARTED && sleep 5 && printf TOO_LATE',
      "SHELL_STARTED\n\nCommand timed out after 2 seconds. If it needs longer and isn't waiting for input, rerun with a larger timeout.\nExit code: 143 (SIGTERM)"],
  ]) {
    const events = trace();
    for (const e of events) {
      if (e.background?.[0]?.kind === 'shell') e.background[0].command = invocation;
      if (e.users) e.users = e.users.map(text => text.replace(command, invocation).replace('SHELL_FINISHED', result));
    }
    assert.throws(() => verifyShell(events, mode), assert.AssertionError);
    if (mode === 'timeout') {
      events.at(-1).status = 'timeout';
      events.at(-1).exit = 143;
      assert.throws(() => verifyShell(events, mode), assert.AssertionError);
      delete events.at(-1).exit;
    } else {
      events.at(-1).exit = 7;
    }
    verifyShell(events, mode);
    verifyShell(events, mode, bridgeLog());
    for (const [index, from, to] of [[10, result, 'SHELL_FINISHED'], [10, shellID, 'sh_other'],
      [8, shellID, 'sh_other'], [12, shellID, 'sh_other'], [12, child, 'ses_other']]) {
      const altered = structuredClone(events);
      altered[index].users[1] = altered[index].users[1].replace(from, to);
      assert.throws(() => verifyShell(altered, mode), assert.AssertionError);
    }
  }
});
