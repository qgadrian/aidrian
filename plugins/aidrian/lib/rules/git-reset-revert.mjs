// Bash rule: no `git reset --soft <commit>`, or a mixed reset to one, when `<commit>` is not an ancestor of HEAD
// (docs/hooks.md#bash-rules). Such a reset keeps HEAD's files in the index or the working tree while the branch moves
// to `<commit>`, so the next commit reverts everything `<commit>` has that HEAD lacks. That is the idiomatic way to
// collapse a branch into one commit, and it is harmless only while the base has not moved: once `origin/main` gained
// commits, `git reset --soft origin/main` stages a revert of all of them. A reset to an ancestor, a hard reset, a reset
// of paths, and one git cannot read all run. A soft or mixed reset with any git command before it on the same line is
// refused: a fetch, pull, remote update, commit, or rebase run first can move HEAD or the commit after this rule read
// them, so the reset runs as its own call, checked against the refs as they are.
// Its one process is `git merge-base --is-ancestor`, for a reset this rule matched; a commit git cannot read lets it run.

import { runGit } from '../git.mjs';
import { changesGitTarget, plainGlobals } from '../git-push.mjs';
import { readGit, walkCommands } from '../shell-lex.mjs';

export const OVERRIDE = 'AIDRIAN_ALLOW_RESET_REVERT';
// The modes that leave the index or the working tree as HEAD had them.
const KEEPS_FILES = new Set(['--soft', '--mixed']);
const OTHER_MODES = new Set(['--hard', '--keep', '--merge']);
const GIT_MS = 1000;

// The deny reason for `command`, or null. `git` is runGit's seam.
export function check(command, { cwd = process.cwd(), env = process.env, git = runGit } = {}) {
  if (env[OVERRIDE] === '1' || !/\breset\b/u.test(command)) return null;
  // Whether a git command, in any checkout, ran earlier on the line: worktrees share their refs.
  let chained = false;
  for (const { segment, invocation, folder } of walkCommands(command, cwd)) {
    const parsed = readGit(segment);
    if (!parsed) continue;
    if (parsed.subcommand === 'reset' && plainGlobals(parsed.globals) && !changesGitTarget(invocation)) {
      const target = resetTarget(parsed);
      if (target && chained) return chainedReason(target);
      if (target) {
        const answer = git(['merge-base', '--is-ancestor', target.commit, 'HEAD'], folder ?? cwd, { timeout: GIT_MS, killSignal: 'SIGKILL' });
        // 0 is an ancestor, 1 is not; anything else is a commit or a repository git could not read.
        if (answer.status === 1) return reason(target);
      }
    }
    chained = true;
  }
  return null;
}

// Options that make a reset one of paths, which keeps HEAD where it is.
const PATH_FORMS = /^(?:-p|--patch|--pathspec-from-file(?:=.*)?)$/u;

// `text` as one shell word, quoted unless it holds only characters no shell reads, so zsh's extended glob, which reads
// `^` and `~`, gets it as written.
const word = (text) => (/^[\w./@+-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

// `{ mode, commit }` of a reset that keeps HEAD's files and names a commit, or null: no commit named, a hard reset, a
// reset of paths, or a word this rule cannot read.
export function resetTarget({ rest }) {
  let mode = '--mixed';
  const words = [];
  for (const token of rest) {
    if (token.dynamic) return null;
    if (token.text === '--' || PATH_FORMS.test(token.text)) return null;
    if (KEEPS_FILES.has(token.text)) mode = token.text;
    else if (OTHER_MODES.has(token.text)) return null;
    else if (token.text.startsWith('-')) continue;
    else words.push(token.text);
  }
  return words.length === 1 ? { mode, commit: words[0] } : null;
}

const OVERRIDE_LINE = `To override for an explicit, user-confirmed reason, set ${OVERRIDE}=1 in your own shell before starting the session ` +
  "(agents must never set it on the user's behalf).";

// Every command the advice names is shown bare, so each runs where and as the line ran the reset.
const WHERE_LINE = 'Run every one of these calls in the folder and with the git options the line gave the reset ' +
  '(a `cd` or `git -C` before it included), never in the session\'s own checkout unless that is where it ran.';

function reason({ mode, commit }) {
  const ref = word(commit);
  return `Blocked: \`git reset ${mode} ${ref}\` moves the branch to a commit that is not an ancestor of HEAD, ` +
    `so the next commit reverts every change ${ref} has that HEAD lacks. ` +
    `To collapse a branch onto a base that moved, rebase onto it first (\`git rebase ${ref}\`), then run the reset to it as its own call; ` +
    `or start a new branch from ${ref} and cherry-pick the branch's commits. ${WHERE_LINE} ${OVERRIDE_LINE}`;
}

function chainedReason({ mode, commit }) {
  const ref = word(commit);
  return `Blocked: \`git reset ${mode} ${ref}\` runs after another git command on the same line, which can move HEAD or ${ref} ` +
    'after this check read them, and the next commit would then revert every change the reset leaves out. ' +
    'Split the line at the reset, keeping its order and its conditions: run what came before it, then the reset as its ' +
    'own call, which is checked against the refs as they are, then what came after it only as the line\'s own `&&`, `||`, ' +
    `or \`;\` would have run it, given how the earlier commands and the reset ended. ${WHERE_LINE} ${OVERRIDE_LINE}`;
}
