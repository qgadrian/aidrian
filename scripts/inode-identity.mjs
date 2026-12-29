#!/usr/bin/env node
// Every place the plugin reads a file's identity -- the `dev` or `ino` of a stat -- and which stat it came from, so a
// reader that compares identifiers a `Number` cannot hold whole is a failing check rather than something a review has to
// find again. An inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly, so on a filesystem that hands
// out large identifiers two different files of one device round to the same `Number`: 2^53 and 2^53 + 1 are such a pair.
// A read of `{ bigint: true }` stats compares the whole identifier; a read of plain stats takes those two files for one.
//
//   node scripts/inode-identity.mjs [dir]   scan every .mjs file under dir, plugins/aidrian by default
//
// It exits 1 while any read it found is not proven exact, whatever the reason, and knows no exception of its own: the
// one site that stays rounded is listed in `test/inode-identity.test.mjs`, which is the check, so this command exits 1
// today. Exit 0 says every read **this scan found** is exact, which is not the same as every read there is: what it
// cannot see is named below.
//
// A read is `stat.ino`, `statSync(file).ino`, or the `ino` of a destructuring of a stat, `const { dev, ino } = ...`,
// and each is `plain` when the name it reads from was bound to a stat call of this file that was not asked for
// `{ bigint: true }`, `bigint` when every stat bound to that name was, and `unresolved` when the name was not bound to a
// stat here -- a parameter, a field, a value from another module. An unresolved site counts as `bigint` only where every
// stat call in the file asks for it, so the value cannot have come from a plain stat of this file. A pair bound in one
// array literal, `const [one, other] = [statSync(a), statSync(b)]`, takes the weaker of the two calls for both names,
// since which call fills which name is more than the scan reads.
// SHORTCUT: it resolves one step. A stat a helper of this file returns, or one handed in from another module, is read
// through the file-wide rule above, not followed; `test/inode-identity.test.mjs` holds the sites either way. A call of a
// name this file bound to a stat of its own, whose options are inside it, therefore reads as plain where that file also
// stats plainly: the plugin has no such wrapper, and telling one from a stat handed in would mean resolving a name to a
// body in its own scope and reading what that body returns, which is a parser. Ask at the call, or list the read.
// What it does not see at all: an identity read by a computed name, `stat['ino']`, which the tokenizer offers as a string
// of unknown text, and a stat reached under a name this file never writes, as a property of an imported object
// (`fs.statSync`) or an alias made by anything but `import { statSync as other }`. Each would be a way around the check,
// and each is as far from how this plugin reads a stat as a reviewer can tell at a glance.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CLOSERS, lex, matchBrackets, OPENERS } from './code-shape-lex.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_DIR = path.join(ROOT, 'plugins/aidrian');
// Node's three synchronous stats. A stat is the only call that answers a device and an inode.
const STATS = new Set(['statSync', 'lstatSync', 'fstatSync']);
// The fields that name a file on disk: the two a stat answers with, and the `inode` a store of one spells out. `rdev` is
// another word, so the tokenizer never offers it here.
const IDENTITY = new Set(['dev', 'ino', 'inode']);
// A file that holds none of these words as a word holds no identity read, whatever its stats: the scan skips it unlexed.
const MENTIONS = /\b(?:dev|ino|inode)\b/u;

// Whether the call whose argument list runs from `open` to `close` asks for `{ bigint: true }`: an argument of its own
// that is an object literal, holding `bigint: true` as a property of that object and nothing more -- `{ bigint: true }`
// and `{ bigint: true, throwIfNoEntry: false }` ask for it, while `{ bigint: true && on }`, whose value is read at run
// time, and `{ options: { bigint: true } }`, which is another object's property, do not.
function asksBigint(tokens, match, open, close) {
  let depth = 0;
  for (let i = open + 1; i < close; i += 1) {
    const { value } = tokens[i];
    if (depth === 0 && value === '{' && asksInside(tokens, i, match.get(i) ?? close)) return true;
    if (OPENERS.has(value)) depth += 1;
    else if (CLOSERS.has(value)) depth -= 1;
  }
  return false;
}

