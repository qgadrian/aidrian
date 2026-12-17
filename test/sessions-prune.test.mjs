// `aidrian sessions prune` (lib/sessions-cli.mjs pruneSessions): this project's finished handoff continuations, listed,
// and with --yes stopped by id through the host adapter; and the Bash rule that keeps --yes from every agent call
// (lib/rules/sessions-prune.mjs). Every host is a fake one, or Claude Code's adapter with a run stand-in, so no test
// starts or stops a session.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { check, REASON } from '../plugins/aidrian/lib/rules/sessions-prune.mjs';
import { pruneLines, pruneSessions } from '../plugins/aidrian/lib/sessions-cli.mjs';
import { liftAttended, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';

const MINUTE = 60 * 1000;
const NOW = Date.now();
const ROOT = '/work/app';
const DONE = '189eaf3d-aaaa-4bbb-8ccc-ddddeeeeffff';
const STOPPED = '2a2a2a2a-aaaa-4bbb-8ccc-ddddeeeeffff';
const WORKING = '306d6ea0-6f93-4ac6-abe0-473db3caabb0';
const WAITING = '4b4b4b4b-1111-4222-8333-444455556666';
const ATTEMPT = '42cf8d0a-1111-4222-8333-444455556666';
const OTHER = '5c5c5c5c-1111-4222-8333-444455556666';
const TYPED = '6d6d6d6d-1111-4222-8333-444455556666';
const UNMARKED = '77777777-1111-4222-8333-444455556666';
const PROMPTED = '88888888-1111-4222-8333-444455556666';
const UNREAD = '99999999-1111-4222-8333-444455556666';

function folder(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A prompt entry of Claude Code's transcript: the start prompt at 1, one a person typed at 2 or later (humanPrompt).
const prompt = (index) => ({ type: 'user', isSidechain: false, isMeta: false, entrypoint: 'cli', origin: { kind: 'human' }, turnOrigin: 'human',
  turnPosition: { promptIndex: index }, timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: 'go on' } });

// Marks for every session but UNMARKED, the attended record of TYPED, and Claude Code's transcript of each session of
// ROOT but UNREAD, under the config folder the environment names: the start prompt alone, and a prompt a person typed
// after it for PROMPTED, with no attended record. { env, home }.
function marked(t) {
  const config = folder(t, 'aidrian-prune-claude-');
  const env = { XDG_STATE_HOME: folder(t, 'aidrian-prune-state-'), CLAUDE_CONFIG_DIR: config };
  const home = folder(t, 'aidrian-prune-home-');
  const projects = path.join(config, 'projects', ROOT.replace(/[^A-Za-z0-9]/gu, '-'));
  mkdirSync(projects, { recursive: true });
  for (const session of [DONE, STOPPED, WORKING, WAITING, TYPED, UNMARKED, PROMPTED]) {
    const entries = session === PROMPTED ? [prompt(1), prompt(2)] : [prompt(1)];
    writeFileSync(path.join(projects, `${session}.jsonl`), `${entries.map((each) => JSON.stringify(each)).join('\n')}\n`);
  }
  for (const session of [DONE, STOPPED, WORKING, WAITING, TYPED, PROMPTED, UNREAD]) assert.ok(markUnattended(session, { root: ROOT, env, now: NOW }));
  assert.ok(markUnattended(ATTEMPT, { root: ROOT, env, now: NOW, tags: { project: 'night-run', issue: 'TAX-8' } }));
  assert.ok(markUnattended(OTHER, { root: '/work/other', env, now: NOW }));
  const transcript = path.join(folder(t, 'aidrian-prune-transcript-'), `${TYPED}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date(NOW).toISOString() })}\n`);
  assert.equal(liftAttended(TYPED, transcript, { env, home, now: NOW, isHuman: () => true }), true);
  return { env, home };
}

// Claude Code's `claude agents --json` rows for every case: only DONE and STOPPED may be stopped.
const ROWS = [
  { kind: 'background', id: '189eaf3d', sessionId: DONE, cwd: ROOT, startedAt: NOW - 3 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '2a2a2a2a', sessionId: STOPPED, cwd: ROOT, startedAt: NOW - 60 * MINUTE, state: 'stopped' },
  { kind: 'background', id: '306d6ea0', sessionId: WORKING, cwd: ROOT, startedAt: NOW - 50 * MINUTE, state: 'working', status: 'idle' },
  { kind: 'background', id: '4b4b4b4b', sessionId: WAITING, cwd: ROOT, startedAt: NOW - 40 * MINUTE, state: 'blocked', status: 'idle' },
  { kind: 'background', id: '42cf8d0a', sessionId: ATTEMPT, cwd: '/runs/x', startedAt: NOW - 30 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '5c5c5c5c', sessionId: OTHER, cwd: '/work/other', startedAt: NOW - 20 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '6d6d6d6d', sessionId: TYPED, cwd: ROOT, startedAt: NOW - 10 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '77777777', sessionId: UNMARKED, cwd: ROOT, startedAt: NOW - 5 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'interactive', sessionId: '0badf00d-1234-4567-89ab-cdef01234567', cwd: ROOT, state: 'done', status: 'idle' },
];

// The rows of a session a person typed into with no attended record, and of one whose transcript is not there.
const LATER_ROWS = [
  { kind: 'background', id: '88888888', sessionId: PROMPTED, cwd: ROOT, startedAt: NOW - 4 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '99999999', sessionId: UNREAD, cwd: ROOT, startedAt: NOW - 5 * 60 * MINUTE, state: 'done', status: 'idle' },
];

// Claude Code's adapter, with a `claude` on PATH that never runs and a run stand-in that records each call.
function claudeCode(t, { stops = () => 0, rows = ROWS } = {}) {
  const bin = folder(t, 'aidrian-prune-bin-');
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  const calls = [];
  const run = (program, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'agents') return { status: 0, stdout: JSON.stringify(rows) };
    return { status: stops(args[1]), stdout: '' };
  };
  return { calls, run, PATH: bin, hosts: HOSTS.filter((host) => host.id === 'claude-code') };
}

