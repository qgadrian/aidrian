#!/usr/bin/env node
// Runs `node --test --import ./scripts/test-state.mjs` with a local concurrency default and this script's arguments, then
// prints on stderr the ten test files that took the most time, each with its git calls and other child processes, and a
// line of totals summed over every file, so a change to the suite's time is measured the same way every run.
//
//   node scripts/run-tests.mjs [node --test arguments and files]
//
// The runner's output passes through. Each test file's preload (scripts/test-state.mjs) appends a start line as the file
// loads and its row as it exits to the file AIDRIAN_TEST_LOG names, in a temporary folder this script removes; when a signal
// ended the runner before its files, it removes it once no file that started still runs, or after ORPHAN_WAIT_MS. The exit
// status is the runner's, or 1 when a signal ended it or the budget below fails the run, even when the table or the
// cleanup fails. A file run alone, `node --test test/<name>.test.mjs`, still works, with no table.
//
// Budget: each test file that ran may start at most its budget of child processes, its git calls and its others
// together, as test/child-process-budget.json under the folder the run starts in sets it:
// { "default": 300, "files": { "<name>.test.mjs": <count> } }, a file with no entry held to the default, and every
// file to 300 when the budget file is missing. Its "other", of the same shape, caps the processes that are not git, which
// cost about fifteen times a git call each; without it they count toward the first budget alone. A run whose runner passed exits 1 when a file that ran is over its
// budget, naming each such file and the two ways out on stderr, or when the budget file cannot be read. It exits 1 too
// when a file that started left no row, naming the file, or when the log cannot be read, as when it was removed or
// replaced after a file started: a lost row is never a file within its budget. A run that selected no test file passes.
// With AIDRIAN_TEST_GIT=real, git answers every fixture call (quick-git.mjs), and no count is held to a budget.
//
// Name filter: a run given `--test-name-pattern`, in its arguments or NODE_OPTIONS, exits 1 when no test case ran at
// all, because node counts each file it ran as one passing test of its own and so answers `pass` about nothing
// (run-failures.mjs, emptyFilter). That is what makes `node scripts/run-tests.mjs --test-name-pattern '<words>'
// test/<file>.test.mjs` the form that proves a case fails without its fix: plain `node --test` cannot refuse.
//
// Summary: the last lines on stderr name each failing file's first failure, what the budget check found, the cases the
// run skipped, and the exit status (run-failures.mjs), so a run read through `tail` keeps why it failed and what it
// never ran. A skipped case is counted by its class: one the run turned off, such as a host case under
// AIDRIAN_SKIP_HOSTS=1, is told from one whose host is not installed.

import { spawn } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, loadavg, platform, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { pauseSync, pidRuns } from '../plugins/aidrian/lib/fs.mjs';
import { processState } from '../plugins/aidrian/lib/hosts/process-identity.mjs';
import { casesRan, emptyFilter, filterGiven, formatSummary, nameFilters, reporterArgs } from './run-failures.mjs';

const SETUP = pathToFileURL(path.join(import.meta.dirname, 'test-state.mjs')).href;
const SHOWN = 10;
const BUDGET_FILE = path.join('test', 'child-process-budget.json');
const DEFAULT_BUDGET = 300;
// How long the cleanup waits for test files still running once the runner ended: far above a file's exit, and short
// enough that a file stuck in a loop delays a run's end by no more than this.
const ORPHAN_WAIT_MS = 10_000;

