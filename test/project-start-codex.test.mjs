// `aidrian project start` on Codex (lib/hosts/codex-exec.mjs, lib/project-start.mjs), checked on fixtures only: a fake
// `codex` that prints the events `codex exec --json` prints and runs the real agent gate hook as Codex would on a first
// tool call. Codex is a confined host: each attempt works in a fresh clone under the run's folder, with `--add-dir` for
// exactly its git folder, its drop folder, and the state work folders; it hands its result over in the drop folder,
// and the driver's `wait` takes it in. A start holds the session only once its id, its first tool call, and the hook's
// beacon arrive; a failed proof gives the attempt back and halts the run until an attended `resume`. No test waits the
// full time: the steps are counted through a short `wait`. The fixture is test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { psProgram } from '../plugins/aidrian/lib/hosts/process-identity.mjs';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, chmodSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

import { anchorClones, MACHINE_FILE, MACHINE_FRESH } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { resolveAutoMerge } from '../plugins/aidrian/lib/config.mjs';
import { writeJson } from '../plugins/aidrian/lib/confine-guard.mjs';
import { machineSwitch } from '../plugins/aidrian/lib/config-local.mjs';
import { approvalsSwitch, settleSwitch } from '../plugins/aidrian/lib/review/approvals.mjs';
import { waiverGate } from '../plugins/aidrian/lib/review/waiver.mjs';
import { pauseSync, pidRuns, resolvedPath } from '../plugins/aidrian/lib/fs.mjs';
import codex from '../plugins/aidrian/lib/hosts/codex.mjs';
import { BEACON_GRACE, configFlags, FIRST_TOOL_WAIT, findProcesses, firstEvent, firstTool, launchCommand, processEnded, processState, PS_BUFFER, runCommand, SESSION_WAIT, START_CAP, startProject, stopProcess } from '../plugins/aidrian/lib/hosts/codex-exec.mjs';
import { mayFollowTeamDefault, projectAt } from '../plugins/aidrian/lib/project.mjs';
import { ATTEMPT_ENV, cacheVars } from '../plugins/aidrian/lib/project-registries.mjs';
import { projectCommand } from '../plugins/aidrian/lib/project-run-cli.mjs';
import { resolveFullAutonomy } from '../plugins/aidrian/lib/full-autonomy.mjs';
import { recordedMachine, writeMachineFile } from '../plugins/aidrian/lib/project-run-gate.mjs';
import { projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { recheckHalt } from '../plugins/aidrian/lib/project-recheck.mjs';
import { appendToRun, readRun, runsFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { markFolder, markPending, markUnattended, noteBeacon, PENDING_AGE, readBeacon, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { beforeRemoval, DRIVER, keptFiles, runFixture } from './project-start-fixture.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const HOOKS_JSON = path.resolve(import.meta.dirname, '../plugins/aidrian/hooks/hooks.json');
const THREAD = '0199a7f1-0000-7000-8000-00000000c0de';
const BYPASS = /dangerously|bypass|full-auto|danger-full-access|--yolo/u;
const at = (ms) => new Date(ms).toISOString();
// A wait that pauses each step in real time until `ready()`, then counts the rest of the steps at once.
const until = (ready) => (ms) => {
  if (!ready()) pauseSync(ms);
};
const shortWait = (ms) => pauseSync(Math.min(ms, 50));

// Every handler key hooks.json lists, `<event>:<group>:<handler>`, in Codex's snake case.
function hookKeys() {
  const { hooks } = JSON.parse(readFileSync(HOOKS_JSON, 'utf8'));
  const snake = (event) => event.replace(/[A-Z]/gu, (letter, i) => `${i ? '_' : ''}${letter.toLowerCase()}`);
  return Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((group, i) => group.hooks.map((hook, handler) => ({ key: `${snake(event)}:${i}:${handler}`, command: hook.command }))));
}

// Codex's config.toml: the plugin installed, its hooks trusted (`trusted`: 'all', 'tracker', or 'none'; `off`, a script
// whose hook is turned off), and the workspace-write sandbox's network on, with `roots` its writable roots.
function codexConfig({ trusted = 'all', off = null, network = true, roots = null, slashTmp = false, extra = '' } = {}) {
  const id = 'aidrian@aidrian-harness';
  const keys = hookKeys().filter(({ command }) => trusted === 'all' || (trusted === 'tracker' && /hook-tracker-(?:pre|post)\.mjs/u.test(command)));
  const trust = keys.map(({ key, command }) => `[hooks.state."${id}:hooks/hooks.json:${key}"]\ntrusted_hash = "sha256:x"\n${off && command.includes(off) ? 'enabled = false\n' : ''}`).join('');
  // /tmp holds the whole fixture on Linux, so the sandbox's own /tmp is excluded unless `slashTmp`.
  const sandbox = `[sandbox_workspace_write]\n${network ? 'network_access = true\n' : ''}${slashTmp ? '' : 'exclude_slash_tmp = true\n'}${roots ? `writable_roots = [${roots.map((each) => JSON.stringify(each)).join(', ')}]\n` : ''}`;
  return `[plugins."${id}"]\nenabled = true\n${trusted === 'none' ? '' : trust}${sandbox}${extra}`;
}

// The pid a pid file's text names, or null: a whole number above 1 alone, so an empty or half-written file, 0, or 1
// never becomes a signal to this process's own group, every process, or init.
const pidOf = (text) => (/^[1-9][0-9]*$/u.test(String(text).trim()) && Number(text) > 1 ? Number(text) : null);

// The process table's pid, group, and whether each is a zombie, with no command line read; null when it cannot be read
// within `timeout` milliseconds, or no time is left.
function groupTable(timeout) {
  const program = psProgram();
  if (!program || !(timeout > 0)) return null;
  // process-proof: only the real process table tells a zombie and a group's members apart before the cleanup signals.
  const ran = spawnSync(program, ['-A', '-o', 'pid=', '-o', 'pgid=', '-o', 'stat='], { encoding: 'utf8', maxBuffer: PS_BUFFER, timeout, env: { ...process.env, LC_ALL: 'C' } });
  if (ran.status !== 0) return null;
  return ran.stdout.split('\n').flatMap((line) => {
    const [pid, pgid, stat] = line.trim().split(/\s+/u);
    return stat ? [{ pid: Number(pid), pgid: Number(pgid), zombie: stat.startsWith('Z') }] : [];
  });
}

// The pids of `pids` whose process, or a process of whose group, runs and is no zombie in `rows`; all of them when the
// table could not be read.
const liveIn = (pids, rows) => (rows ? pids.filter((pid) => rows.some((row) => (row.pid === pid || row.pgid === pid) && !row.zombie)) : pids);

// The signal targets for a fake `pid` the cleanup must kill, from the table's `rows`: its group and itself while it
// leads the group and `isFake(pid)` finds the fake's own command line; its group alone while the group holds a live
// process and the fake ended, since the system gives no new process a pid whose group still exists; else none, as when
// the pid was reused by another process once the fake and its group ended.
function stopTargets(pid, rows, isFake) {
  if (!pidOf(pid) || !rows) return [];
  const leader = rows.find((row) => row.pid === pid && !row.zombie);
  if (leader) return isFake(pid) ? (leader.pgid === pid ? [-pid, pid] : [pid]) : [];
  return rows.some((row) => row.pgid === pid && !row.zombie) ? [-pid] : [];
}

const STEP = 25;

// The pids of `watched` whose process or group still runs once they all ended or `limit` milliseconds by `now` passed.
// A zombie no parent reaped yet is gone: it writes nothing. The signal-free probe `runs` answers each step; the table,
// which tells a zombie apart, every tenth step, with only the time left and never once it is up, so a fake that ends
// by itself costs no ps call, and once more as soon as less time is left than ten steps take, so a zombie-only group
// is found ended before the deadline. A pid the probe or the table finds ended leaves the watch for good: no new
// process joins a group none of whose processes runs.
async function settle(watched, limit, { now = () => Math.floor(performance.now()), runs = (pid) => pidRuns(pid) || pidRuns(-pid), table = groupTable, pause = delay } = {}) {
  const end = now() + limit;
  let left = watched;
  let late = false;
  for (let step = 1; ; step += 1) {
    left = left.filter(runs);
    const due = step % 10 === 0 || (!late && (late = end - now() < 10 * STEP));
    if (left.length && due && end > now()) left = liveIn(left, table(end - now()));
    if (!left.length || end <= now()) return left;
    await pause(Math.min(STEP, end - now()));
  }
}

// Kills the groups of `left`, fakes `settle` found still running, within `limit` milliseconds by `now`: the table is
// read again until it answers or the time is up, and the kill is awaited. Throws, so the fixture's folder is never
// removed, while a fake or a hook of its group still runs and could write there.
async function stopGroups(left, isFake, limit, deps = {}) {
  const { now = () => Math.floor(performance.now()), table = groupTable, pause = delay, kill = (target) => process.kill(target, 'SIGKILL') } = deps;
  const end = now() + limit;
  let rows = table(end - now());
  while (!rows && end > now()) {
    await pause(Math.min(STEP, end - now()));
    rows = table(end - now());
  }
  for (const target of left.flatMap((pid) => stopTargets(pid, rows, (each) => isFake(each, end - now())))) {
    try {
      kill(target);
    } catch {
      // Ended since the check.
    }
  }
  const still = await settle(left, end - now(), deps);
  if (still.length) throw new Error(`The fake codex ${still.join(', ')} or its hooks still run ${limit} ms after the cleanup began to stop them, so the fixture's folder is kept: removing it would race their writes.`);
}

// A fake `codex` in `bin`. It records its arguments, folder, pid, inherited session and thread ids, and the cache variables it got
// (project-registries.mjs cacheVars) in `<bin>/codex-call.json`,
// prints the first event `mode.event` names ('thread', 'other', or 'none'), a to-do list item first when `mode.todo`,
// and a `turn.failed` event with the message `mode.failed`; then, unless `mode.tool` is false, after `mode.slow`
// milliseconds, its first tool call's event and, when `mode.hook`, runs the agent gate hook as Codex runs it for that
// call. Then it runs each of `mode.hooks`, { script, input }, as Codex runs a hook in its folder, and records their exit
// codes in `<bin>/hook-results.json`; then it runs until it is stopped, until `bin` is gone, or ten minutes at most.
// With `mode.exitNote`, it writes there as it exits whether `bin` was still there. The fixture's cleanup stops every
// fake the script started, and waits for each to end, before it removes the fixture's folder (beforeRemoval): it waits
// `stopWait` milliseconds for a fake to end by itself, then kills it with the hooks it runs.
function fakeCodex(t, bin, mode, { stopWait = 10_000 } = {}) {
  const record = path.join(bin, 'codex-call.json');
  const pids = path.join(bin, 'codex-pids');
  const stop = path.join(bin, 'codex-stop');
  rmSync(record, { force: true });
  writeFileSync(path.join(bin, 'codex-mode.json'), JSON.stringify({ tool: true, slow: 0, ...mode }));
  writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(bin, 'codex-mode.json'))}, 'utf8'));
