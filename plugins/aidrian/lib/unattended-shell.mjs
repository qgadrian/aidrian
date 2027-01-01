// What a Bash command writes that the shared lexer's targets (config-guard.mjs writeTargets) leave out, for the write
// allowlist of a session no Human attends (lib/unattended-write.mjs): a target built from a variable, a link a command
// makes, a program that writes its own config, and a write to a review manifest's name. It only reads the command.

import path from 'node:path';

import { PROGRAM_KEYS } from './attempt-clone.mjs';
import { checkDeadline } from './deadline.mjs';
import { expandKnown } from './expand-known.mjs';
import { forgeConfigCommands } from './forges/index.mjs';
import { configForm } from './handoff-guard.mjs';
import { configCommands } from './hosts/index.mjs';
import { readings } from './package-runner.mjs';
import { isFolderIn } from './rules/main-checkout/bash-writes.mjs';
import { WRITERS, written } from './rules/main-checkout/writers.mjs';
import { aidrianArgs, readGit, walkCommands } from './shell-lex.mjs';

// Programs, besides each host's own (hosts/index.mjs configCommands) and the forge CLI's (forges/index.mjs
// forgeConfigCommands), whose subcommands write the user's config, login, or jobs. `valueOptions` are the global options
// that take the next word, skipped before the subcommand.
const SHARED_COMMANDS = Object.freeze([
  { programs: ['npm', 'pnpm', 'yarn'], subcommands: [['config', 'set']], valueOptions: ['--prefix', '--userconfig', '--registry', '-w', '--workspace', '-C', '--dir'] },
  { programs: ['npm'], subcommands: [['set'], ['login'], ['adduser']], valueOptions: ['--prefix', '--userconfig', '--registry', '-w', '--workspace', '--scope'] },
  { programs: ['defaults'], subcommands: [['write'], ['delete'], ['import'], ['rename']], valueOptions: [] },
]);
// The package registry commands that publish, withdraw, or change who owns a package, or log in to do so, which a
// session no Human attends never runs: with a token the session was handed, as by an issue's text, they would publish the
// project's code as the token's owner (docs/providers/claude-code.md#dependency-installs). A script or a raw HTTP call
// that does the same is the accepted residual. `valueOptions` as SHARED_COMMANDS, whose `--opt=value` form is one word;
// `reads`, the forms that only read, which pass; `toolchain`, a leading `+<toolchain>` word read as an option, as
// cargo's; `workspace`, a leading `workspace <name>` skipped, as yarn's.
const NPM_VALUES = ['--prefix', '--userconfig', '--registry', '-w', '--workspace', '-C', '--dir', '--otp', '--tag', '--access', '--scope', '--cwd', '--filter', '-F', '--loglevel'];
const NPM_READS = [['owner', 'ls'], ['owner', 'list'], ['dist-tag', 'ls'], ['dist-tag', 'list'], ['dist-tags', 'ls'], ['dist-tags', 'list'], ['access', 'list'], ['access', 'get']];
const PUBLISH_COMMANDS = Object.freeze([
  { programs: ['npm', 'pnpm', 'yarn', 'bun'], subcommands: [['publish'], ['unpublish'], ['dist-tag'], ['dist-tags'], ['deprecate'], ['owner'], ['access'], ['token']], valueOptions: NPM_VALUES, reads: NPM_READS, workspace: true },
  { programs: ['yarn'], subcommands: [['npm', 'publish'], ['npm', 'tag'], ['npm', 'login'], ['tag'], ['login']], valueOptions: NPM_VALUES, workspace: true },
  { programs: ['bun'], subcommands: [['pm', 'publish']], valueOptions: NPM_VALUES },
  { programs: ['lerna', 'changeset'], subcommands: [['publish']], valueOptions: NPM_VALUES },
  { programs: ['gem'], subcommands: [['push'], ['yank'], ['owner'], ['signin']], valueOptions: ['--host', '-k', '--key', '--otp'] },
  { programs: ['bundle'], subcommands: [['exec', 'rake', 'release']], valueOptions: ['--gemfile'] },
  { programs: ['rake'], subcommands: [['release']], valueOptions: ['-f', '--rakefile', '-C', '--directory'] },
  { programs: ['cargo'], subcommands: [['publish'], ['yank'], ['owner'], ['login']], valueOptions: ['--registry', '--index', '--token', '--manifest-path', '-p', '--package', '-Z', '--config', '-C'], toolchain: true },
  { programs: ['twine'], subcommands: [['upload']], valueOptions: ['-r', '--repository', '--repository-url', '-u', '--username', '-p', '--password'] },
  { programs: ['python', 'python3', 'pipx', 'uvx'], subcommands: [['twine', 'upload']], valueOptions: [] },
  { programs: ['uv'], subcommands: [['publish']], valueOptions: ['--directory', '--project', '--index', '--publish-url', '--token', '-t', '--username', '-u', '--password', '-p'] },
  { programs: ['poetry'], subcommands: [['publish']], valueOptions: ['-C', '--directory', '-P', '--project', '-r', '--repository', '-u', '--username', '-p', '--password'] },
]);
// The launchctl subcommands that only read.
const LAUNCHCTL_READS = new Set(['list', 'print', 'print-disabled', 'print-cache', 'getenv', 'version', 'help', 'blame', 'managerpid', 'manageruid', 'managername', 'error']);
// The options of `git clone`, `git init`, and `git worktree` that take the next word.
const CLONE_VALUES = ['-o', '--origin', '-b', '--branch', '-u', '--upload-pack', '--reference', '--reference-if-able', '--depth', '-c', '--config', '--template', '--separate-git-dir', '-j', '--jobs', '--filter', '--shallow-since', '--shallow-exclude', '--bundle-uri', '--ref-format', '--server-option'];
const INIT_VALUES = ['--template', '--separate-git-dir', '-b', '--initial-branch', '--object-format', '--ref-format'];
const WORKTREE_VALUES = ['-b', '-B', '--reason'];
const LINK_VALUES = ['-t', '--target-directory', '-S', '--suffix'];

