// What a run of scripts/run-tests.mjs says about its failures and the cases it skipped, in a few last lines that a
// `tail` keeps.
//
// The default export is a `node --test` reporter. It writes one JSON line a failing test, { file, at, source, kind },
// one a skipped case, { file, why, reason }, one last line of the test cases the run really ran, { cases }, and the
// runner's own output stays as it is. `formatSummary` turns those lines, and what the run judged itself, into the summary.
//
// The count exists because `--test-name-pattern` has no mode that fails on an empty selection: a pattern that matches
// no test leaves node running each test file and counting the file itself as one passing test, so the run exits 0 and
// reports `tests 1, pass 1` with no case in it (confirmed on node v24.21.0). The cases are read from the per-file
// `test:summary` counts, which node gives a file it ran in a process of its own, and `casesRan` reads them: a file that
// registered no case leaves no count, which is the zero it really ran, and only a run that turned isolation off has no
// file counts at all, where the root's own count is the cases. `nameFilters` says whether the run asked for a filter,
// and scripts/run-tests.mjs fails a run whose filter selected nothing.
//
// A skipped case is no pass. A case the run turned off, as AIDRIAN_SKIP_HOSTS=1 turns the host cases off, is a
// different fact from one whose host is not installed, and both differ from one this machine cannot run at all, so a
// skip reason carries the tag of its class, SKIP_OFF, SKIP_UNAVAILABLE, or SKIP_REQUIRES, and the summary counts the
// classes apart. An untagged skip counts as `other` and keeps no words, and so does a boolean one, such as
// `{ skip: process.platform !== 'darwin' }`: it carries no reason to read, so it takes no class and gets none invented
// for it. Write the prerequisite as a tagged string instead, and the summary names it.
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
// How much of a test-name filter a message carries: enough to recognize the words, never a whole pattern of its own.
const MAX_FILTER = 80;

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

// The tag a skip reason starts with, and what the summary calls its class.
export const SKIP_OFF = 'off: ';
export const SKIP_UNAVAILABLE = 'unavailable: ';
export const SKIP_REQUIRES = 'requires: ';
const SKIP_CLASSES = [[SKIP_OFF, 'off'], [SKIP_UNAVAILABLE, 'unavailable'], [SKIP_REQUIRES, 'requires']];
// The words a reason may carry out: a tag's own plain text, short, with no path separator of a private home in it.
const SKIP_REASON = /^[\w .,=()[\]-]{1,80}$/u;

// What the summary keeps of a skipped case, { file, why, reason }, or null for one that is no skip of its own: a case
// that ran, and a todo. An untagged reason, a boolean skip, which carries none, or a tagged one whose words are not a
// reason's own, keeps no text.
export function skipOf({ file, skip, todo }, { root }) {
  if (!skip || (todo !== undefined && todo !== null && todo !== false)) return null;
  const reason = typeof skip === 'string' ? skip : '';
  const found = SKIP_CLASSES.find(([tag]) => reason.startsWith(tag));
  const text = found ? reason.slice(found[0].length) : '';
  const kept = Boolean(found) && SKIP_REASON.test(text);
  return { file: shown(file ?? 'unknown', root), why: found ? found[1] : 'other', reason: kept ? text : '' };
}

// The test cases a `test:summary` event says ran, or null for an event that carries no count of them.
const casesOf = (data) => (Number.isInteger(data?.counts?.tests) ? data.counts.tests : null);

export default async function* failures(events) {
  const root = process.cwd();
  const printed = new Map();
  // Each file's own count, and the root's, kept apart: in a run with a file per process the root counts the files.
  const counted = { files: [], all: null };
  for await (const { type, data } of events) {
    const cases = type === 'test:summary' ? casesOf(data) : null;
    if (cases !== null && data.file) counted.files.push(cases);
    if (cases !== null && !data.file) counted.all = cases;
    const skipped = type === 'test:pass' ? skipOf(data, { root }) : null;
    if (skipped) yield `${JSON.stringify(skipped)}\n`;
    // The error class alone of what a file printed, such as `SyntaxError` or `Error ERR_MODULE_NOT_FOUND`.
    const named = type === 'test:stderr' ? /^(\w{0,40}Error)\b(?: \[(ERR_[A-Z_]{1,60})\])?/mu.exec(data.message) : null;
    // Node names the file here as the run was given it, and by its full path in a failure.
    if (named) printed.set(path.resolve(root, data.file), [named[1], named[2]].filter(Boolean).join(' '));
    const failure = type === 'test:fail' ? failureOf(data, { root, printed: printed.get(path.resolve(root, data.file ?? '')) }) : null;
    if (failure) yield `${JSON.stringify(failure)}\n`;
  }
  // Last, once every summary is in: the files' own counts, how many files left one, and the root's own count. What they
  // make of the cases is casesRan's, which the run tells whether its files had a process each.
  const cases = counted.files.reduce((total, own) => total + own, 0);
  if (counted.files.length || counted.all !== null) yield `${JSON.stringify({ cases, files: counted.files.length, all: counted.all })}\n`;
}

