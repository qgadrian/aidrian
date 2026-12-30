import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { carriedReceipt, compactionReceipt, delivery, noReceiptInHistory, observer, summaryMarker,
  summaryWithoutReceipt, verify } from '../scripts/opencode-assignment-proof.mjs';

const reviewer = ['ses_b', 'BLUE42'];
const original = `<background-result kind="subagent" sessionID="ses_b" state="completed">
BLUE42
</background-result>`;
// The preamble is the host's own, from test/fixtures/opencode-checkpoint-delivery.txt.
const preamble = `
The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.
`;
const checkpoint = (text, recent = original) => `<conversation-checkpoint>${preamble}<summary>${text}</summary>
<recent-context>${recent}</recent-context></conversation-checkpoint>`;
const user = content => ({ role: 'user', content });

test('initial delivery rejects a first receipt quoted in recent context', () => {
  const history = checkpoint('Earlier work', '');
  for (const content of [original, history + original, original + history]) {
    assert.deepEqual(delivery([user(content)], reviewer), reviewer);
  }
  assert.throws(() => delivery([user(checkpoint('Earlier work'))], reviewer), assert.AssertionError);
});

test('compaction rejects a first receipt quoted in recent context', () => {
  const prompt = user('## Results');
  const messages = [user(original), prompt];
  assert.equal(delivery(messages, reviewer), undefined);
  compactionReceipt(messages, reviewer);
  assert.throws(() => compactionReceipt([user(checkpoint('Earlier work')), prompt], reviewer), assert.AssertionError);
});

test('the checkpoint OpenCode actually delivers parses, preamble and quoted receipt included', () => {
  // Captured verbatim from a live 2.6.7 run of scripts/opencode-assignment-proof.mjs.
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-delivery.txt', import.meta.url), 'utf8');
  const tagged = ['ses_d5ffa99e9ffdGsL285M9yRkeTe', 'BLUE42'];
  const second = ['ses_d5ffa99e9ffeWmtdHSQhkie2bJ', 'AMBER17'];
  assert.equal(summaryMarker(content, tagged), 'BLUE42');
  assert.deepEqual(delivery([user(content)], second, tagged), second);
  // Pin the two properties the host's payload has and a narrower parser would reject.
  assert.match(content, /<conversation-checkpoint>\n[^<]*\S[^<]*\n\n<summary>/u);
  const open = content.indexOf('<recent-context>'), close = content.indexOf('</recent-context>');
  const receipt = content.indexOf('<background-result');
  assert.ok(open < receipt && receipt < close, 'The receipt arrives inside the recent context');
  assert.throws(() => delivery([user(content)], second), /Summary before first receipt/u);
});

test('the original receipt cannot substitute for the tagged result in the delivered summary', () => {
  const tag = 'assignment-result:ses_b:BLUE42';
  assert.equal(summaryMarker(checkpoint(tag), reviewer), 'BLUE42');
  for (const content of [checkpoint(''), checkpoint('BLUE42'), checkpoint('') + tag, checkpoint('assignment-result:ses_a:BLUE42')]) {
    assert.throws(() => summaryMarker(content, reviewer), /Missing first receipt/u);
  }
});

