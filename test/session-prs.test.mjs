// The snapshot's side of the session ledger (lib/session-prs.mjs): reading prs.jsonl back, choosing the refs the forge
// reads, and folding its answer into one entry a change request. The forge is the GitHub adapter over a recording gh.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { createGithubForge } from '../plugins/aidrian/lib/forges/github.mjs';
import { forgeFor } from '../plugins/aidrian/lib/forges/index.mjs';
import {
  appendLedger, changesSummary, headBranchOf, headRepoOf, isChangeRow, LEDGER_MAX_BYTES, MAX_REFS, readLedger, resolveChanges, resolveSelection, sessionRefs, shownChanges, SUMMARY_BUDGET,
} from '../plugins/aidrian/lib/session-prs.mjs';
import { readSessionTail, sessionFolder } from '../plugins/aidrian/lib/session-folder.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-session-prs-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX file modes and links`;
const STATE = path.join(ROOT, 'state');
mkdirSync(STATE, { mode: 0o700 });
let sessions = 0;
const folderOf = () => sessionFolder(STATE, `reader-${(sessions += 1)}`, { checkouts: [] });

const forge = forgeFor(ROOT);
// One ledger row, `at` minutes past a fixed hour.
const row = (fields, minute = 0) => ({
  at: new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString(), agentId: null, kind: 'pushed', forge: 'github', host: 'github.com',
  path: 'acme/notes', number: null, branch: null, cwd: ROOT, ...fields,
});
const lines = (rows) => rows.map((each) => `${JSON.stringify(each)}\n`).join('');

test('readLedger reads the last 256 KB: a cut first line and a line still being written are dropped', { skip: WITHOUT_POSIX }, () => {
  const folder = folderOf();
  assert.deepEqual(readLedger(folder), [], 'no ledger yet: no rows');
  const file = path.join(folder, 'prs.jsonl');
  const old = row({ branch: 'old' });
  const filler = Array.from({ length: Math.ceil(LEDGER_MAX_BYTES / 150) }, (_, i) => row({ branch: `fill-${i}` }, i % 60));
  const newest = row({ branch: 'newest' }, 59);
  writeFileSync(file, `${lines([old, ...filler, newest])}{"at":"2026-11-18T10:59:00.000Z","kind":"pus`, { mode: 0o600 });
  const rows = readLedger(folder);
  assert.equal(rows.at(-1).branch, 'newest', 'the newest whole row is read, the partial line after it is not');
  assert.ok(!rows.some((each) => each.branch === 'old'), 'rows before the last 256 KB are not read');
  assert.ok(rows.length < filler.length + 1, 'the file holds more than the cap, and only the tail is read');
  const tail = readSessionTail(folder, 'prs.jsonl', { maxBytes: LEDGER_MAX_BYTES });
  assert.ok(Buffer.byteLength(tail.text) <= LEDGER_MAX_BYTES);
  assert.equal(tail.cut, true, 'the cut fell inside a line');
  const first = tail.text.slice(0, tail.text.indexOf('\n'));
  assert.throws(() => JSON.parse(first), 'that first line is no whole row, and readLedger skips it');
  writeFileSync(file, `${lines([row({ branch: 'a' })])}not json\n[1]\nnull\n${lines([row({ branch: 'b' })])}`, { mode: 0o600 });
  assert.deepEqual(readLedger(folder).map((each) => each.branch), ['a', 'b'], 'a line that is no row object is skipped');
});

test('readSessionTail says the tail starts a line when the byte before it is a line feed', { skip: WITHOUT_POSIX }, () => {
  const folder = folderOf();
  writeFileSync(path.join(folder, 'prs.jsonl'), 'abc\ndef\n', { mode: 0o600 });
  assert.deepEqual(readSessionTail(folder, 'prs.jsonl', { maxBytes: 4 }), { text: 'def\n', cut: false });
  assert.deepEqual(readSessionTail(folder, 'prs.jsonl', { maxBytes: 3 }), { text: 'ef\n', cut: true });
  assert.deepEqual(readSessionTail(folder, 'prs.jsonl', { maxBytes: 100 }), { text: 'abc\ndef\n', cut: false });
  assert.equal(readSessionTail(folder, 'usage.json', { maxBytes: 100 }), null, 'only the ledger');
});