if (mode.exitNote) process.on('exit', () => fs.writeFileSync(mode.exitNote, String(fs.existsSync(${JSON.stringify(bin)}))));
// Polling readers treat existence as readiness. Publish only complete JSON.
function publish(file, value) {
  const pending = file + '.' + process.pid;
  fs.writeFileSync(pending, JSON.stringify(value));
  fs.renameSync(pending, file);
}
publish(${JSON.stringify(record)}, { argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, inherited: [process.env.CODEX_SESSION_ID ?? null, process.env.CODEX_THREAD_ID ?? null], caches: Object.fromEntries(Object.entries(process.env).filter(([name]) => ${JSON.stringify(Object.keys(cacheVars('/c', {}, { registries: ['npm'] })))}.includes(name))) });
if (mode.reject) {
  console.error(mode.reject);
  process.exit(1);
}
console.error('codex: reading the prompt');
const say = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
if (mode.event === 'thread') say({ type: 'thread.started', thread_id: ${JSON.stringify(THREAD)} });
if (mode.event === 'other') say({ type: 'turn.started' });
if (mode.event === 'thread') say({ type: 'item.completed', item: { id: 'r0', type: 'reasoning', text: 'thinking' } });
if (mode.todo) say({ type: 'item.started', item: { id: 't0', type: 'todo_list', items: [] } });
if (mode.failed) say({ type: 'turn.failed', error: { message: mode.failed } });
setTimeout(() => {
  if (mode.event !== 'thread' || !mode.tool) return;
  say({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'git status' } });
  if (mode.hook) spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(HOOK)}], { input: JSON.stringify({ session_id: ${JSON.stringify(THREAD)}, turn_id: 'turn-1', hook_event_name: 'PreToolUse', cwd: process.cwd(), tool_name: 'Bash', tool_input: { command: 'git status' } }), env: process.env, encoding: 'utf8' });
  const results = (mode.hooks ?? []).map(({ script, input }) => {
    const ran = spawnSync(${JSON.stringify(process.execPath)}, [script], { input: JSON.stringify({ session_id: ${JSON.stringify(THREAD)}, turn_id: 'turn-2', hook_event_name: 'PreToolUse', cwd: process.cwd(), ...input }), cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    return { status: ran.status, stderr: ran.stderr };
  });
  // Only callers requesting extra hooks wait for this file before removing bin.
  if (results.length) publish(${JSON.stringify(path.join(bin, 'hook-results.json'))}, results);
}, mode.slow);
// The start runs it detached: it ends once the fixture's cleanup asks it to, between two of its own steps, so never in
// the middle of a hook it runs; once \`bin\` is gone; and after ten minutes should a killed run leave the folder behind.
setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(bin)}) || fs.existsSync(${JSON.stringify(stop)})) process.exit(0);
}, 200);
setTimeout(() => process.exit(0), 600000);
`, { mode: 0o755 });
  // A fake still running when the test ends writes under the fixture's folder, as its hook does: the removal then meets
  // ENOTEMPTY. Asked to end, it is awaited by pid, with the event loop free so this process reaps it.
  // A start runs the fake detached, so it leads a process group that holds every hook it started: the wait and the kill
  // cover the group, and a hook blocked past the wait never outlives the fake to write during the removal.
  beforeRemoval(t, async () => {
    if (!existsSync(bin)) return;
    writeFileSync(stop, '');
    const started = existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').map(pidOf).filter(Boolean) : [];
    const left = await settle(started, stopWait);
    if (!left.length) return;
    // One still running, as when blocked in a slow hook, is the test's own fake: killed with its hooks, it never races
    // the removal. Its pid is signalled only while the table and its command line show it is still that fake.
    // The suite's quick scripts (scripts/quick-scripts.mjs) run the fake from its copy in `bin/.run`.
    const fake = [bin, realpathSync(bin)].flatMap((dir) => [path.join(dir, 'codex'), path.join(dir, '.run', 'codex')]);
    const isFake = (pid, timeout) => {
      if (!(timeout > 0)) return false;
      // process-proof: only the real command line of the pid shows it is still the fake before the cleanup kills it.
      const ran = spawnSync(psProgram(), ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', maxBuffer: PS_BUFFER, timeout });
      return ran.status === 0 && fake.some((file) => ran.stdout.includes(file));
    };
    await stopGroups(left, isFake, 10_000);
  });
  const call = () => (existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : null);
  return { call };
}

// Whether the process `pid` runs no more: gone, or a zombie its parent has not reaped.
const gone = (pid) => {
  const state = processState(pid);
  return Boolean(state?.gone || state?.zombie);
};

// The forge's hosts an adapter's start allows through Codex's network proxy.
const DOMAINS = ['github.com', 'api.github.com'];

// The fixture as a Codex driver session sees it: CODEX_THREAD_ID names the driver, CODEX_HOME holds `codexConfig`, and
// HOME is the fixture's. `projectRun` is the base branch's.
function codexRun(t, { projectRun = { allow: true, unverifiedHosts: true }, forgeConfig, config = {}, mode = { event: 'thread', hook: true }, project = {}, files, links } = {}) {
  const fx = runFixture(t, { projectRun, forgeConfig, config: project, files, links });
  const codexHome = path.join(fx.root, 'codex-home');
  mkdirSync(codexHome);
  writeFileSync(path.join(codexHome, 'config.toml'), codexConfig(config));
  // A temporary folder apart from the state folders, as on a machine: the suite's own holds the whole fixture.
  const temp = path.join(fx.root, 'tmp');
  mkdirSync(temp);
  const env = { ...fx.env, HOME: fx.home, CODEX_THREAD_ID: DRIVER, CODEX_HOME: codexHome, TMPDIR: temp };
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CONFIG_DIR']) delete env[name];
  const fake = fakeCodex(t, fx.bin, mode);
  const attempt = (n = 1) => path.join(runsFolder(fx.state), 'launch', 'attempts', `ENG-1.${n}`);
  const log = (n = 1) => path.join(runsFolder(fx.state), 'launch', 'logs', `ENG-1.${n}.jsonl`);
  // Pauses only until the fake codex made its first tool call and the hook filed its beacon: a session whose hook never
  // runs pauses each step of the beacon's grace.
  const beacon = path.join(markFolder(env), `beacon.${THREAD}.json`);
  const ready = (n = 1) => until(() => existsSync(log(n)) && firstEvent(log(n)) !== undefined && readFileSync(log(n), 'utf8').includes('item.started') && existsSync(beacon));
  // `aidrian project` as the Codex driver; the host's commands run for real, through the fake codex on PATH.
  const cmd = (args, more = {}) => fx.cmd(args, { env, spawn: undefined, wait: shortWait, ...more });
  return { ...fx, env, codexHome, cmd, fake, attempt, log, ready };
}

// An adapter's start outside the gate: a folder, a log, a grant, and a hold that files a real pending mark.
function adapterStart(t, fx, { beacon = () => true, wait = shortWait, run, limits, identify = () => true, caches, domains = DOMAINS } = {}) {
  const cwd = path.join(fx.root, 'work');
  const grant = path.join(fx.root, 'grant');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(grant, { recursive: true });
  const log = path.join(fx.root, 'issue.1.jsonl');
  const hold = ({ cwd: folder, known }) => markPending(DRIVER, { cwd: folder, root: fx.dir, known, env: fx.env }) !== null;
  const prompt = 'Project run launch, issue ENG-1, attempt 1: work the issue.';
  const env = { ...fx.env, CODEX_SESSION_ID: DRIVER, CODEX_THREAD_ID: DRIVER };
  return { cwd, grant, log, prompt, result: startProject({ cwd, prompt, name: 'launch · ENG-1 · 1', env, hold, identify, log, beacon, grants: [grant], domains, cacheVars: caches, wait, run, limits }) };
}

test('Codex declares an unverified, confined project start behind its hook trust, its sandbox network, and its writable roots', () => {
  const cap = codex.capabilities.projectStart;
  assert.deepEqual([cap.verified, cap.confined], ['unverified', true]);
  for (const field of ['start', 'stop', 'ended', 'find', 'hookTrust', 'access', 'attachLine', 'stopLine', 'sessionNote']) assert.equal(typeof cap[field], 'function', field);
  assert.match(cap.sessionNote({ work: '/w', branch: 'feat/x' }), /work only in that folder.*git push origin HEAD:refs\/heads\/feat\/x.*--head feat\/x/su);
});

test('the fake codex ends once its fixture folder is gone, so a run leaves none of them running', (t) => {
  const fx = runFixture(t, { init: false });
  const bin = path.join(fx.root, 'fake-bin');
  mkdirSync(bin);
  const fake = fakeCodex(t, bin, { event: 'none', tool: false });
  const fd = openSync(path.join(fx.root, 'fake.log'), 'w');
  const { pid } = launchCommand(path.join(bin, 'codex'), [], { cwd: fx.root, env: process.env, fd });
  closeSync(fd);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ended by itself, as it should.
    }
  });
  for (let step = 0; step < 200 && fake.call()?.pid !== pid; step += 1) pauseSync(25);
  assert.equal(fake.call()?.pid, pid, 'the fake started');
  assert.equal(gone(pid), false);
  rmSync(bin, { recursive: true, force: true });
  for (let step = 0; step < 200 && !gone(pid); step += 1) pauseSync(25);
  assert.equal(gone(pid), true, 'the fake still runs after its folder was removed');
});

test('the fixture stops a fake codex still running as its test ends before it removes the folder the fake writes in', async (t) => {
  // Outside the fixture's folder, so the fake's note outlives the removal.
  const notes = mkdtempSync(path.join(tmpdir(), 'aidrian-fake-exit-'));
  t.after(() => rmSync(notes, { recursive: true, force: true }));
  const note = path.join(notes, 'exit');
  let pid;
  await t.test('a test that leaves its fake codex running', (inner) => {
    // process-proof: only the fixture's own folder and cleanup show that the removal waits for a detached fake to end.
    const fx = runFixture(inner, { init: false });
    const fake = fakeCodex(inner, fx.bin, { event: 'none', tool: false, exitNote: note });
    const fd = openSync(path.join(fx.root, 'fake.log'), 'w');
    ({ pid } = launchCommand(path.join(fx.bin, 'codex'), [], { cwd: fx.root, env: process.env, fd }));
    closeSync(fd);
    for (let step = 0; step < 200 && fake.call()?.pid !== pid; step += 1) pauseSync(25);
    assert.equal(fake.call()?.pid, pid, 'the fake started');
  });
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ended by the fixture's cleanup, as it should.
    }
  });
  for (let step = 0; step < 200 && !existsSync(note); step += 1) pauseSync(25);
  assert.equal(readFileSync(note, 'utf8'), 'true', 'the fake ended while its folder was still there');
});

test('the fixture kills a hook its fake codex is blocked in, with the fake, before it removes the folder', async (t) => {
  // Outside the fixture's folder, so the hook's script and its pid outlive the removal.
  const notes = mkdtempSync(path.join(tmpdir(), 'aidrian-fake-hook-'));
  const hookPid = path.join(notes, 'hook-pid');
  const script = path.join(notes, 'hang.cjs');
  // The hook publishes its pid whole, written aside and renamed, so the test never reads a half-written one.
  writeFileSync(script, `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(`${hookPid}.part`)}, String(process.pid));\nfs.renameSync(${JSON.stringify(`${hookPid}.part`)}, ${JSON.stringify(hookPid)});\nsetInterval(() => {}, 1000);\n`);
  let pids = [];
  t.after(() => {
    for (const pid of pids.filter(pidOf)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Killed by the fixture's cleanup, as it should be.
      }
    }
    rmSync(notes, { recursive: true, force: true });
  });
  await t.test('a test whose fake codex is blocked in a hook as it ends', (inner) => {
    // process-proof: only a real hook process under a detached fake shows that the cleanup's kill reaches it.
    const fx = runFixture(inner, { init: false });
    const fake = fakeCodex(inner, fx.bin, { event: 'thread', hooks: [{ script, input: {} }] }, { stopWait: 0 });
    const fd = openSync(path.join(fx.root, 'fake.log'), 'w');
    const { pid } = launchCommand(path.join(fx.bin, 'codex'), [], { cwd: fx.root, env: process.env, fd });
    closeSync(fd);
    pids = [pid];
    for (let step = 0; step < 400 && !existsSync(hookPid); step += 1) pauseSync(25);
    assert.equal(fake.call()?.pid, pid, 'the fake started');
    assert.ok(existsSync(hookPid), 'the fake runs its hook');
    const hook = pidOf(readFileSync(hookPid, 'utf8'));
    assert.ok(hook, 'the hook published its pid');
    pids.push(hook);
    assert.equal(gone(hook), false, 'the hook is blocked');
  });
  // A zombie its parent has not reaped yet is gone too: it writes nothing more.
  assert.equal(gone(pids[1]), true, 'the hook outlived the fixture cleanup that killed its fake');
});

test('the fixture cleanup signals no pid an empty, half-written, or low pid file names', () => {
  assert.deepEqual(['', '\n', '0', '1', '-4242', '42x', '4 2'].map(pidOf), [null, null, null, null, null, null, null]);
  assert.equal(pidOf('4242\n'), 4242);
  // A table where pid 0 and 1 lead live groups, as this process's own group and init do to kill(0) and kill(-1).
  const rows = [{ pid: 0, pgid: 0, zombie: false }, { pid: 1, pgid: 1, zombie: false }];
  for (const pid of [0, 1, Number(''), -1]) assert.deepEqual(stopTargets(pid, rows, () => true), [], String(pid));
});

test('the fixture cleanup kills a fake and its group only while the pid is still that fake, or its group outlives it', () => {
  const fake = () => true;
  const other = () => false;
  const live = (pid, pgid = pid) => ({ pid, pgid, zombie: false });
  assert.deepEqual(stopTargets(4242, [live(4242), live(4243, 4242)], fake), [-4242, 4242], 'the fake, blocked in its hook');
  assert.deepEqual(stopTargets(4242, [live(4242, 7)], fake), [4242], 'a fake in another group is killed alone');
  assert.deepEqual(stopTargets(4242, [live(4242), live(4243, 4242)], other), [], 'the pid was reused by another process');
  assert.deepEqual(stopTargets(4242, [{ pid: 4242, pgid: 4242, zombie: true }, live(4243, 4242)], other), [-4242], 'the fake ended and its hook runs on');
  assert.deepEqual(stopTargets(4242, [{ pid: 4242, pgid: 4242, zombie: true }, { pid: 4243, pgid: 4242, zombie: true }], fake), [], 'only zombies are left');
  assert.deepEqual(stopTargets(4242, null, fake), [], 'the table cannot be read');
  assert.deepEqual(liveIn([4242, 5000], [{ pid: 4242, pgid: 4242, zombie: true }, live(5001, 5000)]), [5000], 'a zombie group is gone');
});

// A clock the cleanup's steps advance: each pause by its length, each table read by `cost`, or the time it was given.
function testClock(cost) {
  const clock = { at: 0, reads: [], now: () => clock.at, pause: async (ms) => { clock.at += ms; } };
  clock.read = (answer) => (timeout) => {
    clock.reads.push({ at: clock.at, timeout });
    clock.at += Math.min(cost, timeout);
    return answer();
  };
  return clock;
}

test('the fixture cleanup reads the process table only within its deadline, and each read gets only the time left', async () => {
  const clock = testClock(300);
  const left = await settle([4242, 4243], 1000, { now: clock.now, pause: clock.pause, runs: () => true, table: clock.read(() => null) });
  assert.deepEqual(left, [4242, 4243], 'an unreadable table leaves every pid running');
  assert.ok(clock.at <= 1000, `the wait ended at ${clock.at} ms`);
  assert.ok(clock.reads.length > 0 && clock.reads.every(({ at, timeout }) => at < 1000 && timeout === 1000 - at), JSON.stringify(clock.reads));
});

test('the fixture cleanup reads the table before its deadline when the kill leaves less than ten steps', async () => {
  const clock = testClock(10);
  const left = await settle([4242], 175, { now: clock.now, pause: clock.pause, runs: () => true, table: clock.read(() => [{ pid: 4242, pgid: 4242, zombie: true }]) });
  assert.deepEqual(left, [], 'a zombie-only group is found ended');
  assert.deepEqual(clock.reads, [{ at: 0, timeout: 175 }]);
});

test('the fixture cleanup reads the table again until it answers, kills the fake, and keeps the folder while a writer runs on', async () => {
  const live = (pid, pgid = pid) => ({ pid, pgid, zombie: false });
  const clock = testClock(10);
  let misses = 2;
  const killed = [];
  const deps = { now: clock.now, pause: clock.pause, runs: (pid) => !killed.includes(-pid), kill: (target) => killed.push(target), table: clock.read(() => (misses-- > 0 ? null : [live(4242), live(4243, 4242)])) };
  await stopGroups([4242], (pid, timeout) => timeout > 0, 1000, deps);
  assert.deepEqual(killed, [-4242, 4242], 'the table was unreadable twice, then the fake and its group were killed');
  const stuck = testClock(10);
  const table = stuck.read(() => [live(4242), live(4243, 4242)]);
  await assert.rejects(stopGroups([4242], () => true, 1000, { now: stuck.now, pause: stuck.pause, runs: () => true, kill: () => {}, table }), /4242 or its hooks still run 1000 ms after.*fixture's folder is kept/u);
  assert.ok(stuck.at <= 1000, `the cleanup gave up at ${stuck.at} ms`);
});

test('a start lasts less than a pending mark holds, by 30 seconds at least', () => {
  assert.ok(START_CAP <= PENDING_AGE - 30_000, `${START_CAP} against ${PENDING_AGE}`);
  assert.deepEqual([SESSION_WAIT, FIRST_TOOL_WAIT], [30_000, 180_000]);
  assert.ok(BEACON_GRACE > 0 && BEACON_GRACE <= 10_000);
});

test('the process table reads the same start time whatever the time zone or language of the environment', (t) => {
  const fx = runFixture(t, { init: false });
  const fd = openSync(path.join(fx.root, 'sleep.log'), 'w');
  const { pid } = launchCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: fx.root, env: process.env, fd });
  closeSync(fd);
  t.after(() => process.kill(pid, 'SIGKILL'));
  const saved = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL };
  try {
    process.env.TZ = 'America/Los_Angeles';
    process.env.LC_ALL = 'de_DE.UTF-8';
    const west = processState(pid).digest;
    process.env.TZ = 'Asia/Tokyo';
    const east = processState(pid).digest;
    assert.equal(west, east);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('a process table listing past 1 MiB, as on a busy machine, is still read whole and finds the start by its folder', () => {
  const cwd = path.join(tmpdir(), 'aidrian-busy-table', 'work');
  // A stand-in for ps, run through the real runCommand with the options the adapter passes: 2 MiB of other processes'
  // command lines, then the start's codex exec; the start time for the pid alone.
  const listing = `const filler = '9 S /usr/bin/other ' + 'x'.repeat(1000) + '\\n'; process.stdout.write(filler.repeat(2048) + '4242 S /usr/local/bin/codex exec --json --cd ${cwd} prompt\\n');`;
  const seen = [];
  const run = (program, args, options) => {
    seen.push(options.maxBuffer);
    const script = args.includes('-A') ? listing : "process.stdout.write('S Mon Jan  5 10:00:00 2026\\n')";
    return runCommand(process.execPath, ['-e', script], options);
  };
  const found = findProcesses({ cwd, run });
  assert.ok(Array.isArray(found), 'the listing is read, not cut at 1 MiB');
  assert.equal(found.length, 1);
  assert.match(found[0].id, /^pid-4242-[0-9a-f]{16}$/u);
  assert.ok(seen.every((each) => each === PS_BUFFER), 'every process table call passes the larger buffer');
  assert.ok(PS_BUFFER >= 64 * 1024 * 1024);
  // Without it, spawnSync stops the listing at its 1 MiB default.
  const cut = runCommand(process.execPath, ['-e', listing], {});
  assert.equal(cut.error?.code, 'ENOBUFS');
});

test('the adapter gives the cache variables to the sandboxed commands alone, through the shell policy, never the codex process, and refuses ones that are not plain text', (t) => {
  const fx = runFixture(t);
  const fake = fakeCodex(t, fx.bin, { event: 'thread', hook: false });
  const cache = path.join(fx.root, 'attempt', 'cache');
  const caches = cacheVars(cache, { GOFLAGS: '-mod=mod' }, { registries: ['npm'] });
  const { result } = adapterStart(t, fx, { caches });
  assert.equal(result.problem, undefined, result.problem);
  const { argv, caches: inherited } = fake.call();
  for (const [name, value] of Object.entries(caches)) assert.ok(argv.includes(`shell_environment_policy.set.${name}=${JSON.stringify(value)}`), name);
  assert.deepEqual(configFlags({ domains: DOMAINS, cacheVars: caches }).filter((each) => each !== '-c').length, 2 + Object.keys(caches).length);
  assert.ok(Object.values(inherited).every((value) => !value.startsWith(cache)), 'the codex process, which its hooks and MCP servers inherit, gets none');
  assert.equal(caches.GOFLAGS, '-mod=mod -modcacherw', 'the driver\'s go flags, and the module cache left writable');
  // A value with a quote or a backslash stays one TOML string.
  assert.deepEqual(configFlags({ domains: DOMAINS, cacheVars: { A: 'it\'s "x" \\ y' } }).at(-1), 'shell_environment_policy.set.A="it\'s \\"x\\" \\\\ y"');
  assert.equal(stopProcess({ id: THREAD, started: result.id, wait: shortWait }), true);

  for (const bad of [{ npm_config_cache: '/c\n/x' }, { 'bad name': '/c' }, { npm_config_cache: 7 }, ['/c'], null]) {
    const fresh = fakeCodex(t, fx.bin, { event: 'thread', hook: false });
    const refused = adapterStart(t, fx, { caches: bad }).result;
    assert.match(refused.problem ?? '', /the cache environment the gate passes the session is not variable names to plain text/u, JSON.stringify(bad));
    assert.equal(fresh.call(), null, 'no codex ran');
  }
  for (const domains of [[], ['github.com; rm -rf /'], null]) {
    const fresh = fakeCodex(t, fx.bin, { event: 'thread', hook: false });
    assert.match(adapterStart(t, fx, { domains }).result.problem ?? '', /the network hosts the gate grants the session are not host names/u, JSON.stringify(domains));
    assert.equal(fresh.call(), null, 'no codex ran');
  }
});

test('a Codex that refuses the network proxy or shell policy keys is stopped on its first proof, and the problem names the key', (t) => {
  const fx = runFixture(t);
  fakeCodex(t, fx.bin, { event: 'none', reject: 'Error loading config.toml: unknown variant `network_proxy` for key `features`' });
  const { result } = adapterStart(t, fx);
  assert.equal(result.proof, 'session', 'a failed start proof, which halts the run');
  assert.equal(result.uncertain, false);
  assert.match(result.problem, /^Codex refused a setting the start passes \(Error loading config\.toml: unknown variant `network_proxy` for key `features`\)/u);
});

test('the adapter runs codex exec with the sandbox pinned and each granted folder, and holds the session on its id, its first tool call, and the beacon', (t) => {
  const fx = runFixture(t);
  const fake = fakeCodex(t, fx.bin, { event: 'thread', hook: false });
  const order = [];
  const { cwd, grant, log, prompt, result } = adapterStart(t, fx, {
    identify: (ids) => order.push(['identify', ids.session]) > 0,
    beacon: (id) => order.push(['beacon', id]) > 0,
  });
  assert.equal(result.problem, undefined, result.problem);
  const { argv, cwd: ran, pid, inherited } = fake.call();
  assert.deepEqual(argv, ['exec', '--json', '--sandbox', 'workspace-write', '-c', 'features.network_proxy.enabled=true', '-c', 'features.network_proxy.domains={ "github.com" = "allow", "api.github.com" = "allow" }',
    '--cd', resolvedPath(cwd), '--add-dir', resolvedPath(grant), prompt]);
  assert.ok(argv.every((arg) => arg === prompt || !BYPASS.test(arg)), 'no flag that bypasses the sandbox or the approvals');
  assert.equal(ran, resolvedPath(cwd));
  assert.deepEqual(inherited, [null, null], 'the driver\'s session and thread ids are not the new session\'s');
  assert.equal(result.session, THREAD);
  assert.match(result.id, new RegExp(`^pid-${pid}-[0-9a-f]{16}$`, 'u'));
  assert.deepEqual(order[0], ['identify', THREAD], 'the floor and mark are filed as soon as the id is known, before the beacon');
  assert.deepEqual(order[1], ['beacon', THREAD]);
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.equal(processEnded({ id: result.id }), false);
  assert.deepEqual(findProcesses({ cwd }).map((each) => each.id), [result.id], 'found by the folder it runs in, as given or by its real path');
  assert.equal(stopProcess({ id: THREAD, started: result.id, wait: shortWait }), true, 'stopped by its process, the session id beside it');
  assert.ok(gone(pid));
  assert.equal(existsSync(path.join(fx.bin, 'hook-results.json')), false, 'no late results file when no hooks were requested');
});

test('each failed proof stops the process at once and names the proof', (t) => {
  const cases = [
    [{ event: 'none' }, 'session', /`codex exec` gave no session id in its first JSON event within 30 seconds; the process was stopped/u],
    [{ event: 'other' }, 'session', /gave no session id/u],
    [{ event: 'thread', tool: false }, 'tool', /the session made no tool call within 180 seconds/u],
    [{ event: 'thread' }, 'beacon', /the plugin's agent gate hook did not run on the session's first tool call within 5 seconds of it/u],
  ];
  for (const [mode, proof, message] of cases) {
    const fx = runFixture(t);
    const fake = fakeCodex(t, fx.bin, { hook: false, ...mode });
    const log = path.join(fx.root, 'issue.1.jsonl');
    const ready = () => fake.call() !== null && existsSync(log) && (mode.event !== 'thread' || mode.tool === false || readFileSync(log, 'utf8').includes('item.started'));
    const options = { beacon: () => false, wait: until(ready) };
    const budget = mode.event === 'none' ? 120 : 720;
    const steps = [];
    const unexpectedReads = [];
    const boundaryReads = 3; // Final poll, stop entry and first post-signal check, before any stop wait.
    let substitutions = 0;
    let boundary = 0;
    if (mode.event === 'none' || mode.tool === false) {
      let active = mode.event === 'none';
      let armed = false;
      options.identify = () => {
        active = true;
        return true;
      };
      options.wait = (ms) => {
        if (active && boundary < boundaryReads) steps.push(ms);
        const started = ready();
        armed = active && steps.length < budget && started;
        if (!started) pauseSync(ms);
      };
      // Unknown keeps polling but cannot authorize a signal. Delegate even unexpected retries.
      options.run = (program, args, options) => {
        const probe = armed;
        armed = false;
        const pid = fake.call()?.pid;
        const own = pid && program === psProgram() && isDeepStrictEqual(args, ['-o', 'stat=', '-o', 'lstart=', '-p', String(pid)]);
        if (probe && own) {
          substitutions += 1;
          return { error: new Error('ps failed') };
        }
        if (probe || (own && substitutions > 0 && steps.length < budget)) unexpectedReads.push(steps.length);
        if (own && steps.length === budget && boundary < boundaryReads) boundary += 1;
        return runCommand(program, args, options);
      };
    }
    const { result } = adapterStart(t, fx, options);
    assert.ok(gone(fake.call().pid), `${JSON.stringify(mode)}: the process runs no more`);
    if (options.run) {
      assert.deepEqual(steps, Array(budget).fill(250), proof);
      assert.equal(boundary, boundaryReads, `${proof}: real reads before stop wait`);
      assert.deepEqual(unexpectedReads, [], `${proof}: unexpected intermediate reads`);
      assert.ok(substitutions > 0 && substitutions < budget, `${proof}: ${substitutions} substitutions`);
    }
    assert.deepEqual([result.uncertain, result.proof], [false, proof], JSON.stringify(mode));
    assert.match(result.problem, message, JSON.stringify(mode));
  }
});

test('a slow first tool call still starts the session', (t) => {
  const fx = runFixture(t);
  fakeCodex(t, fx.bin, { event: 'thread', hook: false, slow: 1500 });
  const log = path.join(fx.root, 'issue.1.jsonl');
  // Each step pauses until the tool call is in the log: far more than 30 seconds of steps pass before it, all counted.
  let steps = 0;
  const { result } = adapterStart(t, fx, { wait: (ms) => {
    steps += 1;
    if (!(existsSync(log) && readFileSync(log, 'utf8').includes('item.started'))) pauseSync(Math.min(ms, 20));
  } });
  assert.equal(result.problem, undefined, result.problem);
  assert.equal(result.session, THREAD);
  assert.ok(steps > 0);
  stopProcess({ id: result.id, wait: shortWait });
});

test('a stop by pid leaves alone a process whose start time is not the recorded one, as a reused pid', (t) => {
  const fx = runFixture(t, { init: false });
  const fd = openSync(path.join(fx.root, 'other.log'), 'w');
  const { pid } = launchCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: fx.root, env: process.env, fd });
  closeSync(fd);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Stopped by the test.
    }
  });
  const recorded = `pid-${pid}-${'0'.repeat(16)}`;
  assert.equal(processEnded({ id: recorded }), true, 'the recorded process runs no more: another took its pid');
  assert.equal(stopProcess({ id: recorded, wait: shortWait }), true);
  assert.equal(gone(pid), false, 'the process now at that pid still runs');
  assert.equal(stopProcess({ id: `pid-${pid}-${processState(pid).digest}`, wait: shortWait }), true);
  assert.ok(gone(pid));
});

test('the agent gate hook files a beacon for a session a pending mark holds, or one whose mark names an issue, once, in its own folder', (t) => {
  const fx = runFixture(t);
  const { env } = fx;
  const since = Date.now();
  assert.equal(noteBeacon(THREAD, { env }), null, 'no mark holds it');
  markPending(DRIVER, { cwd: fx.dir, root: fx.dir, known: [], env });
  assert.equal(noteBeacon(DRIVER, { env }), null, 'the session that ran the gate is not held by its own pending mark');
  assert.equal(noteBeacon(THREAD, { env }), path.join(markFolder(env), `beacon.${THREAD}.json`));
  assert.equal(noteBeacon(THREAD, { env }), null, 'once');
  assert.equal(readBeacon(THREAD, { env, home: fx.home, since }), true);
  assert.equal(readBeacon(THREAD, { env, home: fx.home, since: Date.now() + 60_000 }), false, 'one written before the start does not count');
  const issue = '0199a7f1-0000-7000-8000-00000000beef';
  markUnattended(issue, { root: fx.dir, env, tags: { project: 'launch', issue: 'ENG-1' } });
  rmSync(path.join(markFolder(env), `pending.${DRIVER}.json`));
  assert.ok(noteBeacon(issue, { env }), 'its own mark names an issue');
});

test('start on Codex halts unless Codex trusts and runs every hook of the plugin', (t) => {
  for (const [config, reads] of [[{ trusted: 'none' }, 'untrusted'], [{ trusted: 'tracker' }, 'untrusted'], [{ off: 'hook-bash.mjs' }, 'off']]) {
    const fx = codexRun(t, { config });
    const result = fx.cmd(['start', 'launch', 'ENG-1']);
    assert.equal(result.exitCode, 1);
    assert.match(result.out[0], new RegExp(`^halt this host does not run the plugin's hooks unasked \\(its hook trust reads ${reads}\\)`, 'u'), JSON.stringify(config));
    assert.match(result.out[1], /^unverified: /u);
    assert.equal(fx.fake.call(), null, 'nothing ran');
    assert.deepEqual(fx.rows(), [], 'a halt of the host records nothing');
  }
});

