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
      const unvouched = unvouchedValue(rest, own);
      if (unvouched) return { fields, ignored, problem: `\`${key}\` (line ${fileLine(unvouched.at ?? start)}): ${unvouched.problem}` };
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

// Whether this reader can vouch that the value of a key it does not read -- `rest` on the key's own line, `own` the
// non-blank lines below it -- is a value YAML reads at all: null when it can, else { problem, at }, `at` the line of the
// block it names. The host loads the whole file as YAML, so a value this reader waves through and YAML rejects is a
// role registered for a host that will not load the file at all; and a value it refuses that YAML reads costs a project
// a working role, since a refused source retires the definition an earlier sync generated from it. It is held to both
// directions by a corpus generated from YAML's own constructs (test/frontmatter-containment.test.mjs).
// An empty value carries a nested block, which this reader does not read and so cannot vouch for either.
function unvouchedValue(rest, own) {
  // A value that is nothing but a comment is no value: YAML reads the key's value from the block below it, as it does
  // for a key with nothing after the colon at all.
  if (rest === '' || uncommented(rest).trim() === '') return nestedBlock(own);
  if (/^[|>]/.test(rest)) return blockScalar(rest, own);
  if (/^[!&*%@`]/.test(rest)) return { problem: `a value starting with "${rest[0]}", a tag, an anchor, an alias or a reserved indicator, which this reader does not resolve` };
  if (/^["']/.test(rest)) return quotedValue(rest) ?? continued(own);
  if (/^[[{]/.test(rest)) return flowProblem(rest) ?? continued(own);
  return plainProblem(rest, own);
}

// A quoted scalar as the whole value: it must close, and only a comment may follow it. Decoding the line whole read the
// `#` of `model: "a" # a note` as part of the string and called the value unterminated, which refused a form every
// reader of these files accepts.
function quotedValue(rest) {
  const quoted = (rest[0] === '"' ? /^"(?:[^"\\]|\\.)*"/u : /^'(?:[^']|'')*'/u).exec(rest);
  const { problem } = decodeScalar(quoted?.[0] ?? rest);
  if (problem) return { problem: `an unterminated or unreadable quoted value: ${problem}` };
  const after = rest.slice(quoted[0].length);
  return after === '' || /^[ \t]+#/u.test(after) ? null
    : { problem: 'a value after the quoted one, which YAML does not read there' };
}

// The nested block below a key with no value of its own, which this reader does not read: it cannot vouch for what such
// a block holds, and this is the one part of an ignored value that stays only partly established -- a map or a list of
// plain scalars is left to the host's own loader. What it does refuse is the one thing it refuses everywhere else: an
// indicator it does not resolve, such as an alias standing for a node declared somewhere this reader never looked.
// The generated corpus bounds that claim rather than proving the block whole (test/frontmatter-containment.test.mjs).
function nestedBlock(own) {
  const indicator = own.find(({ text }) => /^[!&*%@`]/u.test(blockValue(text)));
  return indicator
    ? { problem: 'a tag, an anchor, an alias or a reserved indicator below it, which this reader does not resolve', at: indicator.index }
    : null;
}

// What a line of a nested block offers as a value: its own text, with a list dash and a `key:` taken off the front.
const blockValue = (text) => uncommented(text).trim().replace(/^-[ \t]+/u, '').replace(/^(?:[\w-]+|"[^"]*"|'[^']*'):[ \t]+/u, '');

// A value that ends on its own line, with lines below it that are no part of it: YAML reads a quoted scalar and a flow
// collection as complete where they close, so what follows is a second value in a place that takes one.
const continued = (own) => (own.length
  ? { problem: 'a value that ends on its line, with a line below it that is no continuation of it', at: own[0].index }
  : null);

// A block scalar header YAML reads: the indicator, then at most one indentation digit and one chomping sign in either
// order, then at most a comment. `|2x` is none, and the lines below such a header are read as nothing this reader knows.
const BLOCK_HEADER = /^[|>](?:([1-9])[+-]?|[+-]([1-9])?)?(?:[ \t]+#.*)?$/u;

// A block scalar, whose own lines are its value: the header must be one YAML reads, and every line of the body must be
// indented at least as deep as the header asks. A body under that indentation ends the scalar where YAML reads a
// document error instead, which is one of the forms discarding the lines below a key let through.
function blockScalar(rest, own) {
  const header = BLOCK_HEADER.exec(rest);
  if (!header) {
    return { problem: 'a block scalar header this reader cannot read; write "|" or ">" with at most one indentation and one chomping indicator' };
  }
  const indent = Number(header[1] ?? header[2] ?? 1);
  const short = own.find(({ text }) => /^[ ]*/u.exec(text)[0].length < indent);
  return short ? { problem: `a block scalar line indented less than the ${indent} its header asks for`, at: short.index } : null;
}

// Whether `rest` is a plain scalar YAML reads as one, with the lines below it folded into it: null, or what it is
// instead. After `key: `, a `: ` -- a tab after the colon as readily as a space -- or a trailing `:` opens a nested
// mapping, and a leading `- ` a block sequence, neither of which YAML allows there. A "#" after a space starts a
// comment, so a colon inside one is no part of the value at all: reading one as part of the scalar refused
// `model: sonnet # fallback: haiku`, which every reader of this project's own files accepts.
function plainProblem(rest, own) {
  if (/^[-?:](\s|$)/.test(rest) || /^[,\]}]/u.test(rest)) return { problem: `a plain string cannot start with "${rest[0]}"; quote it` };
  if (mappingText(rest)) return { problem: 'a plain string cannot hold ": " or end with ":", which YAML reads there as a nested mapping; quote it' };
  if (!own.length) return null;
  // The comment ends the value, so the lines below are no continuation of it, as they are of a plain scalar.
  if (COMMENT.test(rest)) return { problem: 'a comment ends the value, and the line below it is no continuation of it', at: own[0].index };
  const nested = own.find(({ text }) => mappingText(text));
  return nested ? { problem: 'a line folded into a plain scalar cannot hold ": " or end with ":", which YAML reads as a nested mapping', at: nested.index } : null;
}

// What a "#" that starts a comment looks like, and the text of a line with its comment taken off: a plain scalar ends
// at the first "#" that follows a space or a tab, or at one that opens the value.
const COMMENT = /(?:^|[ \t])#/u;
const uncommented = (text) => text.replace(/(?:^|[ \t])#.*$/u, '');
const mappingText = (text) => /:[ \t]/u.test(uncommented(text)) || uncommented(text).trimEnd().endsWith(':');

// The tokens of a flow value written on one line: each bracket, each comma, each `key:` separator and each scalar run,
// with quotes read as quotes and an unquoted "#" after a space ending the value as the comment it starts. A string
// naming what it cannot read instead of tokens. A `:` separates a key only where YAML reads it as one: at the end,
// before a space, a comma or a closing bracket, or straight after a quoted scalar, so `{a:1}` stays the one scalar
// YAML reads it as. A quoted scalar is a whole scalar: `["a" "b"]` is two of them with no comma between, which YAML
// rejects, and merging the two runs into one token read it as one scalar and let it through.
function flowTokens(rest) {
  const tokens = [];
  let text = '';
  let quoted = false;
  const flush = () => {
    if (text.trim() !== '') tokens.push({ kind: 'text', text: text.trim() });
    text = '';
    quoted = false;
  };
  for (let at = 0; at < rest.length; at += 1) {
    const char = rest[at];
    // A quote opens a quoted scalar only where a scalar may start. Inside a plain one it is an ordinary character, as
    // YAML reads it: `[a, a"b]` is a list of two plain scalars, and reading every quote as an opening one refused it.
    if ((char === '"' || char === "'") && text.trim() === '') {
      const scalar = (char === '"' ? /^"(?:[^"\\]|\\.)*"/u : /^'(?:[^']|'')*'/u).exec(rest.slice(at));
      if (!scalar) return 'an unterminated quoted value in a flow collection';
      text += scalar[0];
      quoted = true;
      at += scalar[0].length - 1;
      continue;
    }
    if (char === '#' && (at === 0 || /[ \t]/u.test(rest[at - 1]))) break;
    const separator = char === ':'
      && (at + 1 === rest.length || /[\s,\]}]/u.test(rest[at + 1]) || /["']$/u.test(text));
    if ('[{]},'.includes(char) || separator) {
      flush();
      tokens.push({ kind: separator ? ':' : char });
      continue;
    }
    if (quoted && char.trim() !== '') return 'a scalar in a flow collection after a quoted one, with no comma between them';
    text += char;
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
  if (typeof tokens === 'string') return { problem: tokens };
  const stack = [];
  let entry = null;
  let done = false;
  for (const token of tokens) {
    if (done) return { problem: 'a value after the flow collection, which YAML does not read there' };
    const frame = stack[stack.length - 1];
    if (token.kind === '[' || token.kind === '{') {
      if (entry && (entry.filled || entry.text !== '')) return { problem: 'a flow collection this reader cannot tell one entry of from the next' };
      stack.push({ close: token.kind === '[' ? ']' : '}', map: token.kind === '{', keys: new Set(), unnamed: 0, parent: entry });
      entry = { text: '', key: null, filled: false };
      continue;
    }
    const read = inFlow(token, frame, entry);
    if (typeof read === 'string') return { problem: read };
    if (token.kind === ']' || token.kind === '}') {
      stack.pop();
      entry = frame.parent;
      if (entry) entry.filled = true;
      else done = true;
    } else entry = read;
  }
  return stack.length ? { problem: 'an unterminated flow collection' } : null;
}

// One token inside a flow collection: the entry it leaves being read, or the line naming what this reader cannot read.
// An entry with no `:` of its own is a key as much as one with it, so a flow map closes or moves on by recording it:
// `{a, a: 2}` is the duplicate YAML rejects, and registering a key at the colon alone missed it.
function inFlow(token, frame, entry) {
  if (!frame) return 'a value before the flow collection, which YAML does not read there';
  if (token.kind === ']' || token.kind === '}') {
    if (token.kind !== frame.close) return 'a flow collection closed by the other kind of bracket';
    return entry.key === null && entry.text !== '' ? (recorded(frame, entry.text) ?? entry) : entry;
  }
  if (token.kind === ',') {
    if (entry.key === null && entry.text === '' && !entry.filled) return 'an empty entry in a flow collection';
    const implicit = entry.key === null && entry.text !== '' ? recorded(frame, entry.text) : null;
    return implicit ?? { text: '', key: null, filled: false };
  }
  if (token.kind === ':') {
    if (entry.key !== null) return 'a second ":" in one flow entry, which this reader does not read';
    return recorded(frame, entry.text) ?? { ...entry, key: entry.text, text: '' };
  }
  if (entry.filled) return 'a flow collection this reader cannot tell one entry of from the next';
  // An alias stands for a node declared somewhere this reader never looked, so `[*a]` says nothing about what the
  // document holds, and the exporter's loader rejects the whole file where that anchor was never declared. A reserved
  // indicator cannot open a scalar at all. An anchor and a tag are left alone: YAML reads both, and refusing them
  // would cost a project a definition every reader of these files accepts.
  if (/^[*%@`]/u.test(token.text)) return 'an alias or a reserved indicator inside a flow collection, which this reader does not resolve';
  return { ...entry, text: token.text };
}

// A flow map's key recorded, or the refusal where it repeats. A key with no `:` after it, which YAML reads as a key
// with a null value, is recorded the same way.
const recorded = (frame, raw) => {
  if (!frame.map) return null;
  const key = keyIdentity(raw);
  // One key this reader cannot name can repeat nothing it is able to compare, so it costs the map nothing. Two of them
  // can be the one key YAML rejects the second of -- `{1, 1.0}` is -- and which it is, this reader does not say.
  if (key === null) {
    frame.unnamed += 1;
    return frame.unnamed > 1 ? 'two keys in a flow map this reader cannot tell apart, such as 1 and 1.0; quote them' : null;
  }
  if (frame.keys.has(key)) return 'a key that repeats in a flow map, which YAML rejects';
  frame.keys.add(key);
  return null;
};

// A flow-map key as the duplicate check compares it: the value YAML's core schema resolves it to, which is the schema
// the exporter's loader reads these files with, or null where this reader cannot name that value.
// A plain `a`, `"a"` and `'a'` all resolve to the string `a`, which is one key YAML rejects the second of, while the
// boolean `true` and the string `"true"` are two keys; `null` and `~` are one, and so are `true` and `True`.
// Comparing decoded text alone conflated the boolean with the string and refused a flow map YAML reads; comparing raw
// text alone kept `1` and `1.0` apart, which YAML reads as one key. A number is where this reader stops: whether `1`,
// `1.0`, `0x1` and `1e0` name one key is arithmetic it does not do, so a map holding one is refused rather than
// guessed at, and quoting that key makes it the string this reader can compare.
// Everything else is a string, as the core schema reads it: `yes` and `2020-01-01` resolve to their own text there,
// whatever this plugin's own policy asks a definition to quote (decodeScalar).
const ANCHOR_OR_TAG = /^(?:&[\w-]+|![^\s]*)[ \t]+/u;
const NULL_KEY = /^(?:~|null|Null|NULL)$/u;
const BOOLEAN_KEY = /^(?:true|True|TRUE|false|False|FALSE)$/u;
const NUMBER_KEY = /^(?:[-+]?(?:\d[\d_]*(?:\.[\d_]*)?|\.[\d_]+)(?:[eE][-+]?\d+)?|[-+]?0x[0-9a-fA-F_]+|[-+]?0o?[0-7_]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/u;

function keyIdentity(decorated) {
  // An anchor or a tag in front of a key decorates the scalar below it, which YAML still resolves: `{a, &x a}` and
  // `{a, !!str a}` are both the key `a` twice, and reading the indicator as part of the key missed the repeat.
  const raw = decorated.replace(ANCHOR_OR_TAG, '').replace(ANCHOR_OR_TAG, '');
  if (/^["']/u.test(raw)) {
    const { value, problem } = decodeScalar(raw);
    return problem ? `raw:${raw}` : `string:${value}`;
  }
  if (NULL_KEY.test(raw)) return 'null';
  if (BOOLEAN_KEY.test(raw)) return `boolean:${raw.toLowerCase()}`;
  if (NUMBER_KEY.test(raw)) return null;
  return `string:${raw}`;
}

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
