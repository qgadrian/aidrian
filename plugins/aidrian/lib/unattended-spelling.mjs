// How a command spells a path, written out before the write allowlist of a session no Human attends
// (lib/unattended-write.mjs) reads it, since the shared lexer keeps such a word as the command spells it. It only reads
// text: the other guards, and the command that runs, keep the command as it was given.

import path from 'node:path';

import { expandKnown, foldCase, systemPath } from './fs.mjs';
import { shellPlain } from './shell-lex.mjs';

// A folder every shell reads as one word, quoted or not, wherever it stands in a command. Any other is never written out.
const PLAIN_FOLDER = /^\/[\p{L}\p{N}_./@+-]*$/u;

// `command` with each plain use of a host's variable for the session's own folder, `$NAME` or `${NAME}`, written out as
// that folder: { command, unread }. `variables` are [{ name, folder }], `folder` null when the host's adapter cannot
// tell it. `unread` is the first variable the text still names, or null: one with a modifier, as `${NAME%/*}`, or read
// by a program, as `printenv NAME`. None is written out in a command that may set it, which any use of the bare name
// counts as, since it then holds another folder.
export function spellVariables(command, variables) {
  let out = command;
  for (const { name, folder } of variables) {
    const use = new RegExp(String.raw`\\?\$(?:${name}(?!\w)|\{${name}\})`, 'gu');
    const sets = new RegExp(String.raw`(?<!\w|\$\{)${name}(?!\w)|\$\{${name}:{0,2}=`, 'u');
    if (folder !== null && PLAIN_FOLDER.test(folder) && !sets.test(shellPlain(command).replace(use, ' '))) out = out.replace(use, () => folder);
  }
  const text = shellPlain(out);
  return { command: out, unread: variables.find(({ name }) => new RegExp(String.raw`(?<!\w)${name}(?!\w)`, 'u').test(text))?.name ?? null };
}

// The home folder as a folder change names it, where a word starts: after `cd` or `pushd` and its options, or after a
// `-C` or `--chdir` option, as git's and env's. Group 1 is what stands before it, and group 2 the rest of a plain path.
const HOME_CHANGE = /(?<![\w$./=-])((?:(?:cd|pushd)(?:[ \t]+-\S*)*[ \t]+|-C[ \t]+|--chdir[= \t])["']?)(?:~|\\?\$(?:HOME(?!\w)|\{HOME\}))(?=(\/[\p{L}\p{N}_./@+-]*)?(?:["'`/\s;&|<>)]|$))/gu;
// The longest path a folder is looked up by, as the system takes none longer.
const PATH_CAP = 4096;
// A `cd` with no word, which goes to the home folder.
const BARE_CD = /(?<![\w$./=-])cd(?=[ \t]*(?:[\n;&|<>]|$))/gu;

// `command` with the home folder of each folder change written out, as { command, folders }, since the lexer follows a
// `cd` to a plain path alone: a relative write after `cd ~/.ssh` was judged in the folder before it. The home folder is
// the one `env` names, and stays as spelled in a command that sets HOME (fs.mjs expandKnown). `folders` are those a
// change names, as spelled, that lie past no link, so a `..` from one lands where its text says.
export function spellHome(command, env) {
  const home = expandKnown('~', env, command);
  if (!PLAIN_FOLDER.test(home)) return { command, folders: [] };
  const folders = [];
  const spelled = command.replace(BARE_CD, () => `cd ${home}`).replace(HOME_CHANGE, (_, before, rest = '') => {
    const folder = `${home}${rest}`.replace(/(?<=.)\/+$/u, '');
    if (folder.length <= PATH_CAP && foldCase(systemPath(folder) ?? '') === foldCase(path.normalize(folder))) folders.push(folder);
    return `${before}${home}`;
  });
  return { command: spelled, folders };
}
