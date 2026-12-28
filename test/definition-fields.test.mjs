// The fields of an agent definition, read by the parser the plugin carries (lib/definition-fields.mjs).
//
// What this suite holds is the line between **syntax**, which the parser decides and this reader never second-guesses,
// and **mapping policy**, which is this reader's own: which keys it reads, and which shapes of a read value it will
// carry into a role's permissions. Nine review rounds found defects in the scanner this replaced, every one of them a
// shape a real loader reads being refused, or a value left open being read as closed. The cases below that used to be
// refusals are each one of those shapes, and they are here to stay read.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { claimedRole, definitionFields } from '../plugins/aidrian/lib/definition-fields.mjs';
import { YAML_VERSION } from '../plugins/aidrian/lib/yaml.mjs';

const NEEDED = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
const read = (body) => definitionFields(`---\n${body}\n---\n\nThe body.\n`, { needed: NEEDED });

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
  const result = read('name: reviewer\nmodel: sonnet # fallback: haiku\nmcpServers:\n  supabase:\n    command: ["npx", "supabase"]\ncolor: blue');
  assert.equal(result.problem, null);
  assert.deepEqual(result.ignored, ['model', 'mcpServers', 'color']);
  assert.deepEqual(result.fields, { name: 'reviewer' });
});

// **An ignored key's value is never resolved**, which is the one place this reader still differs from a loader on a
// document both frame: a tag it would apply, an alias it would follow, a merge key it would expand are all left as
// text under a name. Nothing of that value reaches any document a host parses -- the generated definition carries a
// JSON description, a literal mode, a JSON permission table and the **names** of the dropped keys -- so resolving one
// would buy no parity and could only refuse a role for a value no host reads from this file.
test('definitionFields leaves an ignored value unresolved, whatever it would resolve to', () => {
  for (const line of ['notes: !!seq', 'notes: !ruby/object:Thing {}', 'notes: *nowhere', 'notes: &anchor', '<<: *base']) {
    const result = read(`name: reviewer\n${line}`);
    assert.equal(result.problem, null, line);
    assert.deepEqual(result.ignored, [line.startsWith('<<') ? '<<' : 'notes'], line);
    assert.deepEqual(result.fields, { name: 'reviewer' }, line);
  }
});

// Every shape the scanner refused and a real loader reads. Each line here deleted an installed role before the parser:
// a folded note beside a bracket, a comment above a list at column zero, a comment between the two, a plain scalar
// holding a colon-bracket, a block scalar nested in a sequence. They are ordinary YAML and read as ordinary YAML.
test('definitionFields reads every shape a loader reads, including the ones a scanner refused', () => {
  const cases = [
    ['a note folded over the line below it', 'name: reviewer\ntools: Read\nnotes: First line\n  [draft', { name: 'reviewer', tools: 'Read' }],
    ['a comment above a list at column zero', 'name: reviewer\ntools: # only read\n- Read', { name: 'reviewer', tools: ['Read'] }],
    ['a comment between the key and the list', 'name: reviewer\ntools: # only read\n# and nothing else\n- Read', { name: 'reviewer', tools: ['Read'] }],
    ['a comment above an indented list', 'name: reviewer\ntools: # only read\n  - Read\n  - Grep', { name: 'reviewer', tools: ['Read', 'Grep'] }],
    ['a plain scalar holding a colon and a bracket below it', 'name: reviewer\ntools: Read\nnotes:\n  draft:[wip', { name: 'reviewer', tools: 'Read' }],
    ['a block scalar inside a nested sequence', 'name: reviewer\ntools: Read\nnotes:\n  - - |\n      [a', { name: 'reviewer', tools: 'Read' }],
    ['a folded value on a key the mapping reads', 'name: reviewer\ndescription: >-\n  Reviews a change.', { name: 'reviewer', description: 'Reviews a change.' }],
    ['a literal value on a key the mapping reads', 'name: reviewer\ndescription: |-\n  Reviews a change.', { name: 'reviewer', description: 'Reviews a change.' }],
    ['an anchored list the mapping reads', 'name: reviewer\ntools: &shared [Read, Grep]', { name: 'reviewer', tools: ['Read', 'Grep'] }],
    ['an alias to an anchor above it', 'name: reviewer\nshared: &shared [Read]\ntools: *shared', { name: 'reviewer', tools: ['Read'] }],
    ['a value folded onto the line below it', 'name: reviewer\ndescription: Reviews.\n  and more', { name: 'reviewer', description: 'Reviews. and more' }],
    ['a trailing comma in a flow list', 'name: reviewer\ntools: [Read, Grep,]', { name: 'reviewer', tools: ['Read', 'Grep'] }],
    ['a trailing comma and a space', 'name: reviewer\ntools: [Read, ]', { name: 'reviewer', tools: ['Read'] }],
    ['an indented root mapping', '  name: reviewer\n  tools: Read', { name: 'reviewer', tools: 'Read' }],
    ['a root flow mapping', '{name: reviewer, tools: [Read]}', { name: 'reviewer', tools: ['Read'] }],
    ['an escaped key', '"na\\u006de": reviewer', { name: 'reviewer' }],
    ['an explicit key', '? name\n: reviewer', { name: 'reviewer' }],
  ];
  for (const [what, body, fields] of cases) {
    const result = read(body);
    assert.equal(result.problem, null, `${what}: ${result.problem}`);
    assert.deepEqual(result.fields, fields, what);
  }
});

