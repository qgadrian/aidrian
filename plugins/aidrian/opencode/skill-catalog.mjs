// The skills this plugin installs on OpenCode, and the one reading of a skill ID a source declares. A leaf: it imports
// no module at all, so a caller that needs only the ID reading, such as the project-agent registration `aidrian check`
// runs (lib/agent-registration.mjs), never loads the bridge's own graph for it.
// Literal sources keep the full catalog visible to the auto-merge dependency check.
export const SKILL_SOURCES = {
  knowledge: new URL('../skills/knowledge/SKILL.md', import.meta.url),
  'adr-writer': new URL('../skills/adr-writer/SKILL.md', import.meta.url),
  lesson: new URL('../skills/lesson/SKILL.md', import.meta.url),
  'harness-health': new URL('../skills/harness-health/SKILL.md', import.meta.url),
  'session-handoff': new URL('../skills/session-handoff/SKILL.md', import.meta.url),
  'session-continue': new URL('../skills/session-continue/SKILL.md', import.meta.url),
  'worktree-new': new URL('../skills/worktree-new/SKILL.md', import.meta.url),
  'worktree-cleanup': new URL('../skills/worktree-cleanup/SKILL.md', import.meta.url),
  challenge: new URL('../skills/challenge/SKILL.md', import.meta.url),
  'persona-audit': new URL('../skills/persona-audit/SKILL.md', import.meta.url),
  'planning-agent': new URL('../skills/planning-agent/SKILL.md', import.meta.url),
  'initiative-agent': new URL('../skills/initiative-agent/SKILL.md', import.meta.url),
  'agent-issue-writer': new URL('../skills/agent-issue-writer/SKILL.md', import.meta.url),
  'plan-review': new URL('../skills/plan-review/SKILL.md', import.meta.url),
  quorum: new URL('../skills/quorum/SKILL.md', import.meta.url),
  'design-import': new URL('../skills/design-import/SKILL.md', import.meta.url),
  'knowledge-update': new URL('../skills/knowledge-update/SKILL.md', import.meta.url),
  'specialist-review': new URL('../skills/specialist-review/SKILL.md', import.meta.url),
  'issue-verify-ac': new URL('../skills/issue-verify-ac/SKILL.md', import.meta.url),
  'pr-write': new URL('../skills/pr-write/SKILL.md', import.meta.url),
  'pr-screenshot': new URL('../skills/pr-screenshot/SKILL.md', import.meta.url),
  'pr-review-loop': new URL('../skills/pr-review-loop/SKILL.md', import.meta.url),
  'worktree-integrate': new URL('../skills/worktree-integrate/SKILL.md', import.meta.url),
  'pr-review': new URL('../skills/pr-review/SKILL.md', import.meta.url),
  'pr-review-fix': new URL('../skills/pr-review-fix/SKILL.md', import.meta.url),
  orchestration: new URL('../skills/orchestration/SKILL.md', import.meta.url),
  'issue-implement': new URL('../skills/issue-implement/SKILL.md', import.meta.url),
  'plan-implement': new URL('../skills/plan-implement/SKILL.md', import.meta.url),
  'pr-product-feedback': new URL('../skills/pr-product-feedback/SKILL.md', import.meta.url),
  'issue-plan': new URL('../skills/issue-plan/SKILL.md', import.meta.url),
  'visual-brief': new URL('../skills/visual-brief/SKILL.md', import.meta.url),
  'decision-review': new URL('../skills/decision-review/SKILL.md', import.meta.url),
  'harness-setup': new URL('../skills/harness-setup/SKILL.md', import.meta.url),
  'persona-audit-triage': new URL('../skills/persona-audit-triage/SKILL.md', import.meta.url),
  'skill-writer': new URL('../skills/skill-writer/SKILL.md', import.meta.url),
  'pr-auto-merge': new URL('../skills/pr-auto-merge/SKILL.md', import.meta.url),
  'pr-merge-when-green': new URL('../skills/pr-merge-when-green/SKILL.md', import.meta.url),
  'lesson-triage': new URL('../skills/lesson-triage/SKILL.md', import.meta.url),
  autopilot: new URL('../skills/autopilot/SKILL.md', import.meta.url),
};

// The OpenCode skill resource a source's declared skill ID names: a plain ID as it stands, and an `aidrian:<id>` of
// this catalog without its prefix, since the installed skill carries the bare ID; null for anything else.
export function projectSkillId(source) {
  if (/^[\w-]+$/.test(source)) return source;
  const id = source.slice('aidrian:'.length);
  return source.startsWith('aidrian:') && Object.hasOwn(SKILL_SOURCES, id) ? id : null;
}
