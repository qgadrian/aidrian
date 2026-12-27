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

import { definitionFields } from '../plugins/aidrian/lib/frontmatter.mjs';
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
test('the plugin reads documents the exporter`s YAML reader refuses, and they differ only in ignored values', () => {
  const onlyHere = [];
  for (const [block, shown] of corpus()) {
    if (builtInReads(block) !== null && yamlReads(block) === null) onlyHere.push(shown);
  }
  assert.ok(onlyHere.length > 20, `only ${onlyHere.length} documents were read here and refused there`);
  const mapped = onlyHere.filter((shown) => MAPPED_KEYS.some((key) => shown.startsWith(`${key}:`)));
  assert.deepEqual(mapped, [], 'a key the mapping reads is accepted here and refused there: that is the drift this suite holds');
});
