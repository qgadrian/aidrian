import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';

import { gateDenial } from '../plugins/aidrian/lib/agent-gates.mjs';
import { callBudget } from '../plugins/aidrian/scripts/hook-agent-gates.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { configWriteDenial, WRITE_TARGETS } from '../plugins/aidrian/lib/config-guard.mjs';
import { GUARD_BUDGET_MS, GUARDS_PAST_BUDGET, HELD_BUDGET_MS } from '../plugins/aidrian/lib/deadline.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { inboxPath, lessons, pluginInboxPath } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { foldCase, globParts } from '../plugins/aidrian/lib/fs.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { isolate } from '../plugins/aidrian/lib/review/env.mjs';
import { dropPending, markDriver, markPending, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { hookCall } from './hook-call.mjs';

// The hooks this file runs record their blocks in the state folder; keep those rows out of the real one.
process.env.XDG_STATE_HOME = mkdtempSync(path.join(tmpdir(), 'aidrian-state-'));
after(() => rmSync(process.env.XDG_STATE_HOME, { recursive: true, force: true }));

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const GATED = { version: 1, agents: { explorer: { deny: ['WebFetch'] } } };
// The host stops a hook at the timeout hooks.json gives it and runs the call with no guard; these calls must answer
// well before.
const HOOKS = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../plugins/aidrian/hooks/hooks.json'), 'utf8')).hooks;
const timeoutOf = (script) => Object.values(HOOKS).flat().flatMap((entry) => entry.hooks).find((hook) => hook.command.includes(`/scripts/${script}`)).timeout * 1000;
const HOST_TIMEOUT = timeoutOf('hook-agent-gates.mjs');
const WELL_INSIDE = 4000;
// The kill a run below gets, which stops a hook that never ends and is no part of what any case here asserts. It was
// the host's own timeout, 10 seconds, and that made a passing hook fail on a loaded machine: the kill is wall clock from
// the spawn, so it counted node's own start, every module read and every syscall on the way to the guards, all of which
// a machine under several suites stretches while the guards' work stays the same. The host's timeout is still what the
// hook must answer inside; what carries that claim is the guards' budget ending at least 2.5 seconds inside it, which
// the case below the glob cases checks against hooks.json, together with the processor time each of those cases bounds.
// A kill this far out stopped a hook anyway on a machine running ten suites at once (#1222), so the cases that bound the
// guards' work on a pathological command no longer run as a program: they hold the clock at the guards' start and run in
// this process, where no kill and no wall clock takes part.
const HANG_STOP = 120_000;
// A subagent's call has the held budget, 7.5 seconds, which a call the guards cannot finish runs to before its refusal.
// The tests of the deadline itself lower it to the short one, so a call cut at the deadline is told, inside WELL_INSIDE,
// from one whose work never stops; the held budget's own room is checked against hooks.json below.
// Those run on the real clock, as tests of the deadline itself.
const SHORT = { ...process.env, AIDRIAN_GUARD_BUDGET_MS: String(GUARD_BUDGET_MS) };
const FROZEN = pathToFileURL(path.resolve(import.meta.dirname, 'fixtures/frozen-performance.mjs')).href;
const CPU_USED = path.resolve(import.meta.dirname, 'fixtures/cpu-used.mjs');
const CPU_LOGS = mkdtempSync(path.join(tmpdir(), 'aidrian-budget-cpu-'));
after(() => rmSync(CPU_LOGS, { recursive: true, force: true }));
// The environment of a hook whose clock stands `ms` past its start (test/fixtures/frozen-performance.mjs), as a loaded
// machine's slow start and slow reads leave it, so its guards start that late into their budget and spend no more of it
// however slowly this machine runs them. late(0) is a hook whose budget never runs out, the default of `run` below: a
// test that does not test the deadline gives the guards the time it says, and a busy machine cannot refuse its call.
function late(ms) {
  return { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${FROZEN}`.trim(), FROZEN_PERFORMANCE_MS: String(ms) };
}

// A project with `config` and the local file, in a folder named `webapp` as a checkout often is.
function project(t, config = GATED) {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-budget-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, 'webapp');
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  writeFileSync(path.join(dir, '.aidrian.local.json'), '{}');
  return dir;
}

const subagent = (cwd, tool, command) => ({ tool_name: tool, tool_input: { command }, agent_type: 'aidrian:explorer', agent_id: 'a5f0c1', cwd });
const main = ({ agent_id: _id, agent_type: _type, ...input }) => input;

// One hook run: `took` its wall time, `cpuLog` the file of the processor time its own process spent (test/fixtures/cpu-used.mjs),
// absent when it wrote none, as when a kill stopped it; cpuOf reads it. The kill is HANG_STOP, which stops a hook that never ends and no case
// here asserts; the wall time it allows races no deadline, and "in time" is the processor time (inTime).
// A run on a frozen clock tests no deadline of the host, so it runs in this process (frozenRun); one on the real clock is a
// process.
// `spawn` stands in for spawnSync in a case that shapes the outcome itself.
let runs = 0;
async function run(input, env = late(0), spawn = spawnSync) {
  if (env.FROZEN_PERFORMANCE_MS !== undefined) return frozenRun(input, env);
  const cpuLog = path.join(CPU_LOGS, `cpu-used-${runs++}.json`);
  const started = performance.now();
  // process-proof: only its own process spends the processor time these cases bound, and only a real one is killed
  const result = spawn(process.execPath, ['--import', CPU_USED, HOOK], { input: JSON.stringify(input), cwd: input.cwd, encoding: 'utf8', env: { ...env, CPU_USED_LOG: cpuLog }, timeout: HANG_STOP });
  // The record is read only once ranToExit has named any cause: a signal during the exit preload's write can cut it off.
  return { ...result, took: performance.now() - started, cpuLog };
}

// The hook called in this process, its call starting at 0 on a clock that then stands at FROZEN_PERFORMANCE_MS, as the
// preload holds it for a process (test/fixtures/frozen-performance.mjs). callHook reads the start first.
async function frozenRun(input, env) {
  const real = performance.now;
  const started = real.call(performance);
  let reads = 0;
  performance.now = () => (reads++ === 0 ? 0 : Number(env.FROZEN_PERFORMANCE_MS));
  const before = process.cpuUsage();
  try {
    const result = await hookCall(HOOK, { input: JSON.stringify(input), cwd: input.cwd, env });
    const { user, system } = process.cpuUsage(before);
    return { ...result, signal: null, took: real.call(performance) - started, cpu: (user + system) / 1000 };
  } finally {
    performance.now = real;
  }
}

// "In time" is the hook's processor time, the work its guards did before they finished or their deadline cut them, which
// a busy machine does not stretch as it stretches the wall clock: a guard that never stops spends it past WELL_INSIDE.
// Nothing here is judged by the wall clock, the hook's answer time included: that time counts node's own start and every
// read on the way to the guards, which a loaded machine stretches without the guards doing one step more, so a bound on
// it fails for a busy machine and passes for an idle one on the same code (HANG_STOP). The hook answers inside the
// host's timeout because the guards' budget ends at least 2.5 seconds inside it, which the case below checks against
// hooks.json, and because the work they do before that budget is the processor time these cases bound.
// That the guards' blocking reads stop at what is left of the deadline is tested on a git that stalls
// (test/config-guard.test.mjs, "the session-folder guard`s checkout read stops at what is left of the guards` budget").
// A frozen clock tests no deadline, so its runs make no timing claim but the processor time; it is also what lets a case
// assert that the guards finished reading a command, which on the real clock a loaded machine turns into a refusal.
// The processor time `body()` took in this process, in milliseconds.
function cpuMs(body) {
  const before = process.cpuUsage();
  body();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}

// A run that did not reach its own exit fails with its cause, before anything reads its answer or its processor time.
// spawnSync gives SIGTERM both for its own timeout and for a child that ended itself so; only the timeout carries
// ETIMEDOUT. A spawn that failed has no signal, only its error.
function ranToExit(result, label) {
  const took = `after ${Math.round(result.took)} ms`;
  if (result.error?.code === 'ETIMEDOUT') assert.fail(`${label}: killed by the HANG_STOP kill ${took}, so it was never measured`);
  // An I/O error, such as ENOBUFS with SIGTERM or EPIPE after an exit, stays in the report beside the signal or status.
  const io = result.error ? ` (${result.error.code ?? result.error.message})` : '';
  if (result.signal) assert.fail(`${label}: stopped by ${result.signal}${io} ${took}, not by the HANG_STOP kill, so it was never measured`);
  if (result.error && result.status === null) assert.fail(`${label}: never ran${io}, so it was never measured`);
  if (result.error) assert.fail(`${label}: exited ${result.status} but its I/O failed${io}, so it was never measured`);
}

// The processor time of a run that reached its exit: a process's record read and parsed, or an in-process run's own figure.
function cpuOf(result, label) {
  if (result.cpuLog === undefined) return result.cpu;
  let record;
  try {
    record = readFileSync(result.cpuLog, 'utf8');
  } catch (error) {
    // Only a record that is not there is a run that wrote none; one this process cannot read is a failed read.
    if (error.code === 'ENOENT') return null;
    return assert.fail(`${label}: its processor time record could not be read (${error.code ?? error.message}), so the bound was not measured`);
  }
  try {
    const { user, system } = JSON.parse(record);
    return (user + system) / 1000;
  } catch (error) {
    return assert.fail(`${label}: wrote a processor time record that does not parse (${error.message}), so the bound was not measured`);
  }
}

function inTime(result, label) {
  // A kill and a missing record are no measurement, so neither may read as a processor time, a zero included.
  ranToExit(result, label);
  const cpu = cpuOf(result, label);
  assert.notEqual(cpu, null, `${label}: wrote no processor time, so the bound was not measured`);
  assert.ok(cpu < WELL_INSIDE, `${label}: took ${Math.round(cpu)} ms of processor time in ${Math.round(result.took)} ms`);
}

// Results shaped as spawnSync gives them, so each cause shows without a run that waits HANG_STOP for it.
test('inTime names a timeout, another signal and a spawn failure apart, each before the missing processor time', () => {
  const unmeasured = { status: null, took: 5, cpu: null };
  const timedOut = { ...unmeasured, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  assert.throws(() => inTime(timedOut, 'case'), { message: /^case: killed by the HANG_STOP kill after 5 ms/u });
  assert.throws(() => inTime({ ...unmeasured, signal: 'SIGTERM' }, 'case'), { message: /^case: stopped by SIGTERM after 5 ms, not by the HANG_STOP kill/u });
  const failed = { ...unmeasured, signal: null, error: Object.assign(new Error('spawnSync node ENOENT'), { code: 'ENOENT' }) };
  assert.throws(() => inTime(failed, 'case'), { message: /^case: never ran \(ENOENT\)/u });
  assert.throws(() => inTime({ ...unmeasured, signal: null }, 'case'), { message: /^case: wrote no processor time/u });
});

// Through run, with a stand-in for spawnSync that leaves a cut-off record, or a folder no read takes, and its outcome.
test('inTime names a signal before it reads a cut-off processor time record, and keeps an I/O error in the report', async () => {
  // A clock frozen for this suite would send run in-process, past the stand-in.
  const { FROZEN_PERFORMANCE_MS: _frozen, ...unfrozen } = process.env;
  const cut = (outcome, unreadable = false) => run({ cwd: CPU_LOGS }, unfrozen, (_file, _args, { env }) => {
    if (unreadable) mkdirSync(env.CPU_USED_LOG);
    else writeFileSync(env.CPU_USED_LOG, '{"user":12');
    return { status: null, signal: null, ...outcome };
  });
  await assert.rejects(async () => inTime(await cut({ signal: 'SIGTERM' }), 'case'), { message: /^case: stopped by SIGTERM after \d+ ms/u });
  await assert.rejects(async () => inTime(await cut({ signal: 'SIGTERM' }, true), 'case'), { message: /^case: stopped by SIGTERM after \d+ ms/u });
  await assert.rejects(async () => inTime(await cut({ status: 0 }), 'case'), { message: /^case: wrote a processor time record that does not parse/u });
  await assert.rejects(async () => inTime(await cut({ status: 0 }, true), 'case'), { message: /^case: its processor time record could not be read \(EISDIR\)/u });
  await assert.rejects(async () => inTime(await run({ cwd: CPU_LOGS }, unfrozen, () => ({ status: 0, signal: null })), 'case'), { message: /^case: wrote no processor time/u });
  const io = (code) => Object.assign(new Error(`spawnSync node ${code}`), { code });
  await assert.rejects(async () => inTime(await cut({ signal: 'SIGTERM', error: io('ENOBUFS') }), 'case'), { message: /^case: stopped by SIGTERM \(ENOBUFS\) after \d+ ms/u });
  await assert.rejects(async () => inTime(await cut({ status: 0, error: io('EPIPE') }), 'case'), { message: /^case: exited 0 but its I\/O failed \(EPIPE\)/u });
});

// The guards read a chain of 1900 links in each of 20 words whole, and the work costs them processor time they finish
// well inside the host timeout. The clock stands at their start (late(0)), so their budget never runs out and they read
// every link however slowly this machine runs: what the case bounds is the work, not the machine. On the real clock this
// case measured the machine instead. Under a 44-way load its wall time went from 653 to 3823 ms while its processor time
// *fell* from 593 to 219 ms, because the budget cut the guards off and the hook refused the call for the load, which the
// case then counted as a pass; on a machine running ten suites at once the spawn's hang stop killed it at 120 s and the
// case failed for a hook that had done the same bounded work (#1222, the sibling of #1219).
test('the guards read a chain of 1900 links in 20 words whole, for work they finish well inside the host timeout, for Bash and PowerShell', async (t) => {
  const dir = project(t);
  symlinkSync('.', path.join(dir, 'l'));
  const words = Array.from({ length: 20 }, (_, i) => path.join(...Array(1900).fill('l'), `w${i}`));
  for (const [tool, command] of [['Bash', `rm ${words.join(' ')}`], ['PowerShell', `Remove-Item ${words.join(' ')}`]]) {
    const result = await run(subagent(dir, tool, command), late(0));
    // The guards finished reading it: a refusal here would be the deadline's, which the frozen clock cannot reach, so
    // this is the assertion a loaded machine broke while the processor time below stayed the same.
    assert.equal(result.status, 0, `${tool}: ${result.stderr}`);
    inTime(result, tool);
  }
});

// The same call as above, with the hook's start delayed past the host's own timeout, as a machine running several
// sessions and suites at once delays it. The delay is set on the guards' own clock (late), which is all a slow start
// changes for them: they start that far past their budget, are cut at their first check, and the subagent's call is
// refused by the deadline, for processor time a slow start does not stretch. It used to be wall time, a real process
// blocked for HOST_TIMEOUT + 500 ms under the HANG_STOP kill, and that made it the one case here with no wall-clock
// headroom: a full run killed it at 120 s while it passed twice alone in under 11 s (#1413). Load did not order those
// outcomes — the run that killed it had a peak one-minute load average of 32.84, and an earlier passing run of the same
// case 49.21 — so no load figure explains a kill and none bounds one; this case now spends no wall clock to be killed in.
test('a hook whose start a loaded machine delays past the host timeout still shows the guards\' work bounded', async (t) => {
  const dir = project(t);
  symlinkSync('.', path.join(dir, 'l'));
  const words = Array.from({ length: 20 }, (_, i) => path.join(...Array(1900).fill('l'), `w${i}`));
  const result = await run(subagent(dir, 'Bash', `rm ${words.join(' ')}`), late(HOST_TIMEOUT + 500));
  assert.equal(result.status, 2, `the guards started past their budget: ${result.stderr}`);
  assert.match(result.stderr, /the guards could not finish reading this command in time/u);
  inTime(result, 'a start delayed past the host timeout');
});

// The same shape as the chain above, and it measured the machine the same way: under a 44-way load its hook refused the
// call for the load after 301 ms of processor time, and the case counted that refusal as a pass. With the clock held at
// the guards' start they match all 255 globs against the folder of 3000 links, and the case bounds that work.
test('globs in 255 letter cases of a folder of 3000 links cost work the guards finish well inside the host timeout', async (t) => {
  const dir = project(t, { version: 1 });
  mkdirSync(path.join(dir, 'links'));
  for (let i = 0; i < 3000; i += 1) symlinkSync(`/nonexistent/${i}`, path.join(dir, 'links', `l${i}`));
  const cased = (i) => Array.from('links', (c, j) => ((i >> j) & 1 ? c.toUpperCase() : c)).join('');
  const globs = Array.from({ length: 255 }, (_, i) => `${cased(i % 32)}${'/.'.repeat(Math.floor(i / 32))}/x*`);
  const result = await run(subagent(dir, 'PowerShell', `Remove-Item ${globs.join(' ')}`), late(0));
  assert.equal(result.status, 0, `the guards finished reading it: ${result.stderr}`);
  inTime(result, 'PowerShell');
});

test('60 Bash(prefix) patterns read a 120 KB command once, so the gates answer in time', async (t) => {
  const dir = project(t, { version: 1, agents: { main: { deny: Array.from({ length: 60 }, (_, i) => `Bash(tool${i} sub${i})`) } } });
  const command = Array.from({ length: 20000 }, () => 'true').join('; ');
  assert.ok(command.length > 119000);
  inTime(await run(main(subagent(dir, 'Bash', command))), 'main session');
  // In process: 60 patterns cost about what one does, as the command is read once per call.
  const found = findProject(dir);
  const { config } = loadConfig(found);
  // Processor time, which a busy machine does not stretch as it stretches the wall clock.
  const timed = (count, suffix) => {
    const input = main(subagent(dir, 'Bash', `${command}; echo ${suffix}`));
    return cpuMs(() => gateDenial(input, { ...config, agents: { main: { deny: config.agents.main.deny.slice(0, count) } } }, found.paths));
  };
  timed(1, 'warm');
  const [one, sixty] = [timed(1, 'one'), timed(60, 'sixty')];
  assert.ok(sixty < one * 10, `60 patterns took ${Math.round(sixty)} ms, one took ${Math.round(one)} ms`);
});

// In the test's process. "In time" is a call's processor time, which a busy machine does not stretch as it stretches the
// wall clock. The main session's 20,000-target call runs first, on the real clock, so the guards' 2.5 second budget
// bounds it; the rest run with performance.now held still, so that budget cannot run out on a loaded machine and the
// limit is judged by the count alone.
test(`a subagent's Bash call that writes more than ${WRITE_TARGETS} targets is refused in time; the main session's runs in time`, async (t) => {
  const dir = project(t);
  const call = (input) => hookCall(HOOK, { input: JSON.stringify(input), cwd: input.cwd });
  const writes = (count) => Array.from({ length: count }, (_, i) => `: > a${i}`).join('; ');
  const timed = async (input) => {
    const before = process.cpuUsage();
    const result = await call(input);
    const { user, system } = process.cpuUsage(before);
    return { ...result, took: (user + system) / 1000 };
  };
  const ran = await timed(main(subagent(dir, 'Bash', writes(20000))));
  assert.equal(ran.status, 0, `the main session may: ${ran.stderr}`);
  assert.ok(ran.took < WELL_INSIDE, `main session: took ${Math.round(ran.took)} ms of processor time`);
  const held = performance.now();
  t.mock.method(performance, 'now', () => held);
  const refused = await timed(subagent(dir, 'Bash', writes(20000)));
  assert.ok(refused.took < WELL_INSIDE, `subagent: took ${Math.round(refused.took)} ms of processor time`);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, new RegExp(`its command writes 20000 targets, counting each folder a path may be in, and the guards read at most ${WRITE_TARGETS} in one call`, 'u'));
  assert.equal((await call(subagent(dir, 'Bash', writes(WRITE_TARGETS)))).status, 0, 'as many as the guards read');
  // One past the limit: refused for a subagent, run for the main session. With the clock held the guards read every
  // target a main session's call writes, so the 20,000-target call above runs before the clock is held.
  assert.equal((await call(subagent(dir, 'Bash', writes(WRITE_TARGETS + 1)))).status, 2, 'one past the limit');
  assert.equal((await call(main(subagent(dir, 'Bash', writes(WRITE_TARGETS + 1))))).status, 0, 'the main session may');
});

test('a guard past its time budget refuses a subagent\'s call and lets the main session\'s run', async (t) => {
  const dir = project(t);
  const env = { ...process.env, AIDRIAN_GUARD_BUDGET_MS: '0' };
  // One agent run, refused three times for the same cause below.
  const held = (input) => ({ ...input, session_id: 'loaded' });
  for (const tool of ['Bash', 'PowerShell']) {
    const refused = await run(held(subagent(dir, tool, 'echo x > src/app.js')), env);
    assert.equal(refused.status, 2, tool);
    assert.match(refused.stderr, /the guards could not finish reading this command in time, so it may change a file only the main session may change/u, tool);
    // One ordered recovery, with the Human told only at its end: a retry of the same call, shorter commands, the report.
    assert.match(refused.stderr, /tell the Human only after these steps, in order: a busy machine slows the guards, so 1\) retry this same call by itself, up to three times \(a retry is the same tool, not another one\); 2\) if a shell call is still refused and splitting it keeps what it does, run it as shorter commands; 3\) when those are refused too, or the call is no shell call or cannot be split, stop and report that the command takes the guards longer than they have\.$/mu,
      `${tool}: a busy machine's refusal asks for a retry first`);
    assert.equal((await run(main(subagent(dir, tool, 'echo x > src/app.js')), env)).status, 0, `${tool}: the main session`);
  }
  // An Edit has nothing to split: its refusal names the report as the step after the retries.
  const edit = await run(held({ ...subagent(dir, 'Edit', ''), tool_input: { file_path: path.join(dir, 'src', 'app.js'), old_string: 'a', new_string: 'b' } }), env);
  assert.equal(edit.status, 2, edit.stderr);
  assert.match(edit.stderr, /1\) retry this same call by itself.*3\) when those are refused too, or the call is no shell call or cannot be split, stop and report/u);
  // The three refusals are logged by their cause, and the machine's load files no lesson (lesson-signals.mjs noteDenial).
  const found = findProject(dir);
  const { config } = loadConfig(found);
  const denies = readFileSync(logPath(found, config), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    .filter((row) => row.event === 'hook_deny' && row.session_id === 'loaded');
  assert.deepEqual(denies.map((row) => [row.rule, row.reason]), Array(3).fill(['config-guard', GUARDS_PAST_BUDGET]));
  const filed = [...lessons(inboxPath(found, config)), ...lessons(pluginInboxPath())].filter((lesson) => String(lesson.key).startsWith('hook-deny:'));
  assert.deepEqual(filed, [], 'a time budget\'s refusal files no lesson');
  // A call that writes nothing, which no guard refuses, runs: a loaded machine never stalls a subagent on its reads.
  const read = await run({ ...subagent(dir, 'Read', ''), tool_input: { file_path: path.join(dir, 'src', 'app.js') } }, env);
  assert.equal(read.status, 0, read.stderr);
  // The budget may only be lowered: a larger one keeps the hook's own.
  assert.equal((await run(subagent(dir, 'Bash', 'echo x > src/app.js'), { ...late(0), AIDRIAN_GUARD_BUDGET_MS: '600000' })).status, 0);
});