test('readLedger refuses a named pipe, a symlink, a hard link, and a file others may read, without waiting', { skip: WITHOUT_POSIX }, () => {
  const other = path.join(ROOT, 'elsewhere.jsonl');
  writeFileSync(other, lines([row({ branch: 'x' })]), { mode: 0o600 });
  const cases = {
    pipe: (file) => spawnSync('mkfifo', [file]),
    symlink: (file) => symlinkSync(other, file),
    'hard link': (file) => linkSync(other, file),
    shared: (file) => writeFileSync(file, lines([row({ branch: 'x' })]), { mode: 0o644 }),
  };
  for (const [name, make] of Object.entries(cases)) {
    const folder = folderOf();
    make(path.join(folder, 'prs.jsonl'));
    const started = Date.now();
    assert.equal(readLedger(folder), null, name);
    assert.ok(Date.now() - started < 2000, name);
  }
});

test('sessionRefs dedupes by repository and number, else by repository and branch, and orders by latest activity', { skip: WITHOUT_POSIX }, () => {
  // Rows as the writer writes them: each goes through appendLedger, which takes it, and comes back through readLedger.
  const folder = folderOf();
  const other = path.join(ROOT, 'other');
  mkdirSync(other, { recursive: true });
  const written = [
    row({ kind: 'touched', branch: 'feat/x' }, 1),
    row({ kind: 'created', number: 7 }, 2),
    row({ kind: 'touched', branch: 'feat/x', cwd: other }, 3),
    row({ kind: 'pushed', branch: 'feat/y' }, 4),
    row({ kind: 'touched', number: 7, branch: null }, 5),
    row({ kind: 'pushed', branch: 'feat/x' }, 6),
  ];
  for (const each of written) assert.equal(appendLedger(folder, [each]), true, JSON.stringify(each));
  const { refs, unsupported } = sessionRefs(readLedger(folder), forge);
  assert.deepEqual(refs, [
    { host: 'github.com', path: 'acme/notes', number: null, branch: 'feat/x', rank: 'own' },
    { host: 'github.com', path: 'acme/notes', number: 7, branch: null, rank: null },
    { host: 'github.com', path: 'acme/notes', number: null, branch: 'feat/y', rank: 'own' },
  ], 'two touched rows from two folders and a pushed row of one branch give one ref, ranked as its newest row; the ref acted on last comes first');
  assert.deepEqual(unsupported, []);
});

test('a pull request acted on again is written with its new time, so it stays shown as newer ones come; a repeat within a minute adds no row', { skip: WITHOUT_POSIX }, () => {
  const folder = folderOf();
  const touch = (number, minute) => appendLedger(folder, [row({ kind: 'touched', number }, minute)]);
  assert.equal(touch(1, 0), true);
  for (let number = 2; number <= MAX_REFS - 1; number += 1) assert.equal(touch(number, number), true, `#${number}`);
  assert.equal(touch(1, 30), true, 'a repeat of a shown ref past a minute is written, with its new time');
  assert.equal(touch(MAX_REFS, 31), true);
  assert.equal(touch(MAX_REFS + 1, 32), true);
  const { refs } = sessionRefs(readLedger(folder), forge);
  assert.equal(refs.length, MAX_REFS);
  assert.equal(refs.findIndex((each) => each.number === 1), 2, '#1 is still shown, newest but two');
  const rows = readLedger(folder).length;
  const again = { ...row({ kind: 'touched', number: MAX_REFS + 1 }, 32), at: new Date(Date.UTC(2026, 10, 18, 10, 32, 59)).toISOString() };
  assert.equal(appendLedger(folder, [again]), false, 'the same row within a minute adds none');
  assert.equal(readLedger(folder).length, rows);
});

