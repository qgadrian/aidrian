// The check-run record (docs/hooks.md#check-runs): the test runs a session's shell calls finished, and what each showed.
// scripts/hook-bash-post.mjs appends one row a test command a call ran to its end, to `checks.jsonl` in the session folder
// (lib/session-folder.mjs); a run started in the background, moved there at its timeout, or stopped leaves no row there,
// since no hook sees it end. `aidrian test run -- <command>` and `aidrian test changed` append their own row as the
// command ends (lib/test-run.mjs), wherever the host runs them. The pull request body rule (lib/rules/github/pr-body.mjs)
// and the subagent stop hook read it back: a line of a report that says a test command passed needs a row of that
// command that passed (unsupportedClaims).
// The push-first rule (lib/rules/push-first.mjs) reads `isFullSuite` from here too.
//
// A row is `{ at, agentId, command, tree, trackedTree, status, pass, fail }`: `command` the test invocation's words with
// wrappers and redirects dropped (commandKey); `tree` the git tree of the folder's files as they are when the run ends,
// untracked files git does not ignore included, and `trackedTree` the same of the tracked files alone (workingTree), each
// null when git cannot say; and `status` `passed`, `failed`, or `unjudged`. A run whose folder the command does not tell,
// as `env -C "$W"` or a `cd` after `;`, has `folder: 'unknown'` too, which no other row has: its trees are null, never
// those of the session's own checkout, so it supports no claim held to a tree (unplaced). One aidrian ran itself while the
// folder's files changed has `filesChanged: true` and null trees too: it ran on no one tree.
// A known zero exit covers a run only under carriesStatus's whole-command proof, unless its owned counts show a failure.
// Otherwise the counts decide: positive passes and zero failures support a pass, failures show a failure,
// and missing counts leave the run unjudged. A known nonzero exit also leaves passing counts unjudged:
// another step on the line could have failed. A call whose output the host kept in a file,
// as Claude Code does with one too long for the payload, is read from the tail of that file (outputText).

import { createHash } from 'node:crypto';
import { closeSync, constants, copyFileSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { runGit } from './git.mjs';
import { SESSION_ID } from './handoff-markers.mjs';
import { closes, fencedLines, fenceOf, sectionLines, unfencedLines } from './markdown-sections.mjs';
import { appendSessionFile, readSessionTail, writeSessionFile } from './session-folder.mjs';
import { aidrianArgs, lexPipeline, lexSteps, lexSubstitutions, readInvocation, shellExecution, shellPlain, sourceOf, SUBSTITUTION_DEPTH_LIMIT, walkCommands } from './shell-lex.mjs';

// The record's name in the session folder (lib/session-folder.mjs APPENDED_FILES), and the most it grows: a write that
// would pass it keeps the newest rows within half of it.
export const CHECK_RUNS = 'checks.jsonl';
export const CHECK_RUNS_MAX_BYTES = 64 * 1024;
// A child row may carry turnId. Use the same bounded, opaque identifiers as session folders.
export const validTurnId = (id) => typeof id === 'string' && SESSION_ID.test(id);
// How much of a call's output is read, from its end, for the counts: of its text, or of the file the host kept it in.
const OUTPUT_TAIL = 64 * 1024;
const READ_FILE = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);
const COMMAND_MAX = 300;

// Programs that run a command given after them: `npx vitest`, `pnpm exec jest`, `python -m pytest`, `bundle exec rspec`.
const RUNNER_WRAPPERS = new Map([['npx', 0], ['bunx', 0], ['pnpx', 0], ['pnpm', 'exec'], ['yarn', 'exec'], ['bundle', 'exec'], ['python', '-m'], ['python3', '-m']]);
// Word lists that start a test run, after RUNNER_WRAPPERS are peeled.
const TEST_PREFIXES = [
  ['npm', 'test'], ['npm', 't'], ['npm', 'run', 'test'], ['pnpm', 'test'], ['pnpm', 'run', 'test'],
  ['yarn', 'test'], ['yarn', 'run', 'test'], ['bun', 'run', 'test'], ['vitest'], ['jest'], ['pytest'], ['go', 'test'],
  ['cargo', 'test'], ['mix', 'test'], ['rspec'], ['make', 'test'], ['make', 'check'], ['playwright', 'test'],
].map((words) => words.join(' '));

const CHANGES_DIRECTORY = new Set(['cd', 'pushd', 'popd']);
// A test file, as the review's quiet test patterns name one: `*.test.*`, `*.spec.*`, `*_test.*`, or one in a test
// folder; and a code file, by its extension. `aidrian test changed` and the untracked-file rule read both.
export const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__|spec)\/|\.(?:test|spec)\.[^/]+$|_test\.[^/]+$/u;
export const CODE_FILE = /\.(?:[cm]?[jt]sx?|json|py|go|rs|rb|ex|exs|php|java|kt|swift|cs)$/u;
// Programs that run no test suite, so a line of only these needs no config read (mayRunTests).
const NEVER_TESTS = new Set([
  'git', 'ls', 'cat', 'echo', 'printf', 'grep', 'egrep', 'rg', 'sed', 'awk', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr',
  'find', 'xargs', 'mkdir', 'rm', 'cp', 'mv', 'touch', 'chmod', 'ln', 'pwd', 'which', 'test', '[', 'true', 'false', 'sleep', 'date',
  'diff', 'jq', 'curl', 'tee', 'stat', 'file', 'basename', 'dirname', 'realpath', 'export', 'set', 'unset', 'source', '.', 'aidrian-knowledge',
  'cd', 'pushd', 'popd',
]);

// Whether `command` runs any program that could run tests, so a rule reads the project's config for it: false for a line
// of only NEVER_TESTS programs, `aidrian` commands other than `test changed`, and nothing.
export function mayRunTests(command, cwd = null) {
  try {
    return walkCommands(command, cwd).some(({ invocation }) => mayBeTestRun(invocation));
  } catch {
    return false;
  }
}

// gh's own commands, none a test runner. One missing here only costs the look for its project, as
// `extension` is, whose `exec` runs an extension.
const GH_COMMANDS = new Set(['agent-task', 'alias', 'api', 'attestation', 'auth', 'browse', 'cache', 'co', 'codespace', 'completion', 'config', 'copilot',
  'discussion', 'event', 'gist', 'gpg-key', 'help', 'image', 'issue', 'label', 'licenses', 'org', 'pr', 'preview', 'project', 'release', 'repo',
  'ruleset', 'run', 'search', 'secret', 'skill', 'ssh-key', 'status', 'variable', 'version', 'workflow']);

// The folders of the line's commands that may be a test run, each as walkCommands gives it. One of gh's own commands, which
// a line often holds beside a move into another checkout, is none; a gh extension may be a project's suite.
export const testFolders = (command, cwd) => walkCommands(command, cwd)
  .filter(({ invocation }) => mayBeTestRun(invocation) && !ghOwn(invocation)).map((entry) => entry.folder);
const ghOwn = ({ program, args }) => program === 'gh' && (!args[0] || args[0].text.startsWith('-') || GH_COMMANDS.has(args[0].text));

