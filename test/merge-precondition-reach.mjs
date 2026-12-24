// What a merge authority's decision calls, and which of those calls can turn its verdict into a refusal.
// test/merge-precondition-parity.test.mjs reads both authorities through this, and states plainly in its header what
// this can and cannot establish.
//
// Two review rounds narrowed what counts as evidence:
//   - a call, not a declaration, and inside a body the decision reaches (finding b6abe666). The first version matched
//     `name(` anywhere in the module, so a function's own declaration counted.
//   - the deciding call site, not any call of the same name (bot 5048963938). `pathsProblem` is also called while
//     building the advisory `others` list and the `guardedPathsLetThrough` field, and neither can make an otherwise
//     effective verdict refuse. A row that depends on the deciding site pins it by its argument shape, since no reading
//     of the call graph tells which call's result the verdict rests on: see the header of the parity test, which says
//     what this establishes and what it does not.

import { lex, matchBrackets } from '../scripts/code-shape-lex.mjs';

const DECLARES = new Set(['function', 'const', 'let', 'var', 'class']);
// A line's trailing comment, and a whole comment line: inline evidence must not match prose (residual R2-10). A block
// comment is blanked before either, since it holds prose a shape could match too (finding R3-19).
const LINE_COMMENT = /(^|[^:'"`\\])\/\/.*$/u;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//gu;
// A quoted span, so inline evidence does not match a word inside a message either. Template text is blanked too, which
// costs a `${}` expression inside one; no precondition of a merge is written there.
const QUOTED = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/gsu;

// `source` with its comments and quoted text blanked, keeping every line and every newline, so a line range still lines
// up with the file and a shape can only match code.
export function codeOf(source) {
  const unblocked = source.replace(BLOCK_COMMENT, (text) => text.replace(/[^\n]/gu, ' '));
  const blanked = unblocked.replace(QUOTED, (text) => text.replace(/[^\n]/gu, ' '));
  return blanked.split('\n').map((line) => (/^\s*(?:\/\/|\*|\/\*)/u.test(line) ? '' : line.replace(LINE_COMMENT, '$1'))).join('\n');
}

// Every function `text` declares, as name → [body start, body end, declaration] token indexes.
function declarations(tokens, match) {
  const found = new Map();
  tokens.forEach((token, index) => {
    if (token.type !== 'word') return;
    const next = tokens[index + 1];
    const before = tokens[index - 1]?.value;
    const keyword = before === '*' ? tokens[index - 2]?.value : before;
    const named = keyword === 'function' || ((before === 'const' || before === 'let' || before === 'var') && next?.value === '=');
    if (!named) return;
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
      // An arrow with an expression body: its body runs to the end of the statement or of the collection holding it, so
      // a helper written `const of = () => pathsProblem(x)` still has its call read (finding R3-16).
      if (value === '=>' && tokens[at + 1]?.value !== '{') {
        let depth = 0;
        let end = at + 1;
        for (; end < tokens.length; end += 1) {
          const token = tokens[end].value;
          if (token === '(' || token === '[' || token === '{') depth += 1;
          else if (token === ')' || token === ']' || token === '}') {
            if (depth === 0) break;
            depth -= 1;
          } else if ((token === ';' || token === ',') && depth === 0) break;
        }
        found.set(token.value, [at + 1, Math.max(at + 1, end - 1), index]);
        break;
      }
      if (value === ';') break;
    }
  });
  return found;
}

function callsIn(tokens, from, to, nested = []) {
  const names = new Set();
  for (let at = from; at <= to && at < tokens.length; at += 1) {
    // A nested named function is walked only when something calls it, so its calls are not the enclosing body's
    // (finding R3-17). An anonymous callback runs as part of the statement that passes it, and stays.
    const inside = nested.find(([start, end]) => at >= start && at <= end);
    if (inside) {
      at = inside[1];
      continue;
    }
    const token = tokens[at];
    if (token.type !== 'word' || tokens[at + 1]?.value !== '(') continue;
    const before = tokens[at - 1]?.value;
    if (DECLARES.has(before) || before === '.' || before === '?.') continue;
    names.add(token.value);
  }
  return names;
}

// The decision of `source` from `entry`: { calls, text, reached }. `calls` is every name called in the entry and in the
// local functions it reaches, transitively; `text` is the code of those bodies, comments and quoted text blanked, so a
// shape can only match code; `reached` names the functions walked.
export function decisionOf(source, entry) {
  const code = codeOf(source);
  const tokens = lex(source);
  const match = matchBrackets(tokens);
  const declared = declarations(tokens, match);
  if (!declared.has(entry)) throw new Error(`${entry} declares no body in this module: the entry point moved`);
  const lines = code.split('\n');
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
    const [from, to, at] = span;
    const first = tokens[at].line - 1;
    const body = lines.slice(first, tokens[to].line);
    parts.push(body.join('\n'));
    const nested = [...declared].filter(([other, [start, end]]) => other !== name && start > at && end <= to).map(([, span]) => [span[2], span[1]]);
    for (const called of callsIn(tokens, at, to, nested)) {
      calls.add(called);
      if (declared.has(called) && !seen.has(called)) queue.push(called);
    }
  }
  return { calls, text: parts.join('\n'), reached: [...seen] };
}