test('start on Codex halts unless the default branch, on the forge and by its local ref, sets projectRun.unverifiedHosts', (t) => {
  const cases = [
    [{ allow: true }, undefined, 'unset'],
    [{ allow: true, unverifiedHosts: true }, { version: 1, projectRun: { allow: true } }, 'the forge does not set it'],
    [{ allow: true }, { version: 1, projectRun: { allow: true, unverifiedHosts: true } }, 'only the forge sets it'],
  ];
  for (const [projectRun, forgeConfig, label] of cases) {
    const fx = codexRun(t, { projectRun, forgeConfig });
    const result = fx.cmd(['start', 'launch', 'ENG-1']);
    assert.match(result.out[0] ?? '', /^halt this host's project start is not verified on a live host, and the default branch's config\.json.*does not set projectRun\.unverifiedHosts to true/u, label);
    assert.match(result.out[1] ?? '', /^unverified: /u, label);
    assert.equal(fx.fake.call(), null, `${label}: nothing ran`);
  }
});

test('a session that could not push, reach the forge, or keep out of a guarded folder halts the start, and records nothing', (t) => {
  const sandboxed = codexRun(t, { config: { network: false } });
  const result = sandboxed.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(result.exitCode, 1);
  assert.match(result.out[0], /^halt Codex runs the session in its workspace-write sandbox, whose network is off/u);
  assert.match(result.out[1], /^unverified: /u);
  assert.equal(sandboxed.fake.call(), null, 'nothing ran');
  assert.deepEqual(sandboxed.rows(), []);
  assert.equal(sandboxed.run().states.get('ENG-1'), undefined, 'the issue is not parked');

  // A user network proxy setting halts until a live run shows the start's own allow rules replace it; a comment does not.
  for (const extra of ['[features.network_proxy]\ndomains = { "evil.example" = "allow" }\n', '[features]\nnetwork_proxy = { enabled = true }\n', 'features.network_proxy.domains = { "evil.example" = "allow" }\n']) {
    const proxied = codexRun(t, { config: { extra } });
    const halted = proxied.cmd(['start', 'launch', 'ENG-1']);
    assert.match(halted.out[0], /^halt Codex's config\.toml sets a features\.network_proxy key/u, extra);
    assert.equal(proxied.fake.call(), null, 'nothing ran');
    assert.deepEqual(proxied.rows(), []);
  }
  const commented = codexRun(t, { config: { extra: '# features.network_proxy is set per start\n' } });
  assert.equal(codex.capabilities.projectStart.access({ env: commented.env, guarded: [] }), null, 'a comment that names it does not halt');

  const roots = codexRun(t, { config: { roots: ['~/.local/state'] } });
  assert.match(roots.cmd(['start', 'launch', 'ENG-1']).out[0], /^halt Codex's config\.toml makes ~\/\.local\/state writable in its workspace-write sandbox, which reaches /u);

  const noPush = (fx) => ({ ...fx.forge, repository: () => ({ default_branch: 'main', permissions: { pull: true, push: false } }) });
  const claude = runFixture(t);
  const refused = claude.cmd(['start', 'launch', 'ENG-1'], { forge: noPush(claude) });
  assert.match(refused.out[0], /^halt the forge does not let this user push to github\.com\/acme\/widgets/u);
  assert.deepEqual(claude.claude.starts(), []);
  assert.deepEqual(claude.rows(), []);
});

test('a forge that cannot say now whether this user may push refuses the start plainly: no row, the issue still open', (t) => {
  const fx = runFixture(t);
  // Only the access read fails: the default branch and the policy are read through the same facade first.
  let reads = 0;
  const flaky = { ...fx.forge, repository: (repo, options) => {
    reads += 1;
    if (new Error().stack.includes('accessProblem')) throw new Error('gh: could not resolve host');
    return fx.forge.repository(repo, options);
  } };
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { forge: flaky });
  assert.equal(result.exitCode, 1);
  assert.ok(result.out.every((line) => line.startsWith('unverified: ')), 'nothing but the unverified line of the host\'s start');
  assert.match(result.err[0], /^aidrian project start: the forge cannot say now whether this user may push to github\.com\/acme\/widgets \(gh: could not resolve host\); start again$/u);
  assert.ok(reads > 1);
  assert.deepEqual(fx.rows(), []);
  assert.equal(fx.run().states.get('ENG-1'), undefined, 'still open');
});

test('start on Codex works in a fresh clone with exactly its granted folders, holds the session once the real hook files its beacon, and prints an unverified line', (t) => {
  const fx = codexRun(t);
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.match(result.out[0], /^unverified: this host's project start is checked on fixtures only/u);
  const folder = resolvedPath(fx.attempt());
  const [work, git, drop, cache] = ['work', 'git', 'drop', 'cache'].map((name) => path.join(folder, name));
  const state = resolvedPath(fx.state);
  const { argv, pid, caches } = fx.fake.call();
  // The network proxy holds the session to the forge's hosts, and the cache variables reach its sandboxed commands alone.
  const vars = { ...cacheVars(path.join(fx.attempt(), 'cache'), fx.env), [ATTEMPT_ENV]: JSON.parse(readFileSync(path.join(fx.attempt(), 'shell-env.json'), 'utf8'))[ATTEMPT_ENV] };
  assert.match(vars[ATTEMPT_ENV], /^launch\/ENG-1\.1\/[0-9a-f]{16}$/u, 'the launch\'s marker');
  assert.deepEqual(argv.slice(0, -1), ['exec', '--json', '--sandbox', 'workspace-write', ...configFlags({ domains: ['github.com', 'api.github.com'], cacheVars: vars }), '--cd', work,
    '--add-dir', git, '--add-dir', drop, '--add-dir', cache, ...['plans', 'reviews', 'tmp', 'dispatch'].flatMap((name) => ['--add-dir', path.join(state, name)])]);
  assert.ok(Object.values(caches).every((value) => !value.startsWith(cache) && !value.startsWith(path.join(fx.attempt(), 'cache'))), 'none in the codex process\'s own environment');
  assert.equal(statSync(cache).mode & 0o777, 0o700);
  assert.match(argv.at(-1), /work only in that folder/u, 'the session note');
  // The clone: at the base tip, on the issue's branch, with the pinned origin and a git folder of its own.
  assert.equal(fx.git('-C', work, 'rev-parse', 'HEAD').trim(), fx.git('rev-parse', 'refs/remotes/origin/main').trim());
  assert.equal(fx.git('-C', work, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feat/eng-1-export');
  assert.equal(fx.git('-C', work, 'remote', 'get-url', 'origin').trim(), 'https://github.com/acme/widgets.git');
  assert.equal(resolvedPath(fx.git('-C', work, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()), git);
  assert.equal(statSync(drop).mode & 0o777, 0o700);
  // Codex's confined start declares no placeholders, so its clone gets none, not even another host's.
  for (const each of ['.opencode', 'opencode.json', 'opencode.jsonc', '.claude', '.mcp.json']) assert.equal(existsSync(path.join(work, each)), false, each);
  assert.equal(codex.capabilities.projectStart.placeholders, undefined);
  assert.doesNotMatch(existsSync(path.join(git, 'info', 'exclude')) ? readFileSync(path.join(git, 'info', 'exclude'), 'utf8') : '', /aidrian: the placeholders/u);
  assert.equal(fx.git('-C', work, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(fx.git('worktree', 'list').trim().split('\n').length, 1, 'no worktree of the main checkout');
  const [, , start] = fx.rows();
  assert.deepEqual([start.event, start.outcome, start.child, start.drop], ['start', 'started', THREAD, path.join(fx.attempt(), 'drop')]);
  assert.match(start.id, new RegExp(`^pid-${pid}-[0-9a-f]{16}$`, 'u'));
  assert.deepEqual(readUnattendedMark(THREAD, { env: fx.env, home: fx.home }), { root: fx.dir, cwd: path.join(fx.attempt(), 'work'), project: 'launch', issue: 'ENG-1' }, 'the mark names the attempt\'s work folder it starts in');
  assert.equal(statSync(path.dirname(fx.log())).mode & 0o777, 0o700);
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0']).out, ['running ENG-1']);
});

// Codex makes no placeholders, so only the index check (project-start.mjs indexLinkProblem) refuses a link at a host file
// OpenCode loads; its `**/` pathspecs match the clone's root too, so a root link is refused as a nested one is.
test('start on Codex refuses a clone whose base tracks opencode.json or .opencode as a link at its root, and no codex starts', (t) => {
  for (const [name, target] of [['opencode.json', 'shared/keep.md'], ['.opencode', 'shared'], ['opencode.jsonc', 'shared/keep.md']]) {
    const fx = codexRun(t, { files: { 'shared/keep.md': 'x\n' }, links: { [name]: target } });
    const result = fx.cmd(['start', 'launch', 'ENG-1']);
    assert.equal(result.exitCode, 1, name);
    assert.match([...result.out, ...result.err].join('\n'), new RegExp(`holds ${name.replaceAll('.', '\\.')}, a link, where a host loads its files from any depth.*replace the link with the folder`, 'u'), name);
    assert.equal(fx.fake.call(), null, `${name}: no codex process started`);
  }
  // An inherited GIT_LITERAL_PATHSPECS would read the index check's glob magic as name text, and list no link.
  const fx = codexRun(t, { files: { 'shared/keep.md': 'x\n' }, links: { '.opencode': 'shared' } });
  const inherited = process.env.GIT_LITERAL_PATHSPECS;
  process.env.GIT_LITERAL_PATHSPECS = '1';
  try {
    const result = fx.cmd(['start', 'launch', 'ENG-1'], { env: { ...fx.env, GIT_LITERAL_PATHSPECS: '1' } });
    assert.equal(result.exitCode, 1, 'under an inherited GIT_LITERAL_PATHSPECS');
    assert.match([...result.out, ...result.err].join('\n'), /holds \.opencode, a link, where a host loads its files from any depth/u);
    assert.equal(fx.fake.call(), null, 'no codex process started under an inherited GIT_LITERAL_PATHSPECS');
  } finally {
    if (inherited === undefined) delete process.env.GIT_LITERAL_PATHSPECS;
    else process.env.GIT_LITERAL_PATHSPECS = inherited;
  }
});

test('start on Codex allows through its network proxy exactly the forge\'s hosts and the registries both reads list, and passes corepack the npm registry', (t) => {
  const fx = codexRun(t, { projectRun: { allow: true, unverifiedHosts: true, registries: ['npm', 'pypi'] } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const { argv } = fx.fake.call();
  const rules = argv[argv.indexOf('features.network_proxy.enabled=true') + 2];
  assert.equal(rules, 'features.network_proxy.domains={ "github.com" = "allow", "api.github.com" = "allow", "registry.npmjs.org" = "allow", "registry.yarnpkg.com" = "allow", "pypi.org" = "allow", "files.pythonhosted.org" = "allow" }');
  assert.ok(argv.includes('shell_environment_policy.set.COREPACK_NPM_REGISTRY="https://registry.npmjs.org"'));
  assert.ok(argv.includes(`shell_environment_policy.set.COREPACK_HOME=${JSON.stringify(path.join(fx.attempt(), 'cache', 'corepack'))}`));
});

test('start on Codex lets the proxy allow local binding only where the forge and the local ref both set projectRun.localBinding', (t) => {
  const flag = 'features.network_proxy.allow_local_binding=true';
  const argvOf = (options) => {
    const fx = codexRun(t, options);
    assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
    return fx.fake.call().argv;
  };
  const on = { allow: true, unverifiedHosts: true, localBinding: true };
  const argv = argvOf({ projectRun: on });
  assert.equal(argv[argv.indexOf(flag) - 1], '-c');
  assert.ok(!argvOf({}).some((each) => each.includes('allow_local_binding')), 'off by default');
  assert.ok(!argvOf({ projectRun: on, forgeConfig: { version: 1, projectRun: { allow: true, unverifiedHosts: true } } }).some((each) => each.includes('allow_local_binding')), 'the local ref alone');
  assert.deepEqual(configFlags({ domains: DOMAINS }).filter((each) => each.includes('allow_local_binding')), []);
  assert.deepEqual(configFlags({ domains: DOMAINS, localBinding: true }).slice(4, 6), ['-c', flag]);
});

test('a confined session hands its result over in its drop folder, and the driver\'s wait takes it in, then removes the attempt once the session ends', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const work = path.join(fx.attempt(), 'work');
  const file = path.join(fx.root, 'result.json');
  writeFileSync(file, JSON.stringify({ status: 'parked', pr: null, decisions: [{ question: 'Which export format?', options: ['CSV', 'JSON'], recommended: 0, class: 'product' }], stop: null }));
  const child = { ...fx.env, CODEX_THREAD_ID: THREAD };
  const before = fx.rows().length;
  const handed = projectCommand(['result', 'launch', 'ENG-1', '--file', file], { cwd: work, env: child, home: fx.home, forge: fx.forge });
  assert.deepEqual([handed.exitCode, handed.out, handed.err], [0, ['handed ENG-1 parked'], []]);
  assert.equal(fx.rows().length, before, 'no ledger write');
  assert.ok(!fx.forge.calls.some(([kind]) => kind === 'change'), 'no forge call');
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  // The fake Codex process still runs once its result is in: the run answers for it as a lingering session
  // (lib/project-linger.mjs), so the wait is not idle yet.
  assert.deepEqual(waited.out, ['result ENG-1 parked -> parked decision-1', 'lingering ENG-1 attempt 1']);
  assert.ok(fx.rows().some((row) => row.event === 'linger' && row.key === 'ENG-1' && row.attempt === 1), 'its linger row');
  const result = fx.rows().find((row) => row.event === 'result');
  assert.deepEqual([result.session, result.via, result.status], [THREAD, 'drop', 'parked']);
  assert.ok(existsSync(fx.attempt()), 'kept while its session runs');
  const [, , start] = fx.rows();
  codex.capabilities.projectStart.stop({ id: THREAD, started: start.id });
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0']).out, ['lingered ENG-1 attempt 1 ended', 'idle'], 'nothing left to answer for once it ended');
  assert.equal(existsSync(fx.attempt()), false, 'removed once its session ended');
  const gone = fx.rows().find((row) => row.event === 'gone');
  assert.deepEqual([gone?.key, gone?.attempt, gone?.how], ['ENG-1', 1, 'ended'], 'the host lists it ended');
  // Codex by design holds no session after its work: wait, above, and end stop nothing and print no line of the release.
  const ended = fx.cmd(['end', 'launch']);
  assert.deepEqual([ended.exitCode, ended.out.filter((line) => /^(?:not released|released|resumed) |^note sessions:/u.test(line))], [0, []], ended.err.join('\n'));
});

test('a drop the driver cannot trust ends the attempt bad_result', (t) => {
  const plant = {
    link: (drop, fx) => {
      writeFileSync(path.join(fx.root, 'elsewhere.json'), '{}');
      symlinkSync(path.join(fx.root, 'elsewhere.json'), path.join(drop, 'result.json'));
    },
    hardlink: (drop, fx) => {
      writeFileSync(path.join(fx.root, 'elsewhere.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 1, status: 'failed', pr: null, decisions: [], stop: 'x' }));
      linkSync(path.join(fx.root, 'elsewhere.json'), path.join(drop, 'result.json'));
    },
    attempt: (drop) => writeFileSync(path.join(drop, 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 2, status: 'failed', pr: null, decisions: [], stop: 'x' })),
    unchecked: (drop) => writeFileSync(path.join(drop, 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 1, status: 'merged', pr: 'x' })),
    pull: (drop) => writeFileSync(path.join(drop, 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 1, status: 'pr_open', pr: 7, decisions: [], stop: null })),
  };
  for (const [label, write] of Object.entries(plant)) {
    const fx = codexRun(t);
    assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0, label);
    write(path.join(fx.attempt(), 'drop'), fx);
    // Pull request 7 is another branch's.
    const forge = { ...fx.forge, change: () => ({ state: 'OPEN', headRefName: 'feat/other', headRefOid: 'a'.repeat(40), url: 'https://github.com/acme/widgets/pull/7', isCrossRepository: false }) };
    const waited = fx.cmd(['wait', 'launch', '--max-wait', '0'], { forge });
    assert.equal(waited.out[0], 'ended ENG-1 bad_result -> open', label);
    const ended = fx.rows().find((row) => row.event === 'ended');
    assert.deepEqual([ended.reason, ended.attempt], ['bad_result', 1], label);
  }
});

test('a start whose hooks never ran under codex exec gives its attempt back and halts the run; the driver\'s re-check lifts it once, and the second halt waits on another attended session', (t) => {
  const fx = codexRun(t, { mode: { event: 'thread', hook: false } });
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.equal(result.exitCode, 1);
  assert.match(result.out[0], /^halt the start of ENG-1 attempt 1 failed its proof: the plugin's agent gate hook did not run/u);
  assert.match(result.out[1], /^unverified: /u);
  assert.match(result.err[0], /aidrian project resume launch/u);
  assert.ok(gone(fx.fake.call().pid));
  const shape = () => fx.rows().map((row) => [row.event, row.outcome ?? row.state ?? row.via ?? null]);
  const proofRows = [['start', 'uncertain'], ['issue', 'running'], ['start', 'void'], ['issue', 'open'], ['halt', null]];
  assert.deepEqual(shape(), proofRows);
  assert.equal(fx.rows().at(-1).kind, 'proof');
  const next = fx.cmd(['next', 'launch']);
  assert.match(next.out[0], /^halted the start of ENG-1 attempt 1 failed its proof/u);
  assert.match(JSON.parse(fx.cmd(['next', 'launch', '--json']).out[0]).halt, /failed its proof/u);
  // The driver's next start re-checks the host, its trust, and its access, which pass, so it lifts the halt and launches
  // nothing; the start after it runs, the hooks still do not, so the proof fails again, and this second halt of ENG-1
  // waits on a person.
  const lifting = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(lifting.exitCode, 0, lifting.out.join('\n'));
  assert.match(lifting.out[0], /^recheck lifted the halt: the start of ENG-1 attempt 1 failed its proof/u);
  assert.equal(lifting.out[1], 'lifted the proof halt of ENG-1; run `next` again');
  const again = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.match(again.out[0], /^halt the start of ENG-1 attempt 1 failed its proof/u, again.out.join('\n'));
  assert.deepEqual(shape(), [...proofRows, ['resume', 'recheck'], ...proofRows]);
  const lifted = fx.rows()[5];
  assert.deepEqual([lifted.session, lifted.kind, lifted.key, lifted.checks.includes('host')], [DRIVER, 'proof', 'ENG-1', true]);
  const kept = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.match(kept.out[0], /^halt the run is halted: /u);
  assert.ok(kept.out.includes('the run lifted a halt of ENG-1 of this kind (proof) by itself once, so this one waits on a person'), kept.out.join('\n'));
  // However long ago the halt was written.
  assert.match(fx.cmd(['start', 'launch', 'ENG-1'], { now: Date.now() + 20 * 60 * 1000 }).out[0], /^halt the run is halted: /u, '20 minutes on');
  assert.match(fx.cmd(['next', 'launch']).out[0], /^halted /u);
  assert.equal(fx.rows().length, 11, 'a halted run records no other start, and the re-check that kept it no row');
  // The driver may not lift its own halt; another session a person attends may.
  const driver = fx.cmd(['resume', 'launch']);
  assert.equal(driver.exitCode, 1);
  assert.match(driver.err[0], /this session drives the run launch, or did, and a halt is lifted by another session a person attends/u);
  const resumed = fx.cmd(['resume', 'launch'], { env: { ...fx.env, CODEX_THREAD_ID: 'abcd1234-0000-4000-8000-00000000f001' } });
  assert.deepEqual([resumed.exitCode, resumed.out], [0, ['resumed launch']]);
  assert.equal(fx.cmd(['next', 'launch']).out[0], 'next ENG-1 feat/eng-1-export');
  fakeCodex(t, fx.bin, { event: 'thread', hook: true });
  const retried = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.equal(retried.exitCode, 0, retried.err.join('\n'));
  assert.match(retried.out[1], /^started ENG-1 attempt 1 /u, 'the attempt given back is taken again');
});

test('resume is the Human\'s shell\'s, or another attended session\'s: never an issue\'s session, nor the driver', (t) => {
  const fx = codexRun(t);
  const halt = () => appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'halt', cause: 'a test halt', at: at(Date.now()) }] }));
  halt();
  markUnattended(THREAD, { root: fx.dir, env: fx.env, tags: { project: 'launch', issue: 'ENG-1' } });
  const refused = fx.cmd(['resume', 'launch'], { env: { ...fx.env, CODEX_THREAD_ID: THREAD } });
  assert.equal(refused.exitCode, 1);
  assert.match(refused.err[0], /a halt is lifted by a person/u);
  assert.match(fx.cmd(['resume', 'launch']).err[0], /this session drives the run launch, or did/u, 'the driver');
  // The hook holds the same rule.
  const hooked = (session) => projectCommandDenial({ tool_name: 'Bash', tool_input: { command: 'aidrian project resume launch' }, session_id: session, cwd: fx.dir }, fx.config, { unattended: () => false, home: fx.home });
  assert.match(hooked(DRIVER)?.reason ?? '', /`aidrian project resume` lifts a run's halt, which a person decides, and this session drives the run launch/u);
  assert.equal(hooked('abcd1234-0000-4000-8000-00000000f001'), null, 'another attended session');
  // The Human's own shell names no session.
  const shell = { ...fx.env };
  delete shell.CODEX_THREAD_ID;
  assert.deepEqual(fx.cmd(['resume', 'launch'], { env: shell }).out, ['resumed launch']);
  assert.deepEqual(fx.cmd(['resume', 'launch'], { env: shell }).out, ['not halted launch']);
});

test('a start a gate left written ahead, killed mid-wait, is found by its folder, stopped, and its issue opened again', (t) => {
  const fx = codexRun(t);
  // A gate wrote the start ahead and launched codex, then was killed before it settled the row.
  const work = path.join(fx.attempt(), 'work');
  mkdirSync(work, { recursive: true });
  const fd = openSync(path.join(fx.root, 'orphan.log'), 'w');
  launchCommand(path.join(fx.bin, 'codex'), ['exec', '--json', '--sandbox', 'workspace-write', '--cd', work, 'prompt'], { cwd: work, env: fx.env, fd });
  closeSync(fd);
  for (let step = 0; step < 100 && !fx.fake.call(); step += 1) pauseSync(20);
  const when = Date.now();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'start', key: 'ENG-1', attempt: 1, session: DRIVER, name: 'launch · ENG-1 · 1', cwd: work, branch: 'feat/eng-1-export', drop: path.join(fx.attempt(), 'drop'), at: at(when), outcome: 'uncertain', pending: true },
    { event: 'issue', key: 'ENG-1', state: 'running', at: at(when) },
  ] }));
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0'], { now: when + 1000 }).out, ['running ENG-1'], 'a start this young may still run');
  const settled = fx.cmd(['wait', 'launch', '--max-wait', '0'], { now: when + PENDING_AGE + 1000 });
  assert.deepEqual(settled.out, ['orphan ENG-1 attempt 1 stopped 1', 'idle']);
  assert.ok(gone(fx.fake.call().pid));
  assert.equal(fx.run().states.get('ENG-1').state, 'open');
});