// The test cases a run really ran, from the counts the reporter wrote, or null where they say nothing of them. A file
// node ran in a process of its own leaves its own count, and the root counts those files rather than their cases, so the
// files' counts are the cases: a file that registered none, as one a change left without its test block does, leaves no
// count at all, and the zero that is left is the zero it ran. Only a run that turned process isolation off has no file
// count to read, and the root's own count is then the cases.
export function casesRan({ cases, files, all }, { isolated = true } = {}) {
  if (files) return cases;
  return isolated ? 0 : all;
}

// The arguments that add this reporter, writing to `file`, and the default one, which node takes away once any is named;
// none when a word of `args` or of `env`, the NODE_OPTIONS text, is a reporter option, in either spelling node takes.
// Node pairs reporters with destinations in order across both, so the run then keeps exactly what it asked for, and its
// summary names no failing file. No word that starts this way is another option's value: node refuses the run with
// `--test-name-pattern requires an argument`. After a file it is the test's own word, and the run only loses those lines.
export function reporterArgs(args, file, { tty, major, env = '' } = {}) {
  const words = optionWords(args, env);
  if (words.some((word) => /^--test[-_]reporter/u.test(word))) return [];
  return [`--test-reporter=${import.meta.url}`, `--test-reporter-destination=${file}`, `--test-reporter=${tty || major >= 23 ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout'];
}

// Every word a run was given, its arguments and then `env`, the NODE_OPTIONS text, which splits at spaces outside
// double quotes.
const optionWords = (args, env = '') => [...args, ...(env.match(/(?:[^\s"]|"(?:\\.|[^"\\])*")+/gu) ?? []).map((word) => word.replaceAll('"', ''))];

// Node's options that take the next word as their value, of the ones a test run is given.
const VALUE_OPTIONS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file',
  '--inspect-port', '--input-type', '--title', '--watch-path', '--test-reporter', '--test-reporter-destination', '--test-name-pattern',
  '--test-skip-pattern', '--test-concurrency', '--test-shard', '--test-timeout', '--test-isolation', '--experimental-test-isolation']);

// The words node's own option reader takes, each with the word after it: the arguments up to the first test file or
// `--`, since node reads every word after one as that file's own argument and no option of its own, and then every word
// of `env`, the NODE_OPTIONS text, which holds options alone. An option that takes the next word swallows it, so a value
// that looks like a file ends nothing.
function runnerOptions(args, env = '') {
  const own = [];
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    if (word === '--' || !word.startsWith('-')) break;
    own.push([word, args[at + 1]]);
    if (VALUE_OPTIONS.has(word)) at += 1;
  }
  const words = optionWords([], env);
  return [...own, ...words.map((word, at) => [word, words[at + 1]])];
}

// A word that names an option, whatever follows it: node takes `--test-name-pattern` in either spelling, with the
// pattern after `=` or as the next word, so what is matched is the name alone and the value is read off the word. A
// pattern of any length is a filter; only what a message carries of it is bounded.
const FILTER_OPTION = /^--test[-_]name[-_]pattern(?:=|$)/u;
const ISOLATION_OPTION = /^--(?:experimental-)?test[-_]isolation(?:=none)?$/u;

// The value a word carries after `=`, or the word after it.
const valueOf = ([word, next]) => {
  const at = word.indexOf('=');
  return at === -1 ? next : word.slice(at + 1);
};

// The test-name filters a run was given, each as the pattern's own text, short and with no control character in it, or
// the option's name where the pattern is a word this never sees, as the last word of NODE_OPTIONS is. None means the run
// asked for no filter, so every case its files hold ran and nothing had to select one.
export function nameFilters(args, env = '') {
  return runnerOptions(args, env).flatMap((given) => (FILTER_OPTION.test(given[0]) ? [clip(valueOf(given) ?? given[0], MAX_FILTER)] : []));
}

// Whether the run turned process isolation off, so node runs every file in one process and leaves no file count.
export function isolationOff(args, env = '') {
  return runnerOptions(args, env).some((given) => ISOLATION_OPTION.test(given[0]) && valueOf(given) === 'none');
}

// What a run whose `filters` selected no test case says, and what to do about it, or nothing when the filter selected a
// case or the run asked for none. `node --test` has no mode that fails on an empty selection: it runs every file the run
// names and counts each file itself as one passing test, so `--test-name-pattern zzz test/a.test.mjs` exits 0 and prints
// `tests 1, pass 1` with no case in it. A run that takes a fix away to watch its case fail then reads that as the case
// passing without the fix, and renaming or rewording the case empties the filter with no sign of it, so what such a run
// writes into a pull request or a lesson is a proof about nothing.
// `cases` is what the reporter counted, or null where nothing counted them, which is no count of zero and no pass
// either: the run says which read failed instead, and `counting` tells a run that replaced the counting reporter from
// one that installed it and read no count all the same.
// The filters' own words stay out of these lines: they are the run's arguments, and the summary that repeats them
// carries none of those (docs/contributing.md, Build and check). `filterGiven` names them on stderr instead.
export function emptyFilter(filters, cases, { counting = true } = {}) {
  if (!filters.length) return [];
  if (cases === null) {
    return [counting
      ? 'The test cases the name filter selected could not be counted: this run wrote no count of them, so an empty selection cannot be told from a real one. Run it again, or with no filter.'
      : 'The test cases the name filter selected could not be counted, because this run names its own test reporter, which is where the count comes from: run it without --test-reporter, or with no filter.'];
  }
  return cases === 0 ? [`The name filter selected no test case, so this run proves nothing about one: node counts each test file it ran as one passing test of its own. ${FILTER_WAY_OUT}`] : [];
}

const FILTER_WAY_OUT = 'Read the case name from the test file and filter on words it holds, or run the file with no filter (docs/test-practice.md, Keep the evidence of a run).';

// The filters a refused run was given, for the stderr lines above the summary, where its arguments may be read.
export const filterGiven = (filters) => `The name filter it was given: ${filters.map((filter) => `\`${filter}\``).join(', ')}.`;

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

// What the summary calls each class, and what it names beside the count: a class with reasons names them, and `other`,
// which keeps no words, names the files instead.
const SKIP_SHOWN = [['off', 'turned off', 'reason'], ['unavailable', 'host unavailable', 'reason'], ['requires', 'missing a prerequisite', 'reason'], ['other', 'for another reason', 'file']];
const MAX_SKIP_NAMES = 5;

// The counts of `list` by `key`, most first, each as `<name>` or `<name> ×<count>`.
function named(list, key) {
  const counts = list.reduce((all, item) => all.set(item[key], (all.get(item[key]) ?? 0) + 1), new Map());
  const entries = [...counts].filter(([name]) => name).sort(([, a], [, b]) => b - a);
  return some(entries.map(([name, count]) => clip(count === 1 ? name : `${name} ×${count}`, 80)), MAX_SKIP_NAMES, (more) => `and ${more} more`);
}

// The one line for the cases the run skipped, or none when it skipped nothing. A class the run never saw is never named,
// so the line reports an absence the run really has.
function skipLines(skipped) {
  const parts = SKIP_SHOWN.flatMap(([why, label, key]) => {
    const own = skipped.filter((skip) => skip.why === why);
    const names = own.length ? named(own, key) : [];
    return own.length ? [`${own.length} ${label}${names.length ? ` (${names.join('; ')})` : ''}`] : [];
  });
  return parts.length ? [clip(`Skipped: ${parts.join(', ')}`, 240)] : [];
}

// The run's last lines: what failed, then the exit status on a line of its own. `problems` are the run's own findings,
// such as a file over its budget or a name filter that selected no case; with the runner passed they count as one
// failure in the runner's own words, so a reader of the counts alone never takes the run for a pass. The lines above
// name which check found what, so the reason names no single one of them.
// `status` is what the process exits with, whatever is held here.
export function formatSummary({ status, code, signal = null, ran = 0, failed = [], problems = [], skipped = [] }) {
  const passed = code === 0;
  const reason = passed
    ? (status === 0 ? (ran ? 'the tests and the checks of the run passed' : 'no test file ran') : 'the tests passed and a check of the run failed')
    : signal ? `${signal} ended the test runner` : 'the test runner failed';
  const lines = [...failureLines(failed), ...some(problems.map((line) => clip(line, 240)), MAX_PROBLEMS, (more) => `and ${more} more`), ...skipLines(skipped)];
  if (!passed && !failed.length) lines.push('No failing test file is named here: read the test runner\'s own output.');
  while (Buffer.byteLength(lines.join('\n')) > MAX_BYTES - 300) lines.splice(-1, 1);
  if (passed && status !== 0) lines.push('ℹ fail 1');
  return ['', 'Run summary:', ...lines, `Result: exit ${status}, ${reason}`, ''].join('\n');
}
