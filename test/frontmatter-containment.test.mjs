// Directional containment between the two readers of a project's agent definition, over a corpus **generated** from
// YAML's own constructs rather than from shapes anyone thought of.
//
// The plugin reads frontmatter with Node built-ins alone (lib/frontmatter.mjs), because it runs from the installed
// plugin with no `npm ci`; the checkout exporter reads it with a YAML library (scripts/opencode-specialist-source.mjs
// projectMeta, imported here rather than copied, so this holds that reader and not a replica of it). The host loads
// the file as YAML too, so the property is:
//
//   1. where the built-in reader accepts the value of a key it does not read, the YAML reader accepts the document;
//   2. where it refuses one the YAML reader accepts, that refusal is one of the forms listed in INTENDED below.
//
// Both directions are faults, and the second is the worse of the two: a source this reader refuses retires the
// definition an earlier sync generated from it (docs/project-folder.md), so a false refusal takes a role a project had
// working, while a false acceptance leaves a file the host declines to load. `model: sonnet # fallback: haiku`,
// a form every reader of these files accepts, was refused that way.
//
// **Why generated and not listed.** A hand-chosen corpus proves the corpus. An earlier pass over 86 shapes chosen by
// hand reported containment "measured rather than argued" and had simply left out the diverging constructs: a comment
// holding a colon, adjacent quoted scalars, an unresolved alias, implicitly keyed duplicates, a colon before a tab,
// and every continuation line below a value. It also asked the wrong oracle -- the YAML parser alone, which accepts an
// alias the exporter's `toJS` then rejects. The tables below are constructs of the grammar, crossed with each other:
// each resolution class of scalar, each separator, each suffix, each block scalar header, each continuation shape.
// It is still bounded, and the bound is stated: one line of frontmatter with at most two levels of flow nesting, and
// nested blocks below a key, which the built-in reader does not read, only as the continuation shapes below.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { definitionFields } from '../plugins/aidrian/lib/frontmatter.mjs';
import { projectMeta } from '../scripts/opencode-specialist-source.mjs';

const NEEDED = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];

// One scalar per class YAML's core schema resolves to, plus the forms that decide how a scalar ends: a quote inside a
// plain one, a comment inside one, a colon inside one, an anchor, a tag, an alias.
const ATOMS = ['a', '"a"', "'a'", '"a b"', '"a:b"', '1', '1.0', '0x1', 'true', 'True', 'null', '~', 'yes', '"yes"',
  '"true"', '"1"', 'a:b', 'a b', 'a"b', "a'b", 'a#b', '2020-01-01', '*x', '&x a', '!!str a', ''];
const SEPARATORS = [', ', ',', ' ', ''];
const PAIRS = [': ', ':\t', ':', ': \t'];
const SUFFIXES = ['', ' #c', ' # c: d', '#c', ' x', ' "q"', ',', '\t'];
const HEADERS = ['|', '|-', '|+', '>', '>-', '|2', '|2-', '|-2', '|+2', '|0', '|x', '|10', '| #c', '|#c'];
// What may stand below the key, including the shapes that are no continuation of the value at all.
const CONTINUATIONS = [[], ['  b'], [' b'], ['    b'], ['  b: c'], ['  - x'], ['', '  b'], ['  #c'], ['  "b"'],
  ['  b', '   c'], ['  |'], ['  *x'], ['  a: *x'], ['  - *x']];

// Every value one line of frontmatter can carry, from those tables.
function* values() {
  for (const atom of ATOMS) for (const suffix of SUFFIXES) yield `${atom}${suffix}`;
  // The same scalars with a key separator between them, where no collection encloses it: `a: b` opens a nested mapping
  // in a place YAML allows none, and a tab after the colon opens it as surely as a space does.
  for (const a of ATOMS) for (const pair of PAIRS) for (const b of ATOMS) yield `${a}${pair}${b}`;
  yield* HEADERS;
  for (const open of ['[', '{']) {
    for (const close of [']', '}']) {
      for (const a of ATOMS) for (const separator of SEPARATORS) for (const b of ATOMS) yield `${open}${a}${separator}${b}${close}`;
    }
  }
  for (const a of ATOMS) {
    for (const pair of PAIRS) {
      for (const b of ATOMS) {
        yield `{${a}${pair}${b}}`;
        yield `{${a}${pair}${b}, ${a}${pair}c}`;
        yield `[${a}${pair}${b}]`;
        yield `{x: {${a}${pair}${b}}}`;
        yield `[[${a}${pair}${b}]]`;
        yield `{x: [${a}${pair}${b}]`;
      }
    }
  }
}

