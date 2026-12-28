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
// **Three questions, kept apart.** Whether this reader can *frame* the document at all -- whether the block it would
// hand a parser is the block a host would hand its own (`lenientFence`) -- is asked first, and a fence only a wider
// reader frames is a failed read and never an answer about what the file holds. Whether the document is *sound* --
// whether a loader resolves the whole of it, and nothing in it -- is asked of the whole document, before and
// independently of what any caller asked for; which keys
// reach a caller as fields and which are recorded by name alone is *mapping policy*, and decides output only. Tying
// the first to the second is the defect this module has now been fixed for twice: the first attempt tied soundness to
// a byte range inside one mapped pair, and the second to *which keys the mapping reads*, so a dangling alias, a
// doubled key or a collection key under a key the mapping ignores left `tools: [Read]` standing and wrote an OpenCode
// `read` rule out of a document the checkout exporter -- and every host's own loader -- refuses. Soundness therefore
// never asks where a fault sits or whose key it is, and a caller that needs nothing of a document still gets no field
// from an unsound one.
import { frontmatterBlock, lenientFence } from './frontmatter.mjs';
import { LineCounter, isAlias, isMap, isScalar, parseDocument, sameKey, visit } from './yaml.mjs';

// The fields of an agent definition's frontmatter: { fields, ignored, problem }. `needed` names the keys the caller
// reads; every other key is recorded in `ignored` by **name alone**, and no mapping policy is applied to its value,
// which is what lets a definition carrying a nested block such as `mcpServers:` still be read for the keys that
// matter. That value is still held to being *sound*, because soundness is a fact about the document (`soundness`).
// A needed key's value is a string scalar, however it is written, or a list of them; `tools: Read, Write` is the one
// string it reads as, and the caller splits it. `problem`, one line naming the key and the line where that is known,
// is the whole file's refusal: no caller receives a field from a file that has one.
// A text with no frontmatter block has no fields and no problem; one holding a fence this reader could not frame while
// a wider reader still would (`lenientFence`) is a file this reader could not frame, which is a different answer and
// says so, because what that file grants is then unknown rather than nothing.
export function definitionFields(text, { needed = [] } = {}) {
  const whole = String(text);
  const block = frontmatterBlock(whole);
  if (block === null) return { fields: {}, ignored: [], problem: lenientFence(whole) };
  const counter = new LineCounter();
  // `uniqueKeys` is off because this reader has its own words for a doubled key and applies them **at every depth**
  // (`soundness` below), where the parser's own option reports only the message; what it compares by is still the
  // parser's own comparator and not a second rule (`sameKey`). `merge` is off because a `<<` key is a key like any
  // other here, so the mapping records it by name instead of expanding it over the document. Nothing sets `logLevel`:
  // `lib/yaml.mjs` holds it at `'error'` for every read, so neither resolving this document nor converting it can
  // print any of it (R2-8), and the warnings this reader refuses on are read off `document.warnings` either way.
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

  // **Soundness first, and for the whole document.** Nothing below this line asks whether a fault sits on a key the
  // mapping reads: an unsound document hands no field to anybody, whatever the caller asked for.
  const unsound = soundness(document, lineOf);
  if (unsound) return { fields: {}, ignored: [], problem: unsound };

  const fields = {};
  const ignored = [];
  for (const pair of document.contents.items) {
    // A root key that is no string is a line this mapping cannot name a field by, where a nested one may be any
    // scalar: `soundness` has already held every key in the document to being a scalar at all.
    if (typeof pair.key.value !== 'string') {
      return { fields, ignored, problem: `line ${lineOf(pair.key.range[0])}: this reader cannot read a frontmatter line that is no "key: value"` };
    }
    const key = pair.key.value;
    if (!needed.includes(key)) {
      ignored.push(key);
      continue;
    }
    const read = valueOf(pair.value, document);
    if (read.problem) return { fields, ignored, problem: `\`${key}\` (line ${lineOf(pair.value?.range?.[0] ?? pair.key.range[0])}): ${read.problem}` };
    fields[key] = read.value;
  }
  return { fields, ignored, problem: null };
}

