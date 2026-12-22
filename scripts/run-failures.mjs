// What a run of scripts/run-tests.mjs says about its failures, in a few last lines that a `tail` keeps.
//
// The default export is a `node --test` reporter. It writes one JSON line a failing test, { file, at, source, kind }, and
// the runner's own output stays as it is. `formatSummary` turns those lines, and what the run judged itself, into the summary.
//
// An error's message is read for its cause and never written: it can hold a command's arguments, a tool's raw output, a
// secret, or a private path. Only a name, a code, a number, a line of the repository's own test source, and the fixed
// words of CAUSES get out.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_FILES = 10;
const MAX_PROBLEMS = 5;
const MAX_LINE = 160;
const MAX_BYTES = 4096;

// Why a failed command or file call failed, by the words git, the shell, or the system uses for it.
const CAUSES = [
  [/No space left on device|\bENOSPC\b/u, 'disk full'],
  [/Too many open files|\bE[MN]FILE\b/u, 'too many open files'],
  [/Resource temporarily unavailable|\bEAGAIN\b/u, 'no process or resource free'],
  [/Cannot allocate memory|\bENOMEM\b/u, 'out of memory'],
  [/\.lock'?: File exists/u, 'git lock held'],
  [/\bETIMEDOUT\b|timed out/iu, 'timed out'],
  [/dubious ownership/u, 'git refuses the folder`s owner'],
  [/Could not resolve host|unable to access/u, 'no network'],
  [/Permission denied|Operation not permitted|\bEACCES\b|\bEPERM\b/u, 'permission denied'],
  [/not a git repository|not appear to be a git repository|repository .* does not exist/u, 'no git repository'],
  [/No such file or directory|\bENOENT\b/u, 'no such file'],
];
const ENDINGS = { testTimeoutFailure: 'the test timed out', cancelledByParent: 'cancelled with its parent', testAborted: 'the test was aborted' };

const word = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);
const plain = (value) => value === null || ['number', 'boolean', 'undefined'].includes(typeof value);
const causeOf = (text) => CAUSES.find(([pattern]) => pattern.test(text))?.[1] ?? null;
const signalOf = (value) => word(value, /^SIG[A-Z0-9]{2,10}$/u);

// The class of a thrown value: its name and code, how the assertion compared when both sides are plain values, how a
// command it ran ended, and the cause its message names.
function classOf(error) {
  if (error === null || typeof error !== 'object') return 'a thrown value that is no Error';
  const name = word(error.name, /^\w{1,60}$/u) ?? 'Error';
  const code = word(error.code, /^[A-Z][A-Z0-9_]{1,60}$/u);
  const operator = word(error.operator, /^[\w=!]{1,30}$/u);
  const compared = operator && plain(error.actual) && plain(error.expected) ? `${operator}: got ${error.actual}, expected ${error.expected}` : operator;
  const ended = signalOf(error.signal) ?? (Number.isInteger(error.status) ? `the command exited ${error.status}` : null);
  const cause = causeOf(`${error.code} ${error.message}`);
  return [name, code === 'ERR_ASSERTION' ? null : code, compared, ended, cause && `(${cause})`].filter(Boolean).join(' ');
}

// The class of a failure with no thrown value: a timeout, or a file whose process ended badly, with the error class it
// printed on stderr.
function endingOf(error, printed) {
  if (Object.hasOwn(ENDINGS, error?.failureType)) return ENDINGS[error.failureType];
  const ended = signalOf(error?.signal) ?? (Number.isInteger(error?.exitCode) ? `the file exited ${error.exitCode}` : null);
  return ended ? `${ended}${printed ? ` after printing ${printed}` : ''}` : classOf(error?.cause);
}

// A file from the folder the run started in, or its name alone when it lies elsewhere.
function shown(file, root) {
  const relative = path.relative(root, file);
  return relative.startsWith('..') || path.isAbsolute(relative) ? path.basename(file) : relative;
}

// The path a stack names: a module's is a URL, which writes a space or a letter outside ASCII as its codes.
function framePath(url, file) {
  try {
    return url ? fileURLToPath(`${url}${file}`) : file;
  } catch {
    return file;
  }
}

// The first line of the project's own code in an error's stack, { file, line }, or null.
function frameOf(stack, root) {
  for (const [, url, named, line] of String(stack ?? '').matchAll(/^\s+at .*?(file:\/\/)?(\/[^\n]*?):(\d+):\d+\)?$/gmu)) {
    const file = framePath(url, named);
    if (file.startsWith(`${root}${path.sep}`) && !file.includes('/node_modules/')) return { file, line: Number(line) };
  }
  return null;
}

function sourceLine({ file, line }) {
  try {
    return readFileSync(file, 'utf8').split('\n')[line - 1]?.trim() ?? '';
  } catch {
    return '';
  }
}

