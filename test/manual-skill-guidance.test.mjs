import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function skill(name) {
  return readFileSync(new URL(`../plugins/aidrian/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
}

test('an unmatched explicit issue stops lookup before branch and newest-plan fallbacks', () => {
  const lookup = skill('plan-review').split('## 1. Find the plan')[1].split('## 2. Preflight')[0];
  const first = lookup.match(/^1\. ([\s\S]*?)^2\. .*`workspace_decision\.branch_name`.*\n3\. The newest plan/mu);
  assert.ok(first);
  assert.match(first[1], /No match for an explicit issue key or URL: stop and report the missing issue plan/u);
  assert.match(first[1], /No branch key or no match for it: continue/u);
});

test('missing and stale issue plans need a Human-led issue planning session', () => {
  const guidance = skill('plan-review').split('## 3. Gates')[0].replace(/\s+/gu, ' ');
  assert.match(guidance, /None: stop\..*`planning-agent` only for non-issue plans/u);
  assert.match(guidance, /missing or stale issue plans, only the Human starts `issue-plan` where installed/u);
  assert.doesNotMatch(guidance, /dedicated session/u);
  assert.match(guidance, /If absent, .*session where `issue-plan` is available.*Never substitute `planning-agent`/u);
  assert.match(guidance, /`issue-plan --mode revise`.*review as is, or stop.*critical flow, offer only revise or stop/u);
});

test('health uses the shared agent naming rule for every host', () => {
  const health = skill('harness-health');
  if (/^Before you start, follow the `knowledge` skill\./mu.test(health)) return;
  const names = skill('knowledge').match(/Look for it (as `aidrian:<name>` [^\n]+)/u);
  assert.ok(names);
  assert.ok(health.includes(names[1]), names[1]);
});

test('the health fix row distinguishes manual triage from inbox inspection', () => {
  const row = skill('harness-health').split('\n').find(line => line.startsWith('| `lesson-triage` |'));
  assert.match(row, /Only the Human starts `lesson-triage` in a dedicated session where installed/u);
  assert.match(row, /If absent, .*session with the skill/u);
  assert.match(row, /`aidrian lesson list` only lists pending lessons/u);
});