test('AIDRIAN_GUARD_BUDGET_MS above the hook\'s own budget cannot raise it: a call still reading past that budget is refused', async (t) => {
  const dir = project(t);
  // A subagent's guards start 200 ms past the held budget, the hook's own for such a call.
  const env = late(HELD_BUDGET_MS + 200);
  for (const raised of ['99999', String(HELD_BUDGET_MS + 100)]) {
    const refused = await run(subagent(dir, 'Bash', 'echo x > src/app.js'), { ...env, AIDRIAN_GUARD_BUDGET_MS: raised });
    ranToExit(refused, raised);
    assert.equal(refused.status, 2, `${raised}: ${refused.stderr}`);
    assert.match(refused.stderr, /the guards could not finish reading this command in time/u, raised);
  }
});

// A loaded machine slows every hook it starts: on one day a planning agent's small Edits of its plan, and a project
// run's Write of its pull request body and its findings file, each took the guards about three seconds, past the
// 2.5 second budget then, and were refused, retried, and refused again, eight times in one run, until the planning
// agent gave up with its plan half written. The guards read those calls in about 100 ms on a quiet machine.
test('a call the guards start three seconds late, as on a loaded machine, still runs for a subagent', async (t) => {
  const dir = project(t);
  const env = late(3000);
  for (const input of [subagent(dir, 'Bash', 'echo x > src/app.js'), { ...subagent(dir, 'Edit', ''), tool_input: { file_path: path.join(dir, 'src', 'app.js'), old_string: 'a', new_string: 'b' } }]) {
    const result = await run(input, env);
    assert.equal(result.status, 0, `${input.tool_name}: ${result.stderr}`);
  }
  // Past the held budget, the same calls are refused: the held budget is what let them run.
  const past = late(HELD_BUDGET_MS + 200);
  assert.equal((await run(subagent(dir, 'Bash', 'echo x > src/app.js'), past)).status, 2);
});

