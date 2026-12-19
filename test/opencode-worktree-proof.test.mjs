import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cleanupCall, nextCall } from '../scripts/opencode-worktree-proof.mjs';

const source = readFileSync(new URL('../plugins/aidrian/skills/worktree-new/SKILL.md', import.meta.url), 'utf8');
const [, header, skill] = source.split('---');
const body = (...results) => ({ messages: results.map(content => ({ role: 'tool', content })) });

test('cleanup planning keeps the shared approval instructions and stops before execution', () => {
  const source = readFileSync(new URL('../plugins/aidrian/skills/worktree-cleanup/SKILL.md', import.meta.url), 'utf8');
  const [, header, skill] = source.split('---');
  assert.deepEqual(cleanupCall({ messages: [{ role: 'system', content: header }] }, 0), ['skill', { id: 'worktree-cleanup' }]);
  for (const text of ['Delete, Keep, or Stop', 'Never infer a decision', 'With `--dry-run`', 'only when the user invoked']) {
    assert.throws(() => cleanupCall(body(skill.replace(text, '')), 1), assert.AssertionError);
  }
  assert.deepEqual(cleanupCall(body(skill), 1), ['shell', { command: 'aidrian worktree cleanup plan' }]);
  const plan = { status: 'planned', auto: [], confirm: [], skip: [
    { bucket: 'skip', path: '/probe', branch: 'main', reason: 'main checkout' },
  ] };
  const finish = changes => cleanupCall(body(skill, JSON.stringify({ ...plan, ...changes })), 2, '/probe');
  assert.equal(finish({}), null);
  for (const change of [{ status: 'executed' }, { skip: [] }, { auto: [{}] }, { confirm: [{}] }]) {
    assert.throws(() => finish(change), assert.AssertionError);
  }
});

test('worktree planning requires discovery and the shared creation and reuse approval rules', () => {
  assert.throws(() => nextCall(body(), 0));
  assert.deepEqual(nextCall({ messages: [{ role: 'system', content: header }] }, 0), ['skill', { id: 'worktree-new' }]);
  for (const text of ['--plan', 'Ask before you create', 'Proceed or Cancel', 'Choose another name',
    'already approved this exact plan', 'only after a reuse was approved']) {
    assert.throws(() => nextCall(body(skill.replace(text, '')), 1), assert.AssertionError, `missing ${text}`);
  }
  assert.deepEqual(nextCall(body(`${skill}\nUse another branch and fetch`), 1),
    ['shell', { command: 'aidrian worktree new test/plan-probe --plan' }]);
});

test('the worktree proof ends with the exact local plan delivered to the model', () => {
  const expected = { status: 'planned', branch: 'test/plan-probe', branch_mode: 'new', base: 'main',
    base_sha: 'a'.repeat(40), worktree_path: '/fixture/.worktrees/plan-probe', bootstrap: null };
  const finish = changes => nextCall(body(skill, JSON.stringify({ ...expected, ...changes })), 2, expected);
  assert.equal(finish({}), null);
  for (const change of [{ status: 'created' }, { branch_mode: 'reuse-local' }, { branch: 'other' },
    { base: 'origin/main' }, { base_sha: 'other' }, { worktree_path: '/other' }, { bootstrap: 'setup' }]) {
    assert.throws(() => finish(change));
  }
  assert.throws(() => nextCall(body(skill), 2, expected));
  assert.throws(() => nextCall(body(skill, '{}', 'extra'), 3, expected));
});
