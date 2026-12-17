// The substitute full autonomy offers for one floor (docs/config.md#full-autonomy): the Human's sign-off of the built-in
// harness-config flow, which merge trust asks for while either branch's review runs a command of the project's
// (merge-trust.mjs runsCommand), even when github.autoMerge.includePolicyFiles lets the reviewer sign it otherwise.
// With full autonomy on, a mechanical check of the config change stands in: the pull request's config, at its exact
// head, differs from its base's only by new review.visual.targets entries and new review.flows entries, at least one, each
// carrying only allow-listed fields; it changes no other policy file and no file a review command names. Deterministic:
// parsed JSON and file lists, no model. The review step (step.mjs) records the substitute it used in the record's `substitutes`; `aidrian pr auto-merge`
// and the merge guard decide it again from the forge, and the gate's line names it.

import path from 'node:path';
import { configFromText } from '../config.mjs';
import { isObject } from '../fs.mjs';
import { resolveFullAutonomy } from '../full-autonomy.mjs';
import { branchConfig, movedPointer } from '../pr-auto-merge.mjs';
import { foldPath, isPolicyPath, strictConfigPathIn } from '../project.mjs';
import { policyFilesLifted, runsCommand } from './merge-trust.mjs';

export const POLICY_SUBSTITUTE = 'policy-weakens-nothing';

// The fields a new review.visual.targets entry may carry: the files and routes it captures, and a subset of the locales
// review.visual already lists. `base` and `variants` pick the signed-in session the login command gives a capture, so
// they wait for the Human, as does any key the schema adds later until it is listed here.
export const TARGET_FIELDS = Object.freeze(['files', 'routes', 'routeFrom', 'locales']);

// The fields a new review.flows entry may carry. Each only adds review: which files select the flow, its tests, the
// checks it requires, its invariants, its reviewers, who signs it, and its content probes. None runs a command; a field
// the schema adds later waits for the Human until it is listed here.
export const FLOW_FIELDS = Object.freeze(['files', 'added', 'tests', 'checks', 'invariants', 'require', 'signoff', 'content']);

