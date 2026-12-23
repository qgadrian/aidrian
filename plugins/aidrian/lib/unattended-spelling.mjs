// How a command spells a path, written out before the write allowlist of a session no Human attends
// (lib/unattended-write.mjs) reads it, since the shared lexer keeps such a word as the command spells it. It only reads
// text: the other guards, and the command that runs, keep the command as it was given.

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