// Whether one `invocation` of a line could run tests (mayRunTests).
function mayBeTestRun(invocation) {
  if (invocation.dynamic) return false;
  const own = aidrianArgs(invocation);
  if (own) return own[0]?.text === 'test';
  return typeof invocation.program === 'string' && invocation.program !== '' && !NEVER_TESTS.has(invocation.program);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const startsWith = (key, prefix) => key === prefix || key.startsWith(`${prefix} `);

// A key past COMMAND_MAX keeps its head and a digest of the whole, so two runs of different long file lists stay two keys.
// Only the stored key is capped: a configured command is matched as a prefix of the whole command (isTestRun).
const capped = (key) => (key.length <= COMMAND_MAX ? key : `${key.slice(0, COMMAND_MAX)} #${createHash('sha256').update(key).digest('hex').slice(0, 12)}`);

// The key a run and a claim are matched by: the whole key (fullKey), capped.
export const commandKey = (invocation) => capped(fullKey(invocation));

// The words of a readInvocation result, wrappers that run a test runner peeled, joined by spaces, uncapped.
// `rtk npm run check 2>&1` and `npm run check` are one key.
function fullKey(invocation) {
  const own = aidrianArgs(invocation);
  if (own) return ['aidrian', ...own.map((token) => token.text)].join(' ');
  let words = [invocation.program, ...invocation.args.map((token) => token.text)].filter((word) => typeof word === 'string' && word !== '');
  for (let peeled = 0; peeled < 3 && RUNNER_WRAPPERS.has(words[0]); peeled += 1) {
    const after = RUNNER_WRAPPERS.get(words[0]);
    if (after === 0) words = words.slice(1);
    else if (words[1] === after) words = words.slice(2);
    else break;
  }
  if (words[0] !== undefined) words[0] = path.basename(words[0]);
  return words.join(' ');
}

// Whether the readInvocation result runs tests: a word list of TEST_PREFIXES, a configured full suite or changed-files
// command, `node --test`, or `aidrian test changed`.
export function isTestRun(invocation, testing = {}) {
  return attributedTest(invocation, configuredKeys(testing), invocationAssociation(invocation));
}

const configuredKeys = (testing) =>
  [...(testing.fullSuite ?? []), ...(testing.changedCommand ? [testing.changedCommand] : [])].map(keyOfText).filter(Boolean);

// Recognition origins are negative evidence only; no key here grants a recording project's eligibility.
export function contributorContext(sources) {
  const keys = new Map();
  const failures = [];
  for (const { origin, testing, read } of sources) {
    if (read && (read.current !== true || read.errors.length > 0)) {
      failures.push({ origin, ...read });
      continue;
    }
    const identity = originIdentity(origin);
    for (const key of configuredKeys(testing)) {
      if (!keys.has(key)) keys.set(key, new Map());
      keys.get(key).set(identity, { ...origin });
    }
  }
  return recognitionContext(new Map([...keys].map(([key, origins]) => [key, [...origins.values()]])), failures);
}

const originIdentity = origin => JSON.stringify([origin.kind, origin.id, origin.root, origin.folder]);
const localContext = (configured, cwd) => recognitionContext(new Map(configured.map(key =>
  [key, [{ kind: 'local', id: 'local', root: null, folder: cwd }]])), []);

function recognitionContext(keys, failures) {
  return { keys, failures, complete: failures.length === 0,
    originsFor(invocation, association) {
      const matched = new Map();
      for (const [key, origins] of keys) {
        if (!configuredMatch(invocation, [key], association)) continue;
        for (const origin of origins) matched.set(originIdentity(origin), origin);
      }
      return [...matched.values()];
    } };
}

function attributedTest(invocation, configured, association) {
  if (invocation.dynamic) return false;
  const key = fullKey(invocation);
  if (startsWith(key, 'xargs')) return false;
  if (builtInRun(invocation)) return true;
  return configuredMatch(invocation, configured, association);
}

function configuredMatch(invocation, configured, association) {
  if (invocation.dynamic) return false;
  const key = fullKey(invocation);
  if (startsWith(key, 'xargs')) return false;
  // Configuration may name a suite, but cannot prove an unknown carrier's arguments inert.
  if (!builtInRun(invocation) && (aidrianArgs(invocation) || executableAssociation(association))) return false;
  return configured.some((prefix) => prefix && startsWith(key, prefix));
}

// Independent of configuration: an arbitrary configured prefix is no proof of ordinary argument ownership.
function builtInRun(invocation) {
  const words = aidrianArgs(invocation)?.map((token) => token.text);
  if (words) return words[0] === 'test' && words[1] === 'changed';
  const key = fullKey(invocation);
  return (key.startsWith('node ') && key.split(' ').includes('--test')) ||
    TEST_PREFIXES.some((prefix) => startsWith(key, prefix));
}

// The first configured command's key, unless its pipeline-connected component contains xargs. A separate component
// does not revoke the key: configuration for an ordinary runner remains independent.
function keyOfText(text) {
  const { segments, separators, invocations, associations, complete, trailingHazard } = commandAttribution(String(text));
  if (!complete) return '';
  for (let index = 0; index < segments.length; index += 1) {
    if (executableAssociation(associations[index])) return '';
    if (!['|', '|&'].includes(separators[index])) break;
    if (index === segments.length - 1 && trailingHazard) return '';
  }
  return invocations[0] ? fullKey(invocations[0]) : '';
}

const executableAssociation = (association) => association === 'actual' || association === 'potential';

// Identity alone uses normalized executable/argument roles, never consumed wrapper operands or redirect targets.
// Invocation-only readers cannot establish complete substitution provenance.
function invocationAssociation(invocation) {
  if (!/\s/u.test(invocation.program) && startsWith(fullKey(invocation), 'xargs')) {
    return invocation.dynamic || invocation.uncertain ? 'potential' : 'actual';
  }
  if (!hasXargs([{ text: invocation.word }, ...invocation.args])) return 'none';
  return !invocation.dynamic && !invocation.uncertain && builtInRun(invocation) ? 'ordinary' : 'potential';
}

// Both projections read the same full input. Display spans deliberately need not include heredoc execution.
function alignedProjection(text, { segments, separators, spans }, steps) {
  const count = segments.length;
  if (separators.length !== count || spans.length !== count || !Array.isArray(steps) ||
      steps.length < count || steps.length > count + 1) return false;
  let end = 0;
  for (let index = 0; index < count; index += 1) {
    const tokens = segments[index];
    const step = steps[index];
    const span = spans[index];
    if (!Array.isArray(tokens) || !tokens.length || !Array.isArray(step?.segment) ||
        !isDeepStrictEqual(tokens, step.segment) ||
        tokens.some((token, at) => sourceOf(token) !== sourceOf(step.segment[at]))) return false;
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isInteger) ||
        span[0] < end || span[0] < 0 || span[0] >= span[1] || span[1] > text.length) return false;
    end = span[1];
  }
  if (steps.length > count && (!Array.isArray(steps[count].segment) || steps[count].segment.length !== 0)) return false;
  return steps.every((step) => Array.isArray(step.substitutions) && step.substitutions.every((body) => typeof body === 'string'));
}

// Child occurrence paths stay local to their parent; identical body text never merges executions.
// Configuration reads topology with configured=null and never recurses through configured-key normalization.
function nestedExecution(bodies, configured, depth, context, cwd, occurrence) {
  if (!bodies.length) return { executable: false, foreign: false };
  if (depth >= SUBSTITUTION_DEPTH_LIMIT) return { executable: true, foreign: true };
  let executable = false;
  let foreign = false;
  const children = [];
  for (const [index, body] of bodies.entries()) {
    const child = commandAttribution(body, configured, depth + 1, context, cwd, `${occurrence}/${index}`);
    children.push(child);
    executable ||= !child.complete || child.trailingHazard || child.associations.some(executableAssociation) ||
      child.invocations.some((invocation) => invocation.dynamic || invocation.uncertain);
    foreign ||= child.outputShared || child.contributors.length > 0;
  }
  return { executable, foreign, children };
}

function transparentBody(child) {
  if (!child || !carriesStatus(child) || child.trailingOutput) return false;
  const executable = child.invocations.map((invocation, index) => ({ invocation, index }))
    .filter(({ invocation }) => !CHANGES_DIRECTORY.has(invocation.program));
  if (executable.length !== 1) return false;
  const { invocation, index } = executable[0];
  if (child.invocations.slice(index + 1).length) return false;
  return attributedTest(invocation, child.configured ?? [], child.identities[index]) &&
    child.owned[index] && child.contributors.every(node => node.top === index);
}

// Preserve original indices and source slices: skipped directory changes still govern status ownership.
function commandAttribution(text, configured = null, depth = 0, context = null, cwd = null, occurrence = 'root') {
  let parsed = { segments: [], separators: [], spans: [] };
  let steps;
  let complete = false;
  try {
    parsed = lexPipeline(text);
    steps = lexSteps(text);
    complete = alignedProjection(text, parsed, steps);
  } catch {
    // Retain any already readable invocation, but no successful status or output credit from unread provenance.
  }
  const invocations = parsed.segments.map((segment) => readInvocation(segment));
  const identities = invocations.map(invocationAssociation);
  const recognition = context ?? localContext(configured ?? [], cwd);
  const entries = walkCommands(text, cwd).filter(entry => entry.line === text);
  let next = 0;
  const folders = invocations.map(invocation => {
    if (CHANGES_DIRECTORY.has(invocation.program)) return null;
    const entry = entries[next++];
    return entry && entry.folder === entry.chained ? entry.folder ?? null : null;
  });
  const children = invocations.map((invocation, index) => {
    const mode = shellExecution(invocation);
    if (mode.kind === 'unknown' || mode.kind === 'stdin' || (mode.kind === 'inline' && mode.operand.dynamic)) {
      return { executable: true, foreign: true, owned: false };
    }
    const bodies = complete ? [...steps[index].substitutions] : [];
    const substitutions = nestedExecution(bodies, configured, depth, recognition, folders[index], `${occurrence}/${index}/substitution`);
    const inline = nestedExecution(mode.kind === 'inline' ? [mode.operand.text] : [], configured, depth,
      recognition, folders[index], `${occurrence}/${index}/inline`);
    const localWrapper = mode.kind === 'inline' && configured?.some(prefix => startsWith(fullKey(invocation), prefix));
    const ownsInline = localWrapper && !substitutions.foreign && transparentBody(inline.children?.[0]);
    return { executable: substitutions.executable || inline.executable,
      foreign: substitutions.foreign || (inline.foreign && !ownsInline),
       owned: !substitutions.foreign && (!inline.foreign || ownsInline), ownsInline, inlineChild: inline.children?.[0],
      nested: [...(substitutions.children ?? []), ...(inline.children ?? [])] };
  });
  const associations = identities.map((identity, index) => children[index].executable ? 'potential' : identity);
  const trailing = complete && steps.length > invocations.length ? steps.at(-1).substitutions : [];
  const terminal = nestedExecution(trailing, configured, depth, recognition, null, `${occurrence}/trailing`);
  const trailingHazard = terminal.executable;
  const foreignOutput = children.map((child) => child.foreign);
  const outputShared = !complete || trailingHazard || terminal.foreign ||
    associations.some(executableAssociation) || foreignOutput.some(Boolean);
  const contributors = invocations.flatMap((invocation, index) => {
    const origins = recognition.originsFor(invocation, identities[index]);
    const own = builtInRun(invocation) || origins.length > 0;
    const nodes = children[index].nested?.flatMap(child => child.contributors) ?? [];
    return [...(own ? [{ occurrence: `${occurrence}/${index}`, top: index, folder: folders[index],
      builtIn: builtInRun(invocation), origins }] : []), ...nodes.map(node => ({ ...node, top: index }))];
  });
  const owned = children.map((child, index) => recognition.complete && complete && !trailingHazard && !terminal.foreign &&
    !associations.some(executableAssociation) && child.owned !== false && !child.foreign &&
    contributors.every(node => node.top === index));
  // Claim-context completeness is structural, not recognition: retain each inline edge even
  // when its body names no locally recognized producer. It never grants or revokes recorder rows.
  const inlineOccurrences = invocations.flatMap((invocation, index) => {
    const own = shellExecution(invocation).kind === 'inline' ? [{ occurrence: `${occurrence}/${index}/inline`, top: index }] : [];
    const nested = children[index].nested?.flatMap(child => child.inlineOccurrences) ?? [];
    return [...own, ...nested.map(node => ({ ...node, top: index }))];
  }).concat((terminal.children ?? []).flatMap(child => child.inlineOccurrences.map(node => ({ ...node, top: -1 }))));
  const delegatedInline = children.map((child, index) => {
    if (!child.ownsInline) return [];
    const selected = child.inlineChild.invocations.findIndex(invocation => !CHANGES_DIRECTORY.has(invocation.program));
    return [`${occurrence}/${index}/inline`, ...child.inlineChild.delegatedInline[selected]];
  });
  const externalInline = invocations.map((_, index) =>
    inlineOccurrences.some(node => !delegatedInline[index].includes(node.occurrence)));
  return { ...parsed, invocations, identities, associations, steps, trailing, trailingHazard,
    trailingOutput: terminal.foreign, foreignOutput, complete, outputShared, configured, contributors, owned,
    inlineOccurrences, delegatedInline, externalInline };
}