// The first dotted path where the parsed JSON values `a` and `b` differ, or null when they are equal: arrays by order,
// objects by their keys whatever their order.
export function jsonDifference(a, b, at = '') {
  const here = at || 'the config';
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return here;
    for (const [i, each] of a.entries()) {
      const found = jsonDifference(each, b[i], `${at}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (isObject(a) || isObject(b)) {
    if (!isObject(a) || !isObject(b)) return here;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const path = at ? `${at}.${key}` : key;
      if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key)) return path;
      const found = jsonDifference(a[key], b[key], path);
      if (found) return found;
    }
    return null;
  }
  return Object.is(a, b) ? null : here;
}

const visualOf = (config) => (isObject(config.review) && isObject(config.review.visual) ? config.review.visual : {});
const flowsOf = (config) => (isObject(config.review) ? config.review.flows ?? {} : {});
const extraField = (entry, fields) => Object.keys(entry).find((key) => !fields.includes(key));

// The indexes of the targets `head` appends to `base`'s review.visual.targets, or a string saying why it is no pure append.
function addedTargets(base, head) {
  const before = visualOf(base).targets ?? [];
  const after = visualOf(head).targets ?? [];
  if (!Array.isArray(before) || !Array.isArray(after)) return 'review.visual.targets is not a list on both sides';
  if (after.length < before.length) return 'it removes an entry of review.visual.targets';
  const changed = jsonDifference(before, after.slice(0, before.length), 'review.visual.targets');
  if (changed) return `it changes ${changed}, an entry the base already holds`;
  const added = [];
  for (let i = before.length; i < after.length; i += 1) {
    if (!isObject(after[i])) return `review.visual.targets[${i}] is not an object`;
    const extra = extraField(after[i], TARGET_FIELDS);
    if (extra) return `the new review.visual.targets[${i}] sets ${JSON.stringify(extra)}, which is not one of ${TARGET_FIELDS.join(', ')}`;
    added.push(i);
  }
  return added;
}

// The ids of the flows `head` adds to `base`'s review.flows, or a string saying why it does more than add.
function addedFlows(base, head) {
  const before = flowsOf(base);
  const after = flowsOf(head);
  if (!isObject(before) || !isObject(after)) return 'review.flows is not an object on both sides';
  for (const id of Object.keys(before)) {
    if (!Object.hasOwn(after, id)) return `it removes review.flows.${id}`;
    const changed = jsonDifference(before[id], after[id], `review.flows.${id}`);
    if (changed) return `it changes ${changed}, a flow the base already holds`;
  }
  const added = [];
  for (const id of Object.keys(after).filter((each) => !Object.hasOwn(before, each))) {
    if (!isObject(after[id])) return `the new review.flows.${id} is not an object`;
    const extra = extraField(after[id], FLOW_FIELDS);
    if (extra) return `the new review.flows.${id} sets ${JSON.stringify(extra)}, which is not one of ${FLOW_FIELDS.join(', ')}`;
    added.push(id);
  }
  return added;
}

// `config` with the two lists the check lets grow taken out, for the compare of everything else.
function rest(config) {
  const copy = structuredClone(config);
  copy.review = isObject(copy.review) ? copy.review : copy.review ?? {};
  if (isObject(copy.review)) {
    delete copy.review.flows;
    if (isObject(copy.review.visual)) delete copy.review.visual.targets;
  }
  return copy;
}

// Whether the change from the parsed config `base` to the parsed config `head` weakens nothing: { targets, flows }, the
// indexes of the targets and the ids of the flows it adds, or { problem }. Only appending to review.visual.targets and
// adding to review.flows passes, each new entry with allow-listed fields alone (TARGET_FIELDS, FLOW_FIELDS); any other
// difference, a ceiling key and the required checks among them, fails.
export function weakensNothing(base, head) {
  if (!isObject(base) || !isObject(head)) return { problem: 'a config is not a JSON object' };
  const targets = addedTargets(base, head);
  if (typeof targets === 'string') return { problem: targets };
  const flows = addedFlows(base, head);
  if (typeof flows === 'string') return { problem: flows };
  const other = jsonDifference(rest(base), rest(head));
  if (other) return { problem: `it changes ${other}, which only the Human lets merge` };
  return { targets, flows };
}

// The plain characters: a command line made of them alone splits on spaces and tabs into the words a shell runs, with no
// quote, escape, variable, glob, substitution, redirect, separator, or any other character a shell gives a meaning.
// Any other line cannot be read, and neither can an exec reviewer's word that holds another character: such a word, as
// code attached to a flag (`-c'print(1)'`), may be code its program runs, not a path.
const PLAIN_LINE = /^[A-Za-z0-9_./:=@%+, \t-]*$/u;

// Programs whose words do not tell the files they read, so a command that runs one fails the check, wherever the word
// stands in it: a shell, which runs a command line given as an argument (`sh -c "node x.mjs"`) or read from a script;
// env and xargs, which run their operands or their input as a command (`env -S` splits a string into one); a package
// manager or make, which runs a script line of package.json or a Makefile; and awk and sed, whose program is an argument
// and may run a command. The check never reads the inner line: refusing it keeps the Human's sign-off.
export const RUNS_COMMAND_LINES = Object.freeze([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'csh', 'tcsh', 'fish', 'busybox', 'pwsh', 'powershell', 'cmd', 'nu',
  'env', 'xargs', 'npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'make', 'gmake', 'awk', 'gawk', 'mawk', 'nawk', 'sed',
]);

// Interpreters that run code given inline, each with the words that take it: a long flag, alone or as `--flag=code`; a
// short flag, alone, in a cluster such as `-pe`, or with its code attached, as `-cprint` or `-Bcimport x`; or a
// subcommand, as `deno eval`. Such a command fails the check when one of those words follows the interpreter.
export const INLINE_CODE = Object.freeze({
  node: ['-e', '--eval', '-p', '--print'], nodejs: ['-e', '--eval', '-p', '--print'], deno: ['eval'],
  python: ['-c'], pypy: ['-c'], ruby: ['-e'], perl: ['-e', '-E'], php: ['-r'], lua: ['-e'], luajit: ['-e'], rscript: ['-e'], osascript: ['-e'],
});

// A word's program name: its base name, in lower case, without `.exe` or a trailing version, so `/usr/bin/python3.12`
// reads as python and `bash5` as bash.
const programOf = (word) => path.posix.basename(word.replaceAll('\\', '/')).toLowerCase().replace(/\.exe$/u, '').replace(/[0-9.]+$/u, '');

// Whether `word` gives one of `flags`, as INLINE_CODE spells them. A short flag counts in the run of letters after a
// word's single `-`, whatever follows it: an interpreter reads the rest of the word as the flag's code, so `-c'x'`,
// `-cprint`, and `-Bcimport x` all give `-c`. A letter of an operand another flag takes, as `-Xpycache_prefix`, counts
// too, and keeps the Human: the check fails closed.
const inlineFlag = (word, flags) => flags.some((flag) => {
  if (flag.startsWith('--')) return word === flag || word.startsWith(`${flag}=`);
  if (flag.startsWith('-')) return /^-(?!-)/u.test(word) && /^-[A-Za-z]*/u.exec(word)[0].includes(flag.slice(1));
  return word === flag;
});

// Why the words `words` of one command cannot be read for the files it names, or null: a program of RUNS_COMMAND_LINES,
// or an interpreter of INLINE_CODE followed by a word that gives it code.
function runsCode(words) {
  for (const [at, word] of words.entries()) {
    const program = programOf(word);
    if (RUNS_COMMAND_LINES.includes(program)) return `runs ${JSON.stringify(word)}, which takes a command line or a script the words do not show`;
    const flags = Object.hasOwn(INLINE_CODE, program) ? INLINE_CODE[program] : null;
    const inline = flags && words.slice(at + 1).find((each) => inlineFlag(each, flags));
    if (inline) return `runs ${JSON.stringify(word)} with ${JSON.stringify(inline)}, which takes code the words do not show`;
  }
  return null;
}

// The words of `review`'s commands that may name a file: { words }, or { unreadable, why }, the first command the check
// cannot read and why. An exec reviewer's command is an argument list, each element one word as it is, never split
// again; a shell line (the plan command, the visual login and preview) is split on blanks, and any line PLAIN_LINE
// refuses cannot be read. A command that runs a shell, a launcher, or inline code (runsCode) cannot be read either, nor
// can an exec reviewer whose word holds a character PLAIN_LINE refuses. A word holding `=`, as `--config=x` or `VAR=x`,
// gives its value after the first `=` as a word too. Every word counts, flags and program names included.
export function commandWords(review) {
  const reviewers = Object.values(isObject(review?.reviewers) ? review.reviewers : {});
  const lines = [review?.planCommand, review?.visual?.login, review?.visual?.preview].filter((line) => typeof line === 'string');
  const unreadable = lines.find((line) => !PLAIN_LINE.test(line));
  if (unreadable !== undefined) return { unreadable, why: 'holds a character a shell gives a meaning, so the files it names cannot be told' };
  const commands = [
    ...lines.map((line) => ({ text: line, words: line.split(/[ \t]+/u).filter((word) => word !== '') })),
    ...reviewers.filter((each) => Array.isArray(each?.command)).map((each) => {
      const words = each.command.filter((word) => typeof word === 'string');
      return { text: words.join(' '), words };
    }),
  ];
  for (const { text, words } of commands) {
    const why = runsCode(words);
    if (why) return { unreadable: text, why: `${why}, so the files it reads cannot be told` };
  }
  for (const { text, words } of commands) {
    const odd = words.find((word) => !PLAIN_LINE.test(word));
    if (odd !== undefined) return { unreadable: text, why: `holds the word ${JSON.stringify(odd)}, with a character a shell gives a meaning, which may be code, so the files it names cannot be told` };
  }
  const words = commands.flatMap((command) => command.words);
  return { words: words.flatMap((word) => (word.includes('=') ? [word, word.slice(word.indexOf('=') + 1)] : [word])).filter((word) => word !== '') };
}

// Where `word` points from the project's folder: its path with `.` and `..` resolved and no leading `./` or trailing
// slash, folded as a disk that ignores case reads it; '' for the folder itself, which holds every file; or null for a
// path that leaves the folder, absolute or climbing above it, which may name any file.
export function wordPath(word) {
  if (word.startsWith('/')) return null;
  const normal = path.posix.normalize(word).replace(/\/+$/u, '');
  if (normal === '..' || normal.startsWith('../')) return null;
  return normal === '.' ? '' : foldPath(normal);
}

// Why a review command of `configs` may name one of the changed files `files` ({ path }, from the top of the repository,
// read from the project's folder `prefix`), or null: a shell line the check cannot read, a word that leaves the
// project's folder, or a word that names a changed file or a folder holding one. Fails closed.
function commandProblem(files, configs, prefix) {
  for (const config of configs) {
    const { words, unreadable, why } = commandWords(config?.review);
    if (unreadable !== undefined) return `a command of the project's review, ${JSON.stringify(unreadable)}, ${why}`;
    for (const word of words) {
      const at = wordPath(word);
      if (at === null) return `a command of the project's review names ${JSON.stringify(word)}, a path outside the project's folder, which may be any changed file`;
      const hit = files.find(({ path: file }) => {
        if (!file.startsWith(prefix)) return false;
        const rel = foldPath(file.slice(prefix.length));
        return at === '' || rel === at || rel.startsWith(`${at}/`);
      });
      if (hit) return `it changes ${JSON.stringify(hit.path)}, which a command of the project's review names as ${JSON.stringify(word)}`;
    }
  }
  return null;
}

// Whether the changed files `files` ({ path }) hold `configFile`, the config the check compares, by its fold.
const changesConfig = (files, configFile) => typeof configFile === 'string' && files.some(({ path: file }) => foldPath(file) === foldPath(configFile));

// Whether the substitute can matter for a merge under `configs`, the default branch's and the base's: the includePolicyFiles
// lift counts on every one, and a command of the project's review keeps the harness-config flow the Human's.
export const substituteApplies = (configs) => policyFilesLifted(configs) && configs.some((config) => runsCommand(config?.review ?? {}));

// The substitute for the Human's harness-config sign-off, or why it does not stand: { substitute } or { problem }.
// `autonomy` is resolveFullAutonomy's answer, `configs` the default branch's and the base's configs as the forge holds
// them, `change` { base, head }, the two parsed configs the pull request's base commit and head commit hold, or a string
// saying why they could not be read, `files` the changed files from the top of the repository, `prefix` the project's
// folder, `configFile` the config `change` compares and `policyFiles` the other paths the gate reads policy from, each
// from the top of the repository, and `head` and `base` the two commits. It stands only when the pull request changes
// that config, adds at least one visual target or flow to it, and changes no other policy file (project.mjs
// isPolicyPath). The substitute is { kind, head, base, targets, flows }.
export function policySubstitute({ autonomy, configs, change, files, prefix = '', configFile, policyFiles = [], head, base }) {
  if (!autonomy?.on) return { problem: `full autonomy is off (${autonomy?.why ?? 'it was not read'})` };
  if (configs.some((config) => typeof config?.github?.reviewer !== 'string' || config.github.reviewer === '')) {
    return { problem: 'no review bot is set (github.reviewer), and no substitute stands without one' };
  }
  if (!policyFilesLifted(configs)) return { problem: 'github.autoMerge.includePolicyFiles with includeGuardedPaths does not count on both branches' };
  const moved = movedPointer(files, prefix);
  if (moved) return { problem: `it changes ${JSON.stringify(moved.path)}, the pointer file` };
  if (!changesConfig(files, configFile)) return { problem: `it does not change ${JSON.stringify(configFile ?? 'the config')}, so no config change stands in for the Human` };
  const other = files.find(({ path: file }) => isPolicyPath(file, policyFiles) && foldPath(file) !== foldPath(configFile));
  if (other) return { problem: `it changes ${JSON.stringify(other.path)}, a policy file the check does not compare` };
  const named = commandProblem(files, configs, prefix);
  if (named) return { problem: named };
  if (typeof change === 'string') return { problem: change };
  const verdict = weakensNothing(change.base, change.head);
  if (verdict.problem) return { problem: verdict.problem };
  if (!verdict.targets.length && !verdict.flows.length) return { problem: `it adds no review.visual.targets entry and no review.flows entry to ${configFile}, so no config change stands in for the Human` };
  return { substitute: { kind: POLICY_SUBSTITUTE, head, base, targets: verdict.targets, flows: verdict.flows } };
}

// The config text `text` of `file` parsed for the check, or a string saying why it cannot be: it must parse as a config
// with no error, so a new entry the schema refuses, which drops its whole group, never passes.
function parsedConfig(text, file, where) {
  if (typeof text !== 'string') return `${where} holds no ${file}`;
  const errors = [];
  configFromText(text, file, errors);
  if (errors.length) return `the config at ${where} has an error: ${errors[0]}`;
  try {
    return JSON.parse(text);
  } catch {
    return `the config at ${where} does not parse`;
  }
}

// The configs the pull request `pr` ({ repo, host, head, baseOid }) holds at its base commit and its head commit, read
// from the forge by those SHAs, each located by its pointer with strictConfigPathIn, as headPolicyProblem reads the head's:
// { base, head } parsed, or a string saying why they cannot be told. Both must sit at `policies.configFile`.
export function forgeConfigChange(forge, pr, policies, prefix = '') {
  const read = (sha, label) => {
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/iu.test(sha)) return `the ${label} commit is not known`;
    const seen = [];
    let text;
    try {
      text = branchConfig(forge, pr, `${label} ${sha.slice(0, 7)}`, prefix, { ref: sha, seen, locate: strictConfigPathIn, parse: (each) => each });
    } catch (error) {
      return `the config at the ${label} cannot be read (${String(error?.message ?? error).split('\n')[0]})`;
    }
    if (seen.at(-1)?.toLowerCase() !== String(policies.configFile).toLowerCase()) return `the config at the ${label} is not ${JSON.stringify(policies.configFile)}`;
    return parsedConfig(text, seen.at(-1), `the ${label} ${sha.slice(0, 7)}`);
  };
  const base = read(pr.baseOid, 'base');
  if (typeof base === 'string') return base;
  const head = read(pr.head, 'head');
  return typeof head === 'string' ? head : { base, head };
}