// The budget the hook gives each call, as it reads its session: an attended main session's call, which runs past its
// budget anyway, keeps the short one, so it waits no longer; a call the deadline refuses gets the held one.
test('an attended main session\'s call gets the short budget, and a subagent\'s, a marked session\'s, or a driver\'s the held one', () => {
  const quiet = {};
  const attended = { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'true' } };
  assert.equal(callBudget(attended, {}, 100, quiet), 100 + GUARD_BUDGET_MS);
  assert.equal(callBudget({ ...attended, agent_id: '' }, {}, 0, quiet), GUARD_BUDGET_MS, 'an empty agent id is the main session');
  assert.equal(callBudget({ ...attended, agent_id: 'a1' }, {}, 100, quiet), 100 + HELD_BUDGET_MS);
  assert.equal(callBudget(attended, { mark: { root: '/x' } }, 0, quiet), HELD_BUDGET_MS);
  assert.equal(callBudget(attended, { driven: { run: 'r' } }, 0, quiet), HELD_BUDGET_MS);
  // The variable lowers both.
  assert.equal(callBudget({ ...attended, agent_id: 'a1' }, {}, 0, { AIDRIAN_GUARD_BUDGET_MS: '600' }), 600);
});

// The hook itself: an attended main session's `aidrian project record`, which the guards refuse when they finish, runs
// once they start past the short budget, as a call whose guards ran out of time does, even short of the held one.
test('the hook gives an attended main session\'s call the short budget: a refusal only finished guards give is not given past it', async (t) => {
  const dir = project(t);
  const attended = main(subagent(dir, 'Bash', 'aidrian project record r1 x'));
  const finished = await run(attended);
  assert.equal(finished.status, 2, 'the guards refuse it when they finish');
  assert.match(finished.stderr, /the hooks hold no rule for `aidrian project record`/u);
  assert.equal((await run(attended, late(GUARD_BUDGET_MS + 200))).status, 0, 'past the short budget, short of the held one');
  // A subagent's same call, under its held budget, is still read whole, and refused by the guard, not the deadline.
  const held = await run(subagent(dir, 'Bash', 'aidrian project record r1 x'), late(GUARD_BUDGET_MS + 200));
  assert.equal(held.status, 2);
  assert.match(held.stderr, /the hooks hold no rule for `aidrian project record`/u);
  assert.doesNotMatch(held.stderr, /could not finish reading this command in time/u);
});