function carriesStatus({ segments, separators, invocations, associations, complete, trailingHazard }) {
  return complete && !trailingHazard && segments.length > 0 && separators.length === segments.length && invocations.length === segments.length &&
    associations.length === segments.length && separators.at(-1) === null &&
    separators.slice(0, -1).every((separator) => separator === '&&') &&
    segments.every((segment) => segment.length > 0) &&
    invocations.every((invocation) => invocation.program && invocation.program !== '!' &&
      !invocation.negated && !invocation.dynamic && !invocation.uncertain) &&
    !associations.includes('potential');
}

// Whether the readInvocation result runs one of `testing.fullSuite` as written, with no more arguments: `npm test -- f`
// runs one file, and is no full suite.
export function isFullSuite(invocation, testing = {}) {
  if (invocation.dynamic) return false;
  const key = fullKey(invocation);
  return !executableAssociation(invocationAssociation(invocation)) && (testing.fullSuite ?? []).map(keyOfText).includes(key);
}

// The test runs on the top level of `command`, as { key, folder, carries }: `folder` the folder it runs in, `cwd` when
// nothing on the line moves it, or null when the command does not tell it, as with a folder a variable holds, whose value
// is never read. A `cd`'s folder counts only when that `cd` opens the line and every link from it to the run is `&&`, so
// the run cannot outlive its failure: where walkCommands' `folder`, which follows a leading `cd`, and `chained`, which a
// `;`, `||`, pipe, `!`, or subshell after a `cd` ends, agree. An absolute `env -C` on the run gives both whatever the
// shell's folder, and a relative one neither without it. Nothing else of the line, such as a redirection, is judged.
// A directory change the lexer does not read as one (`builtin cd`, `chdir`, or one inside `eval`, a sourced file, a
// function, or an alias) is not followed.
// `carries` is whether the line's exit status of 0 says the run exited 0: all original invocations are static and
// nonnegated, no potential executable xargs association, and every link is `&&`. After
// `;` or `||` the run may not have run at all, or another command's status is the line's.
// A run the lexer marks `uncertain`, which the shell may never run, as behind `repeat 0` or `command -v`, is no run.
// A run inside a substitution or a nested shell is not read.
export function testRuns(command, cwd, testing = {}) {
  const configured = configuredKeys(testing);
  return attributedRuns(command, cwd, configured, commandAttribution(command, configured));
}

function attributedRuns(command, cwd, configured, parsed) {
  const { segments, invocations } = parsed;
  const carries = carriesStatus(parsed);
  const entries = walkCommands(command, cwd).filter((entry) => entry.line === command);
  const runs = [];
  let next = 0;
  segments.forEach((segment, index) => {
    const invocation = invocations[index];
    // walkCommands leaves the directory changes out, and keeps every other segment, in order.
    if (CHANGES_DIRECTORY.has(invocation.program)) return;
    const entry = entries[next];
    next += 1;
    if (segment.length === 0 || invocation.uncertain || !attributedTest(invocation, configured, parsed.identities[index])) return;
    const told = entry !== undefined && entry.folder === entry.chained;
    const run = { key: commandKey(invocation), folder: told ? entry.folder ?? null : null, carries };
    Object.defineProperty(run, 'index', { value: index });
    runs.push(run);
  });
  return runs;
}

