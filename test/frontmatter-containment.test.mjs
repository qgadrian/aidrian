// What the two readers of a project's agent definition owe each other, over a corpus **generated** from YAML's own
// constructs rather than from shapes anyone thought of.
//
// The plugin reads a definition's fields with the `yaml` parser it carries (lib/definition-fields.mjs), because it runs
// from the installed plugin with no `npm ci` and two of the three hosts give it no `node_modules`; the checkout
// exporter reads it with the installed `yaml` (scripts/opencode-specialist-source.mjs projectMeta, imported here rather
// than copied, so this holds that reader and not a replica of it). The two were different readers when this suite was
// written, and the shapes they framed differently are what five review rounds found; they are one reader now, and what
// this suite measures is stated at each test.
//
// **The contract is the mapping, not the acceptance.** For every document both readers accept:
//
//   1. the value each yields for a key the mapping reads is the same value, and
//   2. the set of key names each records as ignored is the same set.
//
// **The mapping test is silent, by construction, about refusals**: every document one reader refuses is skipped, so no
// count from it is evidence that this reader refuses the right documents, or few of them. That silence was the whole
// of the failure class five review rounds found, and it is why the refusal boundary below is measured separately --
// and now asserted empty, which is the strongest form that measurement can take.
//
// **And, since R1-1, the two accept the same documents over this corpus and over the rows the last test names.** That
// is the whole of the claim: the corpus is generated from construct tables crossed with each other, so it is a
// measurement over a bounded set of documents and never a proof over the grammar, and every round of review has found
// a shape the tables do not reach. R2-9 was one: the two readers compared a doubled key by two different rules, which
// no row here spells -- `{.nan: a, .nan: b}` was one key twice to the plugin and two keys to the parser the exporter
// loads with -- and the claim as it stood, that the two simply accept the same documents, read as having covered it.
// A shape found that way belongs in the last test's named rows, where it is checked rather than claimed.
//
// **R3-13 is one such shape, and it is still open**, so no row here holds it and this header says so instead: a root
// key YAML resolves to something other than text -- `5: note`, `true: note` -- is an ignored key named `5` or `true`
// to the exporter, which stringifies it as every loader does, and a refusal at the plugin's read. For the nine
// spellings of `true`, `false` and `null` that refusal is **new with this parser** -- the reader it replaces read them
// as ordinary ignored keys -- so a sync retires the role an earlier one generated from the same bytes; for `5`, a
// timestamp or `~` the earlier reader refused the source too, so nothing is retired and the divergence is the
// exporter's alone. The tables below generate no such root key, so nothing measured here is wrong; what
// would be wrong is reading "the two accept the same documents" off this file. Which of the two readings the mapping
// should take is the mapping-policy question docs/adr/0001-carry-the-pinned-yaml-parser.md routes to the slice that
// owns what the sync does with a read value, and a row asserting today's divergence would pin a defect rather than
// hold a contract.
//
// The plugin used to accept frontmatter this YAML reader
// rejects whenever the fault sat under a key the mapping does not read -- a dangling alias, a doubled key at depth, a
// collection key -- on the argument that such a value reaches no host: the generated definition carries a JSON
// description, a literal `mode: subagent`, a JSON permission table and the **names** of the keys the mapping dropped,
// never the text of an ignored value. The argument was about the wrong thing. A fault anywhere in the document is a
// fact about the *document*, and a document no loader resolves defines no role, so reading `tools` out of one and
// writing it into a role's permissions grants what no loader granted -- fail-open, from a source the exporter and
// every host refuse. Soundness is therefore asked of the whole document and mapping policy decides output alone
// (lib/definition-fields.mjs), and the acceptance sets met: over this corpus neither reader accepts a document the
// other refuses, in either direction, which the last test below holds.
//
// What that cost is nothing, and the proof is the other direction's own number: the refusal boundary below still
// reads zero. Three rounds of review once found false refusals here -- `model: sonnet # fallback: haiku` among them --
// and each took a role a project had running, since a refused source retires the definition an earlier sync generated
// from it. None of them comes back: they were a hand-rolled scanner mis-framing values, and the parser frames them.
//
// What is left is the risk that matters: that `tools`, `skills`, `description`, `name`, `disallowedTools` or
// `permissionMode` means one thing to the sync and another to the exporter, which is how a block list whose second item
// is indented deeper once granted a shell the source never carried.
//
// **Why generated and not listed.** A hand-chosen corpus proves the corpus. An earlier pass over 86 shapes chosen by
// hand reported containment "measured rather than argued" and had simply left out the diverging constructs. The tables
// below are constructs of the grammar, crossed with each other: each resolution class of scalar, each separator, each
// list form a mapped key can take, each suffix, each continuation shape. It is still bounded, and the bound is stated:
// one frontmatter block of a few keys, with at most two levels of flow nesting.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { definitionFields } from '../plugins/aidrian/lib/definition-fields.mjs';
import { MAPPED_KEYS } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { projectMeta } from '../scripts/opencode-specialist-source.mjs';

