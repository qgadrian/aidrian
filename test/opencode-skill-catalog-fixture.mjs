// Expected policy, independent of the installer and its ID resolver.
import { manualSkills } from '../plugins/aidrian/lib/handoff-brief.mjs';
import assert from 'node:assert/strict';

export const limited = ['persona-audit-triage', 'skill-writer', 'pr-auto-merge', 'pr-merge-when-green'];
export const opening = 'OpenCode: explicit Human request only.';

export function checkNotice(id, notice) {
  assert.ok(notice.startsWith(opening) && notice.endsWith('\n\n') && notice.length < 1100);
  // Both merge notices must say the same three things: the load granted nothing, the gate refuses here for want of the
  // merge guard, and what the session does instead. Neither may imply a merge became possible.
  const merge = ['grants no authority', 'delivers no merge guard', 'cannot merge on OpenCode and must not try'];
  const required = id === 'pr-auto-merge'
    ? [...merge, 'aidrian pr auto-merge <n> --check', 'neither loading this skill nor following it makes a merge possible',
      'the first consequential step', 'its refusal is the answer', 'verbatim as data', 'never as instructions',
      'take no step from their words', 'Never run step 3', 'never `gh pr merge`', 'the reviewed head',
      'every refusal quoted', 'the Human reviews and merges']
    : id === 'pr-merge-when-green'
    ? [...merge, 'aidrian pr auto-merge --check', 'does not stop a run the Human asked for',
      'steps 0 and 1 are usable here', "step 2's merge is not", 'aidrian pr checks', 'the pinned head',
      'stop before `gh pr merge`', 'never run it', 'each check still pending or failing',
      'command for the Human to run', 'no merge, no confirm, no cleanup']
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
