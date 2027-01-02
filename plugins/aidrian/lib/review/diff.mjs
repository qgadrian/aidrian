// What a pull request changes, read from git: the files with their line counts, the lines it adds, and the files it
// removes lines from. Every read is pinned to commits, two or one merge, never to the working tree. Every path is
// relative to `root`, the project root, which may sit below the repository root: `--relative` and `<commit>:./<file>`
// ask git for that, so a file outside `root` is not listed, and at the repository root they change nothing.

import { runGit, showPrefix } from '../git.mjs';

const TIMEOUT = { timeout: 30_000, maxBuffer: 256 * 1024 * 1024 };

function git(root, args) {
  const result = runGit(args, root, TIMEOUT);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim() || 'no output'}`);
  return result.stdout;
}

// The merge base of `base` and `head`: the review covers what the pull request adds, not what the base gained since.
export const mergeBase = (root, base, head) => git(root, ['merge-base', base, head]).trim();

// [{ file, added, removed, status }] between two commits. A binary file counts 0 lines; a rename is its new path. Git prints
// both lists in one run: first each file's raw record, `:<modes and ids> <status>` and then its path, then its numstat one.
export function changedFiles(root, from, to) {
  const words = git(root, ['diff', '--relative', '--raw', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', from, to]).split('\0');
  const names = [];
  let at = 0;
  for (; words[at]?.startsWith(':'); at += 2) names.push(words[at].slice(words[at].lastIndexOf(' ') + 1), words[at + 1]);
  return fileList(words.slice(at).join('\0'), [...names, ''].join('\0'));
}

// The file list of one `--numstat -z` and one `--name-status -z` output of the same diff. A record is
// `<added>\t<removed>\t<path>`, and the path is git's raw bytes, which may hold a tab or start with one: only the first
// two tabs separate.
export function fileList(numstat, names) {
  const status = new Map();
  const words = names.split('\0');
  for (let i = 0; i + 1 < words.length; i += 2) status.set(words[i + 1], words[i]);
  const out = [];
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [added, removed, ...rest] = record.split('\t');
    const file = rest.join('\t');
    // With renames off every record names its path: one that does not is output this parser cannot read.
    if (!file) throw new Error(`git printed a numstat record with no path: ${JSON.stringify(record)}`);
    out.push({ file, added: added === '-' ? 0 : Number(added), removed: removed === '-' ? 0 : Number(removed), status: status.get(file) ?? 'M' });
  }
  return out;
}

// The header prefixes parseUnified and headerPaths read, passed by every read whose output goes to them, since a user's
// diff.noprefix, diff.srcPrefix, or diff.dstPrefix changes git's own.
const PREFIXES = Object.freeze(['--src-prefix=a/', '--dst-prefix=b/']);

// The added lines per file, the files that lost lines and the lines they lost, and each file's hunks, from one unified
// diff with no context. `addedAt` holds each file's added line numbers on the `to` side, the lines a review comment
// may anchor to. `renames` reads a moved file as the forge's diff shows it, its unchanged lines not added: the inline
// review's anchors take it; every other reader keeps a moved file's every line, as the review reads it.
export function diffLines(root, from, to, files = null, { renames = false } = {}) {
  // Bytes past ASCII unquoted (core.quotePath=false), so a header names `src/café.ts` raw; headerName undoes the rest.
  // No external diff or text conversion, so the lines are the file's own.
  return parseUnified(git(root, ['-c', 'core.quotePath=false', 'diff', '--relative', '--unified=0', '--no-color', ...PREFIXES, renames ? '--find-renames' : '--no-renames', '--no-ext-diff', '--no-textconv', from, to, ...(files ? ['--', ...files] : [])]));
}

const ESCAPES = Object.freeze({ a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' });
const QUOTED = /^"((?:[^"\\]|\\(?:[abtnvfr"\\]|[0-3][0-7]{2}))*)"$/su;

// A name a diff header holds, with its `a/` or `b/`, as the file list has it. Git ends a `---` or `+++` line whose name
// holds a space with one tab, outside any quotes, and quotes a name that holds a tab, another control character, `"`, or
// `\`, so no unquoted name holds a tab of its own. A quoted name git could not have written stays as it is.
export function headerName(text) {
  const name = text.endsWith('\t') ? text.slice(0, -1) : text;
  const quoted = QUOTED.exec(name)?.[1];
  if (quoted === undefined) return name.startsWith('"') ? text : name;
  // Octal escapes are the name's UTF-8 bytes, so a run of them decodes together.
  return quoted.replace(/((?:\\[0-7]{3})+)|\\(.)/gu, (_, octal, letter) => (
    octal ? Buffer.from(octal.slice(1).split('\\').map((byte) => Number.parseInt(byte, 8))).toString('utf8') : ESCAPES[letter]));
}

