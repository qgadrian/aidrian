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

// Which copy of the parser is carried, and the controls on it, are test/vendored-yaml.test.mjs.
import { claimedRole, definitionFields } from '../plugins/aidrian/lib/definition-fields.mjs';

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

// **No mapping policy is applied to an ignored key's value**, which is what lets a definition carrying `mcpServers:`
// or a `model:` with a comment be read for the keys that matter: the value is recorded by name and never held to being
// a scalar, a list, or text. A merge key is a key like any other here, since `merge` is off, so `<<` is recorded by
// name rather than expanded over the document.
test('definitionFields applies no mapping policy to an ignored value, whatever shape it has', () => {
  for (const [line, value] of [['notes: &anchor', null], ['notes: {a: {b: c}}', null], ['<<: *base', 'base: &base [x]\n']]) {
    const result = read(`name: reviewer\n${value ?? ''}${line}`);
    assert.equal(result.problem, null, line);
    assert.deepEqual(result.ignored, line.startsWith('<<') ? ['base', '<<'] : ['notes'], line);
    assert.deepEqual(result.fields, { name: 'reviewer' }, line);
  }
});

// **R1-1: soundness is a fact about the document, so an ignored key is no shelter for a fault.** Each line below was
// read with `tools: [Read]` still standing beside it, which wrote an OpenCode `read: ask` rule out of a document the
// checkout exporter -- and the host's own loader -- refuses: a permission granted from a source nothing loads. The
// first attempt at this rule asked whether a warning fell inside the mapped pair's own byte range, the second asked
// only about the keys the mapping reads, and this is the removal of the second: `soundness` runs over the whole
// document, before any caller's `needed` list is consulted at all.
test('definitionFields refuses an unsound document wherever the fault sits, and whatever the caller needs', () => {
  const cases = [
    ['a dangling alias under an ignored key', 'notes: *absent', /^line 4: unresolved alias \*absent$/],
    ['a dangling alias inside an ignored collection', 'notes: [ok, *absent]', /^line 4: unresolved alias \*absent$/],
    ['a key doubled below the root mapping', 'notes:\n  a: 1\n  a: 2', /^`a` \(line 6\): the key appears twice$/],
    ['a collection key below the root mapping', 'notes:\n  ? [a, b]\n  : c', /^line 5: this reader cannot read a frontmatter line that is no "key: value"$/],
    ['an unresolved tag under an ignored key', 'notes: !!seq', /^line 4: unresolved tag: /],
    ['an unresolved tag on an ignored collection', 'notes: !ruby/object:Thing {}', /^line 4: unresolved tag: /],
  ];
  for (const [what, line, expected] of cases) {
    const result = read(`name: reviewer\ntools: [Read]\n${line}`);
    assert.match(result.problem ?? '', expected, what);
    // The forbidden effect, which is the whole of this finding: no field of such a document reaches the caller that
    // would have turned `tools` into a rule.
    assert.deepEqual(result.fields, {}, `${what}: a field of an unsound document reached a caller`);
    assert.deepEqual(result.ignored, [], what);
    // And the same document is refused for a caller that needs nothing of it: `agent-registration.mjs` reads one for
    // the identity keys alone, and a document with no `name` at all once passed that read while carrying the fault.
    assert.ok(definitionFields(`---\nname: reviewer\ntools: [Read]\n${line}\n---\n\nThe body.\n`, { needed: [] }).problem,
      `${what}: read as sound for a caller that needs no key of it`);
  }
  // The same fault on the mapped key itself is the same refusal, named at the alias rather than at the key: a document
  // the parser could not resolve is not a key the mapping would not carry, and the two say so differently on purpose.
  assert.equal(read('name: reviewer\ntools: *nowhere').problem, 'line 3: unresolved alias *nowhere');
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

// **R2-9: which pair of keys is one key written twice is the parser's question, and this reader asks it.** The check
// at every depth compared by `Set` membership, which equates `NaN` with itself where the parser's own comparator uses
// `===`, so `{.nan: a, .nan: b}` was a doubled key here and two keys to the parser the checkout exporter and every
// host load with: this command refused the source and retired the role an earlier sync generated from it, for a
// document a loader reads. The comparator is now shared (lib/yaml.mjs sameKey), and the first rows below hold it
// against the parser's own answer rather than against a second statement of what it ought to be -- including `.inf`,
// which `===` does equate, so no row can pass by the comparator refusing to equate anything at all.
test('a doubled key is the parser`s own judgement, for every spelling of a key', async () => {
  const { parseDocument, sameKey } = await import('../plugins/aidrian/lib/yaml.mjs');
  const errorsOf = (source, uniqueKeys) => parseDocument(source, { uniqueKeys }).errors.map((error) => error.code);
  for (const key of ['.nan', '.inf', '-.inf', '1', '1.0', 'true', 'null', '~', 'a', '"a"', '2001-01-01', '[a]', '{a: b}']) {
    const source = `notes:\n  ? ${key}\n  : one\n  ? ${key}\n  : two\n`;
    assert.deepEqual(errorsOf(source, sameKey), errorsOf(source, true),
      `${key}: the shared comparator and the parser's own default disagree on whether this is one key twice`);
  }
  // And the pair that showed the drift: equated by the parser for `.inf`, not for `.nan`, in both readers alike.
  assert.deepEqual(errorsOf('notes:\n  .inf: a\n  .inf: b\n', sameKey), ['DUPLICATE_KEY']);
  assert.deepEqual(errorsOf('notes:\n  .nan: a\n  .nan: b\n', sameKey), []);

  // So this reader accepts the one and refuses the other, by that judgement and not by a rule of its own.
  const nan = read('name: reviewer\ntools: [Read]\nnotes:\n  .nan: a\n  .nan: b');
  assert.equal(nan.problem, null, 'a key the parser does not equate with itself is no doubled key here either');
  assert.deepEqual(nan.ignored, ['notes']);
  assert.match(read('name: reviewer\ntools: [Read]\nnotes:\n  .inf: a\n  .inf: b').problem ?? '',
    /^`Infinity` \(line 6\): the key appears twice/u);
});

// **R3-12: the doubled-key check looks a key up; it does not scan for one.** The fix that shared the comparator
// (R2-9 above) compared with `seen.some((key) => sameKey(key, pair.key))`, which reads every preceding key of a
// mapping for every distinct key in it, at every depth and under keys this reader ignores -- so a valid definition
// carrying one large nested metadata block cost work in the square of its size. **Each doubling of the keys multiplied
// the time by about three**, where the indexed check doubles it: at 2,500, 5,000, 10,000 and 20,000 nested keys one
// read took 34-38, 105-130, 347-408 and 1,169-1,813 ms with the scan and 17-20, 31-43, 61-97 and 131-136 ms with the
// lookup, against 0.4-0.8, 0.8-1.1, 1.4-1.7 and 3.1-3.6 ms for the reader before this branch, on an 11-core machine at
// a 1-minute load average of 14. Read the ratios and not the milliseconds: at load 30-47 the same three readers gave
// 153-215, 318-457, 1,309-1,967 and 4,278-7,862 ms; 34-96, 39-58, 162-315 and 146-309 ms; and 0.7-2.5 ms throughout.
// `aidrian agents sync` reads up to 1 MiB of definitions and reads the installed ones again to check identity.
//
// The work is counted as the elements a scan may look at rather than timed, so this fails on the scan itself and not
// on a loaded machine (the pattern in test/adapters.test.mjs); the processor bound beside it is set far above what the
// read takes. The fixture is **valid** and its keys are **distinct**, which is the case that has to stay cheap: a
// doubled key is a refusal, and refusing slowly costs a caller nothing.
test('definitionFields reads a definition with thousands of distinct nested keys without scanning for each one', () => {
  const keys = 5_000;
  const nested = Array.from({ length: keys }, (_, at) => `  key${at}: value${at}`).join('\n');
  const text = `---\nname: reviewer\ndescription: Reviews.\ntools: [Read]\nnotes:\n${nested}\n---\n\nThe body.\n`;
  assert.ok(Buffer.byteLength(text) > 100_000, 'the fixture must be the size a sync really reads');

  const { some } = Array.prototype;
  let looked = 0;
  let result;
  const began = process.cpuUsage();
  try {
    Array.prototype.some = function counted(...args) {
      looked += this.length;
      return some.apply(this, args);
    };
    result = definitionFields(text, { needed: NEEDED });
  } finally {
    Array.prototype.some = some;
  }
  const { user, system } = process.cpuUsage(began);

  assert.equal(result.problem, null, 'the fixture must be a valid definition, or this measures a refusal instead');
  assert.deepEqual(result.ignored, ['notes'], 'the nested block must be the ignored key whose depth is still walked');
  assert.deepEqual(result.fields, { name: 'reviewer', description: 'Reviews.', tools: ['Read'] });
  assert.ok(looked < keys, `${looked} elements were scanned for ${keys} distinct keys: the check scans rather than looks up`);
  assert.ok(user + system < 20_000_000, `${user + system} microseconds of processor time for one read of ${keys} keys`);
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

// **A warning is not nothing when the mapping reads a value out of the document.** The parser warns where it resolved
// something it could not vouch for and fell back to a plainer reading: `tools: !typo [Read]` warns about an unresolved
// tag and yields `['Read']`, which this command would have turned into an OpenCode `read` rule while the exporter
// refused the whole source -- a grant produced from a document no other reader accepts, which is the class that once
// granted a shell a source never carried.
test('definitionFields refuses a warned document wherever the warning sits, at the parser`s own line', () => {
  for (const key of ['tools', 'disallowedTools', 'skills', 'description', 'name']) {
    const body = key === 'name' ? `name: !typo reviewer\ntools: Read` : `name: reviewer\n${key}: !typo [Read]`;
    const result = read(body);
    // The line is the **warning's**, and no key is named: the key the mapping was about to read is not what the
    // parser could not vouch for, and naming it sent a person to the wrong line of their own file.
    assert.equal(result.problem, `line ${key === 'name' ? 2 : 3}: unresolved tag: !typo`, body);
    assert.equal(result.fields[key], undefined, `${body}: the warned value must not reach a caller as a field`);
  }
  // A tag the parser does resolve is no warning at all.
  assert.deepEqual(read('name: reviewer\ntools: !!seq [Read]').fields.tools, ['Read']);
  // And a document that warns is refused whatever the caller asked of it (R1-1): `agent-registration.mjs` reads one
  // for the identity keys alone, so a warned document carrying neither once passed that read and had its role
  // registered from the file name, while the exporter refused the same bytes.
  const nothingNeeded = definitionFields('---\nnotes: !typo [x]\n---\n\nThe body.\n', { needed: [] });
  assert.equal(nothingNeeded.problem, 'line 2: unresolved tag: !typo');
  assert.deepEqual(nothingNeeded.ignored, []);
});

// **R10-43: the warning is a statement about the document, not about one pair's span.** The check that stood here
// asked whether a warning's offset fell between the key and the end of its own value, which answers the question for
// `tools: !typo [Read]` and for nothing else. Both rows below carry a warning the parser raises **outside** the pair
// the mapping reads, and both once yielded `tools: ['Read']` with no refusal while the checkout exporter rejected the
// same bytes -- a grant written out of a source no other reader accepts, which is exactly the class the rule exists to
// close. The fix removed the arithmetic rather than widening it: there is no span to get wrong now.
test('definitionFields refuses a warning raised outside the pair the mapping reads', () => {
  // The alias resolves to an anchor whose own value carries the unresolved tag, so the warning sits on the anchor,
  // above the `tools:` line, and the value the mapping reads is a clean-looking `[Read]`.
  const aliased = read('name: reviewer\nshared: !typo [Read]\ntools: *shared');
  assert.equal(aliased.problem, 'line 3: unresolved tag: !typo', 'an alias whose anchor carries the warning must refuse the source');
  assert.equal(aliased.fields.tools, undefined, 'the aliased list must not reach a caller as a field');

  // The tag is on the **root mapping**, which stands above every pair in the block, so no pair's span holds it.
  const rooted = read('!typo\nname: reviewer\ntools: [Read]');
  assert.equal(rooted.problem, 'line 2: unresolved tag: !typo', 'an unresolved tag on the root mapping must refuse the source');
  assert.deepEqual(rooted.fields, {}, 'no field of a document whose root the parser could not vouch for reaches a caller');

  // And the same document read for nothing at all is refused the same way: soundness is asked of the document, so no
  // `needed` list -- not even an empty one -- can make an unsound document read as sound (R1-1).
  assert.equal(definitionFields('---\n!typo\nname: reviewer\n---\n\nThe body.\n', { needed: [] }).problem,
    'line 2: unresolved tag: !typo');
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

// **`framed` is what holds a role back, so a fence this reader will not frame sets it.** Identity is asked separately
// from the fields above, because the host asks it separately: a document `soundness` refuses is one the host may still
// recover and load under a `name`, and a fence this reader will not frame is one the host frames outright. Measured on
// the installed OpenCode 2.6.7 with `opencode debug agents`, one definition per shape in `.opencode/agent`: `--- `
// loaded as `beta`, a byte-order mark as `delta`, a `---x` closing fence as `gamma`, and a block with no closing fence
// whose lines are all YAML as `alpha`. With `framed` false for those, no role was held back and the sync wrote a second
// definition for a role the host already loads, whose merged table ended in the hand-written `*`/`*` allow.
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
  // A block that frames here is read here: its own `name` is the claim, with nothing held back for it.
  assert.deepEqual(claimedRole('---\nname: reviewer\n---\n\nReview.\n'), { claimed: 'reviewer', framed: true, problem: null });
  // **And `id` is not an identity field**: measured, `theirs.md` holding `id: reviewer` loads as `theirs`, so reading
  // it as one stopped a whole project for a collision the host does not have.
  assert.deepEqual(claimedRole('---\nid: reviewer\ndescription: Theirs.\n---\n\nTheirs.\n'),
    { claimed: null, framed: true, problem: null });
  // A document this reader cannot parse is framed, so it holds a role back rather than claiming its stem: the host
  // recovers some such documents and takes their `name`.
  const unparseable = claimedRole('---\nname: reviewer\nescapes: ["\\q"]\n---\n\nBody.\n');
  assert.equal(unparseable.framed, true);
  assert.match(unparseable.problem ?? '', /^line 3: invalid escape sequence/u);
});