// One scalar per class YAML's core schema resolves to, plus the forms that decide how a scalar ends.
const ATOMS = ['a', '"a"', "'a'", '"a b"', '"a:b"', '1', 'true', 'null', '~', 'yes', 'a:b', 'a b', 'a"b', 'a#b', '*x',
  '&x a', '!!str a', ''];
const SEPARATORS = [', ', ',', ' ', ''];
const COMMENTS = ['', ' #c', ' # c: d', ' # only read'];
const SUFFIXES = ['', ' #c', ' # c: d', '#c', ' x', ' "q"', ',', '\t'];
// Every shape a key the mapping reads can carry its value in, since that value is what the two must agree on.
const VALUES = ['Read', 'Read, Grep', '[Read, Grep]', '["Read", \'Grep\']', '[]', 'Read, "Grep"', '"Read"', "'Read'",
  '[Read]', 'Read #c', '[Read] #c', 'Read, Grep, Glob'];
// Every block-list shape, the uneven ones first: a second item indented deeper than the first is the drift this test
// exists for, since YAML folds it into the item above as one plain scalar while a reader that trims each line hands the
// caller two tools -- which granted a shell no source carried.
const LISTS = [['  - Read', '    - Grep'], ['- Read', '  - Grep'], ['  - Read', '- Grep'], ['  - Read', '   - Grep'],
  ['  - Read', '  - Grep'], ['- Read', '- Grep'], ['  - Read'], ['  - "Read"'], ['  - Read', '  - Grep', '  - Glob'],
  ['  - Read', '', '  - Grep'], ['  - Read # c'], ['  -   Read'], ['  - Read', '  - Read']];
// What may stand below a key the mapping does not read.
const CONTINUATIONS = [[], ['  b'], [' b'], ['    b'], ['  b: c'], ['  - x'], ['', '  b'], ['  #c'], ['  "b"'],
  ['  b', '   c'], ['  |'], ['  *x'], ['  a: *x'], ['  - *x']];
const BLOCKS = ['|', '|-', '|+', '>', '>-', '|2', '|2-', '|0', '|x', '| #c'];

