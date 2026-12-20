import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { answers, completedAnswers, ledgerFor, rolesFor } from '../scripts/opencode-quorum-proof.mjs';
import { cli, project, write } from './quorum-fixture.mjs';

test('configured plan roles require the separate architect before dispatch', async t => {
  const { root } = project(t);
  const roles = async () => JSON.parse((await cli(['quorum', 'roles', 'plan'], { cwd: root })).stdout);
  const names = ['aidrian-code-reviewer', 'aidrian-product-manager', 'aidrian-architect'];
  const tools = ids => [{ function: { name: 'subagent', description: ids.map(id => `- ${id}: role`).join('\n') } }];
  const catalog = tools(names);
  const defaults = await roles();
  assert.throws(() => rolesFor(defaults, catalog));
  write(root, '.aidrian/config.json', JSON.stringify({ version: 1, quorum: { plan: { b: { provider: 'agent' } } } }));
  const plan = await roles();
  assert.equal(rolesFor(plan, tools([...names.slice(0, 2), 'aidrian-architect-extra'])), null);
  assert.deepEqual(rolesFor(plan, catalog), names);
  assert.throws(() => rolesFor({ ...plan, judge: plan.roles.A }, catalog));
});

test('both adversaries must return their own completed result before ruling', () => {
  const calls = answers.slice(0, 2).map((a, i) => ({ id: `call_${i}`, description: `role${i}`, text: JSON.stringify(a) }));
  const receipts = calls.map(({ id }, i) => ({ role: 'tool', tool_call_id: id, content: `(sessionID: ses_${i})` }));
  const results = calls.map(({ description, text }, i) => ({ role: 'user',
    content: `<background-result kind="subagent" sessionID="ses_${i}" state="completed" description="${description}">\n${text}\n</background-result>` }));
  assert.equal(completedAnswers([...receipts, results[1]], calls), undefined);
  assert.equal(completedAnswers([...receipts, results[0], results[0]], calls), undefined);
  assert.deepEqual(completedAnswers([...receipts, ...results], calls), answers.slice(0, 2));
});

test('the real checker accepts each probe round and rejects stale evidence and false diversity', async t => {
  const { check, plan } = project(t);
  writeFileSync(plan, '# Export\n\n## Approach\nJoin raw fields with commas.\n');
  const ledger = ledgerFor(plan, 'abc', answers);
  for (const count of [2, 3, 4]) {
    const value = ledgerFor(plan, 'abc', answers.slice(0, count));
    const result = await check(value);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.lines, ['checked: mode plan, 1 objections, 0 opinion, 0 problems']);
    assert.deepEqual(result.ledger, value);
  }
  assert.equal((await check({ ...ledger, same_model: false, same_model_reason: null })).status, 1);
  assert.equal((await check({ ...ledger, proportionality: undefined })).status, 1);
  writeFileSync(plan, '# Export\n');
  assert.equal((await check(ledger)).status, 1);
});