// Whether the object literal from `open` to `close` holds `bigint: true` as a property of its own, ended there.
function asksInside(tokens, open, close) {
  let depth = 0;
  for (let i = open + 1; i < close - 2; i += 1) {
    const { value } = tokens[i];
    if (depth === 0 && value === 'bigint' && tokens[i + 1].value === ':' && tokens[i + 2].value === 'true'
      && [',', '}'].includes(tokens[i + 3]?.value)) return true;
    if (OPENERS.has(value)) depth += 1;
    else if (CLOSERS.has(value)) depth -= 1;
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

// The properties an object pattern reads off the value, which is not the same list as the names it binds: `{ size: ino }`
// reads `size` and binds `ino`, and a read is what this scan is about. A property is the first word of each element of
// the pattern, at its own depth: what follows a `:`, a `=` default, or a nested pattern names something else. `...rest`
// reads no property of its own.
function patternKeys(tokens, open, close) {
  const keys = [];
  let depth = 0;
  let first = true;
  for (let i = open + 1; i < close; i += 1) {
    const { type, value } = tokens[i];
    if (OPENERS.has(value)) depth += 1;
    else if (CLOSERS.has(value)) depth -= 1;
    else if (depth === 0 && value === ',') first = true;
    else if (depth === 0 && type === 'word' && first) {
      keys.push(value);
      first = false;
    } else if (depth === 0 && type !== 'word') first = false;
  }
  return keys;
}

// Whether the answer of the stat call at `index` is thrown away, as an existence probe's is: a statement of its own,
// which no name and no argument can carry on to an identity read.
function discarded(tokens, match, index) {
  const before = tokens[index - 1]?.value;
  const after = tokens[(match.get(index + 1) ?? -2) + 1]?.value;
  return (before === undefined || before === ';' || before === '{' || before === '}') && after === ';';
}

// What the stat call at `index` is bound to: { names, fields, group }. `names` are the names it binds, in `const NAME =`,
// `const { ... } =`, or an array of stat calls bound to an array pattern; `fields` are the identity fields an object
// pattern takes off the stat itself, which are reads of their own; `group` is the array literal a pair shares, so the two
// calls answer for both names together. Empty for a call whose answer is used on the spot.
function boundNames(tokens, match, index) {
  let at = index - 1;
  let group;
  // A call inside an array literal: `const [one, other] = [statSync(a), statSync(b)]`. The walk back to the `[` stops at
  // the statement it would leave, so a call that merely follows a comma, as an argument does, costs a step or two.
  if (tokens[at]?.value === ',' || tokens[at]?.value === '[') {
    // Back to the literal's own `[`, over whatever the call before it holds: a bracket group is jumped by its partner,
    // so the arguments of the first call are passed in one step, and a token no array literal holds before its `[` --
    // the end of the statement, or a bracket this walk never opened -- gives up.
    for (; at >= 0; at -= 1) {
      const { value } = tokens[at];
      if (value === '[') break;
      if (CLOSERS.has(value)) {
        const opened = match.get(at);
        if (opened === undefined) return { names: [], fields: [] };
        at = opened;
        continue;
      }
      if (value === ';' || OPENERS.has(value)) return { names: [], fields: [] };
    }
    if (at < 0 || tokens[at].value !== '[' || tokens[at - 1]?.value !== '=') return { names: [], fields: [] };
    group = at;
    at -= 1;
  }
  if (tokens[at]?.value !== '=') return { names: [], fields: [] };
  const before = tokens[at - 1];
  if (before?.type === 'word') return { names: [before.value], fields: [], group };
  if (before?.value === '}' || before?.value === ']') {
    const names = patternNames(tokens, match.get(at - 1), at - 1);
    // `const { dev, ino } = statSync(file)` reads the identity here, by the property the pattern reads -- not by the
    // name it binds it under, and never from an array pattern, whose names are positions.
    const fields = before.value === '}'
      ? patternKeys(tokens, match.get(at - 1), at - 1).filter((key) => IDENTITY.has(key))
      : [];
    return { names, fields, group };
  }
  return { names: [], fields: [] };
}

// The names a stat is called by in one file: Node's own, and any `import { statSync as other }` alias of one.
function statNames(tokens) {
  const names = new Set(STATS);
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !STATS.has(token.value) || tokens[index + 1]?.value !== 'as') return;
    const alias = tokens[index + 2];
    if (alias?.type === 'word') names.add(alias.value);
  });
  return names;
}

