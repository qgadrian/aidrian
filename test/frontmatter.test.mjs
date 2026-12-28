// Framing a frontmatter block, and the two line readers the lint owns (lib/frontmatter.mjs). What the fields of a
// definition read as is test/definition-fields.test.mjs, since a parser reads those (lib/definition-fields.mjs).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeScalar, frontmatter, frontmatterBlock, frontmatterBody, unclosedFence } from '../plugins/aidrian/lib/frontmatter.mjs';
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

