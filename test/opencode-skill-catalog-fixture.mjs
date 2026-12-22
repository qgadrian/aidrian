// Expected policy, independent of the installer and its ID resolver.
import { manualSkills } from '../plugins/aidrian/lib/handoff-brief.mjs';

export const attended = ['issue-plan', 'visual-brief', 'decision-review', 'harness-setup'];
export const offeredSkills = ['knowledge', 'adr-writer', 'lesson', 'harness-health', 'session-handoff', 'session-continue',
  'worktree-new', 'worktree-cleanup', 'challenge', 'persona-audit', 'planning-agent', 'initiative-agent', 'agent-issue-writer', 'plan-review', 'quorum',
  'design-import', 'knowledge-update', 'specialist-review', 'issue-verify-ac', 'pr-write', 'pr-screenshot', 'pr-review-loop', 'worktree-integrate', 'pr-review', 'pr-review-fix',
  'orchestration', 'issue-implement', 'plan-implement', 'pr-product-feedback', ...attended];

export const excluded = [
  ['pr-auto-merge', 'The Human merges on OpenCode.'],
  ['persona-audit-triage', 'Disposable scripted trials do not verify human confirmation or live routing.'],
  ['skill-writer', 'Running skill evaluation cases on OpenCode is unverified.'],
];

export const unavailableSkills = [...manualSkills()].filter(id => !attended.includes(id)).concat(excluded.map(([id]) => id));
