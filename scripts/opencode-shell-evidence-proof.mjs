// Imported only by the disposable loopback observer. Never replay a model-supplied command.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { shellEvidence } from '../plugins/aidrian/opencode/shell-evidence.mjs';

export const command = 'node --test fixture.test.mjs';

export function payload(done, dir) {
  assert.equal(done.cwd, dir);
  assert.equal(done.command, command);
  assert.ok(Number.isSafeInteger(done.exitCode) && done.exitCode >= 0);
  return {
    hook_event_name: 'PostToolUse', opencode: {}, session_id: done.root, agent_id: done.agent,
    evidence_turn_id: done.turn, cwd: dir, tool_name: 'shell', tool_input: { command },
    tool_response: { metadata: { status: 'completed' }, output: { output: '', exitCode: done.exitCode } },
  };
}

export function observer(dir, node, events) {
  const collector = shellEvidence();
  function deliver(done) {
    if (!done) return;
    try {
      const input = JSON.stringify(payload(done, dir));
      const hook = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-bash-post.mjs');
      // Start work without blocking subscription reads. The final idle snapshot awaits the
      // bounded hook result only if the matching exit arrived within its observation window.
      events.push(new Promise(resolve => {
        const fail = () => resolve({ type: 'delivery.error' });
        const child = execFile(node, [hook], { cwd: dir, timeout: 5000, killSignal: 'SIGKILL' }, error => {
          if (error) return fail();
          resolve({ type: 'delivery', shellID: done.shellID, exit: done.exitCode });
        });
        child.stdin.on('error', fail);
        child.stdin.end(input);
      }));
    } catch {
      events.push({ type: 'delivery.error' });
    }
  }
  return {
    observe: event => deliver(collector.observe(event)),
    after(call) {
      events.push({ type: 'launch', root: call.root, child: call.agent, turn: call.turn, inProject: call.cwd === dir });
      deliver(collector.after(call));
    },
  };
}

export function checks(dir) {
  const records = path.join(dir, 'records');
  const rows = [];
  for (const name of readdirSync(records, { recursive: true })) {
    if (path.basename(name) !== 'checks.jsonl') continue;
    for (const line of readFileSync(path.join(records, name), 'utf8').trim().split('\n')) {
      rows.push({ name, ...JSON.parse(line) });
    }
  }
  return rows;
}

export function verifyEvidence(events, mode, rows) {
  const root = events.find(e => e.role === 'ROOT')?.sessionID;
  const child = events.find(e => e.role === 'CHILD')?.sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const shellID = events.find(e => e.tool)?.shellID;
  assert.match(shellID, /^sh_[a-zA-Z0-9]+$/u);
  const turn = events.find(e => e.type === 'original')?.turn;
  assert.match(turn, /^msg_[a-zA-Z0-9]+$/u);
  const observations = events.filter(e => e.type);
  const exit = mode === 'success' ? 0 : 1;
  const expected = [
    { type: 'original', child, turn },
    { type: 'launch', root, child, turn, inProject: true },
    { type: 'shell.created', sessionID: child, shellID },
  ];
  // The timed-out Node runner also returned 1. Only a normal exit can authorize delivery.
  if (mode === 'timeout') expected.push({ type: 'shell.exited', shellID, status: 'timeout', exit: 1 });
  else expected.push({ type: 'shell.exited', shellID, status: 'exited', exit }, { type: 'delivery', shellID, exit });
  const byType = (a, b) => a.type.localeCompare(b.type);
  assert.deepEqual(observations.sort(byType), expected.sort(byType));
  assert.deepEqual(events.filter(e => e.tool), [
    { sessionID: child, tool: 'shell', status: 'completed', task: 'running', shellID, outputID: shellID, exit: null },
  ]);
  assert.deepEqual(events.at(-1), { sessionID: root, background: [] });
  const status = mode === 'success' ? 'passed' : 'unjudged';
  assert.deepEqual(rows.map(row => [row.name, row.agentId, row.turnId, row.command, row.status, row.pass, row.fail]),
    mode === 'timeout' ? [] : [[`sessions/${root}/checks.jsonl`, child, turn, command, status, null, null]]);
}