test('sessionRefs keeps the 25 newest refs, unsupported ones counted, and drops rows whose fields fail', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row({ branch: `b-${i}` }, i));
  rows.push(row({ host: 'gitlab.com', path: 'acme/notes', number: 3 }, 59));
  const { refs, unsupported } = sessionRefs(rows, forge);
  assert.equal(refs.length + unsupported.length, MAX_REFS);
  assert.equal(unsupported.length, 1);
  assert.deepEqual(refs.map((each) => each.branch), Array.from({ length: 24 }, (_, i) => `b-${29 - i}`), 'the newest first');
  const bad = [
    row({ branch: 'a..b' }), row({ number: 0 }), row({ number: '7' }), row({ branch: 'x'.repeat(256) }), row({ path: 'acme/sub/notes', number: 1 }),
    row({ branch: 'ok', cwd: 'relative' }), row({ branch: 'ok', kind: 'merged' }), row({ branch: 'ok', at: 'never' }), row({ branch: 'feat‮x' }),
  ];
  assert.deepEqual(sessionRefs(bad, forge), { refs: [], unsupported: [] });
});

test('a row on gitlab.com or a made-up host is unsupported, with no forge, only after the snapshot`s own field checks', () => {
  const rows = [
    row({ host: 'gitlab.com', path: 'acme/notes', number: 3, forge: 'github' }, 1),
    row({ host: 'git.example.test', path: 'team/sub/notes', branch: 'feat/x' }, 2),
    row({ host: 'gitlab.com', path: 'acme/notes', number: 4, cwd: 'relative/folder' }, 3),
    row({ host: 'gitlab.com', path: 'acme/notes', number: 0 }, 4),
    row({ host: 'gitlab.com', path: 'acme/notes', branch: 'a..b' }, 5),
    row({ host: 'gitlab.com', path: 'acme/notes', branch: 'feat x' }, 6),
    row({ host: 'GitLab.com\u001b[2J', path: 'acme/notes', number: 5 }, 7),
    row({ host: 'gitlab.com', path: 'acme/notes‮', number: 6 }, 8),
    row({ host: 'gitlab.com', path: 'acme/notes' }, 9),
  ];
  const { refs, unsupported } = sessionRefs(rows, forge);
  assert.deepEqual(refs, []);
  const unknown = { title: null, url: null, isDraft: null, state: null, mergeable: null, reviewDecision: null, unresolvedThreads: null, checks: null, head: null, headBranch: null, unsupported: true };
  assert.deepEqual(unsupported, [
    { host: 'git.example.test', repo: 'team/sub/notes', number: null, ...unknown },
    { host: 'gitlab.com', repo: 'acme/notes', number: 3, ...unknown },
  ]);
  for (const each of unsupported) assert.ok(!('forge' in each), 'an unsupported row carries no forge');
});

test('resolveChanges sends the refs in one batched read, and rows of one pull request give one entry, the newest ref`s', () => {
  const calls = [];
  const node = (number, branch) => ({
    number, title: `t${number}`, url: `https://github.com/acme/notes/pull/${number}`, isDraft: false, state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: null,
    createdAt: '2026-11-18T10:00:00Z', headRefName: branch, headRepository: { name: 'notes', owner: { login: 'acme' } }, repository: { name: 'notes', owner: { login: 'acme' } },
    reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
  });
  const answer = { data: { r0: { pullRequests: { nodes: [node(7, 'feat/x')] }, parent: null }, r1: { pullRequest: node(7, 'feat/x') }, r2: { pullRequests: { nodes: [] }, parent: null } } };
  const adapter = createGithubForge({ cwd: ROOT, run: (args, options) => (calls.push({ args, options }), JSON.stringify(answer)) });
  const refs = [
    { host: 'github.com', path: 'acme/notes', number: null, branch: 'feat/x' },
    { host: 'github.com', path: 'acme/notes', number: 7, branch: null },
    { host: 'github.com', path: 'acme/notes', number: null, branch: 'feat/none' },
  ];
  const rows = resolveChanges(adapter, refs);
  assert.equal(calls.length, 1, 'one call for every ref');
  assert.deepEqual(rows.map((each) => [each.repo, each.number]), [['acme/notes', 7]], 'a pushed and a created row of one pull request: one entry');
  assert.ok(rows.every(isChangeRow));
  assert.deepEqual(resolveChanges(createGithubForge({ cwd: ROOT, run: () => '{"data":{"r0":{"pullRequests":{"nodes":[]},"parent":null}}}' }), refs.slice(2)), [], 'a branch with none: no row');
});

