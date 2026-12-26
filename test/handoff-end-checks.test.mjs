// The last hop's end (docs/handoff.md#ending-the-last-hop), checks kept apart from test/handoff-end.test.mjs: the
// program word as written, a request claim the disk refuses, a claim it cannot put back, a Human prompt during the
// helper's wait, a transcript row the host is still writing, a start under way at the helper's last check or after it,
// a claim of a start it cannot read, and the command run from any folder. Every case runs in process: no host command runs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { endOwnSession, lastHopFinal, projectStore } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { CLAIM_AGE, claimStart, dropClaim, keepClaim, noteFrom, noteLastEnding, openStore, takeEnding } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { startHeld } from '../plugins/aidrian/lib/session-start-gate.mjs';
import { END_LINE, END_SAY, lastHopCheck, ranLastHop } from '../plugins/aidrian/lib/terminal-replace.mjs';
import { markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { TEST_HOME } from './fixtures/test-home.mjs';

const claudeCode = HOSTS.find((host) => host.id === 'claude-code');
const SESSION = 'cdef5678-0000-4000-8000-000000000003';
const AIDRIAN = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');

function folder(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A Bash call of the main session and its result, as Claude Code writes them, dated `at`.
const call = (command, output, at) => [
  { type: 'assistant', isSidechain: false, timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }] } },
  { type: 'user', isSidechain: false, timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: output }] } },
];
// A prompt the Human typed into the session, dated `at`.
const typedPrompt = (at) => ({ type: 'user', isSidechain: false, isMeta: false, entrypoint: 'cli', origin: { kind: 'human' }, turnOrigin: 'human', turnPosition: { promptIndex: 2 }, timestamp: new Date(at).toISOString(), message: { content: 'go on' } });
const lines = (entries) => `${entries.map((each) => JSON.stringify(each)).join('\n')}\n`;

test('the last hop\'s end counts only from the call\'s first word as written, never behind a wrapper', (t) => {
  // `/x/env` may be any program, which can print the line with the token it read from the store; the lexer peels it by
  // its base name, so the program it reads is this copy's own. The first word as written is what ran.
  const dir = folder(t, 'aidrian-end-word-');
  const token = 'a'.repeat(32);
  const at = Date.now();
  const counts = (command) => {
    const file = path.join(dir, `${SESSION}.jsonl`);
    writeFileSync(file, lines(call(command, `${END_LINE} (${token})\n${END_SAY}`, at + 1000)));
    return ranLastHop({ file, isHuman: () => false, timeOf: (entry) => claudeCode.entryTime(entry), shellRuns: (each) => claudeCode.shellRuns(each), still: () => true }, at, token);
  };
  for (const command of [`/x/env ${AIDRIAN} handoff end`, `env -C /wt ${AIDRIAN} handoff end`, `/usr/bin/env ${AIDRIAN} handoff end`, `command ${AIDRIAN} handoff end`, `exec ${AIDRIAN} handoff end`]) {
    assert.equal(counts(command), false, command);
  }
  assert.equal(counts(`${AIDRIAN} handoff end`), true, 'the bare call, by its absolute path');
});

test('a request claim the disk refuses holds, as a request that may stand there, and stops nothing', { skip: process.getuid?.() === 0 && `${SKIP_REQUIRES}a non-root user, since root renames in any folder` }, (t) => {
  const store = openStore(folder(t, 'aidrian-end-claim-'), { maxChain: 3 });
  // No request there: nothing to act on, and nothing held.
  let held = 0;
  assert.equal(takeEnding(store, SESSION, { held: () => { held += 1; } }), null);
  assert.equal(held, 0);
  // A request there, in a folder the claim's rename cannot write: held, and the request stays as it was.
  assert.ok(noteLastEnding(store, SESSION)?.token);
  const file = path.join(store.dir, `ending-${SESSION}.json`);
  chmodSync(store.dir, 0o500);
  let check;
  try {
    assert.equal(takeEnding(store, SESSION, { held: () => { held += 1; } }), null);
    // So the helper's last check stops nothing.
    check = lastHopCheck({
      host: claudeCode, session: SESSION, token: 'b'.repeat(32), typed: () => false,
      take: ({ keep, held: hold }) => takeEnding(store, SESSION, { keep, held: hold }),
      startedNext: () => false,
    });
  } finally {
    chmodSync(store.dir, 0o700);
  }
  assert.equal(held, 1);
  assert.equal(check, false);
  assert.ok(existsSync(file));
});

test('the helper\'s last check stops nothing once a Human typed since the request, or when it cannot tell', () => {
  const token = 'c'.repeat(32);
  const ask = (typed) => {
    const taken = [];
    const stops = lastHopCheck({ host: claudeCode, session: SESSION, token, typed, take: () => { taken.push(1); return null; }, startedNext: () => false });
    return { stops, taken: taken.length };
  };
  assert.deepEqual(ask(() => true), { stops: false, taken: 0 }, 'a prompt since the request: nothing taken, nothing stops');
  assert.deepEqual(ask(() => null), { stops: false, taken: 0 }, 'a transcript it cannot read');
  assert.deepEqual(ask(() => false), { stops: true, taken: 1 }, 'none: it stops');
});