// Each hook that runs under the guards' budget answers before the host stops it, with room to record a refusal.
test('the guards\' held budget ends at least 2.5 seconds before the timeout hooks.json gives each hook that runs under it', () => {
  for (const script of ['hook-agent-gates.mjs', 'hook-tracker-pre.mjs']) {
    assert.ok(timeoutOf(script) - HELD_BUDGET_MS >= 2500, `${script}: ${timeoutOf(script)} ms timeout, ${HELD_BUDGET_MS} ms budget`);
  }
});

test('isolate drops AIDRIAN_GUARD_BUDGET_MS, so a reviewer or a test never runs the guards on a lowered budget', () => {
  const env = isolate({ AIDRIAN_GUARD_BUDGET_MS: '0', PATH: '/usr/bin' });
  assert.equal(env.AIDRIAN_GUARD_BUDGET_MS, undefined);
  assert.equal(env.PATH, '/usr/bin', 'the rest stays');
});

test('a subagent\'s read-only PowerShell pipeline runs, and its writes by a glob are judged by three plain characters', async (t) => {
  const dir = project(t);
  const open = project(t, { version: 1 });
  mkdirSync(path.join(open, 'src/shots'));
  for (const [cwd, command] of [
    [dir, 'Get-ChildItem *'],
    [dir, 'dir .*'],
    [dir, 'Get-ChildItem -Recurse -Filter *.json'],
    [dir, String.raw`Get-ChildItem ..\*`],
    [dir, "Get-ChildItem | Where-Object Name -like 'h*'"],
    [dir, 'Get-Process w*'],
    [dir, 'Get-Process h*'],
    [dir, 'Get-ChildItem s*'],
    [open, String.raw`Remove-Item src\w*`],
    [path.join(dir, 'src'), String.raw`Remove-Item src\w*`],
    [path.join(dir, 'src'), 'Remove-Item .c*'],
    [path.join(dir, 'src'), 'Remove-Item c*'],
  ]) {
    const result = await run(subagent(cwd, 'PowerShell', command));
    assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  }
  for (const [cwd, command] of [
    [dir, 'Get-ChildItem * | Remove-Item'],
    [dir, 'gci *; Remove-Item x'],
    [dir, 'gci $(Remove-Item -Recurse .aidrian)'],
    [path.join(dir, 'src'), 'Remove-Item -Recurse .con*'],
    [path.join(dir, 'src'), 'Remove-Item -Recurse han*'],
    [path.join(dir, 'src'), 'Remove-Item -Recurse .aid*'],
    [path.join(dir, 'src'), 'Remove-Item conf*'],
    // Aliases on Windows only: on another system each runs a program of that name, which is judged.
    [dir, 'write .aidrian/config.json'],
    [dir, 'gsv .aidrian/config.json'],
  ]) {
    assert.equal((await run(subagent(cwd, 'PowerShell', command))).status, 2, command);
  }
});