test('only the direct checkpoint summary in the delivering user message supplies the first marker', () => {
  const first = ['ses_b', 'BLUE42'], second = ['ses_a', 'AMBER17'];
  const tag = 'assignment-result:ses_b:BLUE42';
  const summary = `<summary>${tag}</summary>`;
  const recent = '<recent-context>Earlier messages</recent-context>';
  const wrap = body => `<conversation-checkpoint>${body}</conversation-checkpoint>`;
  const checkpoint = wrap(`${summary}\n${recent}`);
  const envelope = '<background-result kind="subagent" sessionID="ses_a" state="completed">\nAMBER17\n</background-result>';
  const check = (...messages) => delivery(messages, second, first);
  const delivered = user(checkpoint + envelope);
  assert.deepEqual(check(delivered), second);
  assert.deepEqual(check(user(envelope + checkpoint)), second);
  // The host delivers the new receipt inside the checkpoint's recent context: that is the live shape.
  const quoted = checkpoint.replace('</recent-context>', `${envelope}</recent-context>`);
  assert.equal(summaryMarker(quoted, first), 'BLUE42');
  assert.deepEqual(check(user(quoted)), second);
  // Before any summary is delivered, the same placement is replayed history, not a fresh receipt.
  assert.throws(() => delivery([user(quoted)], second), assert.AssertionError);
  assert.equal(check(delivered, { role: 'tool', content: 'read output' }), undefined);
  for (const invalid of [summary, wrap(summary), wrap(recent + summary), wrap(`<other>${summary}</other>${recent}`),
    wrap(`<recent-context>${summary}</recent-context>`), wrap(`<summary></summary><recent-context>${tag}</recent-context>`),
    wrap(`<summary><summary>${tag}</summary></summary>${recent}`), wrap(`${summary}<summary></summary>${recent}`),
    checkpoint + checkpoint, checkpoint.replace('ses_b', 'ses_other'), checkpoint.replace('BLUE42', 'RED81'),
    checkpoint.replace(tag, `not-${tag}`), checkpoint.replace(tag, `${tag}-other`),
    checkpoint.replace(tag, ''), checkpoint.replace(tag, `${tag}\n${tag}`)]) {
    assert.throws(() => summaryMarker(invalid, first), assert.AssertionError);
    assert.throws(() => check(user(invalid + envelope)), assert.AssertionError);
  }
  assert.throws(() => check(user(checkpoint), user(envelope)), assert.AssertionError);
  assert.throws(() => check(user('<conversation-checkpoint>'), user(`${summary}${recent}</conversation-checkpoint>${envelope}`)), assert.AssertionError);
  assert.throws(() => check(user(checkpoint), delivered), assert.AssertionError);
  assert.throws(() => check(user(wrap(`<summary></summary>${recent}`)), delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'tool', content: tag }, delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'assistant', content: checkpoint }, user(envelope)), assert.AssertionError);
});

function sample(mode) {
  const children = { 'aidrian-explorer': 'ses_a', 'aidrian-code-reviewer': 'ses_b' };
  const root = { sessionID: 'ses_root', status: 'completed' };
  const events = Object.entries(children).map(([target, child]) => ({ ...root, target, child }));
  const path = 'AMBER17-BLUE42.txt';
  events.push({ ...root, path, content: `READ_CONFIRMED:${path}`, boundaries: ['completed'] });
  return [mode, root.sessionID, events, children, [['ses_b', 'BLUE42'], ['ses_a', 'AMBER17']],
    [mode, 'receipt', 'summary', 'receipt', path, 'read-ok']];
}

test('parallel launch callbacks do not determine parent receipt order', () => {
  for (const mode of ['build', 'aidrian-coordinator']) {
    const args = sample(mode);
    verify(...args);
    const events = args[2];
    [events[0], events[1]] = [events[1], events[0]];
    verify(...args);
  }
});

test('identity, receipt, completed compaction, both markers and read output are independent requirements', () => {
  for (const change of [
    args => { args[2][0].child = 'ses_b'; },
    args => { args[4][1][0] = 'ses_other'; },
    args => args[4].reverse(),
    args => args[5].splice(2, 1),
    args => { args[2][2].boundaries = ['failed']; },
    args => { args[5][4] = 'AMBER17.txt'; },
    args => { args[2][2].path = 'BLUE42.txt'; },
    args => args[5].pop(),
    // The bytes the read returned, not only the path it asked for: a confirmation naming another
    // brief's file, a bare prefix, and an absent read result are each refused.
    args => { args[2][2].content = 'READ_CONFIRMED:JADE23-RED81.txt'; },
    args => { args[2][2].content = 'READ_CONFIRMED:'; },
    args => { delete args[2][2].content; },
  ]) {
    const args = sample('build');
    change(args);
    assert.throws(() => verify(...args), assert.AssertionError);
  }
});

test('the 2.7.0 checkpoint parses: prose naming a tag, and a subagent list after the recent context', () => {
  // Captured verbatim from a live run of scripts/opencode-assignment-proof.mjs on OpenCode 2.7.0.
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-subagent-list.txt', import.meta.url), 'utf8');
  const tagged = ['ses_d3a0eec7fffeDrqjKOLnh1hD2B', 'BLUE42'];
  const second = ['ses_d3a0eec86ffej2I2kzm19MxKIE', 'AMBER17'];
  assert.equal(summaryMarker(content, tagged), 'BLUE42');
  assert.deepEqual(delivery([user(content)], second, tagged), second);
  // The two properties the 2.6.7 delivery did not have, and on which the earlier parser gave up: the
  // host's prose now names a tag of its own, and a block of its own follows the recent context.
  assert.match(content, /<conversation-checkpoint>\n[^<]*<subagents>[^<]*\n\n<summary>/u);
  assert.match(content, /<\/recent-context>\n\n<subagents>\n[^<]*\n<\/subagents>\n<\/conversation-checkpoint>/u);
  assert.throws(() => delivery([user(content)], second), /Summary before first receipt/u);
});

