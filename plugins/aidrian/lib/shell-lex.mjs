// The one shell lexer behind the Bash rules. It reads a command line the way bash splits it, without running anything:
// quotes, escapes, comments, operators, redirections, heredocs, and command substitutions.
//
// A token is { text, dynamic, expands?, closes?, quotedTilde?, operator?, fd?, fdDup? }: `text` without its quotes; `dynamic` when it holds `$`, a
// backtick, or a glob, so a rule never guesses at its value; `quotedTilde` when its leading `~` came from inside quotes
// or after a backslash (`"~/x"`, `'~'`, `\~/x`), so the shell leaves it a folder named `~`; `expands` when an unquoted `*`, `?`, `[`, or a brace list or
// range (`{a,b}`, `{1..3}`) in it makes the shell turn it into other words, or several; `closes` when its last character is
// an unquoted `)` outside any substitution, as a case arm's pattern ends (`*)`, `"$x")`), and a quoted `"$(which gh)"` never
// does; `operator` for a redirection (`>`, `>>`, `<`); `fd` for the
// descriptor a redirection names before it, as written (`2` of `2>`, `{x}` of `{x}<`), absent when it names none;
// `fdDup` for the `&1` of `2>&1`. Everything a rule cannot read is meant to fail open: an unknown shape yields no match, never a deny.

import { realpathSync } from 'node:fs';
import path from 'node:path';