// **The findings themselves, each by the shape the review named**, so that "the parser removes it" is a fact of this
// suite rather than an argument. The first group is the fail-closed direction, where a scanner refused a document a
// loader reads and the sync then deleted an installed role; the second is the fail-open one, where a value left open
// was read as closed and the sync granted permissions out of lines that are no fields. Each row states which it is.
test('every shape the nine review rounds named is read or refused as a loader reads or refuses it', () => {
  const closed = [
    ['R5-25: a folded note inside a map', 'notes:\n  text: First line\n    [draft'],
    ['R5-25: a folded note inside a list', 'notes:\n  - First line\n    [draft'],
    ['R5-25: a block scalar below two sequence markers', 'notes:\n  - - |\n      [a'],
    ['R5-28: a block scalar inside a compact sequence mapping', 'notes:\n- body: |\n    [a\n  more: 1'],
    ['R9-37: a colon with no YAML separation after it', 'notes:\n  draft:[wip'],
    ['R9-38: a column-zero comment between the key and its list', 'tools: # only read\n# a note\n- Read'],
  ];
  const open = [
    ['R5-28: an open quote in a compact nested sequence', 'notes:\n- - "open'],
    ['R5-28: an open quote under a multiword block key', 'notes:\n  two words: "open'],
    ['R5-28: an open quote under an anchor-only line', 'notes: &copy\n  - "open'],
    ['R5-28: an open quote under a tag-only line', 'notes: !!seq\n  - "open'],
    ['R5-28: an open flow sequence after a block sequence marker', 'notes:\n- [draft'],
  ];
  for (const [what, body] of closed) {
    const result = read(body.startsWith('tools') ? `name: reviewer\n${body}` : `name: reviewer\ntools: Read\n${body}`);
    assert.equal(result.problem, null, `${what}: refused a document a loader reads, which deletes an installed role`);
    assert.ok(result.fields.tools, what);
  }
  for (const [what, body] of open) {
    const result = read(`name: reviewer\ntools: Read\n${body}`);
    assert.ok(result.problem, `${what}: read a value that is still open, so the fields below it are not fields`);
    assert.deepEqual(result.fields, {}, `${what}: no field of such a document reaches a caller`);
  }
});

// A quoted key is the key it is, in every reader, so a definition claiming another role's ID cannot pass as one
// claiming its own file name by quoting the key it claims it with.
test('definitionFields reads a quoted key as the key it is, and refuses a doubled one', () => {
  const quoted = read('"name": reviewer\n\'description\': Reviews.\n"tools": [Read]');
  assert.equal(quoted.problem, null);
  assert.deepEqual(quoted.fields, { name: 'reviewer', description: 'Reviews.', tools: ['Read'] });

  assert.match(read('name: reviewer\n"name": other').problem ?? '', /^`name` \(line 3\): the key appears twice/u);
  const odd = read('name: reviewer\n"a key": value');
  assert.equal(odd.problem, null);
  assert.deepEqual(odd.ignored, ['a key']);
});

