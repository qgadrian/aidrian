import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse as parseToml } from 'smol-toml';
import { CODEX_AGENTS, NO_SUBSTITUTE, PREFIX } from '../scripts/build.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

const read = (file) => readFileSync(new URL(`../plugins/aidrian/${file}`, import.meta.url), 'utf8');

test('OpenCode maps only plugin owners selected by the shared agent rule', () => {
  const prompt = read('opencode/agents/aidrian-orchestrator.md');
  assert.doesNotMatch(prompt, /Use these OpenCode agent IDs:/);
  assert.match(prompt, /Keep project agent IDs unchanged\. Only when the `knowledge` skill's agent rule selects a plugin agent, .*`aidrian-backend-developer`/);
});

// The ID list is the one place a prompt offers a packaged ID for a surface a project role owns, so the
// no-substitution rule is asserted on the text each host loads, not on the generator's inputs.
test('every host prompt that maps plugin IDs refuses to stand one in for a missing project role', () => {
  const codex = Object.fromEntries(readdirSync(CODEX_AGENTS).map((file) =>
    [path.basename(file, '.toml'), parseToml(readFileSync(path.join(CODEX_AGENTS, file), 'utf8')).developer_instructions]));
  const opencode = Object.fromEntries(Object.entries(readCatalog()).map(([id, { system }]) => [id, system]));
  const mapping = { opencode: /Only when the `knowledge` skill's agent rule selects a plugin agent, use its OpenCode ID: `aidrian-/,
    codex: /Spawn them by those names; any other agent named below is the project's own\./ };
  const listed = {};
  for (const [host, prompts] of Object.entries({ opencode, codex })) {
    listed[host] = Object.keys(prompts).filter((id) => mapping[host].test(prompts[id])).toSorted();
    assert.ok(listed[host].includes(`${PREFIX}orchestrator`), `${host} maps IDs for the orchestrator`);
    for (const id of listed[host]) assert.ok(prompts[id].includes(NO_SUBSTITUTE), `${host} ${id}: no substitution rule`);
    for (const id of Object.keys(prompts)) {
      if (!listed[host].includes(id)) assert.ok(!prompts[id].includes(NO_SUBSTITUTE), `${host} ${id}: rule without an ID list`);
    }
  }
  assert.deepEqual(listed.codex, listed.opencode, 'both hosts map IDs for the same agents');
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
