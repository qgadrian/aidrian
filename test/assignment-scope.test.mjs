import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function skill(name) {
  return readFileSync(new URL(`../plugins/aidrian/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
}

test('only a standalone quorum ends at the report', () => {
  const report = skill('quorum').split('## Report\n')[1];
  assert.ok(report.includes('Standalone, end here.'));
  assert.ok(report.includes('return the report to the caller as progress, not approval'));
  assert.ok(report.includes('In the same turn, check remaining scope and take the next authorized step'));
});

test('orchestration resumes after CI without bypassing waits or approvals', () => {
  const workflow = skill('orchestration');
  const dispatch = workflow.split('## Dispatches that go quiet')[1].split('## 2.')[0];
  assert.ok(dispatch.includes('Wait in the foreground unless the host delivers completion notifications'));
  assert.ok(dispatch.includes('nested report or background completion (including CI), check remaining scope'));
  assert.ok(dispatch.includes('Continue independent authorized work in the same turn. Neither grants approval.'));
  assert.ok(dispatch.includes('Stop only if done, paused, cancelled or blocked.'));
  assert.ok(workflow.includes('**The stop rule.** Stop rounds'));
});
