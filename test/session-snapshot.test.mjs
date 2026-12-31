import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { isDirectory, placeIndex, processUid, samePlace } from '../plugins/aidrian/lib/fs.mjs';
import { isRefName, REF_NAME_MAX_BYTES, stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { arm, noteFrom, noteStarted, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { planFacts, planStatus, sliceCounts, workspaceDecision } from '../plugins/aidrian/lib/plan-file.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { shownPath, stopMarkerPath } from '../plugins/aidrian/lib/session-length.mjs';
import { cachedValue } from '../plugins/aidrian/lib/session-cached-value.mjs';
import { foreignRecords, RECORD_FILE_CAP, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { reserveSessionFile } from '../plugins/aidrian/lib/session-folder.mjs';
import { rowReader } from '../plugins/aidrian/lib/session-links.mjs';
import { planCheckouts, sessionCheckout } from '../plugins/aidrian/lib/session-plan-checkouts.mjs';
import { isPlanRow, markedGroups, PLANS, PLANS_MAX_BYTES } from '../plugins/aidrian/lib/session-plan-marks.mjs';
import { reviewSection, reviewStage } from '../plugins/aidrian/lib/session-snapshot-review.mjs';
import { DISPLAY_CAPS, displayText, MERGED_HEADS, PRS_CACHE, snapshot, snapshotLine } from '../plugins/aidrian/lib/session-snapshot.mjs';
import { handoffSegment } from '../plugins/aidrian/lib/handoff-segment.mjs';
import { auditsSection, lessonsSection, PLANS_SCAN, progressSection, snapshotContext } from '../plugins/aidrian/lib/session-snapshot-state.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

import { cliCall } from './cli-call.mjs';
import { commandCall } from './command-call.mjs';
import { recordGh } from './fixtures/gh-spawns.mjs';
import { hookCall } from './hook-call.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'plugins/aidrian/lib/cli.mjs');
const HOOK = path.join(ROOT, 'plugins/aidrian/scripts/hook-stop.mjs');
// The preload that records each gh call in the snapshot's own process, before gh is spawned (test/fixtures/gh-spawns.mjs).
const GH_SPAWNS = path.join(ROOT, 'test/fixtures/gh-spawns.mjs');
// The preload that writes the snapshot's processor time when it exits (test/fixtures/cpu-used.mjs).
const CPU_USED = path.join(ROOT, 'test/fixtures/cpu-used.mjs');
const LIB = path.join(ROOT, 'plugins/aidrian/lib');
const FIXTURES = path.join(ROOT, 'test/fixtures/transcripts');
const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX file modes`;
const ID = 'snap-1';
const SECTIONS = ['handoff', 'prs', 'lessons', 'worktrees', 'decisions', 'audits', 'tickets', 'links', 'progress', 'review'];
// What a terminal must never receive: C0 but the line feed, DEL, and C1.
const CLEAN = /^[^\u0000-\u0009\u000b-\u001f\u007f-\u009f]*\n?$/u;

const scratch = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-snapshot-')));
// The hooks' counts folder of a setup's state root, where the Stop hook keeps its marker (stopMarkerPath), made owner-only.
const countsOf = ({ state }) => {
  const counts = path.join(state, 'aidrian', 'hook-counts');
  mkdirSync(counts, { recursive: true, mode: 0o700 });
  return counts;
};
// No global or system git config: a developer's own, such as a url.<base>.insteadOf rewrite, would change what origin names.
const GIT_CONFIG_NONE = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_CONFIG_NONE, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

// `bin/gh` as a shell wrapper that execs node on `body`, the fake's script. With `trap`, the shell ignores SIGTERM before
// node starts, and exec keeps it ignored, so gh ignores SIGTERM from its first instant, however slowly node starts.
function ghWrapper(bin, body, { trap = false } = {}) {
  mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'gh.cjs');
  writeFileSync(script, body);
  const file = path.join(bin, 'gh');
  writeFileSync(file, `#!/bin/sh\n${trap ? "trap '' TERM\n" : ''}exec ${shellQuoted(process.execPath)} ${shellQuoted(script)} "$@"\n`);
  chmodSync(file, 0o755);
}
// `text` as one single-quoted shell word: each `'` closes the quote, adds an escaped one, and opens it again.
const shellQuoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
// Each gh call the snapshot made, as the GH_SPAWNS preload recorded it in the snapshot's process before the spawn:
// { args, timeout, killSignal, at }. A gh that a short deadline stops before its node starts is still here.
const ghSpawned = (log) => (existsSync(`${log}.spawns`) ? readFileSync(`${log}.spawns`, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const ghSpawns = (log) => ghSpawned(log).length;
// How each of those calls ended, as the spawn's result reported it in the snapshot's process: { status, signal }.
const ghExits = (log) => (existsSync(`${log}.spawns.exits`) ? readFileSync(`${log}.spawns.exits`, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

// A fake gh that logs each call's arguments to `log`, waits `delay` ms, then prints `answer` and exits with `status`. With
// `trap`, it ignores SIGTERM, as a gh stuck in its own cleanup may.
function fakeGh(bin, { log, delay = 0, answer = '[]', trap = false, status = 0 }) {
  ghWrapper(bin, `const fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n` +
    `setTimeout(() => { process.stdout.write(${JSON.stringify(answer)}); process.exitCode = ${status}; }, ${delay});\n`, { trap });
}

// A fake gh that is a shell script alone, for a test of how gh is stopped: it ignores SIGTERM, then appends a line to
// `beat` every 0.1 s for about 6 s, a gh that would outlive any budget, then answers `[]` as a real gh would: a gh never
// killed reads as a successful refresh, not a failure. No node runs in it, so a kill that lands before a write leaves that
// file missing and nothing else.
function shellGh(bin, { beat }) {
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 'gh');
  writeFileSync(file, `#!/bin/sh\ntrap '' TERM\n` +
    `i=0\nwhile [ "$i" -lt 60 ]; do echo x >> ${shellQuoted(beat)}; sleep 0.1; i=$((i + 1)); done\necho '[]'\n`);
  chmodSync(file, 0o755);
}
// The size of `file`, 0 when it is missing.
const sizeOf = (file) => (existsSync(file) ? statSync(file).size : 0);
const ghCalls = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

// What a snapshot's result `result` printed, parsed, or null for a line or a failure.
const jsonOf = (args, result) => (args.includes('--line') || result.status !== 0 ? null : JSON.parse(result.stdout));

// A project in a git repository of its own, on `branch`, with its own state root, temporary folder, and fake gh.
function setup(t, { config = {}, origin = null, branch = 'main', name = 'project', gh = {} } = {}) {
  const base = scratch();
  const dir = path.join(base, name);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...config }));
  git(dir, 'init', '-q', '-b', branch);
  if (origin) git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  const state = path.join(base, 'state');
  const temp = path.join(base, 'tmp');
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(temp);
  const log = path.join(base, 'gh.log');
  fakeGh(path.join(base, 'bin'), { log, ...gh });
  const env = { ...process.env, ...GIT_CONFIG_NONE, XDG_STATE_HOME: state, TMPDIR: temp, PATH: `${path.join(base, 'bin')}${path.delimiter}${process.env.PATH}` };
  // The command in this process, with each gh call it makes recorded.
  const run = (args = [], { cwd = dir, extraEnv = {} } = {}) => {
    const stop = recordGh(`${log}.spawns`);
    const started = Date.now();
    try {
      const result = commandCall(['session', 'snapshot', ...args], { cwd, env: { ...env, ...extraEnv } });
      return { ...result, ms: Date.now() - started, json: jsonOf(args, result) };
    } finally {
      stop();
    }
  };
  // The command as a program, where only a process shows the behaviour: its arguments' errors, its exit, or what it spends.
  // `cpuMs` is the processor time the snapshot's own process spent, null when it wrote none (killed at the 30 s limit).
  const runProcess = (args = [], { cwd = dir, extraEnv = {} } = {}) => {
    const cpuLog = `${log}.cpu`;
    rmSync(cpuLog, { force: true });
    const started = Date.now();
    // process-proof: runProcess's callers each say what only the snapshot's own process shows
    const result = spawnSync(process.execPath, ['--import', GH_SPAWNS, '--import', CPU_USED, CLI, 'session', 'snapshot', ...args], { cwd, env: { ...env, GH_SPAWN_LOG: `${log}.spawns`, CPU_USED_LOG: cpuLog, ...extraEnv }, encoding: 'utf8', timeout: 30_000 });
    const cpu = existsSync(cpuLog) ? JSON.parse(readFileSync(cpuLog, 'utf8')) : null;
    return { ...result, ms: Date.now() - started, cpuMs: cpu && (cpu.user + cpu.system) / 1000, json: jsonOf(args, result) };
  };
  const projectState = () => commandCall(['state'], { cwd: dir, env }).stdout.trim();
  return { base, dir, state, temp, env, run, runProcess, log, projectState };
}

// Each turn of a handoff fixture: its text up to the turn's assistant call.
function turnsOf(name) {
  const lines = readFileSync(path.join(FIXTURES, `${name}.jsonl`), 'utf8').trimEnd().split('\n');
  return lines.flatMap((line, index) => (JSON.parse(line).type === 'assistant' ? [`${lines.slice(0, index + 1).join('\n')}\n`] : []));
}

// The Stop hook for one turn: `inHook` calls its body in this process, as hook-call.mjs does; `stopHook` starts the script.
const stopOptions = ({ dir, env }, transcript) => ({
  input: JSON.stringify({ hook_event_name: 'Stop', session_id: ID, transcript_path: transcript, cwd: dir, stop_hook_active: false }), cwd: dir, env, encoding: 'utf8',
});
const inHook = (at, transcript) => hookCall(HOOK, stopOptions(at, transcript));
const stopHook = (at, transcript) => spawnSync(process.execPath, [HOOK], stopOptions(at, transcript));

test('the JSON object and the line at each handoff level, with the Stop hook`s own marker giving reminded', async (t) => {
  const cost = setup(t);
  const transcript = path.join(cost.base, 'session.jsonl');
  const at = (env, turn, fixture = 'handoff-cost') => {
    writeFileSync(transcript, turnsOf(fixture)[turn]);
    return [env.run(['--session', ID, '--transcript', transcript, '--json']), env.run(['--session', ID, '--transcript', transcript, '--line'])];
  };
  const [quiet, quietLine] = at(cost, 0);
  assert.deepEqual(Object.keys(quiet.json), ['session', ...SECTIONS, 'ticket', 'errors']);
  assert.deepEqual(quiet.json.session, { id: ID, transcript, cwd: cost.dir });
  assert.deepEqual(Object.keys(quiet.json.handoff), ['ratio', 'breakEven', 'level', 'nextRatio', 'context', 'ceiling', 'resume', 'chain', 'maxChain', 'continueArmed', 'lastBrief']);
  assert.equal(quiet.json.handoff.level, 'quiet');
  assert.deepEqual(quiet.json.handoff.resume, { tokens: 44_000, source: 'default', samples: 0 }, 'no samples yet');
  assert.deepEqual(quiet.json.prs, [], 'a session with no ledger: no pull request, and no failure');
  assert.deepEqual(quiet.json.errors, [], 'no origin a forge serves: no merged count, and no failure');
  assert.deepEqual(quiet.json.worktrees, { owned: 0, mergedNotCleaned: null });
  assert.match(quietLine.stdout, /^\d\.\dx\n$/u);
  const [offer, offerLine] = at(cost, 3);
  assert.equal(offer.json.handoff.level, 'offer');
  assert.equal(offerLine.stdout, `${offer.json.handoff.ratio.toFixed(1)}x · handoff worth it if ${Math.floor(offer.json.handoff.breakEven) + 1}+ calls left\n`);
  const [due, dueLine] = at(cost, 4);
  assert.equal(due.json.handoff.level, 'due');
  const dueWords = `${due.json.handoff.ratio.toFixed(1)}x · handoff worth it if ${Math.floor(due.json.handoff.breakEven) + 1}+ calls left\n`;
  assert.equal(dueLine.stdout, dueWords);
  assert.equal((await inHook(cost, transcript)).status, 2, 'the Stop hook reminds on this turn and writes its marker');
  const [reminded, remindedLine] = at(cost, 4);
  assert.equal(reminded.json.handoff.level, 'reminded', 'read from the marker at the hook`s own path');
  assert.equal(remindedLine.stdout, dueWords);
  const ceiling = setup(t, { config: { session: { handoff: { maxTokens: 120_000 } } } });
  const [top, topLine] = at(ceiling, 3, 'handoff-ceiling');
  assert.equal(top.json.handoff.level, 'ceiling');
  assert.equal(top.json.handoff.ceiling, 120_000);
  assert.equal(topLine.stdout, 'handoff now\n');
  for (const each of [quietLine, offerLine, dueLine, remindedLine, topLine]) assert.match(each.stdout, CLEAN);
  // Five samples of the project's own resume tokens price the fresh session the Stop hook compares against.
  const samples = Array.from({ length: 5 }, (_, index) => ({ session: `r-${index}`, tokens: 90_000, at: Date.now() - 60_000 }));
  writeFileSync(path.join(cost.projectState(), 'resume-tokens.json'), JSON.stringify({ samples }));
  const [measured] = at(cost, 4);
  assert.deepEqual(measured.json.handoff.resume, { tokens: 90_000, source: 'measured', samples: 5 });
  assert.ok(measured.json.handoff.ratio < due.json.handoff.ratio, 'a larger B lowers the ratio');
  const pinned = setup(t, { config: { session: { handoff: { resumeTokens: 90_000 } } } });
  const [config] = at(pinned, 4);
  assert.deepEqual(config.json.handoff.resume, { tokens: 90_000, source: 'config', samples: null });
  assert.equal(config.json.handoff.ratio, measured.json.handoff.ratio, 'the same B gives the same ratio, from config or from samples');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  const fresh = cost.run(['--session', 'fresh-1', '--transcript', transcript]);
  assert.equal(fresh.json.handoff.ratio, 0);
  assert.equal(cost.run(['--session', 'fresh-1', '--transcript', transcript, '--line']).stdout, '\n', 'no model call yet: no handoff segment');
});

test('the line names the first whole call count above the break-even, so an exact break-even names the next call', () => {
  const line = (breakEven, level = 'due') => snapshotLine({ handoff: { ratio: 2.3, breakEven, level } });
  assert.equal(line(37.5), '2.3x · handoff worth it if 38+ calls left');
  assert.equal(line(38), '2.3x · handoff worth it if 39+ calls left', 'at exactly the break-even a handoff saves nothing yet');
  assert.equal(line(38.4), '2.3x · handoff worth it if 39+ calls left');
  for (const level of ['offer', 'reminded']) assert.equal(line(38, level), '2.3x · handoff worth it if 39+ calls left', level);
  assert.equal(line(null), '2.3x', 'no break-even: the ratio alone');
  // A level from a file is checked as a string: Object.hasOwn would read ["due"] as the key "due".
  // A null ratio is unbounded only where a firing gives it, due or ceiling; elsewhere it is no ratio, as JSON spells NaN.
  assert.equal(handoffSegment({ ratio: null, breakEven: 10, level: 'due' }), '∞x · handoff worth it if 11+ calls left');
  for (const level of ['quiet', 'offer', 'reminded']) assert.equal(handoffSegment({ ratio: null, breakEven: 10, level }), '', `null at ${level}`);
  for (const level of [['due'], { due: 1 }, 'loud']) {
    assert.equal(line(38, level), '', JSON.stringify(level));
    assert.equal(handoffSegment({ ratio: 2.3, breakEven: 38, level }), '', `the formatter: ${JSON.stringify(level)}`);
  }
  // An armed chain is a fraction within a counted limit, and the chain alone for an unlimited one.
  const armed = (maxChain, chain = 2) => handoffSegment({ ratio: 2.3, breakEven: null, level: 'quiet', continueArmed: true, chain, maxChain });
  assert.equal(armed(3), '2.3x · armed 2/3');
  assert.equal(armed('unlimited'), '2.3x · armed 2', 'as the Claude mod`s status line shows it');
  assert.equal(armed(3, 5), '2.3x · armed 5', 'never a fraction above one');
});

test('an armed continuation adds its chain to the line; the store is read and left as it was', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[0]);
  env.run(['--session', ID, '--transcript', transcript]);
  const handoffs = path.join(env.projectState(), 'handoffs');
  mkdirSync(handoffs, { recursive: true });
  const brief = path.join(handoffs, '2026-11-17-snapshot-task.md');
  writeFileSync(brief, '# brief\n');
  writeFileSync(path.join(handoffs, '2026-11-16-older-task.md'), '# older\n');
  utimesSync(path.join(handoffs, '2026-11-16-older-task.md'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  writeFileSync(path.join(handoffs, 'notes.md'), 'no brief name\n');
  const later = new Date(Date.now() + 60_000);
  symlinkSync(brief, path.join(handoffs, '2026-11-18-linked-task.md'));
  lutimesSync(path.join(handoffs, '2026-11-18-linked-task.md'), later, later);
  mkdirSync(path.join(handoffs, '2026-11-18-folder-task.md'));
  utimesSync(path.join(handoffs, '2026-11-18-folder-task.md'), later, later);
  const store = openStore(env.projectState(), { checkouts: [], maxChain: 3 });
  assert.ok(arm(store, { route: 'clear', session: ID, brief, slug: 'snapshot-task', chain: 1, sha256: 'a'.repeat(64) }));
  // What a sweep would delete: an armed marker past its day, and a temporary file left behind.
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  writeFileSync(path.join(store.dir, 'armed-gone-1.json'), '{}');
  utimesSync(path.join(store.dir, 'armed-gone-1.json'), old, old);
  writeFileSync(path.join(store.dir, '.armed-gone-2.json.123.0123456789ab.tmp'), '{}');
  utimesSync(path.join(store.dir, '.armed-gone-2.json.123.0123456789ab.tmp'), old, old);
  const listing = () => [handoffs, store.dir].flatMap((dir) => readdirSync(dir).map((name) => `${name} ${lstatSync(path.join(dir, name)).mtimeMs}`)).sort();
  const before = listing();
  const { json } = env.run(['--session', ID, '--transcript', transcript]);
  assert.deepEqual([json.handoff.chain, json.handoff.maxChain, json.handoff.continueArmed, json.handoff.lastBrief], [1, 3, true, 'snapshot-task'],
    'a newer symlink and a newer folder named like a brief are no brief');
  assert.match(env.run(['--session', ID, '--transcript', transcript, '--line']).stdout, /^\d\.\dx · armed 1\/3\n$/u);
  assert.deepEqual(listing(), before, 'no store file is added, removed, or touched');
  const other = env.run(['--session', 'another', '--transcript', transcript]).json.handoff;
  assert.deepEqual([other.chain, other.continueArmed, other.lastBrief], [0, false, 'snapshot-task'], 'the latest brief is any session`s');
});

test('a session the background route started shows the floor filed under its short id, above the working copy`s maxChain', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[0]);
  const store = openStore(env.projectState(), { checkouts: [], maxChain: 3 });
  const brief = path.join(store.handoffs, '2026-11-17-snapshot-task.md');
  // The base branch allows up to 5, so a background start may give a floor the working copy's maxChain of 3 is below.
  assert.ok(noteFrom(store, 'bg12', { slug: 'snapshot-task', chain: 4, brief, route: 'background' }));
  const { json } = env.run(['--session', 'bg12-started-session', '--transcript', transcript]);
  assert.deepEqual([json.handoff.chain, json.handoff.maxChain, json.handoff.continueArmed], [4, 3, false]);
  assert.doesNotMatch(env.run(['--session', 'bg12-started-session', '--transcript', transcript, '--line']).stdout, /armed/u);
});

test('a background start arms nothing: the session that handed off keeps continueArmed false and its level', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const store = openStore(env.projectState(), { checkouts: [], maxChain: 3 });
  const brief = path.join(store.handoffs, '2026-11-17-snapshot-task.md');
  const started = { sha256: 'b'.repeat(64), slug: 'snapshot-task', brief, chain: 1, id: 'bg12', session: null, name: null, cwd: env.dir };
  assert.ok(noteStarted(store, ID, started));
  const { json } = env.run(['--session', ID, '--transcript', transcript]);
  assert.deepEqual([json.handoff.level, json.handoff.chain, json.handoff.continueArmed], ['due', 0, false]);
  assert.doesNotMatch(env.run(['--session', ID, '--transcript', transcript, '--line']).stdout, /armed/u);
});

test('a refused continuation store leaves chain, continueArmed, and lastBrief null; the snapshot calls no store writer', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const handoffs = path.join(env.projectState(), 'handoffs');
  mkdirSync(handoffs, { recursive: true });
  writeFileSync(path.join(handoffs, '2026-11-17-snapshot-task.md'), '# brief\n');
  mkdirSync(path.join(env.base, 'elsewhere'));
  symlinkSync(path.join(env.base, 'elsewhere'), path.join(handoffs, '.continue'));
  const { json } = env.run(['--session', ID, '--transcript', transcript]);
  assert.equal(json.handoff.level, 'due', 'the numbers stay');
  assert.deepEqual([json.handoff.chain, json.handoff.maxChain, json.handoff.continueArmed, json.handoff.lastBrief], [null, 3, null, null]);
  const imports = readFileSync(path.join(LIB, 'session-snapshot.mjs'), 'utf8').match(/^import [^;]+;$/gmu).join('\n');
  for (const writer of ['arm', 'cancelArmed', 'promote', 'takeReady', 'takeCleared', 'deliverCleared', 'noteFrom', 'sweep', 'stampChecked']) {
    assert.doesNotMatch(imports, new RegExp(`\\b${writer}\\b`, 'u'), writer);
  }
});

test('with nothing to show, the line is empty; with no project every section is null, and nothing is written', (t) => {
  const env = setup(t);
  const outside = path.join(env.base, 'plain');
  mkdirSync(outside);
  const before = [readdirSync(env.state), readdirSync(env.temp)];
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const { json, status } = env.run(['--session', ID, '--transcript', transcript], { cwd: outside });
  assert.equal(status, 0);
  assert.deepEqual(json, { session: { id: ID, transcript, cwd: outside }, ...Object.fromEntries(SECTIONS.map((name) => [name, null])), ticket: null, errors: [] });
  assert.deepEqual(env.run(['--line'], { cwd: outside }).stdout, '\n');
  assert.deepEqual([readdirSync(env.state), readdirSync(env.temp)], before);
  assert.equal(snapshotLine({ handoff: null, lessons: { open: 2, byTier: { P1: 0, P2: 2, P3: 0 } }, decisions: { provisional: 0 }, worktrees: null, audits: { untriaged: 0 } }), '');
});

test('the line names the sections that could not be read, so neither an empty section nor a clean session reads as one that refused', () => {
  const nothing = { handoff: null, prs: null, lessons: { open: 0, byTier: { P1: 0, P2: 0, P3: 0 } }, decisions: { provisional: 0 }, worktrees: { owned: 2, mergedNotCleaned: 0 }, audits: { untriaged: 0 } };
  assert.equal(snapshotLine({ ...nothing, errors: [] }), '', 'every section read, and none holds anything');
  assert.equal(snapshotLine({ ...nothing, decisions: null, errors: ['decisions'] }), '⚠️ unavailable: decisions',
    'the one section this machine`s own file feeds, refused rather than counted lower');
  assert.equal(snapshotLine({ ...nothing, handoff: null, errors: ['handoff', 'prs', 'worktrees', 'links'] }), '⚠️ unavailable: handoff, prs, worktrees, links');
  const every = Object.fromEntries(SECTIONS.map((name) => [name, null]));
  assert.equal(snapshotLine({ ...every, errors: [...SECTIONS] }), '⚠️ unavailable: every section');
  assert.equal(snapshotLine({ ...nothing, handoff: { ratio: 1.4, level: 'quiet', breakEven: null }, decisions: null, errors: ['decisions'] }),
    '⚠️ unavailable: decisions · 1.4x', 'the refusal comes first, and what did read still shows');
  assert.equal(snapshotLine({ handoff: { ratio: 1.4, level: 'quiet', breakEven: null } }), '1.4x', 'a caller that passes no errors at all adds no segment');
});

test('the line names the refusal for both of its shapes: the whole project`s sections, and the one section a machine file feeds', (t) => {
  const env = setup(t);
  assert.equal(env.run(['--line']).stdout, '\n', 'nothing to report: what a refusal must not read as');
  writeFileSync(path.join(env.dir, '.aidrian.local.json'), '{"sources":["notes"],');
  const partial = env.run(['--line']);
  assert.deepEqual([partial.status, partial.stdout], [0, '⚠️ unavailable: decisions\n']);
  assert.deepEqual(env.run([]).json.errors, ['decisions'], 'the line names what --json names');
  rmSync(path.join(env.dir, '.aidrian.local.json'));
  writeFileSync(path.join(env.dir, '.aidrian.json'), '{"dir":".aidrian",');
  const whole = env.run(['--line']);
  assert.deepEqual([whole.status, whole.stdout], [0, '⚠️ unavailable: every section\n']);
  assert.deepEqual(env.run([]).json.errors, [...SECTIONS]);
  assert.match(whole.stdout, CLEAN);
});

test('the command reads no stdin and no host variable: the caller passes the session', async (t) => {
  const env = setup(t);
  const child = spawn(process.execPath, [CLI, 'session', 'snapshot'], { cwd: env.dir, env: { ...env.env, CLAUDE_SESSION_ID: ID, CODEX_SESSION_ID: ID }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  child.stdin.destroy();
  assert.equal(code, 0, 'it ends with its stdin still open');
  const json = JSON.parse(stdout);
  assert.equal(json.session.id, null);
  assert.deepEqual([json.handoff, json.prs, json.worktrees.mergedNotCleaned, json.errors], [null, null, null, []], 'without --session nothing is cached and nothing is an error');
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const noTranscript = env.run(['--session', ID]).json;
  assert.equal(noTranscript.handoff, null);
  assert.ok(!noTranscript.errors.includes('handoff'), 'without --transcript the handoff is not asked for');
  assert.equal(env.run(['--transcript', transcript]).json.handoff, null);
});

test('a session id that fails SESSION_ID writes nothing, and names handoff and prs in errors', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  for (const id of ['../x', 'a/b', 'x'.repeat(129)]) {
    const { json, status } = env.run(['--session', id, '--transcript', transcript]);
    assert.equal(status, 0);
    assert.equal(json.session.id, null);
    assert.deepEqual([json.handoff, json.prs], [null, null]);
    assert.ok(['handoff', 'prs'].every((name) => json.errors.includes(name)), id);
  }
  assert.equal(existsSync(path.join(env.projectState(), 'sessions')), false, 'no session folder');
  assert.equal(existsSync(path.join(env.projectState(), 'x')), false);
  assert.equal(existsSync(path.join(env.base, 'x')), false);
  assert.deepEqual(readdirSync(env.temp), []);
});

test('a state folder inside the checkout gives no session folder, and no handoff, lessons, audits, progress, or review section', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t, { config: { state: { dir: '.state' } } });
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  mkdirSync(path.join(env.dir, '.state', 'lessons'), { recursive: true });
  spawnSync('mkfifo', [path.join(env.base, 'pipe')]);
  symlinkSync(path.join(env.base, 'pipe'), path.join(env.dir, '.state', 'lessons', 'inbox.jsonl'));
  const { json, status, ms } = env.run(['--session', ID, '--transcript', transcript]);
  assert.equal(status, 0);
  assert.ok(ms < 10_000, `${ms} ms`);
  assert.deepEqual([json.handoff, json.lessons, json.audits, json.progress, json.review], [null, null, null, null, null]);
  assert.deepEqual(json.errors, ['handoff', 'prs', 'lessons', 'worktrees', 'audits', 'links', 'progress', 'review']);
  assert.equal(existsSync(path.join(env.dir, '.state', 'sessions')), false, 'no cache is written inside the checkout');
});

test('under mode off the level is quiet and the numbers stay', (t) => {
  const env = setup(t, { config: { session: { handoff: { mode: 'off' } } } });
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const { handoff } = env.run(['--session', ID, '--transcript', transcript]).json;
  assert.equal(handoff.level, 'quiet');
  assert.ok(handoff.ratio >= 2 && handoff.breakEven > 0, 'at the threshold');
});

// The figure a Stop hook on a host that sends samples records beside the marker (scripts/hook-stop.mjs recordShown).
const recorded = (env, shown) => {
  countsOf(env);
  writeFileSync(shownPath(ID, { env: env.env }), `${JSON.stringify(shown)}\n`);
};
const DEFAULT_B = Object.freeze({ tokens: 44_000, source: 'default', samples: 0 });
const RECORDED_AT = '2026-12-31T10:00:00.000Z';