function parseUnified(text) {
  // Keyed by file name, so with no prototype: a file may be named `constructor` or `__proto__`.
  const addedLines = Object.create(null);
  const removedFiles = new Set();
  const removedLines = Object.create(null);
  // `{ [file]: [{ added, removed }] }`: unchanged code lies between two hunks, so a comment that opens in one and closes
  // in the next can hide it (quietDelta).
  const hunks = Object.create(null);
  const addedAt = Object.create(null);
  let file = null;
  // The `to` side's number of the next added line, from the hunk header `@@ -a,b +c,d @@`.
  let next = null;
  let hunk = null;
  let old = null;
  let header = false;
  // `--- ` and `+++ ` are headers only between `diff --git` and the first hunk: a removed `-- comment` line reads `--- comment`.
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true;
      file = null;
    } else if (header && line.startsWith('--- ')) old = line === '--- /dev/null' ? null : headerName(line.slice('--- '.length)).slice('a/'.length);
    // A deleted file has no new path: its removed lines count against the old one.
    else if (header && line.startsWith('+++ ')) file = line === '+++ /dev/null' ? old : headerName(line.slice('+++ '.length)).slice('b/'.length);
    else if (line.startsWith('@@')) {
      header = false;
      const start = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
      next = start ? Number(start[1]) : null;
      hunk = { added: [], removed: [] };
      if (file) (hunks[file] ??= []).push(hunk);
    } else if (header) continue;
    else if (line.startsWith('+') && file) {
      (addedLines[file] ??= []).push(line.slice(1));
      if (next !== null) (addedAt[file] ??= []).push(next++);
      hunk?.added.push(line.slice(1));
    } else if (line.startsWith('-') && file) {
      removedFiles.add(file);
      (removedLines[file] ??= []).push(line.slice(1));
      hunk?.removed.push(line.slice(1));
    }
  }
  return { addedLines, removedFiles, removedLines, hunks, addedAt };
}