// A project whose store holds SESSION as a session the background route started, with its chain floor and unattended
// mark, whose main checkout is the project's folder, and its own transcript where Claude Code keeps it under the
// account home, holding one entry dated now.
function lastHop(t) {
  const dir = folder(t, 'aidrian-end-checks-');
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: folder(t, 'aidrian-state-') } }));
  const project = findProject(dir);
  const { config } = loadConfig(project);
  const env = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_SESSION_ATTENDED: '0', XDG_STATE_HOME: folder(t, 'aidrian-xdg-') };
  delete env.CLAUDE_CONFIG_DIR;
  const projects = path.join(TEST_HOME, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/gu, '-'));
  mkdirSync(projects, { recursive: true });
  const transcript = path.join(projects, `${SESSION}.jsonl`);
  writeFileSync(transcript, lines([{ type: 'user', isSidechain: false, timestamp: new Date().toISOString() }]));
  const store = projectStore(project, config, env);
  assert.ok(noteFrom(store, SESSION, { slug: 'widget', chain: 2, brief: path.join(dir, '2026-12-17-widget.md'), route: 'background' }));
  assert.ok(markUnattended(SESSION, { root: dir, env }));
  return { dir, project, env, store, transcript };
}

test('a Human prompt typed during the helper\'s wait cancels the last hop\'s stop', (t) => {
  const hop = lastHop(t);
  const at = Date.now();
  const final = (extra = {}) => lastHopFinal({ root: hop.project.root, host: claudeCode, session: SESSION, token: 'd'.repeat(32), at, env: hop.env, home: TEST_HOME, ...extra });
  assert.equal(final(), true, 'no prompt since the request: it stops');
  assert.equal(final({ at: undefined }), false, 'no request time: it cannot tell, so it stops nothing');
  appendFileSync(hop.transcript, lines([typedPrompt(at + 1000)]));
  assert.equal(final(), false, 'a prompt since the request: it stops nothing');
});

test('aidrian handoff end reads the session\'s project from its mark, so it runs from any folder', (t) => {
  const hop = lastHop(t);
  const answer = endOwnSession({ env: hop.env, cwd: folder(t, 'aidrian-elsewhere-'), home: TEST_HOME });
  assert.match(answer.out[0] ?? '', /^end: once this turn ends \([0-9a-f]{32}\)$/u, answer.out.join('\n'));
  assert.ok(existsSync(path.join(hop.store.dir, `ending-${SESSION}.json`)), 'the request is noted in the session\'s own store');
});

test('a claim it cannot put back stays under its claimed name, the one copy of that request, and stops nothing', (t) => {
  const store = openStore(folder(t, 'aidrian-end-restore-'), { maxChain: 3 });
  assert.ok(noteLastEnding(store, SESSION)?.token);
  const file = path.join(store.dir, `ending-${SESSION}.json`);
  const bytes = readFileSync(file, 'utf8');
  // A later turn's request, which the helper does not act on, goes back by a link the disk refuses, as when it is full.
  const full = () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
  let held = 0;
  assert.equal(takeEnding(store, SESSION, { keep: () => true, held: () => { held += 1; }, link: full }), null);
  assert.equal(held, 1, 'held, so nothing stops');
  assert.equal(existsSync(file), false, 'the link failed, so nothing is under the request\'s name');
  const claims = readdirSync(store.dir).filter((name) => name.startsWith(`.ending-${SESSION}.json.`));
  assert.equal(claims.length, 1, 'the claim is never deleted');
  assert.equal(readFileSync(path.join(store.dir, claims[0]), 'utf8'), bytes, 'as it was');
});

test('a transcript whose last row the host is still writing stops nothing, and proves no end', (t) => {
  const hop = lastHop(t);
  const at = Date.now();
  const final = () => lastHopFinal({ root: hop.project.root, host: claudeCode, session: SESSION, token: 'e'.repeat(32), at, env: hop.env, home: TEST_HOME });
  // A Human prompt the host has written half of: the row cannot be read, so it may be the prompt.
  appendFileSync(hop.transcript, JSON.stringify(typedPrompt(at + 1000)).slice(0, 60));
  assert.equal(final(), false, 'a row cut short: it stops nothing');
  // A damaged row before complete ones counts the same.
  writeFileSync(hop.transcript, `${lines([{ type: 'user', isSidechain: false, timestamp: new Date(at - 1000).toISOString() }])}{"type":\n${lines([{ type: 'user', isSidechain: false, timestamp: new Date(at + 500).toISOString() }])}`);
  assert.equal(final(), false, 'a damaged row: it stops nothing');
  // The end itself: a call that proves it, then a row cut short, proves nothing.
  const token = 'f'.repeat(32);
  const file = path.join(folder(t, 'aidrian-end-cut-'), `${SESSION}.jsonl`);
  const reader = { file, isHuman: () => false, timeOf: (entry) => claudeCode.entryTime(entry), shellRuns: (each) => claudeCode.shellRuns(each), still: () => true };
  writeFileSync(file, lines(call(`${AIDRIAN} handoff end`, `${END_LINE} (${token})\n${END_SAY}`, at + 1000)));
  assert.equal(ranLastHop(reader, at, token), true, 'whole rows: it counts');
  appendFileSync(file, JSON.stringify(typedPrompt(at + 2000)).slice(0, 60));
  assert.equal(ranLastHop(reader, at, token), false, 'a row cut short after it: it proves nothing');
});

