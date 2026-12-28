// The fields of an agent definition's frontmatter, read by the YAML parser the plugin carries (lib/yaml.mjs).
//
// **Why this is a parser and no longer a scanner.** What stood here read YAML by hand, because the plugin runs from an
// installed checkout with no `node_modules`. Nine review rounds found the same three defects in it: a shape a real
// loader reads was refused, which on this command deletes an installed role, or a value left open was read as closed,
// which let a source grant permissions from lines that are no fields at all. Each fix was correct and each exposed the
// next adjacent case, because a hand-rolled reader is only ever as right as the shapes someone thought to try. The
// parser answers the question the scanner was approximating -- where does this value end, and what is it -- by being
// the thing that defines the answer, and it is the same parser the checkout exporter reads with, so the two agree by
// construction rather than by a corpus comparison.
//
// What this module decides is therefore **mapping policy alone**, never syntax: which keys the sync reads, and which
// shapes of a read value it will carry into a role's permissions. Every refusal below is one of those policies.
import { frontmatterBlock, lenientFence } from './frontmatter.mjs';
import { LineCounter, isMap, isScalar, parseDocument } from './yaml.mjs';

// The fields of an agent definition's frontmatter: { fields, ignored, problem }. `needed` names the keys the caller
// reads; every other key is recorded in `ignored` by **name alone** and its value is never read or judged, which is
// what lets a definition carrying a nested block such as `mcpServers:` still be read for the keys that matter.
// A needed key's value is a string scalar, however it is written, or a list of them; `tools: Read, Write` is the one
// string it reads as, and the caller splits it. `problem`, one line naming the key and the line where that is known,
// is the whole file's refusal: no caller receives a field from a file that has one.
// A text with no frontmatter block has no fields and no problem; one holding a fence this reader could not frame while
// a wider reader still would (lenientFence) is a file this reader could not frame, which is a different answer and
// says so, because what that file grants is then unknown rather than nothing.
export function definitionFields(text, { needed = [] } = {}) {
  const whole = String(text);
  const block = frontmatterBlock(whole);
  if (block === null) return { fields: {}, ignored: [], problem: lenientFence(whole) };
  const counter = new LineCounter();
  // `uniqueKeys` is off because this reader has its own words for a doubled key, and `merge` because a `<<` key is a
  // key like any other here: the mapping never reads one, so it is recorded by name and its value left alone.
  const document = parseDocument(block, { lineCounter: counter, merge: false, prettyErrors: false, uniqueKeys: false, version: '1.2' });
  // Where a line of the block falls in the file: line 1 of the file is the opening `---`.
  const lineOf = (offset) => counter.linePos(offset).line + 1;
  if (document.errors.length) {
    const [error] = document.errors;
    return { fields: {}, ignored: [], problem: `line ${lineOf(error.pos[0])}: ${sentence(error.message)}` };
  }
  // A block holding nothing but comments is a block with no fields, which is read and judged like any other. A second
  // document inside the block, opened by a `...` or a `---`, is a parser error above and never reaches here.
  if (document.contents === null) return { fields: {}, ignored: [], problem: null };
  if (!isMap(document.contents)) {
    return { fields: {}, ignored: [], problem: `line ${lineOf(document.contents.range?.[0] ?? 0)}: this reader cannot read a frontmatter line that is no "key: value"` };
  }

  const fields = {};
  const ignored = [];
  const seen = new Set();
  const warnings = document.warnings;
  // **A warning above every pair is a warning on the root mapping, and refuses the whole document.** The per-pair
  // check below asks whether a warning sits inside one pair's span, and a tag on the root mapping sits **above the
  // first key**: measured, `!typo` on its own line before `name:` warns at offset 0 while the first key starts at 6,
  // so no pair's span held it, nothing was refused, and `tools: [Read]` was carried into a role out of a document the
  // checkout exporter rejects outright. A root tag decorates every value under it, the needed ones included, so there
  // is no narrower answer to give: the fault is the document's and the line named is the fault's own. This stays
  // narrower than refusing every warning -- one inside an **ignored** key's value is still left alone, since nothing
  // of that value reaches a role, which is this reader's one documented difference from the exporter.
  const inAPair = ({ pos }) => document.contents.items.some((pair) => pair.key?.range
    && pos[0] >= pair.key.range[0] && pos[0] < (pair.value?.range?.[2] ?? pair.key.range[2]));
  const above = warnings.find((warning) => !inAPair(warning));
  if (above) return { fields: {}, ignored: [], problem: `line ${lineOf(above.pos[0])}: ${sentence(above.message)}` };
  for (const pair of document.contents.items) {
    const at = lineOf(pair.key?.range?.[0] ?? 0);
    if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
      return { fields, ignored, problem: `line ${at}: this reader cannot read a frontmatter line that is no "key: value"` };
    }
    const key = pair.key.value;
    if (seen.has(key)) return { fields, ignored, problem: `\`${key}\` (line ${at}): the key appears twice` };
    seen.add(key);
    if (!needed.includes(key)) {
      ignored.push(key);
      continue;
    }
    // **A warning on a value the mapping reads refuses it**, because the parser warns where it resolved something it
    // could not vouch for and then fell back: `tools: !typo [Read]` warns about an unresolved tag and yields a plain
    // list, which this command would have turned into an OpenCode `read` rule while the exporter refused the source --
    // a grant produced from a document no other reader accepts. A warning inside an **ignored** value is still left
    // alone, since nothing of that value reaches a role.
    // The span asked about is the **pair's**, from its key to the end of its value, because a warning sits on the
    // token it is about: an unresolved tag warns at the tag, which stands between the key and the value it decorates.
    const from = pair.key.range[0];
    const to = pair.value?.range?.[2] ?? pair.key.range[2];
    const warned = warnings.find(({ pos }) => pos[0] >= from && pos[0] < to);
    if (warned) return { fields, ignored, problem: `\`${key}\` (line ${lineOf(warned.pos[0])}): ${sentence(warned.message)}` };
    const read = valueOf(pair.value, document);
    if (read.problem) return { fields, ignored, problem: `\`${key}\` (line ${lineOf(pair.value?.range?.[0] ?? pair.key.range[0])}): ${read.problem}` };
    fields[key] = read.value;
  }
  return { fields, ignored, problem: null };
}

