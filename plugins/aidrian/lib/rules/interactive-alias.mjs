// Bash rule: no bare `rm`, `mv`, or `cp` where the session's shell has it as an alias that asks for confirmation.
// A host's tool shell may load the user's aliases, and an agent's command has no terminal: with `rm` as `rm -i`, the
// removal is skipped, often with exit 0, or the call hangs. A skipped `rm <link>` once let the next steps of a cleanup
// delete the real folder behind the link, 7.7 GB of project run state. The deny names `command <tool>`, which skips the alias.
// The alias comes from the host's adapter (capabilities.shellAliases), which reads the file the host's shell itself
// sources; a host that declares none, or an answer it cannot give, lets the command run. The adapter is asked only for a
// command that holds such a call.
// Read in the command line and the substitutions that run (commandLines), where the shell looks the word up as an alias
// (readInvocation's aliasWord). A nested shell, such as `sh -c` or a script, loads no alias, so its commands run.
// Out of reach: a function named `rm`, a global alias, the word after an alias whose value ends in a space, `eval`, and a
// sourced file. A forcing flag the rule does not read, such as an abbreviated long option, is refused, and so is a `mv` or
// `cp` to a target that does not exist, which would not have asked: `command` runs both.
// So this guards against accidents, not intent.

import { detectHost } from '../hosts/index.mjs';
import { commandLines, lexCommand, readInvocation, readShortOptions } from '../shell-lex.mjs';

const MENTIONS = /\b(?:rm|mv|cp)\b/u;
// The options of GNU mv and cp that take a value, so what follows one is no flag.
const TARGET_OR_SUFFIX = new Set(['-t', '-S', '--target-directory', '--suffix']);

// `rm -I` asks once for the whole call, and only when it is recursive or has more operands than this.
const RECURSIVE = new Set(['-r', '-R', '--recursive']);
const UNASKED_OPERANDS = 3;
// Stands for a flag word that may expand, such as `-[if]`: it may be the one that asks.
const UNCLEAR = '-?';

// Per tool: what it does, for the deny; the flags that make it ask for each file (`ask`), the ones that make it ask once
// (`once`), the ones that clear the first (`clear`), and the options that take a value (`values`).
// `cp -f` clears nothing: on macOS and in GNU coreutils, `cp -i -f` still asks.
const TOOLS = new Map([
  ['rm', {
    action: 'removal',
    ask: new Set(['-i', '--interactive', '--interactive=always', '--interactive=yes']),
    once: new Set(['-I', '--interactive=once']),
    clear: new Set(['-f', '--force', '--interactive=never', '--interactive=no', '--interactive=none']),
    values: new Set(),
  }],
  ['mv', {
    action: 'move',
    ask: new Set(['-i', '--interactive']),
    once: new Set(),
    clear: new Set(['-f', '--force', '-n', '--no-clobber']),
    values: TARGET_OR_SUFFIX,
  }],
  ['cp', {
    action: 'copy',
    ask: new Set(['-i', '--interactive']),
    once: new Set(),
    clear: new Set(['-n', '--no-clobber']),
    values: TARGET_OR_SUFFIX,
  }],
]);

// The first sentence stays as it is for a tool: lessons and reports group this rule's denies by it. It quotes neither the
// alias's value nor the command.
export const reason = (tool) =>
  `Blocked: \`${tool}\` is an alias that asks for confirmation in this session's shell, and an agent's command has no terminal to answer it. ` +
  `The ${TOOLS.get(tool).action} is skipped, often with no error, or the call hangs until the host stops it. ` +
  `Run \`command ${tool}\` with the same arguments: it skips the alias, runs the same program, and fails loudly. ` +
  'Write each `rm`, `mv`, and `cp` of the command that way.';

// A word that may expand, such as `-[if]`, is no flag: the rule cannot tell which one it would be.
const isFlag = (token) => !token.dynamic && !token.expands && /^-./u.test(token.text);