// Each generated frontmatter block, with the lines it was built from for a failure to name.
function* corpus() {
  const seen = new Set();
  // A key the mapping does not read, carrying every value and every block below it.
  for (const atom of ATOMS) {
    for (const suffix of SUFFIXES) yield* one([`model: ${atom}${suffix}`], seen);
  }
  for (const block of BLOCKS) yield* one([`notes: ${block}`, '  body'], seen);
  for (const own of CONTINUATIONS) yield* one(['servers:', ...own], seen);
  for (const a of ATOMS) {
    for (const separator of SEPARATORS) {
      for (const b of ATOMS) {
        yield* one([`model: [${a}${separator}${b}]`], seen);
        yield* one([`model: {${a}${separator}${b}}`], seen);
        yield* one([`model: {x: {${a}${separator}${b}}}`], seen);
      }
    }
  }
  // Every key the mapping does read, in every shape its value can take, **crossed with** every comment position and
  // every continuation below it. Those crossings are what this generator kept missing: each round of review found a
  // shape that is one table's row times another's -- a comment above an indentless list, a continuation that opens a
  // collection -- and the generator produced each table separately and never the product.
  for (const key of ['tools', 'disallowedTools', 'skills', 'description', 'name', 'permissionMode']) {
    for (const value of VALUES) {
      yield* one([`${key}: ${value}`], seen);
      yield* one([`${key}: ${value}`, 'model: sonnet # a note'], seen);
      for (const own of CONTINUATIONS) yield* one([`${key}: ${value}`, ...own], seen);
    }
    for (const comment of COMMENTS) {
      for (const list of LISTS) yield* one([`${key}:${comment === '' ? '' : ` ${comment.trim()}`}`, ...list], seen);
      yield* one([`${key}:${comment === '' ? '' : ` ${comment.trim()}`}`, '  a value below'], seen);
    }
  }
  for (const value of VALUES) yield* one([`tools: ${value}`, 'disallowedTools: [Edit]', 'skills: [knowledge]'], seen);
  // An inline value with a line under it that opens a collection or a quote, for both kinds of key.
  for (const key of ['tools', 'description', 'model', 'notes']) {
    for (const opener of ['  [draft', '  {draft', '  "draft', "  'draft", '  - draft', '  draft']) {
      yield* one([`${key}: First line`, opener], seen);
      yield* one([`${key}: First line`, opener, 'tools: Read'], seen);
    }
  }
}

// Each row, under the two keys every definition carries -- **except where the row varies one of them**. Prepending
// `name:` and `description:` unconditionally made every row that varied either one a document with that key twice,
// which a real loader rejects, so every such row was dropped from the comparison before it was made. The measurement
// below was blind to `description` that way, and a folded or commented description is the most ordinary shape there is.
function* one(lines, seen) {
  const key = lines.join('\n');
  if (seen.has(key)) return;
  seen.add(key);
  const defines = (name) => lines.some((line) => line.startsWith(`${name}:`) || line.startsWith(`? ${name}`));
  const head = [
    ...(defines('name') ? [] : ['name: local-reviewer']),
    ...(defines('description') ? [] : ['description: Reviews a change.']),
  ];
  yield [`${[...head, key].join('\n')}\n`, key];
}

// What each reader makes of one block: its fields and the names it ignored, or null where it refuses.
function builtInReads(block) {
  const { fields, ignored, problem } = definitionFields(`---\n${block}---\n\nBody.\n`, { needed: MAPPED_KEYS });
  return problem ? null : { fields, ignored: [...ignored].sort() };
}

// Why the built-in reader refused a document, or null where it read it.
function builtInRefusal(block) {
  return definitionFields(`---\n${block}---\n\nBody.\n`, { needed: MAPPED_KEYS }).problem ?? null;
}

