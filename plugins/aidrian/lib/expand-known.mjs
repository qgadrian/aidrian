// The variables a guard reads in a write target from the hook's environment, which the session's shell starts with,
// for the main-checkout rule and the unattended write allowlist. Its own module, not fs.mjs, because it reads the line
// through shell-lex.mjs and fs.mjs stays a leaf of Node built-ins. No dependencies: this file runs from the installed
// plugin, which has no node_modules.
//
// The home folder is read one way for the whole line: where anything on it may change HOME before a word expands
// (mayChangeHome), each `$HOME`, `${HOME}`, and leading `~` is read at the hook's HOME, at the account's home folder, and
// as unread (homeReadings), and the caller refuses if any reading refuses. Which shell on the line expands the word is
// never worked out.

import { homedir, userInfo } from 'node:os';
import path from 'node:path';

import { changedVariables, walkCommands } from './shell-lex.mjs';

// The variables a guard reads in a target.
const EXPANDED = Object.freeze(['HOME', 'XDG_CONFIG_HOME', 'ZDOTDIR', 'TMPDIR']);

// Whether the text `command` may set the variable `name` itself: an assignment, or a word of `export`, `unset`,
// `declare`, `typeset`, `local`, `readonly`, or `read` that names it, wherever it stands.
const setsVariable = (command, name) => new RegExp(String.raw`(?<![\w$])${name}\+?=|\b(?:export|unset|declare|typeset|local|readonly|read)\b[^;&|\n]*\b${name}\b`, 'u').test(command);

// What runs text as a command line in the shell it stands in, whose effect on HOME the walk does not read.
const SOURCES = new Set(['eval', 'source', '.']);

// Whether anything on the line `command` may change HOME before a word expands: it sets HOME (setsVariable), or a
// command clears the environment or changes HOME for what it runs (`env -i`, `env -u` of HOME or of a computed name, a
// `sudo` reset, an `env HOME=…`), changes a variable through a computed name, runs `eval`, `source`, or `.`, or runs
// shell text the walk cannot read. The last line's answer is kept, since a caller asks once per target.
let last = { command: null, may: false };
export function mayChangeHome(command) {
  if (last.command === command) return last.may;
  const may = setsVariable(command, 'HOME') || walkCommands(command, null).some((entry) => entry.unread
    || (entry.invocation.environment ?? []).some((change) => change.clear === true || change.name === 'HOME')
    || changedVariables(entry.invocation).includes('*') || SOURCES.has(entry.invocation.program));
  last = { command, may };
  return may;
}

// `text` with each of EXPANDED expanded from `env`, an absolute value alone, unless the command `command` sets that
// variable itself; a leading `~` is the home folder `env` names, unless `home` is false, as for a word whose `~` the
// lexer marks quoted (shell-lex.mjs quotedTilde). The rest is kept as spelled.
export function expandKnown(text, env, command, { home = true, names = EXPANDED } = {}) {
  const value = (name) => (names.includes(name) && typeof env[name] === 'string' && path.isAbsolute(env[name]) && !setsVariable(command, name) ? env[name] : null);
  const out = text.replace(/\$\{(\w+)\}|\$(\w+)/gu, (whole, braced, bare) => value(braced ?? bare) ?? whole);
  return home && /^~(?=\/|$)/u.test(out) && value('HOME') ? `${value('HOME')}${out.slice(1)}` : out;
}

// The spellings of `text` to judge: expandKnown's alone on a line that may not change HOME (mayChangeHome); on one that
// may, each `$HOME`, `${HOME}`, and leading `~` (unless `home` is false) replaced by the hook's HOME, the account's home
// folder (accountHome), and `${HOME}`, unread, with the other variables read as expandKnown reads them.
export function homeReadings(text, env, command, { home = true } = {}) {
  if (!mayChangeHome(command)) return [expandKnown(text, env, command, { home })];
  const others = EXPANDED.filter((name) => name !== 'HOME');
  const values = [env.HOME, accountHome()].filter((each) => typeof each === 'string' && path.isAbsolute(each));
  const readings = [...values, '${HOME}'].map((value) => {
    const spelled = text.replace(/\$\{HOME\}|\$HOME(?!\w)/gu, () => value);
    return expandKnown(home && /^~(?=\/|$)/u.test(spelled) ? `${value}${spelled.slice(1)}` : spelled, env, command, { home: false, names: others });
  });
  return [...new Set(readings)];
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