// The substitute for a merge no Human asks for, decided from the forge: null when it cannot matter (substituteApplies),
// or when the pull request does not change the config at `policies.configFile`, so the Human signs as before; else
// policySubstitute's answer, with full autonomy read for `project` from `policies`, branchPolicies' answer, and the
// configs from the forge by forgeConfigChange. `pr` is { repo, host, head, base, baseOid }; `files` the changed files.
// `aidrian pr auto-merge` (pr-auto-merge.mjs) and the merge guard (rules/github/merge-review.mjs) both ask it.
export function policySubstituteFor({ forge, pr, policies, project, files, prefix = '' }) {
  const configs = [policies.policy, policies.basePolicy];
  if (!substituteApplies(configs) || !changesConfig(files, policies.configFile)) return null;
  let autonomy;
  try {
    autonomy = resolveFullAutonomy({ project, policies, base: pr.base });
  } catch (error) {
    autonomy = { on: false, why: String(error?.message ?? error).split('\n')[0] };
  }
  const change = autonomy.on ? forgeConfigChange(forge, pr, policies, prefix) : null;
  return { ...policySubstitute({ autonomy, configs, change, files, prefix, configFile: policies.configFile, policyFiles: policies.policyFiles, head: pr.head, base: pr.baseOid }), autonomy: autonomy.on };
}