test('without --transcript the handoff is the Stop hook`s recorded figure, in the words the transcript`s numbers give', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const priced = env.run(['--session', ID, '--transcript', transcript]).json.handoff;
  const { ratio, breakEven, level, nextRatio, context, ceiling, resume } = priced;
  assert.equal(level, 'due');
  recorded(env, { ratio, breakEven, level, nextRatio, context, ceiling, resume, at: RECORDED_AT });
  const { json } = env.run(['--session', ID]);
  assert.deepEqual(json.handoff, { ...priced, recordedAt: RECORDED_AT }, 'the record`s numbers, the same resume and continuation keys, and its time');
  assert.deepEqual(Object.keys(json.handoff), ['ratio', 'breakEven', 'level', 'nextRatio', 'context', 'ceiling', 'resume', 'recordedAt', 'chain', 'maxChain', 'continueArmed', 'lastBrief']);
  assert.deepEqual(json.errors, []);
  const line = env.run(['--session', ID, '--line']).stdout;
  assert.equal(line, env.run(['--session', ID, '--transcript', transcript, '--line']).stdout, 'the status line`s own words');
  assert.match(line, /^\d\.\dx · handoff worth it if \d+\+ calls left\n$/u);
  // The B shown is the one the record was priced with, not the one the project holds now.
  const measured = { tokens: 90_000, source: 'measured', samples: 5 };
  recorded(env, { ratio, breakEven, level, nextRatio, context, ceiling, resume: measured, at: RECORDED_AT });
  assert.deepEqual(env.run(['--session', ID]).json.handoff.resume, measured);
  // A measured B of 0, the median of samples that each measured 0, is a B the estimate was priced with, not a bad record.
  const zero = { tokens: 0, source: 'measured', samples: 5 };
  recorded(env, { ratio, breakEven, level, nextRatio, context, ceiling, resume: zero, at: RECORDED_AT });
  assert.deepEqual(env.run(['--session', ID]).json.handoff?.resume, zero);
  assert.deepEqual(priced.resume, DEFAULT_B, 'while the project`s own B is still the default');
  // With a transcript the record is not read: the transcript prices the session.
  recorded(env, { ratio: 9, breakEven: 1, level: 'ceiling', nextRatio: 2, context: 1, ceiling: null, resume: DEFAULT_B, at: RECORDED_AT });
  assert.deepEqual(env.run(['--session', ID, '--transcript', transcript]).json.handoff, priced);
});

// A fresh session that costs nothing: a first call's context of 0 and a measured B of 0, through the real Stop hook as
// OpenCode calls it, then the snapshot. The ratio is unbounded, so the record must still be one the snapshot reads.
test('a zero fresh-session baseline is recorded as an unbounded ratio at due, and the line shows it', async (t) => {
  const env = setup(t, { config: { session: { handoff: { maxTokens: 0 } } } });
  const samples = Array.from({ length: 5 }, (_, index) => ({ session: `z-${index}`, tokens: 0, at: Date.now() - 60_000 }));
  mkdirSync(env.projectState(), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(env.projectState(), 'resume-tokens.json'), JSON.stringify({ samples }));
  countsOf(env);
  const input = JSON.stringify({ hook_event_name: 'Stop', session_id: ID, cwd: env.dir, stop_hook_active: false, opencode: {},
    context_sample: { tokens: 50_000, boundary: null, model: 'local/probe', first: 0 } });
  assert.equal((await hookCall(HOOK, { input, cwd: env.dir, env: env.env })).status, 2, 'the cost trigger fires');
  const { handoff, errors } = env.run(['--session', ID]).json;
  assert.deepEqual([handoff?.ratio, handoff?.level, handoff?.resume], [null, 'due', { tokens: 0, source: 'measured', samples: 5 }]);
  assert.ok(handoff.breakEven > 0, 'with a break-even');
  assert.equal(errors.includes('handoff'), false);
  assert.match(env.run(['--session', ID, '--line']).stdout, /^∞x · handoff worth it if \d+\+ calls left\n$/u);
});

test('no marker, none recorded, or a record that fails its checks shows no handoff and is no error; mode off is quiet', (t) => {
  const env = setup(t);
  const read = () => env.run(['--session', ID]).json;
  const none = (what) => {
    const json = read();
    assert.equal(json.handoff, null, what);
    assert.equal(json.errors.includes('handoff'), false, `${what}: not a failed read`);
  };
  none('no marker');
  countsOf(env);
  writeFileSync(stopMarkerPath(ID, { env: env.env }), `${JSON.stringify({ lastRatio: 0, tokens: 0, shown: { ratio: 2 } })}\n`);
  none('a marker with no record beside it, whatever the marker holds');
  const good = { ratio: 2.3, breakEven: 37.5, level: 'due', nextRatio: 2, context: 200_000, ceiling: null, resume: DEFAULT_B, at: RECORDED_AT };
  for (const bad of [[], 'x', null, { ...good, level: 'loud' }, { ...good, level: ['due'] }, { ...good, level: { due: 1 } }, { ...good, ratio: '2.3' },
    { ...good, breakEven: 'x' }, { ...good, nextRatio: null }, { ...good, context: Infinity }, { ...good, ceiling: '1' }, { ...good, at: undefined },
    { ...good, at: 'yesterday' }, { ...good, resume: undefined }, { ...good, resume: { ...DEFAULT_B, tokens: 0 } },
    { ...good, resume: { ...DEFAULT_B, source: 'guess' } }, { ...good, resume: { tokens: 9, source: 'config', samples: 3 } },
    { ...good, ratio: null, level: 'quiet' }, { ...good, ratio: null, level: 'offer' }, { ...good, ratio: null, level: 'reminded' }]) {
    recorded(env, bad);
    none(JSON.stringify(bad));
  }
  writeFileSync(shownPath(ID, { env: env.env }), '{');
  none('a record that is no JSON');
  recorded(env, good);
  assert.equal(read().handoff.level, 'due', 'the same marker with a good record shows it');
  const off = setup(t, { config: { session: { handoff: { mode: 'off' } } } });
  recorded(off, good);
  const { handoff } = off.run(['--session', ID]).json;
  assert.deepEqual([handoff.level, handoff.ratio, handoff.recordedAt], ['quiet', 2.3, RECORDED_AT], 'under mode off the level is quiet and the numbers stay');
});

test('a named pipe at the marker path or as the transcript leaves handoff null, in errors, without waiting', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const pipe = path.join(env.base, 'pipe');
  spawnSync('mkfifo', [pipe]);
  const viaPipe = env.run(['--session', ID, '--transcript', pipe]);
  assert.equal(viaPipe.json.handoff, null);
  assert.ok(viaPipe.json.errors.includes('handoff'));
  countsOf(env);
  spawnSync('mkfifo', [stopMarkerPath(ID, { env: env.env })]);
  const viaMarker = env.run(['--session', ID, '--transcript', transcript]);
  assert.equal(viaMarker.json.handoff, null);
  assert.ok(viaMarker.json.errors.includes('handoff'));
  assert.ok(viaPipe.ms < 10_000 && viaMarker.ms < 10_000);
});

test('stopMarkerPath is the one marker path; the hook keeps no id pattern and renames over a symlink', { skip: WITHOUT_POSIX }, (t) => {
  // In the hooks' counts folder of the state root, which only this user writes, never the shared temporary folder.
  assert.equal(stopMarkerPath('abc-1', { env: { XDG_STATE_HOME: '/state' } }), path.join('/state', 'aidrian', 'hook-counts', 'aidrian-session-length-abc-1'));
  for (const id of ['../x', 'a b', '', null, 'x'.repeat(129)]) assert.equal(stopMarkerPath(id), null);
  for (const file of [path.join(ROOT, 'plugins/aidrian/scripts/hook-stop.mjs'), path.join(LIB, 'gate-snapshot.mjs')]) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /\[\\w-\]/u, `${path.basename(file)} keeps no session id pattern of its own`);
  }
  assert.match(readFileSync(path.join(LIB, 'gate-snapshot.mjs'), 'utf8'), /import \{ SESSION_ID \} from '\.\/handoff-markers\.mjs';/u);
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const target = path.join(env.base, 'target');
  writeFileSync(target, 'keep\n');
  countsOf(env);
  const marker = stopMarkerPath(ID, { env: env.env });
  symlinkSync(target, marker);
  assert.equal(stopHook(env, transcript).status, 2);
  assert.equal(readFileSync(target, 'utf8'), 'keep\n');
  assert.equal(lstatSync(marker).isFile(), true);
  assert.equal(statSync(marker).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(path.dirname(marker)).filter((name) => name.includes('aidrian-session-length')), [path.basename(marker)], 'no temporary file is left');
});

test('lessons, decisions, and audits count what their readers give; a marker outside the indexes counts no decision', async (t) => {
  for (const enabled of [true, false]) {
    const env = setup(t, { config: { telemetry: { enabled } } });
    const docs = path.join(env.dir, 'docs');
    mkdirSync(docs);
    mkdirSync(path.join(env.dir, '.aidrian/knowledge'));
    writeFileSync(path.join(env.dir, '.aidrian/knowledge/10-docs.json'), JSON.stringify({ dir: 'docs', always: [], docs: { 'rules.md': { summary: 'Rules.', tags: [] } } }));
    writeFileSync(path.join(docs, 'rules.md'), '# Rules\n\n- One.\n  <!-- aidrian:decision id=one status=unconfirmed class=copy domain=ux date=2026-11-01 pr=none -->\n' +
      '- Two.\n  <!-- aidrian:decision id=two status=confirmed class=copy domain=ux date=2026-11-01 pr=none -->\n');
    writeFileSync(path.join(env.dir, 'stray.md'), '<!-- aidrian:decision id=three status=unconfirmed class=copy domain=ux date=2026-11-01 pr=none -->\n');
    git(env.dir, 'add', '.');
    git(env.dir, 'commit', '-q', '-m', 'docs');
    const add = (tier, title) => cliCall(['lesson', 'add', '--tier', tier], { cwd: env.dir, env: env.env, input: `title: ${title}\nA note.\n` });
    assert.equal((await add('P1', 'first')).status, 0);
    assert.equal((await add('P2', 'second')).status, 0);
    const audits = path.join(env.projectState(), 'audits');
    mkdirSync(audits, { recursive: true });
    writeFileSync(path.join(audits, 'front-desk-2026-06-01.md'), '## Findings\n\n### F1. polish: x\n\n### F2. polish: y\n');
    const before = existsSync(path.join(env.projectState(), 'dispatch-log.jsonl')) ? readFileSync(path.join(env.projectState(), 'dispatch-log.jsonl'), 'utf8') : null;
    const { json } = env.run();
    assert.deepEqual(json.lessons, { open: 2, byTier: { P1: 1, P2: 1, P3: 0 } });
    assert.deepEqual(json.decisions, { provisional: 1 }, `telemetry ${enabled}`);
    assert.deepEqual(json.audits, { untriaged: 2 });
    const after = existsSync(path.join(env.projectState(), 'dispatch-log.jsonl')) ? readFileSync(path.join(env.projectState(), 'dispatch-log.jsonl'), 'utf8') : null;
    assert.equal(after, before, 'no dispatch-log row is read for it or written');
    assert.equal(env.run(['--line']).stdout, '📥 1 P1 · ⚖️ 1 decision · 🔎 2 findings\n');
  }
});

test('a state folder below a folder every user may write gives no lessons, audits, or progress section', { skip: WITHOUT_POSIX }, async (t) => {
  const env = setup(t);
  const add = await cliCall(['lesson', 'add', '--tier', 'P1'], { cwd: env.dir, env: env.env, input: 'title: first\nA note.\n' });
  assert.equal(add.status, 0, add.stderr);
  const audits = path.join(env.projectState(), 'audits');
  mkdirSync(audits, { recursive: true });
  writeFileSync(path.join(audits, 'front-desk-2026-06-01.md'), '## Findings\n\n### F1. polish: x\n');
  assert.deepEqual([env.run().json.lessons?.open, env.run().json.audits], [1, { untriaged: 1 }]);
  // The state root above the project's state folder, which stays the user's own and mode 0700.
  chmodSync(env.state, 0o777);
  t.after(() => chmodSync(env.state, 0o700));
  const { json } = env.run();
  assert.deepEqual([json.lessons, json.audits, json.progress], [null, null, null]);
  assert.deepEqual(json.errors, ['lessons', 'audits', 'progress']);
});

// A project with one linked worktree on `feat/x`, whose origin is `origin`, and a fake gh that answers with `heads`.
function withWorktree(t, { origin = 'https://github.com/acme/notes.git', gh = {}, merged = true } = {}) {
  const env = setup(t, { origin, gh });
  const tree = path.join(env.base, 'tree');
  git(env.dir, 'worktree', 'add', '-q', '-b', 'feat/x', tree);
  const head = git(tree, 'rev-parse', 'HEAD');
  const answer = JSON.stringify(merged ? [{ headRefName: 'feat/x', headRefOid: head }, { headRefName: 'other', headRefOid: 'f'.repeat(40) }] : []);
  fakeGh(path.join(env.base, 'bin'), { log: env.log, answer, ...gh });
  return { ...env, tree, head };
}

test('the fake gh runs from a folder whose path holds an apostrophe, with and without its TERM trap', (t) => {
  const base = path.join(scratch(), "o'brien's");
  t.after(() => rmSync(path.dirname(base), { recursive: true, force: true }));
  for (const trap of [false, true]) {
    const log = path.join(base, `gh-${trap}.log`);
    fakeGh(path.join(base, 'bin'), { log, answer: '[1]', trap });
    const out = spawnSync(path.join(base, 'bin', 'gh'), ['pr', 'list'], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(out.status, 0, `trap ${trap}: ${out.stderr}`);
    assert.equal(out.stdout, '[1]');
    assert.deepEqual(ghCalls(log), [['pr', 'list']]);
  }
});

test('worktrees counts the owned and the merged ones, and reads merged heads once a window', (t) => {
  const env = withWorktree(t);
  const first = env.run(['--session', ID]).json;
  assert.deepEqual(first.worktrees, { owned: 1, mergedNotCleaned: 1 });
  assert.deepEqual(first.errors, []);
  assert.equal(env.run(['--session', ID, '--line']).stdout, '🧹 1 worktree\n');
  env.run(['--session', ID]);
  assert.equal(ghCalls(env.log).length, 1, 'the second snapshot inside the window reads the cache');
  const cache = path.join(env.projectState(), 'sessions', ID, MERGED_HEADS.name);
  if (POSIX) assert.equal(statSync(cache).mode & 0o777, 0o600);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...stored, attemptAt: Date.now() - 120_000 }));
  fakeGh(path.join(env.base, 'bin'), { log: env.log, delay: 5000 });
  const late = env.run(['--session', ID, '--deadline-ms', '200']);
  assert.deepEqual(late.json.worktrees, { owned: 1, mergedNotCleaned: 1, stale: true }, 'a refresh past the deadline shows the cached value as stale');
  // What the snapshot asked of the late gh, recorded in its own process before the spawn: the 200 ms deadline and SIGKILL.
  // Load cannot change what is asked, so no wall time is compared; 'a gh that ignores SIGTERM' shows the kill lands.
  assert.deepEqual((({ timeout, killSignal }) => ({ timeout, killSignal }))(ghSpawned(env.log).at(-1)), { timeout: 200, killSignal: 'SIGKILL' });
  // Calls the snapshot made, counted in its process: the 200 ms deadline can stop a slowly started gh before it logs one.
  assert.equal(ghSpawns(env.log), 2);
  assert.deepEqual(env.run(['--session', ID]).json.worktrees.stale, true);
  assert.equal(ghSpawns(env.log), 2, 'after a refresh that hit the deadline, the next snapshot in the window starts no gh call');
});

test('a snapshot started while a slow gh still answers an earlier one starts no gh call', async (t) => {
  const env = withWorktree(t, { gh: { delay: 2500 } });
  const slow = spawn(process.execPath, [CLI, 'session', 'snapshot', '--session', ID], { cwd: env.dir, env: env.env, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  slow.stdout.on('data', (chunk) => (out += chunk));
  const done = new Promise((resolve) => slow.on('exit', resolve));
  const until = Date.now() + 10_000;
  while (!ghCalls(env.log).length && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ghCalls(env.log).length, 1);
  const meanwhile = env.run(['--session', ID]).json;
  assert.equal(meanwhile.worktrees.mergedNotCleaned, null);
  assert.ok(meanwhile.errors.includes('worktrees'), 'no value yet');
  assert.equal(await done, 0);
  assert.equal(JSON.parse(out).worktrees.mergedNotCleaned, 1);
  assert.equal(ghCalls(env.log).length, 1);
});

test('the merged-heads read names origin`s repository to gh, and starts no call for an origin the forge does not serve', (t) => {
  const env = withWorktree(t);
  git(env.dir, 'remote', 'add', 'upstream', 'https://gitlab.example.com/acme/notes.git');
  env.run(['--session', ID]);
  assert.deepEqual(ghCalls(env.log), [['pr', 'list', '--state', 'merged', '--limit', '400', '--json', 'headRefName,headRefOid', '--repo', 'github.com/acme/notes']]);
  for (const origin of ['https://gitlab.example.com/acme/notes.git', 'https://github.com/acme%2Fsub/notes.git', 'git@github.com:acme/..', 'git@github.com:acme/.']) {
    const other = withWorktree(t, { origin });
    const { json } = other.run(['--session', ID]);
    assert.deepEqual(ghCalls(other.log), [], origin);
    assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: null });
    assert.deepEqual(json.errors, [], 'a repository the forge does not serve is unsupported, not failed');
  }
  const none = withWorktree(t, { origin: null });
  assert.deepEqual([none.run(['--session', ID]).json.errors, ghCalls(none.log)], [[], []], 'no origin');
});

test('the merged-heads cache is read under the Reads rule: a named pipe, a file past 1 MiB, or a symlink there is no cache', { skip: WITHOUT_POSIX }, (t) => {
  for (const kind of ['pipe', 'large', 'symlink']) {
    const env = withWorktree(t);
    env.run(['--session', 'warm-up']);
    const folder = path.join(env.projectState(), 'sessions', ID);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const cache = path.join(folder, MERGED_HEADS.name);
    const fresh = JSON.stringify({ value: { repo: 'github.com/acme/notes', pairs: [['feat/x', env.head], ['feat/y', 'e'.repeat(40)]] }, valueAt: Date.now(), attemptAt: Date.now() });
    const target = path.join(env.base, 'target.json');
    if (kind === 'pipe') spawnSync('mkfifo', [cache]);
    if (kind === 'large') writeFileSync(cache, fresh.replace('"feat/y"', `"${'y'.repeat(MERGED_HEADS.cap)}"`));
    if (kind === 'symlink') {
      writeFileSync(target, fresh);
      symlinkSync(target, cache);
    }
    const calls = ghCalls(env.log).length;
    const { json, ms } = env.run(['--session', ID]);
    assert.ok(ms < 10_000, `${kind}: ${ms} ms`);
    assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: 1 }, kind);
    assert.equal(ghCalls(env.log).length, calls + 1, `${kind}: read as no cache, so the forge is asked`);
    assert.equal(lstatSync(cache).isFile(), true, `${kind}: replaced by the session's own file`);
    if (kind === 'symlink') assert.equal(readFileSync(target, 'utf8'), fresh, 'nothing is written through the symlink');
  }
});

test('a Stop marker past its 64 KiB cap is not read: the handoff section fails', (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  writeFileSync(path.join(countsOf(env), `aidrian-session-length-${ID}`), `${' '.repeat(64 * 1024)}{"lastRatio":0,"tokens":0,"compactions":0}\n`);
  const { json } = env.run(['--session', ID, '--transcript', transcript]);
  assert.equal(json.handoff, null);
  assert.ok(json.errors.includes('handoff'));
});

test('a gh that ignores SIGTERM is killed at the deadline', (t) => {
  const env = withWorktree(t);
  const beat = path.join(env.base, 'gh.beat');
  shellGh(path.join(env.base, 'bin'), { beat });
  // process-proof: no heartbeat of the killed gh may follow the exit of the snapshot's own process
  const { json, status } = env.runProcess(['--session', ID, '--deadline-ms', '1500']);
  assert.equal(status, 0);
  // What the snapshot asked of gh, recorded in its own process before the spawn: the 1500 ms it was given, not the 4000 ms
  // default, and SIGKILL, which the shell's `trap '' TERM` cannot ignore. Load cannot change what is asked.
  const spawned = ghSpawned(env.log);
  assert.deepEqual(spawned.map(({ timeout, killSignal }) => ({ timeout, killSignal })), [{ timeout: 1500, killSignal: 'SIGKILL' }]);
  // And the signal that ended it, as the spawn's result reported it: SIGKILL, delivered. No wall-clock bound: when the kill
  // lands depends on the scheduler.
  assert.deepEqual(ghExits(env.log), [{ status: null, signal: 'SIGKILL' }]);
  // Dead, not left behind: no heartbeat once the snapshot has exited.
  const beats = sizeOf(beat);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
  assert.equal(sizeOf(beat), beats, 'gh beat on after the snapshot exited');
  assert.equal(json.worktrees.mergedNotCleaned, null);
  assert.ok(json.errors.includes('worktrees'), 'a read that failed with no cache is a failure');
});

test('a git that hangs only on the worktree list is stopped at git`s limit, and the unknown checkouts keep the state folder unread', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = path.join(env.base, 'hang');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" worktree list "*) exec sleep 600;; esac\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, 'git'), 0o755);
  const { status, ms, json } = env.run(['--session', ID, '--transcript', transcript], { extraEnv: { PATH: `${bin}${path.delimiter}${env.env.PATH}` } });
  assert.equal(status, 0);
  assert.ok(ms < 10_000, `${ms} ms`);
  assert.equal(json.worktrees, null);
  // A list that timed out is no empty list: the state folder may be inside a checkout git did not name.
  assert.deepEqual([json.handoff, json.lessons, json.audits], [null, null, null]);
  for (const name of ['handoff', 'lessons', 'audits', 'worktrees']) assert.ok(json.errors.includes(name), name);
  assert.equal(existsSync(path.join(env.projectState(), 'sessions')), false, 'no session folder is made');
});

test('the state folder read is killed at git`s limit, even by a git that ignores SIGTERM', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t, { origin: 'https://github.com/acme/notes.git' });
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = path.join(env.base, 'stubborn');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --get remote.origin.url "*) trap '' TERM; exec sleep 20;; esac\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, 'git'), 0o755);
  const { status, ms } = env.run(['--session', ID], { extraEnv: { PATH: `${bin}${path.delimiter}${env.env.PATH}` } });
  assert.equal(status, 0);
  assert.ok(ms < 10_000, `${ms} ms`);
});

test('an origin read that fails keeps the owned count and names worktrees in errors; no origin is no failure', { skip: WITHOUT_POSIX }, (t) => {
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  // A read killed at git's limit, even by a git that ignores SIGTERM, and one that exits with an error of its own.
  for (const [kind, act] of [['timeout', "trap '' TERM; exec sleep 20"], ['exit', 'echo broken >&2; exit 1']]) {
    const env = withWorktree(t);
    const bin = path.join(env.base, 'stub');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" remote get-url origin "*) ${act};; esac\nexec ${real} "$@"\n`);
    chmodSync(path.join(bin, 'git'), 0o755);
    const { status, ms, json } = env.run(['--session', ID], { extraEnv: { PATH: `${bin}${path.delimiter}${env.env.PATH}` } });
    assert.equal(status, 0, kind);
    assert.ok(ms < 10_000, `${kind}: ${ms} ms`);
    assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: null }, kind);
    assert.ok(json.errors.includes('worktrees'), `${kind}: a failed read is no absent origin`);
    assert.deepEqual(ghCalls(env.log), [], kind);
  }
  // No origin at all: git says there is no such remote, and the section is unsupported, not failed.
  const none = withWorktree(t, { origin: null });
  const { json } = none.run(['--session', ID]);
  assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: null });
  assert.equal(json.errors.includes('worktrees'), false);
});

test('a config.json with a bad value still gives the decisions count', (t) => {
  const env = setup(t, { config: { lessons: { maxOpen: 'many' } } });
  mkdirSync(path.join(env.dir, 'docs'));
  mkdirSync(path.join(env.dir, '.aidrian/knowledge'));
  writeFileSync(path.join(env.dir, '.aidrian/knowledge/10-docs.json'), JSON.stringify({ dir: 'docs', always: [], docs: { 'rules.md': { summary: 'Rules.', tags: [] } } }));
  writeFileSync(path.join(env.dir, 'docs/rules.md'), '- One.\n  <!-- aidrian:decision id=one status=unconfirmed class=copy domain=ux date=2026-11-01 pr=none -->\n');
  const { json } = env.run();
  assert.deepEqual(json.decisions, { provisional: 1 });
  assert.ok(!json.errors.includes('decisions'));
});

test('session-snapshot.mjs names no forge outside its comments', () => {
  const code = readFileSync(path.join(LIB, 'session-snapshot.mjs'), 'utf8').split('\n')
    .filter((line) => !/^\s*\/\//u.test(line)).map((line) => line.replace(/\s\/\/ .*$/u, '')).join('\n');
  assert.doesNotMatch(code, /github/iu);
  assert.doesNotMatch(code, /['"`]gh['"`]|--hostname|repos\//u);
});

test('the tickets come from the prefixes the caller passes, else from a numbered branch; a bad prefix list makes them null', (t) => {
  const keyed = setup(t, { branch: 'feat/abc-123-login' });
  const prefixed = keyed.run(['--ticket-prefixes', 'XY|ABC']).json;
  assert.deepEqual(prefixed.tickets, [{ key: 'ABC-123', source: 'branch' }]);
  assert.deepEqual(prefixed.ticket, prefixed.tickets[0], 'the deprecated ticket: the first of tickets');
  const bare = keyed.run([]).json;
  assert.deepEqual(bare.tickets, [], 'no prefixes and no number after the type');
  assert.deepEqual([Object.hasOwn(bare, 'ticket'), bare.ticket], [true, null], 'no ticket: the deprecated key is there, and null');
  const numbered = setup(t, { branch: 'fix/42-login-redirect' });
  assert.deepEqual(numbered.run([]).json.tickets, [{ key: '#42', source: 'branch' }]);
  assert.deepEqual(numbered.run(['--ticket-prefixes', 'ABC']).json.tickets, [{ key: '#42', source: 'branch' }]);
  for (const prefixes of ['1AB', 'A.B', 'A|', 'ABCDEFGHIJKLMNOPQ', 'A(B', Array.from({ length: 33 }, (_, i) => `P${i}`).join('|')]) {
    const { json, status } = numbered.run(['--ticket-prefixes', prefixes]);
    assert.equal(status, 0);
    assert.equal(json.tickets, null, prefixes);
    assert.deepEqual([json.ticket, json.errors.includes('ticket')], [null, false], prefixes);
    assert.deepEqual(json.errors, ['worktrees', 'tickets', 'links'].filter((name) => json.errors.includes(name)));
    assert.ok(json.errors.includes('tickets'), prefixes);
  }
  assert.deepEqual(numbered.run(['--ticket-prefixes', Array.from({ length: 32 }, (_, i) => `P${i}`).join('|')]).json.tickets, [{ key: '#42', source: 'branch' }]);
});

test('bad arguments exit 1 with the usage; every read failure exits 0', (t) => {
  const env = setup(t);
  for (const args of [['--json', '--line'], ['--deadline-ms', '0'], ['--deadline-ms', '5000'], ['--deadline-ms', 'x'], ['extra'], ['--nope']]) {
    // process-proof: the usage and exit 1 for bad arguments come from the command's own entry, lib/cli.mjs
    const { status, stderr } = env.runProcess(args);
    assert.equal(status, 1, args.join(' '));
    assert.match(stderr, /aidrian session snapshot/u);
  }
  writeFileSync(path.join(env.dir, '.aidrian/config.json'), '{ broken');
  const { status, json } = env.run(['--session', ID]);
  assert.equal(status, 0);
  assert.ok(json.errors.every((name) => SECTIONS.includes(name)), 'section names only');
});

test('displayText removes every hidden character and cuts by code point', () => {
  assert.equal(displayText('a\u001b]52;c;x\u0007b\u001b[2Jc\u202ed\u200fe\u200bf\ufeffg\u{E0041}h\u2028i\u2029j\u007fk\u009bl\ud800m'), 'a]52;c;xb[2Jcdefghijklm');
  assert.equal(displayText('😀'.repeat(150)), '😀'.repeat(DISPLAY_CAPS.name));
  assert.equal(displayText('x'.repeat(2000), DISPLAY_CAPS.path).length, 1024);
});

