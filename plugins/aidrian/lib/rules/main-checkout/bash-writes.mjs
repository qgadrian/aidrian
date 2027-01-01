// Every path a Bash command writes, read from the shell text, for the main-checkout rule and the config guard.

import path from 'node:path';

import { checkDeadline } from '../../deadline.mjs';
import { isDirectory, joinSpelled } from '../../fs.mjs';
import { innerShell, isLongOption, lexInputs, lexSteps, lineShell, readGit, readInvocation, shellExecution, SUBSTITUTION_DEPTH_LIMIT } from '../../shell-lex.mjs';
import { cdChange, directoryChange, subshells } from './directory-change.mjs';
import { expandHome, isHomeWord, WRITERS, written } from './writers.mjs';

// git subcommands whose every path is written: git mv removes its sources, git rm its paths.
const GIT_WRITERS = new Map([
  ['mv', new Set()],
  ['rm', new Set(['--pathspec-from-file'])],
]);
// git subcommands that put back a path's content, which bashWrites counts only when asked (`restores`): the main-checkout
// rule lets them discard changes, while the config guard must see a gate file restored to an older version.
const GIT_RESTORERS = new Map([
  ['checkout', new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file'])],
  ['restore', new Set(['-s', '--source', '--conflict', '--pathspec-from-file'])],
]);

// Every path a Bash command writes with certainty, resolved against `cwd`. Commands are read in the order they run: a
// relative target after a `cd` is dropped, and one before it stays. A command substitution runs in a shell of its own,
// which starts where its command runs; a `cd` inside it moves nothing outside it.
export function bashTargets(command, cwd) {
  return bashWrites(command, cwd).flatMap(({ files }) => files);
}

// Most folders bashWrites follows the shell through; past it, the shell's folder counts as unknown.
const FOLDERS_LIMIT = 16;

// Every target a Bash command writes, as { text, files, unsure }: `text` as the command names it, `files` the absolute
// paths it can be, as spelled from each folder, with no `..` folded away (fs.mjs joinSpelled), and `unsure` when the shell may be in a folder no path names, as after `cd "$dir"`. `globs` keeps a
// target with a glob, which bashTargets drops, as { text, files: [], dirs, unsure, glob: true }, `dirs` the folders it
// is relative to; `restores` counts git
// checkout -- and git restore as writes; `expansions` keeps a target with a `$` or a backtick, which every other read
// drops, as { text, files: [], dirs, unsure, expansion: true }.
// Every record also has `program`, what writes it: the program's name, `>` or `>>` for a redirection, or `git <sub>`;
// `cds`, the directory changes before it on its line, inline shells' callers included, each
// { from, to, program, shown }: `from` the folders before the change, `to` its folder token (null for none, `-`, `+N`,
// or `popd`), and `shown` the change as a deny reason names it; and `via`, the folder tokens of each `env -C` or git
// `-C` that moved the target after the last of them, in order; `quotedTilde`, the lexer's mark of a quoted or escaped
// leading `~`; for a word whose leading `~` is the home folder (writers.mjs isHomeWord), `tilde`, the word as spelled; and
// `scope`, the shell that expands the word (shell-lex.mjs lineShell): an `sh -c` string's own, started by its call.
// By default a `cd` makes the shell's folder unknown, as bashTargets reads it. `followCd` follows each `cd` to a named
// folder, and, since a `cd` that fails leaves the shell where it was, keeps the folders before it as well. `shells` also
// reads the command line of each `sh -c` or `bash -c`, which, like a substitution, starts where its command runs.
// `shellInputs` separately reads attached input bodies of stdin-reading shells, at the command's own wrapper folder.
// It enumerates lexInputs bodies conservatively, not final descriptor precedence or input supplied by a pipeline.
export function bashWrites(command, cwd, { followCd = false, shells = false, shellInputs = false, restores = false, globs = false, expansions = false } = {}) {
  const targets = [];
  const visit = (line, place, depth, scope) => {
    // The shell's place before each subshell the line opens, which its end gives back (directory-change.mjs subshells).
    const outer = [];
    let closing = 0;
    const inputs = shellInputs ? lexInputs(line).inputs : [];
    for (const [index, { segment, substitutions }] of lexSteps(line).entries()) {
      // Under the agent gate hook's time budget (lib/deadline.mjs); a no-op elsewhere.
      checkDeadline();
      for (; closing > 0 && outer.length; closing -= 1) place = outer.pop();
      const { opens, closes } = subshells(segment);
      for (let n = 0; n < opens; n += 1) outer.push(place);
      closing = closes;
      if (depth < SUBSTITUTION_DEPTH_LIMIT) for (const body of substitutions) visit(body, place, depth + 1, scope);
      segment.forEach((token, i) => {
        const next = segment[i + 1];
        if ((token.operator === '>' || token.operator === '>>') && next && !next.fdDup && !next.operator) targets.push({ token: next, place, program: token.operator, scope });
      });
      const invocation = readInvocation(segment);
      const { program, args, chdir } = invocation;
      // A wrapper's directory change moves the command's own paths, never the shell's redirections above.
      const own = chdir === null ? place : within(place, chdir);
      if (WRITERS.has(program)) for (const token of written(program, args, WRITERS.get(program), invocation)) targets.push({ token, place: own, program, scope });
      else if (program === 'git') targets.push(...gitWritten(segment, own, restores).map((each) => ({ ...each, scope })));
      const mode = shellExecution(invocation);
      if (shells && depth < SUBSTITUTION_DEPTH_LIMIT && mode.kind === 'inline') visit(mode.operand.text, own, depth + 1, innerShell(scope, mode.operand.text, invocation.environment));
      else if (shellInputs && depth < SUBSTITUTION_DEPTH_LIMIT && mode.kind === 'stdin') {
        // Inputs belong to the opener's original segment, not the execution-order substitution step.
        // A terminal substitution-only step has no matching input segment.
        for (const body of inputs[index] ?? []) visit(body, own, depth + 1, innerShell(scope, body, invocation.environment));
      }
      const directory = directoryChange(invocation);
      if (directory) {
        const change = cdChange(directory, place.dirs);
        place = { ...(followCd ? moved(place, change.to, true) : UNKNOWN), cds: [...place.cds, change], via: [] };
      }
    }
  };
  visit(command, { dirs: [cwd], unsure: false, cds: [], via: [] }, 0, lineShell(command));
  return targets
    .filter(({ token }) => (!token.dynamic || (globs && !/[$`]/u.test(token.text)) || (expansions && /[$`]/u.test(token.text))) && token.text !== '')
    .filter(({ token, place }) => !token.joined || token.joined.certain || intoFolder(token.joined.into, place.dirs))
    .map(({ token, place: { dirs, unsure, cds, via }, program, scope }) => {
      const { dynamic } = token;
      const text = expandHome(token);
      const marks = { quotedTilde: token.quotedTilde === true, scope, ...(isHomeWord(token) ? { tilde: token.text } : {}) };
      if (dynamic && /[$`]/u.test(text)) return { text, files: [], dirs, unsure, expansion: true, cds, via, program, ...marks };
      if (dynamic) return { text, files: [], dirs, unsure, glob: true, cds, via, program, ...marks };
      if (path.isAbsolute(text)) return { text, files: [text], unsure: false, cds, via, program, ...marks };
      return { text, files: dirs.map((dir) => joinSpelled(dir, text)), unsure, cds, via, program, ...marks };
    });
}

// Whether the destination token `into` of a joined name (writers.mjs joinedNames) is a folder on the disk, from the
// shell's folders `dirs`, so a rename onto a path that is no folder yields no joined name. One built at run time is none.
const intoFolder = (into, dirs) => !into.dynamic && isFolderIn(expandHome(into), dirs);

// Whether the path `text` is a folder on the disk, absolute or from one of the folders `dirs`: one stat each, under the
// guards' deadline. A relative path with no folder to read it from is none. unattended-shell.mjs shellWrites asks it of
// a destination it expanded.
export function isFolderIn(text, dirs) {
  checkDeadline();
  return path.isAbsolute(text) ? isDirectory(text) : dirs.some((dir) => isDirectory(path.resolve(dir, text)));
}

// The shell's folder once a `cd` may have moved it anywhere: no folder is certain.
const UNKNOWN = Object.freeze({ dirs: [], unsure: true });

// Where a command runs after a wrapper's `env -C` or git's `-C` to the token `to`: the shell's own directory changes
// stay, and `via` records the move after the last of them.
function within(place, to) {
  return { ...moved(place, to), cds: place.cds, via: [...place.via, to ?? { text: '', dynamic: true }] };
}

// Where the shell can be after a directory change to the token `to` from `place`: { dirs, unsure }. A missing or
// dynamic `to` reaches an unknown folder. `mayFail` keeps the folders before the change too.
function moved(place, to, mayFail = false) {
  const kept = mayFail ? place.dirs : [];
  let reached;
  if (!to || to.dynamic) reached = UNKNOWN;
  else if (path.isAbsolute(to.text)) reached = { dirs: [to.text], unsure: false };
  else reached = { dirs: place.dirs.map((dir) => path.resolve(dir, to.text)), unsure: place.unsure };
  const dirs = [...new Set([...kept, ...reached.dirs])];
  const unsure = reached.unsure || (mayFail && place.unsure) || dirs.length > FOLDERS_LIMIT;
  return { dirs: dirs.slice(0, FOLDERS_LIMIT), unsure };
}

// git mv and git rm, and with `restores` git checkout and git restore: every path they name, resolved from `git -C`, which moves them as a wrapper's directory change does.
function gitWritten(segment, place, restores) {
  const call = readGit(segment);
  const writers = restores ? new Map([...GIT_WRITERS, ...GIT_RESTORERS]) : GIT_WRITERS;
  if (!call || !writers.has(call.subcommand)) return [];
  let at = place;
  call.globals.forEach((token, i) => {
    const value = call.globals[i + 1];
    if (token.text === '-C' && value) at = within(at, value);
  });
  let { rest } = call;
  // git checkout writes paths only after `--`; before it a word may be a branch. git restore --staged alone writes the index.
  const dashes = rest.findIndex((token) => token.text === '--');
  if (call.subcommand === 'checkout') rest = dashes === -1 ? [] : rest.slice(dashes);
  const has = (letter, long, shortest) => rest.some(({ text }) => isLongOption(text, long, shortest) || (/^-[A-Za-z]+$/u.test(text) && text.includes(letter)));
  if (call.subcommand === 'restore' && has('S', '--staged', '--st') && !has('W', '--worktree', '--w')) return [];
  // git mv moves as mv does, into a folder by the name of each source too.
  const program = call.subcommand === 'mv' ? 'mv' : 'git';
  return written(program, rest, writers.get(call.subcommand)).map((token) => ({ token, place: at, program: `git ${call.subcommand}` }));
}
