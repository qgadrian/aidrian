// Both entries install the same hooks and skills. Only the embedded entry supplies a usage client.

import { setup } from './bridge.mjs';
import { applyChoices, inspectRoles, nativeRoles, profileRpc, profileVersion } from './orchestration.mjs';
import { linkedCheckout } from '../lib/linked-checkout.mjs';
import { readCatalog } from './agents.mjs';
import { SESSION_GUARDS } from './routes.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Literal sources keep the full catalog visible to the auto-merge dependency check.
const skills = {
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
};

export function projectSkillId(source) {
  if (/^[\w-]+$/.test(source)) return source;
  const id = source.slice('aidrian:'.length);
  return source.startsWith('aidrian:') && Object.hasOwn(skills, id) ? id : null;
}

export async function install(context, client) {
  const guards = context?.options?.sessionGuards === true ? SESSION_GUARDS : undefined;
  await setup(context, { guards, client });
  if (context.options?.orchestration === true) {
    const catalog = readCatalog();
    await context.tool.hook('execute.before', event => applyChoices(context, event, catalog, linkedCheckout));
    await context.rpc.register(profileRpc, {
      inspect: async () => {
        const directory = context.location.directory;
        const { data } = await context.agent.list({});
        return { directory, profileVersion, ...inspectRoles(data, catalog), nativeRoles: nativeRoles(data, catalog) };
      },
    });
  }
  if (typeof context?.skill?.transform !== 'function') return;
  try {
    await context.skill.transform((editor) => {
      // Only translate the known manual marker. Unknown fields still skip the entry.
      for (const [id, url] of Object.entries(skills)) {
        try {
          if (editor.get(id)) continue;
          const path = fileURLToPath(url);
          const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
          const match = /^---\nname: ([\w-]+)\ndescription: ([^\n]+)\n(disable-model-invocation: true\n)?---\n+([\s\S]+)$/u.exec(source);
          if (!match || match[1] !== id) continue;
          const [, name, description, manual, content] = match;
          const entry = { id, name, description, path, content };
          if (manual) entry.autoinvoke = false;
          editor.add(entry);
        } catch {
          // One unavailable skill must not hide the rest, even when the host reapplies the transform later.
        }
      }
    });
  } catch {
    // Skill discovery must never disable the hooks already registered.
  }
}
