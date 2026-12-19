// Bash rule: no bare `rm`, `mv`, or `cp` where the session's shell has it as an alias that asks for confirmation.
// A host's tool shell may load the user's aliases, and an agent's command has no terminal: with `rm` as `rm -i`, the
// removal is skipped with exit 0, or the call hangs. A skipped `rm <link>` once let the next steps of a cleanup delete the
// real folder behind the link, 7.7 GB of project run state. The deny names `command <tool>`, which skips the alias.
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
// The short options of GNU mv and cp that take a value, so the letters after one are no flags.
const TARGET_OR_SUFFIX = new Set(['-t', '-S']);

// Per tool: what it does, for the deny; the flags that make it ask (`ask`), the ones that clear that (`clear`), the ones
// that ask once for the whole call, which nothing clears (`once`), and the short options that take a value (`values`).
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
  `The ${TOOLS.get(tool).action} is skipped with no error, or the call hangs until the host stops it. ` +
  `Run \`command ${tool}\` with the same arguments: it skips the alias, runs the same program, and fails loudly. ` +
  'Write each `rm`, `mv`, and `cp` of the command that way.';

// The flags of one argument list, in order, up to its `--`: each letter of a short cluster, and a long option as written.
function flagsOf(args, values) {
  const end = args.findIndex((token) => token.text === '--');
  const words = (end === -1 ? args : args.slice(0, end)).filter((token) => !token.dynamic && /^-./u.test(token.text));
  return words.flatMap(({ text }) => (text.startsWith('--') ? [text] : readShortOptions(text, values).options));
}

// Whether `tool`, given the flags in order, asks before it acts.
function asks(tool, flags) {
  const { ask, once, clear } = TOOLS.get(tool);
  let asking = false;
  for (const flag of flags) {
    if (once.has(flag)) return true;
    if (ask.has(flag)) asking = true;
    else if (clear.has(flag)) asking = false;
  }
  return asking;
}

// Whether the alias `value` of `tool` asks, and still does with the command's own arguments after it. The alias may run
// the tool through a wrapper, by its path, or as GNU's `g` name; one that runs another program, such as `trash`, never asks.
function aliasAsks(tool, value, args) {
  const { values } = TOOLS.get(tool);
  return lexCommand(value).map((segment) => readInvocation(segment))
    .filter(({ program }) => program === tool || program === `g${tool}`)
    .some((invocation) => {
      const own = flagsOf(invocation.args, values);
      return asks(tool, own) && asks(tool, [...own, ...flagsOf(args, values)]);
    });
}

const hostAliases = (names, { env, input }) => detectHost({ env, input }).capabilities.shellAliases?.({ env, names }) ?? null;

// The deny reason for `command`, or null. `aliases(names, { env, input })` gives the session shell's aliases among `names`
// as [{ name, value }], or null when they are not known.
export function check(command, { env = process.env, input = {}, aliases = hostAliases } = {}) {
  if (!MENTIONS.test(command)) return null;
  // With no argument nothing is removed, moved, or copied, and the word may be no command: `case $x in rm|mv)`.
  const calls = commandLines(command).flatMap((line) => lexCommand(line)).map((segment) => readInvocation(segment))
    .filter(({ aliasWord, args }) => TOOLS.has(aliasWord) && args.length > 0);
  if (calls.length === 0) return null;
  const known = aliases([...new Set(calls.map(({ aliasWord }) => aliasWord))], { env, input });
  const values = new Map((known ?? []).map(({ name, value }) => [name, value]));
  const refused = calls.find(({ aliasWord, args }) => values.has(aliasWord) && aliasAsks(aliasWord, values.get(aliasWord), args));
  return refused ? reason(refused.aliasWord) : null;
}
