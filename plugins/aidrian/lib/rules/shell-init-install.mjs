// Bash rule: no agent runs `aidrian shell-init <shell> --install` or `--uninstall`. Both write the Human's shell startup
// file, `~/.zshrc` or `~/.bashrc`, which every new terminal of the Human's runs, so the Human decides and runs them
// (docs/handoff.md#replacing-the-terminal). It holds for every agent call, the main session's too, in any folder. It
// denies each command run as `aidrian`, or as a node script that is the plugin's cli.mjs or bin/aidrian, wherever it runs
// (shell-lex walkCommands): in a substitution, `sh -c`, `eval`, or a heredoc fed to a shell. A shell fed text the rule
// cannot read as commands, such as a pipe into `bash`, is refused when that text names the command with either flag.
// So is a program that runs its arguments, or a string it is given, as a command (shell-lex CARRIERS): `xargs`, `find -exec`,
// `watch`, `script`, `parallel`, `arch`, and a shell the walk does not read, such as `fish -c`. So is an interpreter's code
// or input that names the command, such as an inline node or bun script that imports the CLI or shell-init.mjs
// (product-feedback-answer.mjs textDenial), whose refusal opens with the file-tool route (textRefusal). Printing the function, `aidrian shell-init zsh`, runs, and so does a program that only prints or searches
// the words, such as `echo` or `grep`. Out of sight, as for every rule: a flag behind a variable, a script file that runs
// the command, and a shell alias or function that hides it.

import { aidrianArgs, CARRIERS, walkCommands } from '../shell-lex.mjs';
import { namesCall, textRefusal, textRoute } from './product-feedback-answer.mjs';

export const REASON =
  'Blocked: `aidrian shell-init --install` and `--uninstall` write the Human\'s shell startup file, which only the Human decides to change. ' +
  'Hand the Human the command with the `!` prefix, such as `! aidrian shell-init zsh --install`, which runs it in this session as the Human\'s own; never run it for the Human.';

const FLAG = /^--(?:install|uninstall)$/u;
const UNREAD = /\bshell-init\b[^\n;|&]*--(?:install|uninstall)\b/u;
// The shells' own names, each a program that runs a string it is given as commands. The one list of them: the wrap
// refusal of lib/shell-init.mjs refuses each as a launcher name too.
export const SHELL_NAMES = Object.freeze(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'yash', 'nu', 'elvish', 'xonsh', 'pwsh', 'powershell']);
// An aidrian command run by its name, any path to it, or the plugin's cli.mjs, then `shell-init` and a flag.
const COMMAND_TEXT = /(?:^|[\s;&|(`'"])(?:\S*\/)?(?:aidrian|cli\.mjs)\s[^\n;|&]*\bshell-init\b[^\n;|&]*--(?:install|uninstall)\b/u;
const AIDRIAN_WORD = /(?:^|\/)(?:aidrian|cli\.mjs)$/u;

// The deny reason for `command`, or null.
export function check(command) {
  const entries = walkCommands(command, null);
  const judged = new Set();
  for (const entry of entries) {
    const { invocation, unread } = entry;
    if (unread !== undefined && UNREAD.test(unread)) return REASON;
    const words = aidrianArgs(invocation);
    if (words) judged.add(entry);
    if (words && words[0]?.text === 'shell-init' && words.slice(1).some((word) => FLAG.test(word.text))) return REASON;
    if (CARRIERS.has(invocation.program) && carries(invocation.args.map((token) => token.text))) return REASON;
  }
  // The flag in either order with the name, as namesCall reads them: a script may list its words first.
  return textRefusal(entries, judged, REASON, (text) => namesCall(text, ['shell-init'], 'shell-init.mjs') && /(?<![\w-])--(?:install|uninstall)(?![\w-])/u.test(text), ROUTE);
}

// The file-tool route a call named only in an interpreter's text opens with (product-feedback-answer.mjs textRoute).
const ROUTE = { text: textRoute('`aidrian shell-init --install` or `--uninstall`', 'it changes no startup file'), meant: 'change the Human\'s shell startup file' };

// Whether the words a carrier runs hold the command: as words of their own, `aidrian`, then `shell-init`, then a flag,
// or as one string, such as `watch 'aidrian shell-init zsh --install'`.
function carries(words) {
  const start = words.findIndex((word) => AIDRIAN_WORD.test(word));
  const init = start === -1 ? -1 : words.indexOf('shell-init', start + 1);
  if (init !== -1 && words.slice(init + 1).some((word) => FLAG.test(word))) return true;
  return words.some((word) => COMMAND_TEXT.test(word));
}
