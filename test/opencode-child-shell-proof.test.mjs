import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyShell } from '../scripts/opencode-child-shell-proof.mjs';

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
  ];
}

test('a bounded background shell wakes the owning child before its final report reaches the parent', () => {
  verifyShell(trace());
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
    verifyShell(events, mode);
    for (const [index, from, to] of [[10, result, 'SHELL_FINISHED'], [10, shellID, 'sh_other'],
      [8, shellID, 'sh_other'], [12, shellID, 'sh_other'], [12, child, 'ses_other']]) {
      const altered = structuredClone(events);
      altered[index].users[1] = altered[index].users[1].replace(from, to);
      assert.throws(() => verifyShell(altered, mode), assert.AssertionError);
    }
  }
});