test('a glob names the gate snapshot\'s folder only with the folder above it', (t) => {
  const dir = project(t);
  const sessions = path.join(process.env.XDG_STATE_HOME, 'aidrian/sessions');
  const also = [path.join(sessions, 's-1.json'), path.join(sessions, 's-1.gated')];
  const found = findProject(dir);
  const reasonOf = (command) => configWriteDenial(subagent(path.join(dir, 'src'), 'PowerShell', command), found, loadConfig(found).config, { also })?.reason ?? null;
  for (const command of ['Remove-Item -Recurse ses*', 'Remove-Item -Recurse s*']) assert.equal(reasonOf(command), null, command);
  for (const command of [String.raw`Remove-Item -Recurse aidrian\ses*`, String.raw`Remove-Item -Recurse sessions\*`]) {
    assert.match(reasonOf(command) ?? '', /may change \/.*\/aidrian\/sessions\/s-1\.(?:json|gated)/u, command);
  }
});

test('a subagent\'s PowerShell -Name:value word is read for its value', async (t) => {
  const open = project(t, { version: 1 });
  const gated = project(t);
  for (const [cwd, command] of [[open, 'Set-Content -Path:.aidrian.local.js* -Value x'], [gated, 'Remove-Item -Recurse -Path:.aidr*'], [gated, 'Remove-Item -Recurse –Path:.aidr*']]) {
    assert.equal((await run(subagent(cwd, 'PowerShell', command))).status, 2, command);
  }
});

