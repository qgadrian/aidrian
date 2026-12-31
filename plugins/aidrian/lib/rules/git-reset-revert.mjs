// Bash rule: no `git reset --soft <commit>`, or a mixed reset to one, when `<commit>` is not an ancestor of HEAD
// (docs/hooks.md#bash-rules). Such a reset keeps HEAD's files in the index or the working tree while the branch moves
// to `<commit>`, so the next commit reverts everything `<commit>` has that HEAD lacks. That is the idiomatic way to
// collapse a branch into one commit, and it is harmless only while the base has not moved: once `origin/main` gained
// commits, `git reset --soft origin/main` stages a revert of all of them. A reset to an ancestor, a hard reset, a reset
// of paths, and a reset a git command earlier on the same line may have moved HEAD for (a rebase, say) all run.
// Its one process is `git merge-base --is-ancestor`, for a reset this rule matched; a commit git cannot read lets it run.

import { runGit } from '../git.mjs';
import { changesGitTarget, plainGlobals } from '../git-push.mjs';
import { readGit, walkCommands } from '../shell-lex.mjs';

export const OVERRIDE = 'AIDRIAN_ALLOW_RESET_REVERT';
// The git commands that may move HEAD before a later reset on the same line runs, so HEAD now says nothing about it.
const MOVES_HEAD = new Set(['rebase', 'merge', 'pull', 'reset', 'checkout', 'switch', 'cherry-pick', 'am', 'commit', 'revert', 'fetch']);
// The modes that leave the index or the working tree as HEAD had them.
const KEEPS_FILES = new Set(['--soft', '--mixed']);
const OTHER_MODES = new Set(['--hard', '--keep', '--merge']);
const GIT_MS = 1000;

// The deny reason for `command`, or null. `git` is runGit's seam.
export function check(command, { cwd = process.cwd(), env = process.env, git = runGit } = {}) {
  if (env[OVERRIDE] === '1' || !/\breset\b/u.test(command)) return null;
  let moved = false;
  for (const { segment, invocation, folder } of walkCommands(command, cwd)) {
    const parsed = readGit(segment);
    if (!parsed) continue;
    if (parsed.subcommand === 'reset' && !moved) {
      const target = resetTarget(parsed);
      if (target && plainGlobals(parsed.globals) && !changesGitTarget(invocation)) {
        const where = folder ?? cwd;
        const answer = git(['merge-base', '--is-ancestor', target.commit, 'HEAD'], where, { timeout: GIT_MS, killSignal: 'SIGKILL' });
        // 0 is an ancestor, 1 is not; anything else is a commit or a repository git could not read.
        if (answer.status === 1) return reason(target);
      }
    }
    if (MOVES_HEAD.has(parsed.subcommand)) moved = true;
  }
  return null;
}

// `{ mode, commit }` of a reset that keeps HEAD's files and names a commit, or null: no commit named, a hard reset, a
// reset of paths, or a word this rule cannot read.
export function resetTarget({ rest }) {
  let mode = '--mixed';
  const words = [];
  for (const token of rest) {
    if (token.dynamic) return null;
    if (token.text === '--') return null;
    if (KEEPS_FILES.has(token.text)) mode = token.text;
    else if (OTHER_MODES.has(token.text)) return null;
    else if (token.text.startsWith('-')) continue;
    else words.push(token.text);
  }
  return words.length === 1 ? { mode, commit: words[0] } : null;
}

function reason({ mode, commit }) {
  return `Blocked: \`git reset ${mode} ${commit}\` moves the branch to a commit that is not an ancestor of HEAD, ` +
    `so the next commit reverts every change ${commit} has that HEAD lacks. ` +
    `To collapse a branch onto a base that moved, rebase onto it first (\`git rebase ${commit}\`), then reset to it; ` +
    `or start a new branch from ${commit} and cherry-pick the branch's commits. ` +
    `To override for an explicit, user-confirmed reason, set ${OVERRIDE}=1 in your own shell before starting the session ` +
    "(agents must never set it on the user's behalf).";
}
