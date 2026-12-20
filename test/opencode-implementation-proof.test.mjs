import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completed, verifyState } from '../scripts/opencode-implementation-proof.mjs';

test('only the independent reviewer can approve the pending change', () => {
  const receipt = id => ({ role: 'tool', tool_call_id: 'review', content: `(sessionID: ${id})` });
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_peer" state="completed" description="Review the pending addition fix and run the suite.">
{"sign_off":"approved","findings":[]}
</background-result>` };
  const check = messages => completed(messages, 'review', 1, ['ses_owner']);
  const peer = receipt('ses_peer');
  assert.equal(check([peer, result]), 'ses_peer');
  assert.equal(check([result, peer]), null);
  assert.equal(check([receipt('ses_other'), result]), null);
  assert.equal(check([peer, { ...result, content: result.content.replace('approved', 'blocked') }]), null);
  assert.throws(() => check([receipt('ses_owner'), result]), assert.AssertionError);
});

test('the commit dispatch must resume the original owner', () => {
  const check = id => completed([{ role: 'tool', tool_call_id: 'commit', content: `(sessionID: ${id})` }],
    'commit', 2, ['ses_owner', 'ses_peer']);
  assert.equal(check('ses_owner'), null);
  for (const id of ['ses_peer', 'ses_new', 'invalid']) assert.throws(() => check(id), assert.AssertionError);
});

test('review sees an uncommitted edit and the owner leaves exactly one clean commit', () => {
  for (const committed of [false, true]) {
    const state = { main: 'base', base: 'base', mainStatus: '', branch: 'fixture', expected: 'fix', diff: 'fix',
      parents: committed ? ['base'] : [], status: committed ? '' : ' M add.mjs' };
    verifyState(state, committed);
    for (const change of [{ main: 'moved' }, { mainStatus: '?? extra' }, { branch: 'main' }, { diff: 'other' },
      { parents: ['first', 'base'] }, { parents: committed ? [] : ['base'] }, { status: '?? extra' }]) {
      assert.throws(() => verifyState({ ...state, ...change }, committed), assert.AssertionError);
    }
  }
});
