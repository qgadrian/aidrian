// What the two readers of a project's agent definition owe each other, over a corpus **generated** from YAML's own
// constructs rather than from shapes anyone thought of.
//
// The plugin reads frontmatter with Node built-ins alone (lib/frontmatter.mjs), because it runs from the installed
// plugin with no `npm ci`; the checkout exporter reads it with a YAML library (scripts/opencode-specialist-source.mjs
// projectMeta, imported here rather than copied, so this holds that reader and not a replica of it).
//
// **The contract is the mapping, not the acceptance.** For every document both readers accept:
//
//   1. the value each yields for a key the mapping reads is the same value, and
//   2. the set of key names each records as ignored is the same set.
//
// **It is silent, by construction, about refusals**, which is the whole of the failure class five review rounds found:
// every document one reader refuses is skipped, so no count from here is evidence that this reader refuses the right
// documents, or few of them. It measures agreement where both readers agree to speak, and nothing else.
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

import { definitionFields, unterminatedValue } from '../plugins/aidrian/lib/frontmatter.mjs';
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
  const { fields, ignored, problem } = definitionFields(`---\n${block}---\n\nBody.\n`, { needed: MAPPED_KEYS, spans: true });
  return problem ? null : { fields, ignored: [...ignored].sort() };
}

// Why the built-in reader refused a document, or null where it read it.
function builtInRefusal(block) {
  return definitionFields(`---\n${block}---\n\nBody.\n`, { needed: MAPPED_KEYS, spans: true }).problem ?? null;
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
});

// The direction the contract above deliberately leaves open, held so that it is a fact of this suite rather than a
// claim in a comment: the plugin reads sources this YAML reader refuses, and it is the values of keys the mapping does
// not read that it reads them in spite of.
// The one question this reader still asks of a value it does not read: **where does it end?** It decides whether the
// line below a value is a field of its own, and a field read that way is what a role's permissions come from. The
// property is measured against YAML rather than argued case by case, which is how four rounds of findings in this
// scanner were found by someone else. For every value a document is built with a `name: taken` field under it, and
// each row falls into one of three buckets, each with its own rule:
//
//   1. YAML reads the document and gives it that `name` field -> the scanner must say the value ends. The
//      contrapositive is the destructive half: a scanner that calls such a value unterminated refuses a definition
//      every other reader accepts, which on a source costs a role and on a file the host loads once stopped a
//      project's whole sync.
//   2. YAML reads the value on its own but refuses the document once the field is under it -> the field does not
//      stand, so the scanner must say the value carries on.
//   3. YAML refuses the value on its own -> no host loads that file, and YAML says nothing about where the value
//      ends. Nothing is required of the scanner there, and nothing should be: whether a framed value is YAML is the
//      validation this reader stopped doing, so `model: [a}` -- balanced by count, no document by YAML -- may read as
//      a value that ends. The bucket is counted so that a row landing in it is never mistaken for a tested one.
//
// **A column-zero field is never quietly absorbed.** YAML rejects a document whose flow collection is still open over
// such a line -- `model: [` above `name: taken` is an error, not a collection holding a `name` entry -- so bucket 2 is
// empty in practice and the scanner's "carries on" is, in every measured case, a refusal to read a file no host loads.
// That is worth stating, because it bounds what the span rule can protect: it keeps the sync from granting out of an
// unloadable source, and it is not a disagreement with YAML about what a field is.
test('the scanner says a value ends exactly where YAML stops carrying it past the line below', () => {
  const wrong = [];
  let ended = 0;
  let carried = 0;
  let unloadable = 0;
  for (const value of spanValues()) {
    const lines = Array.isArray(value) ? value : [value];
    const [rest, ...own] = lines;
    const said = unterminatedValue(rest.replace(/^[^:]*:[ \t]*/u, ''), own.map((text, index) => ({ text, index })));
    const base = `description: Reviews a change.\n${lines.join('\n')}\n`;
    const field = read(`${base}name: taken\n`);
    if (field?.name === 'taken') {
      ended += 1;
      if (said) wrong.push(`${JSON.stringify(lines)}: the scanner carries it on, YAML ends it before \`name\``);
    } else if (read(base) !== null) {
      carried += 1;
      if (!said) wrong.push(`${JSON.stringify(lines)}: the scanner ends it, YAML keeps the field from standing`);
    } else unloadable += 1;
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} values the scanner and YAML frame differently`);
  assert.ok(ended > 40, `only ${ended} values were framed as ending, so that direction went untested`);
  assert.ok(unloadable > 10, `only ${unloadable} values made the file one no host reads, so that bucket went untested`);
  assert.equal(carried, 0, 'a column-zero field was absorbed rather than refused: the header`s bucket 2 is no longer empty');
});

