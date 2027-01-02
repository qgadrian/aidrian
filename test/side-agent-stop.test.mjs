// A host runs agents of its own beside a session, such as the one that writes a compaction's summary. Claude Code sends
// their stops to the SubagentStop hook under the main session's agent type, and the delivery check once sent 219 of them
// back in a month, each a lesson against an agent that had written nothing: a summary names every file of the session.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { isSideAgentStop } from '../plugins/aidrian/lib/hosts/index.mjs';
import { lessons, pluginInboxPath } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { hookCall } from './hook-call.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'plugins/aidrian/scripts/hook-subagent-stop.mjs');
const fixture = (name) => readFileSync(path.join(ROOT, 'test/fixtures/hosts', name), 'utf8');

function project(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-side-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'repo');
  const subagents = path.join(base, 'sessions/s1/subagents');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(subagents, { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  // A session's transcript, as Claude Code starts it: with an `agent-setting` line only when it runs as an agent.
  const runsAs = (agent) => writeFileSync(path.join(base, 'sessions/s1.jsonl'), [
    { type: 'last-prompt', sessionId: 's1' }, ...(agent ? [{ type: 'agent-setting', agentSetting: agent, sessionId: 's1' }] : []),
  ].map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  runsAs('aidrian:orchestrator');
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = path.join(base, 'state');
  t.after(() => (saved === undefined ? delete process.env.XDG_STATE_HOME : (process.env.XDG_STATE_HOME = saved)));
  const rows = () => {
    try {
      return readFileSync(logPath(projectAt(dir)), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const recorded = JSON.parse(fixture('claude-code/side-agent-stop.json')
    .replaceAll('<sessions>', path.join(base, 'sessions')).replaceAll('<session>', 's1').replaceAll('<cwd>', dir));
  const stop = (input, env = {}) => hookCall(SCRIPT, { input: JSON.stringify(input), cwd: dir, env: { ...process.env, ...env } });
  return { base, dir, subagents, rows, recorded, runsAs, stop, filed: () => lessons(pluginInboxPath()) };
}

test('Claude Code: the stop of an agent the host runs for itself is logged apart, never sent back, and files no lesson', async (t) => {
  const { rows, recorded, runsAs, stop, filed } = project(t);
  const quiet = async (input) => assert.deepEqual(await stop(input, recorded.env), { status: 0, stdout: '', stderr: '' });
  await quiet(recorded.post);
  await quiet(recorded.pre);
  runsAs(null);
  await quiet({ ...recorded.post, agent_type: '' });
  assert.deepEqual(rows().map((row) => [row.event, row.session_id, row.agent_id, row.agent_type]), [
    ['side_stop', 's1', 'a8a80d93277de48f0', 'aidrian:orchestrator'],
    ['side_stop', 's1', 'a83d155ff4e14fffc', 'aidrian:orchestrator'],
    ['side_stop', 's1', 'a8a80d93277de48f0', null],
  ]);
  assert.deepEqual(filed(), []);
});

test('Claude Code: a dispatched agent keeps the delivery check, whichever of its files is there, and so does a host that keeps no transcripts', async (t) => {
  const { base, subagents, rows, recorded, stop, filed } = project(t);
  const input = recorded.post;
  for (const name of [`agent-${input.agent_id}.jsonl`, `agent-${input.agent_id}.meta.json`]) {
    const file = path.join(subagents, name);
    writeFileSync(file, '{}\n');
    assert.equal((await stop(input, recorded.env)).status, 2, name);
    rmSync(file);
  }
  assert.equal((await stop({ ...input, agent_id: 'other' }, recorded.env)).status, 2, 'a transcript named for another agent');
  rmSync(path.join(base, 'sessions/s1.jsonl'));
  assert.equal((await stop(input, recorded.env)).status, 2, 'no transcript of the session either');
  assert.deepEqual(rows().map((row) => [row.event, row.sent_back]), Array(4).fill(['stop', true]));
  assert.deepEqual(filed().map((lesson) => [lesson.key, lesson.seen]), [['sent-back:missing_file:aidrian:orchestrator', 4]]);
});

// A dispatched agent's files can be lost while the session's own transcript stands. Its type still tells it apart.
test('Claude Code: a dispatched agent of another type is checked with both its files lost', async (t) => {
  const { rows, recorded, runsAs, stop } = project(t);
  const type = 'aidrian:backend-developer';
  assert.equal((await stop({ ...recorded.post, agent_type: type }, recorded.env)).status, 2, 'beside a session that runs as an agent');
  runsAs(null);
  for (const agent of [type, 'general-purpose', 'aidrian:orchestrator']) {
    assert.equal((await stop({ ...recorded.post, agent_type: agent }, recorded.env)).status, 2, `${agent}, beside a session with none`);
  }
  assert.deepEqual(rows().map((row) => [row.event, row.sent_back]), Array(4).fill(['stop', true]));
});

// OpenCode's bridge sends no transcript path, and Codex may send a path of a transcript this plugin cannot read: neither
// says the agent is the host's own, so both keep every check.
test('OpenCode and Codex: a child stop with no transcript on disk is still checked', async (t) => {
  const { dir, base, rows, stop } = project(t);
  const opencode = JSON.parse(fixture('opencode/subagent-stop-refusal.json').replaceAll('<cwd>', dir)
    .replaceAll('<turn>', 'msg_1').replaceAll('<missing_report>', 'Wrote out/handoff.json.')).pre;
  const codex = {
    session_id: 's1', turn_id: 'turn-1', transcript_path: path.join(base, 'sessions/s1.jsonl'), cwd: dir, hook_event_name: 'SubagentStop',
    agent_id: 'c1', agent_type: 'aidrian-explorer', agent_transcript_path: path.join(base, 'sessions/s1/subagents/agent-c1.jsonl'),
    stop_hook_active: false, last_assistant_message: 'Wrote out/handoff.json.',
  };
  // Under Claude Code's variables too, as a host started from its shell inherits them.
  for (const [name, input] of Object.entries({ opencode, codex })) {
    const sent = await stop(input, { CLAUDECODE: '1' });
    assert.equal(sent.status, 2, name);
    assert.match(sent.stderr, /out\/handoff\.json/u, name);
  }
  assert.deepEqual(rows().map((row) => [row.event, row.agent_id, row.sent_back_for]), [['stop', 'ses_child', ['missing_file']], ['stop', 'c1', ['missing_file']]]);
});

test('a host with no such check, and one whose check throws, has no side agent', () => {
  const host = (capabilities) => [{ detect: () => true, capabilities }];
  assert.equal(isSideAgentStop({}, { hosts: host({ sideAgentStop: () => true }) }), true);
  assert.equal(isSideAgentStop({}, { hosts: host({ sideAgentStop: () => 'yes' }) }), false);
  assert.equal(isSideAgentStop({}, { hosts: host({ sideAgentStop: () => { throw new Error('unreadable'); } }) }), false);
  assert.equal(isSideAgentStop({}, { hosts: host({}) }), false);
});
