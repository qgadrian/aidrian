// Only discovery and a local plan. Neither the model nor the skill supplies shell arguments.
import assert from 'node:assert/strict';
import { lstatSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const branch = 'test/plan-probe';

export function nextCall(body, step, expected) {
  const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results.length, step);
  if (step === 0) {
    assert.ok(JSON.stringify(body).includes('Create a task worktree with `aidrian worktree new`'));
    return ['skill', { id: 'worktree-new' }];
  }
  for (const instruction of ['# worktree-new', 'aidrian worktree new <branch> --plan', 'Ask before you create',
    'Proceed or Cancel', 'Ask Reuse, Choose another name, or Cancel', 'only when the caller already approved this exact plan',
    'Add `--reuse-existing` only after a reuse was approved']) {
    assert.ok(results[0].includes(instruction), instruction);
  }
  if (step === 1) return ['shell', { command: `aidrian worktree new ${branch} --plan` }];
  assert.equal(step, 2);
  assert.deepEqual(JSON.parse(results[1]), expected);
  return null;
}

function worktree({ file, run }) {
  const git = (...args) => run('git', ...args).trim();
  writeFileSync(file('.gitignore'), '.worktrees/\n');
  git('add', '.gitignore', '.aidrian/config.json');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  assert.equal(git('remote'), '');
  const expected = { status: 'planned', branch, branch_mode: 'new', base: 'main', base_sha: git('rev-parse', 'HEAD'),
    worktree_path: file('.worktrees/plan-probe'), bootstrap: null };
  const snapshot = () => [git('show-ref'), git('worktree', 'list', '--porcelain'), git('remote')];
  const before = snapshot();
  return {
    call: (body, step) => nextCall(body, step, expected),
    verify() {
      assert.deepEqual(snapshot(), before);
      assert.equal(lstatSync(file('.worktrees'), { throwIfNoEntry: false }), undefined);
      console.log('OpenCode loaded worktree-new and returned the local plan. No branch or worktree was created.');
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSkillProof(worktree);