const CONTINUATION = '\n';
// What makes a token's shape (lexSegments) expand: a glob character, or a brace list or range.
const EXPANDS = /[*?[]|\{[^{}]*(?:,|\.\.)[^{}]*\}/u;
// Command substitutions nest no deeper than this in what commandLines returns; a deeper body goes unread.
export const SUBSTITUTION_DEPTH_LIMIT = 6;
// Each word token's source, as written in the command line lexSegments read, its quotes and escapes included (sourceOf).
const SOURCES = new WeakMap();

// The source of a word token as the command line writes it, quotes and backslashes included, such as `"$x"` for the
// token whose text is `$x`; null for an operator, or a token the lexer did not make, such as a copy. The copy readInvocation
// makes of a word without a subshell's parentheses keeps the whole source of the original.
export const sourceOf = (token) => SOURCES.get(token) ?? null;

const indexOrLimit = (index, limit) => (index === -1 || index >= limit ? limit : index);

// Index of the `)` closing the `(` at `open`, or `limit` when none does before it. A `)` does not count inside quotes,
// after a backslash, in a comment, or in a heredoc body, so the `a)` of a commit message in `$(cat <<'EOF' … EOF)` does
// not end the substitution early and leave the rest of the message to read as commands.
// `arithmetic` says the text is read as arithmetic, where `<<` shifts and opens no heredoc. As in bash, a `((` is
// arithmetic when its match closes as `))`, and else a subshell that opens another.
function scanParen(command, open, limit, arithmetic) {
  let depth = 0;
  const heredocs = [];
  for (let j = open; j < limit; j += 1) {
    const ch = command[j];
    const past = closingExpansion(command, j, limit, false);
    if (past !== null) j = past;
    else if (ch === "'") j = indexOrLimit(command.indexOf(ch, j + 1), limit);
    else if (ch === '"') j = closingDoubleQuote(command, j, limit);
    else if (!arithmetic && ch === '#' && /[\s;&|(]/u.test(command[j - 1])) j = indexOrLimit(command.indexOf('\n', j), limit) - 1;
    else if (ch === '\n' && heredocs.length > 0) j = heredocBodiesEnd(command, j, heredocs.splice(0), limit);
    else if (arithmetic && ch === '<' && command[j + 1] === '<') j += 1;
    else if (ch === '<' && command[j + 1] === '<' && command[j + 2] === '<') j += 2; // a here-string; its word lexes as usual
    else if (ch === '<' && command[j + 1] === '<') {
      // The delimiter is the next word, read as the lexer reads it; its body starts after the next newline.
      const descriptor = readDelimiter(command, j + 2, limit);
      if (descriptor.delimiter || descriptor.quoted) heredocs.push(descriptor);
      j = descriptor.end - 1;
    } else if (ch === '(') {
      const inner = !arithmetic && command[j + 1] === '(' ? closingParen(command, j + 1, limit, true) : limit;
      if (inner + 1 < limit && command[inner + 1] === ')') {
        j = inner + 1;
        if (depth === 0) return j;
      } else depth += 1;
    } else if (ch === ')' && (depth -= 1) === 0) return j;
  }
  return limit;
}

// scanParen, each answer kept for the command read last: a `((` that proves no arithmetic is read twice, and nested ones
// would double the work at each level.
let parens = { command: null, ends: new Map() };
function closingParen(command, open, limit, arithmetic = false) {
  if (parens.command !== command) parens = { command, ends: new Map() };
  const { ends } = parens;
  const key = `${open} ${limit} ${arithmetic}`;
  if (!ends.has(key)) ends.set(key, scanParen(command, open, limit, arithmetic));
  return ends.get(key);
}

// The delimiter word after `<<`: quote-removed text (which may hold spaces), quoting and tab-strip modes,
// and the raw index after the word. Both body readers keep the same descriptor.
function readDelimiter(command, from, limit) {
  const stripTabs = command[from] === '-';
  let at = stripTabs ? from + 1 : from;
  while (command[at] === ' ' || command[at] === '\t') at += 1;
  let delimiter = '';
  let quoted = false;
  for (; at < limit && !/[\s;|&<>()]/u.test(command[at]); at += 1) {
    // The `$` of `$'EOF'` and `$"EOF"` only opens the quote.
    if (command[at] === '$' && /['"]/u.test(command[at + 1] ?? '')) at += 1;
    const ch = command[at];
    if (ch === "'" || ch === '"') {
      const close = indexOrLimit(command.indexOf(ch, at + 1), limit);
      delimiter += command.slice(at + 1, close);
      at = close;
    } else if (ch === '\\') delimiter += command[at += 1] ?? '';
    else delimiter += ch;
    quoted ||= ch === "'" || ch === '"' || ch === '\\';
  }
  return { delimiter, quoted, stripTabs, end: Math.min(at, limit) };
}

// Index of the `}` closing the `${` whose `{` is at `open`, or `limit`. Its word holds quotes of its own, as in
// `"${v:-"it's"}"`; in double quotes (`quoted`) a single quote there is a character.
function closingBrace(command, open, limit, quoted) {
  for (let k = open + 1; k < limit; k += 1) {
    const ch = command[k];
    const past = closingExpansion(command, k, limit, quoted);
    if (past !== null) k = past;
    else if (ch === '}') return k;
    else if (ch === '"') k = closingDoubleQuote(command, k, limit);
    else if (ch === "'" && !quoted) k = indexOrLimit(command.indexOf(ch, k + 1), limit);
  }
  return limit;
}

// Index of the backtick closing the one at `open`, or `limit`: one after a backslash opens or closes a nested body.
function closingBacktick(command, open, limit) {
  for (let k = open + 1; k < limit; k += 1) {
    if (command[k] === '\\') k += 1;
    else if (command[k] === '`') return k;
  }
  return limit;
}

// A backtick body as the shell runs it: it drops the backslash before `$`, a backtick, and `\` first, so a nested body opens.
const backtickBody = (body) => body.replace(/\\([$`\\])/gu, '$1');

// Index of the `"` closing the one at `open`, or `limit`. A substitution inside it holds its own quotes.
function closingDoubleQuote(command, open, limit) {
  for (let k = open + 1; k < limit; k += 1) {
    const past = closingExpansion(command, k, limit, true);
    if (past !== null) k = past;
    else if (command[k] === '"') return k;
  }
  return limit;
}

// The index of the last character of the escape or expansion that starts at `at`, `limit` when it never ends, or null
// when none starts there. `$$` is the process id, so what follows it opens nothing. `quoted` says the text is in double
// quotes, where `$'` opens no string; elsewhere a backslash escapes in `$'it\'s'`, unlike in plain single quotes.
function closingExpansion(command, at, limit, quoted) {
  if (command[at] === '\\') return at + 1;
  if (command[at] === '`') return closingBacktick(command, at, limit);
  if (command[at] !== '$') return null;
  const next = command[at + 1];
  if (next === '$') return at + 1;
  if (next === '(') return closingParen(command, at + 1, limit);
  if (next === '{') return closingBrace(command, at + 1, limit, quoted);
  if (next !== "'" || quoted) return null;
  let k = at + 2;
  while (k < limit && command[k] !== "'") k += command[k] === '\\' ? 2 : 1;
  return Math.min(k, limit);
}

// Index of the newline that ends the last delimiter line of the heredoc bodies starting after `newline`, or `limit`
// when one never ends. A delimiter followed by `)`, as in `EOF)`, ends its body there and leaves the `)` to be read.
function heredocBodiesEnd(command, newline, descriptors, limit) {
  let at = newline;
  for (const descriptor of descriptors) {
    const body = readHeredocBody(command, Math.min(at + 1, limit), descriptor, limit, true);
    at = body.end;
    if (body.closesParen || at >= limit) return at;
  }
  return at;
}

// Only <<- removes leading tabs from logical lines. Delimiter matching still uses the supplied string.
// The nested scanner alone permits the established EOF) closing boundary; ordinary delimiter lines are exact.
function readHeredocBody(command, from, { delimiter, stripTabs }, limit, nested = false) {
  for (let at = from; at < limit;) {
    const end = indexOrLimit(command.indexOf('\n', at), limit);
    let start = at;
    if (stripTabs) while (command[start] === '\t' && start < end) start += 1;
    const line = command.slice(start, end);
    if (line === delimiter) return { bodyEnd: at, end, closesParen: false };
    if (nested && line.startsWith(`${delimiter})`)) {
      return { bodyEnd: at, end: start + delimiter.length - 1, closesParen: true };
    }
    at = end + 1;
  }
  return { bodyEnd: limit, end: limit, closesParen: false };
}

// A body occurrence, not a string-keyed map. Runs name ranges of this exact parent view, so deleted tabs never
// become a guessed contiguous physical span. Public recursion receives text alone and starts its own coordinate
// space; sourceOf and spans there deliberately describe that supplied string, not an ancestor's offsets.
function heredocView(parent, from, to, stripTabs) {
  const runs = [];
  for (let at = from; at < to;) {
    const newline = indexOrLimit(parent.text.indexOf('\n', at), to);
    const end = Math.min(newline + 1, to);
    let start = at;
    if (stripTabs) while (start < newline && parent.text[start] === '\t') start += 1;
    runs.push({ view: parent, start, end });
    at = end;
  }
  return { parent, runs, text: runs.map(run => run.view.text.slice(run.start, run.end)).join('') };
}

// Pushes the body of every `$(…)` and `` `…` `` in command[from, to) onto `into`: text that expands but is not lexed,
// such as a double-quoted string or an unquoted heredoc body. A body may run past `to`, up to `limit`.
function collectSubstitutions(command, from, to, limit, into) {
  for (let k = from; k < to; k += 1) {
    if (command[k] === '\\') {
      k += 1;
    } else if (command[k] === '`') {
      const end = closingBacktick(command, k, limit);
      if (end >= limit) return;
      into.push(backtickBody(command.slice(k + 1, end)));
      k = end;
    } else if (command[k] === '$' && command[k + 1] === '(') {
      const end = closingParen(command, k + 1, limit);
      into.push(command.slice(k + 2, end));
      k = end;
    }
  }
}

// Splits a command line into segments of tokens. `separators[i]` is the operator that ended `segments[i]` (`&&`, `||`,
// `|`, `|&`, `;`, `&`, or a newline), null for the last one. `substitutions` holds the body of every command
// substitution that would run: unquoted, in double quotes, `<(…)` and `>(…)`, and in a heredoc whose delimiter is
// unquoted. Single-quoted text, comments, and quoted heredoc bodies hold none. A heredoc body is data, never commands.
// `ends[i]` counts the substitutions found up to the end of `segments[i]`: those of segment i run as part of it.
// `spans[i]` is [start, end), where segment i sits in `command` without its separator, for a rule that quotes it back.
// A token holding an unquoted `$(…)` or backtick body is `substituted`: its `text` keeps a bare `$` or nothing of it.
function lexSegments(command) {
  const source = { parent: null, text: command };
  const segments = [];
  const separators = [];
  const substitutions = [];
  const ends = [];
  // Each heredoc body as { segment, body, expands, fd? }: the index of the segment whose `<<` opened it, its text,
  // whether bash expands it (its delimiter is unquoted), and the descriptor it feeds when one is written (`3<<EOF`).
  const heredocs = [];
  let tokens = [];
  let current = null;
  const pendingHeredocs = [];
  const spans = [];
  let segmentStart = null;
  // The newline whose heredoc bodies end the segment: where that segment's span ends.
  let heredocAt = null;
  // An owner exists before the first redirect, even when the unit emits no tokens.
  let unit = { segment: null };

  // Where the character being read sits, and where the current token began: a token's source is the text between its
  // start and the character that ends it.
  let cursor = 0;
  let tokenStart = 0;
  const start = () => {
    if (!current) {
      current = { text: '', dynamic: false };
      tokenStart = cursor;
    }
    return current;
  };
  // Tokens a quote or a backslash wrote any of: `'2'>` and `\{x\}>` pass an argument, so their text is never a descriptor.
  const quoted = new WeakSet();
  // Each token's text as the shell globs and brace-expands it: its unquoted characters, and `_` for each quoted one.
  const shapes = new WeakMap();
  const shape = (token, text) => shapes.set(token, (shapes.get(token) ?? '') + text);
  const endToken = () => {
    if (current) {
      SOURCES.set(current, command.slice(tokenStart, cursor));
      if (EXPANDS.test(shapes.get(current) ?? '')) current.expands = true;
      if (shapes.get(current)?.endsWith(')')) current.closes = true;
      tokens.push(current);
    }
    current = null;
  };
  const endSegment = (separator = null, at = heredocAt ?? command.length) => {
    endToken();
    if (tokens.length > 0) {
      unit.segment = segments.length;
      let end = at;
      while (end > segmentStart && /\s/u.test(command[end - 1])) end -= 1;
      segments.push(tokens);
      separators.push(separator);
      ends.push(substitutions.length);
      spans.push([segmentStart, end]);
    } else if (separator !== null && separators.length > 0 && separator !== CONTINUATION) {
      // An empty run between two operators: the later one replaces the earlier. A newline never does: after `&&`,
      // `||`, or `|` it continues the line, and after `&` or `;` the segment already ended the way it ended.
      separators[separators.length - 1] = separator;
    }
    tokens = [];
    unit = { segment: null };
    segmentStart = null;
    heredocAt = null;
  };

  for (let i = 0; i < command.length; i += 1) {
    cursor = i;
    const ch = command[i];
    if (segmentStart === null && !/[\s;&|]/u.test(ch)) segmentStart = i;
    if (ch === '\n' && pendingHeredocs.length > 0) heredocAt = i;

    if (ch === '\n' && pendingHeredocs.length > 0) {
      // Every body starts immediately after the previous delimiter, never as ordinary command text.
      for (const descriptor of pendingHeredocs.splice(0)) {
        const { quoted, stripTabs, owner, fd } = descriptor;
        const from = Math.min(i + 1, command.length);
        const { bodyEnd, end } = readHeredocBody(command, from, descriptor, command.length);
        const view = heredocView(source, from, bodyEnd, stripTabs);
        const body = view.text;
        heredocs.push({ owner, body, expands: !quoted, ...(fd === undefined ? {} : { fd }) });
        if (!quoted) collectSubstitutions(body, 0, body.length, body.length, substitutions);
        i = end;
      }
      endSegment();
      continue;
    }

    // An unquoted `#` at the start of a word opens a comment to the end of the line; mid-word it is a character.
    if (ch === '#' && current === null) {
      const newline = command.indexOf('\n', i);
      if (newline === -1) break;
      i = newline - 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      // Nothing escapes inside single quotes; inside double quotes `\"` does not close the string. There a backslash
      // escapes only `$`, a backtick, `"`, `\`, and a newline; before any other character, as in grep's `\|`, it stays.
      // A substitution inside double quotes holds its own quotes, which do not close the string.
      const closing = ch === '"' ? closingDoubleQuote(command, i, command.length) : indexOrLimit(command.indexOf(ch, i + 1), command.length);
      let j = i + 1;
      let body = '';
      let active = false;
      while (j < closing) {
        if (ch === '"' && command[j] === '\\' && j + 1 < command.length) {
          const next = command[j + 1];
          if (next !== '\n') body += '$`"\\'.includes(next) ? next : `\\${next}`;
          j += 2;
          continue;
        }
        if (ch === '"' && (command[j] === '$' || command[j] === '`')) active = true;
        body += command[j];
        j += 1;
      }
      const token = start();
      if (token.text === '' && body.startsWith('~')) token.quotedTilde = true;
      token.text += body;
      shape(token, '_'.repeat(body.length));
      quoted.add(token);
      if (active) {
        token.dynamic = true;
        collectSubstitutions(command, i + 1, closing, command.length, substitutions);
      }
      i = closing;
      continue;
    }

    if ((ch === '$' && command[i + 1] === '(') || ch === '`') {
      // A substitution is opaque: its value is never a path or a word a rule may read. Unquoted, it can split into
      // several words.
      const token = start();
      token.dynamic = true;
      token.splits = true;
      token.substituted = true;
      if (ch === '`') {
        shape(token, '_');
        const closing = closingBacktick(command, i, command.length);
        if (closing < command.length) substitutions.push(backtickBody(command.slice(i + 1, closing)));
        i = closing;
        continue;
      }
      const j = closingParen(command, i + 1, command.length);
      substitutions.push(command.slice(i + 2, j));
      token.text += '$';
      shape(token, '_');
      i = j >= command.length ? command.length : j;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 < command.length) {
        if (command[i + 1] !== '\n') {
          if (start().text === '' && command[i + 1] === '~') current.quotedTilde = true;
          current.text += command[i + 1];
          shape(current, '_');
          quoted.add(current);
        }
        i += 1;
      }
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      endToken();
      continue;
    }

    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      // `&>word` and `&>>word` redirect both streams; they do not end the segment.
      if (ch === '&' && command[i + 1] === '>') {
        const append = command[i + 2] === '>';
        endToken();
        tokens.push({ text: append ? '&>>' : '&>', dynamic: false, operator: append ? '>>' : '>' });
        i += append ? 2 : 1;
        continue;
      }
      let separator = ch;
      const at = i;
      if ((ch === '|' || ch === '&') && command[i + 1] === ch) {
        separator += ch;
        i += 1;
      } else if (ch === '|' && command[i + 1] === '&') {
        separator = '|&'; // bash's `2>&1 |`: one pipeline operator
        i += 1;
      }
      endSegment(separator, at);
      continue;
    }

    if (ch === '>' || ch === '<') {
      if (command[i + 1] === '(') substitutions.push(command.slice(i + 2, closingParen(command, i + 1, command.length)));
      // A bare fd prefix (`2>`, or bash's named `{x}>`) written right against it belongs to the operator, not to a
      // filename; a quoted one is an argument.
      const bare = current && !quoted.has(current);
      const fd = bare && (/^\d+$/u.test(current.text) || /^\{[A-Za-z_]\w*\}$/u.test(current.text)) ? current.text : null;
      if (current && fd === null) endToken();
      else current = null;
      const named = fd === null ? {} : { fd };
      let operator = ch;
      // `>|` writes as `>` does, past noclobber.
      if (ch === '>' && command[i + 1] === '|') i += 1;
      else if (command[i + 1] === ch) {
        operator += ch;
        i += 1;
      }
      if (operator === '<<' && command[i + 1] === '<') {
        // `<<<word`: a here-string, one input redirect whose word lexes as usual.
        i += 1;
        tokens.push({ text: '<<<', dynamic: false, operator: '<', ...named });
        continue;
      }
      if (operator === '<<') {
        // A heredoc: the delimiter is the next word, and any quote in it stops the body from expanding.
        const descriptor = readDelimiter(command, i + 1, command.length);
        pendingHeredocs.push({ ...descriptor, owner: unit, ...named });
        i = descriptor.end - 1;
        continue;
      }
      tokens.push({ text: operator, dynamic: false, operator: operator === '<' ? '<' : operator, ...named });
      if (command[i + 1] === '&') {
        // `2>&1` and `>&-` name a descriptor, never a path; `>&file` and `>& file` write the file, as `&>` does.
        let j = i + 2;
        while (command[j] === ' ' || command[j] === '\t') j += 1;
        let end = j;
        while (end < command.length && !/[\s;|&<>()]/u.test(command[end])) end += 1;
        if (operator === '<' || /^(?:\d+-?|-)$/u.test(command.slice(j, end))) {
          tokens.push({ text: `&${command.slice(j, end)}`, dynamic: false, fdDup: true });
          i = end - 1;
        } else i = j - 1;
      }
      continue;
    }

    const token = start();
    token.text += ch;
    shape(token, ch);
    // An unquoted parenthesis is syntax, such as a subshell's; a quoted one reached the word through the branches above.
    if (ch === '(' || ch === ')') token.paren = true;
    if (ch === '$' || ch === '`' || ch === '*' || ch === '?') token.dynamic = true;
    if (ch === '$') token.splits = true;
  }

  cursor = command.length;
  endSegment();
  const attached = heredocs.map(({ owner, ...body }) => ({ ...body, segment: owner.segment }));
  return { segments, separators, substitutions, ends, heredocs: attached, spans };
}

// The segments, the operator that ended each one, and where each sits in `command` (`spans`).
export function lexPipeline(command) {
  const { segments, separators, spans } = lexSegments(command);
  return { segments, separators, spans };
}

// The body of every command substitution that would run, each a command line of its own. A nested `$( … $(…) )` is
// returned once, as the outer body.
export function lexSubstitutions(command) {
  return lexSegments(command).substitutions;
}

// The segments alone.
export function lexCommand(command) {
  return lexSegments(command).segments;
}

// The segments, and what each one reads on its input from the command line itself: `inputs[i]` lists the body of every
// heredoc, then the word of every here-string, that segment i redirects to its input.
export function lexInputs(command) {
  const { segments, heredocs } = lexSegments(command);
  const inputs = segments.map((segment, i) => [
    ...heredocs.filter((each) => each.segment === i).map((each) => each.body),
    ...segment.flatMap((token, at) => (token.operator && token.text === '<<<' && segment[at + 1] ? [segment[at + 1].text] : [])),
  ]);
  return { segments, inputs };
}

// The segments in the order they run, as { segment, substitutions }: the body of every command substitution that runs
// as part of the segment, before it. Substitutions with no segment after them, as in a heredoc fed to no command, come
// last with an empty segment.
export function lexSteps(command) {
  const { segments, substitutions, ends } = lexSegments(command);
  const steps = segments.map((segment, i) => ({ segment, substitutions: substitutions.slice(ends[i - 1] ?? 0, ends[i]) }));
  const rest = substitutions.slice(ends.at(-1) ?? 0);
  return rest.length ? [...steps, { segment: [], substitutions: rest }] : steps;
}

// The command line, then the body of every command substitution in it that would run, nested ones included: each a
// command line of its own, for a rule to judge as it judges the outer one. `x=$(git commit --amend)` amends too.
export function commandLines(command) {
  const lines = [];
  const visit = (line, depth) => {
    lines.push(line);
    if (depth < SUBSTITUTION_DEPTH_LIMIT) for (const body of lexSubstitutions(line)) visit(body, depth + 1);
  };
  visit(command, 0);
  return lines;
}

// Programs that run the command after them and return its status, so the program that matters is the wrapped one.
// `builtin` is not one: it runs shell builtins only, so it is peeled only before the builtins that run another command
// (BUILTIN_RUNNERS) and before itself, and `builtin cd` or `builtin export` stays as it is. `rtk` and `rtk proxy` run
// the command through a token-saving proxy. `noglob`, `nocorrect`, and a bare `-` are zsh's precommand modifiers, the
// shell the host may run commands in; in bash they are no command. Reading past them, past zsh's `repeat N`, and past a
// case pattern or function name spaced from its parentheses refuses a command that may run; the command may as well
// never run (bash, `repeat 0`, an untaken arm, an uncalled function), so readInvocation marks it `uncertain`, and a
// consumer that grants trust on a command, such as a directory change or a passed test run, skips a marked one.
// zsh's `command` runs only an external program, never a builtin, so a `cd` behind it leaves the shell where it was;
// readInvocation reports a command reached through it as `viaCommand`, without marking it, since the program still runs.
const BUILTIN_RUNNERS = new Set(['command', 'exec', 'eval', 'builtin']);
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'env', 'nice', 'nohup', 'stdbuf', 'timeout', 'exec', 'time', 'rtk', 'setsid', 'flock', 'caffeinate', 'coproc', 'noglob', 'nocorrect']);
// zsh's precommand modifiers among WRAPPERS; a bare `-`, the third, is read on its own.
const ZSH_MODIFIERS = new Set(['noglob', 'nocorrect']);
// The WRAPPERS that are reserved words when written bare: the shell still looks up the word after them as an alias.
const RESERVED_WRAPPERS = new Set(['time', 'nocorrect', 'coproc']);
// A bare `)` or `()` token after a word: the end of a case arm's pattern, or a function head, spaced from the word.
const SPACED_CLOSE = new Set([')', '()']);
// Wrapper options that take the next token as their value, per wrapper (`-i` takes one for stdbuf, not for env).
const WRAPPER_VALUE_FLAGS = new Map([
  ['doas', new Set(['-u', '-a', '-C'])],
  ['flock', new Set(['-w', '--wait', '--timeout', '-E', '--conflict-exit-code'])],
  ['caffeinate', new Set(['-t', '-w'])],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-p', '--prompt', '-C', '--close-from', '-T', '--command-timeout', '-R', '--chroot', '-r', '--role', '-t', '--type', '-D', '--chdir', '-h', '--host'])],
  ['exec', new Set(['-a'])],
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['stdbuf', new Set(['-i', '--input', '-o', '--output', '-e', '--error'])],
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
]);
// Wrapper options that change directory before running the command.
const WRAPPER_CHDIR_FLAGS = new Map([
  ['env', new Set(['-C', '--chdir'])],
  ['sudo', new Set(['-D', '--chdir'])],
]);
// env's option whose value is a command line.
const SPLIT_STRING_FLAGS = new Set(['-S', '--split-string']);
const SPLIT_STRING_DEPTH_LIMIT = 4;
const WRAPPER_PEEL_LIMIT = 8;
const NO_OPTIONS = new Set();
// Reserved words and braces that open or close a compound command: in `if x; then git commit -n; fi` or `{ rm f; }`,
// the command is the word after them. `time` is peeled as a wrapper.
const SHELL_WORDS = new Set(['{', '}', 'if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', 'for', 'in', 'case', 'esac']);
// A function head glued to its parentheses, as in `f()` or `f(){`; the body after it runs when the function is called.
const FUNCTION_HEAD = /^[^\s()]+\(\)\{?$/u;

// `text` without the `)`s at its end that close no `(` of its own: `--amend)` is `--amend`, and `fix (x)` stays whole.
function withoutUnmatchedClose(text) {
  let unmatched = (text.match(/\)/gu)?.length ?? 0) - (text.match(/\(/gu)?.length ?? 0);
  let end = text.length;
  while (unmatched > 0 && text[end - 1] === ')') {
    end -= 1;
    unmatched -= 1;
  }
  return text.slice(0, end);
}

// Two directory changes compose: the inner one is relative to the outer one, unless it is absolute.
function composeChdir(outer, inner) {
  if (!inner) return outer;
  if (!outer || inner.dynamic || outer.dynamic || path.isAbsolute(inner.text)) return inner;
  return { text: path.join(outer.text, inner.text), dynamic: false };
}

// The invocation inside an `env -S` value, with the words after it as its arguments; null when it cannot be read.
function splitStringInvocation(value, depth, rest = []) {
  if (!value || value.dynamic || depth >= SPLIT_STRING_DEPTH_LIMIT) return null;
  const carried = lexSegments(value.text).segments[0];
  if (!carried || carried.length === 0) return null;
  return readInvocation([...carried, ...rest], depth + 1);
}

// Whether a word is written as a shell looks up an alias: with no quote, backslash, or expansion. A word whose source is
// not known is not.
const isBareWord = (token) => token?.dynamic === false && sourceOf(token) !== null && !/["'\\]/u.test(sourceOf(token));

// Reads the program of a segment: { program, dynamic, args, negated, chdir }. `dynamic` is whether the command word is
// built from a variable or a substitution, as in `$TOOL x` or `$(command -v tool) x`, so `program` is no name. It skips the shell words above, a subshell's
// parentheses, a `!` (which runs the command and inverts its status: `negated`), leading `VAR=value` assignments, and
// the wrappers above with their options, so `(sudo env FOO=1 command grep -c x f)` reads as grep. `program` is the base
// name, and `word` the command word as written, its path included; `args` exclude redirections and their targets;
// `chdir` is the directory a wrapper moves to, or null.
// `environment` lists, in order, the changes the assignments and env make to the program's environment: { name, value }
// sets a variable to a token, { name, value: null } unsets it, and { clear: true, keep } empties the environment
// (`env -i`) but for the names in `keep`, if any. `uncertain` is whether it read past a word the shell may not run the
// command behind (see WRAPPERS): such a command may run, and may as well not. `viaCommand` is whether it read past
// `command`, which in zsh runs no builtin (see WRAPPERS). `aliasWord` is the word the shell looks up as an alias, or null:
// the command word as written, when it is bare (isBareWord) and nothing but shell words, parentheses, assignments, and a
// bare `time` or `nocorrect` comes before it. Behind any other wrapper, such as `command`, `env`, or `sudo`, the shell
// looks up no alias of it, nor of the variable's name after `for`.
// `aidrian test run --` is a wrapper too (testRunCommand), so every rule judges the command behind it. aidrian starts that
// command itself, with no shell, so like zsh's `command` it runs no builtin (`viaCommand`). With a word of aidrian's own
// that the shell builds, which may name another program, the command is `uncertain`. When its `run` or `--` is such a word
// (testRunUnread), what aidrian runs is not told: `program` is then that whole word, `dynamic`, never aidrian, and
// `behind` the { program, args } it stands in, for a rule that refuses aidrian itself; null for any other command.
export function readInvocation(segment, depth = 0) {
  const targets = new Set();
  for (let i = 0; i < segment.length; i += 1) {
    if (segment[i].operator && segment[i + 1] && !segment[i + 1].fdDup) targets.add(segment[i + 1]);
  }
  const usable = segment.filter((token) => !token.operator && !token.fdDup && !targets.has(token));
  let index = 0;
  let negated = false;
  let uncertain = false;
  let viaCommand = false;
  let aliased = true;
  let chdir = null;
  const environment = [];
  // The lexer leaves a subshell's parentheses glued to its words, as in `(git commit --amend)`. A word left empty goes.
  const retext = (at, text) => {
    if (text === usable[at].text) return;
    if (!text) {
      usable.splice(at, 1);
      return;
    }
    const source = sourceOf(usable[at]);
    usable[at] = { ...usable[at], text };
    if (source !== null) SOURCES.set(usable[at], source);
  };
  const peelAssignments = () => {
    while (index < usable.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(usable[index].text)) {
      const { text, dynamic, paren } = usable[index];
      const at = text.indexOf('=');
      // The words after an array's unquoted `(`, as in `tools=(cp rm mv)`, are its elements, never looked up as an alias.
      if (paren && text[at + 1] === '(') aliased = false;
      environment.push({ name: text.slice(0, at), value: { text: text.slice(at + 1), dynamic } });
      index += 1;
    }
  };
  // `((rm += 1))` is arithmetic, where `rm` is a variable; `((rm x); y)` is a subshell in another, whose command ends in one `)`.
  const closesTwice = usable.length > 0 && sourceOf(usable.at(-1))?.endsWith('))') === true;
  const isArithmetic = (token) => closesTwice && token !== undefined && sourceOf(token)?.startsWith('((') === true;
  if (usable.length > 0) retext(usable.length - 1, withoutUnmatchedClose(usable.at(-1).text));
  for (;;) {
    if (isArithmetic(usable[index])) aliased = false;
    if (index < usable.length) retext(index, usable[index].text.replace(/^\(+/u, ''));
    const text = usable[index]?.text;
    if (text === '!') negated = true;
    // The name after `for` is a variable. It is not skipped: the list's first item would be read as the command.
    else if (text === 'for') aliased = false;
    // `function f`, `case x in`, and zsh's `repeat 3`: the word after the keyword is a name, a subject, or a count, never
    // the command.
    else if (text === 'function' || text === 'case') index += 1;
    else if (text === 'repeat' && index + 1 < usable.length) {
      index += 1;
      uncertain = true;
    }
    // A word before a bare unquoted `)` or `()` token is a case arm's pattern or a function's name, spaced from its
    // parentheses as in `a ) git push` or `f () { git push; }`; anywhere else a lone parenthesis is a syntax error.
    else if (index + 2 < usable.length && usable[index + 1].closes === true && SPACED_CLOSE.has(usable[index + 1].text)) {
      index += 1;
      uncertain = true;
    }
    // A function head, or a case arm's pattern such as `x)`, `*)`, or `"$x")`, before the command it guards: a word whose
    // last character is an unquoted `)` (`closes`). A quoted `"$(command -v gh)"` ends in `)` too, but it is the program.
    else if (FUNCTION_HEAD.test(text) || (usable[index]?.closes === true && index + 1 < usable.length)) {
      // The command itself follows.
    } else if (!SHELL_WORDS.has(text)) break;
    index += 1;
  }
  peelAssignments();
  for (let guard = 0; guard < WRAPPER_PEEL_LIMIT; guard += 1) {
    const spelled = usable[index]?.text ?? '';
    const wrapper = spelled.split('/').pop();
    if ((wrapper === 'builtin' && BUILTIN_RUNNERS.has(usable[index + 1]?.text)) || (spelled === '-' && index + 1 < usable.length)) {
      if (spelled === '-') uncertain = true;
      aliased = false;
      index += 1;
      continue;
    }
    const recorded = testRunCommand({ program: wrapper, args: usable.slice(index + 1) });
    if (recorded) {
      const next = usable.length - recorded.length;
      if (usable.slice(index, next).some((token) => token.dynamic)) uncertain = true;
      viaCommand = true;
      aliased = false;
      index = next;
      continue;
    }
    if (!WRAPPERS.has(wrapper)) break;
    if (ZSH_MODIFIERS.has(wrapper)) uncertain = true;
    if (wrapper === 'command') viaCommand = true;
    // `command -v` runs nothing, whatever it exits with.
    if (wrapper === 'command' && commandLooksUp(usable.slice(index + 1))) uncertain = true;
    // `time` is a reserved word only when bare; /usr/bin/time is another program.
    if (wrapper === 'time' && spelled !== wrapper) break;
    if (!RESERVED_WRAPPERS.has(spelled) || !isBareWord(usable[index])) aliased = false;
    index += 1;
    // sudo and doas reset the environment by default, so a variable set outside them does not count, unless sudo's
    // -E or --preserve-env keeps it all, or --preserve-env=LIST keeps the ones listed (`keep`).
    let reset = wrapper === 'sudo' || wrapper === 'doas' ? { clear: true, keep: [] } : null;
    if (wrapper === 'rtk') {
      if (usable[index]?.text === 'proxy') index += 1;
      continue;
    }
    if (wrapper === 'coproc') {
      // `coproc NAME { … }`: the name goes, and so does the brace or parenthesis that opens the command.
      if (usable[index + 1]?.text === '{' || usable[index + 1]?.text.startsWith('(')) index += 1;
      if (usable[index]?.text === '{') index += 1;
      if (isArithmetic(usable[index])) aliased = false;
      if (index < usable.length) retext(index, usable[index].text.replace(/^\(+/u, ''));
      continue;
    }
    while (index < usable.length) {
      const token = usable[index];
      if (token.text === '--') {
        index += 1;
        break;
      }
      // `env -` is env's own switch; for any other wrapper a lone `-` is an operand.
      if (token.text === '-' && wrapper !== 'env') break;
      if (!token.text.startsWith('-')) break;
      index += 1;
      const option = wrapperOption(token, WRAPPER_VALUE_FLAGS.get(wrapper) ?? NO_OPTIONS);
      if (reset && wrapper === 'sudo') reset = afterPreserve(reset, token, option);
      if (clearsEnvironment(wrapper, token.text, option)) environment.push({ clear: true });
      if (!option) continue;
      let { value } = option;
      if (value === null) {
        value = usable[index];
        index += 1;
      }
      // With this exit status for a lock another process holds, flock can exit 0 with the command never run.
      if (wrapper === 'flock' && ['-E', '--conflict-exit-code'].includes(option.name) && !(Number(value?.text) > 0)) uncertain = true;
      if (WRAPPER_CHDIR_FLAGS.get(wrapper)?.has(option.name)) chdir = composeChdir(chdir, value);
      // An unset whose name cannot be read may name any variable: read it as emptying the environment.
      if (wrapper === 'env' && ['-u', '--unset'].includes(option.name)) {
        environment.push(value && !value.dynamic ? { name: value.text, value: null } : { clear: true });
      }
      if (wrapper === 'env' && SPLIT_STRING_FLAGS.has(option.name)) {
        const carried = splitStringInvocation(value, depth, usable.slice(index));
        if (carried) {
          return { ...carried, negated: negated || carried.negated, uncertain: uncertain || carried.uncertain,
            viaCommand: viaCommand || carried.viaCommand, aliasWord: null, chdir: composeChdir(chdir, carried.chdir),
            environment: [...environment, ...carried.environment] };
        }
      }
    }
    if (reset) environment.push(reset);
    // timeout's duration comes before the command; take it by position, since strtod accepts too many spellings.
    if (wrapper === 'timeout' && index < usable.length) index += 1;
    if (wrapper === 'flock' && index < usable.length) {
      // The lock file comes first; `flock FILE -c CMD` runs CMD as `sh -c` would.
      index += 1;
      if (['-c', '--command'].includes(usable[index]?.text)) {
        usable.splice(index, 1, { text: 'sh', dynamic: false }, { text: '-c', dynamic: false });
        break;
      }
    }
    peelAssignments();
  }
  const word = usable[index]?.text ?? '';
  const program = word.split('/').pop() ?? '';
  const args = usable.slice(index + 1);
  const unread = testRunUnread({ program, args });
  if (unread) {
    // The lexer gives a backtick substitution no text, and a rule passes over a segment with no program.
    const built = unread.text || '`';
    return { program: built, word: built, dynamic: true, args: args.slice(args.indexOf(unread) + 1), negated, uncertain, viaCommand,
      aliasWord: null, chdir, environment, behind: { program, args } };
  }
  const aliasWord = aliased && isBareWord(usable[index]) ? word : null;
  return { program, word, dynamic: usable[index]?.dynamic === true, args, negated, uncertain, viaCommand, aliasWord, chdir, environment, behind: null };
}

// Whether `command`, given `args`, only describes a program, as with -v or -V, and runs none.
const COMMAND_LOOKUP = /^-[pvV]*[vV][pvV]*$/u;
export function commandLooksUp(args) {
  for (const token of args) {
    if (token.dynamic || !token.text.startsWith('-') || token.text === '--') return false;
    if (COMMAND_LOOKUP.test(token.text)) return true;
  }
  return false;
}

// The builtins that set or export a shell variable named in their arguments.
const DECLARERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);

// Whether readInvocation's { program, args, environment } sets the variable `name`: a prefix assignment or env gives it
// a value (an unset does not), or export, declare, typeset, local, or readonly names it, bare or as `name=value`, also
// when `builtin` runs it. A quoted argument of any other program, or a comment, sets nothing.
export function assignsVariable({ program, args = [], environment = [] }, name) {
  if (environment.some((change) => change.name === name && change.value !== null)) return true;
  let words = args;
  if (program === 'builtin' && DECLARERS.has(args[0]?.text)) words = args.slice(1);
  else if (!DECLARERS.has(program)) return false;
  return words.some((token) => token.text === name || token.text.startsWith(`${name}=`));
}

// Whether readInvocation's { program, args, environment } changes the variable `name` for what it runs: it sets it
// (assignsVariable), or removes it, by `env -u` or `--unset`, by an environment `env -i` or `sudo` empties without
// keeping it, or by `unset`, also when `builtin` runs it. An `unset` of a word built from a variable may name any.
export function changesVariable(invocation, name) {
  if (assignsVariable(invocation, name)) return true;
  const { program, args = [], environment = [] } = invocation;
  if (environment.some((change) => change.name === name || (change.clear === true && !(change.keep ?? []).includes(name)))) return true;
  let words = args;
  if (program === 'builtin' && args[0]?.text === 'unset') words = args.slice(1);
  else if (program !== 'unset') return false;
  return words.some((token) => token.dynamic || token.text === name);
}

// Every variable readInvocation's { program, args, environment } changes for what it runs, as changesVariable reads a
// change: each by its name, and `*` for one it cannot name, such as `env -i`, a `sudo` reset, or an `unset` or `export`
// of a word built from a variable.
export function changedVariables({ program, args = [], environment = [] }) {
  const out = environment.map((change) => (typeof change.name === 'string' ? change.name : '*'));
  let words = [];
  if (program === 'builtin' && (DECLARERS.has(args[0]?.text) || args[0]?.text === 'unset')) words = args.slice(1);
  else if (DECLARERS.has(program) || program === 'unset') words = args;
  for (const token of words) {
    if (token.dynamic) out.push('*');
    else if (!token.text.startsWith('-')) out.push(token.text.split('=')[0]);
  }
  return out;
}

// sudo's environment reset after one of its option words: none for -E or a bare --preserve-env, which keep it all;
// --preserve-env=LIST adds the names it lists to `keep`, and a list the rule cannot read keeps none.
function afterPreserve(reset, { text, dynamic }, option) {
  if (isLongOption(text, '--preserve-env', '--preserve-e')) {
    const at = text.indexOf('=');
    if (at === -1) return null;
    if (dynamic) return reset;
    return { ...reset, keep: [...reset.keep, ...text.slice(at + 1).split(',')] };
  }
  if (text.startsWith('--')) return reset;
  const end = option ? text.indexOf(option.name[1], 1) : text.length;
  return text.slice(1, end).includes('E') ? null : reset;
}

// Whether a wrapper's option word empties the environment: env's `-`, `-i`, and `--ignore-environment`, and bash's
// `exec -c`, alone or in a cluster before the option that takes a value (`option`, as wrapperOption reads it).
const CLEAR_SWITCH = new Map([['env', 'i'], ['exec', 'c']]);
function clearsEnvironment(wrapper, text, option) {
  if (!CLEAR_SWITCH.has(wrapper)) return false;
  if (wrapper === 'env' && (text === '-' || isLongOption(text, '--ignore-environment', '--ignore-e'))) return true;
  if (text.startsWith('--')) return false;
  const end = option ? text.indexOf(option.name[1], 1) : text.length;
  return text.slice(1, end).includes(CLEAR_SWITCH.get(wrapper));
}

// The option of a wrapper's option word that takes a value, as { name, value }: the value is a token when the word
// carries it (`--chdir=src`, `-Csrc`, `-iCsrc`), and null when it is the next word (`-C src`, `-iC src`). Null for a word
// of switches only.
function wrapperOption({ text, dynamic }, valueFlags) {
  if (text.startsWith('--')) {
    const equals = text.indexOf('=');
    const written = equals === -1 ? text : text.slice(0, equals);
    // getopt_long takes an unambiguous prefix of a long option: `env --un=X` is `--unset=X`.
    const longs = [...valueFlags].filter((flag) => flag.startsWith('--') && flag.startsWith(written));
    const name = valueFlags.has(written) ? written : longs.length === 1 && written.length > 2 ? longs[0] : null;
    if (!name) return null;
    return { name, value: equals === -1 ? null : { text: text.slice(equals + 1), dynamic } };
  }
  const { value } = readShortOptions(text, valueFlags);
  if (!value) return null;
  return { name: value.option, value: value.attached === null ? null : { text: value.attached, dynamic } };
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

// Mode selection is separate from knowing what an operand expands to. Borrow the original normalized token:
// dynamic inline code is still an identified inline operand; a dynamic option cannot select a known mode.
export function shellExecution({ program, args }) {
  if (!SHELLS.has(program)) return { kind: 'none', operand: null };
  let inline = false;
  let stdin = false;
  let i = 0;
  for (; i < args.length; i += 1) {
    const token = args[i];
    if (token.dynamic) {
      if (inline) break;
      if (stdin) return { kind: 'stdin', operand: null };
      return { kind: 'unknown', operand: token, reason: 'dynamic-mode' };
    }
    const { text } = token;
    if (text === '--' || text === '-') {
      i += 1;
      break;
    }
    if (/^[-+][a-zA-Z]+$/u.test(text)) {
      for (let at = 1; at < text.length; at += 1) {
        const flag = text[at];
        inline ||= text[0] === '-' && flag === 'c';
        stdin ||= text[0] === '-' && flag === 's';
        if (flag !== 'o' && !(flag === 'O' && (program === 'bash' || program === 'sh'))) continue;
        // Zsh/Ksh attach the name; Bash/sh/Dash consume one argument per value letter.
        if ((program === 'zsh' || program === 'ksh') && at + 1 < text.length) break;
        if (args[i + 1]) i += 1; // No name left is the option-display form, followed by stdin.
      }
    } else if (/^[-+]\S/u.test(text)) continue;
    else break;
  }
  const operand = args[i] ?? null;
  if (inline) return operand ? { kind: 'inline', operand } : { kind: 'unknown', operand, reason: 'missing-operand' };
  if (stdin || !operand) return { kind: 'stdin', operand: null };
  if (operand.dynamic) return { kind: 'unknown', operand, reason: 'dynamic-mode' };
  return { kind: 'script', operand };
}

// Compatibility projections do not certify that the selected code is static or that unread input is safe.
export function inlineShellOperand(invocation) {
  const mode = shellExecution(invocation);
  return mode.kind === 'inline' ? mode.operand : null;
}

// The command line a `sh -c "<string>"` runs, including dynamic text and the empty string. Metadata-sensitive readers
// use inlineShellOperand; this compatibility view does not decide whether the text is statically executable.
export function inlineShellCommand(invocation) {
  return inlineShellOperand(invocation)?.text ?? null;
}

// Whether readInvocation's { program, args } is a shell that reads its commands from its input: one given no `-c` and
// no script, as in `bash <<'EOF'` or `sh -s <<< "cmd"`, so a heredoc or here-string fed to it holds command lines.
export function readsShellInput(invocation) {
  return shellExecution(invocation).kind === 'stdin';
}

// Programs that run a script, and the script paths that are aidrian: the plugin's cli.mjs, or its bin/aidrian.
const SCRIPT_RUNNERS = new Set(['node', 'nodejs', 'bun']);
const AIDRIAN_SCRIPT = /(?:^|\/)(?:cli\.mjs|aidrian)$/u;

// The words after the program that make an aidrian command, from readInvocation's { program, args }, or null when the
// invocation is not aidrian: run as `aidrian` by any path, or by a runner, whose options may take values, with the plugin's
// cli.mjs or bin/aidrian among its arguments.
export function aidrianArgs({ program, args }) {
  if (program === 'aidrian') return args;
  if (!SCRIPT_RUNNERS.has(program)) return null;
  const script = args.findIndex((token) => AIDRIAN_SCRIPT.test(token.text));
  return script === -1 ? null : args.slice(script + 1);
}

// The words of the command `aidrian test run -- <command>` runs (lib/test-run.mjs), from readInvocation's
// { program, args }, or null for any other invocation: one with an option, no `--`, or no command, which aidrian refuses.
const TEST_RUN = ['test', 'run', '--'];
export function testRunCommand(invocation) {
  const own = testRunnerArgs(invocation);
  if (!own || own.length <= TEST_RUN.length) return null;
  return TEST_RUN.every((word, at) => own[at].text === word) ? own.slice(TEST_RUN.length) : null;
}

// aidrian's own words (aidrianArgs) where `test run` may run a command, else null. A runner counts only with aidrian's
// script as its first word, or after the one word it takes there and hands on as no option (RUNNER_LEAD): aidrian refuses
// to run a test for a node given options, and what a script before it does with these words is unknown, so there the
// runner stays the program a rule judges.
const RUNNER_LEAD = new Map([['node', '--'], ['nodejs', '--'], ['bun', 'run']]);
function testRunnerArgs({ program, args }) {
  const own = aidrianArgs({ program, args });
  if (!own || program === 'aidrian') return own;
  const before = args.length - own.length - 1;
  return before === 0 || (before === 1 && args[0].text === RUNNER_LEAD.get(program)) ? own : null;
}

// The word that hides what `aidrian test run` runs, or null: its `run` or `--` when the shell builds it, as in
// `aidrian test run $'--' <command>`, since aidrian gets the word the shell made; or the `--` of a wrapper
// readInvocation left in place at WRAPPER_PEEL_LIMIT.
function testRunUnread(invocation) {
  const own = testRunnerArgs(invocation);
  if (!own) return null;
  const at = TEST_RUN.findIndex((word, i) => own[i]?.text !== word);
  if (at === -1) return own.length > TEST_RUN.length ? own[TEST_RUN.length - 1] : null;
  return at > 0 && (own[at]?.dynamic || own[at]?.expands) ? own[at] : null;
}

// The programs that run their arguments, or a string among them, as a command: `xargs`, `find -exec`, `watch`, `script`,
// `parallel`, `arch` (macOS's, which runs its command under another architecture), and a shell the walk does not read,
// such as `fish -c`. A shell the walk reads, such as `sh -c`, is not one: walkCommands reads its body as commands.
export const CARRIERS = new Set(['xargs', 'find', 'watch', 'script', 'parallel', 'arch', 'fish', 'csh', 'tcsh', 'mksh', 'yash', 'nu', 'elvish', 'xonsh', 'pwsh', 'powershell']);
// Package runners that run a package's program with the words after it, and the subcommands that make one of a manager,
// or of an interpreter that runs code given on the command line (`deno eval`).
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const RUNNER_SUBCOMMANDS = new Map([['npm', ['exec', 'x']], ['pnpm', ['exec', 'dlx']], ['yarn', ['exec', 'dlx']], ['bun', ['x']], ['deno', ['eval']]]);

// Whether one of `subcommands` is the manager's subcommand among `words`, the words after it. Options come before the
// subcommand, and one may take the next word as its value (`npm -w a -w b exec`, `yarn --cwd . --silent dlx`), so a word
// right after an option without `=` may be a value; the first word that cannot be one is the subcommand.
function runsSubcommand(words, subcommands = []) {
  for (const [i, word] of words.entries()) {
    if (word.startsWith('-')) continue;
    if (subcommands.includes(word)) return true;
    const before = words[i - 1];
    if (!before?.startsWith('-') || before.includes('=')) return false;
  }
  return false;
}

// The words of an invocation whose program runs them, or a string among them, as a command no rule reads as one, joined
// by spaces, or null for any other: a carrier (CARRIERS), a package runner (`npx`, `bunx`, `npm exec`, also after the
// manager's options and their values, as `npm -w a --yes exec`), an interpreter given inline code (INTERPRETERS, such as
// `node -pe`, `python3 -c`, or `perl5.34 -e`, and `deno eval`), and a program word the shell builds at run time (`$A …`, `"$(command -v aidrian)" …`). A rule that guards
// one command refuses such an invocation when the text names that command.
export function carriedText({ program, dynamic = false, args = [] }) {
  const words = args.map((token) => token.text);
  const options = interpreterOf(program)?.options;
  const carries = dynamic || CARRIERS.has(program) || PACKAGE_RUNNERS.has(program) || runsSubcommand(words, RUNNER_SUBCOMMANDS.get(program)) ||
    (options !== undefined && words.some((word) => givenCode(word, options) !== undefined));
  return carries ? words.join(' ') : null;
}

// Git global options that take the next token as their value.
export const GIT_VALUE_GLOBALS = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

// A segment's git subcommand, the tokens after it, and the git global options before it; null when the segment does
// not run git, or a dynamic token hides the subcommand.
export function readGit(segment) {
  const { program, args } = readInvocation(segment);
  if (program !== 'git') return null;
  const globals = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.dynamic) return null;
    if (GIT_VALUE_GLOBALS.has(token.text)) {
      globals.push(token, ...(args[i + 1] ? [args[i + 1]] : []));
      i += 1;
      continue;
    }
    if (token.text.startsWith('-')) {
      globals.push(token);
      continue;
    }
    return { subcommand: token.text, rest: args.slice(i + 1), globals };
  }
  return null;
}

// The options in one short-option word (`-abc`, never `--abc`), read as getopt reads it: -a, -b, -c, up to the first
// option in `valueFlags`, which takes the rest of the word (`-uroot`) or, when none is left, the next word (`-nu root`),
// or the first in `restFlags`, which takes only the rest of the word (GNU `sed -i.bak`). Returns { options, value }:
// each option as `-x`, and the one that takes a value as { option, attached }, where `attached` is the rest of the word,
// or null when the value is the next word.
export function readShortOptions(text, valueFlags, restFlags = NO_OPTIONS) {
  const options = [];
  for (let i = 1; i < text.length; i += 1) {
    const option = `-${text[i]}`;
    const rest = text.slice(i + 1);
    options.push(option);
    if (restFlags.has(option)) return { options, value: { option, attached: rest } };
    if (valueFlags.has(option)) return { options, value: { option, attached: rest === '' ? null : rest } };
  }
  return { options, value: null };
}

// Interpreters, by `name`, and the `options` that hand them code on the command line, a short one also inside a cluster
// (`python3 -Bc`, `perl -wle`). node takes `-pe` as one option, so its code is the next word, not `e`.
export const INTERPRETERS = [
  { name: 'python', program: /^python[\d.]*$/u, options: ['-c'] },
  { name: 'node', program: /^(?:node|nodejs|bun)$/u, options: ['-e', '-p', '-pe', '--eval', '--print'] },
  { name: 'perl', program: /^perl[\d.]*$/u, options: ['-e', '-E'] },
  { name: 'ruby', program: /^ruby[\d.]*$/u, options: ['-e'] },
];
export const interpreterOf = (program) => INTERPRETERS.find((each) => each.program.test(program));

// The code the word gives when it is one of `options`, or, for a short one, a cluster of short options that holds it, as
// `-Bc` holds `-c`: the rest of the word, as in `--eval=<code>`, `-c<code>`, or `-Bc<code>`, or null when the code is the
// next word. Undefined when the word gives none.
export function givenCode(word, options) {
  if (options.includes(word)) return null;
  const long = options.find((option) => option.startsWith('--') && word.startsWith(`${option}=`));
  if (long) return word.slice(long.length + 1);
  if (!/^-[^-]/u.test(word)) return undefined;
  const { value } = readShortOptions(word, new Set(options.filter((option) => /^-\w$/u.test(option))));
  return value ? value.attached : undefined;
}

// Whether `text` is the long option `option`, or a prefix of it no shorter than `shortest`, with or without `=value`.
// git and getopt_long take any unambiguous prefix, so `git commit --no-veri` is `--no-verify`.
export function isLongOption(text, option, shortest) {
  const name = text.split('=', 1)[0];
  return name.startsWith(shortest) && option.startsWith(name);
}

const CHANGES_DIRECTORY = new Set(['cd', 'pushd', 'popd']);

// The shell that runs a command and expands its words, as walkCommands and bash-writes.mjs bashWrites read it:
// { text, parent, start }. `text` is the command line that shell reads, `parent` the shell that started it, null for the
// line's first shell, and `start` the environment changes of the call that started it (readInvocation `environment`), as
// `env -i` in `env -i bash -c '…'`. A command substitution, a subshell, and `eval` run in the shell they stand in; an
// `sh -c` string, or a heredoc or here-string fed to a shell, runs in a shell of its own. expand-known.mjs reads from it
// which variables that shell has.
export const lineShell = (text) => ({ text, parent: null, start: [] });
export const innerShell = (parent, text, start) => ({ text, parent, start: start ?? [] });

// Every command a command line runs, in the order it runs, nested ones included: the body of each command substitution
// (before the command that owns it), each `sh -c "<string>"` and `eval` string, and each command line a heredoc or
// here-string feeds a shell. Each is { segment, invocation, folder, shell, line, inputs, heredocs, scope, opens, unread? }: `folder` is the folder it runs in, from `cwd`,
// or null when it cannot be known, and `shell` the folder of the shell that runs it, where its redirects open, known as
// `chained` is below, or null; `line` is the command line it was read from; `inputs` the heredoc bodies and
// here-string words fed to its input; `heredocs` its heredocs alone, as { body, expands, fd? }. A leading `cd <dir> &&` moves the folder; any other directory change (in a subshell, a pipe,
// after `;` or `||`, a second one) leaves it unknown for the commands after it. With `enters`, a predicate on a folder,
// a line that opens with a plain `cd <absolute folder>` that `;` or a newline ends (plainCd) moves it too, when
// `enters` says a `cd` to that folder cannot fail, since after a failed one the commands run in the old folder: a
// reader of display data, never a guard, passes it.
// A wrapper's own directory (`env -C`)
// and git's `-C` apply to their command only. Directory changes themselves are left out.
// `chained` is the folder the command runs in whenever it runs at all, for a rule that asks which project a command
// answers to. It follows a `cd` only when every link from that `cd` to the command is `&&` in the same shell, as in
// `x; cd /y && gh`, where the command runs only once that `cd` worked. Past a `;`, newline, `||`, pipe, `&`, `!`, or
// subshell boundary it is null, and the rule falls back on its default; so it is for a `cd` that may not run in this shell:
// one after `||` or in a pipe, negated, in a subshell, under a wrapper such as `env` or `command`, or marked `uncertain`
// (readInvocation), which also leaves `folder` unknown, as `command` does.
// `scope` is the shell that expands its words (lineShell), and `opens` the shells it starts whose command lines were read.
// `unread` is the text of the commands a shell or `eval` runs that the walk could not read as command lines: what a pipe
// feeds a shell (`echo 'git push' | bash`) with the shell itself, a shell's script or unreadable options, or a body
// nested past SUBSTITUTION_DEPTH_LIMIT. A rule that must not miss a command fails closed on it when it names one.
export function walkCommands(command, cwd, { enters = null, physicalOverrides = false } = {}) {
  const out = [];
  const walk = (line, start, depth, chainStart, scope) => {
    const { segments, separators, substitutions, ends, heredocs, spans } = lexSegments(line);
    // Whether the body was walked: past the depth limit it is not. It runs in the shell `within`.
    const nested = (body, folder, chainFolder, within = scope) => {
      if (depth >= SUBSTITUTION_DEPTH_LIMIT) return false;
      walk(body, folder, depth + 1, chainFolder, within);
      return true;
    };
    // Segment `index` with the segments that pipe into it, as written, then the heredoc bodies those segments read:
    // a body sits past its segment's span, and `cat <<'EOF' | bash` feeds the shell that body.
    const piped = (index) => {
      let first = index;
      while (first > 0 && (separators[first - 1] === '|' || separators[first - 1] === '|&')) first -= 1;
      const bodies = heredocs.filter((each) => each.segment !== null && each.segment >= first && each.segment < index).map((each) => each.body);
      return [line.slice(spans[first][0], spans[index][1]), ...bodies].join('\n');
    };
    let here = start;
    let chain = chainStart;
    // Whether a `cd` on this line touched `chain`: until one does, nothing on the line can break it.
    let moved = false;
    const breakChain = () => {
      chain = moved ? null : chainStart;
    };
    segments.forEach((segment, index) => {
      const after = separators[index - 1];
      const invocation = readInvocation(segment);
      // In any word: a redirect can follow the parenthesis that ends a subshell, as in `(cd x) > log`.
      const holds = (paren) => segment.some((token) => token.paren && token.text.includes(paren));
      if ((index > 0 && after !== '&&') || holds('(') || invocation.negated) breakChain();
      for (const body of substitutions.slice(ends[index - 1] ?? 0, ends[index])) nested(body, here, chain);
      const closes = holds(')');
      if (CHANGES_DIRECTORY.has(invocation.program)) {
        const leading = index === 0 && separators[0] === '&&' && !holds('(') && !invocation.uncertain && !invocation.viaCommand;
        // The word plainCd reads off the line is both the folder `enters` checks and the one the commands after it run in.
        const word = enters !== null && index === 0 && !leading ? plainCd(line) : null;
        if (leading) here = folderAfter(start, invocation);
        else here = word !== null && enters(word) ? folderAfter(start, { program: 'cd', args: [{ text: word, dynamic: false }] }) : null;
        const movesThisShell = !closes && !invocation.negated && !invocation.uncertain && !invocation.viaCommand && !runsInOwnProcess(segment) && !['||', '|', '|&'].includes(after);
        chain = movesThisShell ? folderAfter(chain, invocation) : null;
        moved = true;
        return;
      }
      let folder = invocation.chdir ? folderAfter(here, { program: 'cd', args: [invocation.chdir] }, physicalOverrides) : here;
      let chained = invocation.chdir ? folderAfter(chain, { program: 'cd', args: [invocation.chdir] }, physicalOverrides) : chain;
      if (invocation.program === 'git') {
        const { args } = invocation;
        for (let i = 0; i < args.length && args[i].text.startsWith('-'); i += 1) {
          if (args[i].text === '-C') {
            folder = folderAfter(folder, { program: 'cd', args: [args[i + 1]] }, physicalOverrides);
            chained = folderAfter(chained, { program: 'cd', args: [args[i + 1]] }, physicalOverrides);
          }
          if (GIT_VALUE_GLOBALS.has(args[i].text)) i += 1;
        }
      }
      const own = heredocs.filter((each) => each.segment === index).map(({ body, expands, fd }) => ({ body, expands, ...(fd === undefined ? {} : { fd }) }));
      const inputs = [
        ...own.map((each) => each.body),
        ...segment.flatMap((token, at) => (token.operator && token.text === '<<<' && segment[at + 1] ? [segment[at + 1].text] : [])),
      ];
      // A redirect is opened by the shell, before any wrapper runs: it resolves in `shell`, never in `env -C`'s or git's
      // -C folder, and only where the shell is whenever the command runs at all (`chain`), since a `cd` that failed
      // leaves the shell where it was.
      const entry = { segment, invocation, folder, shell: chain, chained, line, inputs, heredocs: own, scope, opens: [] };
      out.push(entry);
      const unread = [];
      // A shell this command starts, with the environment changes of its call.
      const opened = (body) => {
        const inner = innerShell(scope, body, invocation.environment);
        if (!nested(body, folder, chained, inner)) return false;
        entry.opens.push(inner);
        return true;
      };
      // eval joins its words with spaces and runs the result as a command line; a leading `--` only ends its options.
      const evalWords = invocation.program === 'eval' ? invocation.args.slice(invocation.args[0]?.text === '--' ? 1 : 0) : [];
      const evaluated = evalWords.length > 0 ? evalWords.map((token) => token.text).join(' ') : null;
      const mode = shellExecution(invocation);
      const inner = mode.kind === 'inline' ? mode.operand.text : evaluated;
      if (inner !== null) {
        if (!(mode.kind === 'inline' ? opened(inner) : nested(inner, folder, chained))) unread.push(inner);
      } else if (mode.kind !== 'none') {
        if (mode.kind === 'stdin' && inputs.length > 0) {
          for (const body of inputs) if (!opened(body)) unread.push(body);
        } else if (mode.kind === 'unknown') unread.push(inputs.join('\n') || piped(index) || 'shell execution mode unresolved');
        else unread.push(piped(index));
      }
      if (unread.length) entry.unread = unread.join('\n');
      if (closes) breakChain();
    });
    for (const body of substitutions.slice(ends.at(-1) ?? 0)) nested(body, here, chain);
  };
  walk(command, cwd, 0, cwd, lineShell(command));
  return out;
}

// Whether a directory change sits under a wrapper that gives it a process of its own, as `env cd x` does, so this shell
// stays where it was. `time` runs it in this shell; `command` is read from readInvocation's `viaCommand`.
function runsInOwnProcess(segment) {
  const at = segment.findIndex((token) => CHANGES_DIRECTORY.has(path.basename(token.text.replace(/^\(+/u, ''))));
  return segment.slice(0, at).some(({ text }) => WRAPPERS.has(path.basename(text)) && text !== 'command' && text !== 'time');
}

// The folder of a line that opens with `cd <folder>` and then `;` or a newline, read off the line's own text, never the
// lexer's tokens: after any blank or comment lines, spaces or tabs only, `cd`, one unquoted word of plain characters (PLAIN_WORD), absolute and as
// path.normalize writes it, so no `.` or `..` part, then `;`, or a newline after an optional comment. Any other character
// before that end, such as an option, a redirection, a heredoc, a carriage return, or a no-break space, which the shell
// keeps in a word, gives null. So a `cd` that `enters` finds that folder of cannot have failed on another part of its
// own segment, and it runs in this shell, never in a function body or a coprocess.
const PLAIN_CD = /^(?:[ \t]*(?:#[^\n]*)?\n)*[ \t]*cd[ \t]+([A-Za-z0-9_@%+=:,./-]+)(?:[ \t]*;|(?:[ \t]+#[^\n]*)?[ \t]*\n)/u;
function plainCd(line) {
  const word = PLAIN_CD.exec(line)?.[1];
  return word && path.isAbsolute(word) && path.normalize(word) === word ? word : null;
}

// The folder a `cd`, `pushd`, or `popd` invocation reaches from `here`, or null when it cannot be known: a word the shell
// expands, more than one operand (zsh's `cd old new` replaces old with new), or a relative name under its own `CDPATH=`.
// It is the physical folder, as the kernel resolves a file's `..` from it: `cd link && cat ../f` reads beside the link's
// target. A folder that does not exist is returned as written; a rule that needs it to exist checks.
function folderAfter(here, { program, args, environment = [] }, physical = false) {
  if (program === 'popd') return null;
  const operands = args.filter((token) => !token || token.dynamic || !token.text.startsWith('-'));
  if (operands.length !== 1) return null;
  const [to] = operands;
  if (!to || to.dynamic || to.expands || to.text.startsWith('~')) return null;
  if (environment.some((each) => each.name === 'CDPATH') && !/^(?:\/|\.\.?(?:\/|$))/u.test(to.text)) return null;
  if (!path.isAbsolute(to.text) && here === null) return null;
  if (physical) {
    try {
      // Join without normalizing: the filesystem must follow a symlink before evaluating a subsequent `..`.
      return realpathSync.native(path.isAbsolute(to.text) ? to.text : `${here}${path.sep}${to.text}`);
    } catch {
      return null;
    }
  }
  const reached = path.resolve(here ?? '/', to.text);
  try {
    return realpathSync(reached);
  } catch {
    return reached;
  }
}

// `text` with what the shell takes out of its words, for a rule's quick look at a command line, or at text fed to a shell,
// before or instead of a full read: a backslash and the newline after it (a line continuation) dropped, then every quote and
// backslash. So `r\<newline>eady`, `r""eady`, and `r\e\a\d\y` each read `ready`. It takes out more than the shell does,
// a quoted backslash too, so a quick look finds every spelling the shell runs, and the full read decides.
export const shellPlain = (text) => text.replaceAll('\\\n', '').replace(/["'\\]/gu, '');

// Whether a dynamic token stays one word whatever it holds: quoted, and no glob or list expansion in any spelling, as
// `"$@"`, `"${@}"`, `"${@:2}"`, `"${a[@]}"`, their `*` forms, or a name list such as `"${!a@}"` or `"${!a[@]}"`, which a rule
// never takes for one word.
export const quotedScalar = ({ text, dynamic, splits, expands }) =>
  dynamic && !splits && !expands && /[$`]/u.test(text) && !/\$\{?[@*]|\[[@*]\]|\$\{![^}]*[@*]\}/u.test(text);

// A token written back as a shell word that reads as the same word, for a deny reason that hands back a command to run:
// bare when it is plain, in double quotes when it expands a variable, in single quotes otherwise. null when the lexer
// kept too little to write it back: an unquoted `$(…)` or backtick body.
const PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/u;
export function shellWord({ text, dynamic, substituted }) {
  if (substituted) return null;
  if (dynamic && /[$`]/u.test(text)) return `"${text.replace(/["\\]/gu, (ch) => `\\${ch}`)}"`;
  if (dynamic || PLAIN_WORD.test(text)) return text;
  return `'${text.replaceAll("'", () => "'\\''")}'`;
}

// A segment's redirections written back, each as its fd, operator, and target, such as `2>/dev/null` or `2>&1`.
export function shellRedirections(segment) {
  const out = [];
  for (let i = 0; i < segment.length; i += 1) {
    const token = segment[i];
    if (!token.operator) continue;
    const target = segment[i + 1];
    const operator = `${token.fd ?? ''}${token.text}`;
    if (target?.fdDup) out.push(`${operator}${target.text}`);
    else if (target) out.push(`${operator}${shellWord(target) ?? target.text}`);
    i += 1;
  }
  return out;
}

// `text` cut to a window around [start, end) when it is longer than `limit`, with `…` where it was cut.
export function excerpt(text, start, end, limit = 600) {
  if (text.length <= limit) return text;
  const margin = Math.max(40, Math.floor((limit - (end - start)) / 2));
  const from = Math.max(0, start - margin);
  const to = Math.min(text.length, end + margin);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}