// How a value ends decides what a line below it means, and that is a property of the value's class, not of its text:
// the continuations are crossed with one value of each class instead of with all of them, which is what keeps this
// test inside its [budget](../docs/test-processes.md).
const CLASSES = ['a', 'a #c', '"a"', '"a" #c', "'a'", '[a]', '[a, b]', '{a: 1}', '{a: 1, b: 2}', '|', '|2', '|-', '>',
  '*x', '&x a', '', '#c', ' #c', '1', 'a:b', '[a', '|x'];

// What each reader makes of one frontmatter block: whether it accepts it.
const builtInReads = (block) => definitionFields(`---\n${block}---\n\nBody.\n`, { needed: NEEDED }).problem ?? null;
const yamlReads = (block) => {
  try {
    projectMeta(block);
    return true;
  } catch {
    return false;
  }
};

// The refusals this reader keeps though YAML reads them, each because it resolves nothing: an anchor, a tag or an alias
// names a node declared somewhere this reader never looked. The first two have been refused as a whole value since
// before this table existed, and are held by a fixture of their own; the third is the same rule inside a collection,
// which keeps `[*a]`, an alias the exporter rejects, out. An anchor or a tag **inside** a collection is read, and so is
// one in front of a flow-map key, whose scalar YAML still resolves.
const INTENDED = [
  /^a value starting with "[&!]", a tag, an anchor, an alias or a reserved indicator/u,
  /^an alias or a reserved indicator inside a flow collection/u,
];

test('no value the built-in reader accepts is one the exporter`s YAML reader rejects', () => {
  const accepted = [];
  const broken = [];
  for (const [block, shown] of corpus()) {
    const refusal = builtInReads(block);
    if (refusal) continue;
    accepted.push(shown);
    if (!yamlReads(block)) broken.push(shown);
  }
  assert.deepEqual(broken.slice(0, 20), [], `${broken.length} values this reader accepts and the exporter rejects`);
  // A floor against a corpus that stopped generating anything readable at all.
  assert.ok(accepted.length > 2_000, `only ${accepted.length} of the corpus was accepted`);
});

test('every value the built-in reader refuses and the exporter reads is one of the forms it never resolves', () => {
  const unexpected = new Map();
  let refused = 0;
  for (const [block, shown] of corpus()) {
    const refusal = builtInReads(block);
    if (!refusal || !yamlReads(block)) continue;
    refused += 1;
    const reason = refusal.replace(/^`[^`]*` \(line \d+\): /u, '');
    if (!INTENDED.some((intended) => intended.test(reason))) unexpected.set(reason, shown);
  }
  assert.deepEqual([...unexpected], [], 'a false refusal: this reader refuses a definition every reader of these files accepts');
  assert.ok(refused > 20, `only ${refused} refusals met the exporter's acceptance, so the second direction went untested`);
});

// Each generated block, with the lines it was built from for a failure to name.
function* corpus() {
  const seen = new Set();
  for (const value of values()) {
    for (const own of value === undefined ? [] : [[]]) yield* one(value, own, seen);
  }
  for (const value of CLASSES) {
    for (const own of CONTINUATIONS) yield* one(value, own, seen);
  }
}

function* one(value, own, seen) {
  const lines = [`model: ${value}`, ...own];
  const key = lines.join('\n');
  if (seen.has(key)) return;
  seen.add(key);
  yield [`name: local-reviewer\ndescription: Reviews a change.\n${key}\n`, key];
}