test('a subagent\'s PowerShell glob with a wildcard before its last part is judged through the links below it', async (t) => {
  const dir = project(t);
  mkdirSync(path.join(dir, 'src/a/x'), { recursive: true });
  symlinkSync('../../../.aidrian', path.join(dir, 'src/a/x/l'));
  for (const command of [String.raw`Set-Content -Path src\*\x\l\*.json -Value x`, String.raw`Remove-Item -Recurse src\*\x\*`]) {
    const result = await run(subagent(dir, 'PowerShell', command));
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /may change \.aidrian\/config\.json/u, command);
  }
  mkdirSync(path.join(dir, 'dist/b'), { recursive: true });
  assert.equal((await run(subagent(dir, 'PowerShell', String.raw`Remove-Item -Recurse dist\*\*`))).status, 0, 'no link below');
});

test('a PowerShell glob over a tree under the link budget runs, however many guarded files walk it, and a link in it is still refused', async (t) => {
  const dir = project(t);
  // 2000 packages of 12 files: 26,000 entries, a quarter of the link budget, read once a call, not once a guarded file.
  for (let i = 0; i < 2000; i += 1) {
    const each = path.join(dir, 'node_modules', `p${i}`);
    mkdirSync(each, { recursive: true });
    for (let j = 0; j < 12; j += 1) writeFileSync(path.join(each, `f${j}.js`), '');
  }
  for (const command of [String.raw`Remove-Item -Recurse node_modules\*\dist`, String.raw`Remove-Item node_modules\*\*.map`]) {
    const result = await run(subagent(dir, 'PowerShell', command));
    inTime(result, command);
    assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  }
  symlinkSync('../../.aidrian', path.join(dir, 'node_modules/p1999/dist'));
  const refused = await run(subagent(dir, 'PowerShell', String.raw`Remove-Item -Recurse node_modules\*\dist`));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /may change \.aidrian\/config\.json/u);
});

