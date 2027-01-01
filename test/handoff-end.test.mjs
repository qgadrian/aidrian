// `aidrian handoff end` (docs/handoff.md#ending-the-last-hop): the last background hop of a chain, its work done with no
// successor, asks to end itself once its turn ends, and the Stop hook then stops it through the host's own stop command,
// by its own id alone. Every case runs in process: no host command runs, and the host's listing and stop are fixtures.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { endOwnSession, lastHopFinal, projectStore, SAFE_TO_CLOSE } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { handoffContinueDenial, handoffEnvDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { ENDING_SKEW, noteEnding, noteFrom, noteLastEnding, noteStarted, openStore, readFollow, takeEnding } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { stopOwnBackground } from '../plugins/aidrian/lib/hosts/claude-code-background.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { END_DELAY, END_LINE, END_SAY, endAfterTurn, endHost, lastHopCheck, ranLastHop, terminalFolder } from '../plugins/aidrian/lib/terminal-replace.mjs';
import { liftAttended, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { TEST_HOME } from './fixtures/test-home.mjs';

const { endsTerminal } = await import('../plugins/aidrian/scripts/hook-stop.mjs');
const claudeCode = HOSTS.find((host) => host.id === 'claude-code');
const SESSION = 'abcd1234-0000-4000-8000-000000000001';
const OPENCODE_SESSION = 'ses_0123456789abcdefABCDEF';
const NAMES = { names: { human: 'the Human' } };
// This copy's own command by its absolute path, the one way the last hop's end counts (terminal-replace.mjs endsAlone).
const AIDRIAN = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');

function folder(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The token a run of `aidrian handoff end` that noted its request printed, in its first line, or null.
const tokenOf = (answer) => /^end: once this turn ends \(([0-9a-f]{32})\)$/u.exec(answer?.out?.[0] ?? '')?.[1] ?? null;
const noted = (answer) => tokenOf(answer) !== null;

// A project whose store holds SESSION as a session the background route started, with its chain floor and, unless
// `mark` is false, its unattended mark, and the environment of that session on Claude Code. Its own transcript is where
// Claude Code keeps it under the account home, unless `own` is false; `end()` keeps the token the command printed.
// With `openCode`, the session is OPENCODE_SESSION on OpenCode, a host that cannot end a session from inside it, and
// every record is filed under that id.
function lastHop(t, { mark = true, floor = true, tags = null, own = true, openCode = false, env: extra = {} } = {}) {
  const dir = folder(t, 'aidrian-handoff-end-');
  mkdirSync(path.join(dir, '.aidrian'));
  // Its own state folder, so the store the command opens with the session's environment is the one the Stop hook opens.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: folder(t, 'aidrian-state-') } }));
  const project = findProject(dir);
  const { config } = loadConfig(project);
  const id = openCode ? OPENCODE_SESSION : SESSION;
  const hostEnv = openCode ? { OPENCODE: '1', OPENCODE_SESSION_ID: id } : { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: id, CLAUDE_CODE_SESSION_ATTENDED: '0' };
  const env = { ...process.env, ...hostEnv, XDG_STATE_HOME: folder(t, 'aidrian-xdg-'), ...extra };
  if (!('CLAUDE_CONFIG_DIR' in extra)) delete env.CLAUDE_CONFIG_DIR;
  if (openCode) for (const name of Object.keys(env)) if (name.startsWith('CLAUDE')) delete env[name];
  if (own) {
    const projects = path.join(TEST_HOME, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/gu, '-'));
    mkdirSync(projects, { recursive: true });
    writeFileSync(path.join(projects, `${id}.jsonl`), `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString() })}\n`);
  }
  const store = projectStore(project, config, env);
  if (floor) assert.ok(noteFrom(store, id, { slug: 'widget', chain: 2, brief: path.join(dir, '2026-12-17-widget.md'), route: 'background' }));
  if (mark) assert.ok(markUnattended(id, { root: dir, env, tags }));
  const hop = { dir, project, config, env, store, session: id, token: null };
  hop.end = () => {
    const answer = endOwnSession({ env, cwd: dir, home: TEST_HOME });
    hop.token = tokenOf(answer) ?? hop.token;
    return answer;
  };
  return hop;
}

// The session's own transcript, as Claude Code writes it, holding one Bash call `command` and its result `output`, by
// by default this copy's own command by its absolute path, and `output`, by
// default what the command printed for `hop`'s request, with its token, written `after` milliseconds after now, made by
// a subagent when `sidechain`; and the reader the Stop hook gets of it (hosts/index.mjs humanPrompts), with Claude
// Code's own `shellRuns`.
const line = (hop) => `${END_LINE} (${hop.token})`;
function transcript(hop, { command = `${AIDRIAN} handoff end`, output = `${line(hop)}\n${END_SAY}`, sidechain = false, after = 1000, error = false } = {}) {
  const file = path.join(hop.dir, `${SESSION}.jsonl`);
  const at = new Date(Date.now() + after).toISOString();
  const entries = [
    { type: 'assistant', isSidechain: sidechain, timestamp: at, message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }] } },
    { type: 'user', isSidechain: sidechain, timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: output, ...(error ? { is_error: true } : {}) }] } },
  ];
  writeFileSync(file, `${entries.map((each) => JSON.stringify(each)).join('\n')}\n`);
  return { file, isHuman: (entry) => claudeCode.humanPrompt(entry), timeOf: (entry) => claudeCode.entryTime(entry), shellRuns: (each) => claudeCode.shellRuns(each), still: () => true };
}