test('a summary written before every result names no receipt, and carries the first one as a delivery', () => {
  // Captured verbatim from a live run of scripts/opencode-assignment-proof.mjs --before on OpenCode 2.7.0.
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-before-results.txt', import.meta.url), 'utf8');
  const first = ['ses_d3a0f6f8bffdoyPgvS3tPszL6l', 'BLUE42'];
  summaryWithoutReceipt(content);
  // Compaction preceded every result, so the other child is still running where the host lists them,
  // and the receipt that did arrive sits inside this checkpoint's own recent context.
  assert.match(content, /\(aidrian-explorer, running\)/u);
  const open = content.indexOf('<recent-context>'), close = content.indexOf('</recent-context>');
  const receipt = content.indexOf('<background-result');
  assert.ok(open < receipt && receipt < close, 'The first receipt arrives inside the recent context');
  assert.deepEqual(delivery([user(content)], first, undefined, true), first);
  // The summary holds no marker to read back, and the between-results reader refuses this request:
  // with compaction after the first receipt, an untagged summary is no summary the host just delivered.
  assert.throws(() => summaryMarker(content, first), /Missing first receipt/u);
  assert.throws(() => delivery([user(content)], first), assert.AssertionError);
  const named = content.replace('## Objective', `## Objective\n- assignment-result:${first.join(':')}`);
  assert.throws(() => summaryWithoutReceipt(named), /compaction preceded/u);
  assert.throws(() => summaryWithoutReceipt(content.replace('<summary>', '<other>')), /Missing conversation checkpoint/u);
});

test('a summary written before every result is written from a history holding no result', () => {
  // A launch instruction, which is what the history holds instead, quotes the opening tag with no
  // session ID, and 2.7.0 names the tag in the system prompt too. Neither is a result.
  const launched = { role: 'tool', content: 'The subagent is working in the background (sessionID: ses_a). '
    + 'You will receive a <background-result kind="subagent"> message when it goes idle.' };
  const prompt = { role: 'system', content: 'Background work is reported as harness input: user-role '
    + 'messages containing <background-result> XML.' };
  noReceiptInHistory([user('Dispatch both checks.'), { role: 'assistant', content: 'READY' }, launched, prompt]);
  const envelope = '<background-result kind="subagent" sessionID="ses_a" state="completed">\nAMBER17\n</background-result>';
  for (const message of [user(envelope), { role: 'assistant', content: [{ text: envelope }] }]) {
    assert.throws(() => noReceiptInHistory([launched, message]), /A result reached the history/u);
  }
});

test('the receipt a summary carried stays in its recent context while the next arrives outside it', () => {
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-before-results.txt', import.meta.url), 'utf8');
  const first = ['ses_d3a0f6f8bffdoyPgvS3tPszL6l', 'BLUE42'];
  const second = ['ses_d3a0f6f8bffe1vRBgAXTV2oQAj', 'AMBER17'];
  const envelope = `<background-result kind="subagent" sessionID="${second[0]}" state="completed" description="Check 0">
${second[1]}
</background-result>`;
  const history = [user(content), { role: 'assistant', content: 'READY' }, user(envelope)];
  assert.deepEqual(delivery(history, second, first, true), second);
  // Two receipts in one history is what this timing leaves behind; the between-results reader, which
  // compaction leaves exactly one, refuses it rather than choosing between them.
  assert.throws(() => delivery(history, second, first), assert.AssertionError);
  // Only the receipt that summary actually carried may stay there: any other pair is unexpected.
  const swapped = content.replace(first[0], second[0]);
  assert.throws(() => delivery([user(swapped), user(envelope)], second, first, true), /Unexpected child receipt/u);
  // Replaying that summary is no second delivery of the receipt it already handed over.
  assert.equal(delivery([user(content), user('No results yet')], second, first, true), undefined);
});

