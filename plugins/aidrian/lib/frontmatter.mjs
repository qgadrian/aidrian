// Framing a Markdown file's YAML frontmatter, and the two line readers the lint owns, with Node built-ins alone:
//   frontmatterBlock(text)   the text between the fences, or null without a block
//   frontmatterBody(text)    what stands below the block: an agent definition's instructions
//   unclosedFence(text)      the one refusal framing has: a block opened and never closed
//   frontmatter(text)        the top-level `key: value` lines, as the skill and agent lint reads them
//   decodeScalar(raw)        one scalar as a strict loader reads it: { value } or { problem }
//
// **The fields of an agent definition are read by a parser, not from here** (lib/definition-fields.mjs): the plugin
// carries the `yaml` package it reads them with. This module stays free of it, because `lib/hosts/` loads the framing
// and may import nothing but Node's built-ins and modules of Node's built-ins alone (test/host-coupling.test.mjs).
// The two line readers below serve the lint, which asks about the text of a line rather than the value of a field.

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

// Whether `text` opens a frontmatter block and never closes it, as the one line that says so, or null. A file with no
// block at all is a different answer: read as that, a file whose fence never closes reported as one that frames
// cleanly and holds no `name` -- a verdict on a source that was read, which retires the role an earlier sync generated
// from it, and on a file the host loads a fall back to its own stem.
export const unclosedFence = (text) => (OPENING_FENCE.test(String(text)) && blockOf(String(text)) === null
  ? 'line 1: its frontmatter block is opened by "---" and never closed'
  : null);