// What the Stop hook of the last hop does with the transcript reader `prompts`: the helper starts it was asked for.
async function stopWith(hop, prompts) {
  const started = [];
  const stopped = await endsTerminal(claudeCode, hop.project, hop.config, { session_id: SESSION }, { env: hop.env, home: TEST_HOME, start: (each) => started.push(each), prompts });
  return { stopped, started };
}

test('the last background hop notes a request to end itself, and its Stop hook stops that session alone', async (t) => {
  const hop = lastHop(t);
  const answer = hop.end();
  assert.equal(answer.exitCode, 0);
  assert.ok(noted(answer), answer.out[0]);
  assert.deepEqual(answer.out, [line(hop), END_SAY], 'the output ranLastHop holds a call to, with the request\'s token');
  assert.deepEqual(answer.err, []);
  // The Stop hook takes the request and starts the helper with this session's own id, never a process, once the
  // session's own transcript shows its main session ran the command.
  const { stopped, started } = await stopWith(hop, transcript(hop));
  assert.equal(stopped, true);
  assert.ok(Number.isFinite(started[0]?.at), 'the helper gets the request\'s time, for its last read of the transcript');
  assert.deepEqual(started, [{ host: 'claude-code', own: SESSION, session: SESSION, last: hop.project.root, token: hop.token, at: started[0].at, delay: END_DELAY }]);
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

test('on a host that cannot end a session from inside it, a finished background last hop ends with the safe-to-close line', (t) => {
  const hop = lastHop(t, { openCode: true });
  const answer = hop.end();
  assert.equal(answer.exitCode, 0);
  assert.deepEqual(answer.out, ['end: stays', 'reason: this host cannot end a session from inside it', SAFE_TO_CLOSE]);
  assert.equal(takeEnding(hop.store, hop.session), null, 'nothing is noted');
  assert.equal(SAFE_TO_CLOSE, 'safe to close: this session\'s work is done; close it if it is still open.');
  // The skill's text for an error names the very same line.
  const skill = readFileSync(path.resolve(import.meta.dirname, '../plugins/aidrian/skills/session-continue/SKILL.md'), 'utf8');
  assert.ok(skill.includes(`\`${SAFE_TO_CLOSE}\``), 'session-continue quotes the line for a command that errs');
  // On a host that can, no reason prints it.
  for (const other of [lastHop(t, { floor: false }), lastHop(t, { env: { CLAUDE_CODE_SESSION_ATTENDED: '1' } }), lastHop(t, { own: false })]) {
    const stays = other.end();
    assert.equal(stays.out[0], 'end: stays');
    assert.equal(stays.out.length, 2, `${stays.out[1]}: only a finished last hop on a host that cannot end it prints the safe-to-close line`);
  }
});

test('on a host that cannot end a session from inside it, a session that is no finished background last hop gets no safe-to-close line', (t) => {
  const ordinary = () => lastHop(t, { openCode: true, floor: false, mark: false });
  const typed = () => {
    const hop = lastHop(t, { openCode: true });
    const transcript = path.join(hop.dir, `${hop.session}.jsonl`);
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString() })}\n`);
    assert.equal(liftAttended(hop.session, transcript, { env: hop.env, home: TEST_HOME, isHuman: () => true }), true);
    return hop;
  };
  const handed = () => {
    const hop = lastHop(t, { openCode: true });
    assert.ok(noteStarted(hop.store, hop.session, { sha256: 'a'.repeat(64), slug: 'widget', brief: path.join(hop.dir, '2026-12-17-widget.md'), chain: 3, id: 'bb0a9173', session: null, name: null, cwd: hop.dir }));
    return hop;
  };
  const cases = [
    ['an ordinary session, with no chain floor and no mark', ordinary],
    ['a session the background route did not start, though marked', () => lastHop(t, { openCode: true, floor: false })],
    ['a session a Human typed into', typed],
    ['a session that started its successor', handed],
    ['a project run\'s issue session', () => lastHop(t, { openCode: true, tags: { project: 'launch', issue: 'ENG-1' } })],
  ];
  for (const [name, make] of cases) {
    const hop = make();
    const answer = hop.end();
    assert.equal(answer.exitCode, 0, name);
    assert.deepEqual(answer.out, ['end: stays', 'reason: this host cannot end a session from inside it'], name);
    assert.deepEqual(answer.err, [], name);
    assert.equal(takeEnding(hop.store, hop.session), null, `${name}: nothing is noted`);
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

test('a request to end the last hop ends nothing unless the main session\'s own transcript shows it ran the command', async (t) => {
  const cases = [
    ['no transcript reader', null],
    ['a subagent\'s call', (hop) => transcript(hop, { sidechain: true })],
    ['a script the lexer cannot read', (hop) => transcript(hop, { command: 'bash ./finish.sh' })],
    ['a command word built by an expansion', (hop) => transcript(hop, { command: '$AIDRIAN handoff end' })],
    ['another action', (hop) => transcript(hop, { command: `${AIDRIAN} handoff check --prior end x.md` })],
    ['a call that was told it stays', (hop) => transcript(hop, { output: 'end: stays\nreason: x' })],
    ['a call that failed', (hop) => transcript(hop, { error: true })],
    ['a call before the request', (hop) => transcript(hop, { after: -60 * 1000 })],
  ];
  for (const [name, reader] of cases) {
    const hop = lastHop(t);
    assert.ok(noted(hop.end()), name);
    const { stopped, started } = await stopWith(hop, reader === null ? null : reader(hop));
    assert.equal(stopped, false, name);
    assert.deepEqual(started, [], `${name}: nothing stops`);
    assert.equal(takeEnding(hop.store, SESSION), null, `${name}: the request is spent`);
  }
  // The main session's own call, by this copy's own command, alone on its line.
  const hop = lastHop(t);
  hop.end();
  const { stopped } = await stopWith(hop, transcript(hop));
  assert.equal(stopped, true);
});

test('the last hop\'s end counts only when run as this copy\'s own command, by its absolute path', (t) => {
  // Another executable named aidrian, a bare aidrian whose PATH the transcript does not record, a relative path, or a
  // runner with a script is no proof that this plugin's command printed the line: each ends nothing.
  const hop = lastHop(t);
  assert.ok(noted(hop.end()));
  const at = Date.now() - 60 * 1000;
  const counts = (command) => ranLastHop(transcript(hop, { command }), at, hop.token);
  const elsewhere = path.join(folder(t, 'aidrian-other-bin-'), 'aidrian');
  writeFileSync(elsewhere, '#!/bin/sh\necho "end: once this turn ends"\n');
  chmodSync(elsewhere, 0o755);
  const cli = path.resolve(import.meta.dirname, '../plugins/aidrian/lib/cli.mjs');
  for (const command of [`${elsewhere} handoff end`, 'node /x/cli.mjs handoff end', `node ${cli} handoff end`, './aidrian handoff end', 'aidrian handoff end', `bun ${AIDRIAN} handoff end`]) {
    assert.equal(counts(command), false, command);
  }
  // This copy's own command, by its absolute path, or by a link whose real path is that command, counts.
  const linked = path.join(folder(t, 'aidrian-link-bin-'), 'aidrian');
  symlinkSync(AIDRIAN, linked);
  for (const command of [`${AIDRIAN} handoff end`, `'${AIDRIAN}' handoff end`, `${linked} handoff end`]) {
    assert.equal(counts(command), true, command);
  }
});

test('only a lone call whose whole output is the command\'s own success authorizes the last hop\'s stop', async (t) => {
  // A line with more than one command may skip the end and print the success line from another command, and a variable
  // set for it may point it at another session: neither proves the main session's own end ran and noted this request.
  const hop = lastHop(t);
  assert.ok(noted(hop.end()));
  const at = Date.now() - 60 * 1000;
  const skipped = 'false && aidrian handoff end; echo \'end: once this turn ends\'';
  const prefixed = 'FOO=1 aidrian handoff end';
  const commands = [
    skipped,
    'git status && aidrian handoff end',
    'aidrian handoff end | cat',
    'aidrian handoff end; true',
    prefixed,
    'aidrian handoff end $(echo)',
    'bash -c \'aidrian handoff end\'',
    'env -C /tmp aidrian handoff end',
    '! aidrian handoff end',
  ];
  for (const command of commands.map((each) => each.replaceAll('aidrian handoff', `${AIDRIAN} handoff`))) {
    assert.equal(ranLastHop(transcript(hop, { command }), at, hop.token), false, command);
  }
  // The success line among other output, or with another line after it, is no proof either.
  const repeated = (each) => `${line(each)}\n${END_SAY}\n${line(each)}`;
  for (const render of [(each) => `noise\n${line(each)}\n${END_SAY}`, repeated, (each) => `${line(each)} and more`]) {
    const output = render(hop);
    assert.equal(ranLastHop(transcript(hop, { output }), at, hop.token), false, output);
  }
  // The command's own output, whole or its first line alone, is.
  const padded = (each) => `  ${line(each)}  `;
  for (const render of [(each) => `${line(each)}\n${END_SAY}\n`, padded]) {
    const output = render(hop);
    assert.equal(ranLastHop(transcript(hop, { output }), at, hop.token), true, output);
  }

  // Stop consumes the request, so each subsequent witness needs a new token.
  for (const example of [skipped, prefixed]) {
    if (example === prefixed) assert.ok(noted(hop.end()));
    const command = example.replaceAll('aidrian handoff', `${AIDRIAN} handoff`);
    const { stopped, started } = await stopWith(hop, transcript(hop, { command }));
    assert.equal(stopped, false, command);
    assert.deepEqual(started, [], `${command}: nothing stops`);
  }
  assert.ok(noted(hop.end()));
  const refused = await stopWith(hop, transcript(hop, { output: repeated(hop) }));
  assert.equal(refused.stopped, false);
  assert.deepEqual(refused.started, []);

  assert.ok(noted(hop.end()));
  const { stopped, started } = await stopWith(hop, transcript(hop, { output: padded(hop) }));
  assert.equal(stopped, true);
  assert.ok(Number.isFinite(started[0]?.at));
  assert.deepEqual(started, [{ host: 'claude-code', own: SESSION, session: SESSION, last: hop.project.root, token: hop.token, at: started[0].at, delay: END_DELAY }]);
});

test('Claude Code\'s shellRuns reads the main session\'s Bash calls with their results, never a subagent\'s', () => {
  const call = (id, command, sidechain) => ({ type: 'assistant', isSidechain: sidechain, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const result = (id, sidechain, content) => ({ type: 'user', isSidechain: sidechain, timestamp: '2026-12-17T10:00:00.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  const runs = claudeCode.shellRuns([
    call('a', 'aidrian handoff end', false), result('a', false, [{ type: 'text', text: END_LINE }]),
    call('b', 'aidrian handoff end', true), result('b', true, END_LINE),
    call('c', 'echo', false),
    { type: 'assistant', isSidechain: false, message: { content: [{ type: 'tool_use', id: 'd', name: 'Read', input: { file_path: '/x' } }] } }, result('d', false, END_LINE),
  ]);
  assert.deepEqual(runs, [{ command: 'aidrian handoff end', ok: true, output: END_LINE, at: Date.parse('2026-12-17T10:00:00.000Z') }]);
});

test('a driver that started a project run\'s issue started no successor: as the last hop, it still ends', (t) => {
  const hop = lastHop(t);
  assert.ok(noteStarted(hop.store, SESSION, { sha256: null, slug: 'widget', brief: null, chain: 2, project: { run: 'launch', issue: 'ENG-1', attempt: 1 }, id: 'bb0a9173', session: null, name: null, cwd: hop.dir }));
  assert.ok(noted(hop.end()));
  assert.equal(takeEnding(hop.store, SESSION)?.last, true);
});

test('a successor\'s request to end always wins over the last hop\'s, whichever is noted first', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const gate = (store) => noteEnding(store, SESSION, { own: SESSION, shell: null, id: SUCCESSOR, next: SUCCESSOR });
  // The gate notes its request after the command read no start record and before it writes: the command leaves it.
  const late = lastHop(t);
  assert.ok(gate(late.store));
  assert.deepEqual(late.end().out, ['end: stays', 'reason: a request to end this session is there already, and this command never replaces one: the session ends as that request says, and once a stop has taken it, this command may run again']);
  assert.equal(takeEnding(late.store, SESSION)?.id, SUCCESSOR, 'the successor\'s request stands');
  // The command writes first: the gate's request replaces it.
  const early = lastHop(t);
  assert.match(noteLastEnding(early.store, SESSION)?.token ?? '', /^[0-9a-f]{32}$/u);
  assert.ok(gate(early.store));
  const taken = takeEnding(early.store, SESSION);
  assert.equal(taken?.id, SUCCESSOR);
  assert.equal(taken.last, undefined);
  // A second run of the command keeps its own request, and prints its token again.
  const twice = lastHop(t);
  const first = noteLastEnding(twice.store, SESSION)?.token;
  assert.match(first ?? '', /^[0-9a-f]{32}$/u);
  assert.equal(noteLastEnding(twice.store, SESSION)?.token, first);
});

test('the command never removes a request it did not write, even one that lapsed', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const hop = lastHop(t);
  const file = noteEnding(hop.store, SESSION, { own: SESSION, shell: null, id: SUCCESSOR, next: SUCCESSOR });
  const before = readFileSync(file, 'utf8');
  // Read a day and more later, the gate's request has lapsed: the command still leaves it, since a successor may be
  // writing a fresh one at that moment, and says the session stays.
  assert.equal(noteLastEnding(hop.store, SESSION, { now: Date.now() + 2 * 24 * 60 * 60 * 1000 }), 'held');
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is the gate\'s, untouched');
});

test('the Stop hook acts on the request it claimed, and a request written after its claim stays for the next stop', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const gate = (store) => noteEnding(store, SESSION, { own: SESSION, shell: null, id: SUCCESSOR, next: SUCCESSOR });
  // The successor's gate writes while the Stop hook takes the last hop's request: the hook acts on the last hop's alone,
  // and the successor's request is still there afterwards.
  const during = lastHop(t);
  assert.ok(noteLastEnding(during.store, SESSION)?.token);
  let wrote = 0;
  const taken = takeEnding(during.store, SESSION, { claimed: () => {
    wrote += 1;
    assert.ok(gate(during.store));
  } });
  assert.equal(wrote, 1, 'the gate wrote while the hook took the request');
  assert.equal(taken?.last, true, 'the hook acts on the request it claimed');
  assert.equal(takeEnding(during.store, SESSION)?.id, SUCCESSOR, 'the successor\'s request was never erased');
  // The successor's gate writes before the Stop hook takes it: the hook acts on the successor's, as the successor's.
  const before = lastHop(t);
  assert.ok(noteLastEnding(before.store, SESSION)?.token);
  assert.ok(gate(before.store));
  const theirs = takeEnding(before.store, SESSION);
  assert.equal(theirs?.id, SUCCESSOR);
  assert.equal(theirs.last, undefined, 'never read as the last hop\'s');
  assert.equal(takeEnding(before.store, SESSION), null, 'it acts once');
});

// The Stop hook's step for the last hop, with `claimed` run between its claim of the request and its read, as a
// successor's gate that writes at that moment does.
function stepWith(hop, claimed) {
  const started = [];
  const follows = [];
  let once = claimed;
  const ended = endAfterTurn({
    host: claudeCode, session: SESSION, env: hop.env, project: hop.project.root,
    take: () => takeEnding(hop.store, SESSION, { claimed: () => { const write = once; once = () => {}; write(); } }),
    // The request the hook took is the last hop's own, whose token the helper gets.
    unattended: () => true, background: () => true, ranLast: () => true,
    run: PS,
    follow: (each) => follows.push(each), start: (each) => started.push(each),
  });
  return { ended, started, follows };
}

// The last hop's own request, noted as the command notes it, its token kept as the token the Stop hook hands the helper.
function noteOwn(hop, options) {
  hop.token = noteLastEnding(hop.store, SESSION, options)?.token ?? null;
  return hop.token;
}

// ps shows shell 4242 as the parent of the session's claude client.
const PS = (command, args) => (command === '/bin/ps' && args[0] === '-A' ? { status: 0, stdout: '1 0 launchd\n4242 900 -zsh\n5000 4242 claude\n' } : { status: 1, stdout: '' });
// The detached helper's last check for the last hop, right before it stops the session (handoff-continue.mjs lastHopFinal),
// with a request time after the entry of the session's own transcript, which no Human prompt follows.
const finalOf = (hop, extra = {}) => lastHopFinal({ root: hop.project.root, host: claudeCode, session: SESSION, token: hop.token, at: Date.now(), env: hop.env, home: TEST_HOME, run: PS, ...extra });

test('a successor that publishes after the Stop hook took the last hop\'s request still wins, by the helper\'s check right before the stop', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const hop = lastHop(t);
  // With no successor, the helper stops the session as the last hop.
  assert.ok(noteOwn(hop));
  assert.equal(stepWith(hop, () => {}).ended, true);
  assert.equal(finalOf(hop), true);
  // The successor's gate writes its request, with the shell whose terminal follows, after the hook claimed the last
  // hop's: the hook starts the helper as the last hop's, and the helper, right before the stop, takes the successor's
  // request and acts on it, so the terminal switches to the successor.
  assert.ok(noteOwn(hop));
  const step = stepWith(hop, () => assert.ok(noteEnding(hop.store, SESSION, { own: SESSION, shell: 4242, id: 'bb0a9173', next: SUCCESSOR })));
  assert.equal(step.ended, true);
  assert.deepEqual(step.started, [{ host: 'claude-code', own: SESSION, session: SESSION, last: hop.project.root, token: hop.token, at: step.started[0]?.at, delay: END_DELAY }]);
  assert.deepEqual(step.follows, [], 'the hook acted on the last hop\'s request alone');
  assert.equal(finalOf(hop), true, 'the session still stops, as the successor\'s gate asked');
  assert.match(readFileSync(path.join(terminalFolder(hop.env), '4242'), 'utf8'), /^bb0a9173 \d+\n$/u, 'the switch record names the successor');
  assert.equal(readFollow(hop.store, SUCCESSOR)?.shell, 4242, 'the terminal follows the successor');
  assert.equal(takeEnding(hop.store, SESSION), null, 'the successor\'s request is spent, acted on once');
  // A successor whose start record lands after the hook's step, with no request yet: its gate decides how this session
  // ends, so the helper stops nothing.
  assert.ok(noteOwn(hop));
  assert.equal(stepWith(hop, () => {}).ended, true);
  assert.ok(noteStarted(hop.store, SESSION, { sha256: 'a'.repeat(64), slug: 'widget', brief: path.join(hop.dir, '2026-12-17-widget.md'), chain: 3, id: 'bb0a9173', session: null, name: null, cwd: hop.dir }));
  assert.equal(finalOf(hop), false);
  // A folder that holds no project stops nothing.
  assert.equal(finalOf(hop, { root: folder(t, 'aidrian-no-project-') }), false);
});

test('the helper runs its last check after the wait and right before the host\'s stop, and stops nothing the check refuses', async () => {
  const calls = [];
  const fake = { id: 'fake', capabilities: { handoffContinue: { replaceTerminal: { attended: () => false, endOwn: ({ id }) => calls.push(['stop', id]) > 0 } } } };
  const cases = [['yes', async () => true, true], ['no', async () => false, false], ['throws', async () => { throw new Error('x'); }, false]];
  for (const [name, answer, stops] of cases) {
    calls.length = 0;
    const final = async () => {
      calls.push(['final']);
      return answer();
    };
    const ended = await endHost({ host: 'fake', own: 'abcd1234', session: SESSION, delay: 5, hosts: [fake], wait: async () => calls.push(['wait']), final });
    assert.equal(ended, stops, name);
    assert.deepEqual(calls, stops ? [['wait'], ['final'], ['stop', 'abcd1234']] : [['wait'], ['final']], name);
  }
});

test('the stop needs the token of the very request it took, so another program\'s line proves nothing', async (t) => {
  // An executable that prints the success line cannot know the token unless it read the request in the store. Each
  // stop takes the request, so the next run of the command notes a fresh one, with a fresh token.
  const other = 'f'.repeat(32);
  const hop = lastHop(t);
  for (const output of [`${END_LINE} (${other})\n${END_SAY}`, `${END_LINE}\n${END_SAY}`]) {
    assert.ok(noted(hop.end()));
    assert.notEqual(hop.token, other);
    const { stopped, started } = await stopWith(hop, transcript(hop, { output }));
    assert.equal(stopped, false, output);
    assert.deepEqual(started, [], `${output}: nothing stops`);
  }
  hop.end();
  const { stopped } = await stopWith(hop, transcript(hop));
  assert.equal(stopped, true, 'the token the command printed for this request');
});

test('a session whose transcript the Stop hook cannot trust stays open, and nothing is noted', (t) => {
  // No transcript the host can find stays open.
  const hop = lastHop(t, { own: false });
  assert.equal(hop.end().out[0], 'end: stays');
  assert.equal(takeEnding(hop.store, SESSION), null);
  // Under a config folder of its own, the transcript is where the session could write it, so the Stop hook would never
  // confirm the end: the command says so now instead of promising a stop.
  const config = folder(t, 'aidrian-claude-config-');
  const projects = path.join(config, 'projects', hop.dir.replace(/[^A-Za-z0-9]/gu, '-'));
  mkdirSync(projects, { recursive: true });
  writeFileSync(path.join(projects, `${SESSION}.jsonl`), '{}\n');
  const answer = endOwnSession({ env: { ...hop.env, CLAUDE_CONFIG_DIR: config }, cwd: hop.dir, home: TEST_HOME });
  assert.equal(answer.exitCode, 0);
  assert.equal(answer.out[0], 'end: stays');
  assert.match(answer.out[1], /transcript/u);
  assert.equal(takeEnding(hop.store, SESSION), null, 'no request is noted');
});

test('a request made with the option separator reaches the stop', async (t) => {
  for (const command of [`${AIDRIAN} handoff -- end`, `${AIDRIAN} handoff end --`]) {
    const hop = lastHop(t);
    assert.ok(noted(hop.end()), command);
    const { stopped, started } = await stopWith(hop, transcript(hop, { command }));
    assert.equal(stopped, true, command);
    assert.deepEqual(started, [{ host: 'claude-code', own: SESSION, session: SESSION, last: hop.project.root, token: hop.token, at: started[0]?.at, delay: END_DELAY }], command);
  }
});

test('a literal end word in another handoff action is no end, while an unreadable one still is', () => {
  const call = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, session_id: SESSION, ...extra });
  const sub = { agent_id: 'agent-1' };
  assert.equal(handoffContinueDenial(call('aidrian handoff check --prior end new.md', sub), NAMES), null);
  assert.equal(handoffContinueDenial(call('aidrian handoff check new.md --prior end', sub), NAMES), null);
  assert.equal(handoffEnvDenial(call('FOO=1 aidrian handoff check --prior end new.md'), NAMES, { unattended: () => true }), null);
  for (const command of ['aidrian handoff --prior x.md end', 'aidrian handoff -- end', 'aidrian handoff $ACTION', 'bash run.sh handoff end', '$AIDRIAN handoff check --prior end x.md']) {
    assert.ok(handoffContinueDenial(call(command, sub), NAMES), command);
  }
});

test('a request a gate wrote the moment before the take is read by a clock taken after the claim, and never discarded', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const at = Date.now();
  // The successor's gate, its file and its time `ahead` milliseconds after the reader's clock.
  const gate = (hop, ahead) => {
    const file = noteEnding(hop.store, SESSION, { own: SESSION, shell: null, id: SUCCESSOR, next: SUCCESSOR }, { now: at + ahead });
    utimesSync(file, new Date(at + ahead), new Date(at + ahead));
    return file;
  };
  // The clock is read after the claim, never before it.
  // Each take consumes the request it acts on, so the next case writes a fresh one in the same store.
  const hop = { store: openStore(folder(t, 'aidrian-store-'), { maxChain: 3 }) };
  const order = [];
  gate(hop, 0);
  assert.equal(takeEnding(hop.store, SESSION, { claimed: () => order.push('claim'), clock: () => order.push('clock') && at })?.id, SUCCESSOR);
  assert.deepEqual(order, ['claim', 'clock']);
  // Written a moment after the clock was read, within ENDING_SKEW: acted on.
  gate(hop, 2000);
  assert.ok(ENDING_SKEW >= 2000);
  assert.equal(takeEnding(hop.store, SESSION, { clock: () => at })?.id, SUCCESSOR, 'acted on, never dated as future');
  // Dated further ahead than that: never acted on, and never deleted either, so a successor's request is not lost.
  const file = gate(hop, ENDING_SKEW + 60 * 1000);
  const bytes = readFileSync(file, 'utf8');
  let held = 0;
  assert.equal(takeEnding(hop.store, SESSION, { clock: () => at, held: () => { held += 1; } }), null);
  assert.equal(held, 1);
  assert.equal(readFileSync(file, 'utf8'), bytes, 'put back under its own name, as it was');
});

test('the helper\'s last check reads the clock after it reopens the store, so a successor\'s fresh request still switches the terminal', (t) => {
  const SUCCESSOR = 'bb0a9173-0000-4000-8000-000000000002';
  const at = Date.now();
  const hop = lastHop(t);
  assert.ok(noteOwn(hop));
  assert.equal(stepWith(hop, () => {}).ended, true);
  // The successor publishes just after the moment the helper started its check.
  const file = noteEnding(hop.store, SESSION, { own: SESSION, shell: 4242, id: 'bb0a9173', next: SUCCESSOR }, { now: at + 2000 });
  utimesSync(file, new Date(at + 2000), new Date(at + 2000));
  assert.equal(finalOf(hop, { clock: () => at }), true);
  assert.match(readFileSync(path.join(terminalFolder(hop.env), '4242'), 'utf8'), /^bb0a9173 \d+\n$/u, 'the switch record names the successor');
  assert.equal(readFollow(hop.store, SUCCESSOR)?.shell, 4242);
  // One dated further ahead than ENDING_SKEW stays where it was, and nothing stops.
  assert.ok(noteOwn(hop));
  assert.equal(stepWith(hop, () => {}).ended, true);
  const far = noteEnding(hop.store, SESSION, { own: SESSION, shell: null, id: SUCCESSOR, next: SUCCESSOR }, { now: at + ENDING_SKEW + 60 * 1000 });
  utimesSync(far, new Date(at + ENDING_SKEW + 60 * 1000), new Date(at + ENDING_SKEW + 60 * 1000));
  const bytes = readFileSync(far, 'utf8');
  assert.equal(finalOf(hop, { clock: () => at }), false);
  assert.equal(readFileSync(far, 'utf8'), bytes);
});

test('the helper never consumes a later turn\'s request to end, which that turn\'s own Stop hook then acts on', async (t) => {
  const hop = lastHop(t);
  assert.ok(noted(hop.end()));
  const first = hop.token;
  const turn = await stopWith(hop, transcript(hop));
  assert.equal(turn.stopped, true);
  assert.equal(turn.started[0].token, first);
  // During the helper's wait, a later turn runs the command again: a fresh request, with a fresh token.
  assert.ok(noted(hop.end()));
  const second = hop.token;
  assert.notEqual(second, first);
  const file = path.join(hop.store.dir, `ending-${SESSION}.json`);
  const bytes = readFileSync(file, 'utf8');
  // The first turn's helper finds it: it puts it back, as it was, and stops nothing.
  assert.equal(finalOf(hop, { token: first }), false);
  assert.equal(readFileSync(file, 'utf8'), bytes, 'the later turn\'s request survives');
  // The later turn's own Stop hook takes it and ends the session, through its own helper.
  const later = await stopWith(hop, transcript(hop));
  assert.equal(later.stopped, true);
  assert.equal(later.started[0].token, second);
  assert.equal(finalOf(hop, { token: second }), true);
  // A helper with no token, as one an older copy started, takes nothing and stops nothing.
  assert.equal(lastHopCheck({ host: claudeCode, session: SESSION, take: () => assert.fail('it takes nothing'), startedNext: () => false }), false);
});
