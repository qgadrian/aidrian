// `aidrian sessions prune` (lib/sessions-cli.mjs pruneSessions): this project's finished handoff continuations, listed,
// each with the host's line that stops it for a person to run; the command itself stops nothing. Every host is a fake
// one, or Claude Code's adapter with a run stand-in, so no test starts or stops a session.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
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
const EMPTY = 'aaaaaaaa-1111-4222-8333-444455556666';
const BROKEN = 'bbbbbbbb-1111-4222-8333-444455556666';
const CUT = 'cccccccc-1111-4222-8333-444455556666';

function folder(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A prompt entry of Claude Code's transcript: the start prompt at 1, one a person typed at 2 or later (humanPrompt).
const prompt = (index) => ({ type: 'user', isSidechain: false, isMeta: false, entrypoint: 'cli', origin: { kind: 'human' }, turnOrigin: 'human',
  turnPosition: { promptIndex: index }, timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: 'go on' } });

// Marks for every session but UNMARKED, the attended record of TYPED, and Claude Code's transcript of each session of
// ROOT but UNREAD, under the config folder the environment names: the start prompt alone, a prompt a person typed
// after it for PROMPTED, with no attended record, nothing for EMPTY, a damaged row among whole ones for BROKEN, and a
// last row cut short for CUT. { env, home }.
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
  writeFileSync(path.join(projects, `${EMPTY}.jsonl`), '');
  writeFileSync(path.join(projects, `${BROKEN}.jsonl`), `${JSON.stringify(prompt(1))}\n{"type":"user","origin":{"kind":"hum\n${JSON.stringify({ type: 'assistant' })}\n`);
  writeFileSync(path.join(projects, `${CUT}.jsonl`), `${JSON.stringify(prompt(1))}\n${JSON.stringify(prompt(2)).slice(0, 40)}`);
  for (const session of [DONE, STOPPED, WORKING, WAITING, TYPED, PROMPTED, UNREAD, EMPTY, BROKEN, CUT]) assert.ok(markUnattended(session, { root: ROOT, env, now: NOW }));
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

// The rows of a session a person typed into with no attended record, of one whose transcript is not there, and of the
// ones whose transcript is empty, holds a damaged row, or ends in a row cut short.
const LATER_ROWS = [
  { kind: 'background', id: '88888888', sessionId: PROMPTED, cwd: ROOT, startedAt: NOW - 4 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: '99999999', sessionId: UNREAD, cwd: ROOT, startedAt: NOW - 5 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: 'aaaaaaaa', sessionId: EMPTY, cwd: ROOT, startedAt: NOW - 6 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: 'bbbbbbbb', sessionId: BROKEN, cwd: ROOT, startedAt: NOW - 7 * 60 * MINUTE, state: 'done', status: 'idle' },
  { kind: 'background', id: 'cccccccc', sessionId: CUT, cwd: ROOT, startedAt: NOW - 8 * 60 * MINUTE, state: 'done', status: 'idle' },
];

// Claude Code's adapter, with a `claude` on PATH that never runs and a run stand-in that records each call.
function claudeCode(t, { rows = ROWS } = {}) {
  const bin = folder(t, 'aidrian-prune-bin-');
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  const calls = [];
  const run = (program, args) => {
    calls.push(args.join(' '));
    return args[0] === 'agents' ? { status: 0, stdout: JSON.stringify(rows) } : { status: 1, stdout: '' };
  };
  return { calls, run, PATH: bin, hosts: HOSTS.filter((host) => host.id === 'claude-code') };
}

const HINT = 'a person runs each stop line in a terminal, or with the `!` prefix in a session; this command stops nothing';

test('prune lists only this project\'s finished handoff continuations, each with the line that stops it, and stops nothing', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t);
  const read = pruneSessions({ root: ROOT, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run });
  assert.deepEqual(read.prune.map(({ id, session }) => [id, session]), [['189eaf3d', DONE], ['2a2a2a2a', STOPPED]],
    'never one at work, waiting on a response, a run attempt, another project\'s, one a Human typed into, or one no mark names');
  assert.deepEqual(cc.calls, ['agents --json'], 'one listing, no stop');
  assert.deepEqual(pruneLines(read), [
    'prune 189eaf3d 3h00m handoff continuation in /work/app: `claude stop 189eaf3d` stops it',
    'prune 2a2a2a2a 1h00m handoff continuation in /work/app: `claude stop 2a2a2a2a` stops it',
    HINT,
  ]);
});

test('prune never lists a session a person typed into, or one whose transcript cannot show that no one did', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t, { rows: [...ROWS, ...LATER_ROWS] });
  const read = pruneSessions({ root: ROOT, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run });
  assert.deepEqual(read.prune.map(({ session }) => session), [DONE, STOPPED], 'the transcript\'s typed prompt holds it, with no attended record');
  // Not there, empty, a damaged row, or a last row cut short: none proves no one typed, so each is left out.
  assert.deepEqual(read.notes.map(({ problem }) => problem), ['99999999', 'aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((id) => `it could not tell whether a person typed into ${id}, so it is left out`));
  assert.deepEqual(cc.calls, ['agents --json'], 'no stop, ever');
});

test('prune with no session, a host that gives no stop line, and no project root', (t) => {
  const { env, home } = marked(t);
  const cc = claudeCode(t);
  assert.deepEqual(pruneSessions({ root: null, hosts: cc.hosts, env: { ...env, PATH: cc.PATH }, home, now: NOW, run: cc.run }).prune, []);
  assert.deepEqual(pruneLines({ prune: [], notes: [] }), ['none']);
  const fake = { id: 'fake', name: 'Fake', capabilities: { backgroundSessions: { list: () => ({ sessions: [{ id: '189eaf3d', session: DONE, finished: true }] }), typed: () => false } } };
  const read = pruneSessions({ root: ROOT, hosts: [fake], env, home, now: NOW });
  assert.deepEqual(read.prune.map(({ id, stop }) => [id, stop]), [['189eaf3d', null]]);
  assert.deepEqual(pruneLines(read), ['prune 189eaf3d 0m handoff continuation: Fake gave no stop line it is safe to print', HINT]);
});