test('prune lists only this project\'s finished handoff continuations, and stops nothing without --yes', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t);
  const read = pruneSessions({ root: ROOT, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run });
  assert.deepEqual(read.prune.map(({ id, session }) => [id, session]), [['189eaf3d', DONE], ['2a2a2a2a', STOPPED]],
    'never one at work, waiting on a response, a run attempt, another project\'s, one a Human typed into, or one no mark names');
  assert.deepEqual(cc.calls, ['agents --json'], 'one listing, no stop');
  assert.deepEqual(pruneLines(read), [
    'prune 189eaf3d 3h00m handoff continuation in /work/app',
    'prune 2a2a2a2a 1h00m handoff continuation in /work/app',
    '2 finished, to stop: a person runs `aidrian sessions prune --yes` in a terminal, or with the `!` prefix in a session',
  ]);
});

test('prune --yes stops each listed session by its short id through the host, and says which failed', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t, { stops: (id) => (id === '2a2a2a2a' ? 1 : 0) });
  const read = pruneSessions({ root: ROOT, stop: true, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run });
  const stops = cc.calls.filter((call) => call.startsWith('stop '));
  assert.deepEqual(stops.slice(0, 2), ['stop 189eaf3d', 'stop 2a2a2a2a'], 'only the listed sessions, by the id the host listed');
  assert.ok(stops.every((call) => ['stop 189eaf3d', 'stop 2a2a2a2a', `stop ${STOPPED}`].includes(call)), 'no other session is ever named');
  assert.deepEqual(read.prune.map(({ id, stopped }) => [id, stopped]), [['189eaf3d', true], ['2a2a2a2a', false]]);
  const lines = pruneLines(read);
  assert.equal(lines[0], 'stopped 189eaf3d 3h00m handoff continuation in /work/app');
  assert.match(lines[1], /^failed 2a2a2a2a 1h00m handoff continuation in \/work\/app: /u);
  assert.equal(lines.length, 2, 'no line asks for --yes after it ran');
});

