// Reading a Markdown file's YAML frontmatter with Node built-ins alone: `plugins/aidrian/lib/` runs from the installed
// plugin, with no `npm ci`, so no YAML package is available to it (docs/working-agreement.md).
//   frontmatter(text)        the top-level `key: value` lines, as the skill and agent lint reads them
//   decodeScalar(raw)        one scalar as a strict loader reads it: { value } or { problem }
//   definitionFields(text)   the fields of an agent definition: scalars and scalar lists, with every form this reader
//                            cannot read safely refused by name and line, never guessed at
// A read that fails says which read failed: `problem` names the key and the line, and no caller receives a value.

// The top-level `key: value` lines of a YAML frontmatter block, or null without one. `descriptionContinues` is true when
// an indented line follows `description:`, which YAML folds into the value.
export function frontmatter(text) {
  const block = blockOf(text);
  if (block === null) return null;
  const meta = { descriptionContinues: false };
  let key = null;
  for (const line of block.split(/\r?\n/)) {
    const field = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (field) {
      key = field[1];
      meta[key] = field[2].trim();
    } else if (key === 'description' && line.trim() !== '' && !line.startsWith('#')) {
      meta.descriptionContinues = true;
    }
  }
  return meta;
}

// A YAML scalar as a strict loader reads it: { value } or { problem }. Plain, double-quoted, or single-quoted only.
export function decodeScalar(raw) {
  if (raw.startsWith('"')) {
    if (raw.length < 2 || !raw.endsWith('"')) return { problem: 'unterminated double-quoted string' };
    try {
      return { value: JSON.parse(raw) };
    } catch {
      return { problem: 'an escape this check cannot read; use a plain string' };
    }
  }
  if (raw.startsWith("'")) {
    if (raw.length < 2 || !raw.endsWith("'")) return { problem: 'unterminated single-quoted string' };
    const inner = raw.slice(1, -1);
    if (/(^|[^'])'([^']|$)/.test(inner)) return { problem: "a lone ' inside single quotes; write it as ''" };
    return { value: inner.replace(/''/g, "'") };
  }
  if (/^[,[\]{}#&*!|>%@`]/.test(raw) || /^[-?:](\s|$)/.test(raw)) return { problem: `a plain string cannot start with "${raw[0]}"; quote it` };
  if (raw.includes(': ') || raw.endsWith(':')) return { problem: 'a plain string cannot hold ": " or end with ":"; quote it or use " — "' };
  if (raw.includes(' #')) return { problem: 'a plain string cannot hold " #", which starts a comment; quote it' };
  if (/^(~|null|true|false|yes|no|on|off|[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?|[-+]?\.inf|\.nan|0o[0-7]+|0x[0-9a-f]+|\d{4}-\d\d?-\d\d?([Tt ].*)?)$/i.test(raw)) {
    return { problem: `"${raw}" reads as null, a boolean, a number, or a date; quote it` };
  }
  return { value: raw };
}

// The text of the frontmatter block of `text`, or null without one. The block ends at the first column-0 `---` line.
// The closing fence is the **next** `---`, so the empty block is tried first: with the nonempty form first, a
// `---`/`---` pair followed by a thematic break in the body took that break for the fence and read the prose between
// them as frontmatter. Every reader of a block shares this (frontmatter, definitionFields, frontmatterBlock, body).
const BLOCK = /^---\r?\n(?:---(?:\r?\n|$)|([\s\S]*?)\r?\n---(?:\r?\n|$))/;
const blockOf = (text) => (BLOCK.test(text) ? BLOCK.exec(text)[1] ?? '' : null);
// A file that opens a frontmatter block, whether or not it closes one.
const OPENING_FENCE = /^---\r?\n/u;

// The frontmatter block of `text`, or null without one: what a reader that asks about one field alone reads, so it
// reads the fields the host registers and never a line of the instructions below them.
export const frontmatterBlock = (text) => blockOf(String(text));

// What `text` holds below its frontmatter block, trimmed: an agent definition's instructions. The whole text, trimmed,
// when there is no block, since nothing then separates the fields from the body.
export const frontmatterBody = (text) => String(text).replace(BLOCK, '').trim();

// The fields of an agent definition's frontmatter: { fields, ignored, problem }. `needed` names the keys the caller
// reads; every other key is recorded in `ignored` by **name alone** and its value is never read or judged, which is
// what lets a definition carrying a nested block such as `mcpServers:` still be read for the keys that matter.
// A needed key's value is a scalar (as decodeScalar reads it, whose problem passes through verbatim), a flow sequence
// of scalars, or a block sequence of scalars; a comma-separated plain string, the `tools: Read, Write` form, reads as
// the scalar it is, and the caller splits it. `problem`, one line naming the key and the line, is the whole file's
// refusal. A text with no frontmatter block has no fields and no problem.
//
// **An ignored key's value is not validated, and must not be.** This reader once established every such value against
// YAML's grammar, on the reasoning that the host loads the file as YAML. That reasoning does not hold for the file this
// runs on: a source lives in `.claude/agents` and the host loads `.opencode/agent`, `agents`, `mode` and `modes`
// (DISCOVERY_FOLDERS), sets with nothing in common, and the definition this command generates carries a
// JSON-stringified description, a literal `mode: subagent`, a JSON permission table and the names -- never the text --
// of the keys the mapping dropped (renderDefinition). So no ignored value ever reaches a document any host parses, and
// validating one bought no parity at all while costing projects working roles: three rounds of review found forms every
// other reader accepts refused here, and a refused source retires the definition an earlier sync generated from it.
// Nor can a mis-framed value forge a role: the ID is the file's own stem, and acceptDefinition requires the
// frontmatter `name` to equal it.
//
// `spans` is a different question from validating a value, and both readers of a definition ask it: **where does this
// value end?** A value that does not end on its own line swallows the line below it, and the line below is a field one
// of them reads -- the `name:` that says which role a definition already there claims (claimedId), or the `tools:` that
// decides what a source's role may do. An unclosed `model: [` above a `tools: Read, Bash` leaves that `tools` a line
// YAML reads as data inside the collection, so a reader that took it for the field would grant from a line that is no
// field at all. Asking where a value ends is not asking whether it is YAML, which this reader stopped asking.
export function definitionFields(text, { needed = [], spans = false } = {}) {
  const block = blockOf(String(text));
  if (block === null) return { fields: {}, ignored: [], problem: unframed(String(text)) };
  const lines = block.split(/\r?\n/);
  const fields = {};
  const ignored = [];
  const seen = new Set();
  let at = 0;
  while (at < lines.length) {
    const start = at;
    const refusal = lineRefusal(lines[start], start);
    if (refusal) return { fields, ignored, problem: refusal };
    if (blank(lines[start])) {
      at += 1;
      continue;
    }
    const field = FIELD.exec(lines[start]);
    if (!field) return { fields, ignored, problem: `line ${fileLine(start)}: this reader cannot read a frontmatter line that is no "key: value"` };
    const [, bare, doubled, singled, rest] = field;
    // A quoted key is a key: YAML reads `"name": x` as `name`, and so does every host, so a reader that saw only the
    // bare spelling would miss the field that decides which role a definition claims.
    const decodedKey = bare === undefined ? decodeScalar(doubled ?? singled) : { value: bare };
    if (decodedKey.problem) return { fields, ignored, problem: `line ${fileLine(start)}: its key is ${decodedKey.problem}` };
    const key = decodedKey.value;
    if (seen.has(key)) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(start)}): the key appears twice` };
    seen.add(key);
    // The boundary is asked of the value the line really carries: a key whose only inline text is a comment has no
    // value of its own, so the block below it is its value -- including a list at column zero, which YAML reads and
    // which choosing the boundary before the comment came off excluded, refusing a tool list the host reads whole.
    at = endOfField(lines, start + 1, withoutComment(rest) === '');
    const own = lines.slice(start + 1, at).map((line, index) => ({ text: line, index: start + 1 + index })).filter(({ text: line }) => !blank(line));
    const tabbed = own.find(({ text: line }) => /^[ ]*\t/.test(line));
    if (tabbed) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(tabbed.index)}): a tab in the indentation, which YAML does not allow` };
    if (spans && unterminatedValue(rest, own)) {
      return { fields, ignored, problem: `\`${key}\` (line ${fileLine(start)}): a value that does not end on its own line` };
    }
    if (!needed.includes(key)) {
      ignored.push(key);
      continue;
    }
    const read = valueOf(rest, own);
    if (read.problem) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(read.at ?? start)}): ${read.problem}` };
    fields[key] = read.value;
  }
  return { fields, ignored, problem: null };
}

// What a text with no readable frontmatter block is: an opening `---` with no closing fence is a file this reader could
// not frame, which is not the same answer as a file with no frontmatter at all. Read as the latter, such a file
// reported as one that frames cleanly and holds no `name` -- a verdict on a source that was read, which retires the
// role an earlier sync generated from it, and on a file the host loads a fall back to its own stem.
const unframed = (text) => (OPENING_FENCE.test(text) ? 'line 1: its frontmatter block is opened by "---" and never closed' : null);

// Every spelling YAML reads as no value at all, once a comment is off the line.
const NOTHING = /^(?:~|null|Null|NULL|""|'')$/u;

// Whether the quote at `at` is YAML's doubled apostrophe, which is one character of a single-quoted scalar and not its
// end: `'it''s # one'` holds an apostrophe and a hash, and both scanners read the first of the pair as the closing
// quote -- one then cut the value at that hash, the other reported a collection still open over it. A single-quoted
// scalar has no other escape, so this pair is the whole of what either has to know about it.
const doubled = (text, at, quote) => quote === "'" && text[at] === "'" && text[at + 1] === "'";

// `raw` with the comment that ends it taken off, which is no part of the value YAML reads: after a closing quote, after
// the items of a flow collection, or at the first "#" that follows a space in a plain scalar.
function withoutComment(raw) {
  if (/^["']/u.test(raw)) {
    const quoted = (raw[0] === '"' ? /^"(?:[^"\\]|\\.)*"/u : /^'(?:[^']|'')*'/u).exec(raw);
    return quoted && /^[ \t]+#/u.test(raw.slice(quoted[0].length)) ? quoted[0] : raw;
  }
  if (/^[[{]/u.test(raw)) return withoutFlowComment(raw);
  // In a plain scalar a quote is an ordinary character, so only the space before a "#" decides: `Reviewer's notes # a
  // note` loses its comment and keeps its apostrophe.
  return raw.replace(/(?:^|[ \t])#.*$/u, '').trimEnd();
}

// A flow collection's own comment, found past the items' quotes: `["Read #1", "Grep"]` keeps the hash its first item
// holds, and `[Read] # a note` loses the one after it. Stripping at the first spaced "#" without reading the quotes cut
// the collection in half and refused `tools` the host reads whole -- a false refusal on the half of this reader that
// the mapping depends on. A quote opens an item only where an item may start.
function withoutFlowComment(raw) {
  let quote = null;
  let opens = true;
  for (let at = 0; at < raw.length; at += 1) {
    const char = raw[at];
    if (quote) {
      if (char === '\\' && quote === '"') at += 1;
      else if (doubled(raw, at, quote)) at += 1;
      else if (char === quote) {
        quote = null;
        opens = false;
      }
      continue;
    }
    if (char === ' ' || char === '\t') continue;
    if (char === '#' && /[ \t]/u.test(raw[at - 1] ?? ' ')) return raw.slice(0, at).trimEnd();
    if (opens && (char === '"' || char === "'")) quote = char;
    else opens = '[{,:'.includes(char);
  }
  return raw;
}

// A top-level `key: value` line, with the key bare, double-quoted, or single-quoted, as YAML accepts all three.
const FIELD = /^(?:([A-Za-z_][\w-]*)|("(?:[^"\\]|\\.)*")|('(?:[^']|'')*')):[ \t]*(.*?)[ \t]*$/;

const blank = (line) => line.trim() === '' || /^\s*#/.test(line);
// The file's own line number of block line `index`: line 1 of the file is the opening `---`.
const fileLine = (index) => index + 2;

// A line this reader refuses wherever it stands, or null. A `---` inside the block means the block's own end is not
// where it was read, so no field in it can be trusted.
function lineRefusal(line, index) {
  return /^\s*---/.test(line) ? `line ${fileLine(index)}: a "---" inside the frontmatter block` : null;
}

// The index after the lines that belong to the key starting at `from - 1`: every indented line, every blank line, and,
// for a key with no value of its own, the column-0 `- item` lines of a block sequence, which YAML reads as its value.
function endOfField(lines, from, empty) {
  let at = from;
  while (at < lines.length) {
    const line = lines[at];
    if (/^\s*---/.test(line)) break;
    if (line.trim() === '' || /^[ \t]/.test(line) || (empty && /^-(\s|$)/.test(line))) at += 1;
    else break;
  }
  return at;
}

// Whether the inline value `rest` leaves something open that carries on past its own line: a quote or a flow
// collection. Every other value ends where the key's span ends, which endOfField already answers, indented lines and
// block scalars included. This is the whole of what framing decides for a definition the host loads: an open quote or
// bracket makes the `name:` of the line below part of this value, so which role the file claims is not what this
// reader took it for, and the run stops rather than guessing (claimedId). It says nothing about whether the value is
// YAML the host would load, which is the host's own answer to give.
export function unterminatedValue(rest, own = []) {
  // A block scalar's value **is** the indented lines below it, whatever they hold: its span ends where they end, so a
  // bracket in its body opens nothing. That is framing, not a judgement on the body, which this reader never reads.
  // **Only two things carry a value past the line it is written on**: a flow collection and a quoted scalar, each
  // until it closes. Everything else ends where the key's span ends, and the span is what endOfField already answers.
  // So each line is asked which of the three its value is, and only the third is scanned on:
  //   - a block scalar's body is literal text, whatever brackets or quotes it holds;
  //   - a plain scalar folds the lines below it into itself, and a quote or a bracket in them is one of its own
  //     characters -- `notes: First line` above an indented `[draft` is one scalar reading "First line [draft", and
  //     restarting the scan at that line read the bracket as an opener and refused a source a loader reads, which on
  //     this branch deletes an installed role for an edit to a note;
  //   - a flow collection or a quoted scalar is scanned, and carries its state across the lines of the span.
  if (blockHeader(rest) || plainStart(rest)) return false;
  const state = { depth: 0, quote: null, opens: true, quoted: false };
  scanLine(rest, state);
  let literalBelow = null;
  for (const { text } of own) {
    const indent = /^[ \t]*/u.exec(text)[0].length;
    // The body of a block scalar opened on a line of this span, which is literal text and opens nothing.
    if (literalBelow !== null && indent > literalBelow) continue;
    literalBelow = null;
    if (state.depth > 0 || state.quote !== null) {
      scanLine(text, state);
      continue;
    }
    // At depth zero each line starts a node of its own, and the value position is after its `- ` or its `key:`. A
    // block sequence marker is structure, not a scalar: reading it as one cleared the open position and hid an
    // unterminated quote or collection in the item after it, which let a source install rules from the fields below.
    const value = valuePart(text);
    if (blockHeader(value)) {
      literalBelow = indent;
      continue;
    }
    if (plainStart(value)) continue;
    state.opens = true;
    scanLine(value, state);
  }
  return state.quote !== null || state.depth > 0;
}

// Whether a value is a block scalar header, and whether it starts a plain scalar: the two kinds that end with their
// span. An anchor or a tag is a property of the node after it, so it is stepped over before the question is asked.
const blockHeader = (value) => /^[|>]/u.test(undecorated(value));
const plainStart = (value) => {
  const bare = undecorated(value);
  return bare !== '' && !/^["'[{|>#]/u.test(bare);
};
const undecorated = (value) => value.replace(/^(?:&[\w-]+|![^\s]*)[ \t]+/u, '').replace(/^(?:&[\w-]+|![^\s]*)[ \t]+/u, '').trim();

// Where a line of a span puts its value: after a block sequence marker, after a `key:`, or at its start.
const valuePart = (text) => text.trim().replace(/^-[ \t]+/u, '').replace(/^(?:[\w-]+|"[^"]*"|'[^']*'):[ \t]*/u, '');

// One line of a value's span, read for what it leaves open: `depth` the flow collections, `quote` the quoted scalar,
// `opens` whether the next character stands where YAML can open a token -- the value's start, and after a `[`, `{`,
// `,` or a `key:` separator. Anywhere else a quote or a bracket is an ordinary character of a plain scalar:
// `Reviewer's notes` and `Review tasks [draft` are plain scalars, and reading their punctuation as syntax refused a
// description for an apostrophe and stopped a project's whole sync for it.
function scanLine(line, state) {
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (state.quote) {
      if (char === '\\' && state.quote === '"') at += 1;
      else if (doubled(line, at, state.quote)) at += 1;
      else if (char === state.quote) {
        state.quote = null;
        state.opens = false;
        state.quoted = true;
      }
      continue;
    }
    if (char === ' ' || char === '\t') continue;
    if (char === '#' && /[ \t]/u.test(line[at - 1] ?? ' ')) break;
    if (state.opens && (char === '&' || char === '!')) {
      // An anchor or a tag is a property of the node after it, so what follows still opens that node: `&x [a` opens a
      // collection as surely as `[a` does. This reader resolves neither, and does not need to: it asks where the value
      // ends, and these say the value has not started yet.
      while (at + 1 < line.length && !/[ \t]/u.test(line[at + 1])) at += 1;
      continue;
    }
    // A `:` separates a key from its value wherever YAML reads it as a separator: before a space, a comma, a closing
    // bracket or the line's end, and straight after a quoted key, which takes no space at all. `{"prompt":"a #b"}` is
    // the shape that broke -- the value's opening quote read as punctuation, and its `#` as the comment that followed.
    const separator = char === ':' && (state.quoted || /^[\s,\]}]?$/u.test(line[at + 1] ?? ''));
    state.quoted = false;
    if (state.opens && (char === '"' || char === "'")) state.quote = char;
    else if (state.opens && (char === '[' || char === '{')) state.depth += 1;
    else if (state.depth > 0 && (char === ']' || char === '}')) {
      state.depth -= 1;
      state.opens = false;
    } else if (separator || (state.depth > 0 && char === ',')) state.opens = true;
    else state.opens = false;
  }
}

// A needed key's value from its own text `rest` and the lines `own` below it: { value } or { problem, at }.
function valueOf(raw, own) {
  // What YAML reads here, before anything asks what kind of value it is: a comment is no part of the value, and every
  // spelling of nothing is the same nothing. `tools:`, `tools: # cleared`, `tools: null`, `tools: ~` and `tools: ""`
  // all leave the key with no value, and a project that writes any of them has revoked its tool list. Matching the
  // empty **string** instead of the empty **value** made three of those five a problem of this reader, which preserves
  // the installed definition, while the other two reached the verdict that retires it: one spelling of clearing a
  // grant kept the shell the next spelling took away. This is the second time that branch matched a spelling rather
  // than a meaning, so the meaning is read once, here, and every mapped key goes through it.
  const rest = withoutComment(raw);
  if (rest === '' || (own.length === 0 && NOTHING.test(rest))) {
    // Handed on as `''` for acceptDefinition to refuse by name, exactly as the exporter's reader hands on the `null`
    // YAML gives it: a source that was read, saying "no value", which retires the definition it was read against.
    // `[]` says "no tools at all" in both readers, and leaving the key out says "whatever the host gives me".
    if (!own.length) return { value: '' };
  }
  if (rest === '') {
    const items = own.map(({ text, index }) => ({ indent: /^[ ]*/.exec(text)[0].length, raw: text.trim(), index }));
    const first = items.find(({ raw }) => !/^-(\s|$)/.test(raw));
    if (first) return { problem: 'a needed key cannot carry a nested map; it takes a scalar or a list of scalars', at: first.index };
    // Every item sits at one indentation, or this is no list of scalars: YAML folds a `- b` indented deeper than the
    // `- a` above it into that item's own plain scalar, reading the two lines as the one item "a - b", while a reader
    // that trimmed each line first would hand two tools or two skills to the caller and grant both.
    const uneven = items.find(({ indent }) => indent !== items[0].indent);
    if (uneven) return { problem: 'a list item indented differently from the first, which YAML folds into the item above it; put every item at one indentation', at: uneven.index };
    return sequence(items.map(({ raw, index }) => ({ raw: raw.slice(1).trim(), index })));
  }
  if (/^[&*]/.test(rest)) return { problem: 'an anchor or an alias, which this reader does not resolve' };
  if (/^[|>]/.test(rest)) return { problem: 'a block scalar (| or >), which this reader does not read' };
  if (own.length) return { problem: 'its value continues on another line, which this reader does not fold', at: own[0].index };
  if (rest.startsWith('[')) return flowSequence(rest);
  const decoded = decodeScalar(rest);
  return decoded.problem ? { problem: decoded.problem } : { value: decoded.value };
}

// A flow sequence `[a, b]` of scalars: { value } or { problem }.
function flowSequence(rest) {
  if (!rest.endsWith(']')) return { problem: 'an unterminated flow sequence' };
  const inner = rest.slice(1, -1).trim();
  if (inner === '') return { value: [] };
  const raw = flowItems(inner);
  if (raw === null) return { problem: 'a flow sequence this reader cannot read; write one scalar per comma' };
  return sequence(raw.map((item) => ({ raw: item })));
}

// The raw items of the inside of a flow sequence, quotes kept whole, or null when a comma does not separate them.
function flowItems(inner) {
  const items = [];
  let rest = inner;
  for (;;) {
    rest = rest.replace(/^\s+/, '');
    const item = /^"(?:[^"\\]|\\.)*"/.exec(rest) ?? /^'(?:[^']|'')*'/.exec(rest) ?? /^[^,]*/.exec(rest);
    items.push(item[0].trim());
    rest = rest.slice(item[0].length).replace(/^\s+/, '');
    if (rest === '') return items;
    if (!rest.startsWith(',')) return null;
    rest = rest.slice(1);
  }
}

// Each raw item read as a scalar: { value } or { problem, at }.
function sequence(items) {
  const values = [];
  for (const { raw, index } of items) {
    if (raw === '') return { problem: 'an empty item in a list of scalars', at: index };
    if (/^[&*|>[{]/.test(raw)) return { problem: 'a list item this reader cannot read; write a scalar', at: index };
    const decoded = decodeScalar(raw);
    if (decoded.problem) return { problem: decoded.problem, at: index };
    values.push(decoded.value);
  }
  return { value: values };
}
