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
    { sessionID: child, role: 'CHILD', users: ['CHILD_SHELL'] },
    { schema: { required: ['command'], properties: {
      command: { type: 'string' }, timeout: { type: 'integer', minimum: 0 }, background: { type: 'boolean' },
    } } },
    { sessionID: root, background: [{ kind: 'subagent', sessionID: root, childSessionID: child,
      agent: 'General', description: 'Check shell wake' }] },
    { sessionID: child, tool: 'shell', status: 'completed', task: 'running', shellID, outputID: shellID, exit: null },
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
    events => { events[2].schema.properties.background.type = 'string'; },
    events => { events[4].task = 'completed'; },
    events => { events[4].outputID = 'sh_other'; },
    events => { events[5].background[0].sessionID = root; },
    events => { events[7].background[0].shellID = 'sh_other'; },
    events => { events[8].sessionID = root; },
    events => { events.splice(8, 1); },
    events => { events[10].users.splice(1, 1); },
    events => { events.splice(8, 0, events.splice(10, 1)[0]); },
    events => { events.pop(); },
  ]) {
    const events = trace();
    change(events);
    assert.throws(() => verifyShell(events), assert.AssertionError);
  }
});