test('a folder name holding control, bidi, zero-width, and tag characters reaches neither --json nor --line', { skip: WITHOUT_POSIX }, (t) => {
  const name = 'p\u001b]52;c;eA==\u0007\u001b[2J\u202e\u200f\u200b\ufeff\u{E0041}q';
  const env = setup(t, { name });
  const transcript = path.join(env.base, 'tr\u007fan\u009bscript.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const json = env.run(['--session', ID, '--transcript', transcript]);
  const line = env.run(['--session', ID, '--transcript', transcript, '--line']);
  assert.match(json.stdout, CLEAN);
  assert.match(line.stdout, CLEAN);
  assert.equal(json.json.session.cwd, path.join(env.base, 'p]52;c;eA==[2Jq'));
  assert.equal(json.json.session.transcript, path.join(env.base, 'transcript.jsonl'));
  assert.doesNotMatch(json.stdout, /[\u202e\u200f\u200b\ufeff]|\u{E0041}/u);
  const deep = path.join(env.base, 'd'.repeat(100), 'e'.repeat(100), 'f'.repeat(100));
  mkdirSync(deep, { recursive: true });
  assert.ok(deep.length > 300);
  assert.equal(env.run([], { cwd: deep }).json.session.cwd, deep, 'a path is cut at 1024, not at a name`s 100');
});

const FENCE = '```';
// A local plan as `planning-agent` writes one: its frontmatter `status`, the `workspace_decision` keys it names its
// workspace with, each left out when null, and one `### Slice S<n>` section per status in `slices`.
function planText({ status = 'ready', branch = null, worktree = null, slices = [], rationale = 'short' } = {}) {
  const keys = [...(branch === null ? [] : [`  branch_name: ${JSON.stringify(branch)}`]),
    ...(worktree === null ? [] : [`  worktree_path: ${JSON.stringify(worktree)}`])];
  const decision = keys.length === 0 ? [] : ['workspace_decision:', '  mode: "worktree"', ...keys, `  rationale: ${JSON.stringify(rationale)}`];
  const body = slices.map((each, index) => `### Slice S${index + 1}\n\n${FENCE}yaml\nslice_id: "S${index + 1}"\nstatus: ${JSON.stringify(each)}\n${FENCE}\n`);
  return `---\n${[`status: ${JSON.stringify(status)}`, ...decision].join('\n')}\n---\n\n# A plan\n\n${body.join('\n')}`;
}
const counts = (fields) => ({ total: 0, complete: 0, inProgress: 0, blocked: 0, pending: 0, other: 0, ...fields });
// A path as a plan spells it, with every `..` left where it stands: path.join folds one away, and a plan's text reaches
// the comparator unfolded, which is the whole point of the cases that use this.
const unfolded = (...parts) => parts.join(path.sep);
// The plans folder of the project's own state folder, emptied.
function plansFolder(state) {
  const dir = path.join(state, 'plans');
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
  return dir;
}
// The candidate groups of the checkout `checkout` alone, what planCheckouts yields for a session whose own record names
// no worktree git still lists; `only(null)` is a session no checkout holds.
const only = (checkout) => [checkout === null ? [] : [checkout]];
// One `worktree` row of a session's links.jsonl, as the ledger's Bash hook writes it for each worktree an
// `aidrian worktree new` created (lib/session-links-writer.mjs): `cwd` the created worktree's own path, `branch` the one
// it was created with, and no repository, as a project with no origin records.
const worktreeRow = (fields) => ({ at: new Date(Date.now() - 60_000).toISOString(), kind: 'worktree', host: null, path: null, branch: 'feat/task', cwd: ROOT, ...fields });
// `rows` as the links.jsonl of the session `id`, in the session's own folder.
function writeLinks(env, id, rows) {
  const folder = path.join(env.projectState(), 'sessions', id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(folder, 'links.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''), { mode: 0o600 });
  return folder;
}

test('a warm cache answers a 60 MB transcript fast, and a cold one stops gh at the deadline', (t) => {
  const env = withWorktree(t, { gh: { delay: 10_000 } });
  const transcript = path.join(env.base, 'big.jsonl');
  const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(30_000) } });
  const lines = [];
  for (let i = 0; i < 2000; i += 1) {
    lines.push(filler);
    lines.push(JSON.stringify({ type: 'assistant', message: { id: `m${i}`, model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_read_input_tokens: 30_000 + i * 50, cache_creation_input_tokens: 100, output_tokens: 10 } } }));
  }
  writeFileSync(transcript, `${lines.join('\n')}\n`);
  assert.ok(statSync(transcript).size >= 60 * 1000 * 1000);
  fakeGh(path.join(env.base, 'bin'), { log: env.log, delay: 10_000, trap: true });
  const before = ghSpawned(env.log).length;
  const cold = env.run(['--session', ID, '--transcript', transcript, '--deadline-ms', '200']);
  assert.equal(cold.status, 0);
  // With a cold merged-heads cache, what the snapshot asked of gh, recorded in its own process before the spawn: at most
  // the 200 ms deadline, and SIGKILL, which the fake gh's TERM trap cannot ignore. Load cannot change what is asked, so no
  // wall time is compared: when the kill lands is the scheduler's, and 'a gh that ignores SIGTERM' shows it lands.
  // The first call gets the whole budget, and a gh killed at 200 ms or later leaves none for another (forgeBudget).
  const asked = ghSpawned(env.log).slice(before);
  assert.deepEqual(asked.map(({ timeout, killSignal }) => ({ timeout, killSignal })), [{ timeout: 200, killSignal: 'SIGKILL' }]);
  assert.equal(cold.json.worktrees.mergedNotCleaned, null);
  const cache = path.join(env.projectState(), 'sessions', ID, MERGED_HEADS.name);
  writeFileSync(cache, JSON.stringify({ value: { repo: 'github.com/acme/notes', pairs: [['feat/x', env.head]] }, valueAt: Date.now(), attemptAt: Date.now() }));
  const calls = ghCalls(env.log).length;
  // A plans folder larger than the largest real one, which the progress section scans head-first on every run, and one
  // plan of this checkout with 40 slices, which it reads whole: the same bound covers that scan.
  const plans = plansFolder(env.projectState());
  for (let n = 0; n < 149; n += 1) writeFileSync(path.join(plans, `other-${n}.md`), planText({ worktree: path.join(env.base, 'other', `task-${n}`), slices: Array.from({ length: 40 }, () => 'complete'), rationale: 'y'.repeat(500) }));
  writeFileSync(path.join(plans, 'mine.md'), planText({ worktree: env.dir, slices: Array.from({ length: 40 }, (_, n) => (n < 10 ? 'complete' : 'pending')) }));
  // process-proof: the processor time of a whole snapshot process is what this bounds
  const warm = env.runProcess(['--session', ID, '--transcript', transcript]);
  t.diagnostic(`warm snapshot of a 60 MB transcript and 150 plans: ${warm.cpuMs} ms of processor time in ${warm.ms} ms; cold: ${cold.ms} ms`);
  // Processor time, not wall time: the work the warm read does, which a loaded machine barely stretches.
  assert.ok(warm.cpuMs !== null && warm.cpuMs < 2000, `${warm.cpuMs} ms of processor time`);
  assert.equal(warm.json.handoff.context, 30_000 + 1999 * 50 + 101);
  assert.equal(warm.json.worktrees.mergedNotCleaned, 1);
  assert.deepEqual(warm.json.progress, { plan: 'mine.md', phase: 'implementing', slices: counts({ total: 40, complete: 10, pending: 30 }) }, 'the scan ran inside the bound');
  assert.equal(ghCalls(env.log).length, calls, 'the warm snapshot started no gh call');
});

test('with a git that never answers, the snapshot still exits 0 in time', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const bin = path.join(env.base, 'hang');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec sleep 600\n');
  chmodSync(path.join(bin, 'git'), 0o755);
  // process-proof: the process itself must exit in time while every git it starts hangs
  const { status, ms, json } = env.runProcess(['--session', ID], { extraEnv: { PATH: `${bin}${path.delimiter}${env.env.PATH}` } });
  assert.equal(status, 0);
  assert.ok(ms < 20_000, `${ms} ms`);
  assert.ok(json.errors.every((name) => SECTIONS.includes(name)));
});

test('a value whose text passes the cap is not stored, but its attempt is, so the window holds', () => {
  const folder = scratch();
  chmodSync(folder, 0o700);
  const options = { folder, name: MERGED_HEADS.name, windowMs: 60_000, cap: 200, isValue: Array.isArray };
  assert.deepEqual(cachedValue({ ...options, refresh: () => ['x'.repeat(500)] }), { value: ['x'.repeat(500)], stale: false });
  const stored = JSON.parse(readFileSync(path.join(folder, MERGED_HEADS.name), 'utf8'));
  assert.deepEqual([stored.value, stored.valueAt, typeof stored.attemptAt], [null, null, 'number']);
  // cachedValue catches what a refresh throws, so each callback records its calls, asserted once cachedValue returns.
  let calls = 0;
  assert.equal(cachedValue({ ...options, refresh: () => ++calls && ['y'] }), null);
  assert.equal(calls, 0, 'inside the window');
});

test('SessionEnd removes the marker only by stopMarkerPath', async (t) => {
  const env = setup(t);
  const long = 'x'.repeat(129);
  for (const id of [ID, long]) writeFileSync(path.join(countsOf(env), `aidrian-session-length-${id}`), '{}\n');
  const end = path.join(ROOT, 'plugins/aidrian/scripts/hook-session-end.mjs');
  for (const id of [ID, long]) await hookCall(end, { input: JSON.stringify({ session_id: id, cwd: env.base }), cwd: env.base, env: env.env });
  assert.deepEqual(readdirSync(countsOf(env)).filter((name) => name.startsWith('aidrian-session-length-')), [`aidrian-session-length-${long}`]);
});

test('SessionEnd goes on to the session row when the marker cannot be removed', async (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const marker = path.join(countsOf(env), `aidrian-session-length-${ID}`);
  mkdirSync(marker);
  writeFileSync(path.join(marker, 'keep'), 'x');
  const end = path.join(ROOT, 'plugins/aidrian/scripts/hook-session-end.mjs');
  const ended = spawnSync(process.execPath, [end], { input: JSON.stringify({ session_id: ID, cwd: env.dir, transcript_path: transcript, reason: 'exit' }), cwd: env.dir, env: env.env, encoding: 'utf8' });
  assert.equal(ended.status, 0);
  const log = path.join(env.projectState(), 'dispatch-log.jsonl');
  const rows = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  for (const until = Date.now() + 15_000; !rows().some((row) => row.event === 'session') && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(rows().some((row) => row.event === 'session'), 'the session row is written');
  assert.equal(existsSync(path.join(marker, 'keep')), true);
});

test('cachedValue records its attempt before the refresh, and with no folder refreshes nothing', () => {
  const folder = scratch();
  chmodSync(folder, 0o700);
  const name = MERGED_HEADS.name;
  const options = { folder, name, windowMs: 60_000, cap: 1024, isValue: Array.isArray };
  // cachedValue catches what a refresh throws, so the callback records what it saw, asserted once cachedValue returns.
  const seen = [];
  const refresh = () => {
    seen.push(existsSync(path.join(folder, name)) ? JSON.parse(readFileSync(path.join(folder, name), 'utf8')).attemptAt : null);
    return null;
  };
  assert.equal(cachedValue({ ...options, refresh }), null);
  assert.equal(cachedValue({ ...options, refresh }), null);
  assert.equal(seen.length, 1);
  assert.equal(typeof seen[0], 'number', 'the attempt is on disk first');
  assert.equal(cachedValue({ ...options, folder: null, refresh: () => seen.push('no folder') && ['v'] }), null);
  assert.equal(seen.length, 1, 'no folder, no call');
  assert.deepEqual(cachedValue({ ...options, now: Date.now() + 61_000, refresh: () => ['v'] }), { value: ['v'], stale: false });
  assert.deepEqual(cachedValue({ ...options, now: Date.now() + 62_000, refresh: () => assert.fail('inside the window') }), { value: ['v'], stale: false });
});

// A folder for its user alone holding an expired cache of `value`: its last attempt two windows ago.
function expiredCache(value) {
  const folder = scratch();
  chmodSync(folder, 0o700);
  const at = Date.now() - 120_000;
  writeFileSync(path.join(folder, MERGED_HEADS.name), JSON.stringify({ value, valueAt: at, attemptAt: at }), { mode: 0o600 });
  return { folder, options: { folder, name: MERGED_HEADS.name, windowMs: 60_000, cap: 1024, isValue: Array.isArray } };
}

test('cachedValue starts no refresh while another process holds this window`s reservation, and one from an earlier window blocks nothing', () => {
  const { folder, options } = expiredCache(['old']);
  const now = Date.now();
  const held = reserveSessionFile(folder, MERGED_HEADS.name, { windowMs: 60_000, now });
  let calls = 0;
  assert.deepEqual(cachedValue({ ...options, now, refresh: () => ++calls && ['new'] }), { value: ['old'], stale: true });
  assert.equal(calls, 0, 'another process is recording its attempt');
  assert.equal(JSON.parse(readFileSync(path.join(folder, MERGED_HEADS.name), 'utf8')).attemptAt < now - 60_000, true, 'no attempt recorded');
  const next = now + 60_000;
  assert.deepEqual(cachedValue({ ...options, now: next, refresh: () => ['new'] }), { value: ['new'], stale: false }, 'a killed process blocks only its own window');
  held();
  assert.deepEqual(readdirSync(folder), [MERGED_HEADS.name], 'each reservation removed by its creator');
  const { attemptAt } = JSON.parse(readFileSync(path.join(folder, MERGED_HEADS.name), 'utf8'));
  const earlier = cachedValue({ ...options, now: attemptAt - 1000, refresh: () => assert.fail('a process whose clock read came first') });
  assert.deepEqual(earlier, { value: ['new'], stale: false }, 'an attempt just after `now` is inside the window');
  assert.deepEqual(cachedValue({ ...options, now: attemptAt - 61_000, refresh: () => ['back'] }), { value: ['back'], stale: false }, 'a clock a window back refreshes');
});

test('processes that start together on an expired cache start one refresh between them', async () => {
  const { folder } = expiredCache(['old']);
  const go = path.join(folder, 'go');
  const log = path.join(folder, 'refreshes.log');
  // One clock read for all, inside one fixed window: readers either side of a boundary may each refresh, as documented.
  const now = Math.floor(Date.now() / 60_000) * 60_000 + 30_000;
  const script = `
    import { appendFileSync, existsSync } from 'node:fs';
    import { cachedValue } from ${JSON.stringify(path.join(LIB, 'session-cached-value.mjs'))};
    while (!existsSync(${JSON.stringify(go)}));
    const result = cachedValue({ folder: ${JSON.stringify(folder)}, name: ${JSON.stringify(MERGED_HEADS.name)}, windowMs: 60_000, cap: 1024, now: ${now},
      isValue: Array.isArray, refresh: () => { appendFileSync(${JSON.stringify(log)}, 'x'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); return ['new']; } });
    process.stdout.write(JSON.stringify(result));`;
  const children = Array.from({ length: 8 }, () => spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] }));
  const results = children.map((child) => new Promise((resolve) => {
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('exit', (code) => resolve({ code, out }));
  }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  writeFileSync(go, '');
  const done = await Promise.all(results);
  assert.deepEqual(done.map(({ code }) => code), Array(8).fill(0));
  assert.equal(readFileSync(log, 'utf8'), 'x', 'one refresh');
  const answers = done.map(({ out }) => JSON.parse(out));
  assert.equal(answers.filter((each) => each.stale === false).length, 1);
  assert.ok(answers.every((each) => each.stale === false || each.value[0] === 'old'), 'the others give the stored value, stale');
});

test('a state folder in any checkout of the repository gets no session folder: a nested project`s, or one in another worktree', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[4]);
  const refused = (cwd) => {
    const { json, status } = env.run(['--session', ID, '--transcript', transcript], { cwd });
    assert.equal(status, 0);
    assert.deepEqual([json.handoff, json.lessons, json.audits, json.progress, json.review], [null, null, null, null, null]);
    assert.deepEqual(json.errors, ['handoff', 'prs', 'lessons', 'worktrees', 'audits', 'links', 'progress', 'review']);
  };
  // A project in a subfolder: a relative state.dir resolves against the repository root, inside the checkout.
  const sub = path.join(env.dir, 'sub');
  mkdirSync(path.join(sub, '.aidrian'), { recursive: true });
  writeFileSync(path.join(sub, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  refused(sub);
  assert.equal(existsSync(path.join(env.dir, '.state')), false, 'nothing is written at the repository root');
  // A state folder in a linked worktree, which is no checkout of the project's own.
  const tree = path.join(env.base, 'tree');
  git(env.dir, 'worktree', 'add', '-q', '-b', 'feat/x', tree);
  writeFileSync(path.join(env.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: path.join(tree, '.state') } }));
  refused(env.dir);
  assert.equal(existsSync(path.join(tree, '.state')), false, 'nothing is written in the other worktree');
});

test('an origin git reads as a folder, such as vendor/mirror.git, starts no gh call', (t) => {
  for (const origin of ['vendor/mirror.git', 'acme/notes']) {
    const env = withWorktree(t, { origin });
    const { json } = env.run(['--session', ID]);
    assert.deepEqual(ghCalls(env.log), [], origin);
    assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: null }, origin);
    assert.deepEqual(json.errors, [], 'a local remote is unsupported, not failed');
  }
});

test('worktrees reads origin as git fetches from it: its first URL, after an insteadOf rewrite', (t) => {
  // Two URLs: git fetches from the first, and `git config --get` would give the last.
  const two = withWorktree(t);
  git(two.dir, 'config', '--add', 'remote.origin.url', 'https://github.com/acme/second.git');
  assert.equal(two.run(['--session', ID]).json.worktrees.mergedNotCleaned, 1);
  assert.deepEqual(ghCalls(two.log).at(-1).slice(-2), ['--repo', 'github.com/acme/notes'], 'the first URL');
  // A rewrite git applies before it fetches: the repository it names, not the one written.
  const rewritten = withWorktree(t);
  git(rewritten.dir, 'config', 'url.https://github.com/acme/real.git.insteadOf', 'https://github.com/acme/notes.git');
  assert.equal(rewritten.run(['--session', ID]).json.worktrees.mergedNotCleaned, 1);
  assert.deepEqual(ghCalls(rewritten.log).at(-1).slice(-2), ['--repo', 'github.com/acme/real'], 'the rewritten URL');
});

test('worktrees reads origin in the checkout that asks, where that checkout`s own config applies', (t) => {
  const env = withWorktree(t);
  // A rewrite in the linked worktree's own config: git fetches there from acme/tree, and from acme/notes in main.
  git(env.dir, 'config', 'extensions.worktreeConfig', 'true');
  git(env.tree, 'config', '--worktree', 'url.https://github.com/acme/tree.git.insteadOf', 'https://github.com/acme/notes.git');
  const { json } = env.run(['--session', ID], { cwd: env.tree });
  assert.deepEqual(json.worktrees, { owned: 1, mergedNotCleaned: 1 });
  assert.deepEqual(ghCalls(env.log).at(-1).slice(-2), ['--repo', 'github.com/acme/tree'], 'the worktree`s origin, not main`s');
});

test('the merged-heads cache is bound to origin`s repository: once origin moves, the heads it holds are none', (t) => {
  const env = withWorktree(t);
  // An explicit state folder, which origin's URL does not move, and the same session id.
  const fixed = path.join(env.base, 'fixed-state');
  writeFileSync(path.join(env.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: fixed } }));
  assert.equal(env.run(['--session', ID]).json.worktrees.mergedNotCleaned, 1);
  git(env.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  const moved = env.run(['--session', ID]).json;
  assert.deepEqual(moved.worktrees, { owned: 1, mergedNotCleaned: null }, 'inside the window, no other repository`s heads');
  assert.ok(moved.errors.includes('worktrees'));
  const cache = path.join(fixed, 'sessions', ID, MERGED_HEADS.name);
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }));
  // A gh that fails at once, `status: 1`: the refresh fails on gh's answer, not on a 200 ms deadline that a loaded
  // machine's start of the fake gh outlasts before it logs the call this test reads.
  fakeGh(path.join(env.base, 'bin'), { log: env.log, status: 1 });
  const failed = env.run(['--session', ID]).json;
  assert.deepEqual(failed.worktrees, { owned: 1, mergedNotCleaned: null }, 'a failed refresh shows no other repository`s heads as stale');
  assert.deepEqual(ghCalls(env.log).at(-1).slice(-2), ['--repo', 'github.com/acme/other']);
});

test('project discovery is killed at git`s limit, even by a git that ignores SIGTERM', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = path.join(env.base, 'stubborn');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --git-common-dir "*) trap '' TERM; exec sleep 20;; esac\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, 'git'), 0o755);
  const { status, ms, json } = env.run(['--session', ID], { extraEnv: { PATH: `${bin}${path.delimiter}${env.env.PATH}` } });
  assert.equal(status, 0);
  assert.ok(ms < 10_000, `${ms} ms`);
  assert.ok(json.errors.every((name) => SECTIONS.includes(name)));
});

test('a state folder every user may write gives no lessons, audits, progress, or review section, as it gives no session folder', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const state = env.projectState();
  mkdirSync(path.join(state, 'lessons'), { recursive: true });
  writeFileSync(path.join(state, 'lessons/inbox.jsonl'), '');
  assert.deepEqual(env.run().json.errors, [], 'the user`s own folder is read');
  chmodSync(state, 0o777);
  t.after(() => chmodSync(state, 0o700));
  const { json, status } = env.run();
  assert.equal(status, 0);
  assert.deepEqual([json.lessons, json.audits, json.progress], [null, null, null]);
  assert.deepEqual(json.errors, ['lessons', 'audits', 'progress']);
  const session = env.run(['--session', ID]).json;
  assert.deepEqual([session.prs, session.review], [null, null], 'nor a pull request ledger read, and so no record of one');
  assert.deepEqual(session.errors, ['prs', 'lessons', 'worktrees', 'audits', 'links', 'progress', 'review']);
  assert.equal(existsSync(path.join(state, 'sessions', ID)), false);
});

test('a named pipe at the lesson inbox or the audits triage file fails that section alone, without waiting', { skip: WITHOUT_POSIX }, (t) => {
  for (const [file, name] of [['lessons/inbox.jsonl', 'lessons'], ['audits/triage.json', 'audits']]) {
    const env = setup(t);
    const at = path.join(env.projectState(), file);
    mkdirSync(path.dirname(at), { recursive: true });
    spawnSync('mkfifo', [at]);
    const { json, status, ms } = env.run();
    assert.equal(status, 0, name);
    assert.ok(ms < 10_000, `${name}: ${ms} ms`);
    assert.equal(json[name], null);
    assert.deepEqual(json.errors, [name]);
  }
});

// The prs section. A project with no origin unless `options` names one, so the merged-heads read starts no call, with a
// fake gh that logs each call's arguments, folder, stdin, and GH_HOST to `calls()`, answers a list of merged pull
// requests with none, and anything else with what `answer` last set.
function withLedger(t, options = {}) {
  const env = setup(t, options);
  const answerFile = path.join(env.base, 'answer.json');
  ghWrapper(path.join(env.base, 'bin'), `const fs = require('node:fs');\n` +
    `const input = process.argv.includes('--input') ? fs.readFileSync(0, 'utf8') : null;\n` +
    `fs.appendFileSync(${JSON.stringify(env.log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), input, ghHost: process.env.GH_HOST ?? null }) + '\\n');\n` +
    `const { text, status, delay } = process.argv.includes('list') ? { text: '[]', status: 0, delay: 0 } : JSON.parse(fs.readFileSync(${JSON.stringify(answerFile)}, 'utf8'));\n` +
    `setTimeout(() => { process.stdout.write(text); process.exitCode = status; }, delay);\n`);
  const answer = (value, { status = 0, delay = 0 } = {}) => writeFileSync(answerFile, JSON.stringify({ text: typeof value === 'string' ? value : JSON.stringify(value), status, delay }));
  answer({ data: {} });
  env.run(['--session', ID]);
  const folder = path.join(env.projectState(), 'sessions', ID);
  const ledger = (rows) => writeFileSync(path.join(folder, 'prs.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''), { mode: 0o600 });
  return { ...env, folder, answer, ledger, calls: () => ghCalls(env.log), spawns: () => ghSpawns(env.log) };
}

// One ledger row, `minute` minutes past a fixed hour, in the project's folder unless it names another.
const ledgerRow = (dir, fields, minute = 0) => ({
  at: new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString(), agentId: null, kind: 'pushed', forge: 'github', host: 'github.com',
  path: 'acme/notes', number: null, branch: null, cwd: dir, ...fields,
});
// The head commit GitHub answers for prNode, as its GitObjectID: 40 hex, the shape the row's `head` keeps.
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
// Origin's URL for the repository every node below names, which a test of the tie configures: the tie's other half is
// the repository the checkout fetches from, so a plan in a checkout with no origin is tied to nothing
// (docs/handoff.md#the-tie).
const ORIGIN = 'https://github.com/acme/notes.git';
const prNode = (number, fields = {}) => ({
  number, title: `Change ${number}`, url: `https://github.com/acme/notes/pull/${number}`, isDraft: false, state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED',
  createdAt: '2026-11-18T09:00:00Z', headRefName: 'feat/x', headRefOid: HEAD, headRepository: { name: 'notes', owner: { login: 'acme' } }, repository: { name: 'notes', owner: { login: 'acme' } },
  reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: 'SUCCESS', count: 2 }], statusContextCountsByState: [] } } } }] },
  ...fields,
});
const PR_ROW = { forge: 'github', host: 'github.com', repo: 'acme/notes', number: 7, title: 'Change 7', url: 'https://github.com/acme/notes/pull/7', isDraft: false, state: 'open',
  mergeable: true, reviewDecision: 'approved', unresolvedThreads: 0, checks: { passed: 2, failed: 0, pending: 0, skipped: 0 }, head: HEAD, headBranch: 'feat/x', inherited: false };

test('prs: a pushed and a created row of one pull request give one entry and 1 PR; three touched rows of one branch send one ref', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, turnsOf('handoff-cost')[0]);
  const madeUp = path.join(env.base, 'made', 'up');
  env.ledger([
    ledgerRow(env.dir, { kind: 'pushed', branch: 'feat/x' }, 1),
    ledgerRow(env.dir, { kind: 'created', number: 7 }, 2),
    ...[3, 4, 5].map((minute) => ledgerRow(minute === 4 ? madeUp : env.dir, { kind: 'touched', branch: 'feat/y' }, minute)),
  ]);
  env.answer({ data: { r0: { pullRequests: { nodes: [] }, parent: null }, r1: { pullRequest: prNode(7) }, r2: { pullRequests: { nodes: [prNode(7)] }, parent: null } } });
  const { json } = env.run(['--session', ID, '--transcript', transcript], { extraEnv: { GH_HOST: 'ghe.example.test' } });
  assert.deepEqual(json.prs, [PR_ROW]);
  assert.deepEqual(json.errors, []);
  const [call, ...more] = env.calls();
  assert.deepEqual(more, [], 'one forge call for the whole ledger');
  assert.deepEqual(call.args, ['api', 'graphql', '--hostname', 'github.com', '--input', '-'], 'the constant host, whatever GH_HOST says');
  assert.equal(call.ghHost, 'ghe.example.test');
  assert.ok(!call.args.includes('ghe.example.test'));
  assert.equal(call.cwd, env.dir, 'the forge runs in the session`s folder, never in one a ledger row names');
  assert.equal(existsSync(madeUp), false);
  assert.deepEqual(JSON.parse(call.input).variables, { o0: 'acme', n0: 'notes', b0: 'feat/y', o1: 'acme', n1: 'notes', p1: 7, o2: 'acme', n2: 'notes', b2: 'feat/x' });
  assert.match(env.run(['--session', ID, '--transcript', transcript, '--line']).stdout, /^\d\.\dx · PR ✓1 ✗0 ⏳0 · #7\n$/u);
  assert.equal(env.calls().length, 1, 'the second snapshot reads the cache');
  for (const name of [PRS_CACHE.name, 'usage.json']) assert.equal(statSync(path.join(env.folder, name)).mode & 0o777, 0o600, name);
  assert.deepEqual(readdirSync(env.folder).filter((name) => name.endsWith('.tmp')), [], 'written by a temporary file and a rename');
});

test('prs on answers recorded from GitHub: one repository that does not resolve leaves the other rows and no error', { skip: WITHOUT_POSIX }, (t) => {
  const recorded = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/forges/github/changes-state.json'), 'utf8'));
  const env = withLedger(t);
  env.ledger(recorded.refs.map(({ path: repo, number, branch }, index) => ledgerRow(env.dir, { kind: number === null ? 'pushed' : 'touched', path: repo, number, branch }, 50 - index)));
  env.answer(recorded.answer, { status: recorded.status });
  const { json } = env.run(['--session', ID]);
  assert.deepEqual(json.prs.map(({ repo, number }) => `${repo}#${number}`), ['cli/cli#15035', 'nodejs/node#66655'], 'the fork`s branch and the number give one entry');
  assert.deepEqual(json.errors, []);
  assert.ok(!JSON.stringify(json).includes('Could not resolve'), 'no error text');
  assert.equal(env.calls().length, 1);
  assert.deepEqual(json.prs.filter(({ state }) => state === 'open'), []);
  assert.equal(env.run(['--session', ID, '--line']).stdout, '\n', 'both are merged or closed, so the line names neither');
  const reopened = withLedger(t);
  reopened.ledger(recorded.refs.map(({ path: repo, number, branch }, index) => ledgerRow(reopened.dir, { kind: number === null ? 'pushed' : 'touched', path: repo, number, branch }, 50 - index)));
  reopened.answer(JSON.parse(JSON.stringify(recorded.answer).replace(/"state":"(?:MERGED|CLOSED)"/gu, '"state":"OPEN"')), { status: recorded.status });
  assert.match(reopened.run(['--session', ID, '--line']).stdout, /^PRs ✓\d ✗\d ⏳\d · a#15035, b#66655\n$/u, 'cli/cli sorts before nodejs/node');
});

test('prs: rows on gitlab.com or a made-up host show as unsupported, with no gh call, after the snapshot`s own checks', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([
    ledgerRow(env.dir, { host: 'gitlab.com', number: 3 }, 1),
    ledgerRow(env.dir, { host: 'git.example.test', path: 'team/sub/notes', branch: 'feat/x' }, 2),
    ledgerRow('relative/folder', { host: 'gitlab.com', number: 4 }, 3),
    ledgerRow(env.dir, { host: 'gitlab.com', number: 0 }, 4),
    ledgerRow(env.dir, { host: 'gitlab.com', branch: 'a..b' }, 5),
  ]);
  const { json } = env.run(['--session', ID]);
  const unknown = { title: null, url: null, isDraft: null, state: null, mergeable: null, reviewDecision: null, unresolvedThreads: null, checks: null, head: null, headBranch: null, unsupported: true, inherited: false };
  assert.deepEqual(json.prs, [{ host: 'git.example.test', repo: 'team/sub/notes', number: null, ...unknown }, { host: 'gitlab.com', repo: 'acme/notes', number: 3, ...unknown }]);
  assert.deepEqual([json.errors, env.calls()], [[], []]);
  assert.equal(env.run(['--session', ID, '--line']).stdout, 'PRs ✓0 ✗0 ⏳0 · #3, +1\n');
});

