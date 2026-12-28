// The built-in-only frontmatter readers (lib/frontmatter.mjs): what definitionFields accepts, what it records as
// ignored, and every form it refuses by name and line. `plugins/aidrian/lib/` has no YAML package, so this reader is
// what a project agent's definition is read through.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeScalar, definitionFields, frontmatter, frontmatterBlock, frontmatterBody } from '../plugins/aidrian/lib/frontmatter.mjs';
import * as lint from '../plugins/aidrian/lib/lint.mjs';

const NEEDED = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
const read = (body) => definitionFields(`---\n${body}\n---\n\nThe body.\n`, { needed: NEEDED });

test('lint re-exports the readers this module owns', () => {
  assert.equal(lint.frontmatter, frontmatter);
  assert.equal(lint.decodeScalar, decodeScalar);
});

test('definitionFields reads scalars, quoted scalars, flow and block lists, and comma-separated tools', () => {
  const flow = read('name: reviewer\ndescription: "Reviews, carefully."\ntools: [Read, "Grep", \'Glob\']');
  assert.equal(flow.problem, null);
  assert.deepEqual(flow.fields, { name: 'reviewer', description: 'Reviews, carefully.', tools: ['Read', 'Grep', 'Glob'] });
  assert.deepEqual(flow.ignored, []);

  const comma = read('name: reviewer\ntools: Read, Write');
  assert.equal(comma.problem, null);
  assert.equal(comma.fields.tools, 'Read, Write');

  const block = read('name: reviewer\nskills:\n  - knowledge\n  - aidrian:lesson\ntools:\n- Read\n- Grep');
  assert.equal(block.problem, null);
  assert.deepEqual(block.fields.skills, ['knowledge', 'aidrian:lesson']);
  assert.deepEqual(block.fields.tools, ['Read', 'Grep']);

  assert.deepEqual(read('tools: []').fields.tools, []);
});

test('definitionFields records a key it does not need and never reads its nested block', () => {
  const result = read('name: reviewer\nmodel: sonnet\nmcpServers:\n  supabase:\n    command: ["npx", "supabase"]\ncolor: blue');
  assert.equal(result.problem, null);
  assert.deepEqual(result.ignored, ['model', 'mcpServers', 'color']);
  assert.deepEqual(result.fields, { name: 'reviewer' });
});

// YAML folds a `- b` indented deeper than the `- a` above it into that item's own plain scalar, so the two lines are
// the one item "a - b". A reader that trimmed each line first handed two tools to the caller and the sync then asked
// for both, with no warning: for `tools: [Edit, Bash]` that is an edit and a shell permission the source never granted.
test('definitionFields refuses a block list whose items sit at different indentations', () => {
  for (const key of ['tools', 'disallowedTools', 'skills']) {
    for (const body of [`${key}:\n- Read\n  - Bash`, `${key}:\n  - Read\n    - Bash`, `${key}:\n  - Read\n   - Bash`]) {
      const result = read(`name: reviewer\n${body}`);
      assert.match(result.problem ?? '', /^`\w+` \(line 5\): a list item indented differently from the first/u, body);
      assert.equal(result.fields[key], undefined, body);
    }
  }
  // One indentation reads as the list it is, at column zero or indented.
  assert.deepEqual(read('name: reviewer\ntools:\n- Read\n- Bash').fields.tools, ['Read', 'Bash']);
  assert.deepEqual(read('name: reviewer\ntools:\n    - Read\n    - Bash').fields.tools, ['Read', 'Bash']);
});

// YAML reads `"name": x` as `name`, and so does every host. A reader that saw the bare spelling alone would read no
// `name` at all, and a definition claiming another role's ID would pass as one claiming its own file name.
test('definitionFields reads a quoted key as the key it is', () => {
  const quoted = read('"name": reviewer\n\'description\': Reviews.\n"tools": [Read]');
  assert.equal(quoted.problem, null);
  assert.deepEqual(quoted.fields, { name: 'reviewer', description: 'Reviews.', tools: ['Read'] });

  assert.match(read('name: reviewer\n"name": other').problem ?? '', /^`name` \(line 3\): the key appears twice/u);
  const odd = read('name: reviewer\n"a key": value');
  assert.equal(odd.problem, null);
  assert.deepEqual(odd.ignored, ['a key']);
  assert.match(read('name: reviewer\n"unterminated: value').problem ?? '', /^line 3: this reader cannot read a frontmatter line that is no "key: value"/u);
  assert.match(read('name: reviewer\n"\\q": value').problem ?? '', /^line 3: its key is an escape this check cannot read/u);
});

test('definitionFields reports nothing for a text with no frontmatter block', () => {
  assert.deepEqual(definitionFields('# Just a heading\n', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.deepEqual(definitionFields('', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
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
  assert.deepEqual(definitionFields(text, { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  // A block with something in it still closes on its own next fence, and the break below stays in the body.
  const filled = '---\nname: local-reviewer\n---\n\nReview.\n\n---\n\nMore.\n';
  assert.equal(frontmatterBlock(filled), 'name: local-reviewer');
  assert.equal(frontmatterBody(filled), 'Review.\n\n---\n\nMore.');
  // And a document that never closes its block is still one with no frame, break or no break.
  assert.equal(frontmatterBlock('---\nname: local-reviewer\n\nReview.\n'), null);
});

test('definitionFields refuses every form it cannot read safely, naming the key and the line', () => {
  const cases = [
    ['name: reviewer\ntools: &shared [Read]', /^`tools` \(line 3\): an anchor or an alias/],
    ['name: reviewer\ntools: *shared', /^`tools` \(line 3\): an anchor or an alias/],
    ['name: reviewer\ndescription: |\n  Reviews.', /^`description` \(line 3\): a block scalar \(\| or >\)/],
    ['name: reviewer\ndescription: >\n  Reviews.', /^`description` \(line 3\): a block scalar \(\| or >\)/],
    ['name: reviewer\nskills:\n\t- knowledge', /^`skills` \(line 4\): a tab in the indentation/],
    ['name: reviewer\nname: other', /^`name` \(line 3\): the key appears twice/],
    ['name: reviewer\ndescription: Reviews.\n  ---\n', /^line 4: a "---" inside the frontmatter block/],
    ['name: reviewer\ntools:\n  shell:\n    allow: true', /^`tools` \(line 4\): a needed key cannot carry a nested map/],
    ['name: reviewer\ndescription: Reviews: carefully', /^`description` \(line 3\): a plain string cannot hold ": "/],
    ['name: reviewer\ndescription: "unterminated', /^`description` \(line 3\): unterminated double-quoted string/],
    ['name: reviewer\ndescription: Reviews.\n  and more', /^`description` \(line 4\): its value continues on another line/],
    ['name: reviewer\ntools: [Read, ]', /^`tools` \(line 3\): an empty item in a list of scalars/],
    ['name: reviewer\ntools: [Read', /^`tools` \(line 3\): an unterminated flow sequence/],
    ['name: reviewer\n- Read', /^line 3: this reader cannot read a frontmatter line that is no "key: value"/],
  ];
  for (const [body, expected] of cases) {
    const result = read(body);
    assert.match(result.problem ?? '', expected, body);
  }
});

test('definitionFields passes a decodeScalar problem through verbatim', () => {
  const result = read('name: reviewer\ndescription: true');
  assert.equal(result.problem, `\`description\` (line 3): ${decodeScalar('true').problem}`);
});
