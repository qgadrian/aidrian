// The indentation line scan the forge adapter reads a workflow file with, and nothing else: lib/ has no dependencies, so
// no YAML parser is callable here. It reads a scalar, a flow collection on one line or several, a block list, and a
// block mapping, outside quotes and comments, which is every shape the files it reads use. A construct it cannot read
// answers null, and its callers refuse rather than guess (lib/forges/github-runners.mjs, github-workflow.mjs).

const QUOTED_KEY = /^(["'])([A-Za-z0-9_-]+)\1\s*:/u;

// `text` with the quotes of the key it starts with taken off, so `"runs-on": x` reads as `runs-on: x`.
export const bareKey = (text) => text.replace(QUOTED_KEY, '$2:');

// Whether a quote at `text[i]` opens a quoted scalar: only at a scalar's start, after a key's colon, an item's dash, or a
// flow collection's bracket, brace, or comma, so an apostrophe inside a word, as in `Don't`, opens none.
const opensQuote = (text, i) => /(?:^|[:\-[{,])\s*$/u.test(text.slice(0, i)) && (i === 0 || /[\s[{,]/u.test(text[i - 1]));

// Walks `text` outside quotes, calling `step(c, i)` for each character there, and answers the index where it first
// answers true, or -1.
export function unquoted(text, step) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if ((c === '"' || c === '\'') && opensQuote(text, i)) quote = c;
    else if (step(c, i)) return i;
  }
  return -1;
}

// `text` without a trailing comment: a `#` after whitespace, outside quotes.
export function uncommented(text) {
  const at = unquoted(text, (c, i) => c === '#' && (i === 0 || /\s/u.test(text[i - 1])));
  return (at === -1 ? text : text.slice(0, at)).trimEnd();
}

// The bracket and brace depth at the end of `text`, outside quotes: above 0 for a flow collection still open.
export function depthOf(text) {
  let depth = 0;
  unquoted(text, (c) => {
    if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') depth -= 1;
    return false;
  });
  return depth;
}

// A YAML scalar's text, its quotes taken off.
export function scalar(text) {
  const value = text.trim();
  if (value.length > 1 && value.startsWith('\'') && value.endsWith('\'')) return value.slice(1, -1).replaceAll('\'\'', '\'');
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(.)/gu, '$1');
  return value;
}

// The items of a flow collection's inside, split at the commas outside quotes, brackets, and braces.
export function flowItems(inside) {
  const items = [];
  let depth = 0;
  let start = 0;
  unquoted(inside, (c, i) => {
    if (c === '[' || c === '{') depth += 1;
    else if (c === ']' || c === '}') depth -= 1;
    else if (c === ',' && depth === 0) {
      items.push(inside.slice(start, i));
      start = i + 1;
    }
    return false;
  });
  items.push(inside.slice(start));
  return items.map((item) => item.trim()).filter(Boolean);
}

// The inline value `value` of a key, joined with the bodies of the lines `rows` after it while a flow collection it
// opens stays open, or null for a collection no line closes.
export function flowValue(value, rows) {
  let joined = value;
  for (let used = 0; depthOf(joined) > 0; used += 1) {
    if (used === rows.length) return null;
    joined = `${joined} ${rows[used].body}`;
  }
  return joined;
}

// A file's lines as { indent, body }, its blank lines, comment lines, and trailing comments left out, and the quotes of
// each key taken off.
export function yamlRows(text) {
  return String(text ?? '').split(/\r?\n/u)
    .map((raw) => ({ indent: /^ */u.exec(raw)[0].length, body: bareKey(uncommented(raw.trim())) }))
    .filter((row) => row.body !== '' && !row.body.startsWith('#'));
}

// The lines of `rows` that belong to the key at `at`: every line below it indented deeper, and a block list's items,
// which YAML lets sit at the key's own indent.
export function blockUnder(rows, at) {
  const { indent } = rows[at];
  const below = [];
  for (const row of rows.slice(at + 1)) {
    if (row.indent < indent || (row.indent === indent && !row.body.startsWith('-'))) break;
    below.push(row);
  }
  return below;
}

// The index of the key `name` among the lines `rows` at indent `own`, or -1.
export function keyAt(rows, own, name) {
  return rows.findIndex((row) => row.indent === own && new RegExp(`^${name}\\s*:`, 'u').test(row.body));
}