// The non-option words of a command's plain arguments.
const plainWords = (args) => args.filter((token) => !token.dynamic).map((token) => token.text);
const operands = (words) => words.filter((text) => !text.startsWith('-'));

// The words of `words` that are no option and no value of one of `valueOptions`, as getopt reads them: `--opt=value`
// carries its value.
function namedWords(words, valueOptions = []) {
  const named = [];
  for (let i = 0; i < words.length; i += 1) {
    if (valueOptions.includes(words[i])) i += 1;
    else if (!words[i].startsWith('-')) named.push(words[i]);
  }
  return named;
}

// `text` with each variable a target may use expanded from the hook's environment (expand-known.mjs).
export const expand = expandKnown;

// Each reading of `text` a target is judged by (expand): one with a variable the line only clears for what a command
// runs, by `env -i`, `env -u`, or a `sudo` reset, read from the hook's environment as well, since the outer shell expands
// it with the session's value first, as in `env -i rm -rf "$HOME/x"`, and a reset in a child leaves later commands
// their value. A target left unread would pass on its names alone, so either reading's denial stands.
const targetReadings = (text, env, command) => [...new Set([expand(text, env, command, { cleared: false }), expand(text, env, command)])];

// What the Bash call `command`, run in `cwd`, writes that writeTargets leaves out, read once:
// { dynamic, links, programs, manifests, removed, text }.
//   - dynamic: each target built from a variable or a command, { text, folder }, `text` as expand gives it.
//   - links: each path a link the command makes points at, { from, to, folder }.
//   - programs: each write a program makes to its own config, { file, folder, text } or { what, text }, with `literal` true
//     for a file the program opens as it is spelled, which is never expanded.
//   - manifests: each target that may be a review manifest's name, { text, folder, how, sources }, with `mode` true for
//     a `mkdir` that sets the folder's mode.
//   - removed: each folder `rmdir` removes, { text, folder }, which no other reader names.
export function shellWrites(command, cwd, env) {
  const found = { dynamic: [], links: [], programs: [], manifests: [], removed: [], text: command };
  for (const { segment, invocation, folder } of walkCommands(command, cwd)) {
    checkDeadline();
    const { program, args } = invocation;
    segment.forEach((token, i) => {
      const next = segment[i + 1];
      if ((token.operator !== '>' && token.operator !== '>>') || !next || next.fdDup || next.operator) return;
      if (next.dynamic && /[$`]/u.test(next.text)) found.dynamic.push(...targetReadings(next.text, env, command).map((text) => ({ text, folder })));
      else found.manifests.push({ text: next.text, folder, how: 'redirect' });
    });
    if (WRITERS.has(program)) {
      const mode = program === 'mkdir' && setsMode(args);
      const dirs = folder === null ? [] : [folder];
      for (const token of written(program, args, WRITERS.get(program), invocation)) {
        // An uncertain joined name (writers.mjs joinedNames) stays only when its destination, expanded, is a folder.
        const unsure = token.joined?.certain === false ? token.joined.into : null;
        const into = unsure ? targetReadings(unsure.text, env, unsure.dynamic ? command : '') : [];
        if (unsure && !into.some((each) => !/[$`*?[{]/u.test(each) && isFolderIn(each, dirs))) continue;
        if (token.dynamic && /[$`]/u.test(token.text)) found.dynamic.push(...targetReadings(token.text, env, command).map((text) => ({ text, folder })));
        else found.manifests.push({ text: token.text, folder, how: program, sources: copySources(program, args), ...(mode ? { mode } : {}) });
      }
    }
    if (program === 'rmdir') {
      for (const token of operandTokens(args)) {
        const texts = targetReadings(token.text, env, token.dynamic ? command : '');
        if (token.dynamic && /[$`]/u.test(token.text)) found.dynamic.push(...texts.map((text) => ({ text, folder })));
        else found.removed.push(...texts.map((text) => ({ text, folder })));
      }
    }
    for (const cleared of [false, true]) found.links.push(...linksOf(program, args, folder, env, command, cleared));
    for (const write of programWrites(segment, invocation, folder)) {
      found.programs.push(...(write.file && !write.literal ? targetReadings(write.file, env, command).map((file) => ({ ...write, file })) : [write]));
    }
  }
  return found;
}

// The words built at run time in each mode change and each git call that makes a folder, which modeTargets
// (handoff-guard.mjs) and subcommandWrites leave out: for a command in which such a word is refused whatever it names.
const MODE_CHANGES = new Set(['chmod', 'chown', 'chgrp']);
const GIT_MAKERS = new Set(['clone', 'init', 'worktree']);
export function builtWords(command, cwd) {
  return walkCommands(command, cwd)
    .filter(({ segment, invocation: { program } }) => MODE_CHANGES.has(program) || (program === 'git' && GIT_MAKERS.has(readGit(segment)?.subcommand)))
    .flatMap(({ invocation }) => invocation.args.filter((token) => token.dynamic && /[$`]/u.test(token.text)).map(({ text }) => text));
}

// Whether a `mkdir` call's arguments set the mode of what it makes: -m, or --mode, alone or in a cluster such as -pm.
const setsMode = (args) => plainWords(args).some((text) => (/^-[A-Za-z]*m/u.test(text) && !text.startsWith('--')) || /^--mode(?:=|$)/u.test(text))
  || args.some((token) => token.dynamic && /^-/u.test(token.text));

// The operands of a call whose options take no value, as rmdir's: every word after `--`, and each one before it that is
// no option.
function operandTokens(args) {
  const at = args.findIndex((token) => !token.dynamic && token.text === '--');
  const before = (at < 0 ? args : args.slice(0, at)).filter((token) => token.dynamic || !token.text.startsWith('-'));
  return at < 0 ? before : [...before, ...args.slice(at + 1)];
}

// The operands `program`, mv or cp, moves or copies: all but its destination.
function copySources(program, args) {
  if (program !== 'mv' && program !== 'cp') return [];
  const words = plainWords(args);
  const named = namedWords(words, LINK_VALUES);
  const directory = words.some((text) => text === '-t' || text.startsWith('--target-directory'));
  return directory ? named : named.slice(0, -1);
}

// The paths each link `ln`, `cp -s` or `cp -l`, or `link`, makes points at: { from, to, folder }, `to` as the link's
// folder resolves a symbolic link's relative target, and the command's folder a hard link's. `link A B` makes a hard
// link to A, as `ln A B` does.
// `cleared` is expand's option: each call is read both ways (targetReadings).
function linksOf(program, args, folder, env, command, cleared) {
  if (program !== 'ln' && program !== 'cp' && program !== 'link') return [];
  const words = args.map((token) => expand(token.text, env, token.dynamic ? command : '', { cleared }));
  if (program === 'link') {
    const [from] = words.filter((text) => text !== '--');
    if (from === undefined) return [];
    return [/[$`]/u.test(from) || path.isAbsolute(from) || folder === null ? { from, to: [from], folder } : { from, to: [path.resolve(folder, from)], folder }];
  }
  const short = words.filter((text) => /^-[A-Za-z]+$/u.test(text)).join('');
  const symbolic = short.includes('s') || words.includes('--symbolic') || words.includes('--symbolic-link');
  if (program === 'cp' && !symbolic && !short.includes('l') && !words.includes('--link')) return [];
  const named = namedWords(words, LINK_VALUES);
  const at = words.indexOf('-t');
  const into = at >= 0 ? words[at + 1] : null;
  const sources = into || named.length === 1 ? named : named.slice(0, -1);
  const destination = into ?? (named.length === 1 ? '.' : named.at(-1));
  return sources.map((from) => {
    if (/[$`]/u.test(from) || path.isAbsolute(from) || folder === null) return { from, to: [from], folder };
    const base = path.resolve(folder, destination);
    const to = symbolic ? [path.resolve(base, from), path.resolve(path.dirname(base), from)] : [path.resolve(folder, from)];
    return { from, to, folder };
  });
}

// Whether the words of a call to `program` run one of the declared subcommands of `each`, { programs, subcommands,
// valueOptions, reads, toolchain, workspace }: its words, past the global options that take a value, start with one, or
// hold one of more than one word in a row, and start with none of its reads.
export function runsDeclared(each, program, words) {
  if (!each.programs.includes(program)) return false;
  let named = namedWords(words, each.valueOptions ?? []);
  if (each.toolchain && named[0]?.startsWith('+')) named = named.slice(1);
  if (each.workspace && named[0] === 'workspace') named = named.slice(2);
  const at = (sub, i) => sub.every((word, j) => named[i + j] === word);
  if ((each.reads ?? []).some((sub) => at(sub, 0))) return false;
  return each.subcommands.some((sub) => at(sub, 0) || (sub.length > 1 && named.some((_, i) => at(sub, i))));
}

// The config each program call in a command writes: `git config` by its scope (configForm), any key that makes git run
// a program (attempt-clone.mjs PROGRAM_KEYS) at any scope, the folders `git worktree add`, `git clone`, and `git init`
// make, the forge CLI's and each host's own config subcommands, SHARED_COMMANDS, PUBLISH_COMMANDS, crontab, and launchctl;
// and the local plan `aidrian plan` edits (planTarget).
function programWrites(segment, invocation, folder) {
  const shown = [invocation.program, ...plainWords(invocation.args)].join(' ').slice(0, 120);
  if (invocation.program === 'git') return gitWrites(readGit(segment), folder, shown);
  const plan = planTarget(invocation, folder, shown);
  if (plan.length > 0) return plan;
  // Through a package runner, each program it may run (package-runner.mjs readings), as `npx codex login` runs codex,
  // and `npx npm publish codex` both npm's publish and codex: the first that writes config counts.
  for (const { program, args: words } of readings(invocation.program, plainWords(invocation.args))) {
    const writes = readingWrites(program, words, shown);
    if (writes.length > 0) return writes;
  }
  return [];
}

// The actions of `aidrian plan` that edit the plan they name.
const PLAN_EDITS = ['set', 'record'];
// Whether the shell passes `token` on as the one word it is written as. The lexer keeps no quotes, so a word the shell
// would expand unquoted counts as expanded: one with a glob, brace, or parenthesis, or a `~` or `=` at its start.
const asWritten = (token) => Boolean(token) && !token.dynamic && !/^[~=]|[*?[\]{}()]/u.test(token.text);

// The plan `aidrian plan set` or `record` edits, whatever project or environment the call names: the word right after the
// action, as the command takes its first operand there, and the path it opens is that word as written (`literal`).
// One rule: a call that may be one of the two is refused unless its subcommand, its action, and its file are each one word
// as written (asWritten), and the file no option, since a word the shell builds may be, or split into, any of them.
function planTarget(invocation, folder, shown) {
  const other = (token, names) => !token || (asWritten(token) && !names.includes(token.text));
  return planCalls(invocation).flatMap(([subcommand, action, file]) => {
    if (other(subcommand, ['plan']) || (asWritten(subcommand) && other(action, PLAN_EDITS))) return [];
    if ([subcommand, action, file].every(asWritten) && !file.text.startsWith('-')) return [{ file: file.text, folder, text: shown, literal: true }];
    return [{ what: 'what may be a local plan `aidrian plan` edits, whose subcommand, action, and file are not each one word written out, the file right after the action, with no variable, glob, brace, parenthesis, or `~`, so which plan it edits cannot be told', text: shown }];
  });
}

// The first three words of each call to aidrian that `invocation` names: run as `aidrian` by any path, or by node, whose
// options may take a value, with a word that is aidrian's script. What a program or script built at run time runs is not read.
function planCalls({ program, args }) {
  if (program === 'aidrian') return [args.slice(0, 3)];
  return args.flatMap((token, at) => (aidrianArgs({ program, args: [token] }) ? [args.slice(at + 1, at + 4)] : []));
}

// The config one program call with the arguments `words` writes, as programWrites reads it, shown as `shown`.
function readingWrites(program, words, shown) {
  const refuse = (what) => [{ what, text: shown }];
  const forge = forgeConfigCommands().find((each) => runsDeclared(each, program, words));
  if (forge) return refuse(forge.what);
  if (configCommands().some((each) => runsDeclared(each, program, words))) return refuse('the host\'s own config');
  if (SHARED_COMMANDS.some((each) => runsDeclared(each, program, words))) return refuse(`the user's config of ${program}`);
  if (PUBLISH_COMMANDS.some((each) => runsDeclared(each, program, words))) return refuse('a package on a registry, or its owners');
  if (program === 'crontab' && !(words.length === 1 && words[0] === '-l')) return refuse('the user\'s scheduled jobs');
  const sub = operands(words)[0];
  if (program === 'launchctl' && sub !== undefined && !LAUNCHCTL_READS.has(sub)) return refuse('the user\'s launch jobs');
  return [];
}

// The writes of one git call (programWrites): what its subcommand makes (subcommandWrites), each file a diff
// option, `git format-patch`, or `git archive` writes its output to (outputTargets), and the file `git bundle create`
// writes (bundleTarget).
function gitWrites(git, folder, shown) {
  if (!git) return [];
  return [...subcommandWrites(git, folder, shown), ...outputTargets(git, folder, shown), ...bundleTarget(git, folder, shown)];
}

// The file `git bundle create` writes: its first word past `create` that is no option, as none of its options
// (-q, --progress, --version=<n>) takes the next word. `-` writes to standard output. A name built at run time, or a
// call that names none, is refused, since where it writes cannot be told.
function bundleTarget(git, folder, shown) {
  if (git.subcommand !== 'bundle' || git.rest[0]?.dynamic || git.rest[0]?.text !== 'create') return [];
  const value = git.rest.slice(1).find((token) => token.dynamic || token.text === '-' || !token.text.startsWith('-'));
  if (value?.text === '-' && !value.dynamic) return [];
  if (!value || value.dynamic) return [{ what: 'a bundle file git writes, whose name is missing or built at run time, so where it writes cannot be told', text: shown }];
  return [{ file: value.text, folder, text: shown }];
}

// The subcommands whose short `-o` names the file or folder they write: format-patch's output folder, archive's file.
const OUTPUT_SHORT = new Set(['format-patch', 'archive']);
// The long options that name where a git call writes its output: `--output`, which every command that takes diff
// options (log, show, diff, diff-tree, range-diff, format-patch) and archive take, and format-patch's folder.
const OUTPUT_LONG = new Set(['--output', '--output-directory']);

// Each file or folder a git call writes its output to, in any spelling: `--output=<file>`, `--output <file>`,
// format-patch's `--output-directory` and `-o`, archive's `-o`, alone, attached (`-o<dir>`), or last in a cluster
// (`-ko <dir>`). A name built at run time is refused, since where it writes cannot be told. A relative name lies in
// `folder`, which walkCommands already resolved through every leading `-C`, so no `-C` is applied again here.
function outputTargets(git, folder, shown) {
  const found = [];
  const rest = git.rest;
  for (let i = 0; i < rest.length; i += 1) {
    const { text } = rest[i];
    if (text === '--') break;
    let value;
    const long = text.startsWith('--') ? text.split('=')[0] : null;
    if (long !== null && OUTPUT_LONG.has(long) && (long === '--output' || git.subcommand === 'format-patch')) {
      value = text.includes('=') ? { text: text.slice(text.indexOf('=') + 1), dynamic: rest[i].dynamic } : rest[i + 1];
    } else if (long === null && OUTPUT_SHORT.has(git.subcommand) && /^-[A-Za-z]*o/u.test(text)) {
      const attached = text.slice(text.indexOf('o') + 1);
      value = attached !== '' ? { text: attached, dynamic: rest[i].dynamic } : rest[i + 1];
    } else continue;
    if (!value || value.dynamic) {
      found.push({ what: 'a file git writes its output to, whose name is missing or built at run time, so where it writes cannot be told', text: shown });
    } else found.push({ file: value.text, folder, text: shown });
  }
  return found;
}

// What one git call's subcommand makes: a config write, a worktree, a clone, or a new repository (gitWrites).
function subcommandWrites(git, folder, shown) {
  const words = git.rest.filter((token) => !token.dynamic).map((token) => token.text);
  const file = (spelled) => ({ file: spelled, folder, text: shown });
  if (git.subcommand === 'config') return configWrites(words, file, shown);
  const separate = words.flatMap((text, i) => {
    if (text === '--separate-git-dir') return words[i + 1] ? [words[i + 1]] : [];
    return text.startsWith('--separate-git-dir=') ? [text.slice('--separate-git-dir='.length)] : [];
  });
  if (git.subcommand === 'worktree') {
    const [action, place, then] = namedWords(words, WORKTREE_VALUES);
    if (action === 'add' && place) return [file(place)];
    return action === 'move' && then ? [file(then)] : [];
  }
  if (git.subcommand === 'clone') return [...cloneTarget(words).map(file), ...separate.map(file)];
  if (git.subcommand === 'init') {
    const [into = '.'] = namedWords(words, INIT_VALUES);
    return [file(words.includes('--bare') ? into : path.join(into, '.git')), ...separate.map(file)];
  }
  return [];
}

// What `git config` with the words `words` writes: a refusal for a key that makes git run a program or an edit of the
// whole file, else the file its scope names.
function configWrites(words, file, shown) {
  const form = configForm(words);
  if (!form.writes) return [];
  const programKey = form.named.some((key) => PROGRAM_KEYS.some(([pattern]) => pattern.test(key.toLowerCase())));
  if (form.any || programKey) return [{ what: 'a git config key that makes git run a program, or a config edit that may set one', text: shown }];
  if (form.scope.file !== null) return [file(form.scope.file)];
  if (form.scope.global) return [{ what: 'the user\'s git config', text: shown }];
  if (form.scope.system) return [{ what: 'the system\'s git config', text: shown }];
  if (form.scope.worktree) return [{ what: 'the worktree\'s git config', text: shown }];
  return [{ what: 'the repository\'s shared git config', text: shown }];
}

// The folder `git clone` with the words `words` makes: the one it names, or the repository's name, with `.git` for a
// bare or mirror clone.
function cloneTarget(words) {
  const [from, into] = namedWords(words, CLONE_VALUES);
  if (into) return [into];
  if (!from) return [];
  const bare = words.includes('--bare') || words.includes('--mirror');
  return [`${path.basename(from.replace(/\/+$/u, '')).replace(/\.git$/u, '')}${bare ? '.git' : ''}`];
}