// The JSON lines of a log's text, skipping a line a killed process left half written.
function parseLines(text) {
  return text.split('\n').flatMap((line) => {
    try {
      return line ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

// The lines the test files wrote to `log`, each file's start, { file, started: true, pid }, and its row, { file, ms, git, other }.
// `held` is the log this script created and kept open before any file started, so it still holds every start when the
// log, or its folder, was removed or replaced while the files ran. Then the rows at the log's path are not every file's,
// and this throws once a file had started; with no start, no file was selected, and there is no line. A log that cannot
// be read throws.
function readLog(log, held) {
  let text = '';
  let same = false;
  try {
    const fd = openSync(log, 'r');
    try {
      const [now, then] = [fstatSync(fd), fstatSync(held)];
      same = now.dev === then.dev && now.ino === then.ino;
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (same) return parseLines(text);
  const started = parseLines(readFileSync(held, 'utf8')).filter(isStart).length;
  if (started) throw new Error(`it was removed or replaced after ${started === 1 ? '1 test file' : `${started} test files`} started, so their rows cannot be judged: run them again`);
  return [];
}

// Waits until no test file that logged its start still runs, for at most `limit` milliseconds. A file outlives a
// runner a signal ended, and the row it appends as it exits is its last write to the log folder: removed before that
// write, the folder can be left behind with the row in it. A runner that ended by itself waited for its files already.
// Only a whole pid above 1 is probed, so a bad line never names this process's group or init; a zombie no parent reaped
// yet writes nothing more, so it counts as ended, and the table is read only while the signal-free probe finds the pid.
function awaitFiles(lines, limit = ORPHAN_WAIT_MS) {
  const pids = lines.filter(isStart).map((line) => line.pid).filter((pid) => Number.isInteger(pid) && pid > 1);
  const runs = (pid) => pidRuns(pid) && !processState(pid)?.zombie;
  for (const end = Date.now() + limit; pids.some(runs) && Date.now() < end;) pauseSync(20);
}

const seconds = (ms) => (ms / 1000).toFixed(1);

// The table: the slowest files first, then the totals over every file.
function formatTable(rows) {
  if (!rows.length) return '';
  const slowest = [...rows].sort((a, b) => b.ms - a.ms).slice(0, SHOWN);
  const lines = slowest.map((row) => `${seconds(row.ms).padStart(7)}  ${String(row.git).padStart(5)}  ${String(row.other).padStart(5)}  ${row.file}`);
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  const files = rows.length === 1 ? '1 test file' : `${rows.length} test files`;
  const totals = `Summed over ${files}: ${seconds(sum('ms'))} s, ${sum('git')} git calls, ${sum('other')} other child processes`;
  return [
    '',
    `The test files that took the most time, at most ${SHOWN}:`,
    `${'seconds'.padStart(7)}  ${'git'.padStart(5)}  ${'other'.padStart(5)}  file`,
    ...lines,
    totals,
    '',
  ].join('\n');
}

// The budget file's { default, files, other }, read from the folder the run starts in. Missing, every file has the default;
// unreadable or of the wrong shape, it throws.
function readBudget() {
  let text;
  try {
    text = readFileSync(BUDGET_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { default: DEFAULT_BUDGET, files: {} };
    throw error;
  }
  const budget = JSON.parse(text);
  const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const whole = (count) => Number.isInteger(count) && count >= 0;
  const holds = (part) => plain(part) && plain(part.files) && [part.default, ...Object.values(part.files)].every(whole);
  if (!holds(budget) || (budget.other !== undefined && !holds(budget.other))) {
    throw new Error('it is not { "default": <count>, "files": { "<name>.test.mjs": <count> } }, with an "other" of that shape or none');
  }
  return budget;
}

// A row the preload wrote: a file's name and its two counts. The table names any other line it cannot render.
const isRow = (row) => typeof row?.file === 'string' && Number.isInteger(row.git) && Number.isInteger(row.other);
const isStart = (line) => typeof line?.file === 'string' && line.started === true;

// The lines that name each file that started more times than it left a row, or none.
function rowsLost(lines) {
  const count = (keep) => lines.filter(keep).reduce((counts, line) => counts.set(line.file, (counts.get(line.file) ?? 0) + 1), new Map());
  const rows = count(isRow);
  return [...count(isStart)].flatMap(([file, starts]) => (starts > (rows.get(file) ?? 0) ? [`${file} left no row of its child processes in the test log, so its budget cannot be judged: run it again.`] : []));
}

// The lines that name each file over its budget, or none when every file is within it.
function overBudget(rows, budget) {
  return rows.filter(isRow).flatMap((row) => {
    const name = path.basename(row.file);
    const allowed = (part) => part.files[name] ?? part.default;
    const count = row.git + row.other;
    return [
      ...(count > allowed(budget) ? [`${row.file} started ${count} child processes (${row.git} git, ${row.other} other), over its budget of ${allowed(budget)} in ${BUDGET_FILE}.`] : []),
      ...(budget.other && row.other > allowed(budget.other) ? [`${row.file} started ${row.other} child processes other than git, over its "other" budget of ${allowed(budget.other)} in ${BUDGET_FILE}.`] : []),
    ];
  });
}

// What a file over its budget can do, on stderr after the lines that name it.

const WAYS_OUT = [
  "Run its commands and hooks in the test's process (docs/test-processes.md, Commands in the test's process, and docs/contributing.md, Hooks in the test's process),",
  `or add or raise its entry in ${BUDGET_FILE}, by the rule in docs/test-processes.md, Child-process budget, in the same pull request, and say why in the pull request's description.`,
];

const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-test-log-'));
const log = path.join(dir, 'files.jsonl');
// Created and held open before the runner starts: readLog reads the starts through it once the log's path is gone.
writeFileSync(log, '');
const held = openSync(log, 'r');
const report = path.join(dir, 'failures.jsonl');
const args = process.argv.slice(2);
// Limit contention per local invocation without raising Node's default or masking an invalid override.
if (!process.env.CI && availableParallelism() > 3 && !args.some((arg) => arg === '--test-concurrency' || arg.startsWith('--test-concurrency='))) {
  args.unshift('--test-concurrency=2');
}
const reporters = reporterArgs(args, report, { env: process.env.NODE_OPTIONS, tty: process.stdout.isTTY, major: Number(process.versions.node.split('.')[0]) });
// The name filters this run was given, read before it starts: with one, a run that ran no case at all has to say so.
// COUNTING is false for a run that named its own reporter in place of the one that counts the cases.
const FILTERS = nameFilters(args, process.env.NODE_OPTIONS ?? '');
const COUNTING = reporters.length > 0;
// Sample during the run: the final load alone can miss earlier contention.
let maxLoad = loadavg()[0];
const sampleLoad = () => { maxLoad = Math.max(maxLoad, loadavg()[0]); };
const loadTimer = setInterval(sampleLoad, 1000);
loadTimer.unref();
const runner = spawn(process.execPath, ['--test', '--import', SETUP, ...reporters, ...args], {
  stdio: 'inherit',
  env: { ...process.env, AIDRIAN_TEST_LOG: log },
});
// Ctrl-C reaches the runner too: this script waits for it to end, then cleans up.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => runner.kill(signal));
// The table and the cleanup are each best effort: the one that fails is named on stderr when stderr takes it, the other
// still runs, and the status stays the runner's whatever fails.
function attempt(what, step) {
  try {
    step();
  } catch (error) {
    try {
      process.stderr.write(`Could not ${what}: ${error.message}\n`);
    } catch {
      // Stderr is gone too: nothing is left to tell.
    }
  }
}

// What the run judges of itself, only when the runner passed: a name filter that selected no test case, a file over its
// budget, a file that left no row, a log that cannot be read, or a budget that cannot be read fails the run. Gives the
// problems the summary repeats, or none. The filter is judged first and in every exit: a run whose filter selected
// nothing proves nothing, whatever its processes cost.
function judge(lines, unreadable, { cases, why }) {
  const empty = emptyFilter(FILTERS, cases, { why });
  if (empty.length) attempt('name what the name filter selected', () => process.stderr.write(['', ...empty, filterGiven(FILTERS), ''].join('\n')));
  if (unreadable) {
    attempt('name the log it could not read', () => process.stderr.write(`Could not read the test log ${log}: ${unreadable.message}\n`));
    return [...empty, 'The test log could not be read, so no budget was judged.'];
  }
  const lost = rowsLost(lines);
  if (lost.length) attempt('name the files that left no row', () => process.stderr.write(`\n${lost.join('\n')}\n`));
  let over;
  try {
    const budget = readBudget();
    // The budget counts a run with quick fixture calls; with git answering them all, only a lost row is judged.
    over = process.env.AIDRIAN_TEST_GIT === 'real' ? [] : overBudget(lines, budget);
  } catch (error) {
    attempt('name the budget it could not read', () => process.stderr.write(`Could not read the child-process budget ${BUDGET_FILE}: ${error.message}\n`));
    return [...empty, ...lost, `The child-process budget ${BUDGET_FILE} could not be read.`];
  }
  if (over.length) attempt('name the files over their budget', () => process.stderr.write(['', ...over, ...WAYS_OUT, ''].join('\n')));
  return [...empty, ...lost, ...over];
}

// The failures, the skipped cases and the test cases the reporter counted, or none of them when it wrote no file.
// `cases` stays null then, which is no count of zero: the run named its own reporter, or it could not write.
function readReport() {
  let lines = [];
  try {
    lines = parseLines(readFileSync(report, 'utf8'));
  } catch {
    // The reporter wrote no file: the run named its own, or it could not write.
  }
  const named = lines.filter((line) => typeof line?.file === 'string');
  const counts = lines.findLast((line) => Number.isInteger(line?.cases) && Number.isInteger(line?.files));
  const cases = counts ? casesRan(counts) : null;
  return {
    failed: named.filter((line) => typeof line.kind === 'string'),
    skipped: named.filter((line) => typeof line.why === 'string'),
    cases,
    // Which read left no count, for the run to say rather than guess: no counting reporter, no count line, or no file
    // that left a count of its own.
    why: COUNTING ? (counts ? 'files' : 'unwritten') : 'reporter',
  };
}

runner.on('exit', (code, signal) => {
  clearInterval(loadTimer);
  sampleLoad();
  let status = code ?? 1;
  try {
    let lines = [];
    let unreadable = null;
    try {
      lines = readLog(log, held);
    } catch (error) {
      unreadable = error;
    }
    const rows = lines.filter((line) => !isStart(line));
    attempt('print the table of test files', () => process.stderr.write(formatTable(rows)));
    const { failed, skipped, ...counted } = readReport();
    const problems = status === 0 ? judge(lines, unreadable, counted) : [];
    if (problems.length) status = 1;
    attempt('close the test log', () => closeSync(held));
    // Only after a signal: pids wrap, so after a run that ended by itself a logged pid can name an unrelated process.
    if (signal) attempt('wait for the test files still running', () => awaitFiles(lines));
    attempt(`remove the test log folder ${dir}`, () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    // A pipe can take the text later, so the process ends once stderr took it, or can take nothing any more.
    process.stderr.on('error', () => {});
    const average = platform() === 'win32' ? '1-minute average unavailable on Windows' : `max observed 1-minute average ${maxLoad.toFixed(2)}`;
    const load = `Machine load: ${average}; available parallelism ${availableParallelism()}. Context, not a failure diagnosis.\n`;
    process.stderr.write(load + formatSummary({ status, code, signal, ran: rows.length, failed, problems, skipped }), () => process.exit(status));
  } catch {
    process.exit(status);
  }
});
