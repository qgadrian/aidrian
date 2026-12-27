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
  // Every key the mapping does read, in every shape its value can take.
  for (const key of ['tools', 'disallowedTools', 'skills', 'description', 'name', 'permissionMode']) {
    for (const value of VALUES) {
      yield* one([`${key}: ${value}`], seen);
      yield* one([`${key}: ${value}`, 'model: sonnet # a note'], seen);
    }
    for (const list of LISTS) yield* one([`${key}:`, ...list], seen);
  }
  for (const value of VALUES) yield* one([`tools: ${value}`, 'disallowedTools: [Edit]', 'skills: [knowledge]'], seen);
}

function* one(lines, seen) {
  const key = lines.join('\n');
  if (seen.has(key)) return;
  seen.add(key);
  yield [`name: local-reviewer\ndescription: Reviews a change.\n${key}\n`, key];
}

// What each reader makes of one block: its fields and the names it ignored, or null where it refuses.
function builtInReads(block) {
  const { fields, ignored, problem } = definitionFields(`---\n${block}---\n\nBody.\n`, { needed: MAPPED_KEYS });
  return problem ? null : { fields, ignored: [...ignored].sort() };
}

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
