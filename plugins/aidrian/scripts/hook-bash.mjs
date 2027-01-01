// PreToolUse hook for the Bash tool: runs every Bash rule in lib/rules/ on the command, in order, in this one process.
// The rules that only read `gh` commands live in lib/rules/github/.
// The first rule that objects blocks the command (exit 2, its reason on stderr), and the block is recorded
// (lib/hook-deny.mjs): a hook_deny row in the dispatch log, and a count toward the lesson for a rule that blocks one
// session again and again. Anything this hook cannot read lets the command run: rules deny only what they positively identify.

import { anchorClones } from '../lib/attempt-clone.mjs';
import { noteGuardFiring } from '../lib/guard-receipt.mjs';
import { block, isMain, print, runHook } from '../lib/hook-io.mjs';
import { findProject } from '../lib/project.mjs';
import * as attribution from '../lib/rules/attribution.mjs';
import * as decisionsSet from '../lib/rules/decisions-set.mjs';
import * as findingsFiled from '../lib/rules/findings-filed.mjs';
import * as dependencyLink from '../lib/rules/dependency-link.mjs';
import * as gitAmend from '../lib/rules/git-amend.mjs';
import * as gitHookBypass from '../lib/rules/git-hook-bypass.mjs';
import * as gitResetRevert from '../lib/rules/git-reset-revert.mjs';
import * as interactiveAlias from '../lib/rules/interactive-alias.mjs';
import * as mergeReview from '../lib/rules/github/merge-review.mjs';
import * as prBody from '../lib/rules/github/pr-body.mjs';
import * as publicText from '../lib/rules/github/public-text.mjs';
import * as staleBody from '../lib/rules/github/stale-body.mjs';
import * as productFeedbackAnswer from '../lib/rules/product-feedback-answer.mjs';
import * as productFeedbackPost from '../lib/rules/product-feedback-post.mjs';
import * as readyChecks from '../lib/rules/github/ready-checks.mjs';
import * as readyHold from '../lib/rules/github/ready-hold.mjs';
import * as reviewRequest from '../lib/rules/github/review-request.mjs';
import * as reviewRounds from '../lib/rules/github/review-rounds.mjs';
import * as reviewDelegate from '../lib/rules/review-delegate.mjs';
import * as reviewExtend from '../lib/rules/review-extend.mjs';
import * as reviewFallback from '../lib/rules/review-fallback.mjs';
import * as reviewSignoff from '../lib/rules/review-signoff.mjs';
import * as grepExitChain from '../lib/rules/grep-exit-chain.mjs';
import * as mainCheckout from '../lib/rules/main-checkout.mjs';
import * as processKill from '../lib/rules/process-kill.mjs';
import * as projectInit from '../lib/rules/project-init.mjs';
import * as pushFirst from '../lib/rules/push-first.mjs';
import * as shellInitInstall from '../lib/rules/shell-init-install.mjs';

