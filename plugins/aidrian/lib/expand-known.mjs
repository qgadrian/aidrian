// The variables a guard reads in a write target from the hook's environment, which the session's shell starts with,
// for the main-checkout rule and the unattended write allowlist. Its own module, not fs.mjs, because it reads the line
// through shell-lex.mjs and fs.mjs stays a leaf of Node built-ins. No dependencies: this file runs from the installed
// plugin, which has no node_modules.
//
// One model serves every reader: a word is expanded by the shell that runs its command (shell-lex.mjs lineShell), and
// only what reaches that shell counts. The line's first shell has the session's variables, less any the line assigns, and
// with or without any it unsets. A shell an `sh -c` string or a heredoc starts inherits them from the shell that started it, less what the
// call that started it changes: `env -i`, `env -u NAME`, and a `sudo` reset clear them, a prefix or `env` assignment sets
// them, and the inner text may assign or unset them in turn. So `env -i rm -rf "$HOME"` is read with the session's HOME,
// since the outer shell expands it before env runs, and `env -i bash -c 'rm -rf ~/x'` with the account's home folder,
// since that bash starts with no HOME.

import { homedir, userInfo } from 'node:os';
import path from 'node:path';

import { changedVariables, lineShell, walkCommands } from './shell-lex.mjs';

// The variables a guard reads in a target.
const EXPANDED = Object.freeze(['HOME', 'XDG_CONFIG_HOME', 'ZDOTDIR', 'TMPDIR']);

// Whether the text `text` may give the variable `name` a value in a shell that reads it: an assignment, or a word of
// `export`, `declare`, `typeset`, `local`, `readonly`, or `read` that names it. An `unset` removes it and sets none.
// The whole text counts, since whether an assignment runs before a word, or only for one command, the text does not say.
// For the same reason an `unset` the text holds may not run before the word, or at all: it may stand in a child shell's
// string, in a subshell, or in an argument, as `echo unset HOME` does.
export const assignsVariable = (text, name) => new RegExp(String.raw`(?<![\w$])${name}\+?=|\b(?:export|declare|typeset|local|readonly|read)\b[^;&|\n]*\b${name}\b`, 'u').test(text);
const unsetsVariable = (text, name) => new RegExp(String.raw`\bunset\b[^;&|\n]*\b${name}\b`, 'u').test(text);

// Whether the line `command` may change a variable no name of it shows: a shell text the walk cannot read, or a call that
// changes one it cannot name, such as a dynamic `export` (shell-lex.mjs changedVariables `*`), but for an `env -i` or a
// `sudo` reset, which scopeState reads by name. The last line's answer is kept, since a caller asks once per target.
let lastLine = { command: null, any: false };
function changesAny(command) {
  if (lastLine.command === command) return lastLine.any;
  const commands = walkCommands(command, null);
  const any = commands.some((entry) => entry.unread
    || (changedVariables(entry.invocation).includes('*') && !(entry.invocation.environment ?? []).some((change) => change.clear === true)));
  lastLine = { command, any };
  return any;
}

// What the shell `scope` has for the variable `name`: 'session', the hook's value; 'cleared', none, as after `env -i`,
// `env -u NAME`, or a `sudo` reset; 'unsure', the hook's value or none, as with an `unset` in its text, which may not
// run first (unsetsVariable); or 'set', a value the guard cannot read, as after an assignment in its text or the call
// that started it. A shell inherits its parent's answer before its call's changes.
export function scopeState(scope, name) {
  let root = scope;
  while (root.parent) root = root.parent;
  if (changesAny(root.text)) return 'set';
  return stateOf(scope, name);
}
function stateOf(scope, name) {
  let state = scope.parent ? stateOf(scope.parent, name) : 'session';
  for (const change of scope.start) {
    if (change.clear === true) {
      if (!(change.keep ?? []).includes(name)) state = 'cleared';
    } else if (change.name === name) state = change.value === null ? 'cleared' : 'set';
  }
  if (assignsVariable(scope.text, name)) return 'set';
  return unsetsVariable(scope.text, name) && state === 'session' ? 'unsure' : state;
}

// The shell of `scope`, or the line's first shell of a line given as text.
const shellOf = (scope) => (typeof scope === 'string' ? lineShell(scope) : scope);

// The home folders a leading `~` may be in the shell `scope`, the first the one it uses: with the session's HOME, or one
// an `unset` may have removed, the hook's HOME and then the account's home folder (accountHome), as the guard cannot tell
// the two apart; with HOME cleared, the account's alone, since a shell with no HOME expands `~` to it; with HOME set, none.
export function homesIn(scope, env) {
  const state = scopeState(shellOf(scope), 'HOME');
  if (state === 'set') return [];
  const hook = state !== 'cleared' && typeof env.HOME === 'string' && path.isAbsolute(env.HOME) ? [env.HOME] : [];
  return [...new Set([...hook, accountHome()])].filter((each) => typeof each === 'string' && path.isAbsolute(each));
}

// `text` as the shell `scope` expands it (a line given as text is its first shell): each of EXPANDED from `env`, an
// absolute value alone, when that shell has the session's value (scopeState), and a leading `~` as the first of homesIn,
// unless `home` is false, as for a word whose `~` the lexer marks quoted (shell-lex.mjs quotedTilde). The rest is kept as
// spelled, so a variable that shell has no readable value for stays a variable, and so does a `~` with no home folder to
// read, as `${HOME}`.
export function expandKnown(text, env, scope, { home = true } = {}) {
  const shell = shellOf(scope);
  const value = (name) => (EXPANDED.includes(name) && typeof env[name] === 'string' && path.isAbsolute(env[name]) && scopeState(shell, name) === 'session' ? env[name] : null);
  const out = text.replace(/\$\{(\w+)\}|\$(\w+)/gu, (whole, braced, bare) => value(braced ?? bare) ?? whole);
  if (!home || !/^~(?=\/|$)/u.test(out)) return out;
  const [first] = homesIn(shell, env);
  return `${first ?? '${HOME}'}${out.slice(1)}`;
}

// The account's home folder from its passwd entry, which a shell with no HOME uses: os.homedir() gives HOME when it is
// set, so it names the account's folder only when HOME is unset. An account with no passwd entry has only homedir().
export function accountHome() {
  try {
    return userInfo().homedir;
  } catch {
    return homedir();
  }
}