// What a needed key's value is, or why the mapping will not carry it. The shapes it carries are a string and a list of
// strings, which is every shape a role's fields take: a description, a name, a mode, and the tool and skill lists.
//
// **The value is resolved the way a loader resolves it**, by the parser's own `toJS`, so an anchor, an alias, a tag, a
// folded or literal block and a quoted scalar are each the value the host reads from them and none of them is a form
// this reader "does not read". What a loader refuses while resolving -- an alias to an anchor that is not there, a tag
// it cannot apply -- it refuses here too, in the parser's own words, because this is the same call it makes.
function valueOf(node, document) {
  let value;
  try {
    value = node === null || node === undefined ? null : node.toJS(document, { maxAliasCount: 100 });
  } catch (error) {
    return { problem: sentence(String(error.message)) };
  }
  // **Every spelling of nothing is one value**, handed on as `''` for the mapping to refuse by name exactly as it
  // refuses the `null` the exporter's reader hands it: `tools:`, `tools: # cleared`, `tools: null`, `tools: ~` and
  // `tools: ""` all leave the key without a value, and clearing a tool list revokes a grant whichever way it is
  // written, so none of them may preserve what another takes away. `[]` says "no tools at all" in both readers, and
  // leaving the key out says "whatever the host gives me".
  if (value === null || value === undefined || value === '') return { value: '' };
  if (typeof value === 'string') return { value };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === null || item === undefined || item === '') return { problem: 'an empty item in a list of scalars' };
      if (typeof item !== 'string') return { problem: `a list item that reads as ${named(item)} rather than text; quote it` };
    }
    return { value };
  }
  // A scalar YAML reads as something other than text is a source saying something it did not mean: a description that
  // is a date, or a tool list that is a number, carries no field this mapping can put in a role.
  if (typeof value === 'object') return { problem: 'a needed key cannot carry a nested map; it takes a scalar or a list of scalars' };
  return { problem: `it reads as ${named(value)} rather than text; quote it` };
}