// Every identity read of one source: { line, receiver, field, from }, in line order. `from` is `bigint`, `plain`, or
// `unresolved`, as this file's head describes.
export function scanSource(source) {
  const tokens = lex(source);
  const match = matchBrackets(tokens);
  const stats = statNames(tokens);
  // Each binding in order, since one file names a stat `stat` in function after function: a read takes the nearest
  // binding of its name above it, which is that function's own.
  const bindings = [];
  const sites = [];
  let plainCalls = 0;
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !stats.has(token.value) || tokens[index + 1]?.value !== '(') return;
    const open = index + 1;
    const big = asksBigint(tokens, match, open, match.get(open) ?? tokens.length);
    if (!big && !discarded(tokens, match, index)) plainCalls += 1;
    const { names, fields, group } = boundNames(tokens, match, index);
    for (const name of names) bindings.push({ name, index, big, group });
    for (const field of fields) sites.push({ line: token.line, receiver: `{ } = ${token.value}()`, field, from: big ? 'bigint' : 'plain' });
  });
  // `const { dev, ino } = stat(file, { bigint: true })`, where `stat` is a stat this file was handed, as lib/confine-guard.mjs
  // takes a test's: the call is no stat call the scan knows, so it has to ask for `{ bigint: true }` **itself** to count
  // as exact, and then only where no plain stat of this file could be the one handed in. Which function a name holds is
  // not something the scan reads, so a call of a **wrapper** of this file's own, whose options are inside it, reads here
  // as plain: ask at the call, or list the read in test/inode-identity.test.mjs with that reason. The plugin has no such
  // wrapper today, and a rule that told one from an injected stat would have to resolve a name to a body in its own scope
  // and read what the body returns, which is a parser, not this.
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || stats.has(token.value) || tokens[index + 1]?.value !== '(') return;
    const { fields } = boundNames(tokens, match, index);
    if (fields.length === 0) return;
    const big = asksBigint(tokens, match, index + 1, match.get(index + 1) ?? tokens.length);
    const from = big ? (plainCalls === 0 ? 'bigint' : 'unresolved') : 'plain';
    for (const field of fields) sites.push({ line: token.line, receiver: `{ } = ${token.value}()`, field, from });
  });
  // The weaker of a pair bound in one array literal answers for both its names.
  const paired = (known) => (known.group === undefined ? known.big : bindings.every((each) => each.group !== known.group || each.big));
  const nearest = (name, index) => bindings.filter((each) => each.name === name && each.index < index).at(-1);
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !IDENTITY.has(token.value)) return;
    const dot = tokens[index - 1];
    if (!dot || (dot.value !== '.' && dot.value !== '?.')) return;
    const receiver = tokens[index - 2];
    // `statSync(file).ino`, read straight off the call: the stat is the one whose closing parenthesis this is.
    if (receiver?.value === ')') {
      const name = tokens[(match.get(index - 2) ?? 1) - 1];
      if (name?.type !== 'word' || !stats.has(name.value)) return;
      const big = asksBigint(tokens, match, match.get(index - 2), index - 2);
      sites.push({ line: token.line, receiver: `${name.value}()`, field: token.value, from: big ? 'bigint' : 'plain' });
      return;
    }
    if (receiver?.type !== 'word') return;
    const known = nearest(receiver.value, index);
    const from = known === undefined ? (plainCalls === 0 ? 'bigint' : 'unresolved') : (paired(known) ? 'bigint' : 'plain');
    sites.push({ line: token.line, receiver: receiver.value, field: token.value, from });
  });
  return sites.sort((a, b) => a.line - b.line);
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

// Prints every site, worst first, and exits 1 when any read is not proven exact -- `unresolved`, which says the scan
// could not trace the value, as much as `plain`, which says it traced it to a stat that asked for no exact values. It
// knows no exception: `test/inode-identity.test.mjs` is where one is listed with its reason. Exit 0 therefore says every
// read it found is exact, and nothing about a read it cannot see (this file's head).
function main([dir = DEFAULT_DIR] = []) {
  const sites = identitySites(dir);
  const rank = { plain: 0, unresolved: 1, bigint: 2 };
  for (const site of [...sites].sort((a, b) => rank[a.from] - rank[b.from] || a.file.localeCompare(b.file) || a.line - b.line)) {
    process.stdout.write(`${site.from}: ${site.file}:${site.line}: ${site.receiver}.${site.field}\n`);
  }
  const inexact = sites.filter((site) => site.from !== 'bigint');
  const plain = inexact.filter((site) => site.from === 'plain').length;
  process.stdout.write(`inode-identity: ${sites.length} identity reads, ${inexact.length} not proven to come from a`
    + ` { bigint: true } stat (${plain} from a stat this scan traced to a plain one)\n`);
  return inexact.length === 0 ? 0 : 1;
}

// Run only as the entry script. process.argv[1] is unset under `node -e` and need not be a file under `node -p`.
const entry = process.argv[1];
if (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href) process.exitCode = main(process.argv.slice(2));