// The policies that remain, each about a value the mapping would have to put in a role: nothing at all, a collection
// where a role takes text, and a scalar YAML reads as something other than text. None of them is a syntax judgement.
test('definitionFields refuses what the mapping cannot carry, naming the key and the line', () => {
  const cases = [
    ['name: reviewer\ntools:\n  shell:\n    allow: true', /^`tools` \(line 4\): a needed key cannot carry a nested map/],
    ['name: reviewer\ndescription: true', /^`description` \(line 3\): it reads as a boolean rather than text; quote it/],
    ['name: reviewer\ndescription: 3', /^`description` \(line 3\): it reads as a number rather than text; quote it/],
    ['name: reviewer\ntools: [Read, null]', /^`tools` \(line 3\): an empty item in a list of scalars/],
    ['name: reviewer\ntools:\n  - Read\n  -', /^`tools` \(line 4\): an empty item in a list of scalars/],
    ['- Read', /^line 2: this reader cannot read a frontmatter line that is no "key: value"/],
    ['name: reviewer\ntools: [Read, [Grep]]', /^`tools` \(line 3\): a list item that reads as a collection rather than text/],
    ['name: reviewer\ntools: *nowhere', /^`tools` \(line 3\): unresolved alias/],
  ];
  for (const [body, expected] of cases) {
    assert.match(read(body).problem ?? '', expected, body);
  }
  // Every spelling of nothing is the one value `''`, which the mapping refuses by name: none of them may preserve a
  // grant another takes away.
  for (const body of ['tools:', 'tools: # cleared', 'tools: null', 'tools: ~', 'tools: ""', "tools: ''", 'tools: Null']) {
    const result = read(`name: reviewer\n${body}`);
    assert.equal(result.problem, null, body);
    assert.equal(result.fields.tools, '', body);
  }
});

// **A warning is not nothing when it lands on a value the mapping reads.** The parser warns where it resolved
// something it could not vouch for and fell back to a plainer reading: `tools: !typo [Read]` warns about an unresolved
// tag and yields `['Read']`, which this command would have turned into an OpenCode `read` rule while the exporter
// refused the whole source -- a grant produced from a document no other reader accepts, which is the class that once
// granted a shell a source never carried. A warning inside an **ignored** value stays ignored, since nothing of that
// value reaches a role.
test('definitionFields refuses a warning on a value the mapping reads, and keeps ignoring one that is not', () => {
  for (const key of ['tools', 'disallowedTools', 'skills', 'description', 'name']) {
    const body = key === 'name' ? `name: !typo reviewer\ntools: Read` : `name: reviewer\n${key}: !typo [Read]`;
    const result = read(body);
    assert.equal(result.problem?.replace(/line \d+/u, 'line N'), `\`${key}\` (line N): unresolved tag: !typo`, body);
    assert.equal(result.fields[key], undefined, `${body}: the warned value must not reach a caller as a field`);
  }
  // The same warning under a key the mapping does not read costs the source nothing.
  const ignored = read('name: reviewer\nnotes: !typo [x]\ntools: Read');
  assert.equal(ignored.problem, null);
  assert.deepEqual(ignored.ignored, ['notes']);
  assert.equal(ignored.fields.tools, 'Read');
  // And a tag the parser does resolve is no warning at all.
  assert.deepEqual(read('name: reviewer\ntools: !!seq [Read]').fields.tools, ['Read']);
});