// What the summary keeps of a `test:fail` event, or null for one that is no failure of its own: a todo test, and a parent
// whose subtest failed.
export function failureOf({ file, name, line, todo, details }, { root, printed = null }) {
  const error = details?.error;
  if ((todo !== undefined && todo !== false) || error?.failureType === 'subtestsFailed') return null;
  const thrown = error?.cause !== null && typeof error?.cause === 'object';
  const where = file ?? name ?? 'unknown';
  const frame = frameOf(thrown ? error.cause.stack : '', root) ?? (Number.isInteger(error?.exitCode) || !file ? null : { file, line });
  return {
    file: shown(where, root),
    at: frame && `${shown(frame.file, root)}:${frame.line}`,
    source: frame && frame.file.startsWith(`${root}${path.sep}`) ? sourceLine(frame) : '',
    kind: thrown ? classOf(error.cause) : endingOf(error, printed),
  };
}

export default async function* failures(events) {
  const root = process.cwd();
  const printed = new Map();
  for await (const { type, data } of events) {
    // The error class alone of what a file printed, such as `SyntaxError` or `Error ERR_MODULE_NOT_FOUND`.
    const named = type === 'test:stderr' ? /^(\w{0,40}Error)\b(?: \[(ERR_[A-Z_]{1,60})\])?/mu.exec(data.message) : null;
    // Node names the file here as the run was given it, and by its full path in a failure.
    if (named) printed.set(path.resolve(root, data.file), [named[1], named[2]].filter(Boolean).join(' '));
    const failure = type === 'test:fail' ? failureOf(data, { root, printed: printed.get(path.resolve(root, data.file ?? '')) }) : null;
    if (failure) yield `${JSON.stringify(failure)}\n`;
  }
}

// The runner's options that take the next word as their value.
const VALUE_OPTIONS = new Set(['--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-shard', '--test-timeout', '--import', '--require', '-r', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file']);

// The words of `args` node reads as its own options: the ones before the first file, or before `--`.
function optionsOf(args) {
  const end = args.findIndex((arg, i) => arg === '--' || (!arg.startsWith('-') && !VALUE_OPTIONS.has(args[i - 1])));
  return end === -1 ? args : args.slice(0, end);
}

// The arguments that add this reporter, writing to `file`, beside the ones in `args` and in `env`, the NODE_OPTIONS text,
// which keep their own output: node takes its default reporter away once any is named, reads NODE_OPTIONS first, and pairs
// each reporter with a destination in order.
export function reporterArgs(args, file, { tty, major, env = '' } = {}) {
  const count = (text, flag) => [...text.matchAll(new RegExp(`(?<![^\\s"])${flag}(?=[=\\s"]|$)`, 'gu'))].length;
  const lone = (text) => count(text, '--test-reporter') === 1 && count(text, '--test-reporter-destination') === 0;
  const named = optionsOf(args).join('\n');
  const stdout = '--test-reporter-destination=stdout';
  const own = [...(lone(env) ? [stdout] : []), `--test-reporter=${import.meta.url}`, `--test-reporter-destination=${file}`];
  if (count(env, '--test-reporter')) return own;
  if (!count(named, '--test-reporter')) return [...own, `--test-reporter=${tty || major >= 23 ? 'spec' : 'tap'}`, stdout];
  return lone(named) ? [...own, stdout] : own;
}

const clip = (text, max = MAX_LINE) => {
  const line = text.replace(/\p{C}+/gu, ' ');
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};
const some = (list, max, more) => (list.length > max ? [...list.slice(0, max), more(list.length - max)] : list);

// The lines for the failing files: the first failure of each, most failures first.
function failureLines(failed) {
  const files = new Map();
  for (const failure of failed) files.set(failure.file, { first: files.get(failure.file)?.first ?? failure, count: (files.get(failure.file)?.count ?? 0) + 1 });
  const entries = [...files].sort(([, a], [, b]) => b.count - a.count).map(([file, { first, count }]) => {
    const line = `${file}: ${count === 1 ? '1 failure' : `${count} failures, the first`}${first.at ? ` at ${first.at}` : ''}: ${first.kind}`;
    return first.source ? `${clip(line)}\n    ${clip(first.source, MAX_LINE - 4)}` : clip(line);
  });
  return some(entries, MAX_FILES, (more) => `and ${more} more failing test file(s)`);
}

// The run's last lines: what failed, then the exit status on a line of its own. `problems` are the run's own findings,
// such as a file over its budget; with the runner passed they count as one failure in the runner's own words, so a
// reader of the counts alone never takes the run for a pass. `status` is what the process exits with, whatever is held here.
export function formatSummary({ status, code, signal = null, ran = 0, failed = [], problems = [] }) {
  const passed = code === 0;
  const reason = passed
    ? (status === 0 ? (ran ? 'the tests and the child-process budget passed' : 'no test file ran') : 'the tests passed and the child-process budget check failed')
    : signal ? `${signal} ended the test runner` : 'the test runner failed';
  const lines = [...failureLines(failed), ...some(problems.map((line) => clip(line, 240)), MAX_PROBLEMS, (more) => `and ${more} more`)];
  if (!passed && !failed.length) lines.push('The test runner named no failing test: read its output above.');
  while (Buffer.byteLength(lines.join('\n')) > MAX_BYTES - 300) lines.splice(-1, 1);
  if (passed && status !== 0) lines.push('ℹ fail 1');
  return ['', 'Run summary:', ...lines, `Result: exit ${status}, ${reason}`, ''].join('\n');
}
