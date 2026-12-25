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

// `source` with its comments and its quoted text blanked, keeping every line and every newline, so a line range still
// lines up with the file and a shape can only match code. One pass over the characters, because regular expressions
// cannot pair the backticks of a template nested inside another template's `${ }` and so blank real code with the prose
// (found while fixing finding R3-12's comment half). The code inside `${ }` is kept: a real call lives in one —
// merge-review.mjs returns a refusal whose sentence interpolates `recourse(problem, base)`.
export function codeOf(source) {
  const text = String(source ?? '');
  let out = '';
  // 'code', 'line', 'block', 'regex', '\'', '"', or '`'; a template pushes 'code' again for each `${ }` it opens.
  const stack = ['code'];
  // What may precede a regular-expression literal rather than a division: an operator, an opener, or a keyword. A regex
  // holding a quote would otherwise open a string and blank the code after it.
  const BEFORE_REGEX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '>', '+', '-', '*', '%', '~', '^', undefined]);
  let prev;
  let inClass = false;
  const keep = (at) => {
    out += text[at];
  };
  const blank = (at) => {
    out += text[at] === '\n' ? '\n' : ' ';
  };
  for (let at = 0; at < text.length; at += 1) {
    const state = stack.at(-1);
    const two = text.slice(at, at + 2);
    if (state === 'line') {
      blank(at);
      if (text[at] === '\n') stack.pop();
      continue;
    }
    if (state === 'block') {
      if (two === '*/') {
        blank(at);
        blank(at + 1);
        at += 1;
        stack.pop();
        continue;
      }
      blank(at);
      continue;
    }
    if (state === 'regex') {
      if (text[at] === '\\') {
        blank(at);
        blank(at + 1);
        at += 1;
        continue;
      }
      if (text[at] === '[') inClass = true;
      else if (text[at] === ']') inClass = false;
      else if (text[at] === '/' && !inClass) {
        blank(at);
        stack.pop();
        prev = '/';
        continue;
      }
      blank(at);
      continue;
    }
    if (state === '\'' || state === '"' || state === '`') {
      if (text[at] === '\\') {
        blank(at);
        blank(at + 1);
        at += 1;
        continue;
      }
      if (text[at] === state) {
        blank(at);
        stack.pop();
        continue;
      }
      if (state === '`' && two === '${') {
        keep(at);
        keep(at + 1);
        at += 1;
        stack.push('code');
        continue;
      }
      blank(at);
      continue;
    }
    if (two === '//') {
      blank(at);
      stack.push('line');
      continue;
    }
    if (two === '/*') {
      blank(at);
      blank(at + 1);
      at += 1;
      stack.push('block');
      continue;
    }
    if (text[at] === '\'' || text[at] === '"' || text[at] === '`') {
      blank(at);
      stack.push(text[at]);
      continue;
    }
    if (text[at] === '/' && BEFORE_REGEX.has(prev)) {
      blank(at);
      inClass = false;
      stack.push('regex');
      continue;
    }
    // A `}` that closes a template's `${ }` returns to the template's text.
    if (text[at] === '}' && stack.length > 1 && stack.at(-2) === '`') {
      keep(at);
      stack.pop();
      continue;
    }
    keep(at);
    if (!/\s/u.test(text[at])) prev = text[at];
  }
  return out;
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