test('prs: a forge title and check state holding control, bidi, zero-width, and tag characters reach neither --json nor --line', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  const hostile = '\u001b]52;c;eA==\u0007\u001b[2J\u202e\u200f\u200b\u2060\ufeff\u{E0041}\u0085\u2028';
  const rollup = { checkRunCountsByState: [{ state: `RUN${hostile}`, count: 1 }], statusContextCountsByState: [{ state: 'FAILURE', count: 1 }] };
  env.answer({ data: { r0: { pullRequest: prNode(7, { title: `Fix ${hostile}it`, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: rollup } } }] } }) } } });
  const json = env.run(['--session', ID]);
  const line = env.run(['--session', ID, '--line']);
  assert.equal(json.json.prs[0].title, 'Fix ]52;c;eA==[2Jit');
  assert.equal(line.stdout, 'PR ✓0 ✗1 ⏳0 · #7\n');
  for (const out of [json.stdout, line.stdout]) {
    assert.match(out, CLEAN);
    assert.doesNotMatch(out, /[\u202e\u200f\u200b\u2060\ufeff\u2028]|\u{E0041}/u);
  }
});

test('prs: a cached row`s key the docs do not name, at the top or inside checks, never reaches --json', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  assert.deepEqual(env.run(['--session', ID]).json.prs, [PR_ROW]);
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  const hostile = 'x\u202e\u009b2J';
  const [row] = stored.value.rows;
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...row, smuggled: hostile, checks: { ...row.checks, smuggled: hostile }, stale: hostile, unsupported: hostile, inherited: 'yes' }] } }), { mode: 0o600 });
  const { json, stdout } = env.run(['--session', ID]);
  assert.deepEqual(json.prs, [{ ...PR_ROW, stale: false, unsupported: false }], 'the documented keys alone, checks its four counts, and each flag a boolean');
  assert.equal(env.calls().length, 1, 'the cached row was read, with no new forge call');
  assert.ok(!stdout.includes('smuggled') && !/[\u202e\u009b]/u.test(stdout), 'neither key nor its text shows');
});

// The row's `head`, the pull request's head commit: asked for on the fragment the one batched read already sends, kept
// in the one full-commit shape a review record is read by, and absent from a cache an older plugin wrote. A reader
// tells a stale review from a current one by it, so text of any other shape makes the row no row rather than pass on.
test('prs: the pull request`s head commit shows as head, in its one shape alone, and a cache without it still reads', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  assert.deepEqual(env.run(['--session', ID]).json.prs, [PR_ROW], 'the head commit reaches --json as `head`');
  assert.match(JSON.parse(env.calls().at(-1).input).query, /headRefOid/u, 'one more field on the fragment, not a second read');
  assert.equal(env.calls().length, 1);
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  assert.equal(stored.value.rows[0].head, HEAD, 'the cache holds the commit the forge answered');
  const cachedHead = (head) => {
    const row = { ...stored.value.rows[0] };
    if (head === undefined) delete row.head;
    else row.head = head;
    writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [row] } }), { mode: 0o600 });
    return env.run(['--session', ID]).json;
  };
  const older = cachedHead(undefined);
  assert.deepEqual(older.prs, [Object.fromEntries(Object.entries(PR_ROW).filter(([key]) => key !== 'head'))],
    'a cache an older plugin wrote holds no head: the entry still reads, and shows none');
  assert.deepEqual(older.errors, []);
  const nulled = cachedHead(null);
  assert.deepEqual([nulled.prs, nulled.errors], [[{ ...PR_ROW, head: null }], []], 'null, which the adapter writes when the forge gives no string, the entry keeps');
  for (const junk of ['nope', `${HEAD}9`, HEAD.slice(0, 7), ` ${HEAD}`, HEAD.replace('a', 'g'), 7, true, { oid: HEAD }, [HEAD]]) {
    const bad = cachedHead(junk);
    assert.deepEqual([bad.prs, bad.errors], [null, ['prs', 'review']], `${JSON.stringify(junk)} is no head, so no row, and the cache answers none of the refs`);
  }
  assert.equal(env.calls().length, 1, 'every read above took the cache, inside the minute');
  writeFileSync(cache, JSON.stringify({ ...stored, attemptAt: Date.now() - 120_000 }), { mode: 0o600 });
  env.answer({ data: { r0: { pullRequest: prNode(7, { headRefOid: null }) } } });
  const answered = env.run(['--session', ID]).json;
  assert.deepEqual([answered.prs, answered.errors], [[{ ...PR_ROW, head: null }], []], 'a forge answer with no string for the head gives null, and the row still shows');
  assert.equal(env.calls().length, 2);
});

test('prs: a warm cache shows its rows only for refs the ledger still selects, stale when one has no answer, and 25 entries at most', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  const numbered = [1, 2, 3, 4, 5].map((number) => ledgerRow(env.dir, { kind: 'created', number }, number));
  env.ledger(numbered);
  env.answer({ data: Object.fromEntries([5, 4, 3, 2, 1].map((number, index) => [`r${index}`, { pullRequest: prNode(number) }])) });
  assert.deepEqual(env.run(['--session', ID]).json.prs.map(({ number }) => number), [5, 4, 3, 2, 1]);
  // 23 rows of an unsupported host and one new pull request, newer than all five: the newest 25 keep #5 alone of them.
  const unsupported = Array.from({ length: 23 }, (_, index) => ledgerRow(env.dir, { host: 'gitlab.com', number: 100 + index }, 10 + index));
  env.ledger([...numbered, ...unsupported, ledgerRow(env.dir, { kind: 'created', number: 6 }, 40)]);
  const { json } = env.run(['--session', ID]);
  assert.equal(env.calls().length, 1, 'inside the window: the cache, with no new forge call');
  const shown = json.prs.filter((each) => !each.unsupported);
  assert.deepEqual(shown.map(({ number, stale }) => [number, stale]), [[5, true]], 'the evicted #1 to #4 are not shown; #6 has no answer yet, so #5 shows stale');
  assert.ok(json.prs.length <= 25, `${json.prs.length} entries`);
  assert.deepEqual(json.errors, []);
});

test('prs: a cache that answers none of the refs the ledger selects fails the section, inside the window and past a deadline', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 1 })]);
  env.answer({ data: { r0: { pullRequest: prNode(1) } } });
  assert.deepEqual(env.run(['--session', ID]).json.prs.map(({ number }) => number), [1]);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 6 }, 1)]);
  const inside = env.run(['--session', ID]).json;
  assert.deepEqual([inside.prs, inside.errors, env.calls().length], [null, ['prs', 'review'], 1], 'inside the window: no call, and no answer for #6');
  const cache = path.join(env.folder, PRS_CACHE.name);
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }));
  env.answer({ data: {} }, { delay: 5000 });
  const late = env.run(['--session', ID, '--deadline-ms', '200']).json;
  assert.deepEqual([late.prs, late.errors], [null, ['prs', 'review']], 'a refresh past the deadline');
});

test('prs: a cached url other than the one the adapter builds for the row shows as null', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { url: 'https://github.com/Acme/Notes/pull/7', repository: { name: 'Notes', owner: { login: 'Acme' } } }) } } });
  assert.equal(env.run(['--session', ID]).json.prs[0].url, 'https://github.com/Acme/Notes/pull/7', 'GitHub`s own, in its own letter case');
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  const tampered = (url) => {
    writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...stored.value.rows[0], url }] } }), { mode: 0o600 });
    return env.run(['--session', ID]).json.prs[0].url;
  };
  assert.equal(tampered('https://evil.example/acme/notes/pull/7'), null, 'another host');
  assert.equal(tampered('https://github.com/acme/notes/pull/8'), null, 'another number');
  assert.equal(tampered('https://github.com/acme/notes/pull/7\u202e'), null, 'a hidden character');
  assert.equal(tampered('https://github.com/acme/notes/pull/7'), 'https://github.com/acme/notes/pull/7');
  assert.equal(env.calls().length, 1, 'each read the cache');
});

test('prs: results cache 60s; past the deadline the cached rows are stale, and with no cache the section fails; no row gives []', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  assert.deepEqual(env.run(['--session', ID]).json.prs, [PR_ROW]);
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...stored, attemptAt: Date.now() - 120_000 }));
  env.answer({ data: {} }, { delay: 5000 });
  const late = env.run(['--session', ID, '--deadline-ms', '200']);
  // What the snapshot asked of the late gh, recorded in its own process before the spawn: the 200 ms deadline and SIGKILL.
  // Load cannot change what is asked, so no wall time is compared; 'a gh that ignores SIGTERM' shows the kill lands.
  assert.deepEqual((({ timeout, killSignal }) => ({ timeout, killSignal }))(ghSpawned(env.log).at(-1)), { timeout: 200, killSignal: 'SIGKILL' });
  assert.deepEqual(late.json.prs, [{ ...PR_ROW, stale: true }]);
  assert.deepEqual(late.json.errors, []);
  // Calls the snapshot made, counted in its process: the 200 ms deadline can stop a slowly started gh before it logs one.
  assert.equal(env.spawns(), 2);
  assert.deepEqual(env.run(['--session', ID]).json.prs, [{ ...PR_ROW, stale: true }]);
  assert.equal(env.spawns(), 2, 'after a refresh that hit the deadline, the next snapshot in the window starts no gh call');
  rmSync(cache);
  const cold = env.run(['--session', ID, '--deadline-ms', '200']);
  assert.deepEqual([cold.json.prs, cold.json.errors], [null, ['prs', 'review']], 'no cache: the section fails');
  rmSync(cache);
  env.ledger([]);
  assert.deepEqual([env.run(['--session', ID]).json.prs, env.spawns()], [[], 3], 'a ledger with no row: no call');
  env.ledger([ledgerRow(env.dir, { branch: 'feat/none' })]);
  env.answer({ data: { r0: { pullRequests: { nodes: [] }, parent: null } } });
  const none = env.run(['--session', ID]).json;
  assert.deepEqual([none.prs, none.errors], [[], []], 'rows that resolve to no pull request');
  env.answer('not json', { status: 1 });
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }));
  const broken = env.run(['--session', ID]).json;
  assert.deepEqual([broken.prs, broken.errors], [[], []], 'an answer that does not parse keeps the cached value, stale');
});

test('prs: a named pipe at prs.jsonl fails the section, one at prs-cache.json is no cache, each without waiting', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  spawnSync('mkfifo', [path.join(env.folder, 'prs.jsonl')]);
  const piped = env.run(['--session', ID]);
  assert.ok(piped.ms < 10_000, `${piped.ms} ms`);
  assert.deepEqual([piped.json.prs, piped.json.errors, piped.json.tickets], [null, ['prs', 'tickets', 'review'], []]);
  rmSync(path.join(env.folder, 'prs.jsonl'));
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  const cache = path.join(env.folder, PRS_CACHE.name);
  spawnSync('mkfifo', [cache]);
  const discarded = env.run(['--session', ID]);
  assert.ok(discarded.ms < 10_000, `${discarded.ms} ms`);
  assert.deepEqual(discarded.json.prs, [PR_ROW], 'read as no cache, so the forge is asked');
  assert.equal(lstatSync(cache).isFile(), true, 'replaced by the session`s own file');
});

test('prs: a symlinked prs.jsonl and a symlinked session folder receive no write', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  const target = path.join(env.base, 'elsewhere.jsonl');
  writeFileSync(target, `${JSON.stringify(ledgerRow(env.dir, { kind: 'created', number: 7 }))}\n`, { mode: 0o600 });
  symlinkSync(target, path.join(env.folder, 'prs.jsonl'));
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  const linked = env.run(['--session', ID]).json;
  assert.deepEqual([linked.prs, linked.errors, linked.tickets], [null, ['prs', 'tickets', 'review'], []]);
  assert.deepEqual([readFileSync(target, 'utf8').split('\n').length, env.calls().length], [2, 0]);
  const elsewhere = path.join(env.base, 'folder-elsewhere');
  mkdirSync(elsewhere, { mode: 0o700 });
  writeFileSync(path.join(elsewhere, 'prs.jsonl'), readFileSync(target), { mode: 0o600 });
  symlinkSync(elsewhere, path.join(env.projectState(), 'sessions', 'linked-1'));
  const folder = env.run(['--session', 'linked-1']).json;
  assert.deepEqual([folder.prs, folder.errors.includes('prs')], [null, true]);
  assert.deepEqual(readdirSync(elsewhere), ['prs.jsonl'], 'no cache or temporary file is written through the symlink');
});

// The review section (docs/handoff.md#review-stage). This machine's record of one pull request is one file a repository
// and number under the state folder's `reviews/`, which the section names from the `prs` row and never lists.
const recordsOf = (env) => path.join(env.projectState(), 'reviews');
// A record as the review engine writes one (lib/review/state.mjs emptyState), for #7 of acme/notes.
const record = ({ rounds = [], outcome = null, pending = [], ...rest } = {}) => ({
  version: 1, revision: 0, pr: 7, repo: 'acme/notes', rounds, passes: {}, signoffs: {}, overrides: [], failures: {}, outcome, pending, ...rest,
});
// Writes `value` as this machine's record file of #7, and gives its path. `name` writes it under another name.
function writeRecord(env, value, name = 'pr-7-review-acme--notes.json') {
  mkdirSync(recordsOf(env), { recursive: true, mode: 0o700 });
  const file = path.join(recordsOf(env), name);
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  return file;
}
// A head commit that is not HEAD, in the same 40-hex shape: the pull request moved to it, or the record is for it.
const MOVED = 'f'.repeat(40);
const AT = '2026-11-18T10:05:00Z';
// A session whose ledger names #7 of acme/notes, its forge answer cached, with `github.maxReviewRounds` of 7 so the
// section's `maxRounds` is read from config and not from the default of 3.
function withRecordSession(t, options = {}) {
  const env = withLedger(t, { config: { github: { maxReviewRounds: 7 } }, ...options });
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  assert.deepEqual(env.run(['--session', ID]).json.prs, [PR_ROW], 'the pull request the record belongs to');
  return env;
}
// The review section of one snapshot of `env`, with `errors`.
const reviewOf = (env) => {
  const { json } = env.run(['--session', ID]);
  return { review: json.review, errors: json.errors };
};

test('review: the record of the session`s newest own open pull request reaches --json, with every row of the stage ladder', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  assert.deepEqual(reviewOf(env), { review: null, errors: [] }, 'no record file: null, and errors does not name it');
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  assert.deepEqual(reviewOf(env), {
    review: { pr: 7, repo: 'acme/notes', tied: false, stage: 'open', round: 1, maxRounds: 7, open: 3, owed: 0, outcome: 'fix_required', headMoved: false, fresh: true },
    errors: [],
  }, 'the record`s own numbers, its outcome word, maxRounds from config, and the repository the record is named by');
  const stageOf = (fields) => {
    writeRecord(env, record(fields));
    const { review, errors } = reviewOf(env);
    assert.deepEqual(errors, [], JSON.stringify(fields));
    return { stage: review.stage, open: review.open, owed: review.owed, headMoved: review.headMoved, round: review.round };
  };
  const owedEntry = { kind: 'review', head: HEAD, at: AT, by: 'code-reviewer', id: 'r1' };
  assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: MOVED, at: AT } }),
    { stage: 'head_moved', open: 3, owed: 0, headMoved: true, round: 1 },
    'head_moved leads: the 3 open findings describe a commit the branch no longer carries, so the stage guards them');
  assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT, open: 2 }], outcome: { status: 'fix_required', head: HEAD, at: AT }, pending: [owedEntry] }),
    { stage: 'open', open: 2, owed: 1, headMoved: false, round: 1 }, 'open comes before owed');
  assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT }], outcome: { status: 'round_limit', head: HEAD, at: AT }, pending: [owedEntry] }),
    { stage: 'owed', open: null, owed: 1, headMoved: false, round: 1 }, 'owed comes before stopped');
  for (const status of ['round_limit', 'blocked_quota', 'incomplete']) {
    assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT }], outcome: { status, head: HEAD, at: AT } }),
      { stage: 'stopped', open: null, owed: 0, headMoved: false, round: 1 }, status);
  }
  for (const status of ['received', 'none_needed']) {
    assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT }, { head: HEAD, at: AT }], outcome: { status, head: HEAD, at: AT } }),
      { stage: 'reviewed', open: null, owed: 0, headMoved: false, round: 2 }, status);
  }
  assert.deepEqual(stageOf({ rounds: [{ head: HEAD, at: AT }], outcome: { status: 'dispatch', head: HEAD, at: AT } }),
    { stage: null, open: null, owed: 0, headMoved: false, round: 1 }, 'a round and nothing to say about it: no stage');
  assert.deepEqual(stageOf({}), { stage: null, open: null, owed: 0, headMoved: null, round: 0 }, 'a record with no round at all');
  // An entry another repository's record adopted, and one already answered, are not owed here.
  assert.equal(stageOf({ rounds: [{ head: HEAD, at: AT }], pending: [{ ...owedEntry, moved: true }, { ...owedEntry, id: 'r2', answered: { at: AT } }] }).owed, 0);
  // `outcome` is the one string a record file supplies, so it passes displayText as every string from a file does.
  const hostile = '\u001b]52;c;eA==\u0007\u001b[2Jre\u202e\u200fceived\u2060';
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT }], outcome: { status: hostile, head: HEAD, at: AT } }));
  const { stdout } = env.run(['--session', ID]);
  assert.deepEqual([JSON.parse(stdout).review.outcome, JSON.parse(stdout).review.stage], [']52;c;eA==[2Jreceived', null]);
  assert.match(stdout, CLEAN);
  assert.doesNotMatch(stdout, /[\u202e\u200f\u2060]/u);
  assert.equal(env.calls().length, 1, 'every read above took the warm prs cache: the record read starts no forge call');
});

// `headMoved` is **null, never false**, where either head is missing: a head that was not read is an unknown, not a
// match, so no stage of `head_moved` may come from one.
test('review: a missing head on either side makes headMoved null, and no head_moved is derived from a null', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  const rounds = [{ head: HEAD, at: AT, open: 4 }];
  writeRecord(env, record({ rounds, outcome: { status: 'fix_required', at: AT } }));
  const outcomeless = reviewOf(env).review;
  assert.deepEqual([outcomeless.headMoved, outcomeless.stage], [null, 'open'], 'an outcome with no head: unknown, and the ladder falls through');
  writeRecord(env, record({ rounds }));
  assert.deepEqual(reviewOf(env).review.headMoved, null, 'no outcome recorded yet');
  // A cache an older plugin wrote holds no `head` for the row, so the pull request`s own side is missing.
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  const row = { ...stored.value.rows[0] };
  delete row.head;
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [row] } }), { mode: 0o600 });
  writeRecord(env, record({ rounds, outcome: { status: 'fix_required', head: MOVED, at: AT } }));
  const older = reviewOf(env);
  assert.deepEqual([older.review.headMoved, older.review.stage], [null, null],
    'the record names another commit, and the row names none: unknown, so never head_moved');
  assert.deepEqual([older.errors, older.review.open], [[], null], 'the open count is gated on that same head, so it is unknown too');
  assert.equal(JSON.stringify(older.review).includes('head_moved'), false);
  // Two spellings of one commit are one commit: the record`s short prefix of the row`s head is no move.
  writeFileSync(cache, JSON.stringify(stored), { mode: 0o600 });
  writeRecord(env, record({ rounds, outcome: { status: 'received', head: HEAD.slice(0, 7), at: AT } }));
  assert.deepEqual(reviewOf(env).review.headMoved, false, 'a 7-character prefix of the head is the same commit');
  // The row's head is held to a shape and not to one spelling: `SHA_FULL` folds letter case (isHead in
  // lib/session-prs.mjs) and `sameCommit` does not, so an uppercase spelling of the commit the record holds in
  // lowercase reads as a head that moved, and the open count gated on that head reads as unknown. No forge adapter
  // writes one — GitHub's `headRefOid` is a `GitObjectID!`, always lowercase — and this is the safe direction.
  const upper = { ...stored.value.rows[0], head: HEAD.toUpperCase() };
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [upper] } }), { mode: 0o600 });
  writeRecord(env, record({ rounds, outcome: { status: 'received', head: HEAD, at: AT } }));
  const cased = reviewOf(env);
  assert.deepEqual([cased.review.headMoved, cased.review.stage, cased.review.open, cased.errors], [true, 'head_moved', null, []],
    'an uppercase spelling of the same commit is a row, and reads as a head that moved: stale rather than current');
});

test('review: a record file that cannot be read names review in errors; one that is no record of the pull request does not', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  const file = path.join(recordsOf(env), 'pr-7-review-acme--notes.json');
  const planted = (make) => {
    rmSync(file, { force: true, recursive: true });
    mkdirSync(recordsOf(env), { recursive: true, mode: 0o700 });
    make(file);
    const read = reviewOf(env);
    rmSync(file, { force: true, recursive: true });
    return read;
  };
  const failed = { review: null, errors: ['review'] };
  const fifo = (at) => {
    // process-proof: only a real FIFO at the record's own name shows the record read refuses one rather than waiting on its open
    spawnSync('mkfifo', [at]);
  };
  assert.deepEqual(planted(fifo), failed, 'a named pipe is no plain file, and the read does not wait on it');
  assert.deepEqual(planted((at) => symlinkSync(writeRecord(env, record(), 'elsewhere.json'), at)), failed, 'a symlink is not followed');
  assert.deepEqual(planted((at) => writeFileSync(at, 'x'.repeat(RECORD_FILE_CAP + 1), { mode: 0o600 })), failed, `past ${RECORD_FILE_CAP} bytes`);
  assert.deepEqual(planted((at) => writeFileSync(at, '{"version": 1, ', { mode: 0o600 })), failed, 'not JSON');
  assert.deepEqual(planted((at) => { mkdirSync(at); }), failed, 'a folder in its place');
  const quiet = { review: null, errors: [] };
  for (const [what, value] of [['another version', record({ version: 2 })], ['another number', record({ pr: 8 })], ['no rounds', { version: 1, pr: 7, repo: 'acme/notes', passes: {}, signoffs: {} }]]) {
    assert.deepEqual(planted((at) => writeFileSync(at, JSON.stringify(value), { mode: 0o600 })), quiet,
      `${what}: the review engine itself reads this as no record, and the section does not overrule it`);
  }
  assert.deepEqual(reviewOf(env), quiet, 'with the planted file gone the section reads no record again, and names nothing');
  assert.equal(env.calls().length, 1, 'no read above started a forge call');
});

// A record file this user does not own is **no record of this machine's**, and a failed read. The section passes the user
// it requires to the review engine's own reader, which judges the owner on the very descriptor it reads the record from,
// beside the file's type, link count, and size (lib/review/state.mjs recordText). A check of its own by name would have
// left the window this closes: between a check by name and a read by name, an entry another local account may create in
// `reviews/` can be put there or swapped, and the read would take a file the check never saw. One descriptor has no such
// window, and this case asserts the check where that leaves it — in the reader, reached through the section, over both
// the repository-keyed name and the old name beside it.
// No test can own a file as another user, so the uid the reader compares against is injected, and both directions are
// asserted of one and the same file: under this process's own uid the record is read, and under any other the read
// fails, which the snapshot reports as `review` in `errors` (docs/handoff.md#review-stage).
test('review: a record file whose owner is not the user the reader was given is refused, under either name', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t, { config: { github: { maxReviewRounds: 7 } } });
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = path.join(ctx.state, 'reviews');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const mine = processUid();
  const read = (uid) => reviewSection(ctx, [PR_ROW], {}, { uid });
  // The reader on its own, as the section calls it: the refusal is the reader's, not a check the section keeps beside it.
  const records = foreignRecords(ctx.state, null);
  const reader = (options) => readLocalState(records, 7, 'acme/notes', { strict: true, snapshot: false, ...options });
  // Both names: the row's own repository keys one, and the old name beside it names that repository itself (legacyFor).
  for (const name of ['pr-7-review-acme--notes.json', 'pr-7-review.json']) {
    const file = path.join(dir, name);
    writeFileSync(file, JSON.stringify(record({ rounds: [{ head: HEAD, at: AT, open: 3 }] })), { mode: 0o600 });
    assert.equal(read(mine)?.stage, 'open', `${name}: the record in a file of this user is read`);
    assert.throws(() => read(mine + 1), /is owned by another user/u, `${name}: and the same file is refused for a user it is not owned by`);
    assert.throws(() => reader({ uid: mine + 1 }), /is owned by another user \(uid \d+\)/u, `${name}: the reader itself refuses it, on the descriptor it reads from`);
    assert.equal(reader({})?.rounds.length, 1, `${name}: and it asks for no owner unless one is given, as its other callers rely on`);
    rmSync(file);
  }
  assert.equal(read(mine + 1), null, 'with neither name there nothing is refused: no record, and no failed read');
});

// Every stage word but `owed` asserts something about the pull request's **current** head, so each needs the head it
// rests on to have been read. After a forge refresh fails, the `prs` row keeps the head of the last answer and carries
// `stale`, and the next refresh windows can go on failing, so a push in that stretch leaves the record's numbers
// describing a commit the branch no longer carries (docs/handoff.md#review-stage).
test('review: a stale prs row withholds every stage word that asserts the current head', { skip: WITHOUT_POSIX }, (t) => {
  // On the branch prNode answers as the pull request's head, in the repository origin names, so the plan below is tied
  // to it and the row draws the review measure at all (docs/handoff.md#the-plan-row).
  const env = withRecordSession(t, { branch: 'feat/x', origin: ORIGIN });
  const cache = path.join(env.folder, PRS_CACHE.name);
  // A snapshot whose refresh of a cache past its window `answer` decides: a good answer leaves a fresh row, an answer
  // that does not parse keeps the cached value and marks the row stale. Neither waits.
  const refreshed = (answer) => {
    writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }), { mode: 0o600 });
    env.answer(...answer);
    return env.run(['--session', ID]).json;
  };
  const stale = () => {
    const json = refreshed(['not json', { status: 1 }]);
    assert.deepEqual([json.prs[0].stale, json.prs[0].head, json.errors], [true, HEAD, []], 'the stale row keeps the head of the last answer');
    return json;
  };
  const both = (fields) => {
    writeRecord(env, record(fields));
    const json = refreshed([{ data: { r0: { pullRequest: prNode(7) } } }]);
    assert.deepEqual([json.prs[0].stale, json.errors], [undefined, []], 'the fresh row is this snapshot`s own answer');
    return [json.review, stale().review];
  };
  const rounds = [{ head: HEAD, at: AT, open: 3 }];
  const [reviewed, held] = both({ rounds: [{ head: HEAD, at: AT }], outcome: { status: 'received', head: HEAD, at: AT } });
  assert.deepEqual([reviewed.stage, reviewed.fresh], ['reviewed', true]);
  assert.deepEqual([held.stage, held.fresh, held.round], [null, false, 1], 'nothing is left to review on a head that may no longer be the head');
  const [stopped, stoppedHeld] = both({ rounds: [{ head: HEAD, at: AT }], outcome: { status: 'round_limit', head: HEAD, at: AT } });
  assert.deepEqual([stopped.stage, stoppedHeld.stage], ['stopped', null]);
  const [open, openHeld] = both({ rounds, outcome: { status: 'fix_required', head: HEAD, at: AT } });
  assert.deepEqual([open.stage, open.open], ['open', 3]);
  assert.deepEqual([openHeld.stage, openHeld.open], [null, 3], 'the count was read, so it stays in --json; the word that calls it current does not');
  // `owed` rests on no head at all: a requested review is unanswered whatever the branch carries.
  const owedEntry = { kind: 'review', head: HEAD, at: AT, by: 'code-reviewer', id: 'r1' };
  const [owed, owedHeld] = both({ rounds: [{ head: HEAD, at: AT }], pending: [owedEntry] });
  assert.deepEqual([owed.stage, owedHeld.stage, owedHeld.owed], ['owed', 'owed', 1]);
  // `head_moved` leads the ladder as a guard on the rest, and it asserts the **current** head like every word but
  // `owed`, so a stale row withholds it too: the row's commit is the last answer's, which a push may have replaced, so
  // the comparison is of a record against a cached commit and `--json` gets the unknown, never a verdict.
  const [moved, movedHeld] = both({ rounds, outcome: { status: 'fix_required', head: MOVED, at: AT } });
  assert.deepEqual([moved.stage, moved.headMoved], ['head_moved', true]);
  assert.deepEqual([movedHeld.stage, movedHeld.headMoved, movedHeld.round], [null, null, 1],
    'the head was not re-read, so whether it moved is unknown, and no word rests on it');
  // And where the record owes a review besides, the stale row falls to that word instead of outranking it with a
  // `head moved` the snapshot cannot stand behind.
  const [movedOwed, movedOwedHeld] = both({ rounds, pending: [{ kind: 'review', head: HEAD, at: AT, by: 'code-reviewer', id: 'r2' }], outcome: { status: 'fix_required', head: MOVED, at: AT } });
  assert.deepEqual([movedOwed.stage, movedOwedHeld.stage, movedOwedHeld.owed], ['head_moved', 'owed', 1]);
  // A withheld word leaves the ladder's own null, so the compact row falls to `round N` and names no count.
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  writeFileSync(plan, planText({ worktree: env.dir, branch: 'feat/x', slices: ['complete', 'complete'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT }], outcome: { status: 'received', head: HEAD, at: AT } }));
  refreshed([{ data: { r0: { pullRequest: prNode(7) } } }]);
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }), { mode: 0o600 });
  env.answer('not json', { status: 1 });
  const { stdout } = env.run(['--session', ID, '--line']);
  assert.match(stdout, /📋 in review · round 1\n$/u, stdout);
  assert.doesNotMatch(stdout, /reviewed|open/u, stdout);
});

// A head either side did not supply is an unknown, never a match, so the words that describe the commit an outcome
// names are withheld for it too, exactly as `head_moved` is never derived from a null.
test('review: an outcome with no head reports no reviewed and no stopped', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  for (const status of ['received', 'none_needed', 'round_limit', 'incomplete']) {
    writeRecord(env, record({ rounds: [{ head: HEAD, at: AT }], outcome: { status, at: AT } }));
    const { review, errors } = reviewOf(env);
    assert.deepEqual([review.stage, review.headMoved, review.fresh, review.outcome, errors], [null, null, true, status, []], status);
  }
});