test('prune never lists a session a person typed into after its start, or one whose transcript it cannot read', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t, { rows: [...ROWS, ...LATER_ROWS] });
  for (const stop of [false, true]) {
    const read = pruneSessions({ root: ROOT, stop, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run });
    assert.deepEqual(read.prune.map(({ session }) => session), [DONE, STOPPED], 'the transcript\'s typed prompt holds it, with no attended record');
    assert.deepEqual(read.notes.map(({ problem }) => problem), ['it could not tell whether a person typed into 99999999, so it is left out']);
  }
  assert.ok(!cc.calls.some((call) => call === 'stop 88888888' || call === 'stop 99999999'), 'neither is ever stopped');
});

test('prune with no session to stop, a host that cannot stop, and no project root lists none', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t);
  assert.deepEqual(pruneSessions({ root: null, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run }).prune, []);
  assert.deepEqual(pruneLines({ prune: [], notes: [] }), ['none']);
  const fake = { id: 'fake', name: 'Fake', capabilities: { backgroundSessions: { list: () => ({ sessions: [{ id: '189eaf3d', session: DONE, finished: true }] }), typed: () => false } } };
  const read = pruneSessions({ root: ROOT, stop: true, hosts: [fake], env, home, now: NOW });
  assert.deepEqual(read.prune.map(({ id, stopped }) => [id, stopped]), [['189eaf3d', false]], 'a host with no stop stops nothing');
  assert.match(read.prune[0].problem, /says nothing of the background sessions/u);
});

test('no agent runs aidrian sessions prune --yes; the list runs', () => {
  for (const command of [
    'aidrian sessions prune --yes',
    'aidrian sessions prune --json --yes',
    'cd /x && aidrian sessions prune --yes',
    'bash -c "aidrian sessions prune --yes"',
    'echo go | xargs aidrian sessions prune --yes',
    'node plugins/aidrian/lib/cli.mjs sessions prune --yes',
    "watch 'aidrian sessions prune --yes'",
  ]) assert.equal(check(command), REASON, command);
  for (const command of ['aidrian sessions prune', 'aidrian sessions prune --json', 'aidrian sessions idle', 'echo aidrian sessions prune --yes', 'grep -r "sessions prune --yes" docs']) {
    assert.equal(check(command), null, command);
  }
  assert.match(REASON, /! aidrian sessions prune --yes/u);
});

test('the prune guard reads --yes wherever the command accepts it, and refuses what it cannot read', () => {
  for (const command of [
    'aidrian sessions --yes prune',
    'aidrian sessions --json --yes prune',
    'aidrian sessions --yes --json prune',
    'aidrian sessions --json prune --yes',
    'aidrian sessions --yes -- prune',
    'node plugins/aidrian/lib/cli.mjs sessions --yes prune',
    "bash -c 'aidrian sessions --yes prune'",
    "echo 'aidrian sessions --yes prune' | sh",
    "echo 'aidrian sessions --json --yes prune' | bash",
    'echo go | xargs aidrian sessions --yes prune',
    "watch 'aidrian sessions --yes prune'",
    "watch 'aidrian sessions --json --yes prune'",
    'aidrian sessions $FLAG prune',
    'aidrian sessions prune $FLAG',
    'aidrian sessions "$@"',
  ]) assert.equal(check(command), REASON, command);
  for (const command of ['aidrian sessions --json prune', 'aidrian sessions idle --json', 'aidrian sessions --json idle', 'aidrian sessions --yes=true prune', 'aidrian sessions idle --yes', 'aidrian sessions -- prune --yes', 'echo aidrian sessions --yes prune']) {
    assert.equal(check(command), null, command);
  }
});
