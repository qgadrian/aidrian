// Every case this suite skips says which class of skip it is, so a machine that cannot meet a prerequisite reads the
// prerequisite in the run summary instead of "for another reason" (scripts/run-failures.mjs, docs/test-processes.md).
//
// A skip gate here is a `skip:` option of a case and a `t.skip(...)` call. Its reason carries its class's tag, SKIP_OFF,
// SKIP_UNAVAILABLE, or SKIP_REQUIRES, which this check reads from the source: a boolean gate, such as
// `{ skip: process.platform === 'win32' }`, and an untagged string carry no class, so the summary gives them none and
// names their file instead. The check reads a gate written as a name too, such as a file's own options constant or
// `skipUnless`, and follows that declaration for the tag.
//
// It reads source, not a run, so it holds for the cases this machine never skips. Its limits: it reads a gate from the
// line it starts on, after that line's quoted strings are taken out, so a gate split across lines, or written as a
// literal `'requires: '` rather than the exported tag, reads as untagged; DATA names the files whose `skip:` is data,
// a test file's source or a reporter's events, rather than a gate of their own, and this file, which writes gates as
// text. A reason a case fills in as it runs, such as the shell a row is written for, is read with that hole filled by a
// plain word, so the check holds for the words the source itself writes.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { SKIP_OFF, SKIP_REQUIRES, SKIP_UNAVAILABLE, formatSummary, skipOf } from '../scripts/run-failures.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const DATA = new Set(['ci-workflow.test.mjs', 'run-failures.test.mjs', 'run-tests.test.mjs', path.basename(import.meta.filename)]);
// A value that skips nothing, so it needs no reason. A case's gate is a boolean or a string, so a value that opens a
// list is a `skip` field of this repository's own data, such as a worktree cleanup plan, and no gate at all.
const RUNS = new Set(['false', 'null', 'undefined']);
const DATA_VALUE = /^\[/u;
// Where a case's gate is written: in the `test(` call itself, in the options object alone on the line that follows its
// name, or in the declaration or the return of the options a case is given. A `skip` field anywhere else is data.
const GATE = [/\b(?:test|it)\(/u, /^\s*(?:const|let|var|return)\b/u, /^\s*\{/u];
const TAGGED = /\bSKIP_(?:OFF|UNAVAILABLE|REQUIRES)\b/u;
const NAMED = /^!?([A-Za-z_$][\w$]*)/u;
const files = () => readdirSync(HERE).filter((name) => name.endsWith('.mjs')).sort();
const source = (name) => readFileSync(path.join(HERE, name), 'utf8');

// A line with its line comment and its whole single- and double-quoted strings taken out, so a gate written inside one
// is no gate. A quote with no partner on the line, as a template literal's text or a regular expression may hold, is
// left alone rather than swallowing the rest.
const bare = (line) => line
  .replace(/'(?:\\.|[^'\\])*'/gu, "''")
  .replace(/"(?:\\.|[^"\\])*"/gu, '""')
  .replace(/\/\/.*$/u, '');

// The gate's value: the text after `skip:` up to the comma or the brace that ends it, with nothing of a nested call,
// template, or object cut short.
function valueOf(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if ('([{`'.includes(char)) depth += 1;
    else if (')]}`'.includes(char)) {
      if (depth === 0) return text.slice(0, i);
      depth -= 1;
    } else if (char === ',' && depth === 0) return text.slice(0, i);
  }
  return text;
}

// The text of the declaration a gate names, from its first line to the statement or block it ends with.
function declaration(text, name) {
  const at = new RegExp(String.raw`^\s*(?:export\s+)?(?:const|let|var|(?:async\s+)?function)\s+${name}\b`, 'mu').exec(text);
  if (!at) return '';
  let depth = 0;
  for (let i = at.index; i < text.length; i += 1) {
    if ('([{'.includes(text[i])) depth += 1;
    else if (')]}'.includes(text[i])) depth -= 1;
    if (depth === 0 && (text[i] === ';' || text[i] === '}')) return text.slice(at.index, i + 1);
  }
  return text.slice(at.index);
}

// Every gate of a file that carries no class: { at, gate }.
function untagged(name) {
  const text = source(name);
  const found = [];
  text.split('\n').forEach((line, index) => {
    const at = `test/${name}:${index + 1}`;
    const plain = bare(line);
    for (const match of GATE.some((where) => where.test(plain)) ? plain.matchAll(/\bskip:/gu) : []) {
      const gate = valueOf(plain.slice(match.index + match[0].length)).trim();
      const named = NAMED.exec(gate)?.[1];
      const read = TAGGED.test(gate) || (named && TAGGED.test(declaration(text, named)));
      if (!RUNS.has(gate) && !DATA_VALUE.test(gate) && !read) found.push({ at, gate });
    }
    // A `t.skip(reason)` call reads its reason from the line as it is written: its string is the reason itself.
    for (const match of line.matchAll(/\.skip\(\s*(?<gate>[^)]*)/gu)) {
      if (match.groups.gate !== '' && !TAGGED.test(match.groups.gate)) found.push({ at, gate: `.skip(${match.groups.gate}` });
    }
  });
  return found;
}

test('every skip gate in this suite carries its class`s tag, so no skipped case falls to another reason', () => {
  const found = files().filter((name) => !DATA.has(name)).flatMap((name) => untagged(name));
  assert.deepEqual(found, [], `these gates carry no class:\n${found.map(({ at, gate }) => `  ${at}: ${gate}`).join('\n')}`);
});

test('the reasons this suite writes reach the run summary, each under its own class', () => {
  const reasons = files().filter((name) => !DATA.has(name)).flatMap((name) => [...source(name).matchAll(/\$\{SKIP_(?<tag>OFF|UNAVAILABLE|REQUIRES)\}(?<reason>[^`]*)`/gu)]
    .map(({ groups }) => ({ file: path.join(HERE, name), tag: groups.tag, reason: groups.reason.replaceAll(/\$\{[^}]*\}/gu, 'zsh') })));
  assert.ok(reasons.length > 20, 'the suite writes tagged reasons');
  const tags = { OFF: SKIP_OFF, UNAVAILABLE: SKIP_UNAVAILABLE, REQUIRES: SKIP_REQUIRES };
  const read = reasons.map(({ file, tag, reason }) => ({ written: reason, ...skipOf({ file, skip: `${tags[tag]}${reason}` }, { root: ROOT }) }));
  // Each reason is a reason's own words: short, plain, and with no private path in it, so the summary keeps it.
  assert.deepEqual(read.filter(({ written, reason }) => written !== reason), [], 'every reason reaches the summary as written');
  assert.deepEqual(read.filter(({ why }) => why === 'other'), [], 'no reason this suite writes falls to another reason');
  // A run that met none of the prerequisites names them, most cases first, rather than counting their files.
  const requires = read.filter(({ why }) => why === 'requires');
  assert.ok(requires.length > 20, 'the prerequisites are tagged');
  const summary = formatSummary({ status: 0, code: 0, ran: requires.length, skipped: requires });
  assert.match(summary, new RegExp(`Skipped: ${requires.length} missing a prerequisite \\(\\w[^;]*×\\d+;`, 'u'));
  assert.doesNotMatch(summary, /for another reason/u);
  // The prerequisites a reader of a run on another machine most wants named.
  for (const reason of ['POSIX file modes', 'a non-root user', 'macOS', 'python3 with termios.tcsetwinsize']) {
    assert.ok(requires.some((skip) => skip.reason === reason), `${reason} is written as a prerequisite`);
  }
});