test('an issue running past its hours on Codex is stopped by its process', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const { pid } = fx.fake.call();
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0'], { now: Date.now() + 7 * 60 * 60 * 1000 });
  assert.deepEqual(waited.out, ['ended ENG-1 timeout -> open', keptFiles(fx), 'idle']);
  assert.ok(gone(pid));
});

test('a Codex turn that failed on a usage limit pauses the run through wait: its process is stopped and the issue opens again', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const { pid } = fx.fake.call();
  appendFileSync(fx.log(), `${JSON.stringify({ type: 'turn.failed', error: { message: 'You\'ve hit your usage limit. Try again in 2 hours.' } })}\n`);
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  const row = fx.rows().find((each) => each.event === 'limit');
  assert.deepEqual(waited.out, [`limit ENG-1 usage until ${row.until} -> open`, keptFiles(fx), `paused until ${row.until}`, 'idle']);
  assert.ok(Math.abs(Date.parse(row.until) - Date.now() - 2 * 60 * 60 * 1000) < 60_000, 'two hours from the log\'s last write');
  assert.ok(gone(pid), 'Codex continues no session at the reset, so its process is stopped');
  assert.match(fx.cmd(['start', 'launch', 'ENG-4']).out.join('\n'), /paused until /u);
});

test('a later attempt on Codex clones again, and takes the issue branch from the forge', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const work = path.join(fx.attempt(), 'work');
  writeFileSync(path.join(work, 'export.txt'), 'first try\n');
  fx.git('-C', work, 'add', 'export.txt');
  fx.git('-C', work, 'commit', '-q', '-m', 'first try');
  fx.git('-C', work, 'push', '-q', fx.bare, 'HEAD:refs/heads/feat/eng-1-export');
  const [, , start] = fx.rows();
  codex.capabilities.projectStart.stop({ id: THREAD, started: start.id });
  // With no result that read its tree clean, the ended attempt's clone stays for a person; its pushed work is on the forge.
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0']).out, ['ended ENG-1 no_result -> open', keptFiles(fx), 'idle']);
  assert.ok(existsSync(fx.attempt(1)));
  // A live Codex names each session anew; this fake reuses its id, so its first session's beacon goes.
  rmSync(path.join(markFolder(fx.env), `beacon.${THREAD}.json`));
  fakeCodex(t, fx.bin, { event: 'thread', hook: true });
  const second = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready(2) });
  assert.equal(second.exitCode, 0, second.err.join('\n'));
  assert.equal(readFileSync(path.join(fx.attempt(2), 'work', 'export.txt'), 'utf8'), 'first try\n');
});