test('resolveChanges keeps the body keys a later number ref read when the budget skipped its branch ref`s body', () => {
  // Branch, branch, number, then branch C and number 9 for C's pull request: 10 + 10 + 1 leaves 9 slots of 30, so C's
  // 10 skip its body and 9's 1 reads it. The answer carries bodyText only where the query asked for it. C's row alone
  // names #5, so the merge must keep the first row's references as well as add the later row's.
  const node = (number, branch, body, issues = [4]) => ({
    number, title: `t${number}`, url: `https://github.com/acme/notes/pull/${number}`, isDraft: false, state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: null,
    createdAt: '2026-11-18T10:00:00Z', headRefName: branch, headRepository: { name: 'notes', owner: { login: 'acme' } }, repository: { name: 'notes', owner: { login: 'acme' } },
    reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, viewerDidAuthor: true,
    closingIssuesReferences: { nodes: issues.map((issue) => ({ number: issue, repository: { name: 'notes', owner: { login: 'acme' } } })) }, ...(body ? { bodyText: 'Fixes ABC-12' } : {}),
  });
  // One alias's text of the query, up to the next alias or the fragment.
  const aliasText = (text, alias) => text.slice(text.indexOf(` ${alias}: repository`)).split(/ r\d+: repository|\nfragment/u)[1] ?? '';
  let query = '';
  const run = (_args, options) => {
    ({ query } = JSON.parse(options.input));
    const bodied = (alias) => aliasText(query, alias).includes('bodyText');
    const page = (alias, number, branch, issues) => ({ pullRequests: { nodes: [node(number, branch, bodied(alias), issues)] }, parent: null });
    return JSON.stringify({ data: { r0: page('r0', 1, 'feat/a'), r1: page('r1', 2, 'feat/b'), r2: { pullRequest: node(3, 'feat/n', bodied('r2')) }, r3: page('r3', 9, 'feat/c', [4, 5]), r4: { pullRequest: node(9, 'feat/c', bodied('r4')) } } });
  };
  const ref = (fields) => ({ host: 'github.com', path: 'acme/notes', number: null, branch: null, ...fields });
  const refs = [ref({ branch: 'feat/a' }), ref({ branch: 'feat/b' }), ref({ number: 3 }), ref({ branch: 'feat/c' }), ref({ number: 9 })];
  const adapter = createGithubForge({ cwd: ROOT, run });
  const rows = resolveChanges(adapter, refs);
  assert.deepEqual(['r0', 'r1', 'r2', 'r3', 'r4'].map((alias) => aliasText(query, alias).includes('bodyText')), [true, true, true, false, true], 'the budget skips branch C`s body and reads number 9`s');
  assert.deepEqual(rows.map((each) => each.number), [1, 2, 3, 9], 'one entry a pull request');
  assert.deepEqual(rows.find((each) => each.number === 9).closes, ['#4', '#5', 'ABC-12'], 'pull request 9 keeps both rows` references');
  const shown = shownChanges({ forge: adapter, refs, unsupported: [], cache: resolveSelection(adapter, refs), stale: false });
  assert.deepEqual(shown.find((each) => each.number === 9).closes, ['#4', '#5', 'ABC-12'], 'the snapshot`s path keeps both rows` references');
});

// A forge-neutral row with neither of its two optional keys, `closes` and `head`, as a cache an older plugin wrote holds it.
const CHANGE_BASE = Object.freeze({
  forge: 'github', host: 'github.com', repo: 'acme/notes', number: 7, title: 'Add notes', url: null, isDraft: false, state: 'open', mergeable: null,
  reviewDecision: null, unresolvedThreads: 0, checks: { passed: 0, failed: 0, pending: 0, skipped: 0 },
});

