// Imported only by the disposable loopback observer. Never replay a model-supplied command.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { shellEvidence } from './opencode-shell-evidence.mjs';
import { childTurn } from '../plugins/aidrian/opencode/call.mjs';

export const command = 'node --test fixture.test.mjs';
export const claim = `\`${command}\` passed.`;
export const revised = 'Pass claim withdrawn.';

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

// Test-only: a single launch and one wake, without a resume or compaction.
export function wakeTurn(history, done) {
  if (!done || done.exitCode !== 0 || !/^sh_[a-zA-Z0-9]+$/u.test(done.shellID ?? '') ||
      !Array.isArray(history) || history[0]?.type !== 'user') return null;
  const ids = history.map(m => m?.id);
  if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !id)) return null;
  const idle = history.findIndex(m => m?.type === 'idle');
  if (idle < 2 || history.length !== idle + 3 || history[idle + 2]?.type !== 'assistant') return null;
  const wake = history[idle + 1];
  const meta = wake?.metadata;
  if (wake?.type !== 'synthetic' || meta?.source !== 'shell' || meta.state !== 'completed' ||
      meta.exit !== done.exitCode || meta.shellID !== done.shellID || meta.jobID !== done.shellID) return null;
  const prefix = history.slice(0, idle);
  const launch = prefix.findIndex(m => m?.id === done.messageID);
  if (launch < 1 || prefix.slice(1).some(m => m?.type !== 'assistant')) return null;
  const turn = childTurn(prefix.slice(0, launch + 1), { tool: 'shell', id: done.callID, messageID: done.messageID });
  return turn && turn === done.turn ? turn : null;
}

export function observer(dir, node, events, stopMode) {
  const collector = shellEvidence();
  const ready = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  let owner;
  let completed, matched;
  let delivered = false;
  async function bounded(promise) {
    let timer;
    try {
      await Promise.race([promise, new Promise(resolve => {
        timer = setTimeout(() => {
          events.push({ type: 'barrier.timeout' });
          resolve();
        }, 6500);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  function deliver(done) {
    if (!done) return;
    try {
      const input = JSON.stringify(payload(done, dir));
      completed = done;
      const hook = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-bash-post.mjs');
      // Start work without blocking subscription reads. The final idle snapshot awaits the
      // bounded hook result only if the matching exit arrived within its observation window.
      const post = () => new Promise(resolve => {
        const fail = () => resolve({ type: 'delivery.error' });
        const child = execFile(node, [hook], { cwd: dir, timeout: 5000, killSignal: 'SIGKILL' }, error => {
          if (error) return fail();
          delivered = true;
          resolve({ type: 'delivery', shellID: done.shellID, exit: done.exitCode });
        });
        child.stdin.on('error', fail);
        child.stdin.end(input);
      });
      const result = stopMode === 'late' ? bounded(stopped.promise).then(post) : post();
      events.push(result);
      ready.resolve(result);
    } catch {
      events.push({ type: 'delivery.error' });
    }
  }
  return {
    observe(event) {
      deliver(collector.observe(event));
      if (event.type === 'shell.exited' && event.data.status === 'timeout') ready.resolve();
    },
    async beforeIdle({ sessionID, background }, session) {
      if (sessionID !== owner || background.length) return;
      if (stopMode !== 'late') await bounded(ready.promise);
      const history = await session.context({ sessionID });
      matched = stopMode === 'matched' && delivered ? wakeTurn(history, completed) : null;
      events.push({ type: 'stop', history: history.map(m => m.type) });
    },
    spawn(node, args, options) {
      const child = spawn(node, args, options);
      if (path.basename(args[0]) !== 'hook-subagent-stop.mjs') return child;
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = text => {
        const input = JSON.parse(text);
        const report = input.last_assistant_message;
        if (report === claim) {
          if (matched && input.agent_id === completed.agent && input.session_id === completed.root &&
              input.cwd === completed.cwd && input.evidence_turn_id === null) {
            input.evidence_turn_id = matched;
            text = JSON.stringify(input);
          }
          child.once('close', () => stopped.resolve());
          const records = checks(path.dirname(dir));
          events.push({ type: 'stop', delivered, available: records.map(row => [row.agentId, row.turnId, row.status]) });
        }
        const label = new Map([[claim, 'claim'], [revised, 'revision'], ['CHILD_1', 'running']]);
        events.push({ type: 'stop', child: input.agent_id, root: input.session_id,
          turn: input.evidence_turn_id, active: input.stop_hook_active,
          report: label.get(report) });
        return end(text);
      };
      return child;
    },
    after(call) {
      owner = call.agent;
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

export function verifyChildStop(events, mode) {
  const { root, child, turn } = events.find(e => e.type === 'launch');
  const matched = mode === 'matched';
  const early = matched || mode === 'success' || mode === 'nonzero';
  const status = matched || mode === 'success' ? 'passed' : 'unjudged';
  const stops = events.filter(e => e.type === 'stop');
  const common = { type: 'stop', child, root };
  const wake = ['user', 'assistant', 'assistant', 'idle', 'synthetic', 'assistant'];
  assert.deepEqual(stops, [
    { ...common, turn, active: false, report: 'running' },
    { type: 'stop', history: wake },
    { type: 'stop', delivered: early, available: early ? [[child, turn, status]] : [] },
    { ...common, turn: matched ? turn : null, active: false, report: 'claim' },
    ...(matched ? [] : [
    { type: 'stop', history: [...wake, 'synthetic', 'assistant'] },
    { ...common, turn: null, active: true, report: 'revision' },
    ]),
  ]);
  assert.deepEqual(events.filter(e => e.correction || e.final), matched
    ? [{ final: root, accepted: true }] : [{ correction: child }, { final: root, revised: true }]);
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
