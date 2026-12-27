import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHOSEN, DEFAULTED, QUESTION, role, verifyApproval } from '../scripts/opencode-resume-approval-proof.mjs';

const releases = ['2.6.4', '2.6.6', '2.12.34'];
const invalidVersions = ['2.06.4', '2.6', '2.6.6-beta', '1.9.9', '3.0.0'];
const child = 'ses_child1';
const packaged = 'aidrian-code-reviewer';
const answer = `User has answered your questions: "${QUESTION}"="${CHOSEN}". You can now continue with the user's answers in mind.`;
const permission = `state=blocked:id=ses_root:kind=permission Permission required Call tool question Allow once Reject`;
const form = `state=blocked:id=ses_root:kind=question Questions ${QUESTION} 1. ${DEFAULTED} no 2. ${CHOSEN} yes 3. Type your own answer enter submit`;

const records = () => ({
  dispatch: { requested: role, sessionID: child },
  resume: { requested: role, resumed: child },
  asked: { agent: role, sessionID: child, parentID: 'root' },
  answered: { agent: role, sessionID: child, status: 'completed' },
  attended: { permission, form, keys: ['return', 'down', 'return'] },
  carried: answer,
  announced: { permission: 'root', question: 'root' },
});

test('a complete attended approval of the resumed project role passes on every supported release', () => {
  for (const version of releases) verifyApproval(version, records());
  for (const version of invalidVersions) assert.throws(() => verifyApproval(version, records()), assert.AssertionError);
});

for (const [failure, change, message] of [
  // The resume opened a fresh child instead of reopening the one the first dispatch reported.
  ['a fresh second child', rows => { rows.resume.resumed = 'ses_child2'; }, /not the child its first dispatch opened/u],
  // Nothing was resumed: the second dispatch started the role again from the beginning.
  ['a second dispatch', rows => { rows.resume.resumed = null; }, /the resume carried no session/u],
  // A resume named for the packaged rival says nothing about the project role's own name.
  ['the packaged name on the resume', rows => { rows.resume.requested = packaged; }, /name the project role/u],
  ['the packaged name on the dispatch', rows => { rows.dispatch.requested = packaged; }, /first dispatch to name the project role/u],
  // The root never learned a child session, so no resume can be credited against one.
  ['no reported child', rows => { rows.dispatch.sessionID = null; }, /the child session the first dispatch reported/u],
  // Another session put the question, so this approval is not the resumed role's.
  ['the question asked elsewhere', rows => { rows.asked.sessionID = 'ses_root'; }, /not in the resumed child/u],
  ['the question asked by nobody', rows => { rows.asked.sessionID = null; }, /asked in no session/u],
  // The packaged rival answered under the project role's own name.
  ['the question asked as the rival', rows => { rows.asked.agent = packaged; }, /asked as aidrian-code-reviewer/u],
  ['the question asked as no role', rows => { rows.asked.agent = null; }, /asked as no role/u],
  // The asking child is no longer the root's, so it is not the child this root resumed.
  ['the asking child detached', rows => { rows.asked.parentID = null; }, /asking child still under the root/u],
  // The answer was delivered somewhere other than the resumed role's own turn.
  ['the answer delivered elsewhere', rows => { rows.answered.sessionID = 'ses_child2'; }, /delivered to synthetic-approver in ses_child2/u],
  ['the answer delivered to the rival', rows => { rows.answered.agent = packaged; }, /delivered to aidrian-code-reviewer/u],
  // The call ended without an answer, which is neither approval nor refusal.
  ['a cancelled question', rows => { rows.answered.status = 'error'; }, /the question ended as error/u],
  ['a question still open', rows => { rows.answered.status = null; }, /the question ended as nothing/u],
  // The terminal never showed the grant, so nothing was put to a person before the tool ran.
  ['no permission on screen', rows => { rows.attended.permission = 'state=blocked:id=ses_root:kind=permission'; },
    /permission: the terminal never showed Permission required, Call tool question, Allow once, Reject/u],
  // The form never rendered its own question, so what was shown is not this decision.
  ['the question absent from the form', rows => { rows.attended.form = rows.attended.form.replace(QUESTION, 'other'); },
    new RegExp(`form: the terminal never showed ${QUESTION}`, 'u')],
  // The chosen option was never on screen, so no one could have picked it.
  ['the chosen option absent', rows => { rows.attended.form = rows.attended.form.replace(` 2. ${CHOSEN} yes`, ''); },
    new RegExp(`form: the terminal never showed ${CHOSEN}`, 'u')],
  // Only the submit was sent: the form answered with the option it had selected by itself.
  ['the default accepted', rows => { rows.attended.keys = ['return', 'return']; }, /the move off the default/u],
  ['no keystroke at all', rows => { rows.attended.keys = []; }, /the grant, the move off the default and the submit/u],
  // The resumed turn received a different answer, or none.
  ['the default carried', rows => { rows.carried = answer.replace(CHOSEN, DEFAULTED); }, /its resumed turn received/u],
  ['nothing carried', rows => { rows.carried = undefined; }, /its resumed turn received undefined/u],
  // The host changed whose session its held-step notice names, which the guide records as the root's.
  ['a renamed permission notice', rows => { rows.announced.permission = 'other'; }, /names a session other than the root/u],
  ['a renamed question notice', rows => { rows.announced.question = null; }, /names a session other than the root/u],
]) {
  test(`rejects ${failure}`, () => {
    const rows = records();
    change(rows);
    assert.throws(() => verifyApproval('2.6.7', rows), message);
    // The same records without that one change still pass, so each case fails for its own reason alone.
    verifyApproval('2.6.7', records());
  });
}