test('isChangeRow takes a row with no closes or a valid one, and refuses any other', () => {
  const base = CHANGE_BASE;
  assert.ok(isChangeRow(base), 'no closes: a cache an older plugin wrote');
  assert.ok(isChangeRow({ ...base, closes: [] }));
  assert.ok(isChangeRow({ ...base, closes: ['#12', 'ABC-12'] }));
  assert.ok(isChangeRow({ ...base, closes: ['#9999999999', `A${'b'.repeat(15)}-123456789`, ...Array.from({ length: 8 }, (_, i) => `xy-${i}`)] }), '10 entries at the longest shapes');
  const refused = [
    Array.from({ length: 11 }, (_, i) => `ABC-${i + 1}`), ['ABC-12‮'], [`A${'b'.repeat(29)}-1234567890`], ['#0'], ['#12345678901'], ['#01'], ['ABC-1234567890'],
    ['1BC-1'], ['ABC12'], ['abc-'], [''], [42], [null], [['ABC-1']], 42, 'ABC-12', null, { 0: 'ABC-12', length: 1 },
  ];
  for (const closes of refused) assert.equal(isChangeRow({ ...base, closes }), false, JSON.stringify(closes));
});

// `head` is the change request's head commit, which a later reader compares with the commit a review was recorded
// against. Three values and no fourth: absent, as a cache an older plugin wrote holds it; null, which the adapter
// writes when the forge gives no string; or the commit itself, in the full 40-hex shape the review record is read by.
test('isChangeRow takes a head absent, null, or a full commit, and refuses any other', () => {
  const head = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  assert.ok(isChangeRow(CHANGE_BASE), 'no head: a cache an older plugin wrote');
  assert.ok(isChangeRow({ ...CHANGE_BASE, head: null }), 'null: what the adapter writes when the forge gives no string');
  assert.ok(isChangeRow({ ...CHANGE_BASE, head }));
  assert.ok(isChangeRow({ ...CHANGE_BASE, head: head.toUpperCase() }), 'the commit in either letter case');
  const refused = [
    head.slice(0, 39), head.slice(0, 7), `${head}9`, ` ${head}`, `${head}\n`, head.replace('a', 'g'), head.replace('1', '‮'),
    '', 'nope', 0, 7, true, false, [head], { oid: head }, { toString: () => head },
  ];
  for (const given of refused) assert.equal(isChangeRow({ ...CHANGE_BASE, head: given }), false, JSON.stringify(given) ?? String(given));
  assert.equal(isChangeRow({ ...CHANGE_BASE, head: undefined }), false, 'an explicit undefined is a key with no head, not an absent one');
});

// `headBranch` is the branch that head commit sits on, the one field a plan and a pull request are tied by
// (lib/session-snapshot-review.mjs). A branch no reader may compare is **unknown, never no row**: a numbered pull
// request resolves by its number, so a branch name the reader refuses — git takes `feat/👩‍💻`, whose zero-width joiner
// hasHidden refuses — must not take the pull request's state, its checks, and its ticket references with it. The row
// keeps any text within its own bound, and headBranchOf alone decides which spelling a comparison may read.
test('isChangeRow takes any head branch text within its bound, and refuses a value that is no text', () => {
  assert.ok(isChangeRow(CHANGE_BASE), 'no headBranch: a cache an older plugin wrote');
  assert.ok(isChangeRow({ ...CHANGE_BASE, headBranch: null }), 'null: what the adapter writes when the forge gives no string');
  for (const given of ['feat/x', 'Feat/X', 'main', 'release/1.2.3', `a${'b'.repeat(200)}`, 'feat/👩‍💻', 'a..b', 'a b', '', 'feat/x‮', 'a'.repeat(1024)]) {
    assert.ok(isChangeRow({ ...CHANGE_BASE, headBranch: given }), JSON.stringify(given));
  }
  const refused = ['a'.repeat(1025), 0, 7, true, false, ['feat/x'], { name: 'feat/x' }, { toString: () => 'feat/x' }];
  for (const given of refused) assert.equal(isChangeRow({ ...CHANGE_BASE, headBranch: given }), false, JSON.stringify(given) ?? String(given));
  assert.equal(isChangeRow({ ...CHANGE_BASE, headBranch: undefined }), false, 'an explicit undefined is a key with no branch, not an absent one');
});

