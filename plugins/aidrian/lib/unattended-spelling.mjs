// How a command spells a path, written out before the write allowlist of a session no Human attends
// (lib/unattended-write.mjs) reads it, since the shared lexer keeps such a word as the command spells it. It only reads
// text: the other guards, and the command that runs, keep the command as it was given.

import path from 'node:path';

import { checkDeadline } from './deadline.mjs';
import { expandKnown, mayChangeHome } from './expand-known.mjs';
import { foldCase, globParts, systemPath } from './fs.mjs';
import { GLOB_WORD } from './glob-links.mjs';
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
const HOME_CHANGE = /(?<![\w$./=-])((?:(?:cd|pushd)(?:[ \t]+-\S*)*[ \t]+|-C[ \t]+|--chdir[= \t])["']?)(?:~|\\?\$(?:HOME(?!\w)|\{HOME\}))(?=["']?(\/[\p{L}\p{N}_./@+-]*)?(?:["'`/\s;&|<>)]|$))/gu;
// The longest path a folder is looked up by, as the system takes none longer.
const PATH_CAP = 4096;
// A `cd` with no word, which goes to the home folder.
const BARE_CD = /(?<![\w$./=-])cd(?=[ \t]*(?:[\n;&|<>]|$))/gu;

// `command` with the home folder of each folder change written out, as { command, folders }, since the lexer follows a
// `cd` to a plain path alone: a relative write after `cd ~/.ssh` was judged in the folder before it. The home folder is
// the one `env` names, and stays as spelled in a command that sets HOME (expand-known.mjs expandKnown). `folders` are those a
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

// A `~` that starts a word and the shell reads as the home folder: before `/`, a space, an operator, or the end.
const HOME_TILDE = /(?<=^|[\s;&|()<>'"`])~(?=[/\s;&|()<>'"`]|$)/u;

// Whether the line `command` uses the home folder where something on it may change HOME first (expand-known.mjs
// mayChangeHome): a folder change to it, a bare `cd`, `$HOME`, or a leading `~`. The guard cannot tell which home folder
// such a word names, so the caller refuses it as unsure.
export const homeUnsure = (command) => mayChangeHome(command)
  && (command.search(HOME_CHANGE) >= 0 || command.search(BARE_CD) >= 0 || /\$\{?HOME\b/u.test(command) || HOME_TILDE.test(command));

// The most words one target's braces are expanded to, and a brace with no brace in it: a list, or, as zsh takes it, a
// range between two characters, which holds a dot and a slash when either end is punctuation.
const BRACE_WORDS = 1024;
const BRACE = /\{([^{}]*)\}/u;
const PUNCTUATION_RANGE = /^(?:[^\p{L}\p{N}]\.\..|.\.\.[^\p{L}\p{N}])$/u;

// Whether a brace or a glob in the target `text` may make a parent step, `..`, that the text does not show as a part of its
// own, as `a/{x,../y}`, `a/.{.,}/y`, and `a/.?/y` do: a shell expands the braces first, and an older bash matches `..`
// by a part that starts with a dot. With `last` false, a last part that only a glob makes one does not count, as rm refuses
// to remove it. The steps the text starts with are plain ones. A text with more words than BRACE_WORDS may.
export function mayClimb(text, last = false) {
  const words = [text.replace(/^(?:\.{1,2}\/+)+/u, '')];
  if (!/[*?[{]/u.test(words[0]) || !/\./u.test(words[0])) return false;
  for (let count = 1; words.length > 0;) {
    checkDeadline();
    const word = words.pop();
    const brace = BRACE.exec(word);
    if (!brace) {
      if (climbs(word, last)) return true;
      continue;
    }
    const items = PUNCTUATION_RANGE.test(brace[1]) ? ['.', '/'] : brace[1].split(',');
    count += items.length - 1;
    if (count > BRACE_WORDS) return true;
    words.push(...items.map((item) => `${word.slice(0, brace.index)}${item}${word.slice(brace.index + brace[0].length)}`));
  }
  return false;
}

// Whether a part of `word`, a target with its braces expanded, is a parent step, or a glob that may be one, the last part's
// only with `last`.
function climbs(word, last) {
  const parts = word.split('/');
  return parts.some((part, i) => part === '..' || ((last || i < parts.length - 1) && part.startsWith('.') && GLOB_WORD.test(part) && globParts(part).pattern.test('..')));
}
