// The built-in-only frontmatter readers (lib/frontmatter.mjs): what definitionFields accepts, what it records as
// ignored, and every form it refuses by name and line. `plugins/aidrian/lib/` has no YAML package, so this reader is
// what a project agent's definition is read through.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeScalar, definitionFields, frontmatter } from '../plugins/aidrian/lib/frontmatter.mjs';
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

test('definitionFields reports nothing for a text with no frontmatter block', () => {
  assert.deepEqual(definitionFields('# Just a heading\n', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.deepEqual(definitionFields('', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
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
