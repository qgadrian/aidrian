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

// The programs that run Node tests, in any checkout on this machine: the wait is machine-wide, since the load is.
// A row's first token is the program; every later token is an argument, which only says what the words of the command
// line are, never what it runs.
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

// Which test runner this row runs, by the program it runs, or null when it runs none. The answer is fixed text, and a
// row's own arguments go no further than this process: a test file path names someone's private checkout, and what one
// lane reports is read in another lane's transcript and its saved logs.
export function runnerOf(row) {
  const tokens = row.command.split(/\s+/u).filter(Boolean);
  const program = path.basename(tokens[0] ?? '');
  if (!RUNNERS.has(program)) return null;
  const args = tokens.slice(1);
  if (program === 'npm') return args.includes('test') ? 'npm test' : null;
  const flagged = args.some((token) => token === '--test' || token.startsWith('--test='));
  return flagged ? 'node --test' : null;
}

// Whether this row is a Node test run: `npm test …` or `node --test …`.
export function isTestRun(row) {
  return runnerOf(row) !== null;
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

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Milliseconds as the reader reads them, which is the one place a whole second is enough.
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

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

// The deadline and the sleep are milliseconds of the monotonic clock, which no clock change moves, and seconds are
// rounded for the reader alone: a whole-second deadline gave `--timeout 0.4` no wait at all and could cut a longer one
// short by most of a second. `now` and `wait` are that clock's seam, so a case reads the sleep it asked for rather than
// the wall time it happened to take.
export function handle(argv = process.argv.slice(2), { read = readProcesses, now = () => performance.now(), wait = sleep } = {}) {
  const { once, interval, timeout } = parseArgs(argv);
  const until = now() + timeout * 1000;
  for (;;) {
    const runs = testRuns(read());
    if (runs.length === 0) {
      process.stderr.write('Machine quiet: no node test run left. Start the run.\n');
      return 0;
    }
    process.stdout.write(`${runs.map((row) => `${row.pid} ${runnerOf(row)}`).join('\n')}\n`);
    const left = until - now();
    if (once || left <= 0) {
      process.stderr.write(`${runs.length} node test run(s) under way${once ? '' : `, still there after ${timeout}s`}: wait, or run on a loaded machine knowingly.\n`);
      return 1;
    }
    const nap = Math.min(interval * 1000, left);
    process.stderr.write(`${runs.length} node test run(s) under way; looking again in ${seconds(nap)}, giving up in ${seconds(left)}.\n`);
    wait(nap);
  }
}

// The status is set, never exited on: `process.exit` drops whatever stdout has queued, and a long list of runs through
// a pipe is exactly that. The streams drain and node ends of its own accord.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = handle();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