// What a refused document looks like, by the construct that makes it ordinary or exotic. A project writing YAML by
// hand writes the first group; the second is what a reader may refuse without costing anyone a role.
const SHAPES = [
  ['an anchor, an alias or a tag', (lines) => /(?:^|[\s[{,:])(?:[&*]\w|!!?\w)/u.test(lines.join('\n')), 'exotic'],
  ['an explicit `? key`', (lines) => lines.some((line) => /^\?[ \t]/u.test(line)), 'exotic'],
  ['an escape in a quoted key', (lines) => lines.some((line) => /^"[^"]*\\/u.test(line)), 'exotic'],
  ['a comment on a key the mapping reads', (lines) => lines.some((line) => /^(?:tools|disallowedTools|skills|description|name|permissionMode):[^#]*#/u.test(line)), 'ordinary'],
  ['a block sequence at column zero', (lines) => lines.slice(1).some((line) => /^-[ \t]/u.test(line)), 'ordinary'],
  ['a value continued on a line below', (lines) => lines.slice(1).some((line) => /^[ \t]+\S/u.test(line)), 'ordinary'],
  ["a doubled apostrophe", (lines) => lines.join('\n').includes("''"), 'ordinary'],
  ['a block scalar', (lines) => lines.some((line) => /:[ \t]*[|>]/u.test(line)), 'ordinary'],
  ['a comment anywhere else', (lines) => lines.join('\n').includes('#'), 'ordinary'],
];
const shapeOf = (lines) => SHAPES.find(([, matches]) => matches(lines)) ?? ['something else', null, 'exotic'];

function yamlReads(block) {
  try {
    const meta = projectMeta(block);
    const fields = Object.fromEntries(Object.entries(meta).filter(([key]) => MAPPED_KEYS.includes(key)));
    return { fields, ignored: Object.keys(meta).filter((key) => !MAPPED_KEYS.includes(key)).sort() };
  } catch {
    return null;
  }
}

// The one difference between the two that neither hands on: a key written with nothing after it reads as `''` here and
// as `null` there, and acceptDefinition refuses that document for both readers by naming the empty key
// (lib/hosts/opencode-agent-files.mjs). Comparing it as equal keeps this test on what the readers disagree about.
const comparable = (value) => (value === null || value === '' ? 'empty' : value);

test('the two readers yield the same mapped values and the same ignored key names for every document both accept', () => {
  const compared = [];
  const divergent = [];
  for (const [block, shown] of corpus()) {
    const built = builtInReads(block);
    const yaml = yamlReads(block);
    if (built === null || yaml === null) continue;
    compared.push(shown);
    const keys = [...new Set([...Object.keys(built.fields), ...Object.keys(yaml.fields)])];
    const differs = keys.find((key) => JSON.stringify(comparable(built.fields[key])) !== JSON.stringify(comparable(yaml.fields[key])));
    if (differs !== undefined) {
      divergent.push(`${shown} -> \`${differs}\`: ${JSON.stringify(built.fields[differs])} here, ${JSON.stringify(yaml.fields[differs])} there`);
    } else if (JSON.stringify(built.ignored) !== JSON.stringify(yaml.ignored)) {
      divergent.push(`${shown} -> ignored ${JSON.stringify(built.ignored)} here, ${JSON.stringify(yaml.ignored)} there`);
    }
  }
  assert.deepEqual(divergent.slice(0, 20), [], `${divergent.length} documents both readers accept and map differently`);
  // A floor against a corpus that stopped generating documents both readers accept at all.
  assert.ok(compared.length > 500, `only ${compared.length} documents were read by both readers`);
});

// **The refusal boundary, measured rather than assumed.** The contract above compares only documents both readers
// accept, so it is silent by construction about the one thing six rounds of review kept finding: documents a real
// loader reads and this reader refuses. On a source such a refusal now takes the installed definition with it, so each
// one is a role a project loses for an edit a loader was happy with.
//
// This is a measurement and not a gate. It asserts only that the corpus still produces documents both readers speak
// about, and prints the rate and the shapes behind it on stderr for whoever reads a run. A ratchet on the number would
// be a gate, and the number is for a decision about vendoring a parser, not for blocking a branch.
// Read it as a **floor**: the corpus is generated from construct tables crossed with each other, and every round of
// review has found a shape the tables did not reach, so the real rate is at least this.
test('the refusal boundary is measured: what a real loader reads and this reader refuses', () => {
  const counts = new Map();
  let loaded = 0;
  let refused = 0;
  for (const [block, shown] of corpus()) {
    if (yamlReads(block) === null) continue;
    loaded += 1;
    if (builtInRefusal(block) === null) continue;
    refused += 1;
    const [shape, , kind] = shapeOf(shown.split('\n'));
    const seen = counts.get(shape) ?? { count: 0, kind, sample: shown.replaceAll('\n', ' / ') };
    counts.set(shape, { ...seen, count: seen.count + 1 });
  }
  const ordinary = [...counts.values()].filter(({ kind }) => kind === 'ordinary').reduce((all, { count }) => all + count, 0);
  const lines = [`refusal boundary: ${refused} of ${loaded} documents a real loader reads are refused here`
    + ` (${((refused / loaded) * 100).toFixed(1)}%), of which ${ordinary} are ordinary YAML`];
  for (const [shape, { count, kind, sample }] of [...counts].sort((a, b) => b[1].count - a[1].count)) {
    lines.push(`  ${String(count).padStart(5)}  ${kind.padEnd(8)} ${shape}\n           e.g. ${JSON.stringify(sample)}`);
  }
  console.error(lines.join('\n'));
  assert.ok(loaded > 500, `only ${loaded} documents were read by a real loader, so the boundary went unmeasured`);
  // **A measurement became a contract when the plugin took the parser up.** This number was 941 of 3,803 (24.7%) on
  // the reader that shipped, and 378 (9.9%) after nine rounds of fixing it by hand; every one of those was a document
  // a real loader reads and this command refused, which deletes an installed role. The parser makes the class empty,
  // so it is asserted empty: a refusal here is a mapping policy applied to a document that parses, never a document
  // this reader could not read. The report above names any row that reappears.
  assert.equal(refused, 0, 'this reader refused a document a real loader reads, which is the class the parser exists to empty');
});

// The two tests that stood here measured a **scanner**: whether a hand-rolled reader framed a value where YAML frames
// it, in both directions, over every value this corpus builds. There is no scanner to measure now -- the plugin reads
// these documents with the parser itself -- so the property they held is not merely passing, it is the parser's own
// definition of where a value ends, and a test of it would be a test of `yaml` rather than of this repository. They
// are gone, and what replaced them is the boundary measurement above reading zero, which is the same fact stated as a
// number: of 3,803 documents a real loader reads, this reader now refuses none.
//
// **This test used to hold the opposite of what it holds now, and that is R1-1's fix.** It asserted that more than
// twenty documents are read here and refused there, and its last row asserted by name that a dangling alias under an
// ignored key is one of them. A fixture that asserts a discrepancy makes the discrepancy a contract: with that row
// green, `name`, `description`, `tools: [Read]` and `notes: *absent` produced an OpenCode `read: ask` rule out of a
// document the exporter -- and the host's own loader -- refuses, which is a permission granted from a source nothing
// loads. The two sets are equal now, in both directions, **over this corpus and over the rows this test names** --
// which is what is asserted, and all that is: a set these two enumerate, never the grammar. A shape in neither is
// unmeasured until a row for it is here, which is how R2-9's doubled `.nan` key went unseen.
test('neither reader accepts a document the other refuses', () => {
  const onlyHere = [];
  const onlyThere = [];
  let both = 0;
  for (const [block, shown] of corpus()) {
    const here = builtInReads(block) !== null;
    const there = yamlReads(block) !== null;
    if (here && there) both += 1;
    else if (here) onlyHere.push(shown);
    else if (there) onlyThere.push(shown);
  }
  assert.ok(both > 500, `only ${both} documents were accepted by both readers, so the sets went uncompared`);
  assert.deepEqual(onlyHere.slice(0, 20), [], `${onlyHere.length} documents are read here and refused there, which grants a role out of a source no loader reads`);
  assert.deepEqual(onlyThere.slice(0, 20), [], `${onlyThere.length} documents are read there and refused here, which retires an installed role`);

  // **The corpus builds no unresolved tags, so the shapes that produced this drift are put here by name**, each under
  // the key the mapping reads and each under one it ignores. A tag the parser cannot resolve makes it warn and fall
  // back to a plainer value, and an alias to an anchor that is not there resolves to nothing at all; either one on a
  // mapped key was a grant this command wrote out of a document the exporter refuses -- `tools: !typo [Read]` became
  // an OpenCode `read` rule -- and either one under an ignored key left that grant standing just the same.
  //
  // **Each row carries the key under test once.** Prepending `name:` and `description:` unconditionally made the
  // `name` and `description` rows documents with that key twice, which both readers refuse as a doubled key, so those
  // two rows asserted a duplicate-key refusal and said nothing whatever about a warning: a regression in the warning
  // rule passed them. The head is built the way `one()` builds it, from the keys the row does not define itself.
  for (const key of [...MAPPED_KEYS, 'notes']) {
    for (const value of ['!typo [Read]', '*nowhere']) {
      const block = `${rowFor(key, value)}\n`;
      assert.ok(builtInReads(block) === null, `${key}: ${value} is read here and refused there`);
      assert.ok(yamlReads(block) === null, `${key}: ${value} is read there, so this row no longer measures the drift`);
      // And the refusal is the one this row is about, never a doubled key standing in for it.
      assert.doesNotMatch(builtInRefusal(block) ?? '', /appears twice/u, `${key}: ${value} is refused as a doubled key, so this row proves nothing about a warning`);
    }
  }
  // A key doubled **below the root mapping**, which the parser's own `uniqueKeys` option was switched off for and
  // which no loop over the root's pairs can see, and a key that is a collection: both refuse the source on both sides.
  for (const [what, block] of [
    ['a doubled key at depth', 'name: local-reviewer\ndescription: Reviews.\ntools: [Read]\nnotes:\n  a: 1\n  a: 2\n'],
    ['a collection key at depth', 'name: local-reviewer\ndescription: Reviews.\ntools: [Read]\nnotes:\n  ? [a, b]\n  : c\n'],
  ]) {
    assert.equal(builtInReads(block), null, `${what} is read here and refused there`);
    assert.equal(yamlReads(block), null, `${what} is read there, so this row no longer measures the drift`);
  }

  // **R2-9: a key the parser does not equate with itself, which both readers therefore read** -- the direction that
  // costs a role. `Set` membership equates `NaN` with itself and the parser's own comparator uses `===`, so these two
  // documents were refused here, which retires the definition an earlier sync generated, and read there and by every
  // host's loader. `.inf` is the pair of it: the parser does equate that one, so both readers refuse it, and a
  // comparator that equated nothing at all would fail on that row rather than pass on the two above it.
  for (const [what, block, accepted] of [
    ['a key doubled as NaN at depth', 'name: local-reviewer\ndescription: Reviews.\ntools: [Read]\nnotes:\n  .nan: a\n  .nan: b\n', true],
    ['NaN as a key and as a value', 'name: local-reviewer\ndescription: Reviews.\ntools: [Read]\nnotes: {.nan: .nan, .nan: b}\n', true],
    ['a key doubled as Infinity at depth', 'name: local-reviewer\ndescription: Reviews.\ntools: [Read]\nnotes:\n  .inf: a\n  .inf: b\n', false],
  ]) {
    assert.equal(builtInReads(block) !== null, accepted, `${what}: this reader disagrees with the parser's own comparator`);
    assert.equal(yamlReads(block) !== null, accepted, `${what}: the exporter disagrees with this reader`);
    if (accepted) assert.deepEqual(builtInReads(block), yamlReads(block), `${what}: the two map it differently`);
  }
});

// One row of the test above: the key under test, with the other keys every definition carries put above it, and never
// the key the row defines itself.
function rowFor(key, value) {
  const head = [
    ...(key === 'name' ? [] : ['name: local-reviewer']),
    ...(key === 'description' ? [] : ['description: Reviews.']),
  ];
  return [...head, `${key}: ${value}`].join('\n');
}