// Which rules start a process. The hook opens the project at the call's folder once (findProject), which runs git inside
// a project folder, and hands it to the rules that read that folder; push-first and main-checkout open their own. Every
// rule first reads the command alone, and most stop there. Past that, only these start one, and only
// for a command they matched: attribution, git for a commit's trailers; pr-body, gh for the open pull requests, bounded
// at 3 s; public-text, git for the main checkout, for the private words file, and with any pattern, for the checkout's
// remotes and the deny's body file path, with its patterns run under a budget that ends 2 s after this process started
// (each search in a node:vm context, which starts no process); merge-review, git for the hold against the base branch, each read bounded at
// 1 s (lib/review/in-force.mjs baseProblem), one gh pr view, bounded at 3 s, and, only under the unattended waiver's local switch for a merge
// it could waive, one git call and up to six gh calls, none begun 4 s after this process started (each stopped
// at that deadline at the latest; lib/review/waiver.mjs); push-first, findProject for a command that runs any program
// but readers such as git and grep, and for a full test suite command, git for the branch, its remote copy, and the
// commits that copy lacks; ready-hold, git for the committed config and then, when the
// project may run product feedback, gh under one deadline for all its calls, which ends 4 s after this process started
// at the latest; ready-checks, for a ready it can read, gh under the same kind of deadline, a view and at most one GraphQL
// read; git-reset-revert, for a `git reset` to a commit that keeps HEAD's files, one git merge-base, bounded at 1 s;
// review-delegate, for an `aidrian pr delegate` call, git for this checkout's remotes, then it reads the transcript
// and this machine's review record; and main-checkout, git, which runs last. ready-hold runs after merge-review, so a command that marks a
// pull request ready and merges it leaves the merge guard its own 3 s: the guard refuses a merge it cannot read, and the
// hold lets the command run when its time is gone. interactive-alias starts none, and reads one host file, the shell
// snapshot, only for a command it matched. A command none of them matched starts nothing beyond findProject.
// Each rule's name keys its rows and its lesson.
const RULES = [
  ['git-hook-bypass', gitHookBypass],
  ['git-amend', gitAmend],
  ['git-reset-revert', gitResetRevert],
  ['process-kill', processKill],
  ['shell-init-install', shellInitInstall],
  ['grep-exit-chain', grepExitChain],
  ['dependency-link', dependencyLink],
  ['interactive-alias', interactiveAlias],
  // Before every rule that judges a post's text: another session's text is not one to correct.
  ['stale-body', staleBody],
  ['attribution', attribution],
  // Before the pull request body rule, whose title deny quotes the title: a private word gets this rule's deny first.
  ['public-text', publicText],
  ['pr-body', prBody],
  ['review-gate', reviewRequest],
  ['review-rounds', reviewRounds],
  ['review-signoff', reviewSignoff],
  ['decisions-set', decisionsSet],
  ['project-init', projectInit],
  ['review-extend', reviewExtend],
  ['review-delegate', reviewDelegate],
  ['findings-filed', findingsFiled],
  ['review-fallback', reviewFallback],
  ['product-feedback-answer', productFeedbackAnswer],
  ['product-feedback-post', productFeedbackPost],
  // Accepted residual: the waiver's reads in merge-review can spend the shared 4 s, so ready-hold in the same command
  // finds no time left and lets `gh pr ready` run. It needs a waivable merge and a ready in one slow command: contrived.
  ['merge-review', mergeReview],
  ['ready-hold', readyHold],
  // After the ready hold, which pays nothing in a project without product feedback: one pr view, and one GraphQL read
  // when no check is pending, under its own deadline that also ends 4 s after this process started.
  ['ready-checks', readyChecks],
  ['push-first', pushFirst],
  ['main-checkout', mainCheckout],
];

// The hook's body, for the payload `input`; `start` is when the call began, 0 for the hook's own process (lib/hook-io.mjs
// callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input, { start = 0 } = {}) {
  const command = input.tool_input?.command;
  if (input.tool_name !== 'Bash' || typeof command !== 'string' || command === '') return;
  // This guard judged a call of the session the payload names, which is the root on every host, so a descendant's call
  // refreshes the root's record (lib/guard-receipt.mjs). It carries the time and the setup's own identifier, nothing of
  // its own: the guard never claims what registered, and never hashes itself. It writes nothing under a host whose
  // setup published no identifier, and never reads a record, so no receipt can make this guard stand down.
  noteGuardFiring(input.session_id);
  // An attempt clone is linked only for the session the payload names (lib/attempt-clone.mjs).
  anchorClones({ session: input.session_id });
  // `startedAt`: when this call began, its process's start under a host, for a rule that bounds its network calls by the hook's own time (merge-review's
  // unattended waiver, ready-hold).
  // The non-blocking lines the rules have for the session, such as the merge guard's for a project read that failed.
  // They are printed together once every rule has run, so a later rule's block is the only thing the agent reads then,
  // and a rule that throws loses its own note alone.
  const notes = [];
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  // `project`: the project at the call's folder, opened once for the rules that read that folder (as hook-agent-gates.mjs
  // reads at most once a call), null for no project. It is opened when a rule first asks, so a command an earlier rule
  // blocks pays no read for it. A read that throws gives undefined, so each of those rules opens its own and keeps its
  // own failure handling. main-checkout and push-first open their own, at the folder they judge.
  let opened;
  const context = {
    cwd,
    env: process.env,
    input,
    startedAt: performance.timeOrigin + start,
    note: (text) => notes.push(text),
    get project() {
      opened ??= { value: openOnce(cwd) };
      return opened.value;
    },
  };
  for (const [name, rule] of RULES) {
    // A rule that throws lets the command through that rule alone: the later rules still run.
    let reason = null;
    try {
      reason = rule.check(command, context);
    } catch {
      continue;
    }
    if (reason) await block(input, name, reason);
  }
  if (notes.length) print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: notes.join('\n') } }));
}

// The project at `cwd` for context.project, or undefined when the read throws.
function openOnce(cwd) {
  try {
    return findProject(cwd);
  } catch {
    return undefined;
  }
}

export const handle = withAttemptWarning('PreToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);