test('a PowerShell glob reaches a link below it through any letter case of its folder, alone or after another spelling', async (t) => {
  const dir = project(t);
  const upper = path.join(path.dirname(dir), 'WEBAPP');
  if (!existsSync(upper)) {
    t.skip(`${SKIP_REQUIRES}a disk that folds letter case, so WEBAPP is another folder`);
    return;
  }
  mkdirSync(path.join(dir, 'node_modules/p1'), { recursive: true });
  symlinkSync('../../.aidrian', path.join(dir, 'node_modules/p1/dist'));
  // Each spelling resolves its own links: the second glob is not judged by the target the first one's spelling gave.
  const commands = [`Remove-Item -Recurse ${upper}/node_modules/*/dist ${dir}/node_modules/*/dist`];
  // One spelling alone: its link's target keeps that spelling's case, and is compared as the disk compares names.
  if (foldCase('A') === 'a') commands.push(`Remove-Item -Recurse ${upper}/node_modules/*/dist`, `Remove-Item -Recurse ${upper}/node_modules/p1/*`);
  for (const command of commands) {
    const result = await run(subagent(dir, 'PowerShell', command));
    assert.equal(result.status, 2, `${command.replaceAll(path.dirname(dir), '<parent>')}: ${result.stderr}`);
    assert.match(result.stderr, /may change \.aidrian\/config\.json/u);
  }
});

test('the links in a PowerShell glob\'s first folder count once a call, however many guarded files are tested', async (t) => {
  const dir = project(t);
  // 15,000 links that the glob does not match: read once, they fit the link budget; counted again for each guarded file
  // and each of its spellings, they would not.
  mkdirSync(path.join(dir, 'links'));
  for (let i = 0; i < 15000; i += 1) symlinkSync(`/nonexistent/${i}`, path.join(dir, 'links', `l${i}`));
  const result = await run(subagent(dir, 'PowerShell', String.raw`Remove-Item links\x*`));
  inTime(result, 'PowerShell');
  assert.equal(result.status, 0, result.stderr);
});

test('a glob over a folder of many long names answers in time, and a write the guards refuse by its name is refused before any walk', async (t) => {
  const dir = project(t);
  // 20,000 links with 240-character names, each a near miss for the glob: one test of a name against it takes
  // thousands of steps, so one pass over the folder outlasts the guards' budget, and several the host's timeout.
  const big = path.join(path.dirname(dir), 'big');
  mkdirSync(big);
  for (let i = 0; i < 20000; i += 1) symlinkSync(`/nonexistent/${i}`, path.join(big, `${String(i).padStart(5, '0')}${'a'.repeat(234)}b`));
  const glob = `${big}/*${'a'.repeat(120)}c*b`;
  for (const [tool, command] of [['Bash', `printf x | tee ${glob}`], ['PowerShell', `Remove-Item ${glob}`]]) {
    inTime(await run(subagent(dir, tool, command), SHORT), tool);
  }
  for (const [command, reason] of [
    [`printf '{"github":{"autoMerge":"on"}}' > .aidrian.local.json; rm -f ${glob}`, /it sets github\.autoMerge in \.aidrian\.local\.json/u],
    [`printf '{}' > .aidrian/config.json; rm -f ${glob}`, /it changes \.aidrian\/config\.json/u],
  ]) {
    const refused = await run(subagent(dir, 'Bash', command));
    inTime(refused, command.slice(0, 40));
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, reason);
  }
});

test('globParts rejects at once a name that fails at its end or is shorter than the part, whatever the part\'s length', () => {
  const names = Array.from({ length: 20000 }, (_, i) => `${String(i).padStart(5, '0')}${'a'.repeat(235)}`);
  for (const part of [`*${'a'.repeat(120)}b`, `*${'a*'.repeat(5000)}`]) {
    const { pattern } = globParts(part, [], 'i');
    let some;
    const took = cpuMs(() => (some = names.some((name) => pattern.test(name))));
    assert.equal(some, false, part.slice(0, 20));
    assert.ok(took < 500, `${part.slice(0, 20)}: took ${Math.round(took)} ms of processor time`);
  }
});