// A document the parser refuses is refused here, in the parser's own words and at the line it names, because this is
// the parser every host reads these folders with: a document it will not read is one no host loads a role from.
test('definitionFields hands a parse failure on in the parser`s own words, at its line', () => {
  const cases = [
    ['name: reviewer\ndescription: "unterminated', /^line 3: missing closing "quote/],
    ['name: reviewer\ntools: [Read', /^line 3: flow sequence in block collection must be sufficiently indented and end with a \]/],
    ['name: reviewer\nskills:\n\t- knowledge', /^line 4: tabs are not allowed as indentation/],
    ['name: reviewer\ndescription: Reviews: carefully', /^line 3: nested mappings are not allowed in compact mappings/],
    ['name: reviewer\nescapes: ["\\q"]', /^line 3: invalid escape sequence \\q/],
    ['name: reviewer\n...\ntools: [Read]', /^line 4: source contains multiple documents/],
  ];
  for (const [body, expected] of cases) {
    const result = read(body);
    assert.match(result.problem ?? '', expected, body);
    assert.deepEqual(result.fields, {}, `${body}: no field of a file that failed to parse reaches a caller`);
  }
});

// **A warning above every pair is a warning on the root mapping.** The per-key check asks whether a warning sits
// inside one pair's span, and a tag on the root mapping sits above the first key: measured against the carried parser,
// `!typo` on its own line warns at offset 0 while the first key's range starts at 6, so no pair held it, nothing was
// refused, and `tools: [Read]` was carried into a role out of a document the checkout exporter rejects outright. The
// asymmetry this reader does keep is the other one, and these rows hold both: a warning inside an **ignored** key's
// value is still left alone, since nothing of that value reaches a role.
test('a warning on the root mapping refuses the document, and one inside an ignored value still does not', () => {
  for (const [what, body, expected] of [
    ['a tag on the root mapping', '!typo\nname: reviewer\ndescription: Reviews.\ntools: [Read]', /^line 2: unresolved tag: !typo$/u],
    ['a resolvable tag on it', '!!map\nname: reviewer\ndescription: Reviews.\ntools: [Read]', null],
    ['a tag on a needed key`s value', 'name: reviewer\ndescription: Reviews.\ntools: !typo [Read]', /^`tools` \(line 4\): unresolved tag: !typo$/u],
    ['a tag inside an ignored key`s value', 'name: reviewer\ndescription: Reviews.\nnotes: !typo [a]', null],
  ]) {
    const result = read(body);
    if (expected === null) {
      assert.equal(result.problem, null, `${what}: ${result.problem}`);
      assert.equal(result.fields.name, 'reviewer', what);
    } else {
      assert.match(result.problem ?? '', expected, what);
    }
  }
  // A fault on the root is a verdict on the **document**, so it hands back no field at all, where a refusal naming one
  // key hands back what it had read before it with the problem beside it, as every per-key refusal here does: a caller
  // receives a field from neither, since a problem is the whole file's refusal, and the difference is only in what the
  // refusal is about.
  assert.deepEqual(read('!typo\nname: reviewer\ndescription: Reviews.\ntools: [Read]'),
    { fields: {}, ignored: [], problem: 'line 2: unresolved tag: !typo' });
  assert.deepEqual(read('name: reviewer\ndescription: Reviews.\ntools: !typo [Read]').fields,
    { name: 'reviewer', description: 'Reviews.' });
});