// The pass and fail counts a run printed, or null for each it never printed, from one family of summary lines, summed
// over every line of that family and never added to another family's: a script around a runner, or a monorepo tool that
// runs one per package, prints one summary each. The first family the output's tail holds counts:
// 1. node's test runner: `ℹ pass 12`, TAP `# fail 0`;
// 2. `Tests` lines, as vitest (`Tests  1 failed | 11 passed (12)`) and jest (`Tests:  1 failed, 11 passed, 12 total`)
//    print them, also behind a task prefix such as turbo's `web:test: `;
// 3. cargo's `test result: ok. 12 passed; 0 failed; ...`, one a test binary and the doc-tests;
// 4. go test's (goCounts): with `-v`, the `--- PASS: TestX` and `--- FAIL: TestX` lines at the start of a line, one a
//    top-level test, subtests left out; else, since go test prints no pass count, the `ok  <package>  0.01s` and
//    `FAIL  <package>  0.01s` lines, one a package;
// 5. any other line with "N passed" or "N failed", as pytest's `=== 12 passed in 0.5s ===` and Playwright's own lines;
// 6. rspec's and mix's `12 examples, 0 failures`.
// A family that names passes and no failure counts 0 failures. Unless node's runner counted, whose fail count stands, a
// line that is only "N failed" above 0, ANSI colours stripped, as Playwright's standalone `  1 failed` line, makes the
// fail count at least N. A test's name, such as `✔ lists 2 failed payments`, is never such a line.
const NODE_COUNTS = { pass: /^\s*(?:ℹ|#)\s*pass\s+(\d+)\s*$/gmu, fail: /^\s*(?:ℹ|#)\s*fail\s+(\d+)\s*$/gmu };
const TASK_PREFIX = String.raw`(?:[\w@./-]+:\s*)*`;
const TESTS_LINE = new RegExp(String.raw`^\s*${TASK_PREFIX}Tests:?\s+\d`, 'u');
const CARGO_LINE = /\btest result:\s+\w+\.\s+\d+\s+passed;/u;
const WORDS_LINE = /\b\d+\s+(?:passed|failed)\b/u;
const EXAMPLES_LINE = /\b(\d+)\s+(?:examples?|tests?),\s+(\d+)\s+failures?\b/u;
// go test's lines (runCounts family 4): a `-v` run's, a top-level test's result, and a package's.
const GO_VERBOSE = /^(?:=== RUN\s|--- (?:PASS|FAIL|SKIP): \S)/u;
const GO_TEST = { pass: /^--- PASS: \S/u, fail: /^--- FAIL: \S/u };
const GO_PACKAGE = {
  any: /^(?:(?:ok|FAIL)\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\)|\[(?:build|setup) failed\])|\?\s+\S+\s+\[no test files\])/u,
  pass: /^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))(?!.*\[no tests to run\])/u,
  fail: /^FAIL\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\)|\[(?:build|setup) failed\])/u,
};
const BARE_FAILED = /^\s*([1-9]\d*)\s+failed\s*$/gmu;
// An ANSI colour code, which a runner wraps its summary in.
const ANSI = /\u001b\[[0-9;]*m/gu;
const lineSum = (lines, pattern) => lines.reduce((total, line) => {
  const found = pattern.exec(line);
  return found ? (total ?? 0) + Number(found[1]) : total;
}, null);
export function runCounts(output) {
  const text = typeof output === 'string' ? output.slice(-OUTPUT_TAIL) : '';
  const sum = (pattern) => {
    let total = null;
    for (const match of text.matchAll(pattern)) total = (total ?? 0) + Number(match[1]);
    return total;
  };
  const node = { pass: sum(NODE_COUNTS.pass), fail: sum(NODE_COUNTS.fail) };
  if (node.pass !== null || node.fail !== null) return node;
  const counts = familyCounts(text.split(/\r?\n/u));
  const failed = Math.max(0, ...[...text.replace(ANSI, '').matchAll(BARE_FAILED)].map((match) => Number(match[1])));
  return failed > (counts.fail ?? 0) ? { pass: counts.pass, fail: failed } : counts;
}

// The counts of the first family of summary lines in `lines` (runCounts, families 2 to 6).
function familyCounts(lines) {
  for (const family of [TESTS_LINE, CARGO_LINE, 'go', WORDS_LINE]) {
    if (family === 'go') {
      const go = goCounts(lines);
      if (go) return go;
      continue;
    }
    const held = lines.filter((line) => family.test(line));
    if (!held.length) continue;
    const pass = lineSum(held, /\b(\d+)\s+passed\b/u);
    const fail = lineSum(held, /\b(\d+)\s+failed\b/u);
    // A family with passes and no failure count has none.
    return { pass, fail: fail ?? (pass === null ? null : 0) };
  }
  const examples = lines.map((line) => EXAMPLES_LINE.exec(line)).filter(Boolean);
  // go test lines that counted nothing, and no other family: a run of no tests, which passes nothing.
  if (!examples.length) return lines.some((line) => GO_PACKAGE.any.test(line) || GO_VERBOSE.test(line)) ? { pass: 0, fail: 0 } : { pass: null, fail: null };
  const fail = examples.reduce((total, found) => total + Number(found[2]), 0);
  return { pass: examples.reduce((total, found) => total + Number(found[1]), 0) - fail, fail };
}

// go test's counts, or null when `lines` hold none of its lines. A `-v` run counts its top-level tests, and fails at
// least once a package of it failed, so a package that did not build, a test binary that timed out and panicked, or a
// TestMain that exited 1 after its tests passed fails the run. Any other run counts its packages: a package whose tests
// all were skipped or filtered out (`[no tests to run]`), or that has none, counts no pass. Either run that counts
// nothing, as one whose tests were all skipped, leaves the counts to a later family, as a script that runs go test and
// then pytest prints.
function goCounts(lines) {
  const count = (pattern) => lines.filter((line) => pattern.test(line)).length;
  const packagesFailed = count(GO_PACKAGE.fail);
  const verbose = lines.some((line) => GO_VERBOSE.test(line));
  const pass = count(verbose ? GO_TEST.pass : GO_PACKAGE.pass);
  const fail = verbose ? Math.max(count(GO_TEST.fail), packagesFailed) : packagesFailed;
  return pass + fail > 0 ? { pass, fail } : null;
}

// A run's status from its counts and whether the host saw its exit status as 0 (`exitZero`, true only when the line's
// status is the run's on a host that hooks only calls that exited 0): `unjudged` when neither says.
// SHORTCUT: a counts-only status reads the runner's summary, not the command's exit. A composite command, such as a script
// that runs the tests and then a lint that fails, reads as passed when its exit status is hidden (a pipe, or Codex).
// Its claim still names that command, so the gap is a step after the tests; an exit status from the host closes it.
export function runStatus({ pass, fail }, exitZero) {
  if (fail !== null && fail > 0) return 'failed';
  if (exitZero) return 'passed';
  if (pass === null && fail === null) return 'unjudged';
  return pass !== null && pass > 0 && fail === 0 ? 'passed' : 'failed';
}

// A row's `folder` when the command does not tell the run's folder, and whether a row is of such a run.
const UNKNOWN_FOLDER = 'unknown';
const unplaced = (run) => run.folder === UNKNOWN_FOLDER;
const RUN_PLACED = 'Run it again with a literal absolute path, `env -C <path> ...`.';
const RUN_STILL = 'Run it again and leave the files alone until it ends.';

// How aidrian's last line ends for a run whose files changed under it (lib/test-run.mjs).
export const FILES_CHANGED = 'files changed while it ran';

// The most untracked code and test files a row names.
const UNTRACKED_MAX = 20;

// The trees of the checkout's files at `cwd` as they are now, as { tree, trackedTree, untrackedCode }, each tree null
// when git cannot say: `tree` with the untracked files git does not ignore, `trackedTree` with the tracked files alone, so
// a run made beside an untracked scratch file still matches the commit that leaves it out, and `untrackedCode` the
// untracked code and test files (CODE_FILE, TEST_FILE), UNTRACKED_MAX at most, which a run may have loaded: a match of
// `trackedTree` alone does not count while it names any (supports). Each tree is a copy of the index, the files added
// to it (`git add -A`, or `-u`), written as a tree; the checkout's own index is not touched.
export function workingTree(cwd, read = runGit) {
  const index = read(['rev-parse', '--path-format=absolute', '--git-path', 'index'], cwd);
  if (index.status !== 0) return { tree: null, trackedTree: null, untrackedCode: [] };
  const folder = mkdtempSync(path.join(tmpdir(), 'aidrian-tree-'));
  const write = (mode) => {
    const copy = path.join(folder, `index${mode}`);
    try {
      copyFileSync(index.stdout.trim(), copy);
    } catch {
      // No index yet: git starts an empty one.
    }
    const env = { ...process.env, GIT_INDEX_FILE: copy };
    if (read(['add', mode], cwd, { env }).status !== 0) return null;
    const tree = read(['write-tree'], cwd, { env });
    return tree.status === 0 ? tree.stdout.trim() : null;
  };
  const others = read(['ls-files', '-z', '--others', '--exclude-standard', '--full-name', ':/'], cwd);
  const untrackedCode = others.status === 0
    ? others.stdout.split('\0').filter((file) => file && (CODE_FILE.test(file) || TEST_FILE.test(file))).slice(0, UNTRACKED_MAX)
    : [];
  try {
    return { tree: write('-A'), trackedTree: write('-u'), untrackedCode };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The last `maxBytes` of the file at `file`, an absolute path, as text, or null when it is no regular file this process
// can read. It is opened no-follow, so a symlink is never read.
export function fileTail(file, maxBytes = OUTPUT_TAIL) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
  let fd;
  try {
    fd = openSync(file, READ_FILE);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const bytes = Buffer.alloc(Math.min(stat.size, maxBytes));
    const start = stat.size - bytes.length;
    let read = 0;
    for (let n = 1; n > 0 && read < bytes.length; read += n) n = readSync(fd, bytes, read, bytes.length - read, start + read);
    return bytes.subarray(0, read).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The text a call's counts are read from: `output`, or, when the host kept the call's whole output in a file,
// `persisted` as `{ file, after }`, the last OUTPUT_TAIL bytes of that file and then `after`, the text the host shows
// after it, such as stderr. A file it cannot read leaves `output`, which then holds only the head the host kept.
export function outputText(output, persisted = null) {
  const tail = persisted ? fileTail(persisted.file) : null;
  if (tail === null) return output;
  return typeof persisted.after === 'string' && persisted.after !== '' ? `${tail}\n${persisted.after}` : tail;
}

// A record key of a run that records its own end: `aidrian test changed` keeps its own words in the key, while
// `aidrian test run -- <command>` is keyed by `<command>` alone.
const SELF_RECORDED_KEY = /\baidrian test changed\b/u;

// The rows a finished shell call adds, one a test run on its top level: `exitZero` as runStatus takes it, before the
// line's own reach, and `persisted` as outputText takes it. `tree` reads a folder's trees (workingTree), once a folder;
// a row whose trees git cannot give keeps them null, so a claim it cannot support names why, and a run whose folder is
// unknown reads none and says so. `keep` picks the runs by the folder each runs in, null when unknown, and its command, as the PostToolUse
// hook files each run with the project it runs in; `lineRuns`, how many runs
// the whole line holds when other projects' configs read some of them, so the line's one count goes to a lone run only.
export function checkRows({
  command, cwd, output, persisted = null, exitZero, exitNonzero = false, testing = {}, agentId = null, turnId,
  at = new Date().toISOString(), tree = workingTree, keep = () => true, lineRuns = null, contributors = null,
}) {
  const configured = configuredKeys(testing);
  const parsed = commandAttribution(command, configured, 0, contributors, cwd);
  const runs = attributedRuns(command, cwd, configured, parsed);
  if (!runs.length) return [];
  const text = outputText(output, persisted);
  const counts = runCounts(text);
  const trees = new Map();
  return runs.flatMap(({ key, folder, carries, index }) => {
    if (!keep(folder, key)) return [];
    if (!trees.has(folder)) trees.set(folder, folder === null ? {} : tree(folder) ?? {});
    const { tree: full = null, trackedTree = null, untrackedCode = [] } = trees.get(folder);
    // Excluded xargs can still produce output: neither a lone eligible row nor a caller's lineRuns transfers it.
    // Without owned counts, only a run whose status the line carries is judged by that exit.
    const own = parsed.owned[index] && (lineRuns ?? runs.length) === 1 ? counts : { pass: null, fail: null };
    // A failed command line may have failed outside the test run. Its counts alone cannot certify a pass.
    const verdict = runStatus(own, exitZero && carries);
    // `aidrian test changed` and `aidrian test run`, whose own words the key leaves out, state the exit last: a nonzero
    // one rules a pass out where a pipe hid the real status. A zero proves nothing, since a test can print the line too.
    const states = SELF_RECORDED_KEY.test(key) || /\btest\s+run\s+--/u.test(shellPlain(command));
    const hidden = !(exitZero && carries) && states && Number([...text.matchAll(/^aidrian test (?:changed|run): exit (\d+)/gmu)].at(-1)?.[1] ?? 0) !== 0;
    const status = verdict !== 'passed' ? verdict : hidden ? 'failed' : exitNonzero ? 'unjudged' : verdict;
    const row = { at, agentId, command: key, tree: full, trackedTree, untrackedCode, status, pass: own.pass, fail: own.fail };
    // A row with no verdict and no counts may be of a run still going, and says what claimFacts needs to tell: `records`,
    // the run records its own end, which a key of `aidrian test run --` cannot show; `exitNonzero`, the call ended.
    if (status === 'unjudged' && own.pass === null && own.fail === null) {
      if (states) row.records = true;
      if (exitNonzero) row.exitNonzero = true;
    }
    if (typeof agentId === 'string' && agentId.trim() && validTurnId(turnId)) row.turnId = turnId;
    return [folder === null ? { ...row, folder: UNKNOWN_FOLDER } : row];
  });
}

// What the hook's row of a call must say when aidrian ran a test in that call, and its own last line says it tied the run
// to no tree, so the files as they are after the call are not the ones it ran on: { filesChanged } or {}; null for any
// other call. `run` is the call's { output, persisted }. The line can be faked, and that only costs a row its tree.
const OWN_RUN = /\btest\s+(?:run\s+--|changed\b)/u;
// A shell that could neither save the record nor read git says nothing of the files, so the hook's own reading stands there.
const NO_TREE = new RegExp(`^aidrian test (?:changed|run): exit \\d+, (?:recorded as \\w+ for session \\S+ at no tree, .*|not recorded: .* at no tree, .*${FILES_CHANGED})$`, 'mu');
export function treelessRun(command, { output, persisted = null }) {
  if (!OWN_RUN.test(shellPlain(command))) return null;
  const [line] = NO_TREE.exec(outputText(output, persisted) ?? '') ?? [];
  if (!line) return null;
  return line.endsWith(FILES_CHANGED) ? { filesChanged: true } : {};
}

// The start of each tree aidrian's own last lines say the runs of that call ran at: the files may change again
// before the hook reads them, or between two runs, and then the hook's rows name no tree.
const AT_TREE = /^aidrian test (?:changed|run): exit \d+, (?:recorded as \w+ for session \S+|not recorded: .*) at tree ([0-9a-f]{12})$/gmu;
export function statedTrees(command, { output, persisted = null }) {
  if (!OWN_RUN.test(shellPlain(command))) return [];
  return [...(outputText(output, persisted) ?? '').matchAll(AT_TREE)].map(([, tree]) => tree);
}

// Appends `rows` to the record in `folder`, which sessionFolder gave; past CHECK_RUNS_MAX_BYTES, rewrites it with the
// newest rows within half of it, then these. Returns whether it wrote. Never throws.
export function appendCheckRuns(folder, rows, options = {}) {
  if (typeof folder !== 'string' || !Array.isArray(rows) || rows.length === 0) return false;
  const read = readSessionTail(folder, CHECK_RUNS, { ...options, maxBytes: CHECK_RUNS_MAX_BYTES });
  if (read === null) return false;
  const text = rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  if (!read.cut && Buffer.byteLength(read.text) + Buffer.byteLength(text) <= CHECK_RUNS_MAX_BYTES) {
    return appendSessionFile(folder, CHECK_RUNS, text, { ...options, maxBytes: CHECK_RUNS_MAX_BYTES });
  }
  // SHORTCUT: two hooks of one session writing together can lose a row in this rewrite, as the ledger's can. The lost
  // row is a run the next claim asks for again: the deny says to run it, and the rerun writes it.
  const lines = read.text.split('\n').slice(read.cut ? 1 : 0, -1);
  const kept = [];
  let bytes = 0;
  for (const line of lines.reverse()) {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > CHECK_RUNS_MAX_BYTES / 2) break;
    kept.unshift(`${line}\n`);
  }
  return writeSessionFile(folder, CHECK_RUNS, kept.join('') + text, options) !== null;
}

// The record's rows in `folder`, oldest first, or null when it cannot be read as the session folder's rules allow.
export function readCheckRuns(folder, options = {}) {
  if (typeof folder !== 'string') return null;
  const read = readSessionTail(folder, CHECK_RUNS, { ...options, maxBytes: CHECK_RUNS_MAX_BYTES });
  if (read === null) return null;
  return read.text.split('\n').slice(read.cut ? 1 : 0, -1).flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return row && typeof row === 'object' && typeof row.command === 'string' && typeof row.status === 'string' ? [row] : [];
    } catch {
      return [];
    }
  });
}