// The old file name, `pr-<N>-review.json`, is read beside the keyed one, and is this machine's record of the row's
// pull request only where it **names that repository itself**. One that names no repository belongs to whichever
// repository that folder's origin was, and this section may start no git call to find out, so it is read for nobody
// here rather than for whichever repository the selected row happened to name: in a checkout with a fork and an
// upstream, an old origin record for #7 would otherwise be shown as upstream #7.
test('review: an old-name record is read only where it names the row`s own repository', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  const rounds = [{ head: HEAD, at: AT, open: 3 }];
  const old = 'pr-7-review.json';
  const { repo, ...unscoped } = record({ rounds });
  assert.equal(repo, 'acme/notes', 'the record this machine keeps names its repository; the one below does not');
  writeRecord(env, unscoped, old);
  assert.deepEqual(reviewOf(env), { review: null, errors: [] },
    'a record naming no repository establishes no ownership, and an unreadable owner is no failed read');
  writeRecord(env, record({ rounds, repo: 'other/fork' }), old);
  assert.deepEqual(reviewOf(env), { review: null, errors: [] }, 'one naming another repository is that repository`s');
  writeRecord(env, record({ rounds }), old);
  assert.deepEqual([reviewOf(env).review.stage, reviewOf(env).review.open], ['open', 3], 'one naming this row`s repository is read');
  rmSync(path.join(recordsOf(env), old));
  assert.equal(reviewOf(env).review, null);
  assert.equal(env.calls().length, 1, 'every read above took the warm prs cache, and none asked git for origin');
});

// The two sections composed at the render layer, end to end: the phase from the plan of this checkout, the measure
// behind it from the record of the pull request the session's ledger names (docs/handoff.md#the-plan-row).
test('the line draws the review record behind the phase word, and falls back to the fraction once the record is gone', { skip: WITHOUT_POSIX }, (t) => {
  // The checkout is on the branch prNode answers as the pull request's head, in the repository origin names, so the
  // plan of this checkout and that pull request are the same task and the measure may stand for this plan's progress.
  const env = withRecordSession(t, { branch: 'feat/x', origin: ORIGIN });
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  writeFileSync(plan, planText({ worktree: env.dir, branch: 'feat/x', slices: ['complete', 'complete', 'complete'] }));
  const file = writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const { json, stdout } = env.run(['--session', ID, '--line']);
  assert.equal(json, null, '--line prints no JSON');
  assert.equal(stdout, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · round 1 · 3 open\n', 'the plan`s phase word and the record`s own numbers, in one row');
  assert.match(stdout, CLEAN);
  const read = env.run(['--session', ID]).json;
  assert.deepEqual([read.progress.phase, read.review.stage, read.review.round, read.errors], ['in review', 'open', 1, []]);
  // The record gone, the row falls back to the fraction the phase forces, and names no round and no count it did not read.
  rmSync(file);
  const fallback = env.run(['--session', ID, '--line']).stdout;
  assert.equal(fallback, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · 3/3 complete\n');
  assert.deepEqual([env.run(['--session', ID]).json.review, env.run(['--session', ID]).json.errors], [null, []], 'no record is an answer, not a failed read');
  // A record that cannot be read is a failed read: the line says so and still draws the fraction, never a round.
  // process-proof: only a real FIFO at the record's own name makes the record read fail from the filesystem
  spawnSync('mkfifo', [file]);
  const failed = env.run(['--session', ID, '--line']).stdout;
  assert.equal(failed, '⚠️ unavailable: review · PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · 3/3 complete\n');
  assert.doesNotMatch(failed, /round|open/u);
  rmSync(file);
  // A plan still being implemented draws its own fraction, whatever the record holds: only `in review` reads it.
  writeFileSync(plan, planText({ worktree: env.dir, slices: ['complete', 'in_progress', 'pending'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const implementing = env.run(['--session', ID, '--line']).stdout;
  assert.equal(implementing, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 implementing · 1/3 complete\n');
  assert.equal(env.run(['--session', ID]).json.review.stage, 'open', 'the section still reports it, at any phase');
  assert.equal(env.calls().length, 2, 'every line above took the warm prs cache: the two calls are its own and the worktrees section`s merged heads, which the configured origin asks for once a minute');
});

// The two halves of the plan row come from two independent sections — the phase from the plan of a checkout, the
// review from the newest open pull request the session's ledger names — so a session working on plan A that touched
// pull request B would show B's review as A's progress. The measure may replace the fraction only where the record
// proves the two are the same task: the pull request's head branch is the branch of the checkout the plan resolved to,
// in the repository that checkout fetches from (docs/handoff.md#review-stage).
test('review: the measure replaces the fraction only for a pull request tied to the resolved plan', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t, { branch: 'feat/x', origin: ORIGIN });
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  const marked = ['complete', 'complete'];
  writeFileSync(plan, planText({ worktree: env.dir, branch: 'feat/x', slices: marked }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const read = () => {
    const { json } = env.run(['--session', ID]);
    return { tied: json.review.tied, repo: json.review.repo, stage: json.review.stage, line: env.run(['--session', ID, '--line']).stdout.trim(), errors: json.errors };
  };
  const tied = read();
  assert.deepEqual([tied.tied, tied.repo, tied.errors], [true, 'acme/notes', []]);
  assert.ok(tied.line.endsWith('📋 in review · round 1 · 3 open'), tied.line);
  // The pull request GitHub answers for is on another branch now, so nothing ties it to this plan: the row keeps the
  // fraction the phase forced, and the record still reaches --json for the panel to show, named by its repository.
  env.answer({ data: { r0: { pullRequest: prNode(7, { headRefName: 'fix/another-task' }) } } });
  const cache = path.join(env.folder, PRS_CACHE.name);
  const refresh = () => writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }), { mode: 0o600 });
  refresh();
  const apart = read();
  assert.deepEqual([apart.tied, apart.stage, apart.errors], [false, 'open', []], 'the record is read and reported, and is not this plan`s measure');
  assert.ok(apart.line.endsWith('📋 in review · 2/2 complete'), apart.line);
  assert.ok(!/round|open/u.test(apart.line.split('📋')[1]), apart.line);
  // A plan resolved through a checkout on no branch can be tied to nothing: there is no branch to tie it by.
  env.answer({ data: { r0: { pullRequest: prNode(7) } } });
  refresh();
  assert.equal(read().tied, true, 'the branches agree again');
  // process-proof: only a real detached checkout makes git list this worktree on no branch, which is the case under test
  git(env.dir, 'checkout', '-q', '--detach');
  const detached = read();
  assert.deepEqual([detached.tied, detached.stage], [false, 'open'], 'no branch on this side either, and a tie that cannot be established is no tie');
  assert.ok(detached.line.endsWith('📋 in review · 2/2 complete'), detached.line);
  // And with no plan at all there is nothing to tie to, whatever the record holds.
  rmSync(plan);
  const planless = env.run(['--session', ID]).json;
  assert.deepEqual([planless.progress, planless.review.tied, planless.review.stage], [null, false, 'open']);
});

// A branch name alone is no tie. A session on `feat/x` can touch a pull request whose head is another repository's
// `feat/x`, or a fork's, and both would match this plan's branch though the two share nothing, so the tie needs the
// pull request's **source repository** to be the one this checkout fetches from (docs/handoff.md#the-tie).
test('review: a pull request whose head branch lives in another repository, or a fork, is tied to no plan of this one', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t, { branch: 'feat/x', origin: ORIGIN });
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  writeFileSync(plan, planText({ worktree: env.dir, branch: 'feat/x', slices: ['complete', 'complete'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const cache = path.join(env.folder, PRS_CACHE.name);
  const answered = (node) => {
    env.answer({ data: { r0: { pullRequest: node } } });
    writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), attemptAt: Date.now() - 120_000 }), { mode: 0o600 });
    const { json } = env.run(['--session', ID]);
    return { tied: json.review.tied, stage: json.review.stage, line: env.run(['--session', ID, '--line']).stdout.trim(), errors: json.errors };
  };
  const own = answered(prNode(7));
  assert.deepEqual([own.tied, own.errors], [true, []], 'the branch of this repository, which origin names');
  assert.ok(own.line.endsWith('📋 in review · round 1 · 3 open'), own.line);
  // The same branch name, with the head in a fork: GitHub answers headRepository, which the branch lookups already
  // match on, so the row carries it and the tie fails on it alone.
  const forked = answered(prNode(7, { headRepository: { name: 'notes', owner: { login: 'contributor' } } }));
  assert.deepEqual([forked.tied, forked.stage, forked.errors], [false, 'open', []], 'a fork`s feat/x is not this checkout`s feat/x');
  assert.ok(forked.line.endsWith('📋 in review · 2/2 complete'), forked.line);
  assert.ok(!/round|open/u.test(forked.line.split('📋')[1]), forked.line);
  // And the same branch name in another repository altogether, which the ledger's `touched` rows can name.
  const elsewhere = answered(prNode(7, { headRepository: { name: 'docs', owner: { login: 'acme' } } }));
  assert.deepEqual([elsewhere.tied, elsewhere.stage], [false, 'open']);
  assert.ok(elsewhere.line.endsWith('📋 in review · 2/2 complete'), elsewhere.line);
  // A repository GitHub named no owner or name for is unknown, never a match; so is one a cache holds with a hidden
  // character, which reads as another repository.
  for (const headRepository of [{ name: 'notes', owner: null }, { name: null, owner: { login: 'acme' } }, null]) {
    assert.equal(answered(prNode(7, { headRepository })).tied, false, JSON.stringify(headRepository));
  }
  assert.equal(env.run(['--session', ID]).json.prs[0].number, 7, 'and every row above still shows its pull request');
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  const cached = (headRepo) => {
    const row = { ...stored.value.rows[0] };
    if (headRepo === undefined) delete row.headRepo;
    else row.headRepo = headRepo;
    writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [row] } }), { mode: 0o600 });
    const { json } = env.run(['--session', ID]);
    return [json.review?.tied ?? null, json.prs?.[0]?.number ?? null, json.errors];
  };
  assert.deepEqual(cached('acme/notes'), [true, 7, []], 'the cached repository is what the tie reads back');
  assert.deepEqual(cached('acme/notes\u202e'), [false, 7, []], 'a hidden character: unknown, and the row still shows');
  assert.deepEqual(cached('other/notes'), [false, 7, []]);
  assert.deepEqual(cached(null), [false, 7, []], 'null: what the adapter writes when the forge names none');
  assert.deepEqual(cached(undefined), [false, 7, []], 'a cache an older plugin wrote names none at all');
  assert.deepEqual(cached(7), [null, null, ['prs', 'review']], 'a value that is no text is no row');
  // The row's **own** `repo` is bounded text and nothing more, so a cached row can carry `notes`, which names no
  // repository at all. The reader answers such a name with the newest record of that *number* from any repository,
  // which it finds by listing the folder, and the tie reads `headRepo` rather than this field, so the row that tied
  // above would tie with it too: another repository's stage and round would be drawn under this plan's phase word.
  // The section refuses the row instead — unknown is no record, as unknown is no tie above.
  rmSync(path.join(recordsOf(env), 'pr-7-review-acme--notes.json'));
  writeRecord(env, record({ repo: 'other/fork', rounds: [{ head: HEAD, at: AT, open: 5 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }), 'pr-7-review-other--fork.json');
  const unnamed = { ...stored.value.rows[0], headRepo: 'acme/notes', repo: 'notes' };
  assert.deepEqual([unnamed.headBranch, unnamed.headRepo], ['feat/x', 'acme/notes'], 'the tie`s own two values are the pair that tied above');
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [unnamed] } }), { mode: 0o600 });
  const refused = env.run(['--session', ID]).json;
  assert.deepEqual([refused.review, refused.errors], [null, []], 'no record for a row repository no reader may compare: not another repository`s, and no failed read');
  assert.deepEqual([refused.prs[0].number, refused.prs[0].repo], [7, 'notes'], 'the row itself still shows: its number names the pull request');
  assert.ok(env.run(['--session', ID, '--line']).stdout.trim().endsWith('📋 in review · 2/2 complete'), 'so the row keeps the plan`s own fraction, and draws no other repository`s round');
  // The same row with a repository a reader may compare reads this machine's record of **that** repository.
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...unnamed, repo: 'other/fork' }] } }), { mode: 0o600 });
  const named = env.run(['--session', ID]).json;
  assert.deepEqual([named.review.repo, named.review.stage, named.review.open, named.errors], ['other/fork', 'open', 5, []]);
});

// Origin is the repository half of the tie, and the review section never reads it itself: it takes the answer the
// worktrees section's own read left in this snapshot (sharedOrigin), so a checkout with no origin at all establishes no
// repository, and a tie that cannot be established is no tie.
test('review: a checkout with no origin ties its plan to nothing, and the record still reports its own numbers', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t, { branch: 'feat/x' });
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  writeFileSync(plan, planText({ worktree: env.dir, branch: 'feat/x', slices: ['complete', 'complete'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const { json } = env.run(['--session', ID]);
  assert.deepEqual([json.review.tied, json.review.stage, json.review.open, json.errors], [false, 'open', 3, []]);
  assert.equal(env.run(['--session', ID, '--line']).stdout, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · 2/2 complete\n', 'the fraction, and no round');
  assert.equal(env.calls().length, 1, 'no origin: the worktrees section asked the forge for nothing, and the review section asked for nothing either');
});

// A numbered pull request resolves by its number and not by its branch, so a branch name no reader may compare leaves
// the **tie** unestablished and nothing else: the row keeps its state, its checks, and the ticket references the same
// call read, and the record is still read for it. Git takes `feat/👩‍💻`, whose zero-width joiner is a hidden character.
// `--json` shows that branch as **null**, for the same reason the tie reads it as unknown: `feat/👩💻`, the name with the
// joiner spelled out, is a *distinct* ref git would resolve to another branch or to nothing, so a consumer that looked
// a ref up by it would look up a branch this pull request is not on (docs/handoff.md#the-snapshot).
test('review: a head branch no reader may compare ties nothing, shows as null, and keeps the pull request, its checks, and its tickets', { skip: WITHOUT_POSIX }, (t) => {
  const joined = 'feat/\u{1F469}\u200D\u{1F4BB}';
  const env = withLedger(t, { config: { github: { maxReviewRounds: 7 } }, branch: joined, origin: ORIGIN });
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { headRefName: joined, authorAssociation: 'MEMBER', bodyText: 'Fixes ABC-12' }) } } });
  const { json } = env.run(['--session', ID, '--ticket-prefixes', 'ABC']);
  // This expectation read `headBranch: 'feat/👩💻'` while the shown row took the branch through displayText: it asserted
  // a name the hidden-character stripper had made another ref, which is the defect, not the contract.
  assert.deepEqual(json.prs, [{ ...PR_ROW, headBranch: null }], 'the whole row, and no branch at all in place of a name that reads as another ref');
  assert.deepEqual([json.tickets, json.errors], [[{ key: 'ABC-12', source: 'pr' }], []], 'the references of the same call are still there');
  // The checkout is on that very branch and the plan resolves to it, so the two sides are one string and the tie still
  // does not hold: a branch no reader may compare is no branch to tie by.
  const plan = path.join(plansFolder(env.projectState()), 'task-plan.md');
  writeFileSync(plan, planText({ worktree: env.dir, branch: joined, slices: ['complete', 'complete'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }] }));
  const read = env.run(['--session', ID]).json;
  assert.deepEqual([read.review.pr, read.review.stage, read.review.open, read.review.tied, read.errors], [7, 'open', 3, false, []]);
  assert.equal(env.run(['--session', ID, '--line']).stdout, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · 2/2 complete\n', 'the row keeps the fraction, and names no round');
  // A name the display cap would cut is another distinct ref in the same way, so the row carries none of it rather than
  // the first 100 code points of it.
  const long = `feat/${'x'.repeat(DISPLAY_CAPS.name)}`;
  assert.ok([...long].length > DISPLAY_CAPS.name && Buffer.byteLength(long) <= REF_NAME_MAX_BYTES, 'a branch git takes that the display cap would cut');
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...stored.value.rows[0], headBranch: long }] } }), { mode: 0o600 });
  const cut = env.run(['--session', ID]).json;
  assert.deepEqual([cut.prs[0].number, cut.prs[0].headBranch, cut.errors], [7, null, []], 'the row stays, and its branch is no cut spelling of a ref');
  // And there the two readers part: the cap is on this shown field alone, while the tie compares the ref headBranchOf
  // validated, **whole**. So the same snapshot reports `headBranch: null` and `review.tied: true` for a branch git takes
  // that the cap would cut — no contradiction: null in that field says the entry reports no name, not that the snapshot
  // could not read one (docs/handoff.md#the-snapshot).
  // process-proof: only git can put the checkout on that branch, and the branch the tie reads is the one git lists for it
  git(env.dir, 'branch', '-m', long);
  writeFileSync(plan, planText({ worktree: env.dir, branch: long, slices: ['complete', 'complete'] }));
  const tied = env.run(['--session', ID]).json;
  assert.deepEqual([tied.prs[0].number, tied.prs[0].headBranch, tied.errors], [7, null, []], 'the field carries no cut spelling of that ref either');
  assert.equal(tied.review.tied, true, 'while the tie compared the whole ref and held: the checkout is on it and the plan names it');
  assert.equal(env.run(['--session', ID, '--line']).stdout, 'PR ✓1 ✗0 ⏳0 · #7 · 📋 in review · round 1 · 3 open\n',
    'so the row draws the review measure for a branch no output of this command prints');
});

// Which cap is whose. The 255 bytes every compared ref is held to is the **plugin's own** (REF_NAME_MAX_BYTES, which
// keeps a ledger row a fixed size), and the 100 code points is this command's display cap: two separate limits, and
// neither of them git's. Git's ref-format check names no length of its own, so a name past either cap can be a branch
// git takes and a checkout really sits on, and what the display cap costs is the real branches between the two
// (docs/handoff.md#the-snapshot). What holds the cap up is that it **nulls** such a name rather than cutting it, which
// the case above shows: no reader is handed a ref other than the pull request's own.
test('the branch caps are the plugin`s own: git takes a name past the compared ref`s cap, and a real branch sits between the two', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const past = `${'a'.repeat(140)}/${'b'.repeat(140)}`;
  assert.ok(Buffer.byteLength(past) > REF_NAME_MAX_BYTES, `two parts of 140 bytes: ${Buffer.byteLength(past)} bytes in all`);
  // process-proof: only git says what git takes, and the claim this pins is about git's own ref-format check
  assert.equal(git(env.dir, 'check-ref-format', '--branch', past), past, 'git takes a branch name past that cap');
  assert.equal(isRefName(past), false, 'while the plugin refuses it, at a cap of its own');
  // A name over the display cap and inside the plugin's own is an ordinary branch, which both readers take.
  const between = `feat/${'x'.repeat(DISPLAY_CAPS.name)}`;
  assert.deepEqual([[...between].length > DISPLAY_CAPS.name, Buffer.byteLength(between) <= REF_NAME_MAX_BYTES, isRefName(between)], [true, true, true]);
  // process-proof: only git can put a real branch on that name, which is what a claim that no real branch carries one denied
  git(env.dir, 'branch', between);
  // Git itself lists the branch it just made, under no assumption about where it keeps the ref: a build whose ref
  // backend is reftable holds the same name with no file under .git/refs/heads at all.
  // process-proof: git's own ref listing is the only answer that holds whatever backend stores the ref
  assert.equal(git(env.dir, 'branch', '--list', '--format=%(refname:short)', between), between, 'a checkout really carries a name between the two caps');
});

// Which row of `prs` the record is read for, over the rows the prs section hands the section, newest first. The
// distinction is `inherited !== true`: `rank` is set on a *ref* (lib/session-prs.mjs) and reaches no row, so a row
// carrying one anyway must change nothing.
test('review: the record is read for the newest own open supported row alone, and never by rank', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t, { config: { github: { maxReviewRounds: 7 } } });
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = path.join(ctx.state, 'reviews');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [pr, open] of [[7, 3], [8, 4], [9, 5]]) {
    writeFileSync(path.join(dir, `pr-${pr}-review-acme--notes.json`), JSON.stringify(record({ pr, rounds: [{ head: HEAD, at: AT, open }] })), { mode: 0o600 });
  }
  const row = (number, fields = {}) => ({ ...PR_ROW, number, url: `https://github.com/acme/notes/pull/${number}`, ...fields });
  const pr = (rows) => reviewSection(ctx, rows)?.pr ?? null;
  assert.equal(pr([row(9), row(7)]), 9, 'the rows come newest first, so the first that holds is the newest');
  assert.equal(pr([row(9, { state: 'merged' }), row(7)]), 7, 'a merged pull request owes no review');
  assert.equal(pr([row(9, { state: 'closed' }), row(7)]), 7);
  assert.equal(pr([row(9, { inherited: true }), row(7)]), 7, 'an inherited pull request`s review belongs to the session that opened it');
  assert.equal(pr([row(9, { unsupported: true }), row(7)]), 7, 'an unsupported row names no forge the review engine serves');
  assert.equal(pr([row(9, { inherited: true, rank: 'own' }), row(7, { rank: 'open' })]), 7, 'rank decides nothing');
  assert.equal(pr([row(9, { state: 'merged' }), row(8, { inherited: true }), row(7, { unsupported: true })]), null, 'no own open supported row at all');
  assert.equal(reviewSection(ctx, []), null, 'a session with no pull request');
  assert.deepEqual([reviewSection(ctx, [row(9), row(7)]).open, reviewSection(ctx, [row(7)]).open], [5, 3],
    'the record read is the selected row`s own, never another row`s');
  assert.deepEqual(reviewSection(ctx, [row(9)]),
    { pr: 9, repo: 'acme/notes', tied: false, stage: 'open', round: 1, maxRounds: 7, open: 5, owed: 0, outcome: null, headMoved: null, fresh: true },
    'the documented keys in order, maxRounds from this project`s config.json, and no tie, since this call names no plan branch');
});

// The tie's repository is the **last** half the section reads, and reading it may cost a `git remote get-url origin`
// in the checkout the plan resolved through (lib/session-snapshot.mjs sharedOrigin). So the section takes it as a
// reader and asks it at the one point the tie needs it: with no record, no plan branch, a source repository no reader
// may compare, or a pull request on another branch, a tie that could never hold asks nothing of git, whatever the
// session's plan resolved to (docs/handoff.md#the-snapshot).
test('review: the tie asks for the repository only where every half that costs nothing already holds', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  mkdirSync(path.join(ctx.state, 'reviews'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(ctx.state, 'reviews', 'pr-7-review-acme--notes.json'), JSON.stringify(record({ rounds: [{ head: HEAD, at: AT, open: 3 }] })), { mode: 0o600 });
  const row = (fields = {}) => ({ ...PR_ROW, headRepo: 'acme/notes', ...fields });
  // The tie, and how many times it asked for the repository: the reader answers the one origin every row below names.
  const tie = (branch, rows = [row()]) => {
    let reads = 0;
    const read = reviewSection(ctx, rows, { branch, origin: () => (reads += 1, { host: 'github.com', path: 'acme/notes' }) });
    return [read?.tied ?? null, reads];
  };
  assert.deepEqual(tie('feat/x'), [true, 1], 'the two branches are one name, so the repository decides the tie, asked once');
  assert.deepEqual(tie('feat/other'), [false, 0], 'a pull request on another branch: no repository could make it this plan`s work');
  assert.deepEqual(tie(null), [false, 0], 'no plan resolved, or one resolved through a checkout on no branch');
  assert.deepEqual(tie('feat/x', [row({ headBranch: 'feat/\u{1F469}\u200D\u{1F4BB}' })]), [false, 0], 'a head branch no reader may compare');
  assert.deepEqual(tie('feat/x', [row({ headRepo: 'acme/notes\u202e' })]), [false, 0], 'a source repository no reader may compare');
  assert.deepEqual(tie('feat/x', [row({ number: 5, url: 'https://github.com/acme/notes/pull/5' })]), [null, 0], 'this machine keeps no record for that pull request');
  assert.deepEqual(tie('feat/x', []), [null, 0], 'and a session whose ledger names no pull request at all');
});

test('review: a failed prs read, a bad session id, and a state folder not the user`s own each name review in errors', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 1 }] }));
  assert.equal(reviewOf(env).review.pr, 7);
  const noSession = env.run([]).json;
  assert.deepEqual([noSession.review, noSession.prs, noSession.errors], [null, null, []], 'no --session: null, and errors names neither prs nor review');
  const badId = env.run(['--session', 'not a session id']).json;
  assert.deepEqual([badId.review, badId.prs], [null, null]);
  assert.deepEqual(badId.errors.filter((name) => ['prs', 'review'].includes(name)), ['prs', 'review'], 'review tracks prs, its one source');
  // A ledger that cannot be read fails prs, and the section cannot name a pull request.
  rmSync(path.join(env.folder, 'prs.jsonl'));
  // process-proof: only a real FIFO at the ledger makes the prs read fail from the filesystem, which is what review has to track here
  spawnSync('mkfifo', [path.join(env.folder, 'prs.jsonl')]);
  const piped = env.run(['--session', ID]).json;
  assert.ok(['prs', 'review'].every((name) => piped.errors.includes(name)), piped.errors.join(', '));
  assert.deepEqual([piped.prs, piped.review], [null, null], 'never a bare null, which would read as no pull request');
  // A state folder every user may write gives no session folder, so no pull request and no record.
  const loose = withRecordSession(t);
  chmodSync(loose.projectState(), 0o777);
  const open = loose.run(['--session', ID]).json;
  chmodSync(loose.projectState(), 0o700);
  assert.deepEqual([open.review, open.errors.includes('review')], [null, true]);
});

// The read costs one record file and nothing else: no git call, no forge call, and no listing of a folder that holds
// every pull request this machine ever reviewed, plus its lock and backup entries.
test('review: the record read adds no child process and lists no folder under reviews/', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t);
  const listed = [];
  const realReaddir = fs.readdirSync;
  const realOpendir = fs.opendirSync;
  t.after(() => {
    fs.readdirSync = realReaddir;
    fs.opendirSync = realOpendir;
    syncBuiltinESMExports();
    stubGitSpawn();
  });
  fs.readdirSync = (at, ...rest) => {
    listed.push(String(at));
    return realReaddir(at, ...rest);
  };
  fs.opendirSync = (at, ...rest) => {
    listed.push(String(at));
    return realOpendir(at, ...rest);
  };
  syncBuiltinESMExports();
  // Every git call the snapshot starts, counted where lib/git.mjs keeps a seam for a test; gh is counted by env.calls().
  let starts = 0;
  stubGitSpawn((...args) => {
    starts += 1;
    // process-proof: git answers for real, so the counted total is the snapshot's own and not a stub's
    return spawnSync(...args);
  });
  const counted = () => {
    const before = starts;
    const ghBefore = env.calls().length;
    const read = reviewOf(env);
    return { ...read, git: starts - before, gh: env.calls().length - ghBefore };
  };
  env.run(['--session', ID]);
  const without = counted();
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const withRecord = counted();
  assert.deepEqual([without.review, withRecord.review.stage], [null, 'open'], 'the second run read the record the first had none of');
  assert.ok(without.git > 0, `the snapshot's own git calls were counted, so the comparison below is of real numbers: ${without.git}`);
  assert.deepEqual([withRecord.git, withRecord.gh], [without.git, without.gh],
    `the record read starts no child process: ${withRecord.git} git and ${withRecord.gh} gh, against ${without.git} and ${without.gh}`);
  // And the one path that would list it: a row whose own `repo` names no repository sends the reader to its newest
  // record of that number from any repository, which it finds by listing this folder (lib/review/state.mjs localState).
  // The section refuses such a row before the reader is called, so this listing never happens either.
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...stored.value.rows[0], repo: 'notes' }] } }), { mode: 0o600 });
  const malformed = counted();
  assert.deepEqual(listed.filter((at) => at.includes(`${path.sep}reviews`)), [], listed.join(', '));
  assert.ok(listed.length > 0, 'the listings of the other sections were seen, so the filter above is not reading an empty log');
  assert.deepEqual([malformed.review, malformed.errors], [null, []], 'the row is refused, so the record this folder holds is not read for it');
  assert.deepEqual([malformed.git, malformed.gh], [without.git, without.gh], `and it starts no child process either: ${malformed.git} git and ${malformed.gh} gh`);
});

// Where the plan resolved through the checkout origin was read in, the tie's repository costs no call either: origin
// is read once a snapshot (sharedOrigin), the worktrees section asks for that read, and the review section takes the
// answer it left, so such a snapshot starts the one `git remote get-url origin` the worktrees section always started
// and no second one. A plan resolved through another checkout spends one more, in that checkout
// (test/session-snapshot-links.test.mjs).
test('review: the tie`s repository is origin read once a snapshot, shared with the worktrees section', { skip: WITHOUT_POSIX }, (t) => {
  const env = withRecordSession(t, { branch: 'feat/x', origin: ORIGIN });
  t.after(() => stubGitSpawn());
  writeFileSync(path.join(plansFolder(env.projectState()), 'task-plan.md'), planText({ worktree: env.dir, branch: 'feat/x', slices: ['complete'] }));
  writeRecord(env, record({ rounds: [{ head: HEAD, at: AT, open: 3 }], outcome: { status: 'fix_required', head: HEAD, at: AT } }));
  const reads = [];
  stubGitSpawn((program, args, ...rest) => {
    reads.push(args.join(' '));
    // process-proof: git answers for real, so the counted calls are the snapshot's own and not a stub's
    return spawnSync(program, args, ...rest);
  });
  const { json } = env.run(['--session', ID]);
  assert.deepEqual([json.review.tied, json.review.stage, json.errors], [true, 'open', []], 'the tie holds, so its repository was established');
  const origins = reads.filter((each) => each.endsWith('remote get-url origin'));
  assert.equal(origins.length, 1, `one origin read for both sections: ${origins.length}`);
  assert.ok(reads.length > 1, `the snapshot's other git calls were counted too: ${reads.length}`);
});