// Which of those spellings a reader may compare, and so tie a plan to: a branch git would accept with no hidden
// character, and no fourth value besides absent and null. A refused spelling answers null — unknown, never a match —
// and the row it came from still stands (isChangeRow above).
test('headBranchOf answers the branch a reader may compare, and null for every other spelling', () => {
  for (const given of ['feat/x', 'Feat/X', 'main', 'release/1.2.3', `a${'b'.repeat(200)}`]) {
    assert.equal(headBranchOf({ ...CHANGE_BASE, headBranch: given }), given, given);
  }
  const unknown = [
    '', '-lead', '/lead', 'trail/', 'trail.', 'a..b', 'a b', 'a\tb', 'a\nb', 'a//b', 'a@{b', '@', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b',
    '.hidden/x', 'x/.hidden', 'x/y.lock', 'feat/x‮', 'feat/x\u0000', 'feat/👩‍💻', 'a'.repeat(300), null, undefined, 0, 7, true, false, ['feat/x'], { name: 'feat/x' }, { toString: () => 'feat/x' },
  ];
  for (const given of unknown) assert.equal(headBranchOf({ ...CHANGE_BASE, headBranch: given }), null, JSON.stringify(given) ?? String(given));
  assert.equal(headBranchOf(CHANGE_BASE), null, 'a cache an older plugin wrote carries no branch at all');
  assert.equal(headBranchOf(null), null, 'no row at all');
});

// `headRepo` is the repository that head branch lives in — the change request's own unless its head comes from a fork —
// and the half of the tie that says whose branch it is: a branch name alone names a branch in every repository
// (docs/handoff.md#the-tie). It is read like `headBranch`: any text within the row's bound keeps the row, and
// headRepoOf answers only a path a reader may compare.
test('isChangeRow keeps any head repository text within its bound, and headRepoOf answers only a path a reader may compare', () => {
  assert.ok(isChangeRow(CHANGE_BASE), 'no headRepo: a cache an older plugin wrote');
  assert.ok(isChangeRow({ ...CHANGE_BASE, headRepo: null }), 'null: what the adapter writes when the forge names none');
  for (const given of ['acme/notes', 'other/notes', 'acme/notes\u202e', '', 'a'.repeat(1024)]) {
    assert.ok(isChangeRow({ ...CHANGE_BASE, headRepo: given }), JSON.stringify(given));
  }
  for (const given of ['a'.repeat(1025), 0, 7, true, false, ['acme/notes'], { path: 'acme/notes' }]) {
    assert.equal(isChangeRow({ ...CHANGE_BASE, headRepo: given }), false, JSON.stringify(given) ?? String(given));
  }
  assert.equal(isChangeRow({ ...CHANGE_BASE, headRepo: undefined }), false, 'an explicit undefined is a key with no repository, not an absent one');
  for (const given of ['acme/notes', 'Acme/Notes', 'team/sub/notes']) assert.equal(headRepoOf({ ...CHANGE_BASE, headRepo: given }), given, given);
  for (const given of ['', 'acme/notes\u202e', 'acme/notes\u0000', 'a'.repeat(1025), null, undefined, 7, true, ['acme/notes']]) {
    assert.equal(headRepoOf({ ...CHANGE_BASE, headRepo: given }), null, JSON.stringify(given) ?? String(given));
  }
  assert.deepEqual([headRepoOf(CHANGE_BASE), headRepoOf(null)], [null, null], 'a cache an older plugin wrote, and no row at all');
});

test('a reused branch resolves as its newest row`s call did: a touched one to the open pull request, as gh looks it up; a pushed one to the user`s own', () => {
  const node = (number, state, createdAt, mine) => ({
    number, title: `t${number}`, url: `https://github.com/acme/notes/pull/${number}`, isDraft: false, state, mergeable: 'MERGEABLE', reviewDecision: null,
    createdAt, headRefName: 'feat/x', viewerDidAuthor: mine, authorAssociation: 'MEMBER', headRepository: { name: 'notes', owner: { login: 'acme' } },
    repository: { name: 'notes', owner: { login: 'acme' } }, reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
  });
  // A teammate's open pull request, and the user's newer one of the same branch, merged.
  const answer = JSON.stringify({ data: { r0: { pullRequests: { nodes: [node(9, 'MERGED', '2026-11-17T00:00:00Z', true), node(4, 'OPEN', '2026-11-01T00:00:00Z', false)] }, parent: null } } });
  const adapter = createGithubForge({ cwd: ROOT, run: () => answer });
  const resolved = (rows) => resolveChanges(adapter, sessionRefs(rows, forge).refs).map((each) => each.number);
  assert.deepEqual(resolved([row({ kind: 'pushed', branch: 'feat/x' }, 1), row({ kind: 'touched', branch: 'feat/x' }, 2)]), [4], 'gh pr view on the branch: the open one');
  assert.deepEqual(resolved([row({ kind: 'touched', branch: 'feat/x' }, 1), row({ kind: 'pushed', branch: 'feat/x' }, 2)]), [9], 'a push: the user`s own');
});

