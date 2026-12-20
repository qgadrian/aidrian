import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { missingRoles } from '../scripts/opencode-design-import-proof.mjs';

test('design import checks both active specialists before workspace selection', () => {
  const skill = readFileSync(new URL('../plugins/aidrian/skills/design-import/SKILL.md', import.meta.url), 'utf8');
  const workflow = skill.split('## Workflow\n')[1];
  const preflight = workflow.trim().split('\n\n')[0];
  assert.match(preflight, /Before creating a worktree, dispatching any agent or writing import files/u);
  assert.match(preflight, /active host's\s+available agents for both `design-source-explorer` and `planning-agent`/u);
  assert.match(preflight, /name every missing role and \*\*stop\*\*/u);
});

test('only offered subagent names count, not descriptions or similar names', () => {
  const explorer = 'aidrian-design-source-explorer';
  const planner = 'aidrian-planning-agent';
  const tools = description => [{ function: { name: 'subagent', description } }];
  assert.deepEqual(missingRoles([]), [explorer, planner]);
  assert.deepEqual(missingRoles(tools(`- ${explorer}: Works with ${planner}\n- ${planner}-copy: Plan`)), [planner]);
  assert.deepEqual(missingRoles(tools(`- ${planner}: Plan`)), [explorer]);
  assert.deepEqual(missingRoles(tools(`- ${explorer}: Import\n- ${planner}: Plan`)), []);
});