test('reviewStage returns the first row of the ladder that holds, and null for none', () => {
  const stage = (fields) => reviewStage({ headMoved: null, open: null, owed: 0, outcome: null, fresh: true, ...fields });
  assert.equal(stage({ headMoved: true, open: 3, owed: 2, outcome: 'received' }), 'head_moved');
  assert.equal(stage({ open: 3, owed: 2, outcome: 'received' }), 'open');
  assert.equal(stage({ headMoved: false, owed: 2, outcome: 'received' }), 'owed');
  for (const outcome of ['round_limit', 'blocked_quota', 'incomplete']) assert.equal(stage({ headMoved: false, outcome }), 'stopped', outcome);
  for (const outcome of ['received', 'none_needed']) assert.equal(stage({ headMoved: false, outcome }), 'reviewed', outcome);
  assert.equal(stage({}), null, 'nothing to say');
  assert.equal(stage({ headMoved: false, outcome: 'fix_required' }), null, 'a verdict with no finding open on this head and nothing owed');
  for (const headMoved of [false, null, 'yes', 1]) assert.notEqual(stage({ headMoved, outcome: 'received' }), 'head_moved', String(headMoved));
  // `open` is openCount's own value, an integer above 0 or null, and `owed` a list's length.
  for (const open of [null, 0, -1]) assert.notEqual(stage({ open }), 'open', String(open));
  // Every word but `owed` asserts something about the current head. `fresh` false is a `prs` row the forge refused to
  // refresh, so `open` goes with it; `stopped` and `reviewed` need `headMoved === false` besides, since the outcome
  // word describes the commit the outcome names and a null there is an unknown.
  for (const outcome of ['received', 'none_needed', 'round_limit', 'blocked_quota', 'incomplete']) {
    assert.equal(stage({ headMoved: false, outcome, fresh: false }), null, `${outcome} on a stale row`);
    assert.equal(stage({ outcome }), null, `${outcome} with no head either side`);
    assert.equal(stage({ headMoved: false, outcome, owed: 2 }), 'owed', `${outcome}: owed rests on no head`);
  }
  assert.equal(stage({ headMoved: false, open: 3, fresh: false }), null, 'a count for a head the forge did not answer for again');
  assert.equal(stage({ open: 3 }), 'open', 'openCount already matched the round against the row`s head');
  // `head_moved` leads the ladder, and it asserts the current head as every word but `owed` does, so it needs `fresh`
  // too: on a stale row the comparison behind it is of the record against a cached commit a push may have replaced.
  assert.equal(stage({ headMoved: true, open: 3, fresh: false }), null, 'the guard rests on a head that was not re-read');
  assert.equal(stage({ headMoved: true, open: 3, owed: 2, fresh: false }), 'owed', 'and it outranks no word that rests on no head');
  assert.equal(stage({ owed: 2, fresh: false }), 'owed');
  // Only `true` is fresh: a snapshot with no such key says the head was not verified, not that it was.
  for (const fresh of [undefined, null, 'yes', 1]) assert.equal(stage({ headMoved: false, outcome: 'received', fresh }), null, String(fresh));
});

// The tickets section, from the change requests the prs section read. A body's keys count for an author of the
// repository alone (lib/forges/github.mjs closesOf), so these nodes name one.
const OWN_REPO = { name: 'notes', owner: { login: 'acme' } };

test('tickets: a session on main that touched a pull request whose body says Fixes ABC-12 shows ABC-12, from the one forge call', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'touched', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { authorAssociation: 'MEMBER', bodyText: 'Fixes ABC-12', closingIssuesReferences: { nodes: [] } }) } } });
  const { json, stdout } = env.run(['--session', ID, '--ticket-prefixes', 'ABC']);
  assert.deepEqual(json.tickets, [{ key: 'ABC-12', source: 'pr' }]);
  assert.deepEqual(json.ticket, { key: 'ABC-12', source: 'pr' }, 'the deprecated ticket: the first of tickets');
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.prs, [PR_ROW], 'closes never reaches prs');
  assert.ok(!stdout.includes('Fixes'), 'the body text reaches no output');
  const [call, ...more] = env.calls();
  assert.deepEqual(more, [], 'one forge call for the prs and tickets sections');
  assert.deepEqual(call.args, ['api', 'graphql', '--hostname', 'github.com', '--input', '-']);
  const { query } = JSON.parse(call.input);
  assert.equal(query.match(/query changes\(/gu).length, 1);
  assert.match(query, /bodyText/u);
  const again = env.run(['--session', ID]).json;
  assert.deepEqual([again.tickets, again.ticket, again.errors, env.calls().length], [[], null, [], 1], 'no prefix: no key; inside the minute: the cache, and no second call');
});

test('tickets: pull requests for two issues show both, the newest pull request`s first', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 }, 1), ledgerRow(env.dir, { kind: 'created', number: 8 }, 2)]);
  env.answer({ data: { r0: { pullRequest: prNode(8, { authorAssociation: 'MEMBER', bodyText: 'Closes ABC-15' }) }, r1: { pullRequest: prNode(7, { title: 'ABC-12: close the login gaps' }) } } });
  const { json } = env.run(['--session', ID, '--ticket-prefixes', 'ABC']);
  assert.deepEqual(json.prs.map(({ number }) => number), [8, 7]);
  assert.deepEqual(json.tickets, [{ key: 'ABC-15', source: 'pr' }, { key: 'ABC-12', source: 'pr' }]);
  assert.deepEqual(json.ticket, { key: 'ABC-15', source: 'pr' }, 'the deprecated ticket: the newest pull request`s');
  assert.deepEqual([json.errors, env.calls().length], [[], 1]);
});

test('tickets: past the deadline the branch`s key still shows, prs and review alone are in errors, and no second forge call starts', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t, { branch: 'fix/42-login' });
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { title: 'ABC-12' }) } } });
  assert.deepEqual(env.run(['--session', ID, '--ticket-prefixes', 'ABC']).json.tickets, [{ key: '#42', source: 'branch' }, { key: 'ABC-12', source: 'pr' }]);
  rmSync(path.join(env.folder, PRS_CACHE.name));
  env.answer({ data: {} }, { delay: 5000 });
  const late = env.run(['--session', ID, '--ticket-prefixes', 'ABC', '--deadline-ms', '200']);
  // What the snapshot asked of the late gh, recorded in its own process before the spawn: the 200 ms deadline and SIGKILL.
  // Load cannot change what is asked, so no wall time is compared; 'a gh that ignores SIGTERM' shows the kill lands.
  assert.deepEqual((({ timeout, killSignal }) => ({ timeout, killSignal }))(ghSpawned(env.log).at(-1)), { timeout: 200, killSignal: 'SIGKILL' });
  assert.deepEqual([late.json.tickets, late.json.prs, late.json.errors], [[{ key: '#42', source: 'branch' }], null, ['prs', 'review']]);
  // Calls the snapshot made, counted in its process: the 200 ms deadline can stop a slowly started gh before it logs one.
  assert.equal(env.spawns(), 2, 'the late snapshot started one forge call, and the tickets section none');
});

test('tickets: a closing reference of the forge gives #N; a key no prefix matches, and a #N in a title, give none', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t, { origin: 'https://github.com/acme/notes.git' });
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 }, 1), ledgerRow(env.dir, { kind: 'created', number: 8 }, 2)]);
  env.answer({ data: {
    r0: { pullRequest: prNode(8, { authorAssociation: 'MEMBER', bodyText: 'Fixes DEF-9', title: 'Follow up #99' }) },
    r1: { pullRequest: prNode(7, { closingIssuesReferences: { nodes: [{ number: 12, repository: OWN_REPO }, { number: 5, repository: { name: 'other', owner: { login: 'acme' } } }] } }) },
  } });
  assert.deepEqual(env.run(['--session', ID]).json.tickets, [{ key: '#12', source: 'pr' }], 'no prefix');
  assert.deepEqual(env.run(['--session', ID, '--ticket-prefixes', 'ABC']).json.tickets, [{ key: '#12', source: 'pr' }]);
  assert.equal(env.calls().filter(({ args }) => args.includes('graphql')).length, 1);
});

test('tickets: a pull request of another repository whose closing reference is #5 gives no key; one of origin`s repository gives its #12', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t, { origin: 'https://github.com/acme/notes.git' });
  const other = { name: 'repo', owner: { login: 'other' } };
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 8 }, 1), ledgerRow(env.dir, { kind: 'touched', number: 7, path: 'other/repo' }, 2)]);
  env.answer({ data: {
    r0: { pullRequest: prNode(7, { repository: other, headRepository: other, url: 'https://github.com/other/repo/pull/7', closingIssuesReferences: { nodes: [{ number: 5, repository: other }] } }) },
    r1: { pullRequest: prNode(8, { closingIssuesReferences: { nodes: [{ number: 12, repository: OWN_REPO }] } }) },
  } });
  const { json } = env.run(['--session', ID]);
  assert.deepEqual(json.prs.map(({ repo, number }) => `${repo}#${number}`), ['other/repo#7', 'acme/notes#8']);
  assert.deepEqual([json.tickets, json.errors], [[{ key: '#12', source: 'pr' }], []]);
  const none = withLedger(t);
  none.ledger([ledgerRow(none.dir, { kind: 'created', number: 8 })]);
  none.answer({ data: { r0: { pullRequest: prNode(8, { closingIssuesReferences: { nodes: [{ number: 12, repository: OWN_REPO }] } }) } } });
  assert.deepEqual(none.run(['--session', ID]).json.tickets, [], 'no origin: no repository a #N could name');
});

// The snapshot run in this process, with the state root, temporary folder, fake gh, and git config of `env`.
function inProcess(env, options) {
  const names = ['XDG_STATE_HOME', 'TMPDIR', 'PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];
  const saved = names.map((name) => [name, process.env[name]]);
  for (const name of names) process.env[name] = env.env[name];
  try {
    return snapshot({ cwd: env.dir, ...options });
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('tickets: the prs and tickets sections share one read of the change requests, one cache read a snapshot', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { title: 'ABC-12' }) } } });
  for (const round of ['refreshed', 'cached']) {
    const reads = [];
    const io = { cachedValue: (options) => (reads.push(options.name), cachedValue(options)) };
    const snap = inProcess(env, { session: ID, ticketPrefixes: 'ABC', io });
    assert.deepEqual([snap.prs.map(({ number }) => number), snap.tickets], [[7], [{ key: 'ABC-12', source: 'pr' }]], round);
    assert.deepEqual(reads.filter((name) => name === PRS_CACHE.name), [PRS_CACHE.name], `${round}: one read of the change requests' cache`);
  }
  assert.equal(env.calls().filter(({ args }) => args.includes('graphql')).length, 1);
});

test('tickets: a cached closes entry of another shape shows no key', { skip: WITHOUT_POSIX }, (t) => {
  const env = withLedger(t);
  env.ledger([ledgerRow(env.dir, { kind: 'created', number: 7 })]);
  env.answer({ data: { r0: { pullRequest: prNode(7, { authorAssociation: 'MEMBER', bodyText: 'Fixes ABC-12' }) } } });
  assert.deepEqual(env.run(['--session', ID, '--ticket-prefixes', 'ABC']).json.tickets, [{ key: 'ABC-12', source: 'pr' }]);
  const cache = path.join(env.folder, PRS_CACHE.name);
  const stored = JSON.parse(readFileSync(cache, 'utf8'));
  assert.deepEqual(stored.value.rows[0].closes, ['ABC-12']);
  writeFileSync(cache, JSON.stringify({ ...stored, value: { ...stored.value, rows: [{ ...stored.value.rows[0], closes: ['ABC-12‮'] }] } }), { mode: 0o600 });
  const { json, stdout } = env.run(['--session', ID, '--ticket-prefixes', 'ABC']);
  assert.deepEqual([json.prs, json.tickets, json.errors], [null, [], ['prs', 'review']], 'no cache: prs fails, and tickets shows no key of it and names no error');
  assert.match(stdout, CLEAN);
  assert.ok(!stdout.includes('‮'));
});

// A project whose repository folder is named `name`, with a committed state.dir of "..": the state folder, the folder
// that holds the checkout, lies outside it, but its own `name` folder is the checkout itself.
function parentState(t, name) {
  const env = setup(t, { name, config: { state: { dir: '..' } } });
  assert.equal(path.resolve(env.projectState()), env.base, 'the state folder is the checkout`s parent');
  return env;
}

test('a state.dir of ".." in a repository folder named lessons reads no inbox at the repository root', { skip: WITHOUT_POSIX }, async (t) => {
  const env = parentState(t, 'lessons');
  const add = await cliCall(['lesson', 'add', '--tier', 'P1'], { cwd: env.dir, env: env.env, input: 'title: first\nA note.\n' });
  assert.equal(add.status, 0, add.stderr);
  assert.equal(existsSync(path.join(env.dir, 'inbox.jsonl')), true, 'the inbox lies at the repository root');
  const { json, status } = env.run();
  assert.equal(status, 0);
  assert.equal(json.lessons, null);
  assert.deepEqual(json.errors, ['lessons']);
});

test('a state.dir of ".." in a repository folder named audits reads no report in the work tree', { skip: WITHOUT_POSIX }, (t) => {
  const env = parentState(t, 'audits');
  writeFileSync(path.join(env.dir, 'front-desk-2026-06-01.md'), '## Findings\n\n### F1. polish: x\n');
  const { json, status } = env.run();
  assert.equal(status, 0);
  assert.equal(json.audits, null);
  assert.deepEqual(json.errors, ['audits']);
});

test('a state.dir of ".." in a repository folder named sessions makes no session folder in the work tree', { skip: WITHOUT_POSIX }, (t) => {
  const env = parentState(t, 'sessions');
  // A 0700 checkout passes the sessions folder's own rule, so only the checkout check keeps the session folder out.
  chmodSync(env.dir, 0o700);
  const { json, status } = env.run(['--session', ID]);
  assert.equal(status, 0);
  assert.equal(existsSync(path.join(env.dir, ID)), false, 'no session folder inside the work tree');
  assert.deepEqual([json.prs, json.review], [null, null]);
  assert.deepEqual(json.errors, ['prs', 'worktrees', 'links', 'review']);
});

test('lessons and audits read the state folder the context resolved, though its symlink is repointed after', { skip: WITHOUT_POSIX }, async (t) => {
  const env = setup(t);
  const link = path.join(env.base, 'state-link');
  const [first, second] = ['first', 'second'].map((name) => path.join(env.base, name));
  const point = (target) => {
    rmSync(link, { force: true });
    symlinkSync(target, link);
  };
  writeFileSync(path.join(env.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: link } }));
  const add = async () => {
    const added = await cliCall(['lesson', 'add', '--tier', 'P1'], { cwd: env.dir, env: env.env, input: 'title: one\nA note.\n' });
    assert.equal(added.status, 0, added.stderr);
  };
  for (const [target, count] of [[first, 1], [second, 2]]) {
    mkdirSync(path.join(target, 'audits'), { recursive: true });
    point(target);
    for (let n = 1; n <= count; n += 1) {
      await add();
      writeFileSync(path.join(target, 'audits', `front-desk-2026-06-0${n}.md`), `## Findings\n\n### F${n}. polish: x\n`);
    }
  }
  point(first);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  point(second);
  assert.equal(lessonsSection(ctx).open, 1, 'the lessons come from the folder the context checked');
  assert.deepEqual(auditsSection(ctx), { untriaged: 1 });
  assert.equal(ctx.state, first, 'the context keeps the resolved path');
});

test('the session`s checkout is the innermost worktree holding the folder, never the first the list names', () => {
  const base = scratch();
  const main = path.join(base, 'notes');
  const tree = path.join(main, '.worktrees', 'task');
  const gone = path.join(base, 'pruned');
  for (const dir of [main, tree, gone, path.join(main, 'src')]) mkdirSync(dir, { recursive: true });
  const list = [
    { path: main, main: true, head: 'a', branch: 'main', locked: false, prunable: false },
    { path: tree, main: false, head: 'b', branch: 'feat/task', locked: false, prunable: false },
  ];
  assert.deepEqual(sessionCheckout(tree, list), { path: tree, branch: 'feat/task' }, 'the task worktree lies inside the main checkout, which the list names first');
  assert.deepEqual(sessionCheckout(path.join(tree, 'lib'), list), { path: tree, branch: 'feat/task' }, 'a folder below it is still its own');
  assert.deepEqual(sessionCheckout(path.join(main, 'src'), list), { path: main, branch: 'main' });
  assert.equal(sessionCheckout(base, list), null, 'a folder no entry holds');
  const pruned = [...list, { path: gone, main: false, head: null, branch: 'feat/gone', locked: false, prunable: true }];
  assert.equal(sessionCheckout(gone, pruned), null, 'a prunable entry is skipped');
  assert.deepEqual(sessionCheckout(tree, [...pruned].reverse()), { path: tree, branch: 'feat/task' }, 'the list`s order decides nothing');
  const detached = [{ ...list[0] }, { ...list[1], branch: null }];
  assert.deepEqual(sessionCheckout(tree, detached), { path: tree, branch: null }, 'a worktree on no branch, as during a rebase, carries none to compare');
});

test('the session`s checkout is the folder git named for it where the worktree list names no folder holding it', () => {
  const base = scratch();
  const main = path.join(base, 'notes');
  const tree = path.join(main, '.worktrees', 'task');
  for (const dir of [path.join(main, '.git'), path.join(main, 'src'), tree]) mkdirSync(dir, { recursive: true });
  // `git init --separate-git-dir` puts the repository's metadata directory in the list where the main checkout goes,
  // so no entry of the list names the checkout at all.
  const meta = path.join(base, 'notes.git');
  mkdirSync(meta);
  const separate = [
    { path: meta, main: true, head: 'a', branch: 'main', locked: false, prunable: false },
    { path: tree, main: false, head: 'b', branch: 'feat/task', locked: false, prunable: false },
  ];
  assert.deepEqual(sessionCheckout(path.join(main, 'src'), separate, main), { path: main, branch: null },
    'the folder git reported as this checkout`s top, and no branch: that folder names a folder, never a branch');
  assert.deepEqual(sessionCheckout(tree, separate, tree), { path: tree, branch: 'feat/task' }, 'a linked worktree of such a repository is listed as itself');
  // The same layout read from another repository: the list succeeds and holds a checkout that *encloses* this folder
  // while naming no checkout of it, as a linked worktree whose git metadata is its own leaves behind. Taking that
  // entry would resolve the enclosing checkout's plan in place of this session's.
  const enclosing = [{ path: main, main: true, head: 'a', branch: 'main', locked: false, prunable: false }];
  assert.deepEqual(sessionCheckout(tree, enclosing, tree), { path: tree, branch: null },
    'the checkout git reported for this folder lies deeper than the entry that encloses it, and the enclosing entry`s branch is not this one`s');
  assert.deepEqual(sessionCheckout(path.join(tree, 'lib'), enclosing, tree), { path: tree, branch: null }, 'and a folder below it is still that checkout`s');
  assert.deepEqual(sessionCheckout(path.join(main, 'src'), enclosing, main), { path: main, branch: 'main' }, 'where git named the entry`s own folder, the entry decides');
  assert.deepEqual(sessionCheckout(path.join(tree, 'lib'), enclosing, main), { path: main, branch: 'main' }, 'and where it named one above the entry, so does the entry');
  assert.equal(sessionCheckout(base, separate, main), null, 'a folder that checkout does not hold either');
  assert.equal(sessionCheckout(path.join(main, 'src'), separate, null), null, 'and with no folder from git there is nothing to fall back to');
  // A project run's attempt clone: mainRoot sends the list to the run's source repository, which names no folder of the clone.
  const clone = path.join(base, 'runs', 'r1', 'work');
  mkdirSync(path.join(clone, '.git'), { recursive: true });
  const source = [{ path: main, main: true, head: 'a', branch: 'main', locked: false, prunable: false }];
  assert.deepEqual(sessionCheckout(clone, source, clone), { path: clone, branch: null },
    'the clone`s own path, which a plan`s worktree_path can name, and no branch: the source repository`s is another task`s');
  assert.deepEqual(sessionCheckout(clone, separate, clone), { path: clone, branch: null }, 'nor does a source repository keeping its own metadata apart name any folder of the clone');
  assert.deepEqual(sessionCheckout(path.join(main, 'src'), source, main), { path: main, branch: 'main' }, 'the entry that holds the folder still decides where there is one');
});

test('progress resolves the one plan of this checkout, counts the slices it marks complete, and names its phase', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const checkout = { path: env.dir, branch: null };
  // The section over the plans `files`, each written fresh: { progress, errors }.
  const read = (files) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const errors = new Set();
    return { progress: progressSection(ctx, only(checkout), errors), errors: [...errors] };
  };
  const byPath = read({ 'task-plan.md': planText({ worktree: checkout.path, slices: ['complete', 'complete', 'in_progress', 'pending'] }) });
  // `branch` and `checkout` are the branch and the path of the checkout that matched, the pair the `review` section
  // ties a pull request to this plan by: the branch, and the checkout whose origin says whose branch it is. This
  // checkout is on no branch, so `branch` is null and nothing can tie to it.
  assert.deepEqual(byPath, { progress: { plan: 'task-plan.md', phase: 'implementing', slices: counts({ total: 4, complete: 2, inProgress: 1, pending: 1 }), branch: null, checkout: checkout.path }, errors: [] });
  // What every session`s plans folder is full of: plans of other worktrees, and plans that name no checkout at all,
  // which are answered, not failed. A plan of the `current_branch` or `new_branch` mode carries no `worktree_path`, so
  // its branch alone resolves to no session, whatever branch this checkout is on.
  const others = {
    'other-tree.md': planText({ worktree: path.join(env.base, 'other'), slices: ['pending'] }),
    'by-branch.md': planText({ branch: 'main', slices: ['complete'] }),
    'no-decision.md': planText({ slices: ['pending'] }),
  };
  assert.deepEqual(read(others), { progress: null, errors: [] }, 'no plan names this checkout: unsupported, not failed');
  assert.deepEqual(read({}), { progress: null, errors: [] }, 'an empty plans folder');
  rmSync(dir, { recursive: true, force: true });
  const absent = new Set();
  assert.equal(progressSection(ctx, only(checkout), absent), null, 'no plans folder at all');
  assert.deepEqual([...absent], []);
  assert.equal(progressSection(ctx, only(null), absent), null, 'no checkout holds the folder');
  assert.deepEqual([...absent], []);
  mkdirSync(dir, { recursive: true });
  // A `worktree_path` holding prose, which real plans hold, is no path to compare, so such a plan names no checkout.
  const prose = read({ 'prose.md': planText({ branch: 'main', worktree: 'one per slice, from `aidrian worktree new <branch>` when the slice starts', slices: ['blocked', 'complete'] }) });
  assert.deepEqual(prose, { progress: null, errors: [] }, 'and the branch beside it names none either');
  // A path the filesystem cannot traverse is no spelling of this checkout: `..` after a component that is not there is
  // not folded away as text, which would accept a path no folder answers for.
  const erased = read({ 'erased.md': planText({ worktree: unfolded(checkout.path, 'missing', '..'), slices: ['complete'] }) });
  assert.deepEqual(erased, { progress: null, errors: [] }, 'the folded text names this checkout, the path itself names nothing');
  // A status outside the four `aidrian plan` writes counts in the denominator and in `other`, never in `complete`.
  const words = read({ 'words.md': planText({ worktree: checkout.path, slices: ['done', 'skipped', 'complete'] }) });
  assert.deepEqual(words.progress.slices, counts({ total: 3, complete: 1, other: 2 }));
  assert.deepEqual([words.progress.phase, words.errors], ['implementing', []]);
  // The ladder, from the plan`s own fields alone: the first row that holds.
  const phase = (fields) => read({ 'ladder.md': planText({ worktree: checkout.path, ...fields }) }).progress.phase;
  assert.equal(phase({ status: 'complete', slices: ['complete', 'pending'] }), 'done', 'the frontmatter status wins over the slices');
  assert.equal(phase({ status: 'blocked', slices: ['pending'] }), 'blocked');
  assert.equal(phase({ slices: ['complete', 'blocked'] }), 'blocked', 'one blocked slice is enough');
  assert.equal(phase({ status: 'open-questions', slices: ['in_progress'] }), 'planning');
  assert.equal(phase({ slices: ['complete', 'complete'] }), 'in review', 'every slice marked complete, the plan not yet complete');
  assert.equal(phase({ slices: ['in_progress', 'pending'] }), 'implementing');
  assert.equal(phase({ slices: ['pending', 'pending'] }), 'not started');
  assert.equal(phase({ slices: [] }), null, 'a plan with no slice');
  assert.equal(phase({ slices: ['done'] }), null, 'no row holds: every slice carries a word no command writes');
  assert.deepEqual(read({ 'empty.md': planText({ worktree: checkout.path }) }).progress.slices, counts({}));
});

test('a plan whose branch_name is not the branch this checkout is on names no checkout, and a branch alone still names none', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const slices = ['complete', 'pending'];
  const marked = counts({ total: 2, complete: 1, pending: 1 });
  // The section over the plans `files`, read as a session in the checkout `on`: { progress, errors }.
  const read = (files, on) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const errors = new Set();
    return { progress: progressSection(ctx, only(on), errors), errors: [...errors] };
  };
  const task = { path: env.dir, branch: 'feat/task' };
  const mine = planText({ worktree: env.dir, branch: 'feat/task', slices });
  assert.deepEqual(read({ 'mine.md': mine }, task), { progress: { plan: 'mine.md', phase: 'implementing', slices: marked, branch: 'feat/task', checkout: task.path }, errors: [] },
    'the plan of this folder, written for the branch this folder is on, through the branch that folder is on');
  // The worktree this plan names has since been switched to another task's branch, or cleaned up and recreated at the
  // same path for another task: the path still names this folder, and the branch says the plan is not this task's.
  const switched = planText({ worktree: env.dir, branch: 'fix/unrelated', slices });
  assert.deepEqual(read({ 'switched.md': switched }, task), { progress: null, errors: [] },
    'a stale plan of this path is another task`s: unsupported, not failed, since nothing was refused');
  assert.deepEqual(read({ 'switched.md': switched, 'mine.md': mine }, task), { progress: { plan: 'mine.md', phase: 'implementing', slices: marked, branch: 'feat/task', checkout: task.path }, errors: [] },
    'and refusing it leaves the plan of this task the one that resolves, never two');
  // Where either side carries no branch the path decides alone: a detached checkout, one git's own folder named, and a
  // plan that records no branch at all.
  assert.deepEqual(read({ 'switched.md': switched }, { path: env.dir, branch: null }),
    { progress: { plan: 'switched.md', phase: 'implementing', slices: marked, branch: null, checkout: env.dir }, errors: [] }, 'a checkout on no branch has none to refuse a plan with');
  assert.deepEqual(read({ 'pathless.md': planText({ worktree: env.dir, slices }) }, task),
    { progress: { plan: 'pathless.md', phase: 'implementing', slices: marked, branch: 'feat/task', checkout: task.path }, errors: [] }, 'and a plan that records no branch is refused by none');
  // The branch is never the identifier: it only ever takes a match away. A plan carrying this checkout's branch and no
  // `worktree_path`, as the `current_branch` and `new_branch` modes write, resolves to no session.
  assert.deepEqual(read({ 'by-branch.md': planText({ branch: 'feat/task', slices }) }, task), { progress: null, errors: [] },
    'a plan carrying a branch alone names no checkout');
  assert.deepEqual(read({ 'other-tree.md': planText({ worktree: path.join(env.base, 'other'), branch: 'feat/task', slices }) }, task), { progress: null, errors: [] },
    'and one carrying this branch beside another folder`s path is another checkout`s, as another clone of this origin holds');
});

test('the phase and the counts come from one revision: a plan the two reads disagree about is a partial read', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const checkout = { path: env.dir, branch: null };
  // A plan the 4 KiB head read and the whole read cannot agree about: the head's last line is cut at a `---`, which
  // closes a frontmatter block the whole file does not hold, so the head names this checkout and the bytes the counts
  // come from carry no `workspace_decision` at all. That is what an `aidrian plan` write — a replacement of the file —
  // leaves behind between the two reads, and the question is which revision the section reports from.
  const open = `---\nstatus: "in-progress"\nworkspace_decision:\n  worktree_path: ${JSON.stringify(checkout.path)}\n`;
  const pad = `notes: ${JSON.stringify('x'.repeat(PLANS_SCAN.head - open.length - 'notes: ""\n'.length - 3))}\n`;
  const slices = ['complete', 'pending'].map((status, index) => `### Slice S${index + 1}\n\n${FENCE}yaml\nslice_id: "S${index + 1}"\nstatus: ${JSON.stringify(status)}\n${FENCE}\n`);
  const text = `${open}${pad}--- and the line goes on, so the whole file closes no block\n\n# A plan\n\n${slices.join('\n')}`;
  assert.equal(Buffer.byteLength(`${open}${pad}---`), PLANS_SCAN.head, 'the head read ends exactly after a ---');
  assert.equal(workspaceDecision(text.slice(0, PLANS_SCAN.head)).worktreePath, checkout.path, 'the head names this checkout');
  assert.equal(workspaceDecision(text).worktreePath, null, 'the whole text does not');
  assert.deepEqual(sliceCounts(text), counts({ total: 2, complete: 1, pending: 1 }), 'and its slices are countable, which is the phase a count alone would report');
  writeFileSync(path.join(dir, 'replaced.md'), text);
  const errors = new Set();
  assert.deepEqual(progressSection(ctx, only(checkout), errors), { plan: 'replaced.md', phase: null, slices: null, branch: null, checkout: null },
    'the name alone: a phase from the revision that matched beside counts from another is a guess dressed as a measurement');
  assert.deepEqual([...errors], ['progress'], 'the read could not finish, so the section says which read failed');
});