test('the summary counts pull requests: failed, then pending, then passed or skipped; one with no check counts in none', () => {
  const pr = (checks) => ({ checks });
  const prs = [pr({ passed: 3, failed: 1, pending: 2, skipped: 0 }), pr({ passed: 1, failed: 0, pending: 1, skipped: 0 }), pr({ passed: 0, failed: 0, pending: 0, skipped: 2 }),
    pr({ passed: 0, failed: 0, pending: 0, skipped: 0 }), pr(null)];
  assert.equal(changesSummary(prs), '5 PRs · ✓1 ✗1 ⏳1', 'no number to list');
  assert.equal(changesSummary([pr({ passed: 1, failed: 0, pending: 0, skipped: 0 })]), '1 PR · ✓1 ✗0 ⏳0');
  const numbered = [1, 2, 3, 4, 5, 6].map((number) => ({ number, checks: null }));
  assert.equal(changesSummary(numbered), 'PRs ✓0 ✗0 ⏳0 · #1, #2, #3, #4, #5, +1');
  assert.equal(changesSummary([{ number: 7, checks: null }, { checks: null }]), 'PRs ✓0 ✗0 ⏳0 · #7, +1', 'one with no number counts in the rest');
  assert.equal(SUMMARY_BUDGET, 58);
  const passed = { passed: 1, failed: 0, pending: 0, skipped: 0 };
  const failed = { passed: 0, failed: 1, pending: 0, skipped: 0 };
  const at = (repo, number, checks = passed, host = 'github.com') => ({ host, repo, number, checks });
  const cases = [
    [[at('acme/api', 42), at('acme/web', 42, failed)], 'PRs ✓1 ✗1 ⏳0 · a#42, b#42'],
    [[at('upstream/widget', 42), at('fork/widget', 42, failed)], 'PRs ✓1 ✗1 ⏳0 · b#42, a#42'],
    [[at('acme/widget', 42), at('acme/widget', 42, failed, 'git.example.com')], 'PRs ✓1 ✗1 ⏳0 · b#42, a#42'],
    [[at('acme/notes', 1), at('ACME/Notes', 2)], 'PRs ✓2 ✗0 ⏳0 · #1, #2'],
    [[at('acme/notes', 3), at('acme/other', null)], 'PRs ✓2 ✗0 ⏳0 · #3, +1'],
    [[1, 2, 3, 4, 5, 6].map((n) => at('acme/notes', 123_450 + n)), 'PRs ✓6 ✗0 ⏳0 · #123451, #123452, #123453, #123454, +2'],
    [[1, 2, 3, 4, 5].map((n) => at('acme/notes', 123_450 + n)), 'PRs ✓5 ✗0 ⏳0 · #123451, #123452, #123453, #123454, #123455'],
    [[1, 2, 3, 4, 5, 6].map((n) => at(n % 2 ? 'a/b' : 'c/d', 12_340 + n)), 'PRs ✓6 ✗0 ⏳0 · a#12341, b#12342, a#12343, b#12344, +2'],
  ];
  for (const [rows, words] of cases) assert.equal(changesSummary(rows), words);
  const finished = [{ ...at('acme/notes', 2, failed), state: 'merged' }, { ...at('acme/notes', 3), state: 'closed' }];
  assert.equal(changesSummary([{ ...at('acme/notes', 1), state: 'open' }, ...finished]), 'PR ✓1 ✗0 ⏳0 · #1', 'a merged or closed one is in no count');
  assert.equal(changesSummary(finished), '');
});