test('definitionFields frames a file before it reads one, and says which framing failed', () => {
  assert.deepEqual(definitionFields('# Just a heading\n', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.deepEqual(definitionFields('', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.deepEqual(definitionFields('---\n---\n\nBody.\n', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.deepEqual(definitionFields('---\n# a comment alone\n---\n\nBody.\n', { needed: NEEDED }), { fields: {}, ignored: [], problem: null });
  assert.equal(definitionFields('---\nname: reviewer\n\nBody.\n', { needed: NEEDED }).problem,
    'line 1: its frontmatter block is opened by "---" and never closed');
  // A fence only a wider reader frames is a failed read here too, not a source with no fields: a source refused for
  // "no name in its frontmatter" claims its bytes were read and understood, which is the one thing that did not happen.
  assert.equal(definitionFields('--- \nname: reviewer\n---\n\nBody.\n', { needed: NEEDED }).problem,
    'line 1: its frontmatter block is opened by a "---" line this reader does not accept as a fence');
});

// **`framed` is what holds a role back, so a fence this reader will not frame sets it.** The reader a host reads these
// folders with frames four shapes this one refuses and loads the file under the `name` inside it: measured on the
// installed OpenCode 2.6.7 with `opencode debug agents`, `--- ` loaded as `beta`, a byte-order mark as `delta`, a
// `---x` closing fence as `gamma`, and a block with no closing fence whose lines are all YAML as `alpha`. With
// `framed` false for those, `unresolved` was never set, the hold never fired, and the sync wrote a second definition
// for a role the host already loads, whose merged table ended in the hand-written `*`/`*` allow.
test('claimedRole fails closed on a fence only a wider reader frames, so the role it claims is held back', () => {
  for (const [what, text] of [
    ['a trailing space after the opening fence', '--- \nname: beta\ndescription: B.\n---\n\nB.\n'],
    ['a leading byte-order mark', '\uFEFF---\nname: delta\ndescription: C.\n---\n\nC.\n'],
    ['a closing fence written ---x', '---\nname: gamma\ndescription: D.\n---x\n\nD.\n'],
    ['no closing fence at all, every line below it YAML', '---\nname: alpha\ndescription: A.\n'],
  ]) {
    const claim = claimedRole(text);
    assert.equal(claim.framed, true, `${what}: the wider reader hands this to a parser, so the role is held back`);
    assert.match(claim.problem ?? '', /^line 1: its frontmatter block is opened by/u, what);
    assert.equal(claim.claimed, null, `${what}: the name inside it is the host's answer, never this reader's`);
  }
  // A file no reader frames claims nothing and holds nothing back: there is no `name` for either to read.
  for (const text of ['# No block at all\n', '----\nname: epsilon\n----\n\nE.\n']) {
    assert.deepEqual(claimedRole(text), { claimed: null, framed: false, problem: null }, JSON.stringify(text));
  }
  // And a block that frames here is read here: its own `name` is the claim, with nothing held back for it.
  assert.deepEqual(claimedRole('---\nname: reviewer\n---\n\nReview.\n'), { claimed: 'reviewer', framed: true, problem: null });
});

// **Which copy is carried is held in test/vendored-yaml.test.mjs**, which compares every file of the tree with the
// installed package by its own reading, asks git which of them are in the index and under which mode, and runs the
// real `scripts/vendor-yaml.mjs` against known-bad fixtures. What belongs here is the one thing about the carry this
// reader depends on: that the version it reads with is the version `package.json` pins.
test('the parser this reader reads with is the pinned version', async () => {
  const { readFileSync } = await import('node:fs');
  const pinned = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.yaml;
  assert.equal(YAML_VERSION, pinned, 'lib/yaml.mjs names another version than package.json pins');
});

// **Which pair of keys is one key written twice is the parser's own question, and `sameKey` is its own comparator.**
// The checkout exporter passes it to `uniqueKeys` by name (scripts/opencode-specialist-source.mjs) rather than
// inheriting the default, because a doubled key at any depth refuses a source there and that refusal retires the role
// an earlier sync generated. So it is held against the parser's own answer rather than against a second statement of
// what that answer ought to be -- including `.inf`, which `===` does equate, so no row can pass by a comparator that
// equates nothing at all, and `.nan`, which it does not.
test('sameKey is the comparator the parser`s own uniqueKeys uses, for every spelling of a key', async () => {
  const { parseDocument, sameKey } = await import('../plugins/aidrian/lib/yaml.mjs');
  const errorsOf = (source, uniqueKeys) => parseDocument(source, { uniqueKeys }).errors.map((error) => error.code);
  for (const key of ['.nan', '.inf', '-.inf', '1', '1.0', 'true', 'null', '~', 'a', '"a"', '2001-01-01', '[a]', '{a: b}']) {
    const source = `notes:\n  ? ${key}\n  : one\n  ? ${key}\n  : two\n`;
    assert.deepEqual(errorsOf(source, sameKey), errorsOf(source, true),
      `${key}: the shared comparator and the parser's own default disagree on whether this is one key twice`);
  }
  assert.deepEqual(errorsOf('notes:\n  .inf: a\n  .inf: b\n', sameKey), ['DUPLICATE_KEY']);
  assert.deepEqual(errorsOf('notes:\n  .nan: a\n  .nan: b\n', sameKey), []);
});