test('an uncertain Codex start is found by its folder through wait, stopped, and its issue opened again', (t) => {
  const fx = codexRun(t);
  const work = path.join(fx.attempt(), 'work');
  mkdirSync(work, { recursive: true });
  const fd = openSync(path.join(fx.root, 'uncertain.log'), 'w');
  launchCommand(path.join(fx.bin, 'codex'), ['exec', '--json', '--sandbox', 'workspace-write', '--cd', work, 'prompt'], { cwd: work, env: fx.env, fd });
  closeSync(fd);
  for (let step = 0; step < 100 && !fx.fake.call(); step += 1) pauseSync(20);
  // A start the gate settled as uncertain: it ran codex and could not say what came of it.
  const when = Date.now();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'start', key: 'ENG-1', attempt: 1, session: DRIVER, name: 'launch \u00b7 ENG-1 \u00b7 1', cwd: work, branch: 'feat/eng-1-export', at: at(when), outcome: 'uncertain', stopped: false },
    { event: 'issue', key: 'ENG-1', state: 'running', at: at(when) },
  ] }));
  const settled = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.deepEqual(settled.out, ['orphan ENG-1 attempt 1 stopped 1', 'idle']);
  assert.ok(gone(fx.fake.call().pid));
  assert.equal(fx.run().states.get('ENG-1').state, 'open');
});

test('a state work folder planted as a link into the runs folder, or a state file with a second hard link, halts the start', (t) => {
  const linked = codexRun(t);
  symlinkSync(runsFolder(linked.state), path.join(linked.state, 'tmp'));
  const refused = linked.cmd(['start', 'launch', 'ENG-1']);
  assert.match(refused.out[0], /^halt the state work folder .*tmp is not a plain folder/u);
  assert.equal(linked.fake.call(), null);
  const tripped = codexRun(t);
  linkSync(path.join(runsFolder(tripped.state), 'launch', 'ledger.jsonl'), path.join(tripped.root, 'ledger-copy'));
  assert.match(tripped.cmd(['start', 'launch', 'ENG-1']).out[0], /^halt .*ledger\.jsonl has 2 hard links/u);
  assert.equal(tripped.fake.call(), null);
});

test('only a shell command, a file change, or an MCP call counts as the first tool call; a failed turn before one names its cause', (t) => {
  const todo = runFixture(t);
  const later = fakeCodex(t, todo.bin, { event: 'thread', hook: false, todo: true, slow: 300 });
  const log = path.join(todo.root, 'issue.1.jsonl');
  const seen = [];
  const { result } = adapterStart(t, todo, {
    wait: until(() => existsSync(log) && readFileSync(log, 'utf8').includes('command_execution')),
    beacon: () => seen.push(readFileSync(log, 'utf8').includes('command_execution')) > 0,
  });
  assert.equal(result.problem, undefined, result.problem);
  assert.deepEqual(seen, [true], 'the to-do list did not count: the beacon was read only after the command');
  stopProcess({ id: result.id, wait: shortWait });
  assert.ok(gone(later.call().pid));

  const failed = runFixture(t);
  const fake = fakeCodex(t, failed.bin, { event: 'thread', hook: false, tool: false, failed: 'You have hit your usage limit.' });
  const failedLog = path.join(failed.root, 'issue.1.jsonl');
  const { result: stopped } = adapterStart(t, failed, { wait: until(() => existsSync(failedLog) && readFileSync(failedLog, 'utf8').includes('turn.failed')) });
  assert.equal(stopped.proof, 'tool');
  assert.match(stopped.problem, /Codex reported `You have hit your usage limit\.` before the session made any tool call/u);
  assert.ok(gone(fake.call().pid));
});

test('a session whose first tool call comes after the step, with the real hook, still starts', (t) => {
  const fx = codexRun(t, { mode: { event: 'thread', hook: true, slow: 600 } });
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.match(result.out[1], /^started ENG-1 attempt 1 /u);
});

test('a merged result the forge cannot confirm yet waits for the next wait, never ends no_result, and is recorded merged once the forge answers', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const work = path.join(fx.attempt(), 'work');
  const file = path.join(fx.root, 'result.json');
  writeFileSync(file, JSON.stringify({ status: 'merged', pr: 9, decisions: [], stop: null }));
  const handed = projectCommand(['result', 'launch', 'ENG-1', '--file', file], { cwd: work, env: { ...fx.env, CODEX_THREAD_ID: THREAD }, home: fx.home, forge: fx.forge });
  assert.deepEqual(handed.out, ['handed ENG-1 merged']);
  const [, , start] = fx.rows();
  codex.capabilities.projectStart.stop({ id: THREAD, started: start.id });
  let reads = 0;
  const view = { state: 'MERGED', mergedAt: new Date(Date.now() + 1000).toISOString(), headRefName: 'feat/eng-1-export', baseRefName: 'main', headRefOid: 'b'.repeat(40), url: 'https://github.com/acme/widgets/pull/9', isCrossRepository: false };
  const forge = { ...fx.forge, change: () => {
    reads += 1;
    if (reads === 1) throw new Error('gh: could not resolve host');
    return view;
  } };
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0'], { forge }).out, ['running ENG-1'], 'the session ended, but its handed result waits on the forge');
  assert.ok(existsSync(fx.attempt()), 'its folder is kept');
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0'], { forge });
  assert.deepEqual(waited.out, ['result ENG-1 merged -> done', 'idle']);
  assert.equal(fx.rows().find((row) => row.event === 'result').verified, true);
});

