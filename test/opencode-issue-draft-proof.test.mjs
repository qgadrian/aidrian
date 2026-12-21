import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { draft } from '../scripts/opencode-issue-draft-proof.mjs';
import { fixtureVerifier } from '../scripts/opencode-proof-checkout.mjs';

test('issue draft rejects an in-place change to the untracked writer config', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-draft-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' });
  run('git', 'init', '-q');
  mkdirSync(file('config/opencode'), { recursive: true });
  mkdirSync(file('bin'));
  symlinkSync(process.execPath, file('bin/node'));
  const config = file('config/opencode/opencode.json');
  writeFileSync(config, '{"agents":{}}');
  const verify = fixtureVerifier({ file, run });
  verify();
  writeFileSync(config, '{"agents":{}}\n');
  assert.throws(verify, /Fixture changed: config\/opencode\/opencode.json/u);
  writeFileSync(config, '{"agents":{}}');
  rmSync(file('bin/node'));
  symlinkSync('other', file('bin/node'));
  assert.throws(verify, assert.AssertionError);
});

test('issue draft requires tracked implementation evidence before sizing and separates owners', () => {
  const source = 'src/retry.mjs';
  const code = '1: export const shouldRetry = attempt => attempt < 2;';
  assert.throws(() => draft('', code));
  assert.throws(() => draft(source, 'export * from "./impl.mjs";'));
  const text = draft(source, code);
  assert.match(text, /^Title: Allow a third retry\nBody:\n/u);
  assert.match(text, /Blocked by #12/u);
  const plan = JSON.parse(text.split('```json\n')[1].split('\n```')[0]);
  assert.deepEqual(plan.issue_fields, { priority: 'Medium', effort: 'Low' });
  assert.deepEqual(plan.verification_flow, ['node --test retry.test.mjs']);
  assert.deepEqual(plan.approval_gates[0].owners, ['code-reviewer']);
  assert.deepEqual([plan.execution_owner, ...plan.review_owners, ...plan.validation_owners],
    ['backend-developer', 'code-reviewer', 'e2e-runner']);
});
