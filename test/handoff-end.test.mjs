// `aidrian handoff end` (docs/handoff.md#ending-the-last-hop): the last background hop of a chain, its work done with no
// successor, asks to end itself once its turn ends, and the Stop hook then stops it through the host's own stop command,
// by its own id alone. Every case runs in process: no host command runs, and the host's listing and stop are fixtures.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { endOwnSession, projectStore } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { handoffContinueDenial, handoffEnvDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { noteFrom, noteStarted, takeEnding } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { stopOwnBackground } from '../plugins/aidrian/lib/hosts/claude-code-background.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { END_DELAY } from '../plugins/aidrian/lib/terminal-replace.mjs';
import { liftAttended, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { TEST_HOME } from './fixtures/test-home.mjs';

const { endsTerminal } = await import('../plugins/aidrian/scripts/hook-stop.mjs');
const claudeCode = HOSTS.find((host) => host.id === 'claude-code');
const SESSION = 'abcd1234-0000-4000-8000-000000000001';
const NAMES = { names: { human: 'the Human' } };

function folder(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A project whose store holds SESSION as a session the background route started, with its chain floor and, unless
// `mark` is false, its unattended mark, and the environment of that session on Claude Code.
function lastHop(t, { mark = true, floor = true, tags = null, env: extra = {} } = {}) {
  const dir = folder(t, 'aidrian-handoff-end-');
  mkdirSync(path.join(dir, '.aidrian'));
  // Its own state folder, so the store the command opens with the session's environment is the one the Stop hook opens.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: folder(t, 'aidrian-state-') } }));
  const project = findProject(dir);
  const { config } = loadConfig(project);
  const env = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_SESSION_ATTENDED: '0', XDG_STATE_HOME: folder(t, 'aidrian-xdg-'), ...extra };
  const store = projectStore(project, config, env);
  if (floor) assert.ok(noteFrom(store, SESSION, { slug: 'widget', chain: 2, brief: path.join(dir, '2026-12-17-widget.md'), route: 'background' }));
  if (mark) assert.ok(markUnattended(SESSION, { root: dir, env, tags }));
  const end = () => endOwnSession({ env, cwd: dir, home: TEST_HOME });
  return { dir, project, config, env, store, end };
}

test('the last background hop notes a request to end itself, and its Stop hook stops that session alone', async (t) => {
  const hop = lastHop(t);
  const answer = hop.end();
  assert.equal(answer.exitCode, 0);
  assert.deepEqual(answer.out[0], 'end: once this turn ends');
  assert.deepEqual(answer.err, []);
  // The Stop hook takes the request and starts the helper with this session's own id, never a process.
  const started = [];
  const stopped = await endsTerminal(claudeCode, hop.project, hop.config, { session_id: SESSION }, { env: hop.env, home: TEST_HOME, start: (each) => started.push(each), prompts: null });
  assert.equal(stopped, true);
  assert.deepEqual(started, [{ host: 'claude-code', own: SESSION, session: SESSION, delay: END_DELAY }]);
  assert.equal(takeEnding(hop.store, SESSION), null, 'the request acts once');
  // The helper's step: the host's listing names this session under its short id, and `claude stop` gets that id.
  const calls = [];
  const listing = [
    { id: 'abcd1234', sessionId: SESSION, kind: 'background', state: 'working', status: 'busy', cwd: hop.dir },
    { id: 'ffff0000', sessionId: 'ffff0000-0000-4000-8000-000000000009', kind: 'background', state: 'done', status: 'idle', cwd: hop.dir },
  ];
  const run = (command, args) => {
    calls.push(args);
    return args[0] === 'agents' ? { status: 0, stdout: JSON.stringify(listing) } : { status: 0, stdout: '' };
  };
  assert.equal(stopOwnBackground({ id: started[0].own, session: started[0].session, env: {}, run, resolve: () => '/bin/claude' }), true);
  assert.deepEqual(calls, [['agents', '--json'], ['stop', 'abcd1234']], 'it stops this session by its short id, and no other');
});

test('a session the handoff route did not start in the background, or one a Human attends, stays open and nothing is noted', async (t) => {
  const cases = [
    ['no chain floor of the background route', { floor: false }, /did not start this session in the background/u],
    ['the host says a Human attends it', { env: { CLAUDE_CODE_SESSION_ATTENDED: '1' } }, /a Human attends this session/u],
    ['the host tells no session id', { env: { CLAUDE_CODE_SESSION_ID: '' } }, /no session id/u],
    ['a project run\'s issue session', { tags: { project: 'launch', issue: 'ENG-1' } }, /project run's issue/u],
  ];
  for (const [name, options, reason] of cases) {
    const hop = lastHop(t, options);
    const answer = hop.end();
    assert.equal(answer.exitCode, 0, name);
    assert.equal(answer.out[0], 'end: stays', name);
    assert.match(answer.out[1], reason, name);
    assert.equal(takeEnding(hop.store, SESSION), null, `${name}: no request is noted`);
  }
});

test('a background session the Human typed into, or one that started the next hop, stays open', (t) => {
  const typed = lastHop(t);
  const transcript = path.join(typed.dir, `${SESSION}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString() })}\n`);
  assert.equal(liftAttended(SESSION, transcript, { env: typed.env, home: TEST_HOME, isHuman: () => true }), true);
  const answer = typed.end();
  assert.deepEqual(answer.out, ['end: stays', 'reason: a Human typed into this session since the handoff route started it']);
  assert.equal(takeEnding(typed.store, SESSION), null);

  const handed = lastHop(t);
  assert.ok(noteStarted(handed.store, SESSION, { sha256: 'a'.repeat(64), slug: 'widget', brief: path.join(handed.dir, '2026-12-17-widget.md'), chain: 3, id: 'bb0a9173', session: null, name: null, cwd: handed.dir }));
  assert.match(handed.end().out[1], /already decided how it ends/u);
  assert.equal(takeEnding(handed.store, SESSION), null, 'the gate\'s own decision is never overwritten');
});

test('only the main session runs aidrian handoff end, with the environment its host gave it', () => {
  const call = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, session_id: SESSION, ...extra });
  const denied = handoffContinueDenial(call('aidrian handoff end', { agent_id: 'agent-1' }), NAMES);
  assert.equal(denied?.match, 'runs aidrian handoff end');
  assert.match(denied.reason, /only the main session may run it/u);
  assert.equal(handoffContinueDenial(call('aidrian handoff end'), NAMES), null, 'the main session runs it');
  assert.equal(handoffContinueDenial(call('aidrian handoff check x.md', { agent_id: 'agent-1' }), NAMES), null, 'a subagent may still check a brief');
  // A session id the command line sets would end another session, so no unattended session may set one.
  const moved = handoffEnvDenial(call(`CLAUDE_CODE_SESSION_ID=${SESSION} aidrian handoff end`), NAMES, { unattended: () => true });
  assert.ok(moved, 'an unattended session sets no variable on it');
  assert.equal(handoffEnvDenial(call('aidrian handoff end'), NAMES, { unattended: () => true }), null);
});
