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
const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const blockOf = (text) => BLOCK.exec(text)?.[1] ?? null;

// The frontmatter block of `text`, or null without one: what a reader that asks about one field alone reads, so it
// reads the fields the host registers and never a line of the instructions below them.
export const frontmatterBlock = (text) => blockOf(String(text));

// What `text` holds below its frontmatter block, trimmed: an agent definition's instructions. The whole text, trimmed,
// when there is no block, since nothing then separates the fields from the body.
export const frontmatterBody = (text) => String(text).replace(BLOCK, '').trim();

// The fields of an agent definition's frontmatter: { fields, ignored, problem }. `needed` names the keys the caller
// reads; every other key is recorded in `ignored` and its value is never read, which is what lets a definition carrying
// a nested block such as `mcpServers:` still be read for the keys that matter. A needed key's value is a scalar (as
// decodeScalar reads it, whose problem passes through verbatim), a flow sequence of scalars, or a block sequence of
// scalars; a comma-separated plain string, the `tools: Read, Write` form, reads as the scalar it is, and the caller
// splits it. `problem`, one line naming the key and the line, is the whole file's refusal: anything this reader cannot
// read safely is refused rather than guessed at, and the caller refuses the definition with it. A text with no
// frontmatter block has no fields and no problem.
export function definitionFields(text, { needed = [] } = {}) {
  const block = blockOf(String(text));
  if (block === null) return { fields: {}, ignored: [], problem: null };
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
    at = endOfField(lines, start + 1, rest === '');
    const own = lines.slice(start + 1, at).map((line, index) => ({ text: line, index: start + 1 + index })).filter(({ text: line }) => !blank(line));
    const tabbed = own.find(({ text: line }) => /^[ ]*\t/.test(line));
    if (tabbed) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(tabbed.index)}): a tab in the indentation, which YAML does not allow` };
    if (!needed.includes(key)) {
      // The value is never read, but the document still has to be one the host can parse: it loads the file as YAML,
      // so a frontmatter YAML rejects must not be registered at all. This reader vouches for the forms it can judge
      // without reading the value, and refuses the rest rather than letting the sync accept a file the exporter, the
      // lint and the host all reject.
      const unvouched = unvouchedValue(rest);
      if (unvouched) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(start)}): ${unvouched}` };
      ignored.push(key);
      continue;
    }
    const read = valueOf(rest, own);
    if (read.problem) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(read.at ?? start)}): ${read.problem}` };
    fields[key] = read.value;
  }
  return { fields, ignored, problem: null };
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

// Whether this reader can vouch that `rest`, the inline value of a key it does not read, is a value YAML reads at all:
// null when it can, else the one line naming what it cannot. An empty value carries a nested block or nothing, both
// judged elsewhere. Every other shape is established here or refused by name: the host loads the whole file as YAML, so
// a value this reader waves through and YAML rejects is a role registered for a host that will not load the file at all.
// Checking only how a value starts is what let `model: [{]}`, `model: a: b` and an invalid block-scalar header through.
function unvouchedValue(rest) {
  if (rest === '') return null;
  if (/^[|>]/.test(rest)) {
    return BLOCK_HEADER.test(rest) ? null
      : 'a block scalar header this reader cannot read; write "|" or ">" with at most one indentation and one chomping indicator';
  }
  if (/^[!&*%@`]/.test(rest)) return `a value starting with "${rest[0]}", a tag, an anchor, an alias or a reserved indicator, which this reader does not resolve`;
  if (/^["']/.test(rest)) return decodeScalar(rest).problem ? `an unterminated or unreadable quoted value: ${decodeScalar(rest).problem}` : null;
  if (/^[[{]/.test(rest)) return flowProblem(rest);
  return plainProblem(rest);
}

// A block scalar header YAML reads: the indicator, then at most one indentation digit and one chomping sign in either
// order, then at most a comment. `|2x` is none, and the lines below such a header are read as nothing this reader knows.
const BLOCK_HEADER = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:[ \t]+#.*)?$/u;

// Whether `rest` is a plain scalar YAML reads as one, which a stray bracket and a "#" with no space before it are part
// of: null, or the line naming what it is instead. After `key: `, a `: ` or a trailing `:` opens a nested mapping and a
// leading `- ` a block sequence, neither of which YAML allows there, so neither is a value this reader vouches for.
function plainProblem(rest) {
  if (/^[-?:](\s|$)/.test(rest)) return `a plain string cannot start with "${rest[0]}"; quote it`;
  if (rest.includes(': ') || rest.endsWith(':')) return 'a plain string cannot hold ": " or end with ":", which YAML reads there as a nested mapping; quote it';
  return null;
}

// The tokens of a flow value written on one line: each bracket, each comma, each `key:` separator and each scalar run,
// with quotes read as quotes and an unquoted "#" after a space ending the value as the comment it starts. Null when a
// quote never closes. A `:` separates a key only where YAML reads it as one: at the end, before a space, a comma or a
// closing bracket, or straight after a quoted scalar, so `{a:1}` stays the one scalar YAML reads it as.
function flowTokens(rest) {
  const tokens = [];
  let text = '';
  const flush = () => {
    if (text.trim() !== '') tokens.push({ kind: 'text', text: text.trim() });
    text = '';
  };
  for (let at = 0; at < rest.length; at += 1) {
    const char = rest[at];
    if (char === '"' || char === "'") {
      const quoted = (char === '"' ? /^"(?:[^"\\]|\\.)*"/u : /^'(?:[^']|'')*'/u).exec(rest.slice(at));
      if (!quoted) return null;
      text += quoted[0];
      at += quoted[0].length - 1;
    } else if (char === '#' && (at === 0 || /[ \t]/u.test(rest[at - 1]))) break;
    else if ('[{]},'.includes(char)) {
      flush();
      tokens.push({ kind: char });
    } else if (char === ':' && (at + 1 === rest.length || /[\s,\]}]/u.test(rest[at + 1]) || /["']$/u.test(text))) {
      flush();
      tokens.push({ kind: ':' });
    } else text += char;
  }
  flush();
  return tokens;
}

// What this reader can establish about the flow collection `rest` holds: null when every bracket closes with its own
// kind, every entry carries something, no key repeats in a flow map and nothing follows the close, else the one line
// naming what it cannot. One depth counter for both kinds of bracket read `[a}` as balanced while YAML rejects it, as
// YAML rejects a duplicate flow-map key, an empty entry and a scalar after the collection ends.
function flowProblem(rest) {
  const tokens = flowTokens(rest);
  if (tokens === null) return 'an unterminated quoted value in a flow collection';
  const stack = [];
  let entry = null;
  let done = false;
  for (const token of tokens) {
    if (done) return 'a value after the flow collection, which YAML does not read there';
    const frame = stack[stack.length - 1];
    if (token.kind === '[' || token.kind === '{') {
      if (entry && (entry.filled || entry.text !== '')) return 'a flow collection this reader cannot tell one entry of from the next';
      stack.push({ close: token.kind === '[' ? ']' : '}', map: token.kind === '{', keys: new Set(), parent: entry });
      entry = { text: '', key: null, filled: false };
      continue;
    }
    const problem = inFlow(token, frame, entry);
    if (typeof problem === 'string') return problem;
    if (token.kind === ']' || token.kind === '}') {
      stack.pop();
      entry = frame.parent;
      if (entry) entry.filled = true;
      else done = true;
    } else entry = problem;
  }
  return stack.length ? 'an unterminated flow collection' : null;
}

// One token inside a flow collection: the entry it leaves being read, or the line naming what this reader cannot read.
function inFlow(token, frame, entry) {
  if (!frame) return 'a value before the flow collection, which YAML does not read there';
  if (token.kind === ']' || token.kind === '}') {
    return token.kind === frame.close ? entry : 'a flow collection closed by the other kind of bracket';
  }
  if (token.kind === ',') {
    if (entry.key === null && entry.text === '' && !entry.filled) return 'an empty entry in a flow collection';
    return { text: '', key: null, filled: false };
  }
  if (token.kind === ':') {
    if (entry.key !== null) return 'a second ":" in one flow entry, which this reader does not read';
    const key = keyText(entry.text);
    if (frame.map && frame.keys.has(key)) return 'a key that repeats in a flow map, which YAML rejects';
    if (frame.map) frame.keys.add(key);
    return { ...entry, key: entry.text, text: '' };
  }
  if (entry.filled) return 'a flow collection this reader cannot tell one entry of from the next';
  return { ...entry, text: token.text };
}

// A flow-map key as the duplicate check compares it: what a strict loader reads it as, so `a`, `"a"` and `'a'` are the
// one key YAML rejects the second of, and the raw text where this reader cannot decode it.
const keyText = (raw) => decodeScalar(raw).value ?? raw;

// A needed key's value from its own text `rest` and the lines `own` below it: { value } or { problem, at }.
function valueOf(rest, own) {
  if (rest === '') {
    // An explicit empty value is refused rather than read as anything: YAML gives the key `null`, which is no list, no
    // name and no mode, and the checkout exporter's reader hands that `null` on while this one would hand on `''`.
    // `[]` says "no tools at all" in both readers, and leaving the key out says "whatever the host gives me".
    if (!own.length) return { problem: 'an empty value; write a value, or leave the key out ([] is the empty list)' };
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
