// The variables a guard reads in a write target from the hook's environment, which the session's shell starts with,
// for the main-checkout rule and the unattended write allowlist. Its own module, not fs.mjs, because it reads the line
// through shell-lex.mjs and fs.mjs stays a leaf of Node built-ins. No dependencies: this file runs from the installed
// plugin, which has no node_modules.

import path from 'node:path';

import { changedVariables, changesVariable, walkCommands } from './shell-lex.mjs';

// The variables a guard reads in a target.
const EXPANDED = Object.freeze(['HOME', 'XDG_CONFIG_HOME', 'ZDOTDIR', 'TMPDIR']);

// The names of EXPANDED that some command of the line `command` changes for what it runs, as shell-lex.mjs reads a change:
// it sets or removes the name, by `env -u` or `unset`, or empties the environment without keeping it, by `env -i` or a
// `sudo` reset (changesVariable); or it changes one it cannot name, such as a dynamic `export`, which changedVariables
// gives as `*` (an emptied environment is read by name above, so a `sudo --preserve-env=HOME` keeps HOME). A shell
// text the walk cannot read may change any. The last command's answer is kept, since a caller asks once per target.
let lastChanged = { command: null, names: new Set() };
function changedNames(command) {
  if (typeof command !== 'string' || command === '') return new Set();
  if (lastChanged.command === command) return lastChanged.names;
  const commands = walkCommands(command, null);
  const names = commands.some((entry) => entry.unread)
    ? new Set(EXPANDED)
    : new Set(EXPANDED.filter((name) => commands.some(({ invocation }) => changesVariable(invocation, name)
      || (changedVariables(invocation).includes('*') && !(invocation.environment ?? []).some((change) => change.clear === true)))));
  lastChanged = { command, names };
  return names;
}

// Whether the line `command` may give the variable `name` a value in the shell that runs it: an assignment, or a word of
// `export`, `declare`, `typeset`, `local`, `readonly`, or `read` that names it. An `unset` removes it and sets none.
export const assignsVariable = (command, name) => new RegExp(String.raw`(?<![\w$])${name}\+?=|\b(?:export|declare|typeset|local|readonly|read)\b[^;&|\n]*\b${name}\b`, 'u').test(command);

// `text` with each of EXPANDED expanded from `env`, an absolute value alone, unless the command `command` sets,
// clears, or removes that variable itself (changedNames); a leading `~` is the home folder `env` names, unless `home`
// is false, as for a word whose `~` the lexer marks quoted (shell-lex.mjs quotedTilde). The rest is kept
// as spelled. `cleared: false` reads a variable the line only clears or removes from `env` too: the outer shell expands
// `env -i rm "$HOME"` with the session's HOME before env runs, so a guard judges both readings.
export function expandKnown(text, env, command, { cleared = true, home = true } = {}) {
  const sets = (name) => assignsVariable(command, name) || new RegExp(String.raw`\bunset\b[^;&|\n]*\b${name}\b`, 'u').test(command)
    || (cleared && changedNames(command).has(name));
  const value = (name) => (EXPANDED.includes(name) && typeof env[name] === 'string' && path.isAbsolute(env[name]) && !sets(name) ? env[name] : null);
  const out = text.replace(/\$\{(\w+)\}|\$(\w+)/gu, (whole, braced, bare) => value(braced ?? bare) ?? whole);
  return home && /^~(?=\/|$)/u.test(out) && value('HOME') ? `${value('HOME')}${out.slice(1)}` : out;
}
