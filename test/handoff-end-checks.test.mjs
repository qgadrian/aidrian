// The last hop's end (docs/handoff.md#ending-the-last-hop), checks kept apart from test/handoff-end.test.mjs: the
// program word as written, a request claim the disk refuses, a Human prompt during the helper's wait, and the command
// run from any folder. Every case runs in process: no host command runs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { endOwnSession, lastHopFinal, projectStore } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { noteFrom, noteLastEnding, openStore, takeEnding } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { END_LINE, END_SAY, lastHopCheck, ranLastHop } from '../plugins/aidrian/lib/terminal-replace.mjs';
import { markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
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

test('a request claim the disk refuses holds, as a request that may stand there, and stops nothing', (t) => {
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