// Whether a loader would refuse this document, as the one line that says so, or null -- **asked of the document and
// never of a key**. Each of the four faults below is one the checkout exporter refuses the same bytes for, and one
// every host's own loader refuses too, so a document carrying one defines no role at all: reading a field out of it
// and writing that field into a role's permissions grants what no loader ever granted.
//
//   a parse warning   the parser resolved something it could not vouch for and fell back to a plainer value, as
//                     `tools: !typo [Read]` falls back to a plain list; **wherever in the document it sits**, since
//                     an alias may carry an anchor's unresolved tag into a pair that looks clean, and a tag on the
//                     root mapping stands above every pair there is.
//   a dangling alias  `*absent` names an anchor the document does not define, at any depth.
//   a doubled key     at any depth: the parser's own `uniqueKeys` is off so that these words are used at every one.
//   a collection key  a key that is no scalar, which the exporter refuses by the same visit.
//
// The line named is the **fault's own**, never the key the mapping was about to read: that key is innocent, and a
// refusal reading "`name` (line 3): unresolved tag" sent a person to the wrong line of their own file.
function soundness(document, lineOf) {
  const [warned] = document.warnings;
  if (warned) return `line ${lineOf(warned.pos[0])}: ${sentence(warned.message)}`;
  let problem = null;
  const refuse = (line) => { problem ??= line; };
  visit(document, {
    Alias(_key, node) {
      if (node.resolve(document) === undefined) refuse(`line ${lineOf(node.range?.[0] ?? 0)}: unresolved alias *${node.source}`);
    },
    Map(_key, node) {
      // One key already written at this depth per **resolved value**, looked up rather than scanned (R3-12). What
      // decides a doubled key is still `sameKey` (lib/yaml.mjs), which **is** the parser's own `uniqueKeys`
      // comparator, so that this reader and the exporter cannot differ on which pair of keys is one key written twice:
      // a `Set` of values stood here once and was a second rule, equating `NaN` with itself where the parser's `===`
      // does not, so `{.nan: a, .nan: b}` was a doubled key here -- which retires an installed role -- and two keys to
      // the parser the exporter and every host read with (R2-9).
      //
      // **Why one representative per value is the whole answer.** A `Map` groups by SameValueZero, which differs from
      // the `===` inside `sameKey` for `NaN` alone, so every key in one bucket has a `===`-equal value to every other
      // and `sameKey` gives them all the same verdict: asking the first of them is asking all of them. The fix that
      // stood here asked `seen.some(sameKey)` instead, which is a scan of every preceding key of the mapping for every
      // distinct key in it, at every depth and under keys the mapping ignores. One read of a valid 102,859-byte
      // definition carrying 5,000 distinct nested keys cost 12,497,506 scanned elements and 105-130 ms, against
      // 0.8-1.1 ms for the reader before this branch and 31-43 ms for the lookup here, on an 11-core machine at a
      // 1-minute load average of 14; the same three readers at load 30-47 took 351-1,240, 0.8-2.1 and 62-316 ms, so
      // read each figure against the others of its own run and not as a machine's absolute speed. A sync reads up to
      // 1 MiB of definitions and reads the installed ones again for identity.
      //
      // A `NaN` key therefore keeps its first bucket entry, costs one `sameKey` call that says "not the same", and is
      // never refused -- the R2-9 behaviour, now at one comparison a key rather than one a predecessor.
      const seen = new Map();
      for (const pair of node.items) {
        if (!isScalar(pair.key)) {
          refuse(`line ${lineOf(pair.key?.range?.[0] ?? node.range?.[0] ?? 0)}: this reader cannot read a frontmatter line that is no "key: value"`);
          continue;
        }
        const value = pair.key.value;
        if (!seen.has(value)) seen.set(value, pair.key);
        else if (sameKey(seen.get(value), pair.key)) refuse(`\`${pair.key.value}\` (line ${lineOf(pair.key.range[0])}): the key appears twice`);
      }
    },
  });
  if (problem) return problem;
  // The backstop: whatever else resolving the whole document raises, such as an alias count that indicates a resource
  // exhaustion attack, said in the parser's own words at the document's own line.
  try {
    document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    return `line ${lineOf(document.contents.range?.[0] ?? 0)}: ${sentence(String(error.message))}`;
  }
  return null;
}

// What a needed key's value is, or why the mapping will not carry it. The shapes it carries are a string and a list of
// strings, which is every shape a role's fields take: a description, a name, a mode, and the tool and skill lists.
//
// **The value is resolved the way a loader resolves it**, by the parser's own `toJS`, so an anchor, an alias, a tag, a
// folded or literal block and a quoted scalar are each the value the host reads from them and none of them is a form
// this reader "does not read". What a loader refuses while resolving it has already refused above, for the document as
// a whole; the catch here is what remains of that, kept so that no resolution of a value reaches a caller unguarded.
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
// This is a different question from the fields above and is asked separately, **because the host asks it separately**.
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
//
// So identity is read here and not from `definitionFields`: that reader refuses a whole document for a fault anywhere
// in it (`soundness`), which is right for a *field* that would become a permission, and wrong for the one question of
// which role the host loads the file under -- a document it refuses is one the host may still recover and load.
export function claimedRole(text) {
  const whole = String(text);
  const block = frontmatterBlock(whole);
  // **A fence this reader will not frame fails closed.** The reader a host reads these folders with frames shapes this
  // one refuses -- a trailing space after the opening `---`, a leading byte-order mark, a `---x` closing fence, a
  // block with no closing fence whose lines are all YAML -- and loads the file under a `name` found inside them
  // (lenientFence, measured). Reporting those as "no block here" let the sync write a second definition for a role the
  // host already loads, whose merged table ends in the hand-written rule. So such a text is `framed` with the framing
  // that failed as its `problem`, which holds the role back. Only a text no reader frames -- no fence at all, or four
  // dashes on line 1 -- claims nothing and holds nothing back.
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