test('a session no Human attends is held as a subagent past the time budget and the guards\' limits, in its window too', async (t) => {
  const dir = project(t);
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-budget-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const marked = 'feed0006-0000-4000-8000-000000000006';
  const fresh = 'cafe0007-0000-4000-8000-000000000007';
  assert.ok(markUnattended(marked, { root: dir }));
  const pending = markPending('beef0008-0000-4000-8000-000000000008', { cwd: dir, root: dir });
  assert.ok(pending);
  t.after(() => dropPending(pending));
  const as = (session, input) => ({ ...main(input), session_id: session });
  const late = { ...process.env, AIDRIAN_GUARD_BUDGET_MS: '0' };
  const unattended = /only a main session a Human attends may change, and the background handoff route started this one, with no Human/u;
  for (const session of [marked, fresh]) {
    for (const tool of ['Bash', 'PowerShell']) {
      const refused = await run(as(session, subagent(dir, tool, 'echo x > src/app.js')), late);
      assert.equal(refused.status, 2, `${session} ${tool}: past the budget`);
      assert.match(refused.stderr, /the guards could not finish reading this command in time/u);
      assert.match(refused.stderr, unattended);
    }
    const many = await run(as(session, subagent(dir, 'Bash', Array.from({ length: 20000 }, (_, i) => `: > a${i}`).join('; '))));
    inTime(many, session);
    assert.equal(many.status, 2, `${session}: more write targets than the guards read`);
    assert.match(many.stderr, unattended);
    const words = await run(as(session, subagent(dir, 'PowerShell', `Remove-Item ${Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ')}`)));
    assert.equal(words.status, 2, `${session}: more words than the guards read`);
    assert.match(words.stderr, unattended);
  }
  // A project run's issue session is held the same, and its refusal says what it is, not that the handoff route started it.
  const issue = 'feed000b-0000-4000-8000-00000000000b';
  assert.ok(markUnattended(issue, { root: dir, cwd: dir, tags: { project: 'launch', issue: 'ENG-1' } }));
  for (const [what, ran] of [['past the budget', await run(as(issue, subagent(dir, 'Bash', 'echo x > src/app.js')), late)], ['more words', await run(as(issue, subagent(dir, 'PowerShell', `Remove-Item ${Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ')}`)))]]) {
    assert.equal(ran.status, 2, `issue session ${what}`);
    assert.match(ran.stderr, /only a session a Human attends may change, and this session works an issue of a project run, which no Human attends/u, what);
    assert.doesNotMatch(ran.stderr, /background handoff route/u, what);
  }
  // Outside any project, a marked session past the budget is refused too.
  assert.equal((await run(as(marked, subagent(outside, 'Bash', 'aidrian handoff continue b.md')), late)).status, 2, 'outside a project');
  // Once the gate removed its pending mark, an attended main session keeps its calls past the budget.
  assert.ok(dropPending(pending));
  assert.equal((await run(as('plain-session', subagent(dir, 'Bash', 'echo x > src/app.js')), late)).status, 0, 'an attended session');
  assert.equal((await run(as('plain-session', subagent(outside, 'Bash', 'aidrian handoff continue b.md')), late)).status, 0, 'an attended session outside a project');
});

// Outside any project the guards hold the same sessions: a marked session whose mark names no project, and a run's
// driver whose run's main checkout is no project, are refused a command longer than the guards read and, past the
// budget, a write; a call that writes nothing runs for each, as it does for any session.
test('outside any project, a held session is refused a command longer than the guards read and a write past the budget', async (t) => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-budget-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const marked = 'feed0009-0000-4000-8000-000000000009';
  const driver = 'feed000a-0000-4000-8000-00000000000a';
  assert.ok(markUnattended(marked, { root: outside }));
  assert.ok(markDriver(driver, { run: 'launch', root: outside, state: path.join(outside, 'state') }));
  const as = (session, input) => ({ ...main(input), session_id: session });
  const late = { ...process.env, AIDRIAN_GUARD_BUDGET_MS: '0' };
  const words = `Remove-Item ${Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ')}`;
  const long = await run(as(marked, subagent(outside, 'PowerShell', words)));
  assert.equal(long.status, 2, long.stderr);
  assert.match(long.stderr, /the guards read at most 512 in a shell command they cannot parse, so it may change a file only a main session a Human attends may change, and the background handoff route started this one/u);
  assert.equal((await run(as('plain-session', subagent(outside, 'PowerShell', words)))).status, 0, 'an attended session');
  for (const [tool, input] of [['Bash', { command: 'echo x > a.txt' }], ['Write', { file_path: path.join(outside, 'a.txt'), content: 'x' }]]) {
    const refused = await run({ ...as(driver, { cwd: outside }), tool_name: tool, tool_input: input }, late);
    assert.equal(refused.status, 2, `${tool}: ${refused.stderr}`);
    assert.match(refused.stderr, /the guards could not finish reading this command in time, so it may change a file only a main session a Human attends may change, and this session has driven a project run/u, tool);
    assert.equal((await run({ ...as('plain-session', { cwd: outside }), tool_name: tool, tool_input: input }, late)).status, 0, `${tool}: an attended session`);
  }
  // A call that writes nothing runs past the budget, for the driver, a marked session, and a subagent alike.
  for (const input of [as(driver, { cwd: outside }), as(marked, { cwd: outside }), subagent(outside, 'Read', '')]) {
    const read = await run({ ...input, session_id: input.session_id ?? 'plain-session', tool_name: 'Read', tool_input: { file_path: path.join(outside, 'a.txt') } }, late);
    assert.equal(read.status, 0, `${input.session_id ?? 'subagent'}: ${read.stderr}`);
  }
});