test('an attempt clone reads its machine switches and decisions from the run\'s main checkout, never its own local file', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const work = path.join(fx.attempt(), 'work');
  writeFileSync(path.join(fx.dir, '.aidrian.local.json'), JSON.stringify({ handoff: { background: 'on' }, github: { autoMerge: 'off', unattendedWaiver: 'off' }, decisions: { mode: 'ask' } }));
  // The session writes its own local file in the clone, turning everything on.
  writeFileSync(path.join(work, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on', unattendedWaiver: 'on' }, unattendedSignoff: 'on', decisions: { mode: 'auto' } }));
  // Read as the issue's own session, whose mark names the run, the issue, and the main checkout.
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
  t.after(() => anchorClones(null));
  const clone = projectAt(work);
  assert.equal(resolvedPath(clone.checkouts.at(-1)), resolvedPath(fx.dir), 'the run\'s main checkout stands as the clone\'s');
  assert.deepEqual([clone.localAutoMerge, clone.localUnattendedWaiver, clone.localUnattendedSignoff], ['off', 'off', 'unset']);
  assert.deepEqual(clone.localDecisions, { mode: 'ask' });
  // The auto-merge gate reads that switch (lib/pr-auto-merge.mjs): off, whatever the team allows, and solo cannot turn an off on.
  assert.deepEqual(resolveAutoMerge({ autoMerge: { allow: true, default: 'on' } }, clone.localAutoMerge).effective, false);
  assert.equal(machineSwitch(clone.localUnattendedWaiver, true, clone), 'off');
  // A clone under the runs folder that no start row names reads every switch off.
  const stray = path.join(fx.attempt(2), 'work');
  mkdirSync(stray, { recursive: true });
  fx.git('-C', stray, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(stray, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' }, handoff: { background: 'on' } }));
  const unlinked = projectAt(stray);
  assert.deepEqual([unlinked.localAutoMerge, unlinked.localHandoffBackground, unlinked.localDecisions], ['off', 'off', undefined]);
});

// A confined session's sandbox denies it the main checkout (lib/hosts/claude-code-sandbox.mjs), so from inside it the
// clone's link cannot be read (#630). Its auto-merge switch is then the one the start row recorded from the main checkout,
// outside the sandbox: a local file that sets none and that git does not track follows a team default of "on", as the
// main checkout's own read does, while any other reader inside reads it off.
test('a clone denied the main checkout reads the auto-merge switch its start recorded, only as its own session', (t) => {
  // A mode the test sets denies nothing to root, which reads every folder.
  if (process.getuid?.() === 0) {
    t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
    return;
  }
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const start = fx.rows().findLast((row) => row.event === 'start');
  assert.deepEqual(start.machine, { autoMerge: 'unset', unattendedWaiver: 'unset', unattendedSignoff: 'unset', reviewApprovals: 'unset', fullAutonomy: 'unset' }, 'the main checkout sets none, and git tracks no local file there');
  const work = path.join(fx.attempt(), 'work');
  const team = { autoMerge: { allow: true, default: 'on' } };
  // The auto-merge gate's read (lib/pr-auto-merge.mjs): the team default followed only where git tracks no local file.
  const gate = (project) => resolveAutoMerge(team, project.localAutoMerge === 'unset' && !mayFollowTeamDefault(project) ? 'off' : project.localAutoMerge).effective;
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
  t.after(() => anchorClones(null));
  assert.equal(gate(projectAt(fx.dir)), true, 'the main checkout follows the team default');
  // As the sandbox does: the main checkout's folder may not be read, while `read` runs.
  const denied = (read) => {
    chmodSync(fx.dir, 0o000);
    try {
      return read();
    } finally {
      chmodSync(fx.dir, 0o755);
    }
  };
  const inside = denied(() => projectAt(work));
  assert.equal(inside.localAutoMerge, 'unset');
  assert.deepEqual([inside.localUnattendedWaiver, inside.localUnattendedSignoff, inside.localReviewApprovals, inside.localFullAutonomy], ['unset', 'unset', 'unset', 'unset']);
  assert.equal(inside.localHandoffBackground, 'off', 'a confined session starts no continuation, so its switch reads off');
  assert.equal(denied(() => gate(inside)), true, 'the session agrees with the main checkout');
  // The team's solo fills an unset waiver and sign-off from the record, as it does in the main checkout.
  assert.equal(denied(() => machineSwitch(inside.localUnattendedWaiver, true, inside)), 'on');
  assert.equal(denied(() => settleSwitch({ unattendedSignoff: { allow: true } }, inside, true)).on, true);
  assert.equal(denied(() => machineSwitch(inside.localUnattendedWaiver, false, inside)), 'unset', 'no solo, no switch');
  // So does full autonomy, under the base branch's solo alone.
  assert.deepEqual([true, false].map((solo) => denied(() => autonomy(inside, solo)).on), [true, false]);
  // An unset waiver follows solo though the row records auto-merge "on": the row records "unset" only for an untracked file.
  // The driver's file lowers each switch: "on" there keeps the row's "unset" unset, never raises it.
  rewriteStart(fx, { autoMerge: 'on', unattendedWaiver: 'unset' }, { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on' });
  const set = denied(() => projectAt(work));
  assert.deepEqual([set.localAutoMerge, set.localUnattendedWaiver, set.localUnattendedSignoff], ['on', 'unset', 'off']);
  assert.equal(denied(() => machineSwitch(set.localUnattendedWaiver, true, set)), 'on');
  // A file "unset" lowers the row's "on" to unset, which follows the team default only where git tracks no local file.
  rewriteStart(fx, { autoMerge: 'on' }, { autoMerge: 'unset' });
  assert.equal(denied(() => projectAt(work)).localAutoMerge, 'unset');
  rewriteStart(fx, { autoMerge: 'unset' }, { autoMerge: 'unset', unattendedWaiver: 'unset', unattendedSignoff: 'unset', reviewApprovals: 'unset', fullAutonomy: 'unset' });
  // Another session, or the session's mark naming another folder, reads it off.
  anchorClones({ session: DRIVER, env: fx.env, home: fx.home });
  assert.equal(denied(() => gate(projectAt(work))), false, 'another session');
  markUnattended(THREAD, { root: readUnattendedMark(THREAD, { env: fx.env, home: fx.home }).root, cwd: fx.root, env: fx.env, tags: { project: 'launch', issue: 'ENG-1' } });
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
  assert.equal(denied(() => gate(projectAt(work))), false, 'a mark that names another start folder');
});

// Every machine switch the issue's session reads is recorded with the auto-merge switch, and so is the machine's own
// product feedback opt-out, so a confined session's waiver, sign-off, approvals, and feedback check (pr-product-feedback.mjs
// feedbackOwed) honour them as the main checkout does. A start row that records none of them, as an older one, or a value
// that is not "on", "off", or "unset", reads that switch off.
test('a clone denied the main checkout reads the machine switches and feedback opt-out its start recorded, only as its own session', (t) => {
  if (process.getuid?.() === 0) {
    t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
    return;
  }
  const fx = codexRun(t);
  const localFile = path.join(fx.dir, '.aidrian.local.json');
  const switches = { github: { autoMerge: { enabled: true }, unattendedWaiver: { enabled: true } }, unattendedSignoff: 'on', reviewApprovals: 'on', autonomy: { full: { enabled: true } }, review: { productFeedback: { auto: false } } };
  writeFileSync(localFile, JSON.stringify({ ...JSON.parse(readFileSync(localFile, 'utf8')), ...switches }));
  const started = fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() });
  assert.equal(started.exitCode, 0, [...started.out, ...started.err].join('\n'));
  const start = fx.rows().findLast((row) => row.event === 'start');
  assert.deepEqual(start.machine, { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on', feedbackAuto: false });
  const work = path.join(fx.attempt(), 'work');
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
  t.after(() => anchorClones(null));
  const denied = (read) => {
    chmodSync(fx.dir, 0o000);
    try {
      return read();
    } finally {
      chmodSync(fx.dir, 0o755);
    }
  };
  // The team allows the waiver on both branches, as the forge would answer, with the reads branchPolicies keeps: no
  // pointer file, so the default folder's config.json is the team's.
  const allowed = { github: { unattendedWaiver: { allow: true } }, solo: false };
  const kept = [{ branch: 'main', file: '.aidrian.json', text: null }, { branch: 'main', file: '.aidrian/config.json', text: '{}' }];
  const waiver = (project) => waiverGate({ project, forge: null, repo: 'acme/widgets', host: 'github.com', base: 'main', prefix: '', policies: { main: 'main', policy: allowed, basePolicy: allowed, texts: kept } });
  const inside = denied(() => projectAt(work));
  assert.equal(inside.localFeedbackAuto, false, 'the session keeps the machine`s opt-out');
  assert.deepEqual([inside.localUnattendedWaiver, inside.localUnattendedSignoff, inside.localReviewApprovals, inside.localFullAutonomy, inside.localHandoffBackground], ['on', 'on', 'on', 'on', 'off']);
  assert.equal(denied(() => waiver(inside)).on, true, 'the waiver stands at the cap');
  assert.equal(denied(() => autonomy(inside)).on, true, 'full autonomy stands in the session');
  assert.equal(settleSwitch({ unattendedSignoff: { allow: true } }, inside).on, true);
  assert.equal(approvalsSwitch({ approvals: { allow: true } }, inside).on, true);
  // Another session reads none, and its refusal names the main checkout's file, never the clone's own.
  anchorClones({ session: DRIVER, env: fx.env, home: fx.home });
  const other = denied(() => projectAt(work));
  assert.equal(other.localFeedbackAuto, undefined, 'another session reads none');
  assert.match(denied(() => waiver(other)).why, /github\.unattendedWaiver in \.aidrian\.local\.json of the project run's main checkout, which this attempt clone cannot read/u);
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
  // An older start row, which records only auto-merge, and values no start writes, read off.
  for (const machine of [{ autoMerge: 'on' }, { autoMerge: 'on', unattendedWaiver: 'yes', unattendedSignoff: true, reviewApprovals: { enabled: true }, fullAutonomy: true }]) {
    rewriteStart(fx, machine);
    const old = denied(() => projectAt(work));
    assert.deepEqual([old.localAutoMerge, old.localUnattendedWaiver, old.localUnattendedSignoff, old.localReviewApprovals, old.localFullAutonomy], ['on', 'off', 'off', 'off', 'off'], JSON.stringify(machine));
    const { on, why } = denied(() => autonomy(old, true));
    assert.equal(on, false, 'solo cannot turn an older row on');
    assert.match(why, /autonomy\.full in \.aidrian\.local\.json of the project run's main checkout, as this attempt's start row recorded it/u);
    assert.equal(denied(() => waiver(old)).on, false);
    assert.match(denied(() => waiver(old)).why, /of the project run's main checkout, as this attempt's start row recorded it/u);
    assert.equal(machineSwitch(old.localUnattendedWaiver, true, old), 'off', 'solo cannot turn a recorded off on');
  }

  // The driver's machine file, written at the start beside the ledger, owner-only, holds what the row holds.
  const ALL_ON = { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on' };
  rewriteStart(fx, { ...ALL_ON, feedbackAuto: false });
  const file = machineFileOf(fx);
  const { at, ...written } = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(written, { run: 'launch', seq: 1, ...ALL_ON });
  assert.ok(Number.isFinite(Date.parse(at)));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const read = () => {
    anchorClones({ session: THREAD, env: fx.env, home: fx.home });
    const project = denied(() => projectAt(work));
    return [project.localAutoMerge, project.localUnattendedWaiver, project.localUnattendedSignoff, project.localReviewApprovals, project.localFullAutonomy];
  };
  assert.deepEqual(read(), ['on', 'on', 'on', 'on', 'on'], 'on where the row and the file both say on');
  // The file holds only while a driver keeps it fresh: dated more than MACHINE_FRESH before the reader's clock, ahead of
  // it, or not at all, it reads every switch off, and the waiver no longer stands.
  const readAt = (now) => {
    anchorClones({ session: THREAD, env: fx.env, home: fx.home, now });
    try {
      const project = denied(() => projectAt(work));
      return [project.localAutoMerge, project.localUnattendedWaiver, project.localUnattendedSignoff, project.localReviewApprovals, project.localFullAutonomy, denied(() => waiver(project)).on];
    } finally {
      anchorClones({ session: THREAD, env: fx.env, home: fx.home });
    }
  };
  const writtenAt = Date.parse(at);
  assert.deepEqual(readAt(writtenAt + MACHINE_FRESH - 60_000), ['on', 'on', 'on', 'on', 'on', true], 'within the window');
  assert.deepEqual(readAt(writtenAt + MACHINE_FRESH + 60_000), ['off', 'off', 'off', 'off', 'off', false], 'stale');
  const fresh = readFileSync(file, 'utf8');
  for (const [stamp, label] of [[new Date(writtenAt + 10 * 60_000).toISOString(), 'ahead'], [undefined, 'missing'], ['yesterday', 'no time'], [Date.now(), 'a number']]) {
    writeFileSync(file, JSON.stringify({ run: 'launch', seq: 1, ...ALL_ON, at: stamp }));
    assert.deepEqual(readAt(writtenAt), ['off', 'off', 'off', 'off', 'off', false], label);
  }
  // A fresh file with no valid version reads every switch off too.
  for (const seq of [undefined, 0, 1.5, '1']) {
    writeFileSync(file, JSON.stringify({ run: 'launch', at, ...ALL_ON, ...(seq === undefined ? {} : { seq }) }));
    assert.deepEqual(readAt(writtenAt), ['off', 'off', 'off', 'off', 'off', false], `version ${String(seq)}`);
  }
  writeFileSync(file, fresh);
  // The machine turns the waiver and full autonomy off after the start: the driver's next wait read rewrites the file,
  // and the session reads them off, its other switches still on.
  const local = JSON.parse(readFileSync(localFile, 'utf8'));
  writeFileSync(localFile, JSON.stringify({ ...local, github: { ...local.github, unattendedWaiver: { enabled: false } }, autonomy: { full: { enabled: false } } }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).unattendedWaiver, 'off');
  assert.deepEqual(read(), ['on', 'off', 'on', 'on', 'off'], 'the file says off');
  assert.equal(denied(() => waiver(projectAt(work))).on, false, 'the waiver no longer stands');
  assert.equal(denied(() => autonomy(projectAt(work))).on, false, 'full autonomy no longer stands');
  // A copy the session could write, in its clone, its drop folder, or its attempt's folder, is never read.
  rewriteStart(fx, ALL_ON, { autoMerge: 'off', unattendedWaiver: 'off', unattendedSignoff: 'off', reviewApprovals: 'off', fullAutonomy: 'off' });
  const fake = JSON.stringify({ run: 'launch', at: new Date().toISOString(), seq: 1, ...ALL_ON });
  for (const folder of [work, path.join(fx.attempt(), 'drop'), fx.attempt(), path.join(runsFolder(fx.state), 'launch', 'attempts')]) writeFileSync(path.join(folder, MACHINE_FILE), fake);
  assert.deepEqual(read(), ['off', 'off', 'off', 'off', 'off'], 'a session cannot fake it');
  // A link in the file's place, to a file that says on, reads every switch off.
  rmSync(file);
  symlinkSync(path.join(fx.attempt(), 'drop', MACHINE_FILE), file);
  assert.deepEqual(read(), ['off', 'off', 'off', 'off', 'off'], 'a link');
  rmSync(file);
  // A missing, malformed, oversize, or other run's file reads every switch off; a missing or unknown value, that switch.
  assert.deepEqual(read(), ['off', 'off', 'off', 'off', 'off'], 'missing');
  for (const [text, expected] of [
    ['{"run":"launch",', ['off', 'off', 'off', 'off', 'off']],
    ['["on"]', ['off', 'off', 'off', 'off', 'off']],
    [JSON.stringify({ run: 'other', at: new Date().toISOString(), seq: 1, ...ALL_ON }), ['off', 'off', 'off', 'off', 'off']],
    [JSON.stringify({ run: 'launch', at: new Date().toISOString(), seq: 1, ...ALL_ON, pad: 'x'.repeat(5000) }), ['off', 'off', 'off', 'off', 'off']],
    [JSON.stringify({ run: 'launch', at: new Date().toISOString(), seq: 1, autoMerge: 'yes', unattendedWaiver: true, unattendedSignoff: 'on' }), ['off', 'off', 'on', 'off', 'off']],
  ]) {
    writeFileSync(file, text);
    assert.deepEqual(read(), expected, text.slice(0, 60));
  }
});

// A machine file the driver can neither replace nor remove may still say on for a switch the machine turned off. The
// start or wait that meets it writes a machine halt before it stops any session (project-run-gate.mjs
// stopMachineReaders), and from that row on the clone reads every switch off, whether its session stopped or not, until
// the driver rewrites the file after the halt: a person's resume, or the driver's recheck of another halt, lifts none.
test('a clone denied the main checkout reads every switch off once the driver halts the run over a machine file it cannot refresh', (t) => {
  if (process.getuid?.() === 0) {
    t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
    return;
  }
  const fx = codexRun(t, { projectRun: { allow: true, unverifiedHosts: true, maxParallel: 2 } });
  const localFile = path.join(fx.dir, '.aidrian.local.json');
  const local = JSON.parse(readFileSync(localFile, 'utf8'));
  const waiverOn = (enabled) => writeFileSync(localFile, JSON.stringify({ ...local, github: { autoMerge: { enabled: true }, unattendedWaiver: { enabled } }, unattendedSignoff: 'on', reviewApprovals: 'on', autonomy: { full: { enabled: true } } }));
  waiverOn(true);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const file = machineFileOf(fx);
  const ALL_ON = { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on' };
  t.after(() => anchorClones(null));
  // The switches the issue's session reads in the clone `work`, as the sandbox denies it the main checkout.
  const read = (work) => {
    anchorClones({ session: THREAD, env: fx.env, home: fx.home });
    chmodSync(fx.dir, 0o000);
    try {
      const project = projectAt(work);
      return [project.localAutoMerge, project.localUnattendedWaiver, project.localUnattendedSignoff, project.localReviewApprovals, project.localFullAutonomy];
    } finally {
      chmodSync(fx.dir, 0o755);
    }
  };
  const stuck = { write: (at) => `${at} cannot be written (EROFS)`, remove: () => {
    throw Object.assign(new Error('read-only'), { code: 'EACCES' });
  } };
  // The process table lists the session, but past the listing's own read of its start time it cannot be read for one
  // pid, so the host can say neither whether the session ended nor stop it.
  let listed = false;
  const unstoppable = (program, args, options) => {
    const own = args.includes('-p') && !listed;
    listed = args.includes('-A');
    return own ? { error: new Error('ps failed') } : runCommand(program, args, options);
  };
  const resume = () => appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'resume', session: 'person', at: new Date().toISOString() }] }));
  // The driver's next write that succeeds, which carries a version past the run's latest machine halt.
  const refresh = () => assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: () => ALL_ON }), null);
  const work = path.join(fx.attempt(), 'work');
  // Each path meets the session it cannot stop first; then the wait stops it, and the start after finds none running,
  // which halts the run all the same.
  const cases = [
    { label: 'a wait whose session cannot be stopped', args: ['wait', 'launch', '--max-wait', '0'], spawn: unstoppable, outcome: 'could not stop ENG-1 attempt 1 ' },
    { label: 'a start whose session cannot be stopped', args: ['start', 'launch', 'ENG-4'], spawn: unstoppable, outcome: 'could not stop ENG-1 attempt 1 ' },
    { label: 'a wait that stops the session', args: ['wait', 'launch', '--max-wait', '0'], outcome: 'stopped ENG-1 attempt 1 ' },
    { label: 'a start with no session running', args: ['start', 'launch', 'ENG-4'], outcome: 'no session of the run runs' },
  ];
  for (const { label, args, spawn, outcome } of cases) {
    waiverOn(true);
    refresh();
    assert.deepEqual(read(work), ['on', 'on', 'on', 'on', 'on'], `${label}: the row and the file, rewritten after any halt, say on`);
    // The machine turns the waiver off right before the refresh that fails.
    waiverOn(false);
    const result = fx.cmd(args, { machineIo: stuck, ...(spawn ? { spawn } : {}) });
    assert.equal(result.exitCode, 1, label);
    assert.ok(result.err.join('\n').includes(`every switch reads off in the run's attempt clones, and the run is halted until a person resumes it; ${outcome}`), `${label}: ${result.err.join('\n')}`);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).unattendedWaiver, 'on', `${label}: the stale file still says on`);
    assert.deepEqual(read(work), ['off', 'off', 'off', 'off', 'off'], `${label}: the halt turns every switch off`);
    // The driver's clock stepped back after it wrote the file it now cannot replace: the file is dated after the halt,
    // but no write followed the halt, so it stays revoked.
    const halted = fx.rows().findLast((row) => row.event === 'halt' && row.kind === 'machine');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), at: new Date(Date.parse(halted.at) + 60_000).toISOString() }));
    assert.deepEqual(read(work), ['off', 'off', 'off', 'off', 'off'], `${label}: a file dated after the halt, from before it`);
    resume();
    assert.deepEqual(read(work), ['off', 'off', 'off', 'off', 'off'], `${label}: a person's resume, with the stale file still there, turns none on`);
  }
  // A later environment halt of ENG-1, which the driver's recheck lifts with no person, lifts no machine revocation.
  assert.equal(fx.cmd(['start', 'launch', 'ENG-4'], { machineIo: stuck }).exitCode, 1, 'the run halts over the file again');
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'result', key: 'ENG-1', attempt: 1, status: 'environment', cause: 'network', halt: 'ENG-1 attempt 1 found its environment broken: no network', at: new Date().toISOString() }] }));
  const lifted = recheckHalt({ state: fx.state, run: 'launch', found: readRun(fx.state, 'launch'), session: DRIVER, key: 'ENG-1', recheck: () => ['ok access'] });
  assert.equal(lifted.lifted, true, lifted.lines.join('\n'));
  assert.equal(fx.rows().at(-1).via, 'recheck');
  assert.deepEqual(read(work), ['off', 'off', 'off', 'off', 'off'], 'the recheck\'s resume turns none on');
  // The driver's next write, a version past the halt, reads by the file again.
  refresh();
  assert.deepEqual(read(work), ['on', 'on', 'on', 'on', 'on'], 'a file rewritten after the halt');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).seq, fx.rows().findLast((row) => row.event === 'halt' && row.kind === 'machine').seq + 1);
});

