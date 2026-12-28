// Framing a frontmatter block, and the two line readers the lint owns (lib/frontmatter.mjs). What the fields of a
// definition read as is test/definition-fields.test.mjs, since a parser reads those (lib/definition-fields.mjs).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeScalar, frontmatter, frontmatterBlock, frontmatterBody, lenientFence, unclosedFence } from '../plugins/aidrian/lib/frontmatter.mjs';
import * as lint from '../plugins/aidrian/lib/lint.mjs';

test('lint re-exports the readers this module owns', () => {
  assert.equal(lint.frontmatter, frontmatter);
  assert.equal(lint.decodeScalar, decodeScalar);
});

// **The closing fence is the next `---`, never a later one.** A document opening `---` and closing it on the line
// below has an empty block, and a `---` thematic break anywhere in the Markdown under it is body. Trying the nonempty
// form first took that break for the fence and read the prose between them as frontmatter, so a role's instructions
// became its fields: every reader of a block shares the framing, which is why each is asked here.
test('an empty frontmatter block closes on its own second line, whatever the body holds', () => {
  const text = '---\n---\n\nReview the change.\n\n---\n\nAnd carry on.\n';
  assert.equal(frontmatterBlock(text), '');
  assert.equal(frontmatterBody(text), 'Review the change.\n\n---\n\nAnd carry on.');
  assert.deepEqual(frontmatter(text), { descriptionContinues: false });
  assert.equal(unclosedFence(text), null, 'a closed block is framed, whatever stands below it');
  // A block with something in it still closes on its own next fence, and the break below stays in the body.
  const filled = '---\nname: local-reviewer\n---\n\nReview.\n\n---\n\nMore.\n';
  assert.equal(frontmatterBlock(filled), 'name: local-reviewer');
  assert.equal(frontmatterBody(filled), 'Review.\n\n---\n\nMore.');
  // And a document that never closes its block is still one with no frame, break or no break, which says so.
  assert.equal(frontmatterBlock('---\nname: local-reviewer\n\nReview.\n'), null);
  assert.equal(unclosedFence('---\nname: local-reviewer\n\nReview.\n'), 'line 1: its frontmatter block is opened by "---" and never closed');
  assert.equal(unclosedFence('# No block at all\n'), null, 'a file with no block is a different answer from one with no fence');
});

// **A fence this module will not frame is never read as a file with nothing in it.** The reader a host reads these
// folders with, `gray-matter`, frames four shapes this one refuses, and loads each file under the `name` inside it.
// Measured on the installed OpenCode 2.6.7 with `opencode debug agents`, one definition per shape in `.opencode/agent`:
// `--- ` loaded as `beta`, a byte-order mark before `---` as `delta`, a `---x` closing fence as `gamma`, and a block
// with no closing fence whose lines are all YAML as `alpha`. Reported as "no block here", each let the sync write a
// second definition for a role the host already loads, whose merged table ends in the hand-written rule. So each one
// answers with the framing that failed, and the caller holds the role back (definition-fields.mjs, claimedRole).
test('a fence only a wider reader frames says so, rather than reading as a file with no block', () => {
  const closed = 'line 1: its frontmatter block is opened by "---" and never closed';
  const opened = 'line 1: its frontmatter block is opened by a "---" line this reader does not accept as a fence';
  for (const [what, text, expected] of [
    ['a trailing space after the opening fence', '--- \nname: beta\ndescription: B.\n---\n\nB.\n', opened],
    ['a leading byte-order mark', '\uFEFF---\nname: delta\ndescription: C.\n---\n\nC.\n', opened],
    ['a carriage return and a space after the fence', '--- \r\nname: beta\n---\r\n\r\nB.\r\n', opened],
    ['a closing fence written ---x', '---\nname: gamma\ndescription: D.\n---x\n\nD.\n', closed],
    ['no closing fence at all, every line below it YAML', '---\nname: alpha\ndescription: A.\n', closed],
    ['no closing fence at all, with a prose body', '---\nname: zeta\n\nZeta prose.\n', closed],
  ]) {
    assert.equal(frontmatterBlock(text), null, `${what}: this module frames no block here`);
    assert.equal(lenientFence(text), expected, what);
  }
  // What no reader frames stays what it was: a file with no block at all, and the one shape `gray-matter` skips too.
  // Four dashes on line 1 is that shape -- measured, it loads under its own stem with no field read from it -- so it
  // claims nothing here either, and holding a role back for it would refuse a project a role over ordinary prose.
  for (const text of ['# No block at all\n', '', 'name: beta\n', '----\nname: epsilon\n----\n\nE.\n', '\n---\nname: beta\n---\n']) {
    assert.equal(lenientFence(text), null, JSON.stringify(text));
  }
  // A block this module does frame is framed, byte-order mark or not: the wider reader is asked only where this one
  // found no block, so a file that frames cleanly never reaches it.
  assert.equal(lenientFence('---\nname: local-reviewer\n---\n\nReview.\n'), null);
  assert.equal(lenientFence('---\n---\n\nReview.\n'), null, 'an empty block is framed, so nothing is held back for it');
});