test('the first result gone from the request that carries the second fails the before timing', () => {
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-before-results.txt', import.meta.url), 'utf8');
  const first = ['ses_d3a0f6f8bffdoyPgvS3tPszL6l', 'BLUE42'];
  const second = ['ses_d3a0f6f8bffe1vRBgAXTV2oQAj', 'AMBER17'];
  const envelope = `<background-result kind="subagent" sessionID="${second[0]}" state="completed" description="Check 0">
${second[1]}
</background-result>`;
  // The marker the root builds its filename from comes out of this request, so what the request lost it
  // cannot supply: dropping the quoted receipt, emptying the recent context that held it, and moving it
  // past the closing tag each leave the second result alone in history and each is refused.
  const dropped = content.replace(/\[Synthetic context\]: <background-result[^]*?<\/background-result>\n/u, '');
  const emptied = content.replace(/<recent-context>[^]*?<\/recent-context>/u, '<recent-context>\n</recent-context>');
  const moved = dropped.replace('</conversation-checkpoint>', `</conversation-checkpoint>\n${content.match(/<background-result[^]*?<\/background-result>/u)[0]}`);
  for (const lost of [dropped, emptied, moved]) {
    assert.ok(!/<recent-context>[^]*<background-result[^]*<\/recent-context>/u.test(lost), 'The fixture still quotes it');
    assert.throws(() => carriedReceipt([user(lost), user(envelope)], first[0]), /no longer carries the first result/u);
    assert.throws(() => delivery([user(lost), user(envelope)], second, first, true), assert.AssertionError);
  }
  // Dropped or emptied, the second result stands alone and is refused for the first one's absence. Moved
  // past the closing tag it is a loose receipt of its own, which the identity check refuses first.
  for (const lost of [dropped, emptied]) {
    assert.throws(() => delivery([user(lost), user(envelope)], second, first, true), /no longer carries the first result/u);
  }
  assert.throws(() => delivery([user(moved), user(envelope)], second, first, true), /Unexpected child receipt/u);
  // Intact, the same history yields the first marker from its own bytes, and a changed one is refused.
  assert.equal(carriedReceipt([user(content), user(envelope)], first[0]), first[1]);
  assert.equal(carriedReceipt([user(content.replace(first[1], 'RED81')), user(envelope)], first[0]), 'RED81');
  assert.throws(() => carriedReceipt([user(content), user(envelope)], second[0]), /another child's result/u);
});

test('a request that lost the delivered summary itself is refused where the delivery is read', () => {
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-before-results.txt', import.meta.url), 'utf8');
  const first = ['ses_d3a0f6f8bffdoyPgvS3tPszL6l', 'BLUE42'];
  const second = ['ses_d3a0f6f8bffe1vRBgAXTV2oQAj', 'AMBER17'];
  const envelope = `<background-result kind="subagent" sessionID="${second[0]}" state="completed" description="Check 0">
${second[1]}
</background-result>`;
  // Asserting on the reader alone would miss this: `delivery` is the path `trial` runs, and a history
  // with no checkpoint at all once took that path and handed back the second result.
  const bare = [user('Dispatch both checks.'), user(envelope)];
  assert.throws(() => delivery(bare, second, first, true), /one delivered summary/u);
  assert.throws(() => delivery([user(envelope)], second, first, true), /one delivered summary/u);
  assert.throws(() => delivery([user(content), user(content), user(envelope)], second, first, true),
    assert.AssertionError);
  // The same history is a delivery for the between-results timing, which keeps no summary in history,
  // so the refusal belongs to this timing and is not the reader turning every request away.
  assert.deepEqual(delivery(bare, second), second);
  assert.deepEqual(delivery([user(content), user(envelope)], second, first, true), second);
});

test('the checkpoint is read by its required blocks, once each and in order, and not by its prose', () => {
  const tag = 'assignment-result:ses_b:BLUE42';
  const reviewer = ['ses_b', 'BLUE42'];
  const summary = `<summary>${tag}</summary>`;
  const recent = '<recent-context>Earlier messages</recent-context>';
  const wrap = body => `<conversation-checkpoint>${body}</conversation-checkpoint>`;
  // Prose of any length on either side, a single newline and none included, and a tag named in it: each
  // is host text a release may add or omit, and none of it is described.
  for (const body of [`${summary}\n${recent}`, `\n${summary}\n${recent}`, ` ${summary} ${recent} `,
    `\nThe following is a summary. <subagents> lists them.\n\n${summary}\n${recent}\n<subagents>\n- one\n</subagents>\n`,
    `\n${summary}\n${recent}\nloose text where a block would sit\n`,
    // An element opening in the prose and closing past the recent context: prose by this reading, and
    // the residual no preamble that admits arbitrary prose can tell apart. The marker is still the one
    // summary's of the one checkpoint, which is all the read claims.
    `<extra>${summary}\n${recent}</extra>`,
    // The round-two case: a name repeated later gives the earlier one no place, because no name has one.
    `<extra>${summary}\n${recent}\n<extra>rows</extra>`]) {
    assert.equal(summaryMarker(wrap(body), reviewer), 'BLUE42', `Expected prose: ${JSON.stringify(body)}`);
  }
  // Once each, in order, no tag inside the summary, and nothing but whitespace before the recent
  // context, which is where an element wrapping the summary alone closes.
  for (const body of [`<other>${summary}</other>${recent}`, `${summary}<other>text</other>${recent}`,
    recent + summary, `<recent-context>${summary}</recent-context>`,
    `${summary}<summary></summary>${recent}`, `<summary><summary>${tag}</summary></summary>${recent}`,
    // A tag inside the summary itself. The two that crowd the marker are refused by its own boundary
    // too; the third leaves the marker cleanly delimited, so only the summary's no-tag rule turns it
    // away, which is what makes that rule a check here rather than a sentence.
    `<summary>${tag}<other>x</other></summary>\n${recent}`, `<summary>${tag}<br></summary>\n${recent}`,
    `<summary>${tag}\n<other>x</other></summary>\n${recent}`,
    summary, recent]) {
    assert.throws(() => summaryMarker(wrap(body), reviewer), /Missing first receipt/u, `Expected refusal: ${body}`);
  }
  for (const content of [summary, summary + recent, wrap(`${summary}\n${recent}`) + wrap(`${summary}\n${recent}`)]) {
    assert.throws(() => summaryMarker(content, reviewer), /Missing first receipt/u);
  }
});

async function observed(tool, input = {}, result = {}) {
  const events = [];
  const hooks = {};
  const hook = (name, fn) => { hooks[name] = fn; };
  await observer({ session: { hook, context: async () => [] }, tool: { hook } }, event => events.push(event));
  await hooks['execute.after']({ tool, sessionID: 'ses_root', input, status: 'completed', result });
  return events;
}

test('the authorized read and the two dispatches are the whole sequence a root may run', async () => {
  for (const tool of ['bash', 'write', 'edit', 'task']) {
    assert.deepEqual(await observed(tool), [{ sessionID: 'ses_root', status: 'completed', tool }]);
  }
  // The read and the dispatch keep the rows `verify` compares, which carry no tool name at all.
  const path = 'AMBER17-BLUE42.txt';
  assert.deepEqual(await observed('read', { path }, { output: { content: `READ_CONFIRMED:${path}` } }),
    [{ sessionID: 'ses_root', status: 'completed', path, content: `READ_CONFIRMED:${path}`, boundaries: [] }]);
  assert.deepEqual(await observed('subagent', { agent: 'aidrian-explorer' }, { metadata: { sessionID: 'ses_a' } }),
    [{ sessionID: 'ses_root', status: 'completed', target: 'aidrian-explorer', child: 'ses_a' }]);
  const args = sample('build');
  args[2].push({ sessionID: 'ses_root', status: 'completed', tool: 'bash' });
  assert.throws(() => verify(...args), /Unauthorized tool call: bash/u);
});

test('each compaction timing requires its own order of summary and receipts', () => {
  const markers = ['AMBER17', 'BLUE42'];
  const between = sample('build');
  verify(...between);
  assert.throws(() => verify(...between, markers, true), assert.AssertionError);
  const ahead = sample('build');
  ahead[5] = ['build', 'summary', 'receipt', 'receipt', 'AMBER17-BLUE42.txt', 'read-ok'];
  verify(...ahead, markers, true);
  assert.throws(() => verify(...ahead), assert.AssertionError);
});
