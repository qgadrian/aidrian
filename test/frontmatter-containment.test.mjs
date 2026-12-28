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
// Nothing here says the two accept the same documents, and they do not. The plugin accepts frontmatter this YAML
// reader rejects, by design: a source lives in `.claude/agents`, every folder a host loads a role from is under
// `.opencode/` (DISCOVERY_FOLDERS), and the definition the sync generates carries a JSON description, a literal
// `mode: subagent`, a JSON permission table and the **names** of the keys the mapping dropped -- never the text of an
// ignored value. So no value of a key the mapping does not read is ever parsed by anything but these two readers, and
// holding the plugin to this one's acceptance bought nothing while refusing sources that work: a refused source
// retires the definition an earlier sync generated from it, so each false refusal took a role a project had running.
// Three rounds of review found such refusals -- `model: sonnet # fallback: haiku` among them -- before the acceptance
// contract was dropped for this one.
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
// The direction the contract deliberately leaves open, held so that it is a fact of this suite rather than a claim in
// a comment: the plugin reads sources this YAML reader refuses. What it reads them in spite of is now exactly one
// thing -- the values of keys the mapping does not read, which it never resolves -- where it used to be that and
// every shape a scanner mis-framed.
test('the plugin reads documents the exporter`s YAML reader refuses, and they differ only in ignored values', () => {
  const onlyHere = [];
  for (const [block, shown] of corpus()) {
    if (builtInReads(block) !== null && yamlReads(block) === null) onlyHere.push(shown);
  }
  assert.ok(onlyHere.length > 20, `only ${onlyHere.length} documents were read here and refused there`);
  // Any line of the document, not only its first: a mapped key further down is the same drift.
  const mapped = onlyHere.filter((shown) => shown.split('\n').some((line) => MAPPED_KEYS.some((key) => line.trimStart().startsWith(`${key}:`))));
  assert.deepEqual(mapped, [], 'a key the mapping reads is accepted here and refused there: that is the drift this suite holds');

  // **The corpus builds no unresolved tags, so the one shape that produced this drift is put here by name.** A tag the
  // parser cannot resolve makes it warn and fall back to a plainer value, which on a mapped key was a grant this
  // command wrote out of a document the exporter refuses -- `tools: !typo [Read]` became an OpenCode `read` rule.
  // Both readers must refuse it.
  //
  // **Each row carries the key under test once.** Prepending `name:` and `description:` unconditionally made the
  // `name` and `description` rows documents with that key twice, which both readers refuse as a doubled key, so those
  // two rows asserted a duplicate-key refusal and said nothing whatever about a warning: a regression in the warning
  // rule passed them. The head is built the way `one()` builds it, from the keys the row does not define itself.
  for (const key of MAPPED_KEYS) {
    for (const value of ['!typo [Read]', '*nowhere']) {
      const block = `${rowFor(key, value)}\n`;
      assert.ok(builtInReads(block) === null, `${key}: ${value} is read here and refused there`);
      assert.ok(yamlReads(block) === null, `${key}: ${value} is read there, so this row no longer measures the drift`);
      // And the refusal is the one this row is about, never a doubled key standing in for it.
      assert.doesNotMatch(builtInRefusal(block) ?? '', /appears twice/u, `${key}: ${value} is refused as a doubled key, so this row proves nothing about a warning`);
    }
  }
  // **A warning under a key the mapping does not read refuses the source too**, because the question asked is whether
  // the document warned and not where the warning sits (R10-43): an alias to an anchor whose own tag is unresolved
  // reads as a clean `[Read]` to a reader that only looks inside the pair, and as a refusal to the exporter. So the
  // one difference left between the readers is a value the parser **resolves without warning** here and the exporter
  // refuses while resolving: a dangling alias under an ignored key, which this reader never resolves at all.
  const ignoredTag = 'name: local-reviewer\ndescription: Reviews.\nnotes: !typo [Read]\n';
  assert.ok(builtInReads(ignoredTag) === null && yamlReads(ignoredTag) === null, 'a warning refuses the source on both sides, wherever it sits');
  const ignoredAlias = 'name: local-reviewer\ndescription: Reviews.\nnotes: *nowhere\n';
  assert.ok(builtInReads(ignoredAlias) !== null && yamlReads(ignoredAlias) === null, 'the accepted difference is an ignored value this reader never resolves');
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