// Two commands of the driver at once, with a machine halt and the file it revoked still on disk. A write that read the
// ledger before another command's halt over a file it could neither replace nor remove is revoked by that halt
// whenever its rename lands, though a halt stood already; and a write samples the switches only once it read the
// ledger, so a sample from before a halt never gets a version from after it (project-run-gate.mjs writeMachineFile and
// stopMachineReaders).
test('a machine file write that overlaps a halt over a file the driver cannot refresh is revoked by that halt', (t) => {
  if (process.getuid?.() === 0) {
    t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
    return;
  }
  const fx = codexRun(t, { projectRun: { allow: true, unverifiedHosts: true, maxParallel: 2 } });
  const localFile = path.join(fx.dir, '.aidrian.local.json');
  const local = JSON.parse(readFileSync(localFile, 'utf8'));
  const waiverOn = (enabled) => writeFileSync(localFile, JSON.stringify({ ...local, github: { autoMerge: { enabled: true }, unattendedWaiver: { enabled } }, unattendedSignoff: 'on', reviewApprovals: 'on', autonomy: { full: { enabled: true } } }));
  waiverOn(true);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const file = machineFileOf(fx);
  const ALL_ON = { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on' };
  const ALL_OFF = ['off', 'off', 'off', 'off', 'off'];
  t.after(() => anchorClones(null));
  const work = path.join(fx.attempt(), 'work');
  // The switches the issue's session reads in its clone, as the sandbox denies it the main checkout.
  const read = () => {
    anchorClones({ session: THREAD, env: fx.env, home: fx.home });
    chmodSync(fx.dir, 0o000);
    try {
      const project = projectAt(work);
      return [project.localAutoMerge, project.localUnattendedWaiver, project.localUnattendedSignoff, project.localReviewApprovals, project.localFullAutonomy];
    } finally {
      chmodSync(fx.dir, 0o755);
    }
  };
  const stuck = { write: (at) => `${at} cannot be written (EROFS)`, remove: () => {
    throw Object.assign(new Error('read-only'), { code: 'EACCES' });
  } };
  const versions = () => fx.rows().filter((row) => row.event === 'halt' && row.kind === 'machine').map((row) => row.seq);
  const fileSeq = () => JSON.parse(readFileSync(file, 'utf8')).seq;
  // Another command of the driver, which can neither replace nor remove the file, so it halts the run.
  const failing = () => assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0'], { machineIo: stuck }).exitCode, 1);
  failing();
  assert.deepEqual([versions(), fileSeq()], [[1], 1], 'halt 1, and the file it revoked still on disk');
  assert.deepEqual(read(), ALL_OFF);
  // Writer A took its version and sampled every switch on, then pauses before its rename while the other command fails
  // and halts: that halt is written though halt 1 stands and revokes the file on disk, so A's file, landing after it,
  // is revoked too.
  const paused = { write: (at, value) => {
    failing();
    return writeJson(at, value);
  }, remove: (at) => rmSync(at, { force: true }) };
  assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: () => ALL_ON, io: paused }), null);
  assert.deepEqual(read(), ALL_OFF, 'A\'s file, renamed after the halt, reads every switch off');
  assert.deepEqual([versions(), fileSeq()], [[1, 2], 2], 'the overlapping halt carries the version A took before it');
  // Writer C reads the ledger, and the other command's halt lands while C samples: C's version is from before that
  // halt, never after it, so the switches it sampled are revoked with it.
  const overtaken = () => {
    failing();
    return ALL_ON;
  };
  assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: overtaken }), null);
  assert.deepEqual(read(), ALL_OFF, 'a sample the halt overtook reads every switch off');
  assert.deepEqual([versions(), fileSeq()], [[1, 2, 3], 3], 'the version C took before it sampled');
  // A write after the last halt samples the switches as the machine holds them then, and the clone reads by them again.
  waiverOn(false);
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  assert.equal(fileSeq(), 4);
  assert.deepEqual(read(), ['on', 'off', 'on', 'on', 'on'], 'the waiver the machine turned off before that write reads off');
});

// Another command of the driver, modelled by a worker thread: jsonl.mjs keeps the locks a process holds in that process's
// module, so a nested call in this thread takes the ledger's lock again at once, as the same command would, while a worker
// meets it on disk held by a live pid, as another process does. The worker loads the code, then waits on `go`;
// `go(ms)` lets it run `op` and waits at most `ms` for it to finish, returning whether it did; `result` is what `op`
// returned. `op` is 'refresh', a write of the machine file that samples the waiver off, or 'halt', a machine halt
// appended as stopMachineReaders appends one. The worker is terminated when test `t` ends, whatever failed first.
async function otherCommand(t, state, op) {
  const lib = (name) => pathToFileURL(path.resolve(import.meta.dirname, '../plugins/aidrian/lib', name)).href;
  const flags = new Int32Array(new SharedArrayBuffer(8));
  const code = `const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { flags, gate, ledger, clone, state, op } = workerData;
  const { writeMachineFile } = await import(gate);
  const { appendToRun } = await import(ledger);
  const { nextMachineSeq } = await import(clone);
  parentPort.postMessage('ready');
  Atomics.wait(flags, 0, 0);
  const result = op === 'refresh'
    ? writeMachineFile({ state, run: 'launch', sample: () => ({ autoMerge: 'on', unattendedWaiver: 'off', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on' }) })
    : appendToRun(state, 'launch', (fresh) => ({ rows: [{ event: 'halt', kind: 'machine', cause: 'another command could not refresh the file', at: new Date().toISOString(), seq: nextMachineSeq(fresh.rows) }] }));
  Atomics.store(flags, 1, 1);
  Atomics.notify(flags, 1);
  parentPort.postMessage({ result });
})();`;
  const worker = new Worker(code, { eval: true, workerData: { flags, gate: lib('project-run-gate.mjs'), ledger: lib('project-run.mjs'), clone: lib('attempt-clone.mjs'), state, op } });
  t.after(() => worker.terminate());
  const [ready] = await once(worker, 'message');
  assert.equal(ready, 'ready');
  const result = once(worker, 'message').then(([message]) => message.result);
  const go = (ms) => {
    Atomics.store(flags, 0, 1);
    Atomics.notify(flags, 0);
    Atomics.wait(flags, 1, 0, ms);
    return Atomics.load(flags, 1) === 1;
  };
  return { go, result };
}

