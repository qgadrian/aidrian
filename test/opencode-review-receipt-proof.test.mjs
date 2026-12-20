import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { repo } from './review-run-fixture.mjs';
import { blocking, config, passFor, completed, received } from '../scripts/opencode-review-receipt-proof.mjs';

test('only the planned reviewer and original head can close the local pass', async t => {
  const r = repo(t, { baseConfig: config, change: write => write('src/app.js', 'export const app = 2;\n') });
  const { out } = await r.cli();
  const head = r.git('rev-parse', 'HEAD');
  const pass = passFor(out, head);
  assert.throws(() => passFor({ ...out, dispatch: [{ ...pass, agent: 'general' }] }, head));
  assert.throws(() => passFor(out, out.base));
  assert.throws(() => received(out, head));
  assert.throws(() => received({ ...out, status: 'received' }, out.base));
});

test('a different child or an early answer cannot supply findings', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_3', content: '(sessionID: ses_one)' };
  const result = { role: 'user', content: '<background-result kind="subagent" sessionID="ses_one" state="completed" description="Review local change">\n{"findings":[]}\n</background-result>' };
  assert.equal(completed([receipt, result], 'call_3'), true);
  const finding = { ...result, content: result.content.replace('{"findings":[]}', blocking) };
  assert.equal(completed([receipt, finding], 'call_3', blocking), true);
  assert.equal(completed([receipt, result], 'call_3', blocking), false);
  assert.equal(completed([receipt, finding], 'call_3'), false);
  assert.equal(completed([result, receipt], 'call_3'), false);
  assert.equal(completed([receipt, { ...result, content: result.content.replace('ses_one', 'ses_two') }], 'call_3'), false);
});
