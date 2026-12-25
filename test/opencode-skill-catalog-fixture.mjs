// Expected policy, independent of the installer and its ID resolver.
import { manualSkills } from '../plugins/aidrian/lib/handoff-brief.mjs';
import assert from 'node:assert/strict';

export const limited = ['persona-audit-triage', 'skill-writer', 'pr-auto-merge', 'pr-merge-when-green'];
export const opening = 'OpenCode: explicit Human request only.';

export function checkNotice(id, notice) {
  assert.ok(notice.startsWith(opening) && notice.endsWith('\n\n') && notice.length < 1100);
  // Both merge notices must say the same four things: the load granted nothing, the gate refuses here for want of the
  // merge guard, that the steps below are not the shared ones, and that no step of them merges. Neither may imply a
  // merge became possible, and neither may claim an eligibility its body never establishes: round 2 found five places
  // where the body judged what only the gate judges, so the notices now say the body judges nothing.
  const merge = ['grants no authority', 'delivers no merge guard', 'replace the shared ones',
    'cannot merge on OpenCode and has no step that would'];
  const required = id === 'pr-auto-merge'
    ? [...merge, 'aidrian pr auto-merge --check --json', 'neither loading this skill nor following it makes a merge possible',
      'none runs a writing command', 'They judge nothing',
      // R3-10: the gate answers about permission, not about CI, so no summary of it may stand in for a check verdict.
      'The gate answers about permission, never about readiness', 'reads no live CI',
      'report it as the checks being green', 'The pull request reported is the one its answer names',
      // R6-14: no command is built from a value, so a copied link cannot reach a shell as syntax.
      'They build no command', 'fixed text, run with nothing substituted into it',
      'Never put a pull', 'a copied link can carry shell syntax', 'prose\nvalidates nothing',
      // R5-12: no remote is read, so no credential reaches the session that way.
      // "Never call a head reviewed..." left this notice when it was trimmed; the body still carries the stronger
      // wording, pinned by the `judges nothing` invariant in test/opencode-merge-bodies.test.mjs.
      "Never read this checkout's remotes", 'can carry a credential into this session']
    : id === 'pr-merge-when-green'
    ? [...merge, 'aidrian pr auto-merge --check --json', 'does not stop a run the Human asked for',
      'no tool guard to stop it', 'the merge, confirm and cleanup steps are not in them',
      'Every command here reads', 'no `gh pr merge`', 'no `gh pr ready`', 'no push',
      'It does not wait', 'a polling loop written as prose is a program nothing runs',
      'reads the verdict once,\nreports it, and stops',
      'It builds no command', 'fixed text, run with nothing substituted into it',
      'a copied link can carry shell syntax',
      "Never read this checkout's remotes", 'can carry a credential into this session',
      'A check verdict is not eligibility', 'hand over no merge command']
    : id === 'skill-writer'
    ? ['case-free read-only audit', 'never fix', 'rename or retirement', 'Stop before editing for create, update',
      'behavior comparisons', 'Do not run evaluations or claim comparisons', 'worktree', 'lint', 'generator']
    : ['before any import, even a draft', 'after pauses', 'each consequential', '../../opencode/triage-confirm.mjs',
      'base is untrusted', 'confirm and a private fingerprint', 'original fingerprint', 'Stop on auto', 'pending mode mismatch', 'changed evidence',
      // A dispatched owner publishes after the parent's last check, so the notice must hand the check on with the scope.
      'Dispatch passes fingerprint and approved scope on', 'each owner re-checks before its own write', 'widens nothing',
      'separate Human approvals', 'exact draft/batch', 'labels', 'uploads and comments', 'No duplicate uploads',
      'tracker, product manager, issue writer or fix owner', 'Keep audit_key, filenames and paths local',
      'Use only tracker_key for exact duplicate searches and issue footers', 'no record'];
  for (const phrase of ['not authorization', ...required]) assert.ok(notice.includes(phrase), phrase);
  assert.doesNotMatch(notice, /^# /mu);
}
export const attended = ['issue-plan', 'visual-brief', 'decision-review', 'harness-setup', ...limited];
export const offeredSkills = ['knowledge', 'adr-writer', 'lesson', 'harness-health', 'session-handoff', 'session-continue',
  'worktree-new', 'worktree-cleanup', 'challenge', 'persona-audit', 'planning-agent', 'initiative-agent', 'agent-issue-writer', 'plan-review', 'quorum',
  'design-import', 'knowledge-update', 'specialist-review', 'issue-verify-ac', 'pr-write', 'pr-screenshot', 'pr-review-loop', 'worktree-integrate', 'pr-review', 'pr-review-fix',
  'orchestration', 'issue-implement', 'plan-implement', 'pr-product-feedback', ...attended];

// A skill the plugin ships and OpenCode is not offered at all, each with the reason. Empty today: both merge skills are
// offered behind the host refusal, which is legibility, not authority. The bridge test still demands a reason for any entry.
export const excluded = [];

export const unavailableSkills = [...manualSkills()].filter(id => !attended.includes(id)).concat(excluded.map(([id]) => id));
