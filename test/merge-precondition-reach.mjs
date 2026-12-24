// What a merge authority's decision actually calls: the calls inside the entry function and the local functions it
// reaches from there, and nothing else. test/merge-precondition-parity.test.mjs reads both authorities through this.
//
// The first version of that test matched any `name(` anywhere in the module, which counted a function's own declaration
// as a call and counted code no decision reaches: removing the gate's `pathsProblem` call while leaving its declaration
// in place left the test green (review finding b6abe666). So the evidence here is a call site, inside a reachable body,
// read from the token stream of scripts/code-shape-lex.mjs, which skips strings, template text, regular expressions and
// comments and matches brackets.

import { lex, matchBrackets } from '../scripts/code-shape-lex.mjs';

// What may precede a declared name, so its own declaration is never read as a call of it.
const DECLARES = new Set(['function', 'const', 'let', 'var', 'class']);

// Every function `text` declares at any depth, as name → [start, end] token indexes of its body: a declaration
// (`function name(`), a method or an arrow bound to a name (`const name = (…) => {`, `const name = function (`).
function declarations(tokens, match) {
  const found = new Map();
  tokens.forEach((token, index) => {
    if (token.type !== 'word') return;
    const next = tokens[index + 1];
    const before = tokens[index - 1]?.value;
    // `function* name(` puts the star between, so the keyword is one token further back.
    const keyword = before === '*' ? tokens[index - 2]?.value : before;
    const named = keyword === 'function' || ((before === 'const' || before === 'let' || before === 'var') && next?.value === '=');
    if (!named) return;
    // The body is the first `{` whose opener matches a closer after the name, skipping the parameter list.
    for (let at = index + 1; at < tokens.length; at += 1) {
      const value = tokens[at]?.value;
      if (value === '(' || value === '[') {
        at = match.get(at) ?? at;
        continue;
      }
      if (value === '{') {
        const end = match.get(at);
        if (end !== undefined) found.set(token.value, [at, end, index]);
        break;
      }
      if (value === ';' || (value === '=>' && tokens[at + 1]?.value !== '{')) break;
    }
  });
  return found;
}

// Every name called between the token indexes `from` and `to`: a word followed by `(`, that no declaration keyword
// precedes and that is not a property call (`thing.name(`).
function callsIn(tokens, from, to) {
  const names = new Set();
  for (let at = from; at <= to && at < tokens.length; at += 1) {
    const token = tokens[at];
    if (token.type !== 'word' || tokens[at + 1]?.value !== '(') continue;
    const before = tokens[at - 1]?.value;
    if (DECLARES.has(before) || before === '.' || before === '?.') continue;
    names.add(token.value);
  }
  return names;
}

// The decision of `text` from its entry function `entry`: { calls, text, reached }. `calls` is every name called inside
// the entry and inside every local function it reaches from there, transitively; `text` is the source of those bodies,
// for a precondition written as a shape rather than a call; `reached` names the local functions walked, so a test can
// show the walk went deep rather than stopping at the entry.
export function decisionOf(source, entry) {
  const tokens = lex(source);
  const match = matchBrackets(tokens);
  const declared = declarations(tokens, match);
  if (!declared.has(entry)) throw new Error(`${entry} declares no body in this module: the entry point moved`);
  const lines = source.split('\n');
  const seen = new Set();
  const calls = new Set();
  const parts = [];
  const queue = [entry];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const span = declared.get(name);
    if (!span) continue;
    const [from, to] = span;
    // From the declaration's own line, so a default in the signature — `unattendedMark = () => heldMark(...)` — counts as
    // what the decision reads, because it is.
    const start = declared.get(name)[2] ?? from;
    parts.push(lines.slice(tokens[start].line - 1, tokens[to].line).join('\n'));
    for (const called of callsIn(tokens, start, to)) {
      calls.add(called);
      if (declared.has(called) && !seen.has(called)) queue.push(called);
    }
  }
  return { calls, text: parts.join('\n'), reached: [...seen] };
}

// Every name `source` imports, by the module it comes from: name → specifier. Only the plugin's own modules, since a
// precondition of a merge is never a Node built-in.
export function importsOf(source) {
  const found = new Map();
  for (const [, inside, from] of source.matchAll(/import\s+\{([^}]*)\}\s+from\s+'([^']+)'/gu)) {
    if (from.startsWith('node:')) continue;
    for (const part of inside.split(',')) {
      const name = part.trim().split(/\s+as\s+/u).pop()?.trim();
      if (name) found.set(name, from);
    }
  }
  return found;
}
