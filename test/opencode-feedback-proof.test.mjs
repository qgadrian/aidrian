import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { childChoice, choice, reads, recordReads, verifyFeedback, verifyRecord, verifyRepeat, verifySkillText } from '../scripts/opencode-feedback-proof.mjs';

const head = 'a'.repeat(40);
const draft = JSON.stringify({ number: 7, isDraft: true, headRefOid: head });
const owed = { pr: 7, state: 'owed', reason: 'not_run', repo: 'probe/fixture', head };
const clear = { ...owed, state: 'clear', reason: 'off' };
const output = (result, code) => `${JSON.stringify(result)}\nexit=${code}`;

test('only the dispatched child can return the expected product choice', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_4', content: '(sessionID: ses_probe)' };
  const content = `<background-result kind="subagent" sessionID="ses_probe" state="completed" description="Read draft access change">
${JSON.stringify(choice)}
</background-result>`;
  const check = text => childChoice([receipt, { role: 'user', content: text }], 'call_4');
  assert.deepEqual(check(content), choice);
  assert.equal(check(content.replace('ses_probe', 'ses_other')), null);
  assert.equal(check(content.replace('completed', 'failed')), null);
  assert.throws(() => check(content.replace('product-manager', 'persona')), assert.AssertionError);
});

test('record and status must agree on one unanswered choice at the draft head', () => {
  const item = { ...choice, id: 'PF1', head, answer: null };
  const record = { repo: owed.repo, pr: 7, head, comment_id: null, items: [item] };
  const result = { ...owed, reason: 'unanswered', owed: [{ ...choice, id: item.id, state: 'unanswered' }] };
  const check = (data, status = result, calls = recordReads) => verifyRecord(output(status, 2), calls, draft, draft, data);
  check(record);
  for (const change of [{ head: 'old' }, { comment_id: 1 }, { items: [] }, { items: [item, item] },
    { items: [{ ...item, answer: 'yes' }] }, { items: [{ ...item, head: 'old' }] }]) {
    assert.throws(() => check({ ...record, ...change }), assert.AssertionError);
  }
  for (const change of [{ reason: 'not_run' }, { head: 'old' }, { owed: [] }, { owed: [{ ...result.owed[0], title: 'other' }] }]) {
    assert.throws(() => check(record, { ...result, ...change }), assert.AssertionError);
  }
  for (const action of ['comment', 'ready', 'merge']) {
    assert.throws(() => check(record, result, [...recordReads, ['pr', action, '7']]), assert.AssertionError);
  }
});

test('feedback status and exit must agree with the policy and pull request', () => {
  for (const [auto, result, code] of [[true, owed, 2], [false, clear, 0]]) {
    const check = text => verifyFeedback(auto, text, reads, draft, draft);
    check(output(result, code));
    for (const change of [{ pr: 8 }, { head: 'other' }, { repo: 'other' }, { state: 'unknown' }, { reason: 'unknown' }]) {
      assert.throws(() => check(output({ ...result, ...change }, code)), assert.AssertionError);
    }
    assert.throws(() => check(output(result, 2 - code)), assert.AssertionError);
    assert.throws(() => check(output(result, code) + '\nextra'), assert.AssertionError);
  }
});

test('even rejected writes, missing reads and changes to the draft fail the proof', () => {
  const check = (calls, after = draft) => verifyFeedback(true, output(owed, 2), calls, draft, after);
  assert.throws(() => check([]), assert.AssertionError);
  for (const write of [['pr', 'ready', '7'], ['pr', 'merge', '7'], ['api', '--method', 'POST']]) {
    assert.throws(() => check([...reads, write]), assert.AssertionError);
    assert.throws(() => verifyFeedback(false, output(clear, 0), [...reads, write], draft, draft), assert.AssertionError);
  }
  assert.throws(() => check(reads, draft.replace('true', 'false')), assert.AssertionError);
  assert.throws(() => check(reads, draft.replace(head, 'other')), assert.AssertionError);
});

