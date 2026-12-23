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
  assert.match(ready, /or the same slice before its checks run, delivers it/u);
  assert.match(ready, /both requires and forbids, or marks blocked, is an `Open questions` entry/u);
  assert.match(ready, /every `primary_owner` is an agent the running session can dispatch/u);
  assert.match(ready, /Check every condition again on each revision/u);
  assert.match(ready, /every support slice.*names in `closure_criteria` what uses it: a slice of the plan, existing code or tests, or the request itself/u);
});

test('implementation does not start on a plan only its author called ready', () => {
  const start = flat(text('skills/plan-implement/SKILL.md').split('## Phase 0: resolve the plan')[1].split('## Substitutions')[0]);
  assert.match(start, /go on only when a completed `plan-review` of the plan's current text cleared it/u);
  assert.match(start, /An apply counts only when the proposed diff went in without edits.*resolves every blocking finding/u);
  assert.match(start, /A blocking finding, or a review that ended `blocked` or `needs_input`, stops the run, whether it is new or an earlier one/u);
});

test('plan review blocks a check that cannot run and questions support work', () => {
  const lens = flat(text('skills/plan-review/references/review-lens.md'));
  assert.match(lens, /\*\*Blocking flaw\*\*:[^*]*a required check with no way to run it/u);
  assert.match(lens, /\*\*Support work earns its place\.\*\*.*is overbuild, and so is one nothing uses/u);
  assert.match(lens, /each `primary_owner` an agent this session can dispatch/u);
});

test('a findings-only plan review ends without asking for an approval', () => {
  const review = flat(text('skills/plan-review/SKILL.md'));
  assert.match(review, /`--findings-only`: no diff, no ask: step 4 ends the run/u);
  assert.match(review, /\*\*Ask\*\*, unless `--findings-only`/u);
  assert.match(review, /Outside `--findings-only`, the Human answered step 4 and an applied plan passed step 5\.4/u);
});

test('support work is questioned before a slice is dispatched and before each fix pass on it', () => {
  const loop = text('skills/issue-implement/steps/phases-1-4-implement.md').split('## Phase 3: one slice at a time')[1].split('## Phase 4')[0];
  const [before, after] = loop.split(/^4\. \*\*Dispatch a fresh agent\*\*/mu);
  assert.match(flat(before), /\*\*Support work gate\.\*\* Before any dispatch.*`plan-review` runs on it before the dispatch/u);
  assert.match(flat(after), /Before a fix pass on support work, planned or not, answer step 3's gate again/u);
});

test('every host\'s code reviewer rejects unused code and misleading tests', () => {
  for (const path of ['agents/code-reviewer.md', 'codex/agents/aidrian-code-reviewer.toml',
    'opencode/agents/aidrian-code-reviewer.md']) {
    const reviewer = flat(text(path));
    assert.match(reviewer, /Reach: code the change adds that nothing uses.*Search the whole project first/u, path);
    assert.match(reviewer, /asserts behaviour a user would call broken/u, path);
    assert.match(reviewer, /whose fake supplies the very value the check compares/u, path);
  }
});