// A quiet delta: a change that touches only prose, tests, or code comments, which the review step lets keep its round
// (lib/review/stages.mjs). Every rule errs toward loud, as it reads lines without their context. These rules decide only
// round accounting: a pass the change touches still re-reviews it (step.mjs resultFor), so a miss here costs one round
// of cap, never a review. The table grows when a project asks for a language, and is never kept complete.
//
// The comment syntax of each code extension: `line`, the markers a comment line starts with; `block`, the block comment
// delimiters the language has, which every comment line's hunk must keep balanced; `starts`, whether a line that
// starts with the block's open, close, or `interior` marker is a comment line; `loud`, a line no comment rule may pass.
const C_BLOCK = Object.freeze({ open: '/*', close: '*/', interior: '*', token: /\/\*|\*\//gu });
// In CSS, `*` is the universal selector, so a line starting with it is a rule, not a block comment's interior.
const CSS_BLOCK = Object.freeze({ ...C_BLOCK, interior: null });
const HTML_BLOCK = Object.freeze({ open: '<!--', close: '-->', interior: null, token: /<!--|-->/gu });
const syntax = (line, { block = null, starts = false, loud = null } = {}) => Object.freeze({ line, block, starts, loud });
const each = (extensions, spec) => extensions.map((extension) => [extension, spec]);
export const COMMENT_SYNTAX = Object.freeze(Object.fromEntries([
  ...each(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'java', 'kt', 'kts', 'swift', 'cs', 'scala', 'dart', 'groovy'], syntax(['//'], { block: C_BLOCK, starts: true })),
  ...each(['scss', 'less'], syntax(['//'], { block: CSS_BLOCK, starts: true })),
  ...each(['css'], syntax([], { block: CSS_BLOCK, starts: true })),
  ...each(['go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'm', 'mm'], syntax(['//'], { block: C_BLOCK })),
  // No `#` for PHP: a PHP 8 attribute, such as `#[IsGranted('ROLE_ADMIN')]`, starts with it.
  ...each(['php'], syntax(['//'], { block: C_BLOCK })),
  ...each(['py', 'pyi', 'rb', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml', 'pl', 'r', 'ex', 'exs'], syntax(['#'])),
  ...each(['sql'], syntax(['--'], { block: C_BLOCK })),
  ...each(['lua'], syntax(['--'], { loud: /\[=*\[|\]=*\]/u })),
  ...each(['hs', 'elm'], syntax(['--'], { loud: /\{-|-\}/u })),
  ...each(['clj', 'cljs', 'el', 'lisp', 'ini'], syntax([';'])),
  ...each(['erl', 'tex'], syntax(['%'])),
  ...each(['html', 'htm', 'xml', 'vue', 'svelte'], syntax([], { block: HTML_BLOCK, starts: true })),
]));

// A comment a tool reads, which changes what it builds, checks, or runs: a lint, type, or coverage switch, a build
// constraint, a compiler reference, an interpreter line.
const DIRECTIVE = /\b(?:eslint|jshint|ts-ignore|ts-expect-error|ts-nocheck|ts-check|noqa|nolint|nosec|pragma|nocheck|istanbul|c8|coverage|prettier-ignore|biome-ignore|rubocop|pylint|mypy|pyright|shellcheck|frozen_string_literal|type:\s*ignore|fmt:\s*(?:off|on|skip)|(?:en)?coding[:=])|@(?:ts-|flow\b|jsx)|\bgo:\w|\+build\b|<reference\b|<amd-|^\/\*\s*globals?\s|sourceMappingURL|webpack[A-Z]|vite-ignore/iu;
// An added test line that focuses or skips tests, so the rest of the suite stops running.
const TEST_WEAKENING = /\.(?:only|skip|Skip|SkipNow|todo)\b|\b(?:only|skip|todo)\s*:|\b(?:fit|fdescribe|xit|xdescribe|xtest)\s*\(|#\[ignore\]/u;

export const QUIET_TEST_FILES = Object.freeze(['**/*.test.*', '**/*.spec.*', '**/*_test.*', '**/test/**', '**/tests/**', '**/__tests__/**', '**/spec/**']);

const syntaxOf = (file) => {
  const name = file.split('/').at(-1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (COMMENT_SYNTAX[name.slice(dot + 1).toLowerCase()] ?? null) : null;
};

// Whether one changed line of `file` is blank or a comment by its extension's syntax, and no tool directive. False for
// an unknown extension. A block comment's interior line is `*` then a space or the line's end, so a generator method
// (`*items()`) is code; code after a block's close on the same line is code.
export function isCommentLine(file, line) {
  const text = line.trim();
  if (text === '') return true;
  const spec = syntaxOf(file);
  if (!spec || text.startsWith('#!') || DIRECTIVE.test(text) || spec.loud?.test(text)) return false;
  if (spec.line.some((marker) => text.startsWith(marker))) return true;
  const block = spec.starts ? spec.block : null;
  if (!block) return false;
  const interior = block.interior !== null && (text === block.interior || text.startsWith(`${block.interior} `) || text.startsWith(block.close));
  if (!interior && !text.startsWith(block.open) && !text.startsWith(block.close)) return false;
  const end = text.indexOf(block.close, text.startsWith(block.open) ? block.open.length : 0);
  return end === -1 || text.slice(end + block.close.length).trim() === '';
}

// Whether one side of a hunk opens and closes its block comments in order, so the unchanged code around it reads the
// same comment state before and after.
function balanced(lines, block) {
  if (!block) return true;
  let depth = 0;
  for (const line of lines) {
    for (const [found] of line.matchAll(block.token)) {
      depth += found === block.open ? 1 : -1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

const commentOnly = (file, hunks) => {
  const spec = syntaxOf(file);
  const lines = hunks.flatMap((hunk) => [...hunk.added, ...hunk.removed]);
  return Boolean(spec) && lines.length > 0 && lines.every((line) => isCommentLine(file, line))
    && hunks.every((hunk) => balanced(hunk.added, spec.block) && balanced(hunk.removed, spec.block));
};

// `{ quiet, loud }` for a delta: `changes` as changedFiles, `addedLines` and `removedLines` as diffLines, and `hunks`
// when known (without them, each file's lines are one hunk). `prose(file)` and `test(file)` say what a file is. A
// deleted file is loud, prose included. A file is quiet when it is prose; a test that only gained lines, none focusing
// or skipping tests; or a code file whose every changed line is blank or a comment (isCommentLine), with each hunk's
// block comments balanced. `loud` lists the rest; an empty delta is not quiet.
export function quietDelta({ changes, addedLines = {}, removedLines = {}, hunks = null }, { prose, test }) {
  const loud = changes.filter(({ file, status }) => {
    if (status === 'D') return true;
    if (prose(file)) return false;
    const added = addedLines[file] ?? [];
    const removed = removedLines[file] ?? [];
    if (test(file)) return removed.length > 0 || added.some((line) => TEST_WEAKENING.test(line));
    return !commentOnly(file, hunks?.[file] ?? [{ added, removed }]);
  }).map(({ file }) => file);
  return { quiet: loud.length === 0 && changes.length > 0, loud };
}

// The parents of `commit`, first parent first: one for an ordinary commit, two or more for a merge.
export const parents = (root, commit) => git(root, ['rev-list', '--parents', '-n', '1', commit]).trim().split(/\s+/u).slice(1);

export const isMergeCommit = (root, commit) => parents(root, commit).length >= 2;

// The merge commits the branch made between `from` and `to`, newest first: those reachable from `to` and from neither
// `from` nor `base`, the base branch tip. A merge inside the base branch's own history is the base's, even when the
// base merged `from`; a merge on a topic branch that forked before `from` and was merged in since is the branch's own,
// though it does not descend from `from`.
export const mergesBetween = (root, from, to, base) => git(root, ['rev-list', '--merges', `${from}..${to}`, `^${base}`]).split('\n').filter(Boolean);

// git's own merge of commits `a` and `b` (`git merge-tree --write-tree`): { clean, tree, conflicts }, `conflicts` the
// paths it could not merge, from the repository root. Exit 1 is a merge with conflicts, which `clean` false says even
// when no file is listed, as for a directory rename split; any other failure throws.
function autoMerge(root, a, b) {
  const result = runGit(['merge-tree', '--write-tree', '-z', '--name-only', a, b], root, TIMEOUT);
  if (result.status !== 0 && result.status !== 1) throw new Error(`git merge-tree failed: ${(result.stderr || '').trim() || 'no output'}`);
  const parts = result.stdout.split('\0');
  const end = parts.indexOf('', 1);
  return { clean: result.status === 0, tree: parts[0], conflicts: [...new Set(parts.slice(1, end === -1 ? parts.length : end))] };
}

// The paths of a unified diff's `diff --git a/<path> b/<path>` headers. With no renames both sides name one path, so
// the header splits in half whatever spaces or quotes the path holds.
export function headerPaths(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('diff --git ')) continue;
    const rest = line.slice('diff --git '.length);
    const half = (rest.length - 1) / 2;
    const [from, to] = [headerName(rest.slice(0, half)), headerName(rest.slice(half + 1))];
    if (rest[half] === ' ' && from.startsWith('a/') && to === `b/${from.slice('a/'.length)}`) out.push(from.slice('a/'.length));
  }
  return out;
}

// What a two-parent merge commit itself changes: its conflict resolutions and any other edit made in the merge, as
// { changes, addedLines, removedFiles }, the shapes of changedFiles and diffLines. The lines are
// `git show --remerge-diff`'s, which compares the commit with git's own merge of its parents, conflict markers
// included, so a resolved conflict counts its markers as removed lines. A conflict whose resolution shows no lines,
// such as a binary file or a modify/delete kept as one side, is still a change of the merge: every path git's merge
// conflicts on joins `changes`, with no lines. Null for a commit with any other number of parents: an ordinary commit,
// for which git would print the ordinary diff, or an octopus merge, which has no remerge diff. Needs git 2.38 or later
// (`git merge-tree --write-tree`): an older git throws.
export function remergeDiff(root, commit, auto = null) {
  const list = parents(root, commit);
  if (list.length !== 2) return null;
  const show = ['show', '--remerge-diff', '--format=', '--relative', '--no-renames', '--no-ext-diff'];
  const numstat = git(root, [...show, '--numstat', '-z', '--no-textconv', commit]);
  const names = git(root, [...show, '--name-status', '-z', commit]);
  const text = git(root, ['-c', 'core.quotePath=false', ...show, '--unified=0', '--no-color', ...PREFIXES, '--no-textconv', commit]);
  const changes = fileList(numstat, names);
  // git's conflict list names paths from the repository root; `--relative` names them from `root`.
  const prefix = showPrefix(root);
  const conflicts = (auto ?? autoMerge(root, list[0], list[1])).conflicts.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
  for (const file of new Set([...headerPaths(text), ...conflicts])) {
    if (!changes.some((change) => change.file === file)) changes.push({ file, added: 0, removed: 0, status: fileAt(root, commit, file) === null ? 'D' : 'M' });
  }
  return { changes, ...parseUnified(text) };
}

// Whether `head` is a merge from the base branch onto `priorHead`, the head a review last finished on: a two-parent
// merge commit whose first parent is `priorHead` and whose other parent is an ancestor of `base`, the base branch
// tip. Null when it is not. { clean: true } when git's own merge of the two parents exits clean, with no conflict,
// and gives the merge's tree exactly; else { clean: false, scope }, with `scope` its remergeDiff. A merge of a side branch can be
// as clean: the ancestor check is what tells a base merge apart. `held` is the forge's base commit of the pull request
// (forgeBase): a base merge whose other parent it does not hold, or one with no `held`, is { clean: false, unheld }, with
// `unheld` that parent, and carries nothing, since the local base tip can hold a commit the forge's base branch dropped.
export function baseMergeOf(root, head, { priorHead, base, held }) {
  const list = parents(root, head);
  if (list.length !== 2) return null;
  const first = resolve(root, priorHead);
  if (!first || list[0] !== first || !isAncestor(root, list[1], base)) return null;
  if (!held || !isAncestor(root, list[1], held)) return { clean: false, unheld: list[1] };
  const auto = autoMerge(root, list[0], list[1]);
  if (auto.clean && !auto.conflicts.length && auto.tree === git(root, ['rev-parse', `${head}^{tree}`]).trim()) return { clean: true };
  return { clean: false, scope: remergeDiff(root, head, auto) };
}

// The most merges a catch-up walks back from its head to the reviewed head (baseCatchUp).
const CATCH_UP_MERGES = 20;

// A patch whose text alone cannot tell two changes apart: one git printed for a binary file, as a marker line with no
// contents, or one that read back with U+FFFD, bytes that are not UTF-8 or that character itself.
const LOSSY = /(?:^|\n)(?:Binary files |GIT binary patch)|\uFFFD/u;

// The pull request's own diff at `tip`: from its merge base with `base`, the base branch tip, to `tip`, with git's
// three lines of context, so an edit reads with the lines around it. What only says where the change sits on a moved
// base is left out: the `index` lines with their blob ids, and each hunk header whole, its line numbers and the
// function or section label git takes from a line that may sit well outside the context. Null when the patch is LOSSY:
// its text is no proof that the change is the same.
function ownDiff(root, tip, base) {
  const text = git(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=3', mergeBase(root, base, tip), tip]);
  if (LOSSY.test(text)) return null;
  return text.split('\n').filter((line) => !line.startsWith('index ')).map((line) => (line.startsWith('@@') ? '@@' : line)).join('\n');
}

// Whether `head` only caught up with the base branch since `reviewed`, the head the last round reviewed: every commit
// on the first-parent chain from `head` back to `reviewed` is a two-parent merge whose other parent is an ancestor of
// `base`, the base branch tip, and of `held`, the forge's base commit of the pull request (forgeBase), and the pull
// request's own diff (ownDiff) is the same at `head` as at `reviewed`. No `held` is no catch-up. A merge whose resolution
// changed the pull request's own files changes that diff, and is no catch-up; nor is a pull request whose own diff, at
// either head, holds a binary or a lossy patch. Throws on a git failure.
export function baseCatchUp(root, { reviewed, head, base, held }) {
  const from = resolve(root, reviewed);
  let at = resolve(root, head);
  if (!held || !from || !at || from === at) return false;
  for (let walked = 0; at !== from; walked += 1) {
    if (walked >= CATCH_UP_MERGES) return false;
    const list = parents(root, at);
    if (list.length !== 2 || !isAncestor(root, list[1], base) || !isAncestor(root, list[1], held)) return false;
    at = list[0];
  }
  const before = ownDiff(root, from, base);
  return before !== null && before === ownDiff(root, head, base);
}

// Whether `head` is a merge from the base branch onto `priorHead` that changed nothing git's own merge would not
// (baseMergeOf).
export const cleanBaseMerge = (root, head, opts) => baseMergeOf(root, head, opts)?.clean === true;

// The text of `file` at `commit`, or null when it is not there. The `--` says it is one file: without it, git takes a name
// with a `[` that the commit lacks for a pattern, and answers with success and no text. `strict` throws on a read git gave
// no answer to, as at a time limit, and on a fatal one (128) unless the commit's tree, listed, holds no such path: git
// exits 128 for a missing object too, which is no proof that the file is absent.
export function fileAt(root, commit, file, options = TIMEOUT, strict = false) {
  const result = runGit(['show', `${commit}:./${file}`, '--'], root, options);
  const absent = () => {
    const listed = runGit(['--literal-pathspecs', 'ls-tree', '--name-only', String(commit), '--', file], root, options);
    return listed.status === 0 && listed.stdout === '';
  };
  if (strict && result.status !== 0 && (result.status !== 128 || !absent())) throw new Error(`git show ${String(commit).slice(0, 7)}:./${file} could not be read (${result.error?.code ?? result.status})`);
  return result.status === 0 ? result.stdout : null;
}

// Whether commit `a` is an ancestor of commit `b` (or the same commit).
export const isAncestor = (root, a, b) => runGit(['merge-base', '--is-ancestor', a, b], root, TIMEOUT).status === 0;

// The commit `ref` names, or null.
export function resolve(root, ref, options = TIMEOUT) {
  const result = runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root, options);
  return result.status === 0 ? result.stdout.trim() : null;
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

// The forge's base commit of a pull request, `oid` (its baseRefOid), as this checkout holds it, against `baseTip`, the
// local base tip the step reviews under: { held, problem, tipHeld }. `held` is the commit, or null with `problem` the
// reason in words when the forge gave none, gave what is no commit id (never repeated: it is the forge's text), or gave
// one this checkout has not fetched. `tipHeld` says whether `baseTip` is an ancestor of it: false after a force push to
// the base, when the local tip holds merges the forge's base branch dropped.
export function forgeBase(root, oid, baseTip) {
  if (oid === undefined || oid === null || oid === '') return { held: null, problem: 'the forge reported no base commit for the pull request', tipHeld: false };
  if (typeof oid !== 'string' || !COMMIT_ID.test(oid)) return { held: null, problem: 'the base commit the forge reported for the pull request is no commit id', tipHeld: false };
  const held = resolve(root, oid);
  if (held !== oid) return { held: null, problem: `the forge's base commit ${oid.slice(0, 7)} is not in this checkout (git fetch first)`, tipHeld: false };
  return { held, problem: null, tipHeld: isAncestor(root, baseTip, held) };
}

// The range a review step reads for reuse, dispatch, classification, and the plan: from the head's merge base with the
// forge's base commit whenever this checkout holds it, as the forge's diff runs, else with the local tip, unconfirmed.
// `tipBase` tells whether a range merged the base; `moved(recorded)`, whether an earlier plan's base is not under `base`,
// as after a force push took a commit the branch holds off the base, so no earlier result covers the pull request's diff.
export function reviewRange(root, { oid, baseTip, head }) {
  const forged = forgeBase(root, oid, baseTip);
  const tipBase = mergeBase(root, baseTip, head);
  const base = forged.held ? mergeBase(root, forged.held, head) : tipBase;
  return { forged, tipBase, base, moved: (recorded) => typeof recorded === 'string' && !isAncestor(root, recorded, base) };
}

// Whether the working tree has changes git would show: a local review reads the committed head, never a draft.
export const isClean = (root) => git(root, ['status', '--porcelain', '--untracked-files=no']).trim() === '';