test('a start under way at the helper\'s last check stops nothing, and a start that would begin after it starts nothing', (t) => {
  const hop = lastHop(t);
  const final = () => lastHopFinal({ root: hop.project.root, host: claudeCode, session: SESSION, token: 'a'.repeat(32), at: Date.now(), env: hop.env, home: TEST_HOME });
  const note = path.join(hop.store.dir, `stopping-${SESSION}.json`);
  // A gate of this session claimed its start before the helper's check, so its successor may publish after it.
  const { claimId } = claimStart(hop.store, SESSION);
  assert.match(claimId, /^[a-f0-9]{32}$/u);
  assert.ok(keepClaim(hop.store, SESSION, { claimId, starting: true }));
  assert.equal(final(), false, 'a start under way: it stops nothing');
  assert.equal(existsSync(note), false, 'and it takes its note back, so that start goes on');
  assert.deepEqual(endOwnSession({ env: hop.env, cwd: hop.dir, home: TEST_HOME }).out[0], 'end: stays', 'nor does the command note a request meanwhile');
  // A claim kept after a start whose outcome is unknown: no gate of it writes anything more, so it stops.
  assert.ok(keepClaim(hop.store, SESSION, { claimId }));
  assert.equal(final(), true, 'a kept claim: it stops');
  assert.equal(existsSync(note), true, 'the stop is under way');
  assert.ok(dropClaim(hop.store, SESSION, { claimId }));
  // A gate whose start begins after that check reads the note once it claimed, and starts nothing.
  const starts = [];
  const brief = path.join(hop.dir, '2026-12-17-widget.md');
  const held = startHeld({
    session: SESSION, store: hop.store, root: hop.dir, env: hop.env, now: Date.now(), stop: () => true, ended: () => true,
    floor: { slug: 'widget', chain: 3, brief, route: 'background' },
    record: { sha256: 'b'.repeat(64), slug: 'widget', brief, chain: 3 },
    launch: (hold) => {
      if (!hold({ cwd: hop.dir, known: [] })) return { problem: 'the hold refused' };
      starts.push('started');
      return { id: 'bb0a9173', session: 'bb0a9173-0000-4000-8000-000000000002', name: null, cwd: hop.dir, mode: 'auto' };
    },
  });
  assert.deepEqual(held, { outcome: 'refused', stopping: true });
  assert.deepEqual(starts, [], 'the host started nothing');
  assert.equal(existsSync(path.join(hop.store.dir, `claim-${SESSION}.json`)), false, 'and the claim is gone');
});

test('a claim of a start it cannot read or parse stops nothing, until it is stale', (t) => {
  const hop = lastHop(t);
  const final = () => lastHopFinal({ root: hop.project.root, host: claudeCode, session: SESSION, token: 'b'.repeat(32), at: Date.now(), env: hop.env, home: TEST_HOME });
  const claim = path.join(hop.store.dir, `claim-${SESSION}.json`);
  // Past the few seconds a claim takes to be written, yet within CLAIM_AGE: the host may still be starting the successor.
  const aged = (ms) => utimesSync(claim, new Date(Date.now() - ms), new Date(Date.now() - ms));
  writeFileSync(claim, '{"at":1,"kept":');
  aged(60 * 1000);
  assert.equal(final(), false, 'a garbled claim: it stops nothing');
  assert.equal(endOwnSession({ env: hop.env, cwd: hop.dir, home: TEST_HOME }).out[0], 'end: stays', 'nor does the command note a request');
  if (process.getuid?.() !== 0) {
    writeFileSync(claim, `${JSON.stringify({ at: Date.now(), kept: true })}\n`);
    chmodSync(claim, 0o000);
    aged(60 * 1000);
    assert.equal(final(), false, 'an unreadable claim: it stops nothing');
    chmodSync(claim, 0o600);
  }
  // A garbled claim older than CLAIM_AGE is stale: no start is under way, so it stops.
  writeFileSync(claim, '{"at":1,"kept":');
  aged(CLAIM_AGE + 60 * 1000);
  assert.equal(final(), true, 'a stale garbled claim: it stops');
});