// What a value that is not text reads as, in the words the refusal uses.
const named = (value) => {
  if (typeof value === 'boolean') return 'a boolean';
  if (typeof value === 'number') return 'a number';
  if (value instanceof Date) return 'a date';
  if (value && typeof value === 'object') return 'a collection';
  return 'null, a boolean, a number, or a date';
};

// **The role ID a host would give this definition, or null for its file name**, with a `problem` only where the
// document could not be parsed at all: { claimed, framed, problem }. `framed` says the document reached a parser --
// this reader's, or a wider one that frames what this one will not -- and so is the field that decides whether an
// unreadable definition holds back every role that is not installed yet (agent-registration.mjs, claimedId).
//
// This is a different question from the fields above and is asked separately, because the host asks it separately.
// Read on 2026-12-28 from the installed OpenCode 2.6.7 with `opencode debug agents`, over a `theirs.md` holding each
// shape, never from a source listing:
//
//   - the ID is the frontmatter `name` where it holds a **string**, and the file's stem otherwise, so `name: 42` and a
//     document with no mapping at all both load under the stem;
//   - **`id` is not an identity field for an agent definition**: `id: reviewer` in `theirs.md` loads as `theirs`.
//     Reading it as one made this command stop a whole project for a collision the host does not have;
//   - a value problem on another key costs the name nothing: `name: reviewer` beside `id: 42` loads as `reviewer`,
//     while a reader that discarded every field on the first value error threw the name away and wrote `reviewer.md`
//     as a second file for the role the host already loads.
export function claimedRole(text) {
  const whole = String(text);
  const block = frontmatterBlock(whole);
  // **A fence this reader will not frame fails closed.** The reader a host reads these folders with frames shapes this
  // one refuses -- a trailing space after the opening `---`, a leading byte-order mark, a `---x` closing fence, a
  // block with no closing fence whose lines are all YAML -- and loads the file under a `name` found inside them
  // (lenientFence, measured). Reporting those as "no block here" let the sync write a second definition for a role the
  // host already loads, so such a text is `framed` with the framing that failed as its `problem`, which holds the role
  // back. Only a text no reader frames -- no fence at all, or four dashes on line 1 -- claims nothing and holds
  // nothing back.
  if (block === null) {
    const unframed = lenientFence(whole);
    return { claimed: null, framed: Boolean(unframed), problem: unframed };
  }
  const counter = new LineCounter();
  const document = parseDocument(block, { lineCounter: counter, merge: false, prettyErrors: false, uniqueKeys: false, version: '1.2' });
  if (document.errors.length) {
    const [error] = document.errors;
    return { claimed: null, framed: true, problem: `line ${counter.linePos(error.pos[0]).line + 1}: ${sentence(error.message)}` };
  }
  if (!isMap(document.contents)) return { claimed: null, framed: true, problem: null };
  for (const pair of document.contents.items) {
    if (!isScalar(pair.key) || pair.key.value !== 'name') continue;
    // Resolved the way the host resolves it, so an alias to an anchor above it claims the role it resolves to rather
    // than reading as no claim at all; a value that cannot be resolved claims nothing, as a non-string name does.
    let value = null;
    try {
      value = pair.value === null || pair.value === undefined ? null : pair.value.toJS(document, { maxAliasCount: 100 });
    } catch {
      value = null;
    }
    return { claimed: typeof value === 'string' && value !== '' ? value : null, framed: true, problem: null };
  }
  return { claimed: null, framed: true, problem: null };
}

// The parser's own message, as a line of this reader's report: its first letter lowered, since it follows a colon here,
// and its trailing full stop dropped. The text is the parser's, because it names the construct it refused better than
// a translation of it would, and because a reader that rewrites a parser's errors drifts from what the parser does.
const sentence = (message) => message.replace(/^[A-Z](?=[a-z])/u, (first) => first.toLowerCase()).replace(/\.$/u, '');