// The substitute the review step weighs, decided from git: null when it cannot matter under the base's `committed`
// config, or when the pull request does not change the config `file`; else policySubstitute's answer. `autonomy` is a
// function that resolves full autonomy, called only then; `readAt(commit)` gives the config text at a commit; `base` is
// the merge base and `head` the reviewed head; `file` is the config's path from the project root. `wholeChange()` gives
// { files, prefix }: every file the pull request changes from `base` to `head` in the whole repository, as { path }
// from its top, and the project's folder from that top. It is never the step's own list, which leaves out a sibling
// project's files and, for a merge from the base, the files the pull request changed before it, so the check sees each
// policy file and command script the pull request changes. A list git cannot give grants no substitute.
export function stepSubstitute({ autonomy, committed, wholeChange, readAt, base, head, file }) {
  if (!substituteApplies([committed])) return null;
  let files;
  let prefix;
  try {
    ({ files, prefix } = wholeChange());
    if (!Array.isArray(files) || typeof prefix !== 'string') throw new Error('git gave no list or no project folder');
  } catch (error) {
    return { problem: `the pull request's whole change could not be read from git (${String(error?.message ?? error).split('\n')[0]}), so no substitute stands` };
  }
  const configFile = `${prefix}${file}`;
  if (!changesConfig(files, configFile)) return null;
  let resolved;
  try {
    resolved = autonomy();
  } catch (error) {
    resolved = { on: false, why: String(error?.message ?? error).split('\n')[0] };
  }
  const read = (commit, label) => parsedConfig(readAt(commit), file, `the ${label} ${String(commit).slice(0, 7)}`);
  const before = resolved.on ? read(base, 'base') : null;
  const after = resolved.on && typeof before !== 'string' ? read(head, 'head') : null;
  const unread = [before, after].find((each) => typeof each === 'string');
  const change = unread ?? { base: before, head: after };
  return policySubstitute({ autonomy: resolved, configs: [committed], change, files, prefix, configFile, policyFiles: [configFile], head, base });
}