// One argument list as { flags, operands }, read as macOS reads it: flags end at `--` or at the first word that is none, so
// in `rm x -f` the `-f` is a file. GNU tools would take it as a flag, and the rule refuses that call too. Each letter of a
// short cluster is a flag, a long option counts as written, and the value an option takes is neither flag nor operand.
function readArgs(args, values) {
  const flags = [];
  let at = 0;
  for (; at < args.length && isFlag(args[at]); at += 1) {
    const { text } = args[at];
    if (text === '--') return { flags, operands: args.slice(at + 1) };
    if (text.startsWith('--')) {
      flags.push(text);
      if (values.has(text)) at += 1;
      continue;
    }
    const { options, value } = readShortOptions(text, values);
    flags.push(...options);
    if (value?.attached === null) at += 1;
  }
  if (args[at]?.expands && args[at].text.startsWith('-')) flags.push(UNCLEAR);
  return { flags, operands: args.slice(at) };
}

// Whether `rm -I` may ask: for a recursive removal, or for more operands than UNASKED_OPERANDS. A word that may expand can
// stand for any number of files, and one that looks like a flag may be a late `-r` to GNU's rm.
const mayAskOnce = ({ flags, operands }) => flags.some((flag) => RECURSIVE.has(flag)) || operands.length > UNASKED_OPERANDS
  || operands.some((token) => token.dynamic || token.expands || isFlag(token));

// How `tool`, given the flags in order, asks before it acts: for each file ('each'), once for the call ('once'), or null.
// Nothing clears 'once': on macOS `rm -I -rf x` still asks. GNU's rm would not, and the rule refuses that call too.
function promptOf(tool, flags) {
  const { ask, once, clear } = TOOLS.get(tool);
  if (flags.includes(UNCLEAR)) return 'each';
  const last = flags.findLast((flag) => ask.has(flag) || clear.has(flag));
  if (ask.has(last)) return 'each';
  return flags.some((flag) => once.has(flag)) ? 'once' : null;
}

// Whether the alias `value` of `tool` asks, and still does with the command's own arguments after it, the two read as the
// one list the tool gets. The alias may run the tool through a wrapper, by its path, or as GNU's `g` name; one that runs
// another program, such as `trash`, never asks.
function aliasAsks(tool, value, args) {
  const { values } = TOOLS.get(tool);
  return lexCommand(value).map((segment) => readInvocation(segment))
    .filter(({ program }) => program === tool || program === `g${tool}`)
    .some((invocation) => {
      if (promptOf(tool, readArgs(invocation.args, values).flags) === null) return false;
      const read = readArgs([...invocation.args, ...args], values);
      // With no operand, as in `cp --help`, nothing is removed, moved, or copied.
      if (read.operands.length === 0) return false;
      const prompt = promptOf(tool, read.flags);
      return prompt === 'each' || (prompt === 'once' && mayAskOnce(read));
    });
}

const hostAliases = (names, { env, input }) => detectHost({ env, input }).capabilities.shellAliases?.({ env, names }) ?? null;

// The deny reason for `command`, or null. `aliases(names, { env, input })` gives the session shell's aliases among `names`
// as [{ name, value }], or null when they are not known.
export function check(command, { env = process.env, input = {}, aliases = hostAliases } = {}) {
  if (!MENTIONS.test(command)) return null;
  // A word with no argument may be no command: `case $x in rm|mv)`.
  const calls = commandLines(command).flatMap((line) => lexCommand(line)).map((segment) => readInvocation(segment))
    .filter(({ aliasWord, args }) => TOOLS.has(aliasWord) && args.length > 0);
  if (calls.length === 0) return null;
  const known = aliases([...new Set(calls.map(({ aliasWord }) => aliasWord))], { env, input });
  const values = new Map((known ?? []).map(({ name, value }) => [name, value]));
  const refused = calls.find(({ aliasWord, args }) => values.has(aliasWord) && aliasAsks(aliasWord, values.get(aliasWord), args));
  return refused ? reason(refused.aliasWord) : null;
}