test('two spellings name one place only where the filesystem answers for both, never where a fold of their text agrees', () => {
  const base = scratch();
  const task = path.join(base, 'Task');
  mkdirSync(task);
  assert.equal(samePlace(task, task), true, 'the very same spelling needs no disk');
  // Whether the other spelling reaches this folder is the volume's answer, never the operating system's: a volume that
  // folds case answers for both spellings with this one folder, and one that keeps them apart answers for neither
  // spelling of a name it does not hold.
  const folded = path.join(base, 'task');
  assert.equal(samePlace(task, folded), isDirectory(folded), 'the volume decides whether one folder answers for both spellings');
  // No folder answers for either spelling, so neither names a place. A comparator that took equal folds for one place
  // called them the same folder on macOS and Windows, whatever the volume held.
  assert.equal(samePlace(path.join(base, 'Gone'), path.join(base, 'gone')), false, 'a path no folder answers for names no place, in any spelling');
  assert.equal(samePlace(task, path.join(base, 'other')), false, 'and two names the disk keeps apart are two places');
  assert.equal(samePlace(task, null), false, 'a value that is no string is no path at all');
  // A reader comparing many pairs resolves each spelling once and decides the same thing, pair for pair: one definition
  // of the verdict answers both, and `folderOf` is the folder it compares, for a caller that indexes by it.
  const pairs = [[task, task], [task, folded], [task, path.join(base, 'other')], [path.join(base, 'Gone'), path.join(base, 'gone')],
    [task, null], [null, task], [task, `${task}${path.sep}`], [task, path.join(task, 'inner', '..')]];
  const places = placeIndex();
  for (const [one, other] of pairs) {
    assert.equal(places.same(one, other), samePlace(one, other), `${String(one)} against ${String(other)}`);
  }
  assert.equal(places.folderOf(task), realpathSync.native(task), 'the folder it compares is the filesystem`s own answer');
  assert.equal(places.folderOf(path.join(base, 'Gone')), null, 'and null where no folder answers for the spelling');
});

test('a plan naming this checkout in another spelling of its path matches; one naming another checkout still does not', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const trees = path.join(env.base, 'trees');
  const tree = path.join(trees, 'task');
  const decoy = path.join(env.base, 'decoy');
  mkdirSync(tree, { recursive: true });
  // Two folders a wrong reading could land on: the one the link's own `..` leads to, and a sibling of this checkout.
  mkdirSync(path.join(env.base, 'task'), { recursive: true });
  mkdirSync(path.join(decoy, 'task'), { recursive: true });
  // What `git.worktrees.dir` pointing through a symlink leaves: git lists the worktree by its resolved path, and the
  // plan carries the spelling `aidrian worktree new --plan` printed, which is the configured one.
  const link = path.join(env.base, 'linked');
  symlinkSync(trees, link);
  // A link inside this checkout's own parent that leads out of it: `hop/..` lands where the link leads, not where the
  // text would fold it to. Only following the links in turn tells the two apart.
  const hop = path.join(trees, 'hop');
  symlinkSync(decoy, hop);
  const checkout = { path: tree, branch: null };
  const read = (files) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const errors = new Set();
    return { progress: progressSection(ctx, only(checkout), errors), errors: [...errors] };
  };
  const slices = ['complete', 'pending'];
  const marked = counts({ total: 2, complete: 1, pending: 1 });
  const spelled = read({ 'spelled.md': planText({ worktree: path.join(link, 'task'), slices }) });
  assert.deepEqual(spelled, { progress: { plan: 'spelled.md', phase: 'implementing', slices: marked, branch: null, checkout: checkout.path }, errors: [] },
    'two spellings of one checkout are one checkout');
  const sibling = read({ 'sibling.md': planText({ worktree: path.join(link, 'other'), slices }) });
  assert.deepEqual(sibling, { progress: null, errors: [] }, 'a path that resolves to another folder under the same spelling is no spelling of this one');
  const gone = read({ 'gone.md': planText({ worktree: path.join(env.base, 'removed', 'task'), slices }) });
  assert.deepEqual(gone, { progress: null, errors: [] }, 'and so is one no folder answers for, such as a checkout of another machine');
  // A `..` after a link, where the link leads out of this checkout's parent: this spelling reaches the checkout, and
  // folding the text first would reject it, since `trees/hop/../trees/task` names no folder as text.
  const reaches = read({ 'reaches.md': planText({ worktree: unfolded(hop, '..', 'trees', 'task'), slices }) });
  assert.deepEqual(reaches, { progress: { plan: 'reaches.md', phase: 'implementing', slices: marked, branch: null, checkout: checkout.path }, errors: [] },
    'a path that reaches this checkout through a link is this checkout, whatever the folded text says');
  // The same reading the other way round: folding the text first would take `trees/hop/..` for `trees` and count this
  // plan as the session's, while the path itself leads through the link to a folder outside this checkout.
  const elsewhere = read({ 'elsewhere.md': planText({ worktree: unfolded(hop, '..', 'task'), slices }) });
  assert.deepEqual(elsewhere, { progress: null, errors: [] }, 'and one whose `..` is taken after that link reaches another folder that is there, not this checkout');
});

test('two plans of one checkout resolve to the live one, and two live ones leave the section silent', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const checkout = { path: env.dir, branch: null };
  const read = (files) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const errors = new Set();
    return { progress: progressSection(ctx, only(checkout), errors), errors: [...errors] };
  };
  const done = planText({ status: 'complete', worktree: checkout.path, slices: ['complete'] });
  const live = planText({ status: 'in-progress', worktree: checkout.path, slices: ['complete', 'pending'] });
  const resolved = read({ 'a-finished.md': done, 'b-live.md': live });
  assert.deepEqual(resolved, { progress: { plan: 'b-live.md', phase: 'implementing', slices: counts({ total: 2, complete: 1, pending: 1 }), branch: null, checkout: checkout.path }, errors: [] },
    'a finished plan of the same checkout is dropped, never a tie-break by modification time');
  const both = read({ 'a-ready.md': live, 'b-ready.md': planText({ status: 'ready', worktree: checkout.path, slices: ['pending'] }) });
  assert.deepEqual(both, { progress: null, errors: ['progress'] }, 'either plan could be the one in force, which the reader says rather than counting the wrong one');
  const single = read({ 'only-finished.md': done });
  assert.deepEqual(single.progress, { plan: 'only-finished.md', phase: 'done', slices: counts({ total: 1, complete: 1 }), branch: null, checkout: checkout.path }, 'one plan is not dropped for being finished');
  assert.deepEqual(single.errors, []);
  const finished = read({ 'a-finished.md': done, 'b-finished.md': planText({ status: 'complete', worktree: checkout.path, slices: ['complete', 'complete'] }) });
  assert.deepEqual(finished, { progress: null, errors: [] },
    'every matching plan already complete leaves no live plan to count, which is unsupported, not failed: nothing was refused');
});

test('a plan that crosses the complete boundary between the two reads, where that status selected it, is a partial read', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const checkout = { path: env.dir, branch: null };
  // A plan the 4 KiB head read and the whole read cannot agree about, as the moment between them holds when `aidrian
  // plan set --plan complete` replaces the file: the head's last line is cut at a `---`, which closes a frontmatter block
  // the whole file closes later, so the head carries no `status:` at all and the whole text carries `complete`. Both
  // name this checkout, so the match holds and the status alone crossed.
  const open = `---\nworkspace_decision:\n  worktree_path: ${JSON.stringify(checkout.path)}\n`;
  const pad = `notes: ${JSON.stringify('x'.repeat(PLANS_SCAN.head - open.length - 'notes: ""\n'.length - 3))}\n`;
  const head = `${open}${pad}---`;
  const marks = ['complete', 'pending'].map((status, index) => `### Slice S${index + 1}\n\n${FENCE}yaml\nslice_id: "S${index + 1}"\nstatus: ${JSON.stringify(status)}\n${FENCE}\n`);
  const text = `${head} and the line goes on, so the head's close closes nothing here\nstatus: "complete"\n---\n\n# A plan\n\n${marks.join('\n')}`;
  assert.equal(Buffer.byteLength(head), PLANS_SCAN.head, 'the head read ends exactly after a ---');
  assert.equal(planStatus(head), null, 'the head says nothing about where the plan stands, which is a plan that is live');
  assert.deepEqual([planFacts(text).status, planFacts(text).worktreePath], ['complete', checkout.path],
    'and the whole text says it is finished, naming this checkout as the head did');
  // Two plans match, so the `complete` one is dropped to select this one: its status is what selected it.
  writeFileSync(path.join(dir, 'a-finished.md'), planText({ status: 'complete', worktree: checkout.path, slices: ['complete'] }));
  writeFileSync(path.join(dir, 'b-crosses.md'), text);
  const errors = new Set();
  assert.deepEqual(progressSection(ctx, only(checkout), errors), { plan: 'b-crosses.md', phase: null, slices: null, branch: null, checkout: null },
    'both plans are finished once it is read whole, so the all-complete rule leaves none live: `done` would count a plan the rule excludes');
  assert.deepEqual([...errors], ['progress'], 'the read could not finish, so the section says which read failed');
  // Alone, that status selected nothing: the plan is not dropped for being finished, and the whole read is the answer.
  rmSync(path.join(dir, 'a-finished.md'));
  const alone = new Set();
  assert.deepEqual(progressSection(ctx, only(checkout), alone), { plan: 'b-crosses.md', phase: 'done', slices: counts({ total: 2, complete: 1, pending: 1 }), branch: null, checkout: checkout.path });
  assert.deepEqual([...alone], []);
});

test('a plan that cannot be read names progress in errors; a file that is no plan of this shape does not', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const checkout = { path: env.dir, branch: null };
  const mine = planText({ worktree: checkout.path, slices: ['complete', 'pending'] });
  const resolved = { plan: 'task-plan.md', phase: 'implementing', slices: counts({ total: 2, complete: 1, pending: 1 }), branch: null, checkout: checkout.path };
  const read = (files) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    writeFileSync(path.join(dir, 'task-plan.md'), mine);
    for (const [name, write] of Object.entries(files)) write(path.join(dir, name));
    const errors = new Set();
    return { progress: progressSection(ctx, only(checkout), errors), errors: [...errors] };
  };
  const text = (body) => (file) => writeFileSync(file, body);
  assert.deepEqual(read({ 'notes.md': text('# Notes\n\nNo frontmatter block at all.\n'), 'README.txt': text('---\nstatus: "ready"\n---\n') }),
    { progress: resolved, errors: [] }, 'a file with no frontmatter block carries no workspace_decision and is no failed read');
  assert.deepEqual(read({ 'cut.md': text(`---\nstatus: "ready"\nnotes: "${'x'.repeat(5000)}"\n---\n`) }), { progress: resolved, errors: ['progress'] },
    'a frontmatter block the 4 KiB head read cut the close off could still be this session`s plan');
  assert.deepEqual(read({ 'twice.md': text('---\nstatus: "ready"\nstatus: "blocked"\n---\n') }), { progress: resolved, errors: ['progress'] },
    'a frontmatter the readers refuse is a read that failed, not an answer');
  assert.deepEqual(read({ 'folder.md': (file) => mkdirSync(file) }), { progress: resolved, errors: ['progress'] }, 'an entry that is no regular file');
  if (POSIX) {
    assert.deepEqual(read({ 'link.md': (file) => symlinkSync(path.join(dir, 'task-plan.md'), file) }), { progress: resolved, errors: ['progress'] }, 'no read follows a symlink');
    // process-proof: only a real FIFO in the plans folder shows that the head read of a candidate never waits on one
    assert.deepEqual(read({ 'pipe.md': (file) => spawnSync('mkfifo', [file]) }), { progress: resolved, errors: ['progress'] }, 'and none waits on a FIFO');
  }
  // The resolved plan itself: what cannot be read of it leaves its name and no count, with the section named in `errors`.
  const broken = read({ 'task-plan.md': text(planText({ worktree: checkout.path, slices: ['pending'] }).replace('status: "pending"', 'status: "pending"\nstatus: "complete"')) });
  assert.deepEqual(broken, { progress: { plan: 'task-plan.md', phase: null, slices: null, branch: null, checkout: null }, errors: ['progress'] }, 'a slice the parser refuses refuses the count, as `aidrian plan` refuses to mark it');
  const huge = read({ 'task-plan.md': text(`${planText({ worktree: checkout.path, slices: ['pending'] })}\n${'x'.repeat(1024 * 1024)}`) });
  assert.deepEqual(huge, { progress: { plan: 'task-plan.md', phase: null, slices: null, branch: null, checkout: null }, errors: ['progress'] }, 'a plan past the 1 MiB cap is refused, not truncated');
  // Above the scan`s cap the answer would come from a listing it had to stop reading, so it reads nothing: the section
  // throws, which the snapshot`s own runner turns into a null section with `progress` in `errors`, as it does for a
  // state folder inside a checkout.
  for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
  for (let n = 0; n <= PLANS_SCAN.entries; n += 1) writeFileSync(path.join(dir, `plan-${n}.md`), n === 0 ? mine : '# not a plan\n');
  assert.throws(() => progressSection(ctx, only(checkout), new Set()), /513 plans/u);
  rmSync(path.join(dir, `plan-${PLANS_SCAN.entries}.md`), { force: true });
  const under = new Set();
  assert.deepEqual(progressSection(ctx, only(checkout), under), { plan: 'plan-0.md', phase: 'implementing', slices: counts({ total: 2, complete: 1, pending: 1 }), branch: null, checkout: checkout.path });
  assert.deepEqual([...under], [], `${PLANS_SCAN.entries} entries are read whole`);
});

test('the progress section and the line, end to end, for the worktree the plan names and for a plan already complete', (t) => {
  const env = setup(t);
  const tree = path.join(env.dir, '.worktrees', 'task');
  // process-proof: only a worktree git itself made inside the checkout puts both in `git worktree list`, which is what the innermost rule has to pick from
  git(env.dir, 'worktree', 'add', '-q', '-b', 'feat/task', tree);
  const dir = plansFolder(env.projectState());
  writeFileSync(path.join(dir, 'task-plan.md'), planText({ worktree: tree, slices: ['complete', 'complete', 'in_progress', 'pending'] }));
  const inTree = env.run([], { cwd: tree });
  assert.deepEqual(inTree.json.progress, { plan: 'task-plan.md', phase: 'implementing', slices: counts({ total: 4, complete: 2, inProgress: 1, pending: 1 }) });
  assert.deepEqual(inTree.json.errors, []);
  const line = env.run(['--line'], { cwd: tree });
  assert.equal(line.stdout, '📋 implementing · 2/4 complete\n');
  assert.match(line.stdout, CLEAN);
  // The main checkout holds that worktree, so a rule that took the list`s first entry would call its plan the session`s.
  const inMain = env.run([]);
  assert.deepEqual([inMain.json.progress, inMain.json.errors], [null, []]);
  assert.equal(env.run(['--line']).stdout, '\n');
  // Every slice marked complete and the plan itself not: the fraction is forced to N/N, and with no review record read
  // the row falls back to it rather than naming a round it never read.
  writeFileSync(path.join(dir, 'task-plan.md'), planText({ worktree: tree, slices: ['complete', 'complete'] }));
  const reviewing = env.run([], { cwd: tree });
  assert.deepEqual([reviewing.json.progress.phase, reviewing.json.review], ['in review', null], 'no session, so no pull request and no record');
  assert.equal(env.run(['--line'], { cwd: tree }).stdout, '📋 in review · 2/2 complete\n');
  // A finished plan is kept as the durable record, so it reads as done, with its size and no percentage on either surface.
  writeFileSync(path.join(dir, 'task-plan.md'), planText({ status: 'complete', worktree: tree, slices: ['complete', 'complete'] }));
  const finished = env.run([], { cwd: tree });
  assert.deepEqual(finished.json.progress, { plan: 'task-plan.md', phase: 'done', slices: counts({ total: 2, complete: 2 }) });
  const doneLine = env.run(['--line'], { cwd: tree }).stdout;
  assert.equal(doneLine, '📋 done · 2 slices\n');
  assert.doesNotMatch(doneLine, /%/u);
  assert.doesNotMatch(JSON.stringify(finished.json.progress), /%|100/u);
});

test('an orchestrating session in the main checkout resolves the plan of a worktree its own record says it created', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const tree = path.join(env.dir, '.worktrees', 'task');
  // process-proof: only a worktree git itself made is in `git worktree list` with the branch it is on now, which is where a links-derived candidate takes its branch from
  git(env.dir, 'worktree', 'add', '-q', '-b', 'feat/task', tree);
  const dir = plansFolder(env.projectState());
  writeFileSync(path.join(dir, 'task-plan.md'), planText({ worktree: tree, branch: 'feat/task', slices: ['complete', 'in_progress', 'pending'] }));
  const marked = counts({ total: 3, complete: 1, inProgress: 1, pending: 1 });
  // The session a person watches is this one: it wrote the plan, created the worktree and dispatched the slice, while
  // the slice's implementer is a subagent with no status line at all.
  const blank = env.run(['--session', ID]);
  assert.deepEqual([blank.json.progress, blank.json.errors], [null, []], 'with no record of creating it the main checkout names no plan, as before');
  writeLinks(env, ID, [worktreeRow({ branch: 'feat/task', cwd: tree })]);
  const resolved = env.run(['--session', ID]);
  assert.deepEqual(resolved.json.progress, { plan: 'task-plan.md', phase: 'implementing', slices: marked },
    'a plan naming a worktree this session`s own record says it created is this session`s plan');
  assert.deepEqual(resolved.json.errors, []);
  assert.deepEqual(resolved.json.links, { branch: 'feat/task', worktree: tree, source: 'own' }, 'the same row the links section shows, read once for both');
  assert.deepEqual(env.run([]).json.progress, null, 'without --session there are no rows to read, and the checkout answers alone');
  // The row's branch is the one the worktree was created with; the list carries the one it is on now. A worktree
  // repurposed for another task must not match the plan it was made for.
  // process-proof: only a real branch switch in that worktree moves what `git worktree list` carries for it
  git(tree, 'switch', '-q', '-c', 'fix/another-task');
  const switched = env.run(['--session', ID]);
  assert.deepEqual([switched.json.progress, switched.json.errors], [null, []], 'the branch comes from the list, never from the row: unsupported, not failed');
  // process-proof: only git itself takes a worktree out of its own list, which is what leaves the row naming a folder git no longer lists
  git(env.dir, 'worktree', 'remove', '--force', tree);
  const removed = env.run(['--session', ID]);
  assert.deepEqual([removed.json.progress, removed.json.errors, removed.json.links], [null, [], null], 'a worktree git no longer lists is no candidate');
});

test('the candidate groups decide in order, and the shipped rules run unchanged inside each of them', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const [treeA, treeB] = ['a', 'b'].map((name) => path.join(env.base, 'trees', name));
  for (const tree of [treeA, treeB]) mkdirSync(tree, { recursive: true });
  const entry = (at, branch, prunable = false) => ({ path: at, main: at === env.dir, head: 'a', branch, locked: false, prunable });
  const listed = [entry(env.dir, 'main'), entry(treeA, 'feat/a'), entry(treeB, 'feat/b')];
  const slices = ['complete', 'pending'];
  const marked = counts({ total: 2, complete: 1, pending: 1 });
  const plans = {
    'a-plan.md': planText({ worktree: treeA, branch: 'feat/a', slices }),
    'b-plan.md': planText({ worktree: treeB, branch: 'feat/b', slices }),
    'main-plan.md': planText({ worktree: env.dir, branch: 'main', slices }),
  };
  // The section for a session in the main checkout whose own rows are `own` — null for a links.jsonl that cannot be
  // read — and whose nearest earlier session's are `inherited`, over the plans `files`: { progress, errors, ancestors },
  // the last counting the ancestor groups the section asked for.
  const read = (files, { own = [], inherited = null, rows = true, list = () => listed } = {}) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), plans[text] ?? text);
    const errors = new Set();
    let ancestors = 0;
    // The marked groups read plans.jsonl through the same reader; this fake holds no marks, so `ancestors` counts the
    // link groups alone, which is what this case is about (the marked groups have their own case below).
    const reader = { own: (name) => (name === PLANS ? [] : own), ancestor: (index, name) => (name === PLANS ? null : (ancestors++, index === 0 ? inherited : null)) };
    const groups = planCheckouts(env.dir, env.dir, list, rows ? reader : null, errors);
    return { progress: progressSection(ctx, groups, errors), errors: [...errors], ancestors };
  };
  const created = [worktreeRow({ branch: 'feat/a', cwd: treeA })];
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: created }),
    { progress: { plan: 'a-plan.md', phase: 'implementing', slices: marked, branch: 'feat/a', checkout: treeA }, errors: [], ancestors: 0 },
    'group 2: the worktree the session`s own rows say it created, through the branch git lists that worktree on');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }), { progress: null, errors: [], ancestors: 1 }, 'with no row of its own the checkout answers alone');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: created, rows: false }), { progress: null, errors: [], ancestors: 0 },
    'and without --session there is no reader at all, which is today`s behaviour');
  // The checkout wins, so every session that resolves a plan today resolves the same plan after this change.
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md', 'main-plan.md': 'main-plan.md' }, { own: created }),
    { progress: { plan: 'main-plan.md', phase: 'implementing', slices: marked, branch: 'main', checkout: env.dir }, errors: [], ancestors: 0 },
    'group 1 decides, and the groups after it are never built');
  // A links-derived candidate's branch comes from the list entry, never from the row, which carries the branch the
  // worktree was created with: `aidrian plan`'s own refusal then drops a plan written for another task at that path.
  const switched = [entry(env.dir, 'main'), entry(treeA, 'fix/another-task')];
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: created, list: () => switched }), { progress: null, errors: [], ancestors: 1 },
    'a worktree since switched to another task`s branch does not resolve the plan it was made for');
  // And the row is then no candidate at all, not a candidate on the new branch: the folder was switched or cleaned up
  // and recreated for another task, that task can have a plan of its own naming this very path, and following the live
  // branch to it would show **another task's** progress as this session's.
  const otherTask = planText({ worktree: treeA, branch: 'fix/another-task', slices });
  assert.deepEqual(read({ 'other-task.md': otherTask }, { own: created, list: () => switched }), { progress: null, errors: [], ancestors: 1 },
    'the plan of the task the folder was switched to is that task`s, and this session`s row is a claim it has lost');
  assert.deepEqual(read({ 'other-task.md': otherTask }, { own: [worktreeRow({ branch: 'fix/another-task', cwd: treeA })], list: () => switched }),
    { progress: { plan: 'other-task.md', phase: 'implementing', slices: marked, branch: 'fix/another-task', checkout: treeA }, errors: [], ancestors: 0 },
    'a session that created the folder for that task keeps it: the branches agree');
  // A row carries a branch by its own shape (isWorktreeRow), so only the entry's side can be missing: a detached
  // worktree, as during a rebase, says nothing about having changed task, and there the path's verdict stands alone.
  assert.deepEqual(read({ 'a-plan.md': planText({ worktree: treeA, slices }) }, { own: created, list: () => [entry(env.dir, 'main'), entry(treeA, null)] }),
    { progress: { plan: 'a-plan.md', phase: 'implementing', slices: marked, branch: null, checkout: treeA }, errors: [], ancestors: 0 }, 'a detached worktree, as during a rebase');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: [worktreeRow({ branch: null, cwd: treeA })] }), { progress: null, errors: [], ancestors: 1 },
    'a row with no branch is no worktree row at all, and never was');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: created, list: () => [entry(env.dir, 'main'), entry(treeA, 'feat/a', true)] }),
    { progress: null, errors: [], ancestors: 1 }, 'a prunable entry is no worktree git still lists');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: [worktreeRow({ branch: 'feat/a', cwd: path.join(env.base, 'trees', 'gone') })] }),
    { progress: null, errors: [], ancestors: 1 }, 'and a row whose cwd no entry names is no candidate');
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: [], list: () => { throw new Error('list'); } }), { progress: null, errors: [], ancestors: 1 },
    'a worktree list that could not be read confirms no row, and fails nothing');
  // Two rows of one worktree, as a session that created it twice appends: one plan, never two matches of it.
  const twice = [...created, worktreeRow({ branch: 'feat/earlier', cwd: treeA })];
  assert.deepEqual(read({ 'a-plan.md': planText({ worktree: treeA, slices }) }, { own: twice }),
    { progress: { plan: 'a-plan.md', phase: 'implementing', slices: marked, branch: 'feat/a', checkout: treeA }, errors: [], ancestors: 0 }, 'one plan matched through two candidates of one group is one plan');
  // Two live plans of one group: either could be the plan in force, so the section refuses rather than counting one,
  // and the refusal decides as a match does — the groups after it are never built.
  const both = { own: [...created, worktreeRow({ branch: 'feat/b', cwd: treeB })], inherited: [worktreeRow({ branch: 'main', cwd: env.dir })] };
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md', 'b-plan.md': 'b-plan.md' }, both),
    { progress: null, errors: ['progress'], ancestors: 0 }, 'two live plans in one group refuse, and the refusal decides as a match does: no ancestor group is built');
  assert.deepEqual(read({ 'a-plan.md': planText({ status: 'complete', worktree: treeA, branch: 'feat/a', slices: ['complete'] }), 'b-plan.md': 'b-plan.md' }, both),
    { progress: { plan: 'b-plan.md', phase: 'implementing', slices: marked, branch: 'feat/b', checkout: treeB }, errors: [], ancestors: 0 }, 'and a finished plan of the group is dropped, as in the checkout group');
  // The earlier session's rows come last, nearest first, and only while no earlier group has decided.
  assert.deepEqual(read({ 'b-plan.md': 'b-plan.md' }, { own: created, inherited: [worktreeRow({ branch: 'feat/b', cwd: treeB })] }),
    { progress: { plan: 'b-plan.md', phase: 'implementing', slices: marked, branch: 'feat/b', checkout: treeB }, errors: [], ancestors: 1 }, 'group 3: a handoff hands the task over with the worktree');
  // The file is a source of the answer now, so a failure to read it is one the section says.
  assert.deepEqual(read({ 'a-plan.md': 'a-plan.md' }, { own: null, inherited: [worktreeRow({ branch: 'feat/a', cwd: treeA })] }),
    { progress: null, errors: ['progress'], ancestors: 0 }, 'a links.jsonl that cannot be read names progress in errors and ends the walk');
  assert.deepEqual(read({ 'main-plan.md': 'main-plan.md' }, { own: null }), { progress: { plan: 'main-plan.md', phase: 'implementing', slices: marked, branch: 'main', checkout: env.dir }, errors: [], ancestors: 0 },
    'and the section keeps the plan an earlier group resolved, which it never had to read a row for');
});

// One row of a session's plans.jsonl, as `aidrian plan set` and `aidrian plan record` append it (lib/session-plan-marks.mjs).
const planRow = (plan, at = Date.now() - 60_000) => ({ at: new Date(at).toISOString(), kind: 'plan', plan });
// `rows` as the plans.jsonl of the session `id` under the state folder `state`.
function writePlans(state, id, rows) {
  const folder = path.join(state, 'sessions', id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(folder, PLANS), rows.map((row) => `${JSON.stringify(row)}\n`).join(''), { mode: 0o600 });
  return folder;
}

