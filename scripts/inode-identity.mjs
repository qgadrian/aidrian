#!/usr/bin/env node
// Every place the plugin reads a file's identity -- the `dev` or `ino` of a stat -- and which stat it came from, so a
// reader that compares identifiers a `Number` cannot hold whole is a failing check rather than something a review has to
// find again. An inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly, so on a filesystem that hands
// out large identifiers two different files of one device round to the same `Number`: 2^53 and 2^53 + 1 are such a pair.
// A read of `{ bigint: true }` stats compares the whole identifier; a read of plain stats takes those two files for one.
//
//   node scripts/inode-identity.mjs [dir]   scan every .mjs file under dir, plugins/aidrian by default
//
// Each site is `plain` when the name it reads from was bound to a stat call of this file that was not asked for
// `{ bigint: true }`, `bigint` when every stat bound to that name was, and `unresolved` when the name was not bound to a
// stat here -- a parameter, a field, a value from another module. An unresolved site counts as `bigint` only where every
// stat call in the file asks for it, so the value cannot have come from a plain stat of this file.
// SHORTCUT: it resolves one step. A stat a helper of this file returns, or one handed in from another module, is read
// through the file-wide rule above, not followed; `test/inode-identity.test.mjs` holds the sites either way.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { lex, matchBrackets } from './code-shape-lex.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_DIR = path.join(ROOT, 'plugins/aidrian');
// Node's three synchronous stats. A stat is the only call that answers a device and an inode.
const STATS = new Set(['statSync', 'lstatSync', 'fstatSync']);
// The fields that name a file on disk: the two a stat answers with, and the `inode` a store of one spells out. `rdev` is
// another word, so the tokenizer never offers it here.
const IDENTITY = new Set(['dev', 'ino', 'inode']);
// Where a walk back through an array literal gives up: a token no array literal of one statement holds before its `[`.
const STOPS = new Set([';', '{', '}', '(', ')']);
// A file that holds none of these words as a word holds no identity read, whatever its stats: the scan skips it unlexed.
const MENTIONS = /\b(?:dev|ino|inode)\b/u;

// Whether the call whose argument list runs from `open` to `close` asks for `{ bigint: true }`.
function asksBigint(tokens, open, close) {
  for (let i = open + 1; i < close - 2; i += 1) {
    if (tokens[i].value === 'bigint' && tokens[i + 1].value === ':' && tokens[i + 2].value === 'true') return true;
  }
  return false;
}

// The names `const { a, b } = ...` or `const [a, b] = ...` binds: every plain word of the pattern, which over-counts a
// renamed property (`{ ino: n }` binds both) and so only ever asks more of a reader, never less.
function patternNames(tokens, open, close) {
  const names = [];
  for (let i = open + 1; i < close; i += 1) if (tokens[i].type === 'word') names.push(tokens[i].value);
  return names;
}

// Whether the answer of the stat call at `index` is thrown away, as an existence probe's is: a statement of its own,
// which no name and no argument can carry on to an identity read.
function discarded(tokens, match, index) {
  const before = tokens[index - 1]?.value;
  const after = tokens[(match.get(index + 1) ?? -2) + 1]?.value;
  return (before === undefined || before === ';' || before === '{' || before === '}') && after === ';';
}

// The names the stat call at `index` is bound to in `const NAME =`, `const { ... } =`, or an array of stat calls bound to
// an array pattern. Empty for a call whose answer is used on the spot.
function boundNames(tokens, match, index) {
  let at = index - 1;
  // A call inside an array literal: `const [one, other] = [statSync(a), statSync(b)]`. The walk back to the `[` stops at
  // the statement it would leave, so a call that merely follows a comma, as an argument does, costs a step or two.
  if (tokens[at]?.value === ',' || tokens[at]?.value === '[') {
    while (at >= 0 && tokens[at].value !== '[' && !STOPS.has(tokens[at].value)) at -= 1;
    if (at < 0 || tokens[at].value !== '[' || tokens[at - 1]?.value !== '=') return [];
    at -= 1;
  }
  if (tokens[at]?.value !== '=') return [];
  const before = tokens[at - 1];
  if (before?.type === 'word') return [before.value];
  if (before?.value === '}' || before?.value === ']') return patternNames(tokens, match.get(at - 1), at - 1);
  return [];
}

// Every identity read of one source: { line, receiver, field, from }, in line order. `from` is `bigint`, `plain`, or
// `unresolved`, as this file's head describes.
export function scanSource(source) {
  const tokens = lex(source);
  const match = matchBrackets(tokens);
  // Each binding in order, since one file names a stat `stat` in function after function: a read takes the nearest
  // binding of its name above it, which is that function's own.
  const bindings = [];
  let plainCalls = 0;
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !STATS.has(token.value) || tokens[index + 1]?.value !== '(') return;
    const open = index + 1;
    const big = asksBigint(tokens, open, match.get(open) ?? tokens.length);
    if (!big && !discarded(tokens, match, index)) plainCalls += 1;
    for (const name of boundNames(tokens, match, index)) bindings.push({ name, index, big });
  });
  const nearest = (name, index) => bindings.filter((each) => each.name === name && each.index < index).at(-1);
  const sites = [];
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !IDENTITY.has(token.value)) return;
    const dot = tokens[index - 1];
    if (!dot || (dot.value !== '.' && dot.value !== '?.')) return;
    const receiver = tokens[index - 2];
    // `statSync(file).ino`, read straight off the call: the stat is the one whose closing parenthesis this is.
    if (receiver?.value === ')') {
      const name = tokens[(match.get(index - 2) ?? 1) - 1];
      if (name?.type !== 'word' || !STATS.has(name.value)) return;
      const big = asksBigint(tokens, match.get(index - 2), index - 2);
      sites.push({ line: token.line, receiver: `${name.value}()`, field: token.value, from: big ? 'bigint' : 'plain' });
      return;
    }
    if (receiver?.type !== 'word') return;
    const known = nearest(receiver.value, index);
    const from = known === undefined ? (plainCalls === 0 ? 'bigint' : 'unresolved') : (known.big ? 'bigint' : 'plain');
    sites.push({ line: token.line, receiver: receiver.value, field: token.value, from });
  });
  return sites;
}

export function sourceFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs') && !entry.parentPath.includes(`${path.sep}vendor`))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

// Every identity read under `dir`: { file, line, receiver, field, from }, `file` relative to the repository root.
export function identitySites(dir = DEFAULT_DIR) {
  return sourceFiles(dir).flatMap((file) => {
    const source = readFileSync(file, 'utf8');
    if (!MENTIONS.test(source)) return [];
    return scanSource(source).map((site) => ({ file: path.relative(ROOT, file), ...site }));
  });
}

// Prints every site, worst first, and exits 1 when one reads a plain stat's identity.
function main([dir = DEFAULT_DIR] = []) {
  const sites = identitySites(dir);
  const rank = { plain: 0, unresolved: 1, bigint: 2 };
  for (const site of [...sites].sort((a, b) => rank[a.from] - rank[b.from] || a.file.localeCompare(b.file) || a.line - b.line)) {
    process.stdout.write(`${site.from}: ${site.file}:${site.line}: ${site.receiver}.${site.field}\n`);
  }
  const plain = sites.filter((site) => site.from === 'plain').length;
  process.stdout.write(`inode-identity: ${sites.length} identity reads, ${plain} of a stat that is not { bigint: true }\n`);
  return plain === 0 ? 0 : 1;
}

// Run only as the entry script. process.argv[1] is unset under `node -e` and need not be a file under `node -p`.
const entry = process.argv[1];
if (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href) process.exitCode = main(process.argv.slice(2));
