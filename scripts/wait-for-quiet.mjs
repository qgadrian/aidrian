// `node scripts/wait-for-quiet.mjs`: waits until no Node test run is under way on this machine, for a session about to
// start a long run of its own. `--once` reports instead of waiting.
//
// It is a file run by path because a process-matching wait must not match itself. A waiter typed onto a command line,
// such as `pgrep -fl "npm test|node --test"`, carries the words it looks for in its own arguments, so two waiters count
// each other and neither ever reaches zero: a mutual deadlock, not a wait. Two lanes stood off for about an hour that way.
// Two things keep that from happening here. `ps` is spawned with no pattern at all, so nothing this script runs carries
// the words, and a row counts only when the program it runs is node or npm, so a shell or a `pgrep` that merely holds
// the words in its arguments is not a test run. This script's own row, `node .../wait-for-quiet.mjs`, runs node and
// carries no `--test`, so another waiter does not count it either.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The programs that run this repository's tests. A row's first token is the program; every later token is an argument,
// which only says what the words of the command line are, never what it runs.
const RUNNERS = new Set(['node', 'npm']);
const INTERVAL = 30;
const TIMEOUT = 1800;
// Enough for every process on a loaded machine; `ps` output of a few hundred rows is far below it.
const PS_BUFFER = 16 * 1024 * 1024;
// Every process, as pid and full command line, with no pattern among them: that is what keeps the words this script
// looks for off every command line it puts on the machine.
export const PS_ARGS = ['-A', '-ww', '-o', 'pid=,args='];

// One `ps` row, `  1234 npm test`, as its pid and the command line after it. Anything else, such as the header of a
// `ps` that ignored `=`, is no row.
export function parseRow(line) {
  const row = /^\s*(\d+)\s+(\S.*?)\s*$/u.exec(line);
  return row ? { pid: Number(row[1]), command: row[2] } : null;
}

// Whether this row is a Node test run: `npm test …` or `node --test …`, by the program it runs.
export function isTestRun(row) {
  const tokens = row.command.split(/\s+/u).filter(Boolean);
  const program = path.basename(tokens[0] ?? '');
  if (!RUNNERS.has(program)) return false;
  const args = tokens.slice(1);
  if (program === 'npm') return args.includes('test');
  return args.some((token) => token === '--test' || token.startsWith('--test='));
}

// The test runs in `ps` output, this process apart. The caller's own pid is left out so that a waiter cannot wait on
// itself however its arguments read.
export function testRuns(text, { selfPid = process.pid } = {}) {
  return text
    .split('\n')
    .map((line) => parseRow(line))
    .filter((row) => row !== null && row.pid !== selfPid && isTestRun(row));
}

// Every process on the machine, as pid and full command line. The match happens in this process, never in `ps`.
export function readProcesses() {
  const ran = spawnSync('ps', PS_ARGS, { encoding: 'utf8', maxBuffer: PS_BUFFER });
  const failed = ran.error?.message ?? (ran.status === 0 ? null : `exit ${ran.status}`);
  // A read that failed is never a quiet machine: say which read failed and let the caller refuse.
  if (failed !== null) throw new Error(`ps could not list this machine's processes: ${failed}`);
  return ran.stdout;
}

// What a run is waited on as. A full argument list can be long and can carry a private path, so the row is cut to the
// program and its first two arguments.
function describe(row) {
  const tokens = row.command.split(/\s+/u).filter(Boolean);
  const shown = tokens.slice(0, 3).join(' ');
  return `${row.pid} ${shown}${tokens.length > 3 ? ' …' : ''}`;
}

function sleep(seconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

function parseArgs(argv) {
  const number = (name, fallback) => {
    const at = argv.indexOf(name);
    if (at < 0) return fallback;
    const value = Number(argv[at + 1]);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} takes a number of seconds above zero`);
    return value;
  };
  return { once: argv.includes('--once'), interval: number('--interval', INTERVAL), timeout: number('--timeout', TIMEOUT) };
}

export function handle(argv = process.argv.slice(2)) {
  const { once, interval, timeout } = parseArgs(argv);
  const until = Date.now() + timeout * 1000;
  for (;;) {
    const runs = testRuns(readProcesses());
    if (runs.length === 0) {
      process.stderr.write('Machine quiet: no node test run of its own. Start the run.\n');
      return 0;
    }
    process.stdout.write(`${runs.map((row) => describe(row)).join('\n')}\n`);
    const left = Math.round((until - Date.now()) / 1000);
    if (once || left <= 0) {
      process.stderr.write(`${runs.length} node test run(s) under way${once ? '' : `, still there after ${timeout}s`}: wait, or run on a loaded machine knowingly.\n`);
      return 1;
    }
    process.stderr.write(`${runs.length} node test run(s) under way; looking again in ${interval}s, giving up in ${left}s.\n`);
    sleep(Math.min(interval, left));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(handle());
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
}