// The groups after today's three: the plans the session marked, then each handoff ancestor's handed-down marks. Both
// traced misses are here: a session in a worktree whose plan names a branch without its `feat/` prefix, so group 1
// refuses on the branch and no links row exists; and an orchestrator whose only links row names a slice worktree
// branched from the task worktree the plan names, so no group's path matches.
test('a marked plan resolves after the checkout and link groups, by its file name, with the shipped rules inside the group', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const [task, slice] = ['task', 'task-s1'].map((name) => path.join(env.base, 'trees', name));
  for (const tree of [task, slice]) mkdirSync(tree, { recursive: true });
  const entry = (at, branch, prunable = false) => ({ path: at, main: at === env.dir, head: 'a', branch, locked: false, prunable });
  const listed = [entry(env.dir, 'main'), entry(task, 'feat/task-accept'), entry(slice, 'feat/task-s1')];
  const slices = ['complete', 'in_progress', 'pending'];
  const marked = counts({ total: 3, complete: 1, inProgress: 1, pending: 1 });
  const plans = {
    'short-branch.md': planText({ worktree: task, branch: 'task-accept', slices }),
    'task-plan.md': planText({ worktree: task, branch: 'feat/task-accept', slices }),
    'main-plan.md': planText({ worktree: env.dir, branch: 'main', slices }),
    'other-plan.md': planText({ worktree: path.join(env.base, 'trees', 'unlisted'), slices }),
    'finished.md': planText({ status: 'complete', worktree: task, slices: ['complete'] }),
    'not-a-plan.md': '# no frontmatter\n',
  };
  // The section for a session in `cwd` whose own links rows are `own` and whose own marks are `marks` — null for a
  // plans.jsonl that cannot be read — and whose nearest earlier session marked `inherited`: { progress, errors, pulled },
  // the last counting the reads of a plans.jsonl the section asked for, the session's own and each ancestor's.
  const read = (names, { cwd = env.dir, top = cwd, own = [], marks = [], inherited = [], list = () => listed } = {}) => {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const name of names) writeFileSync(path.join(dir, name), plans[name]);
    const errors = new Set();
    const pulled = { own: 0, ancestor: 0 };
    const reader = {
      own: (name) => (name === PLANS ? (pulled.own++, marks) : own),
      ancestor: (index, name) => {
        if (name === PLANS && index === 0) pulled.ancestor++;
        if (index > 0) return null;
        return name === PLANS ? inherited.map((plan) => planRow(plan)) : [];
      },
    };
    const groups = planCheckouts(cwd, top, list, reader, errors);
    return { progress: progressSection(ctx, groups, errors), errors: [...errors], pulled };
  };
  const mark = (...names) => names.map((name) => planRow(name));
  const resolved = (plan, branch, checkout, slicesOf = marked, phase = 'implementing') => ({ plan, phase, slices: slicesOf, branch, checkout });
  // Traced shape 1: the session is in the worktree, git lists it on `feat/task-accept`, and the plan names
  // `task-accept`, so group 1 refuses on the branch. The mark names the plan itself, so no branch refuses it there; a
  // short name is still another branch, so the plan ties to no checkout, and its review to nothing.
  const inTree = { cwd: task };
  assert.deepEqual(read(['short-branch.md'], inTree), { progress: null, errors: [], pulled: { own: 1, ancestor: 1 } }, 'unmarked, the branch refuses it and nothing else names it');
  assert.deepEqual(read(['short-branch.md'], { ...inTree, marks: mark('short-branch.md') }),
    { progress: resolved('short-branch.md', null, null), errors: [], pulled: { own: 1, ancestor: 0 } },
    'group 4: the plan the session marked, and no checkout, since `task-accept` is not the branch git lists');
  // Traced shape 2: the orchestrator's only links row names the slice worktree, and the plan names the task worktree.
  const orchestrator = { own: [worktreeRow({ branch: 'feat/task-s1', cwd: slice })] };
  assert.deepEqual(read(['task-plan.md'], orchestrator).progress, null, 'unmarked, no group`s path matches');
  assert.deepEqual(read(['task-plan.md'], { ...orchestrator, marks: mark('task-plan.md') }).progress, resolved('task-plan.md', 'feat/task-accept', task));
  // The checkout and link groups come first, so every plan that resolves today resolves the same, and the record is
  // never read.
  assert.deepEqual(read(['main-plan.md', 'task-plan.md'], { marks: mark('task-plan.md') }),
    { progress: resolved('main-plan.md', 'main', env.dir), errors: [], pulled: { own: 0, ancestor: 0 } }, 'group 1 decides over a different marked plan');
  // Inside the group the shipped rules: finished plans dropped where two or more match, two still live refuse, and the
  // refusal decides as a match does.
  assert.deepEqual(read(['finished.md', 'task-plan.md'], { marks: mark('finished.md', 'task-plan.md') }).progress, resolved('task-plan.md', 'feat/task-accept', task),
    'a finished marked plan is dropped beside a live one');
  assert.deepEqual(read(['finished.md'], { marks: mark('finished.md') }).progress, resolved('finished.md', 'feat/task-accept', task, counts({ total: 1, complete: 1 }), 'done'),
    'a single finished marked plan still counts');
  assert.deepEqual(read(['task-plan.md', 'other-plan.md', 'main-plan.md'], { cwd: slice, marks: mark('task-plan.md', 'other-plan.md'), inherited: ['main-plan.md'] }),
    { progress: null, errors: ['progress'], pulled: { own: 1, ancestor: 0 } }, 'two live marked plans refuse, and the plan an ancestor marked is not tried');
  assert.deepEqual(read(['task-plan.md'], { marks: mark('task-plan.md', 'task-plan.md') }).progress, resolved('task-plan.md', 'feat/task-accept', task),
    'two marks of one plan are one plan');
  // A mark is display data that names a file: a gone plan, and a file that is no plan of this shape, are no candidate.
  assert.deepEqual(read(['task-plan.md'], { cwd: slice, marks: mark('gone.md') }), { progress: null, errors: [], pulled: { own: 1, ancestor: 1 } }, 'a marked plan that is gone');
  assert.deepEqual(read(['task-plan.md', 'not-a-plan.md'], { cwd: slice, marks: mark('not-a-plan.md') }).progress, null, 'a marked file with no frontmatter');
  // The tie: a marked plan whose own path names no listed worktree resolves with no checkout and no branch, so no
  // review is tied to it.
  assert.deepEqual(read(['other-plan.md'], { marks: mark('other-plan.md') }).progress, resolved('other-plan.md', null, null));
  assert.deepEqual(read(['task-plan.md'], { marks: mark('task-plan.md'), list: () => [entry(env.dir, 'main'), entry(task, 'feat/task-accept', true)] }).progress,
    resolved('task-plan.md', null, null), 'a prunable entry ties nothing');
  // An ancestor's marks come after the session's own, and only while undecided.
  assert.deepEqual(read(['task-plan.md'], { cwd: slice, inherited: ['task-plan.md'] }),
    { progress: resolved('task-plan.md', 'feat/task-accept', task), errors: [], pulled: { own: 1, ancestor: 1 } }, 'group 5: the nearest ancestor`s marks');
  // A plans.jsonl of the session's own that cannot be read is a source of the answer, so the section says so and ends.
  assert.deepEqual(read(['task-plan.md'], { cwd: slice, marks: null, inherited: ['task-plan.md'] }),
    { progress: null, errors: ['progress'], pulled: { own: 1, ancestor: 0 } }, 'an unreadable own plans.jsonl names progress in errors');
  assert.deepEqual(read(['main-plan.md'], { marks: null }).progress, resolved('main-plan.md', 'main', env.dir), 'and is never read where an earlier group decided');
  // With no plan in plans/ no mark can name one, so the record is not read at all.
  assert.deepEqual(read([], { cwd: slice, marks: null }), { progress: null, errors: [], pulled: { own: 0, ancestor: 0 } }, 'an empty plans folder reads no record');
  // And where no earlier group held a candidate, so nothing has listed plans/ yet: a folder no checkout holds, and no
  // folder git reported for it.
  assert.deepEqual(read([], { cwd: path.join(env.base, 'trees'), top: null, marks: null }), { progress: null, errors: [], pulled: { own: 0, ancestor: 0 } },
    'with no earlier candidate the plans folder is still listed before the record is read');
  // A failed links read still ends the walk before the marked groups, as today.
  assert.deepEqual(read(['task-plan.md'], { cwd: slice, own: null, marks: mark('task-plan.md') }),
    { progress: null, errors: ['progress'], pulled: { own: 0, ancestor: 0 } }, 'an unreadable links.jsonl ends the walk');
});

// Derived from the function rather than restated: over today's groups, an appended marked group that names nothing
// changes no answer and no error, so the groups 1-3 keep their meaning whatever follows them.
test('an empty marked group after today`s groups changes no answer the checkout and link groups give', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const tree = path.join(env.base, 'trees', 'a');
  mkdirSync(tree, { recursive: true });
  const fixtures = {
    'main.md': planText({ worktree: env.dir, slices: ['complete', 'pending'] }),
    'tree.md': planText({ worktree: tree, branch: 'feat/a', slices: ['in_progress'] }),
    'other.md': planText({ worktree: tree, branch: 'feat/b', slices: ['pending'] }),
    'done.md': planText({ status: 'complete', worktree: env.dir, slices: ['complete'] }),
  };
  const shapes = [
    only({ path: env.dir, branch: null }), only({ path: env.dir, branch: 'main' }), only(null),
    [[], [{ path: tree, branch: 'feat/a' }]], [[{ path: env.dir, branch: null }], [{ path: tree, branch: 'feat/a' }]],
    [[{ path: tree, branch: 'feat/b' }]], [[{ path: env.dir, branch: null }, { path: tree, branch: 'feat/a' }]],
  ];
  const empty = () => [...markedGroups({ own: () => [], ancestor: () => null }, () => [])];
  const answers = [];
  for (const names of [['main.md'], ['tree.md'], ['main.md', 'tree.md'], ['main.md', 'done.md'], ['other.md', 'tree.md'], []]) {
    for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
    for (const name of names) writeFileSync(path.join(dir, name), fixtures[name]);
    for (const groups of shapes) {
      const [today, after] = [new Set(), new Set()];
      const expected = { progress: progressSection(ctx, groups, today), errors: [...today] };
      assert.deepEqual({ progress: progressSection(ctx, [...groups, ...empty()], after), errors: [...after] }, expected, `${names} over ${JSON.stringify(groups)}`);
      answers.push(expected.progress?.plan ?? null);
    }
  }
  assert.ok(answers.includes('main.md') && answers.includes('tree.md') && answers.includes(null), `the fixtures reach a match and a miss: ${answers}`);
});

// Through the real reader: an ancestor hands its marks down up to its hop, on any repository, so a project whose remotes
// cannot be read still inherits them.
test('a plan the ancestor marked before its hop resolves, one it marked after does not, and the remotes are not asked', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const parent = 'mom-1';
  writeFileSync(path.join(dir, 'early.md'), planText({ worktree: path.join(env.base, 'unlisted'), slices: ['complete', 'pending'] }));
  writeFileSync(path.join(dir, 'late.md'), planText({ worktree: path.join(env.base, 'unlisted'), slices: ['pending'] }));
  const own = writePlans(ctx.state, ID, []);
  const hopAt = Date.now() - 10 * 60_000;
  let remotes = 0;
  const read = (rows) => {
    writePlans(ctx.state, parent, rows);
    const reader = rowReader({
      own, files: { [PLANS]: PLANS_MAX_BYTES, 'links.jsonl': 64 * 1024 }, chain: () => [{ id: parent, hopAt }], remotes: () => (remotes++, null),
      state: ctx.state, checkouts: ctx.checkouts, checks: { [PLANS]: isPlanRow }, unscoped: [PLANS],
    });
    const errors = new Set();
    const found = progressSection(ctx, planCheckouts(env.dir, env.dir, () => [], reader, errors), errors);
    return { plan: found?.plan ?? null, phase: found?.phase ?? null, errors: [...errors] };
  };
  assert.deepEqual(read([planRow('early.md', hopAt - 60_000)]), { plan: 'early.md', phase: 'implementing', errors: [] }, 'marked before the hop: handed down');
  assert.deepEqual(read([planRow('late.md', hopAt + 60_000)]), { plan: null, phase: null, errors: [] }, 'marked after the hop: the ancestor`s, not this session`s');
  assert.deepEqual(read([planRow('early.md', hopAt - 60_000), { ...planRow('late.md', hopAt - 60_000), extra: 1 }]).plan, 'early.md', 'a row of another shape is no mark');
  // The links groups ask the remotes once and end the walk on null; the plan rows never ask.
  assert.equal(remotes, 3, 'one remotes read a reader, for the links ancestor alone');
});

// The OpenCode cockpit's family: a child session records its marks under its own id, so the root's snapshot reads them
// only where `--member` names the child, and each member's rows pass the checks the session's own rows pass.
test('a member`s marks join the session`s own marked group, each row held to the checks of the session`s own', { skip: WITHOUT_POSIX }, (t) => {
  const env = setup(t);
  const state = env.projectState();
  const dir = plansFolder(state);
  const unlisted = path.join(env.base, 'trees', 'unlisted');
  writeFileSync(path.join(dir, 'child.md'), planText({ worktree: unlisted, slices: ['complete', 'pending'] }));
  writeFileSync(path.join(dir, 'other.md'), planText({ worktree: unlisted, slices: ['pending'] }));
  const progress = (...members) => {
    const { status, json } = env.run(['--session', ID, ...members.flatMap((id) => ['--member', id])]);
    assert.equal(status, 0, members.join(' '));
    return { plan: json.progress?.plan ?? null, phase: json.progress?.phase ?? null, errors: json.errors.filter((name) => name === 'progress') };
  };
  writePlans(state, 'child-1', [planRow('child.md')]);
  assert.deepEqual(progress(), { plan: null, phase: null, errors: [] }, 'a child`s mark is not the session`s without --member');
  assert.deepEqual(progress('child-1'), { plan: 'child.md', phase: 'implementing', errors: [] }, 'with it, the child`s mark is group 4`s');
  assert.deepEqual(progress(ID, 'child-1', 'child-1'), { plan: 'child.md', phase: 'implementing', errors: [] }, 'the session`s own id and a repeat add nothing');
  // A second live plan in one family refuses, so a row that passed no check would show here as a refusal.
  writePlans(state, 'child-2', [planRow('other.md')]);
  assert.deepEqual(progress('child-1', 'child-2'), { plan: null, phase: null, errors: ['progress'] }, 'two live plans marked in one family refuse');
  writePlans(state, 'child-2', [{ ...planRow('other.md'), extra: 1 }, { at: 'yesterday', kind: 'plan', plan: 'other.md' }, planRow('other.md', Date.now() + 10 * 60_000)]);
  assert.deepEqual(progress('child-1', 'child-2'), { plan: 'child.md', phase: 'implementing', errors: [] }, 'a malformed row and one dated ahead are no marks');
  // A member that cannot be read is said, and the group is built from the members that could be.
  // A symlink is refused by the line that refuses a named pipe (session-folder.mjs readSessionTail), at no process; it
  // leads to valid marks of a second live plan, so a reader that followed it would refuse the group instead.
  const linked = path.join(state, 'sessions', 'child-3');
  mkdirSync(linked, { recursive: true, mode: 0o700 });
  symlinkSync(path.join(writePlans(state, 'child-4', [planRow('other.md')]), PLANS), path.join(linked, PLANS));
  assert.deepEqual(progress('child-3', 'child-1'), { plan: 'child.md', phase: 'implementing', errors: ['progress'] }, 'an unreadable member names progress, and the others still count');
  assert.deepEqual(progress('child-9', 'child-1'), { plan: 'child.md', phase: 'implementing', errors: [] }, 'a member with no folder marked nothing');
});

test('--member needs --session, at most 64 members, and session ids', (t) => {
  const env = setup(t);
  const members = (count) => Array.from({ length: count }, (_, index) => ['--member', `child-${index}`]).flat();
  for (const args of [['--member', 'child-1'], ['--session', ID, ...members(65)], ['--session', ID, '--member', 'bad id'], ['--session', ID, '--member', '../x']]) {
    const { status, stdout, stderr } = env.run(args);
    assert.deepEqual([status, stdout], [1, ''], args.slice(0, 4).join(' '));
    assert.match(stderr, /\[--member ID\]/u);
  }
  assert.equal(env.run(['--session', ID, ...members(64)]).status, 0, '64 members are allowed');
});

// What the matching costs, which is what a status line pays every refresh: the pairwise form asked the filesystem for
// both sides of every differing pair, so a folder of retained plans against the worktrees a session created was plans
// times checkouts times two. One place reader a snapshot (lib/fs.mjs placeIndex) makes it plans plus checkouts, and the
// whole-text recheck of the plan that matched asks nothing again.
test('plan matching resolves each spelling once a snapshot, however many plans and candidates there are', (t) => {
  const env = setup(t);
  const ctx = snapshotContext(findProject(env.dir), { session: null, transcript: null, validId: false }, new Set());
  const dir = plansFolder(ctx.state);
  const trees = ['a', 'b', 'c'].map((name) => path.join(env.base, 'trees', name));
  for (const tree of trees) mkdirSync(tree, { recursive: true });
  // Each plan names a folder of its own, spelled differently from every candidate, so every pair would be resolved.
  const probes = Array.from({ length: 40 }, (_, index) => path.join(env.base, 'probes', `p${index}`));
  for (const probe of probes) mkdirSync(probe, { recursive: true });
  probes.forEach((probe, index) => writeFileSync(path.join(dir, `p${index}.md`), planText({ worktree: `${probe}${path.sep}`, slices: ['complete', 'pending'] })));
  // And one whose own spelling, with a trailing separator, the filesystem answers for with the candidate's folder.
  writeFileSync(path.join(dir, 'mine.md'), planText({ worktree: `${trees[2]}${path.sep}`, branch: 'feat/c', slices: ['complete', 'pending'] }));
  const group = trees.map((tree, index) => ({ path: tree, branch: `feat/${'abc'[index]}` }));
  // Every realpath the match itself asks for, counted in this process: realDir is the one caller of the native form.
  const asked = [];
  const realRealpath = fs.realpathSync;
  t.after(() => {
    fs.realpathSync = realRealpath;
    syncBuiltinESMExports();
  });
  const wrapper = (...args) => realRealpath(...args);
  wrapper.native = (target, ...rest) => {
    asked.push(String(target));
    return realRealpath.native(target, ...rest);
  };
  fs.realpathSync = wrapper;
  syncBuiltinESMExports();
  const errors = new Set();
  const found = progressSection(ctx, [group], errors);
  assert.deepEqual([found.plan, found.phase, [...errors]], ['mine.md', 'implementing', []], 'the spelling the filesystem answers for still matches');
  // process-proof: the wrapper counts the real calls this snapshot made, and every path below is a real folder on disk
  assert.ok(asked.length > 0, 'the counter saw the match ask the filesystem at all, so the bound below is of real numbers');
  const bound = probes.length + 1 + group.length;
  assert.ok(asked.length <= bound, `${asked.length} realpath calls for ${probes.length + 1} plans and ${group.length} candidates, over ${bound}`);
  assert.equal(asked.length, new Set(asked).size, `each spelling was resolved once: ${asked.length} calls, ${new Set(asked).size} distinct`);
  // The pairwise form asked for both sides of every differing pair, which this stays far below.
  assert.ok(asked.length * 4 < (probes.length + 1) * group.length * 2, `${asked.length} against ${(probes.length + 1) * group.length * 2}`);
});

test('a checkout whose git folder is separate resolves its own plan, though git lists that folder as the main worktree', (t) => {
  const env = setup(t);
  const work = path.join(env.base, 'separate');
  const meta = path.join(env.base, 'separate.git');
  mkdirSync(path.join(work, '.aidrian'), { recursive: true });
  writeFileSync(path.join(work, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  // process-proof: only git itself puts a repository's metadata directory outside the checkout, the layout under test
  git(env.base, 'init', '-q', '-b', 'main', `--separate-git-dir=${meta}`, work);
  // process-proof: what git lists for such a repository is the premise of this case, and no fixture may stand in for it
  assert.match(git(work, 'worktree', 'list', '--porcelain'), new RegExp(`^worktree ${meta}$`, 'mu'),
    'the main entry is the metadata directory, which holds no checkout, so no entry of the list names the checkout');
  const dir = plansFolder(commandCall(['state'], { cwd: work, env: env.env }).stdout.trim());
  writeFileSync(path.join(dir, 'separate-plan.md'), planText({ worktree: work, slices: ['complete', 'pending'] }));
  const run = env.run([], { cwd: work });
  assert.deepEqual(run.json.progress, { plan: 'separate-plan.md', phase: 'implementing', slices: counts({ total: 2, complete: 1, pending: 1 }) },
    'the checkout git named with no work tree is still the session`s own');
  assert.ok(!run.json.errors.includes('progress'), `nothing was refused: ${run.json.errors.join(', ')}`);
  assert.equal(env.run(['--line'], { cwd: work }).stdout, '📋 implementing · 1/2 complete\n');
});

// A repository whose metadata directory stands apart, in the folder `holder`, with a linked worktree of it on
// `feat/task` and the project folder committed on the main branch. From that worktree the main checkout git records is
// the metadata directory's parent, which is the folder the snapshot reads its one worktree list from, so `holder` is
// that folder. Returns the main checkout, the linked worktree, and `holder` as a path.
function separateWorktree(env, holder) {
  const work = path.join(env.base, 'separate');
  const kept = path.join(env.base, holder);
  mkdirSync(kept, { recursive: true });
  mkdirSync(path.join(work, '.aidrian'), { recursive: true });
  writeFileSync(path.join(work, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  // process-proof: only git itself puts a repository's metadata directory outside the checkout and links a worktree to it
  git(env.base, 'init', '-q', '-b', 'main', `--separate-git-dir=${path.join(kept, 'separate.git')}`, work);
  // process-proof: the project folder must be on the branch git checks out for the worktree, which only a real commit puts there
  git(work, 'add', '.');
  // process-proof: and only a committed history lets git add a worktree of this repository at all
  git(work, 'commit', '-q', '-m', 'start');
  const tree = path.join(env.base, 'task');
  // process-proof: only a worktree git itself links to a metadata directory outside the checkout records the common folder these cases turn on
  git(work, 'worktree', 'add', '-q', '-b', 'feat/task', tree);
  // process-proof: that the common folder's parent, not the checkout, is what git records as the main checkout here is the premise of these cases
  assert.equal(path.dirname(git(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir')), kept,
    'the folder the snapshot reads the list from is the metadata directory`s parent, never this worktree');
  return { work, tree, holder: kept };
}

// The plans folder of the project the folder `cwd` is in, emptied.
const plansOf = (env, cwd) => plansFolder(commandCall(['state'], { cwd, env: env.env }).stdout.trim());

test('a linked worktree of such a repository resolves its own plan where the one worktree list cannot be read at all', (t) => {
  const env = setup(t);
  const { tree, holder } = separateWorktree(env, 'meta');
  const plans = plansOf(env, tree);
  // process-proof: that this folder holds no repository, so the one list the snapshot reads fails, is the premise of this case
  const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: holder, encoding: 'utf8', env: { ...process.env, ...GIT_CONFIG_NONE } });
  assert.notEqual(listed.status, 0, `the metadata directory's parent holds no repository: ${listed.stdout}`);
  writeFileSync(path.join(plans, 'task-plan.md'), planText({ worktree: tree, slices: ['complete', 'pending'] }));
  const run = env.run([], { cwd: tree });
  assert.deepEqual(run.json.progress, { plan: 'task-plan.md', phase: 'implementing', slices: counts({ total: 2, complete: 1, pending: 1 }) },
    'the folder git named for this one names the checkout by path, with no entry of a list to go by');
  assert.ok(!run.json.errors.includes('progress'), `the plan resolved, so nothing was refused: ${run.json.errors.join(', ')}`);
  assert.ok(run.json.errors.includes('worktrees'), 'the list itself still failed, which every section that needs it says');
  assert.equal(env.run(['--line'], { cwd: tree }).stdout, '⚠️ unavailable: worktrees · 📋 implementing · 1/2 complete\n',
    'the line says the list failed and still shows the plan it did not need it for');
  // A plan of another checkout stays another task's, with no list to go by and nothing refused.
  rmSync(path.join(plans, 'task-plan.md'));
  writeFileSync(path.join(plans, 'other-plan.md'), planText({ worktree: path.join(env.base, 'other'), slices: ['pending'] }));
  const other = env.run([], { cwd: tree });
  assert.deepEqual([other.json.progress, other.json.errors.includes('progress')], [null, false],
    'no plan names this checkout: unsupported, not failed, and the path identified the checkout without the list');
});

// The measure the row draws behind each phase word (docs/handoff.md#the-plan-row): the task's size where the phase
// forces the fraction, the fraction where it is free, and the review loop's own numbers at `in review`.
test('the line draws the measure the phase calls for, and none of them without the phase word', () => {
  const line = (progress) => snapshotLine({ progress });
  assert.equal(line({ plan: 'p.md', phase: 'implementing', slices: counts({ total: 4, complete: 2 }) }), '📋 implementing · 2/4 complete');
  assert.equal(line({ plan: 'p.md', phase: 'blocked', slices: counts({ total: 4, complete: 1, blocked: 1 }) }), '📋 blocked · 1/4 complete',
    'free: a plan can be blocked at any point');
  assert.equal(line({ plan: 'p.md', phase: 'planning', slices: counts({ total: 4, pending: 4 }) }), '📋 planning · 0/4 complete',
    'free: open-questions fixes no slice`s status, so 0/N there is a measurement');
  assert.equal(line({ plan: 'p.md', phase: 'not started', slices: counts({ total: 2, pending: 2 }) }), '📋 not started · 2 slices',
    'forced to 0/N, so the number left to report is the task`s size');
  assert.equal(line({ plan: 'p.md', phase: 'done', slices: counts({ total: 4, complete: 4 }) }), '📋 done · 4 slices', 'forced to N/N');
  assert.equal(line({ plan: 'p.md', phase: 'done', slices: counts({ total: 1, complete: 1 }) }), '📋 done · 1 slice', 'and the noun agrees');
  // `done` forces N/N only while the plan`s own status agrees with its slices. The frontmatter can stay `complete`
  // after `aidrian plan set` reopens a slice — phaseOf still gives `done` — and there the fraction is the one place the
  // discrepancy shows, so the row keeps it rather than reporting the task`s size.
  assert.equal(line({ plan: 'p.md', phase: 'done', slices: counts({ total: 2, complete: 1, pending: 1 }) }), '📋 done · 1/2 complete',
    'a reopened slice under a plan marked complete still shows');
  assert.equal(line({ plan: 'p.md', phase: 'done', slices: counts({ total: 4, complete: 3, inProgress: 1 }) }), '📋 done · 3/4 complete');
  assert.equal(line({ plan: 'p.md', phase: 'planning', slices: counts({}) }), '📋 planning', 'with no slice the phase word stands alone');
  assert.equal(line({ plan: 'p.md', phase: null, slices: counts({ total: 2, other: 2 }) }), '', 'no phase word, so no measure either');
  assert.equal(line({ plan: 'p.md', phase: null, slices: null }), '');
  assert.equal(line(null), '');
  // No compact surface draws a percentage: it encodes the fraction`s own number a second time, and at the slice counts
  // a real plan holds it moves in 25% jumps while reading as continuous. The cockpit`s detail panel keeps the sentence.
  for (const phase of ['not started', 'implementing', 'blocked', 'planning', 'in review', 'done']) {
    const drawn = line({ plan: 'p.md', phase, slices: counts({ total: 50, complete: 29 }) });
    assert.doesNotMatch(drawn, /%/u, drawn);
  }
  // Last of the line`s segments, after the harness counts, so the band`s check counts still come first.
  const whole = snapshotLine({
    handoff: { ratio: 2.3, breakEven: 37.5, level: 'due' }, prs: [], lessons: { byTier: { P1: 1 } }, audits: { untriaged: 3 },
    progress: { plan: 'p.md', phase: 'implementing', slices: counts({ total: 4, complete: 2 }) }, errors: [],
  });
  assert.equal(whole, '2.3x · handoff worth it if 38+ calls left · 📥 1 P1 · 🔎 3 findings · 📋 implementing · 2/4 complete');
  assert.match(`${whole}\n`, CLEAN);
});

// At `in review` every slice is marked complete by definition, so the fraction restates the phase word: the row draws
// the review loop's own numbers instead, and falls back to the fraction where it read no round.
test('the line draws the review stage at `in review`, and the fraction where no round was read', () => {
  const full = counts({ total: 4, complete: 4 });
  const line = (review) => snapshotLine({ progress: { plan: 'p.md', phase: 'in review', slices: full }, review });
  const record = (fields) => ({ pr: 7, repo: 'acme/notes', tied: true, stage: null, round: 2, maxRounds: 10, open: null, owed: 0, outcome: null, headMoved: false, ...fields });
  assert.equal(line(record({ stage: 'open', open: 3, outcome: 'fix_required' })), '📋 in review · round 2 · 3 open');
  assert.equal(line(record({ stage: 'head_moved', open: 3, outcome: 'fix_required', headMoved: true })), '📋 in review · round 2 · head moved',
    'spelled in words, which `stale` would let a reader take for the plan');
  assert.equal(line(record({ stage: 'owed', owed: 1, outcome: 'round_limit' })), '📋 in review · round 2 · 1 owed', 'no noun, so no plural agreement');
  assert.equal(line(record({ stage: 'stopped', outcome: 'incomplete' })), '📋 in review · round 2 · stopped');
  assert.equal(line(record({ stage: 'reviewed', outcome: 'received' })), '📋 in review · round 2 · reviewed');
  assert.equal(line(record({ stage: null, outcome: 'dispatch' })), '📋 in review · round 2', 'a round and nothing to say about it');
  // The cap never shows beside the round: `github.extraRounds` can grant rounds past it, so it is no denominator.
  assert.doesNotMatch(line(record({ stage: 'open', open: 3 })), /of 10/u);
  // The fallback: review null, its read failed, or a record with no round yet. No round and no finding count is drawn.
  for (const review of [null, undefined, record({ round: 0 }), record({ round: null, stage: 'open', open: 3 })]) {
    assert.equal(line(review), '📋 in review · 4/4 complete', JSON.stringify(review ?? null));
  }
  assert.equal(snapshotLine({ progress: { plan: 'p.md', phase: 'in review', slices: counts({}) }, review: record({ stage: 'open', open: 3 }) }), '📋 in review',
    'a plan with no slice draws no measure at all, whatever the record says');
  // A record the row may not read numbers from draws no measure rather than junk, and the round alone where it has one.
  const junk = [
    [record({ stage: 'open', open: '3' }), '📋 in review · round 2'],
    [record({ stage: 'open', open: 1.5 }), '📋 in review · round 2'],
    [record({ stage: 'owed', owed: Number.MAX_SAFE_INTEGER + 2 }), '📋 in review · round 2'],
    [record({ stage: 42, open: 3 }), '📋 in review · round 2'],
    [record({ stage: 'constructor' }), '📋 in review · round 2'],
    [record({ stage: 'open', open: 3, round: '2' }), '📋 in review · 4/4 complete'],
    [record({ stage: 'open', open: 3, round: -1 }), '📋 in review · 4/4 complete'],
    ['round 2 · 3 open', '📋 in review · 4/4 complete'],
    [[record({ stage: 'open', open: 3 })], '📋 in review · 4/4 complete'],
  ];
  for (const [review, words] of junk) assert.equal(line(review), words, JSON.stringify(review));
  // Only `in review` reads the record: at every other phase the row draws what its own slices say.
  for (const phase of ['not started', 'implementing', 'blocked', 'planning', 'done']) {
    const drawn = snapshotLine({ progress: { plan: 'p.md', phase, slices: full }, review: record({ stage: 'open', open: 3 }) });
    assert.doesNotMatch(drawn, /round|open/u, drawn);
  }
});
