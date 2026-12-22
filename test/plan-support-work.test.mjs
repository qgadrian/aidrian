import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const text = path => readFileSync(new URL(`../plugins/aidrian/${path}`, import.meta.url), 'utf8');
const flat = value => value.replace(/\s+/gu, ' ');

test('a plan is ready only when its checks can run and its owners can be dispatched', () => {
  const ready = flat(text('skills/planning-agent/references/plan-file.md')
    .split('## Decision-complete definition')[1].split('## Re-entry contract')[0]);
  assert.match(ready, /every required check can run as the plan stands/u);
  assert.match(ready, /both requires and forbids, or marks blocked, is an `Open questions` entry/u);
  assert.match(ready, /every `primary_owner` is an agent the running session can dispatch/u);
  assert.match(ready, /Check every condition again on each revision/u);
  assert.match(ready, /every support slice.*names in `closure_criteria` the slice that calls it/u);
});

test('implementation does not start on a plan only its author called ready', () => {
  const start = flat(text('skills/plan-implement/SKILL.md').split('## Phase 0: resolve the plan')[1].split('## Substitutions')[0]);
  assert.match(start, /two or more implementation slices, none started, and no `plan-review` report/u);
  assert.match(start, /`--findings-only` first: a blocking finding stops the run/u);
});

test('plan review blocks a check that cannot run and questions support work', () => {
  const lens = flat(text('skills/plan-review/references/review-lens.md'));
  assert.match(lens, /\*\*Blocking flaw\*\*:[^*]*a required check with no way to run it/u);
  assert.match(lens, /\*\*Support work earns its place\.\*\*.*no caller in the plan.*is overbuild/u);
  assert.match(lens, /each `primary_owner` an agent this session can dispatch/u);
});

test('support work added during a run is questioned before it is dispatched', () => {
  const between = flat(text('skills/issue-implement/steps/phases-1-4-implement.md').split('## Phase 4: between slices')[1]);
  assert.match(between, /\*\*Support work\.\*\* Before the first dispatch.*does the project already have one.*which slice cannot finish without it/u);
  assert.match(between, /`plan-review` runs on it before the dispatch/u);
});

test('every host\'s code reviewer rejects unreached code and misleading tests', () => {
  for (const path of ['agents/code-reviewer.md', 'codex/agents/aidrian-code-reviewer.toml',
    'opencode/agents/aidrian-code-reviewer.md']) {
    const reviewer = flat(text(path));
    assert.match(reviewer, /Reach: code that nothing in the change calls/u, path);
    assert.match(reviewer, /asserts behaviour a user would call broken/u, path);
    assert.match(reviewer, /whose fake supplies the very value the check compares/u, path);
  }
});
