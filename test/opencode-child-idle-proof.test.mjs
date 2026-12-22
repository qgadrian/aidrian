import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-subagent-stop.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { candidate, replies, sanitizedStop, verifyBridge, verifyIdle } from '../scripts/opencode-child-idle-proof.mjs';

const root = { sessionID: 'ses_root', send: false };
const child = { sessionID: 'ses_child', parentID: root.sessionID, send: false };
const sent = { ...child, send: true };
const first = { sessionID: child.sessionID, users: ['CHILD_PROBE'] };
const second = { ...first, users: [...first.users, 'IDLE_RECHECK'] };
const result = text => ({ sessionID: root.sessionID, users: [
  `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check idle delivery">
${text}
</background-result>`,
] });
const revised = result('CHILD_REVISED');
const initial = result('CHILD_INITIAL');
const events = [root, sent, child];
const requests = [first, second, revised];

const stop = { event: 'stop', session_id: root.sessionID, agent_id: child.sessionID, agent_type: 'general',
  delivered: 'chat', paths: [], sent_back: false, sent_back_for: [], output_sha256: reportHash('CHILD_REVISED') };
const blocked = { ...stop, delivered: 'missing', paths: ['docs/idle-proof-missing.md'],
  sent_back: true, sent_back_for: ['missing_file'], output_sha256: null };
const correction = { ...first, users: [...first.users, 'Report names `docs/idle-proof-missing.md`, which does not exist.'] };
const turns = [first, correction, revised];

test('the recorded candidate child stops replay a missing file refusal and an independent clean control', async t => {
  const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url)));
  checkGuards(read('../plugins/aidrian/opencode/routes.generated.json'), [candidate]);
  const cwd = mkdtempSync(path.join(tmpdir(), 'child-stop-pair-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(path.join(cwd, '.aidrian'));
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: path.join(cwd, 'records') } }));
  const env = { PATH: process.env.PATH, HOME: cwd, XDG_STATE_HOME: path.join(cwd, 'state') };
  const replay = verdict => {
    const { pre } = read(`fixtures/hosts/opencode/subagent-stop-${verdict}.json`);
    const input = { ...pre, cwd, evidence_turn_id: 'msg_probe', last_assistant_message: replies[pre.last_assistant_message] };
    const refusal = verdict === 'refusal';
    const corrected = { ...input, stop_hook_active: true, evidence_turn_id: null, last_assistant_message: 'CHILD_REVISED' };
    const calls = refusal ? [input, corrected] : [input];
    assert.deepEqual(sanitizedStop(refusal, calls, events, cwd, pre.opencode.version), pre);
    assert.throws(() => sanitizedStop(refusal, calls, events, cwd, '2.12.0'), assert.AssertionError);
    return callHook(handle, input, { cwd, env });
  };
  const denied = await replay('refusal');
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /`docs\/idle-proof-missing\.md`, which does not exist/u);
  const clean = await replay('control');
  assert.equal(clean.status, 0);
  assert.equal(clean.stderr, '');
  mkdirSync(path.join(cwd, 'docs'));
  writeFileSync(path.join(cwd, 'docs/idle-proof-missing.md'), 'Delivered.');
  assert.equal((await replay('refusal')).status, 0, 'the same report passes once its file exists');
});

test('bridge ties the real send-back and clean control to the dispatched child', () => {
  const idleChild = { sessionID: child.sessionID, parentID: root.sessionID };
  const idle = [{ sessionID: root.sessionID }, idleChild, idleChild];
  const dispatch = { event: 'dispatch', session_id: root.sessionID, agent_id: child.sessionID,
    agent_type: 'general', main_thread: true, resumed: false, description: 'Check idle delivery',
    prompt_sha256: reportHash('CHILD_PROBE') };
  const clean = { step: 'run', script: 'hook-subagent-stop.mjs', status: 0 };
  const rootStop = { ...clean, script: 'hook-stop.mjs' };
  const block = { ...clean, status: 2 };
  const send = { step: 'send-back', status: 'stop' };
  const trace = [rootStop, block, send, clean];
  const rows = [dispatch, blocked, stop];
  verifyBridge(true, idle, turns, rows, trace);
  assert.throws(() => verifyBridge(true, idle, turns, [dispatch, { ...blocked, agent_type: 'explorer' }, stop], trace));
  assert.throws(() => verifyBridge(true, idle, turns, [dispatch, blocked, { ...stop, agent_type: undefined }], trace));
  const control = [dispatch, { ...stop, output_sha256: reportHash('CHILD_INITIAL') }];
  verifyBridge(false, idle.slice(0, 2), [first, initial], control, [rootStop, clean]);
  assert.throws(() => verifyBridge(false, idle.slice(0, 2), [first, initial], control, trace));
  for (const bad of [[rootStop, clean], [rootStop, send, block, clean], [...trace, send],
    [rootStop, block, send], [block, send, clean], [rootStop, rootStop, send, clean]]) {
    assert.throws(() => verifyBridge(true, idle, turns, rows, bad));
  }
  for (const bad of [[blocked, stop], [dispatch, ...rows], [{ ...dispatch, agent_id: root.sessionID }, blocked, stop]]) {
    assert.throws(() => verifyBridge(true, idle, turns, bad, trace));
  }
  assert.throws(() => verifyBridge(true, idle, requests, rows, trace));
  assert.throws(() => verifyBridge(true, idle, [first, correction, initial], rows, trace));
});

test('shared hook must identify the child, correct only the missing file and log the delivered report', () => {
  verifyIdle(false, [root, child], [first, initial], [{ ...stop, output_sha256: reportHash('CHILD_INITIAL') }]);
  verifyIdle(true, events, turns, [blocked, stop]);
  assert.throws(() => verifyIdle(true, events, requests, [blocked, stop]));
  for (const rows of [
    [], [blocked, blocked, stop], [blocked, { ...stop, agent_id: root.sessionID }],
    [{ ...blocked, session_id: child.sessionID }, stop], [{ ...blocked, sent_back_for: ['handoff'] }, stop],
    [blocked, { ...stop, output_sha256: reportHash('CHILD_INITIAL') }],
  ]) assert.throws(() => verifyIdle(true, events, turns, rows));
});

test('only the reminded child takes another turn before the parent receives completion', () => {
  verifyIdle(true, events, requests);
  const ordinary = { sessionID: root.sessionID, users: ['Run the probe'] };
  assert.throws(() => verifyIdle(true, events, [first, revised, second, ordinary]),
    /Parent completion must follow the final child request/);
  verifyIdle(false, [root, child], [first, initial]);
  assert.throws(() => verifyIdle(false, [root, child], [first, second, initial]));
  assert.throws(() => verifyIdle(true, [root, sent, sent], requests));
  assert.throws(() => verifyIdle(true, [root, child], requests));
});

test('rejects leaked reminders, stale, missing, duplicate and misdirected completions', () => {
  for (const turns of [
    [...requests, { ...second, sessionID: root.sessionID }],
    [first, second, initial], [first, second], [...requests, revised],
    [first, second, { ...revised, sessionID: 'ses_other' }],
  ]) assert.throws(() => verifyIdle(true, events, turns));
});