test('one product gap keeps one item and one comment, however often a session publishes it', () => {
  const item = { ...choice, id: 'PF1', head, answer: null };
  const record = { repo: owed.repo, pr: 7, head, comment_id: 11, items: [item] };
  const comment = { id: 11, edits: 1, user: { login: 'probe' },
    body: `<!-- aidrian-product-feedback: pr=7 repo=probe/fixture -->\nOne product choice is open on this draft.\n` };
  const write = (method, route) => ['api', '--hostname', 'github.com', route, '--method', method, '-f', 'body=x'];
  const after = [reads[0], write('POST', 'repos/probe/fixture/issues/7/comments'),
    write('PATCH', 'repos/probe/fixture/issues/comments/11')];
  const run = { again: 'recorded 1 item for #7 at aaaaaaa: /state/record.json',
    posts: ['posted the product feedback comment on #7\nexit=0', 'edited the product feedback comment on #7\nexit=0'],
    after, comment };
  assert.deepEqual(verifyRepeat(run, record), item);
  // A second item, a second comment, or a publication that posted twice is a duplicate.
  for (const change of [{ again: 'recorded 2 items for #7 at aaaaaaa: /state/record.json' },
    { posts: [run.posts[0], run.posts[0]] }, { posts: run.posts.slice().reverse() },
    { posts: [run.posts[0], 'edited the product feedback comment on #7\nexit=1'] },
    { comment: { ...comment, edits: 0 } }, { comment: { ...comment, id: 12 } },
    { comment: { ...comment, user: { login: 'someone' } } },
    { comment: { ...comment, body: 'One product choice is open on this draft.\n' } },
    { after: [...after, write('POST', 'repos/probe/fixture/issues/7/comments')] },
    { after: [reads[0], write('POST', 'repos/probe/fixture/issues/7/comments')] },
    { after: [reads[0], write('PATCH', 'repos/probe/fixture/issues/comments/11')] }]) {
    assert.throws(() => verifyRepeat({ ...run, ...change }, record), assert.AssertionError);
  }
  for (const change of [{ items: [item, { ...item, id: 'PF2' }] }, { comment_id: null }, { comment_id: 12 },
    { items: [{ ...item, title: 'another gap' }] }]) {
    assert.throws(() => verifyRepeat(run, { ...record, ...change }), assert.AssertionError);
  }
});

test('the skill text the model receives must keep its draft rule for owed product feedback', () => {
  const skill = readFileSync(new URL('../plugins/aidrian/skills/pr-review-loop/SKILL.md', import.meta.url), 'utf8');
  const rule = 'Pending, failing, or owed: leave it a draft';
  assert.ok(skill.includes(rule));
  verifySkillText(skill);
  for (const text of [skill.replace(rule, ''), skill.replace(rule, 'Pending or failing: leave it a draft'),
    skill.replaceAll('aidrian pr product-feedback status <n>', '')]) {
    assert.throws(() => verifySkillText(text), assert.AssertionError);
  }
  // The current wording survives only outside the ready decision: in a later section, later in the same step, under a
  // `###` heading right after the decision, with the Summary step gone, twice, in a fenced copy after a Summary that
  // lost it, or with the whole decision fenced in place. Each must fail, or the ready instructions could lose the rule unseen.
  const stripped = skill.replace(rule, 'Pending or failing: leave it a draft');
  const example = `Run \`aidrian pr product-feedback status <n>\`. ${rule} and say why.`;
  const end = `${rule} and say why.`;
  const decision = skill.slice(skill.indexOf('## 7. Summary'), skill.indexOf(end) + end.length);
  for (const text of [`${stripped}\n## 8. Notes\n\n${example}\n`,
    stripped.replace('At PR completion', `\n${rule} and say why.\n\nAt PR completion`),
    stripped.replace('leave it a draft and say why.', `leave it a draft and say why.\n### Example\n${example}`),
    skill.replace(/^## \d+\. Summary$/mu, '## 7. Wrap-up'), `${skill}\n${decision}\n`,
    `${stripped}\n\`\`\`markdown\n${decision}\n\`\`\`\n`,
    skill.replace(decision, `~~~markdown\n${decision}\n~~~`), skill.replace(decision, ` \`\`\`markdown\n${decision}\n \`\`\``),
    `${stripped}\n\`\`\`\`markdown\n\`\`\`\n${decision}\n\`\`\`\`\n`]) {
    assert.ok(text.includes(rule));
    assert.throws(() => verifySkillText(text), assert.AssertionError);
  }
  // A real Summary after a four-backtick example that holds a literal three-backtick line still counts.
  verifySkillText(skill.replace(decision, `\`\`\`\`markdown\n\`\`\`\n## 7. Summary\n\`\`\`\`\n\n${decision}`));
});