// A clause that says a run passed: a pass word, a check mark, or "N/N".
const PASS_WORD = /\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|all\s+\d+\s+tests?)\b|[✓✔]|\b\d+\s*\/\s*\d+\b/iu;
// A clause that reports a failure or an unfinished run, which claims no pass: a fail word with no count or a count above 0.
const FAIL_WORD = /\bnot\s+finished\b|\b(?:failed|failing|red|timed\s+out|stopped|interrupted)\b|\b[1-9]\d*\s+(?:fail(?:s|ed|ures?)?)\b|\bfail(?:s|ures?)?\s*:?\s*[1-9]/iu;
// A clause about CI, which the record cannot see: its results are quoted from the forge.
const CI_WORD = /\bCI\b|\bpipeline\b|\bworkflow\b/u;
// An outside source a report may quote: another agent, a pull request, an issue, a review. The writer's own words are
// none: a report, handoff, or review after "this", "my", or "our", with at most one word between, as "my final report";
// "this agent" and "this subagent"; "the test report"; and "the test output" or "my run", which name no source here.
// "My subagent" is another agent.
const SELF = String.raw`(?<!\b(?:this|my|our)\s+(?:[A-Za-z-]+\s+)?)`;
const SOURCE = String.raw`(?:pull\s+request|PR|body|description|reviewer|${SELF}review|(?<!\bthis\s)subagent|(?<!\bthis\s)agent|dispatcher|issue|ticket|comment|thread|${SELF}handoff|${SELF}(?<!\btest\s)report|brief|author|commit\s+message|bot)`;
const SAYS = String.raw`(?:says?|said|claim(?:s|ed)?|states?|stated|reports?|reported|writes|wrote|lists?|listed|quotes?|quoted|asserts?|asserted)`;
// A clause an outside source governs: one that opens with "according to" it, or a part of it, split at a coordinating
// "and", in which a source and a verb of saying come right before the command (saidBefore, built with the suites).
const ACCORDING = new RegExp(String.raw`^\W*according\s+to\s+(?:\S+\s+){0,2}?${SOURCE}\b`, 'iu');
const commandWords = (suites) => ['`[^`\\n]*`', ...suites.map((suite) => `(?<![\\w-])${escape(suite)}\\b`)];
const saidBefore = (suites) => {
  const command = ['`', ...suites.map((suite) => `${escape(suite)}\\b`)].join('|');
  return new RegExp(String.raw`\b${SOURCE}(?:'s)?\s+(?:\S+\s+){0,2}?${SAYS}(?:\s+that)?\s*:?\s+["“]?(?=${command})`, 'iu');
};
// A part that ends at its list of commands, with no predicate after them, as "the PR body says `npm test`" before
// "and `vitest run` passed": what the source says of them follows.
const endsAtCommand = (suites) => new RegExp(`(?:${commandWords(suites).join('|')})[\\s,.;:]*$`, 'u');

// The most JSON values a report's reading parses (reportTexts): past it, a fence stays fenced code and a `{` line text.
const HANDOFF_PARSES = 100;