// Bucket 3 above counts the documents no loader reads and requires nothing of the scanner on them, which left the
// **fail-open** direction unasserted: a value that leaves a collection or a quote open and is read as ending lets the
// sync install rules from the fields below it, on a source the span check exists to refuse. A block sequence marker
// hid exactly that, because reading the marker as a scalar closed the open position before its item was scanned.
// So each opener is placed at every position a value can start -- the key's own line, a list item, a nested key, one
// of each nested a level deeper -- and the scanner must say every one of them carries on. The oracle is the table,
// not a count over the text: a bracket inside a plain scalar is balanced by nothing and opens nothing, so counting
// would demand a refusal where YAML reads a scalar.
test('the scanner says a value that leaves a collection or a quote open carries on, wherever it opens', () => {
  const openers = ['[', '{', '[a,', '{a:', '"', "'", '[a, {', '["a",', '&x [', '!!str [', '[ ', '{ '];
  const places = [
    (open) => [`notes: ${open}`],
    (open) => ['notes:', `  ${open}`],
    (open) => ['notes:', `- ${open}`],
    (open) => ['notes:', `  - ${open}`],
    (open) => ['notes:', `  item: ${open}`],
    (open) => ['notes:', '  - first', `  - ${open}`],
    (open) => ['notes:', '  item: one', `  other: ${open}`],
    (open) => [`notes: ${open}`, '  more'],
    (open) => ['notes:', `  - ${open}`, 'tools: Read'],
  ];
  const missed = [];
  for (const open of openers) {
    for (const place of places) {
      const [rest, ...own] = place(open);
      const inline = rest.replace(/^notes:[ \t]*/u, '');
      if (!unterminatedValue(inline, own.map((text, index) => ({ text, index })))) missed.push(place(open).join(' / '));
    }
  }
  assert.deepEqual(missed, [], 'the scanner read an open value as one that ends, so a source could install rules from the fields below it');
  // And the same openers closed on a later line of the span end there, so the rule is not simply "refuse everything".
  for (const [open, close] of [['[', '  a]'], ['{', '  a}'], ['"', '  a"'], ["'", "  a'"], ['[a,', '  b]']]) {
    const own = [{ text: close, index: 0 }];
    assert.equal(unterminatedValue(open, own), false, `${open} closed by ${close}`);
  }
});

// What the YAML reader makes of a block: its fields, or null where it refuses the document.
function read(block) {
  try {
    return projectMeta(block) ?? {};
  } catch {
    return null;
  }
}


// Values whose framing is in question: what opens on the key's own line, and what opens on a line below it.
function* spanValues() {
  const openers = ['[', '{', '"', "'", '[a,', '{a:', '&x [', '!!str [', '[a, {', '["a",'];
  const closers = ['', ']', '}', '"', "'", 'a]', 'a}', '"]', '}]', ']}'];
  for (const open of openers) {
    for (const close of closers) {
      yield `model: ${open}${close}`;
      yield [`model: ${open}`, `  ${close}`];
      yield ['model:', `  ${open}${close}`];
      yield ['model:', `  one: ${open}${close}`];
    }
  }
  for (const value of ['sonnet', "Reviewer's notes", 'Review tasks [draft', 'a } b', '[a, a"b]', '{"p":"Try #help"}',
    '{"p":"a"}', 'a # [c', '[a] # c', '"a" # c', '|', '>', '|2', 'null', '[]', '{}', '[a, "b"]', '{a: [b]}']) {
    yield `model: ${value}`;
    yield [`model: ${value}`, '  more'];
  }
  for (const body of ['  [a', '  {a', '  "a', '  - [b', '  a: [b', '  text']) {
    yield ['notes: |', body];
    yield ['notes: >-', body];
    yield ['notes:', body];
  }
}

test('the plugin reads documents the exporter`s YAML reader refuses, and they differ only in ignored values', () => {
  const onlyHere = [];
  for (const [block, shown] of corpus()) {
    if (builtInReads(block) !== null && yamlReads(block) === null) onlyHere.push(shown);
  }
  assert.ok(onlyHere.length > 20, `only ${onlyHere.length} documents were read here and refused there`);
  const mapped = onlyHere.filter((shown) => MAPPED_KEYS.some((key) => shown.startsWith(`${key}:`)));
  assert.deepEqual(mapped, [], 'a key the mapping reads is accepted here and refused there: that is the drift this suite holds');
});
