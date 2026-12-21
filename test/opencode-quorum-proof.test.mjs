import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { answers, completedAnswers, ledgerFor, rolesFor, validationReturned } from '../scripts/opencode-quorum-proof.mjs';
import { checkExports } from '../scripts/opencode-design-import-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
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
  const receipts = calls.map(({ id }, i) => ({ role: 'tool', tool_call_id: id,
    content: `The subagent is working in the background (sessionID: ses_${i}).` }));
  const results = calls.map(({ description, text }, i) => ({ role: 'user',
    content: `<background-result kind="subagent" sessionID="ses_${i}" state="completed" description="${description}">\n${text}\n</background-result>` }));
  assert.equal(completedAnswers([...receipts, results[1]], calls), undefined);
  assert.equal(completedAnswers([...receipts, results[0], results[0]], calls), undefined);
  assert.deepEqual(completedAnswers([...receipts, ...results], calls), answers.slice(0, 2));
  const confirmed = new Map();
  assert.equal(completedAnswers([...receipts, results[1]], calls, confirmed), undefined);
  assert.deepEqual(completedAnswers([...receipts, results[0]], calls, confirmed), answers.slice(0, 2));
  const check = { role: 'tool', tool_call_id: 'check1', content: 'checked: mode plan, 1 objections, 0 opinion, 0 problems\n' };
  assert.deepEqual(completedAnswers([check], calls, confirmed), answers.slice(0, 2));
  assert.equal(validationReturned([check], 'check1'), true);
  assert.equal(validationReturned([check], 'check2'), false);
  assert.throws(() => validationReturned([{ ...check, content: 'failed' }], 'check1'));
  assert.throws(() => validationReturned([check, check], 'check1'));
});

test('child text waits for its dispatch receipt and a subsequent matching completion', () => {
  const call = { id: 'dispatch', description: 'Check CSV scope', text: JSON.stringify(answers[1]) };
  const receipt = { role: 'tool', tool_call_id: call.id,
    content: 'The subagent is working in the background (sessionID: ses_scope).' };
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_scope" state="completed" description="${call.description}">\n${call.text}\n</background-result>` };
  const confirmed = new Map();
  const collect = (...messages) => completedAnswers(messages, [call], confirmed);
  assert.equal(collect({ ...receipt, tool_call_id: 'other' }, result), undefined);
  assert.equal(collect(result, receipt), undefined);
  assert.throws(() => collect({ ...receipt, content: 'Failed' }, result), /Missing dispatched session ID/u);
  assert.throws(() => collect(receipt, receipt, result), /Duplicate tool receipt/u);
  assert.equal(confirmed.size, 0);
  assert.deepEqual(collect(receipt, result), [answers[1]]);
});

test('each exported role must match the installed catalog including permissions', () => {
  const root = `${import.meta.dirname}/../plugins/aidrian`;
  const { agents } = agentSnippet(['aidrian-code-reviewer', 'aidrian-product-manager', 'aidrian-architect']);
  checkExports(agents, root);
  for (const [id, role] of Object.entries(agents)) {
    const changed = { ...agents, [id]: { ...role, permissions: null } };
    assert.throws(() => checkExports(changed, root), error =>
      error.code === 'ERR_ASSERTION' && error.message.split('\n')[0] === `Installed ${id} differs from the offered export`);
  }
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