// The texts of a report, each its writer's own, read in one pass over its lines with fences found as unfencedLines
// finds them. A machine handoff's JSON gives each string value of it as a text: a ```json fence whose content parses,
// or an object that opens on a line starting with `{` outside any fence. Any other fence, a ```jsonc one or a ```json
// one that does not parse, stays fenced code, and the prose around them is text, so a claim after a fence still counts.
function reportTexts(report) {
  const lines = report.split(/\r?\n/u);
  const fenced = fencedLines(report);
  const texts = [];
  let prose = [];
  let parses = 0;
  const handoff = (value) => {
    if (prose.length) texts.push(prose.join('\n'));
    prose = [];
    for (const text of stringsOf(value)) texts.push(text);
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fenced[index]) {
      const { end, last } = fenceBlock(lines, fenced, index);
      const json = /^\s*(?:`{3,}|~{3,})\s*json\s*$/iu.test(line) && parses < HANDOFF_PARSES;
      parses += json ? 1 : 0;
      const value = json ? parsed(lines.slice(index + 1, end).join('\n')) : undefined;
      if (value !== null && typeof value === 'object') handoff(value);
      else for (const each of lines.slice(index, last + 1)) prose.push(each);
      index = last;
    } else if (line.startsWith('{') && parses < HANDOFF_PARSES) {
      parses += 1;
      const object = bareObject(lines, index);
      if (!object) {
        prose.push(line);
        continue;
      }
      handoff(object.value);
      if (object.after.trim()) prose.push(object.after);
      index = object.through;
    } else {
      prose.push(line);
    }
  }
  if (prose.length) texts.push(prose.join('\n'));
  return texts;
}

// The fenced block that opens on line `index` of `lines`, `fenced` marking each fenced line (fencedLines), as
// { end, last }: `end` the closing fence's line, or the first line past the block when none closes it, and `last` the
// block's last line.
function fenceBlock(lines, fenced, index) {
  const open = fenceOf(lines[index]);
  let end = index + 1;
  while (end < lines.length && fenced[end] && !(open && closes(fenceOf(lines[end]), open))) end += 1;
  return { end, last: end < lines.length && fenced[end] ? end : end - 1 };
}

// The JSON object that opens on line `index` of `lines`, as { value, through, after }: the line it ends on, and the
// text after it there; or null when it does not close or parse.
function bareObject(lines, index) {
  const rest = lines.slice(index).join('\n');
  const end = jsonEnd(rest, 0);
  const value = end === null ? undefined : parsed(rest.slice(0, end));
  if (value === undefined) return null;
  const text = rest.slice(0, end);
  const through = index + (text.match(/\n/gu)?.length ?? 0);
  return { value, through, after: lines[through].slice(end - text.lastIndexOf('\n') - 1) };
}

// `text` parsed as JSON, or undefined when it does not parse.
function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// The index after the JSON value that opens at `start` of `text`, by its brackets outside strings, or null.
function jsonEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '{' || char === '[') {
      depth += 1;
    } else if ((char === '}' || char === ']') && --depth === 0) {
      return index + 1;
    }
  }
  return null;
}

// Every string value in a parsed JSON value, in order.
// Read with a stack, not recursion, so no nesting depth throws.
function stringsOf(value) {
  const strings = [];
  const stack = [value];
  while (stack.length) {
    const next = stack.pop();
    if (typeof next === 'string') strings.push(next);
    else if (next !== null && typeof next === 'object') {
      // One push a value, from the last, so the first is read first; a spread of a large array would throw.
      const values = Object.values(next);
      for (let index = values.length - 1; index >= 0; index -= 1) stack.push(values[index]);
    }
  }
  return strings;
}

// A Markdown block quote line.
const BLOCK_QUOTE = /^\s{0,3}>/u;
// A commit id a clause names: 7 to 40 hex digits with at least one letter, so no count reads as one, or digits alone
// after "at" or "commit", in backticks or not, as about one abbreviated id in 27 is. Digits alone may still be a time
// or a date, so the pull request body rule takes them only when git knows the commit.
const COMMIT_ID = /\b(?:(?=[0-9]*[a-f])[0-9a-f]{7,40}|(?<=\b(?:[Aa]t|[Cc]ommit)\s+`?)[0-9]{7,40})\b/gu;
// The pass counts a clause states: "4071/4071", "12 pass", "pass 12", "12 tests passed". A number after a word, as in
// "Node 22 pass", is a name, not a count, but after "all" or "only".
const PASS_COUNT = /(?<!\b(?!all\b|only\b)[A-Za-z]+\s)\b(\d+)\s*\/\s*\d+\b|(?<!\b(?!all\b|only\b)[A-Za-z]+\s)\b(\d+)\s+(?:tests?\s+)?pass(?:es|ed|ing)?\b|\bpass(?:es|ed)?\s*:?\s+(\d+)\b/giu;

// The claims of a passing test run in the `## <section>` section of `body`, or in the whole of it when `section` is null,
// outside fenced code: one a clause of a list item, paragraph, or table row (units), its wrapped lines joined, split at `;`
// and sentence ends, that names a test command and a pass, and neither a failure nor CI. A command is named in backticks, or, for a
// `testing.fullSuite` command, also as plain words.
// Each is { clause, key, counts, commits }: `key` the command's (commandKey), `counts` the pass counts it states, and
// `commits` the commit ids it names, such as "at 056c3c2", which the pull request body rule reads the tree of.
// An unresolved occurrence additionally has `unresolved` and `source` (a half-open interval within its original
// units output, or null when discontinuous/unmapped). Its key is display context, never evidence identity. Each
// unresolved occurrence survives independently of eligible-key deduplication.
// `ownOnly` leaves out what the text quotes from another: block quote lines, and what an outside source governs
// (ownClause). Words in double quotes are the writer's, as "reported \"126/126 pass\"" quotes its own run. A whole report
// (`section` null) with a machine handoff's JSON object is read a string value at a time (reportTexts). A subagent's
// report quotes other agents and pull request bodies; a pull request body's `## Tests run` section is its author's own,
// so that rule reads every line.
export function passClaims(body, { section = 'Tests run', testing = {}, ownOnly = false } = {}) {
  const suites = configuredKeys(testing).filter((key) => key && !startsWith(key, 'xargs'));
  const own = { said: saidBefore(suites), ends: endsAtCommand(suites) };
  const texts = ownOnly && section === null ? reportTexts(String(body)) : [body];
  return texts.flatMap((text) => textClaims(text, { section, testing, ownOnly, suites, own }));
}

// The claims of one text, as passClaims reads them.
function textClaims(body, { section, testing, ownOnly, suites, own }) {
  const configured = configuredKeys(testing);
  let lines = section === null ? [...unfencedLines(body)] : sectionLines(body, section);
  // A block quote line ends its paragraph, as a blank line does.
  if (ownOnly) lines = lines?.map((line) => (BLOCK_QUOTE.test(line) ? '' : line));
  const claims = [];
  for (const unit of units(lines ?? [])) {
    const syntax = bareOwnership(unit, configured);
    for (const [start, end] of splitRanges(syntax.projection, /;\s+|\.\s+(?=[A-Z`])/gu)) {
      const written = unit.slice(start, end);
      const retained = ownOnly ? ownClause(written, own) : [[0, written.length]];
      const ranges = [];
      let clause = '';
      for (const [from, to] of retained) {
        ranges.push({ from: clause.length, to: clause.length + to - from, origin: start + from });
        clause += written.slice(from, to);
      }
      if (!PASS_WORD.test(clause) || FAIL_WORD.test(clause) || CI_WORD.test(clause)) continue;
      const keys = [];
      const counts = [...clause.matchAll(PASS_COUNT)].map((match) => Number(match[1] ?? match[2] ?? match[3]));
      const commits = [...clause.matchAll(COMMIT_ID)].map((match) => match[0]);
      for (const match of clause.matchAll(/`([^`\n]+)`/gu)) {
        const source = originalRange(ranges, match.index, match.index + match[0].length);
        const code = syntax.codes.find((span) => span.start === source?.start && span.end === source?.end);
        const parsed = code ?? claimCode(match[1], configured);
        const invocation = parsed.invocations[parsed.selected];
        if (!invocation || !attributedTest(invocation, configured, parsed.identities[parsed.selected])) continue;
        const key = commandKey(invocation);
        const unresolved = code ? bareReason(syntax, source, code, counts.length > 0) : 'unmapped';
        if (unresolved) claims.push({ clause: clause.trim(), key, counts, commits, unresolved, source });
        else keys.push(key);
      }
      const bare = clause.replace(/`[^`\n]*`/gu, (text) => ' '.repeat(text.length));
      for (const suite of suites) {
        for (const match of bare.matchAll(new RegExp(`(^|[\\s(])(${escape(suite)})(?=$|[\\s:,.)])`, 'gu'))) {
          const at = match.index + match[1].length;
          const source = originalRange(ranges, at, at + suite.length);
          const unresolved = bareReason(syntax, source, null, counts.length > 0);
          if (unresolved) claims.push({ clause: clause.trim(), key: capped(suite), counts, commits, unresolved, source });
          else keys.push(capped(suite));
        }
      }
      for (const key of new Set(keys)) claims.push({ clause: clause.trim(), key, counts, commits });
    }
  }
  return claims;
}

// Private unit-local source ranges: splitting/removing prose never re-lexes it or guesses which repeated text survived.
function splitRanges(text, separator) {
  const ranges = [];
  let start = 0;
  for (const match of text.matchAll(separator)) {
    ranges.push([start, match.index]);
    start = match.index + match[0].length;
  }
  ranges.push([start, text.length]);
  return ranges;
}

function originalRange(ranges, start, end) {
  let first = null;
  let next = null;
  let covered = start;
  for (const range of ranges) {
    const from = Math.max(start, range.from);
    const to = Math.min(end, range.to);
    if (from >= to) continue;
    const origin = range.origin + from - range.from;
    if (from !== covered || (next !== null && origin !== next)) return null;
    first ??= origin;
    next = origin + to - from;
    covered = to;
  }
  return covered === end && first !== null ? { start: first, end: next } : null;
}

// One claim-only view retains original UTF-16 coordinates. Code is opaque to outer shell separators; its hazard
// metadata survives separately. Original closed quotes outrank provisional joins and projected separators.
// This does not change execution lexing or infer that prose/code ran.
function bareOwnership(unit, configured) {
  const codes = [...unit.matchAll(/`([^`\n]+)`/gu)].map((match) => ({
    start: match.index, end: match.index + match[0].length,
    contentStart: match.index + 1, contentEnd: match.index + match[0].length - 1, content: match[1],
    ...claimCode(match[1], configured),
  }));
  const chars = unit.split('');
  // Uppercase also preserves the existing sentence split before an opening backtick.
  for (const code of codes) chars.fill('X', code.start, code.end);
  const literals = closedLiterals(unit, codes);
  let quote = null;
  for (let at = 0; at < unit.length; at += 1) {
    const code = codes.find((span) => span.start === at);
    if (code) { at = code.end - 1; continue; }
    const char = unit[at];
    if (char === '\\' && quote !== "'") { at += 1; continue; }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    // Classify a complete preceding code point; suffix-only property matching can lose astral letters on Node 26.
    if (char === "'" && /^[\p{L}\p{N}]$/u.test(Array.from(unit.slice(0, at)).at(-1) ?? '') &&
        /^[\p{L}\p{N}]/u.test(unit.slice(at + 1))) {
      chars[at] = '’';
    } else if (char === "'" || char === '"') {
      // Accepted wording limit: trailing possessives cannot prove prose rather than an unclosed literal.
      quote = char;
    }
  }
  const projection = chars.join('');
  // Keep clause recognition unchanged, but never let a projected join turn a closed literal's end into an opener.
  // Restore raw closed regions only for ownership lexing, so genuinely outside commands keep their boundaries.
  for (const { start, end } of literals) {
    for (let at = start; at < end; at += 1) chars[at] = unit[at];
  }
  const ownershipText = chars.join('');
  const parsed = commandAttribution(ownershipText, configured);
  const { segments, spans } = parsed;
  const ownership = parsed.complete ? segments.map((tokens, index) => {
    const [start, end] = spans[index];
    let cursor = start;
    let mapped = true;
    const words = [];
    for (const token of tokens) {
      const source = sourceOf(token);
      if (source === null) {
        if (!token.operator && !token.fd && !token.fdDup) mapped = false;
        continue;
      }
      const at = ownershipText.indexOf(source, cursor);
      if (at < cursor || at + source.length > end) { mapped = false; continue; }
      cursor = at + source.length;
      words.push({ start: at, end: cursor, literal: source !== token.text });
    }
    const xargs = parsed.associations[index] !== 'none' || parsed.foreignOutput[index];
    const codeHazards = codes.filter((code) => code.start < end && code.end > start &&
      !literals.some((literal) => literal.start <= code.start && code.end <= literal.end && literal.substitutionFree) &&
      (code.outputShared || code.externalInline.some(Boolean) || code.associations.some((association) => association !== 'none')));
    return { start, end, mapped, words, xargs, codeHazards,
      externalInline: parsed.externalInline[index], carries: carriesStatus(parsed) };
  }) : [];
  return { projection, codes, ownership, literals, complete: parsed.complete,
    trailingHazard: parsed.trailingHazard || parsed.trailingOutput };
}

// Original quote state, not the prose projection: a code wrapper cannot end an already-open literal.
// Unmatched intra-word joins alone supply no closed interval; the existing projection judges unmatched boundaries.
function closedLiterals(unit, codes) {
  const literals = [];
  let quote = null;
  let start = 0;
  for (let at = 0; at < unit.length; at += 1) {
    const code = !quote && codes.find((span) => span.start === at);
    if (code) { at = code.end - 1; continue; }
    const char = unit[at];
    if (char === '\\' && quote !== "'") { at += 1; continue; }
    if (quote) {
      if (char === quote) {
        literals.push({ start, end: at + 1, substitutionFree: lexSubstitutions(unit.slice(start, at + 1)).length === 0 });
        quote = null;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      start = at;
    }
  }
  return literals;
}

function hasXargs(tokens) {
  return tokens.some((token) => typeof token.text === 'string' &&
    path.posix.basename(token.text.replace(/^\(+/u, '')) === 'xargs');
}

// Preserve segment indices: later invocations inform only negative attribution, never positive selection.
function claimCode(content, configured) {
  const parsed = commandAttribution(content, configured);
  const selected = parsed.invocations.findIndex((invocation) => !CHANGES_DIRECTORY.has(invocation.program));
  return { ...parsed, selected };
}

function independentOwnCode(code, counted) {
  const { invocations, selected, associations } = code;
  const ordinary = invocations[selected];
  if (!code.complete || code.trailingHazard || !ordinary || ordinary.negated || ordinary.uncertain || ordinary.dynamic) return false;
  if (code.externalInline[selected] && !carriesStatus(code)) return false;
  if (counted && code.externalInline[selected] && !code.owned[selected]) return false;
  return (!code.outputShared && !associations.some(executableAssociation)) || carriesStatus(code);
}

function bareReason(syntax, source, ownCode = null, counted = false) {
  if (!source) return 'unmapped';
  if (syntax.literals.some((range) => source.start < range.end && source.end > range.start)) return 'literal';
  if (!syntax.complete) return 'unmapped';
  if (syntax.trailingHazard) return 'xargs';
  const segment = syntax.ownership.find((each) => source.start >= each.start && source.end <= each.end);
  const words = segment?.words.filter((word) => source.start < word.end && source.end > word.start) ?? [];
  if (!segment?.mapped || !words.length) return 'unmapped';
  if (words.some((word) => word.literal)) return 'literal';
  if (segment.externalInline && !segment.carries) return 'external-inline';
  return segment.xargs || segment.codeHazards.some((code) => code !== ownCode || !independentOwnCode(code, counted)) ? 'xargs' : null;
}

// The original ranges of `clause` that are the writer's own: [] when it opens with "according to" an outside source,
// else its parts,
// split at a coordinating "and", but those in which an outside source says the command (`said`). A dropped part that
// ends at its list of commands (`ends`) carries the saying into the next part, whose predicate is the source's:
// "the PR body says `npm test` and `vitest run` passed" is all the body's, while in "the issue says `npm test` hangs,
// and `vitest run` passed 3/3" the second part is the writer's. "Fixed the issue reported in the ticket and `npm test`
// passed" keeps its claim.
function ownClause(clause, { said, ends }) {
  if (ACCORDING.test(clause)) return [];
  const parts = splitRanges(clause, /,?\s+and\s+/giu);
  const kept = [];
  let carried = false;
  for (let index = 0; index < parts.length; index += 1) {
    const [start, end] = parts[index];
    const part = clause.slice(start, end);
    const dropped = carried || said.test(part);
    carried = dropped && ends.test(part);
    // A joining "and" stays before a kept part that follows another kept one.
    if (!dropped) {
      if (kept.length && index > 0) kept.push([parts[index - 1][1], start]);
      kept.push([start, end]);
    }
  }
  return kept;
}

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s/u;
// A line that ends a table, beside a blank line and a heading: a block quote, a bullet or a `1.` with text or none after
// it, or a thematic break. Any other number ends one only in a list item (`nested`), where it is the next item, and is a
// row elsewhere. A table stands in a list item when its header is indented or its header's string starts at a list marker.
const TABLE_END = /^\s*(?:>|(?:[-*+]|1[.)])(?:\s|$)|([-*_])(?:\s*\1){2,}\s*$)/u;
const NUMBER_MARKER = /^\s*\d+[.)](?:\s|$)/u;
const endsTable = (line, nested) => TABLE_END.test(line) || (nested && NUMBER_MARKER.test(line));
// The cells of a Markdown table row, split at each `|` but an escaped one, which reads as a plain `|`, and one inside
// backticks.
const cellsOf = (line) => line.trim().replace(/^\|/u, '').replace(/(?<!\\)\|$/u, '')
  .replace(/(\\.|`[^`]*`)|\|/gu, (_, kept) => kept ?? '\n').split('\n').map((cell) => cell.replaceAll('\\|', '|').trim());
const isDelimiterRow = (line = '') => line.includes('|') && cellsOf(line).every((cell) => /^:?-+:?$/u.test(cell));

// A table row's cells, each before its header cell and no more than the header has, as "`npm test` Command, 35 Passed":
// this order reads a count under "Passed", and 35/0 under "Pass/fail" as no failure. A cell's closing `.` or `;` goes,
// and one in a label becomes a comma, so no clause ends at or in a label. An id under "Commit" reads as "commit <id>".
function rowText(cells, labels) {
  return labels.map((label, at) => {
    const cell = (cells[at] ?? '').replace(/(?<![.;])[.;]+$/u, '');
    const value = cell && /^commit$/iu.test(label) ? `commit ${cell}` : cell;
    return `${value} ${label.replace(/[;.](?=\s|$)/gu, ',')}`.trim();
  }).filter(Boolean).join(', ');
}

// The list items, paragraphs, and table rows of `lines`, each one string: a list marker starts one, a blank line or a
// heading ends it, and any other line continues it, as a wrapped line does. A line with a `|` and a delimiter row after
// it opens a table, as GFM has it: each line from there, with a `|` or not, to a blank line, a heading, or a line that
// ends it (endsTable) is a row, and one string with what the table stands under, its header and the paragraph it
// continues, but not with the other rows. A line that ends the table starts its own string.
function units(lines) {
  const out = [];
  let open = null;
  let labels = null;
  let nested = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '' || /^\s{0,3}#/u.test(line)) {
      open = null;
      labels = null;
      continue;
    }
    if (labels && !endsTable(line, nested)) {
      out.push(`${out[open]}, ${rowText(cellsOf(line), labels)}`);
      continue;
    }
    if (labels) open = null;
    labels = null;
    if (open === null || LIST_MARKER.test(line)) {
      out.push(line.trim());
      open = out.length - 1;
    } else {
      out[open] += ` ${line.trim()}`;
    }
    if (line.includes('|') && isDelimiterRow(lines[index + 1])) {
      labels = cellsOf(line.replace(LIST_MARKER, ''));
      nested = /^\s/u.test(line) || LIST_MARKER.test(out[open]);
      index += 1;
    }
  }
  return out;
}

// Whether a row supports a claim at `tree`: the same command, passed with more than 0 passes when it printed a count
// (a run of no tests proves nothing), at that tree when one is given, and with each count the claim states, so a run
// that printed no count, as one whose output went to a file, supports only a claim that states none. The tree is
// the row's full one, or its tracked one only while no untracked code or test file sat beside the run, which it may
// have loaded and the commit lacks. A run whose folder is unknown has null trees, so it is at none that is given, and
// still supports a claim read at any tree, as a subagent's report's: it finished in this session with that count.
const atTree = (run, tree) => tree === null || run.tree === tree || (run.trackedTree === tree && !run.untrackedCode?.length);
const supports = (run, { key, counts }, tree) => run.command === key && run.status === 'passed' && run.pass !== 0
  && atTree(run, tree) && counts.every((count) => count === run.pass);

// Whether a row is of a run that passed with no pass count the record could read, and what a claim that states one is told.
const uncounted = (run) => run.status === 'passed' && typeof run.pass !== 'number';
const COUNT_UNREAD = 'A run of it passed but showed no count the record can read, as when its output goes to a file, so it supports ' +
  'no stated count. Run it again as the only test run of its call, with the runner\'s summary visible in the call\'s output. ' +
  'When that summary holds no count the record can read, as with mocha\'s "12 passing", say it passed and leave the count out.';

// The claims no row of `runs` supports (supports).
export function unsupportedClaims(claims, runs, { tree = null } = {}) {
  return claims.filter((claim) => claim.unresolved || !runs.some((run) => supports(run, claim, tree)));
}

// What a pull request body is told of a run no foreground call can hold. A subagent's own report is not told it: the row
// that command writes names no agent, so it does not support that report.
const OUTLASTS = 'For a run that outlasts the host\'s limit on one call, start `aidrian test run -- <command>` in the background: it records its own result as it ends.';

// What a report is told about `missing` claims: what was looked for and what the record holds. `byTree` says the claims
// are held to a tree, so a run whose folder is unknown is one to run again. `going` says every claim's nearest run may
// still be going (allMayStillRun), so the facts' wait is the one step and the lead to run the command again is left out.
export function claimProblem(missing, runs, { where, byTree = false, going = false }) {
  const unresolved = missing.filter((claim) => claim.unresolved);
  if (unresolved.length) {
    const ordinary = missing.filter((claim) => !claim.unresolved);
    return `${where} contains ${unresolved.length} unverified test-claim occurrence(s): ` +
      `${[...new Set(unresolved.map((claim) => claim.unresolved))].join(', ')} association. ` +
      'A matching ordinary run cannot verify an ambiguous or literal occurrence. State an independent direct claim with its own finished-run evidence.' +
      (ordinary.length ? ` ${claimProblem(ordinary, runs, { where, byTree, going })}` : '');
  }
  const named = [...new Set(missing.map(({ key }) => `\`${key}\``))].join(', ');
  const held = runs.filter((run) => missing.some(({ key }) => run.command === key));
  const counted = (run) => (run.pass === null && run.fail === null ? '' : ` (pass ${run.pass ?? 'unknown'}, fail ${run.fail ?? 'unknown'})`);
  const at = (run) => {
    if (unplaced(run)) return 'in a folder its command does not tell';
    if (run.filesChanged) return 'while its files changed';
    return run.tree ? `at tree ${String(run.tree).slice(0, 12)}` : 'at a tree git could not read';
  };
  const shown = held.slice(-3).map((run) => `${run.status}${counted(run)} ${at(run)}`);
  // A run of the same program with other words, such as other test files, is named, since a claim quotes its run as it ran.
  const runner = (key) => key.split(' ')[0];
  const near = held.length ? [] : [...new Set(runs.filter((run) => missing.some(({ key }) => runner(run.command) === runner(key))).map((run) => run.command))].slice(-3);
  const clip = (command) => (command.length > 120 ? `${command.slice(0, 120)}…` : command);
  const others = near.length ? ` Its runs of \`${runner(missing[0].key)}\` ran other words: ${near.map((command) => `\`${clip(command)}\``).join(', ')}; quote the command as it ran.` : '';
  const record = held.length ? `The record holds ${shown.join('; ')}.` : `The record holds no finished run of it.${others}`;
  const stated = missing.some((each) => each.counts.length) ? 'with the count it states, ' : '';
  const beside = [...new Set(held.flatMap((run) => run.untrackedCode ?? []))];
  const untracked = beside.length
    ? ` Untracked code beside the run, which the commit lacks: ${beside.map((file) => `\`${file}\``).join(', ')}; \`git add\` it, or remove it, and rerun.`
    : '';
  const unknown = byTree && held.some(unplaced)
    ? ` A run's folder could not be told from its command, as with one a variable holds, so that run supports no claim here. ${RUN_PLACED}`
    : '';
  const changed = byTree && held.some((run) => run.filesChanged) ? ` A run whose files changed while it ran is of no commit. ${RUN_STILL}` : '';
  const unread = missing.some(({ key, counts }) => counts.length > 0 && held.some((run) => run.command === key && uncounted(run)))
    ? ` ${COUNT_UNREAD}`
    : '';
  return `${where} says ${named} passed, but no run of it that a shell call finished with a pass, ${stated}` +
    `is on this session's record. ${record}${unread}${untracked}${unknown}${changed} Quote only output a tool returned in this session; a run stopped or still running ` +
    'is "not finished", never a result, and a CI result is quoted from the checks the forge shows.' +
    (going ? '' : ' To get a result, run the command in the foreground to its end, or `aidrian test changed` for the test files this change touches.') +
    (byTree && !going ? ` ${OUTLASTS}` : '');
}

// The facts of the recorded run nearest to a claim no run supports at `tree`: a pass of the command there, else one of
// the same program with other words there, else the command's last pass in a known folder, else its last run. `named()` gives the
// full id of the commit the claim names, or null, used when the run matches its tree; `commitOf(tree)` gives another
// commit's, or null. Only a run that can support a pass claim, at a commit to name, is one to cite. It states what the record holds and composes no line: a record key drops quotes and
// a long one is cut, so the key only names the run.
const CITE = 'Cite one finished run: its command as written in the call that ran it, its counts, and its commit.';
const CITE_UNCOUNTED = 'Cite it with no count: its command as written in the call that ran it, and its commit.';
const NO_COMMIT = 'Commit the files it ran on and cite that commit, or run it at the commit you cite.';
const NO_CITE = 'Report that outcome, or get a passing run.';
// A run whose call came back with no counts and no exit 0 may still be going, and what gets its result on record: wait
// for a run that records its own end, or run the command again as one. The end lines are what test-run.mjs prints.
const NO_RESULT = "its call returned with no counts and no exit 0, as a call does when the host moves its run to the background at the call's time limit, so that run may still be going";
const WAIT_OWN = (name) => `Wait until the host says that run ended and its last line reads \`aidrian test ${name}: exit 0, recorded as passed …\`, then run this gh command again; a second run started meanwhile only slows the first.`;
const RERUN_RECORDED = 'Such a run records nothing when it ends: run it as `aidrian test run -- <the command as written>`, wait until its last line reads `aidrian test run: exit 0, recorded as passed …`, then run this gh command again.';
// Why a run is at no commit whatever git holds, and what to do about it, or null for any other run.
function placeless(run) {
  if (unplaced(run)) return { fact: 'its folder could not be told from its command', advice: RUN_PLACED };
  return run.filesChanged ? { fact: 'its files changed while it ran', advice: RUN_STILL } : null;
}
// Whether a row is of a call that came back with no counts and no exit, in a known folder whose files held still: its
// run may still be going, so the one step is to wait for it or for a run that records its end.
function mayStillRun(run) {
  const counted = typeof run.pass === 'number' || typeof run.fail === 'number';
  return run.status === 'unjudged' && !counted && !run.exitNonzero && !placeless(run);
}
const passed = (run) => run.status === 'passed' && run.pass !== 0;
// The recorded run nearest to a claim of `key` at `tree`, or undefined: see claimFacts.
function nearestRun(key, runs, tree) {
  const own = runs.filter((run) => run.command === key);
  const runner = key.split(' ')[0];
  const others = runs.filter((run) => run.command !== key && run.command.split(' ')[0] === runner);
  const passedHere = (run) => passed(run) && atTree(run, tree);
  return own.findLast(passedHere) ?? others.findLast(passedHere) ?? own.findLast((run) => passed(run) && !placeless(run)) ?? own.at(-1);
}
// Whether every claim's nearest run may still be going, so a deny names only the wait its facts give. `treeOf(claim)`
// is the tree the claim is held to.
export function allMayStillRun(claims, runs, treeOf) {
  return claims.length > 0 && claims.every((claim) => {
    if (claim.unresolved) return false;
    const nearest = nearestRun(claim.key, runs, treeOf(claim));
    return nearest !== undefined && mayStillRun(nearest);
  });
}
export function claimFacts({ key, unresolved }, runs, { tree, commitOf = () => null, named = () => null }) {
  if (unresolved) return `this occurrence is unverified (${unresolved} association), not a failed run. State an independent direct claim with its own evidence.`;
  const nearest = nearestRun(key, runs, tree);
  if (!nearest) {
    return 'the record holds no finished run of it: a run in the background with no `aidrian test run --` before it, inside ' +
      `\`sh -c\` or \`$( )\`, or in another session leaves no row. ${NO_CITE}`;
  }
  const commit = (atTree(nearest, tree) ? named() : null)
    ?? commitOf(nearest.tree) ?? (nearest.untrackedCode?.length ? null : commitOf(nearest.trackedTree));
  const held = typeof nearest.pass === 'number' || typeof nearest.fail === 'number';
  const counts = held ? `${nearest.pass ?? 'unknown'} pass, ${nearest.fail ?? 'unknown'} fail` : 'no counts';
  const unfound = placeless(nearest)?.fact
    ?? "its files' commit not found among HEAD's last 100, or git could not list them";
  const facts = [
    `the nearest recorded run is of \`${nearest.command}\`: ${nearest.status}, ${counts}`,
    commit ? `at commit ${commit}` : unfound,
    ...(nearest.pass === 0 ? ['it recorded zero passes, which supports no pass'] : []),
  ];
  if (mayStillRun(nearest)) {
    const changed = SELF_RECORDED_KEY.test(nearest.command);
    return `${[...facts, NO_RESULT].join('; ')}. ${changed || nearest.records ? WAIT_OWN(changed ? 'changed' : 'run') : RERUN_RECORDED}`;
  }
  if (nearest.status === 'unjudged') {
    facts.push(held ? 'the command exited nonzero despite passing counts' : 'no counts or confirmed successful exit establish a pass');
  }
  const uncited = placeless(nearest)?.advice ?? NO_COMMIT;
  const cite = uncounted(nearest) ? CITE_UNCOUNTED : CITE;
  const citable = commit ? cite : uncited;
  return `${facts.join('; ')}. ${passed(nearest) ? citable : NO_CITE}`;
}
