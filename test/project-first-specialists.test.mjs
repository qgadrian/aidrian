import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file) => readFileSync(new URL(`../plugins/aidrian/${file}`, import.meta.url), 'utf8');

test('OpenCode maps only plugin owners selected by the shared agent rule', () => {
  const prompt = read('opencode/agents/aidrian-orchestrator.md');
  assert.doesNotMatch(prompt, /Use these OpenCode agent IDs:/);
  assert.match(prompt, /Keep project agent IDs unchanged\. Only when the `knowledge` skill's agent rule selects a plugin agent, .*`aidrian-backend-developer`/);
});

test('issue and local plan phase zero share the named agent check before dependent work', () => {
  const contract = read('skills/issue-implement/SKILL.md');
  const check = contract.split('**Named agents.**')[1]?.split('\n- ')[0] ?? '';
  assert.match(check, /every agent named in the issue or plan.*`primary_owner`/);
  assert.match(check, /reviewers and validators.*before dependent work starts/);
  assert.match(check, /missing agents by name in `blockers`\. Stop and ask before any substitution/);
  assert.match(read('skills/issue-implement/steps/phase-0-resolve.md'), /authority contract's \*\*Named agents\*\* check/);
  const plan = read('skills/plan-implement/SKILL.md');
  assert.match(plan, /## Phase 0:[^]*?authority contract's \*\*Named agents\*\* check[^]*?\*\*Gates\.\*\*/);
});
