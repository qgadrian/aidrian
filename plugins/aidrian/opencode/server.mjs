// The server entry OpenCode loads from this package: its plugin object, `{ id, setup }`. It imports nothing from
// OpenCode's plugin package, whose `define` returns its argument as it is. Only a fixed registry can
// be selected through plugin options. Host arguments never reach the bridge's test seams.

import { setup } from './bridge.mjs';
import { applyChoices, inspectRoles, profileRpc } from './orchestration.mjs';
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
  'plan-review': new URL('../skills/plan-review/SKILL.md', import.meta.url),
  'specialist-review': new URL('../skills/specialist-review/SKILL.md', import.meta.url),
  'issue-verify-ac': new URL('../skills/issue-verify-ac/SKILL.md', import.meta.url),
};

async function install(context) {
  await setup(context, context?.options?.sessionGuards === true ? { guards: SESSION_GUARDS } : undefined);
  if (context.options?.orchestration === true) {
    const catalog = readCatalog();
    await context.tool.hook('execute.before', event => applyChoices(context, event));
    await context.rpc.register(profileRpc, {
      inspect: async () => {
        const { findProject } = await import('../lib/project.mjs');
        const { loadConfig } = await import('../lib/config.mjs');
        const directory = context.location.directory;
        const project = findProject(directory);
        const loaded = project && loadConfig(project);
        if (loaded?.errors.length) throw new Error('Check project settings with aidrian check.');
        const { data } = await context.agent.list({});
        const roles = inspectRoles(data, catalog, loaded?.config.models.opencode.agents, project?.localModels?.opencode?.agents);
        return { directory, ...roles, review: loaded?.config.review.engine ?? loaded?.config.reviewEngine ?? 'auto' };
      },
    });
  }
  if (typeof context?.skill?.transform !== 'function') return;
  try {
    await context.skill.transform((editor) => {
      // Only verified workflows. Extra frontmatter (including invocation restrictions) needs host support first.
      for (const [id, url] of Object.entries(skills)) {
        try {
          if (editor.get(id)) continue;
          const path = fileURLToPath(url);
          const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
          const match = /^---\nname: ([\w-]+)\ndescription: ([^\n]+)\n---\n+([\s\S]+)$/u.exec(source);
          if (!match || match[1] !== id) continue;
          editor.add({ id, name: id, description: match[2], path, content: match[3] });
        } catch {
          // One unavailable skill must not hide the rest, even when the host reapplies the transform later.
        }
      }
    });
  } catch {
    // Skill discovery must never disable the hooks already registered.
  }
}

export default { id: 'aidrian', setup: install };