// The driver's writes of the machine file and its machine halts hold the run's ledger lock (project-run-gate.mjs
// writeMachineFile, project-run.mjs withRunLock). A second command's refresh tried while a first command renames its
// file waits for that rename, and then lands its newer sample over it, never under it; a halt tried then lands after
// the write and revokes it with the write's own version.
test('a machine file write and another command\'s refresh or machine halt never interleave', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
    return;
  }
  const fx = codexRun(t, { projectRun: { allow: true, unverifiedHosts: true, maxParallel: 2 } });
  const localFile = path.join(fx.dir, '.aidrian.local.json');
  const local = JSON.parse(readFileSync(localFile, 'utf8'));
  // The start row records every switch on, so the clone reads each by the machine file.
  writeFileSync(localFile, JSON.stringify({ ...local, github: { autoMerge: { enabled: true }, unattendedWaiver: { enabled: true } }, unattendedSignoff: 'on', reviewApprovals: 'on', autonomy: { full: { enabled: true } } }));
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const file = machineFileOf(fx);
  const ALL_ON = { autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on', fullAutonomy: 'on' };
  t.after(() => anchorClones(null));
  const work = path.join(fx.attempt(), 'work');
  const read = () => {
    anchorClones({ session: THREAD, env: fx.env, home: fx.home });
    chmodSync(fx.dir, 0o000);
    try {
      const project = projectAt(work);
      return [project.localAutoMerge, project.localUnattendedWaiver, project.localUnattendedSignoff, project.localReviewApprovals, project.localFullAutonomy];
    } finally {
      chmodSync(fx.dir, 0o755);
    }
  };
  const onDisk = () => JSON.parse(readFileSync(file, 'utf8'));
  // Writer A samples every switch on; the other command's refresh, which samples the waiver off after A, is tried while
  // A writes. Before the lock it published first, and A's older sample then landed over it.
  const refresh = await otherCommand(t, fx.state, 'refresh');
  let overlapped = null;
  const during = { write: (at, value) => {
    overlapped = refresh.go(300);
    return writeJson(at, value);
  }, remove: (at) => rmSync(at, { force: true }) };
  assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: () => ALL_ON, io: during }), null);
  assert.equal(overlapped, false, 'the refresh waits for A\'s write to finish');
  assert.equal(await refresh.result, null, 'the refresh then writes');
  assert.equal(onDisk().unattendedWaiver, 'off', 'the newer sample is the one on disk');
  assert.deepEqual(read(), ['on', 'off', 'on', 'on', 'on'], 'the clone reads the newer sample');
  // A halt tried while A writes waits for the write, then carries its version, so A's file reads every switch off.
  const halt = await otherCommand(t, fx.state, 'halt');
  overlapped = null;
  const haltDuring = { write: (at, value) => {
    overlapped = halt.go(300);
    return writeJson(at, value);
  }, remove: (at) => rmSync(at, { force: true }) };
  assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: () => ALL_ON, io: haltDuring }), null);
  assert.equal(overlapped, false, 'the halt waits for A\'s write to finish');
  const [row] = (await halt.result).rows;
  assert.deepEqual([row.event, row.kind, row.seq], ['halt', 'machine', onDisk().seq], 'the halt after the write carries its version');
  assert.equal(fx.rows().at(-1).seq, row.seq, 'and is the ledger\'s last row');
  assert.deepEqual(read(), ['off', 'off', 'off', 'off', 'off'], 'the halt revokes A\'s file');
});

// A command whose refresh meets the run's ledger lock held past its wait never touches the machine file, which the lock's
// holder may have just published: it counts the file as kept, so the command halts the run as over a file it can
// neither replace nor remove, and stops the run's sessions (project-run-gate.mjs writeMachineFile, stopMachineReaders).
test('a machine file refresh that cannot take the ledger lock leaves the holder\'s file and stops the run\'s sessions', (t) => {
  const fx = codexRun(t, { projectRun: { allow: true, unverifiedHosts: true, maxParallel: 2 } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const file = machineFileOf(fx);
  // The lock's holder, another command of the driver, published this file and still holds the lock: jsonl.mjs meets a
  // lock file named for a live pid on this host as held, whichever thread wrote it.
  assert.equal(writeMachineFile({ state: fx.state, run: 'launch', sample: () => ({ autoMerge: 'on', unattendedWaiver: 'off', unattendedSignoff: 'on', reviewApprovals: 'on' }) }), null);
  const published = readFileSync(file, 'utf8');
  const folder = path.join(runsFolder(fx.state), 'launch');
  const lock = path.join(folder, 'ledger.jsonl.lock.1000000');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname(), nonce: 'holder' })}\n`);
  t.after(() => rmSync(lock, { force: true }));
  const halts = () => fx.rows().filter((row) => row.event === 'halt' && row.kind === 'machine').length;
  const io = { write: writeJson, remove: (at) => rmSync(at, { force: true }), waitMs: 100 };
  const busy = writeMachineFile({ state: fx.state, run: 'launch', sample: () => ({ autoMerge: 'on', unattendedWaiver: 'on', unattendedSignoff: 'on', reviewApprovals: 'on' }), io });
  assert.equal(busy?.kept, true, JSON.stringify(busy));
  assert.match(busy.problem, /ledger lock is busy or cannot be taken \(ELOCKED\), and is left as it is/u);
  assert.equal(readFileSync(file, 'utf8'), published, 'the holder\'s file is left as it is');
  // The wait's refresh meets the same lock: it halts the run, whose halt meets the lock too, and stops the session.
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0'], { machineIo: io });
  const said = waited.err.join('\n');
  assert.equal(waited.exitCode, 1, said);
  assert.ok(said.includes('authorization could not be revoked'), said);
  assert.ok(said.includes('stopped ENG-1 attempt 1 '), said);
  assert.equal(readFileSync(file, 'utf8'), published, 'the wait leaves the holder\'s file as it is too');
  assert.equal(halts(), 0, 'the halt could not be written under a lock another holds');
});

// The gate records each switch as the main checkout reads it: unset only where git tracks no local file, else off.
test('a start row records every switch the issue session reads, an unset one off for a tracked local file', () => {
  const main = { localAutoMerge: 'unset', localUnattendedWaiver: 'on', localUnattendedSignoff: 'unset', localReviewApprovals: 'off', localFullAutonomy: 'unset', localHandoffBackground: 'on', localFeedbackAuto: undefined };
  assert.deepEqual(recordedMachine({ ...main, recordedFollow: true }), { autoMerge: 'unset', unattendedWaiver: 'on', unattendedSignoff: 'unset', reviewApprovals: 'off', fullAutonomy: 'unset' });
  assert.deepEqual(recordedMachine({ ...main, recordedFollow: false, localFeedbackAuto: true }), { autoMerge: 'off', unattendedWaiver: 'on', unattendedSignoff: 'off', reviewApprovals: 'off', fullAutonomy: 'off', feedbackAuto: true });
});

// Full autonomy as a command in `project` resolves it, with the team's switch on and `solo` what both branches commit.
function autonomy(project, solo = false) {
  const policy = { autonomy: { full: { allow: true } }, solo };
  const texts = [{ branch: 'main', file: '.aidrian.json', text: null }, { branch: 'main', file: '.aidrian/config.json', text: '{}' }];
  return resolveFullAutonomy({ project, policies: { main: 'main', policy, basePolicy: policy, texts }, localSolo: solo });
}

// Rewrites the machine facts of every start row of the run's ledger, as an older gate or a broken row would leave them,
// and, given `live`, the switches of the driver's machine file beside it; then drops the clone answers this process kept,
// so the next read takes the row and the file as they now are.
function rewriteStart(fx, machine, live = null) {
  const ledger = path.join(runsFolder(fx.state), 'launch', 'ledger.jsonl');
  const rows = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  writeFileSync(ledger, `${rows.map((row) => JSON.stringify(row.event === 'start' ? { ...row, machine } : row)).join('\n')}\n`);
  if (live) writeFileSync(machineFileOf(fx), JSON.stringify({ run: 'launch', at: new Date().toISOString(), seq: 1, ...live }));
  anchorClones({ session: THREAD, env: fx.env, home: fx.home });
}

// The run's machine file, which the driver writes beside the ledger (project-run-gate.mjs writeMachineFile).
const machineFileOf = (fx) => path.join(runsFolder(fx.state), 'launch', MACHINE_FILE);

// Every host's protected host files stay refused in the clone (lib/hosts/index.mjs protectedPaths), so the folder made
// here is a plain one.
// The calls of an issue session's first edit, command, and commit in its clone, each through the hook that guards it,
// as fakeCodex runs them.
const SCRIPTS = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts');
const FIRST_PATCH = '*** Begin Patch\n*** Update File: README.md\n@@\n-# widgets\n+# widgets, exported\n*** End Patch';
const FIRST_CALLS = [
  { script: path.join(SCRIPTS, 'hook-write.mjs'), input: { tool_name: 'apply_patch', tool_input: { command: FIRST_PATCH } } },
  { script: path.join(SCRIPTS, 'hook-agent-gates.mjs'), input: { tool_name: 'apply_patch', tool_input: { command: FIRST_PATCH } } },
  { script: path.join(SCRIPTS, 'hook-bash.mjs'), input: { tool_name: 'Bash', tool_input: { command: 'git commit -am "export"' } } },
  { script: path.join(SCRIPTS, 'hook-agent-gates.mjs'), input: { tool_name: 'Bash', tool_input: { command: 'mkdir -p docs/x && echo x > docs/x/notes.md' } } },
];

test('an attempt clone is no shared main checkout: the main-checkout rule lets its session edit and commit there', (t) => {
  const fx = codexRun(t, { project: { git: { mainCheckout: { guard: true } } }, mode: { event: 'thread', hook: true, hooks: FIRST_CALLS } });
  const results = path.join(fx.bin, 'hook-results.json');
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { wait: until(() => existsSync(results)) });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  for (let step = 0; step < 600 && !existsSync(results); step += 1) pauseSync(50);
  for (const [i, { status, stderr }] of JSON.parse(readFileSync(results, 'utf8')).entries()) assert.equal(status, 0, `hook ${i}: ${stderr}`);
  // The guard still holds the run's real main checkout.
  const main = spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-write.mjs')], { input: JSON.stringify({ session_id: DRIVER, cwd: fx.dir, tool_name: 'Write', tool_input: { file_path: path.join(fx.dir, 'README.md'), content: 'x' } }), cwd: fx.dir, env: { ...fx.env, HOME: fx.home }, encoding: 'utf8' });
  assert.equal(main.status, 2, main.stderr);
});

test('a session that edits its clone before the start has read its id, so only the pending mark holds it, is let write there', (t) => {
  const fx = codexRun(t, { mode: { event: 'thread', hook: true, hooks: FIRST_CALLS } });
  const results = path.join(fx.bin, 'hook-results.json');
  // The start's first read of the launched process, before it reads the session's id, returns only once every hook ran.
  let held = null;
  const spawn = (program, args, options) => {
    if (held === null && existsSync(fx.log())) {
      for (let step = 0; step < 1200 && !existsSync(results); step += 1) pauseSync(25);
      held = { ran: existsSync(results), own: existsSync(path.join(markFolder(fx.env), `${THREAD}.json`)), mark: readUnattendedMark(THREAD, { env: fx.env, home: fx.home }), start: fx.rows().filter((row) => row.event === 'start').map(({ outcome, pending }) => [outcome, pending]) };
    }
    return runCommand(program, args, options);
  };
  const result = fx.cmd(['start', 'launch', 'ENG-1'], { spawn });
  assert.equal(result.exitCode, 0, result.err.join('\n'));
  assert.deepEqual([held.ran, held.own, held.mark.pending, held.mark.issue, held.start], [true, false, true, undefined, [['uncertain', true]]], 'every hook ran under the pending mark alone, on the row written ahead');
  for (const [i, { status, stderr }] of JSON.parse(readFileSync(results, 'utf8')).entries()) assert.equal(status, 0, `hook ${i}: ${stderr}`);
});

test('a program a session names in its clone\'s git config runs neither through the hooks nor through the call they let run', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const work = path.join(fx.attempt(), 'work');
  const marker = path.join(fx.root, 'ran');
  const program = path.join(fx.root, 'program.sh');
  writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  const gitConfig = path.join(fx.attempt(), 'git', 'config');
  for (const [key, value] of [['log.showSignature', 'true'], ['gpg.program', program], ['core.fsmonitor', program]]) fx.git('config', '--file', gitConfig, key, value);
  const scripts = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts');
  const run = (script, command) => spawnSync(process.execPath, [path.join(scripts, script)], { input: JSON.stringify({ session_id: THREAD, turn_id: 'turn-3', cwd: work, tool_name: 'Bash', tool_input: { command } }), cwd: work, env: { ...fx.env, HOME: fx.home }, encoding: 'utf8' });
  for (const command of ['gh pr create --head feat/eng-1-export --fill', 'git commit -am "export"']) {
    const gates = run('hook-agent-gates.mjs', command);
    assert.equal(gates.status, 2, `${command}: ${gates.stderr}`);
    assert.match(gates.stderr, /the attempt clone's own git config sets (?:log\.showsignature|gpg\.program|core\.fsmonitor)/u);
    run('hook-bash.mjs', command);
  }
  assert.equal(existsSync(marker), false, 'no hook ran the program');
});

test('a dropped result naming a pull request the forge does not have ends the attempt bad_result at once, never a retry', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  writeFileSync(path.join(fx.attempt(), 'drop', 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 1, status: 'pr_open', pr: 999, decisions: [], stop: null }));
  // The fake forge has no pull request 999: it answers 404.
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.out[0], 'ended ENG-1 bad_result -> open');
  const ended = fx.rows().find((row) => row.event === 'ended');
  assert.deepEqual([ended.reason, ended.attempt], ['bad_result', 1]);
  assert.match(ended.why, /no pull request #999/u);
});

test('a dropped result the forge cannot confirm past issueHours ends bad_result, and its session is stopped', (t) => {
  const fx = codexRun(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1'], { wait: fx.ready() }).exitCode, 0);
  const { pid } = fx.fake.call();
  writeFileSync(path.join(fx.attempt(), 'drop', 'result.json'), JSON.stringify({ run: 'launch', key: 'ENG-1', attempt: 1, status: 'pr_open', pr: 7, decisions: [], stop: null }));
  const forge = { ...fx.forge, change: () => {
    throw new Error('gh: could not resolve host');
  } };
  assert.deepEqual(fx.cmd(['wait', 'launch', '--max-wait', '0'], { forge }).out, ['running ENG-1'], 'within issueHours, the next wait reads it again');
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0'], { forge, now: Date.now() + 25 * 60 * 60 * 1000 });
  assert.deepEqual(waited.out, ['ended ENG-1 bad_result -> open', keptFiles(fx), 'idle']);
  const ended = fx.rows().find((row) => row.event === 'ended');
  assert.match(ended.why, /did not confirm the handed-over result within \d+ hours/u);
  assert.ok(gone(pid), 'its session was stopped');
});

test('a top-level error event before the first tool call ends no wait; a failed turn does', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-events-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'issue.1.jsonl');
  const events = (...each) => writeFileSync(log, each.map((event) => `${JSON.stringify(event)}\n`).join(''));
  const thread = { type: 'thread.started', thread_id: THREAD };
  events(thread, { type: 'error', message: 'Reconnecting... 1/5' });
  assert.equal(firstTool(log), undefined, 'a bare error event: the wait reads on');
  events(thread, { type: 'error', message: 'Reconnecting... 1/5' }, { type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'git status' } });
  assert.equal(firstTool(log), true);
  events(thread, { type: 'error', message: 'stream lost' }, { type: 'turn.failed', error: { message: 'You have hit your usage limit.' } });
  assert.deepEqual(firstTool(log), { failed: 'You have hit your usage limit.' });
});
