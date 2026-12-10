import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt, repositoryStateDir } from '../plugins/aidrian/lib/project.mjs';
import { fromProject } from '../plugins/aidrian/lib/review/from-projects.mjs';
import { signoffFolder } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { emptyState, recordFile, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as checkAt } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';

// A merge from another project (docs/review.md#a-merge-from-another-project): a project run's driver pinned to
// acme/widgets (A) merges pull request #7 of acme/notes (B), only when B's own team lists A on the forge, and every
// unattended check then runs against B, its review record read from B's own state folder, never A's.

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const OLD = '1234567890abcdef1234567890abcdef12345678';
const BOT = 'chatgpt-codex-connector';
const CHECKS = { requiredChecks: ['e2e'], conditionalChecks: [], ignoreCancelledChecks: [] };
// B's team: auto-merge allowed, A listed. No `state.dir`, so B's records are in its default state folder.
const teamOf = (autoMerge = {}) => ({ version: 1, github: { ...CHECKS, autoMerge: { allow: true, strategy: 'squash', deleteBranch: true, fromProjects: ['acme/widgets'], ...autoMerge } } });
const MERGE = `gh pr merge 7 -R acme/notes --squash --match-head-commit ${HEAD}`;

const card = (sha = HEAD) => ({
  id: 9, login: BOT, bot: true, association: 'NONE', at: '2026-12-10T10:00:00Z', editors: [BOT], editsComplete: true,
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: false, has_unresolved_findings: false, status: 'completed' } })} -->`,
});
// The forge's review trail of B's #7 at HEAD, holding B's config `text` on both branches, which every check passes.
const trailOf = (text, over = {}) => ({
  viewer: 'adrian', url: 'https://github.com/acme/notes/pull/7', head: HEAD, base: 'main', baseOid: 'b'.repeat(40), author: 'adrian', draft: false, reviewDecision: '', latestReviews: [],
  checks: { head: HEAD, rows: [{ name: 'e2e', state: 'SUCCESS' }], complete: true },
  files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 1, filesComplete: true,
  reviews: [], reviewsComplete: true, comments: [card()], commentsComplete: true,
  branches: { default: { name: 'main', pointer: null, config: text, knowledge: null }, base: { name: 'main', pointer: null, config: text } },
  headRef: 'fix/merge-guard', title: 'fix(guard): a fix the run waits on', body: '', messages: [{ oid: HEAD, message: 'fix: guard' }], messagesComplete: true,
  closingIssues: [], closingIssuesComplete: true,
  ...over,
});
const notFound = () => Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });

// This machine's auto-merge switch on, in a checkout's local file.
const SWITCH_ON = JSON.stringify({ github: { autoMerge: 'on' } });

// A temporary checkout (never a real one, and no GIT_DIR) of `origin`, committing `config`, with this machine's auto-merge
// switch on, at the root of `root`.
function checkout(root, name, origin, config) {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', origin);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  writeFileSync(path.join(dir, '.aidrian.local.json'), SWITCH_ON);
  return { dir, project: () => projectAt(dir) };
}

// A's main checkout, whose run the driver drives, and a checkout of B, where the driver runs `aidrian pr auto-merge`,
// made once for the file: each test serves its own `team` from the forge, and leaves the machine's switch, A's state
// folder, B's state folder, and the sign-off store as it found them. B's state folder is the one its name gives; A's lies
// beside the checkouts.
let checkouts = null;
test.after(() => checkouts && rmSync(checkouts.root, { recursive: true, force: true }));
function fixture(t, { team = teamOf() } = {}) {
  if (!checkouts) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-from-project-')));
    checkouts = {
      root,
      a: checkout(root, 'widgets', 'git@github.com:acme/widgets.git', { version: 1, state: { dir: '../a-state' }, github: { ...CHECKS, autoMerge: { allow: true } } }),
      b: checkout(root, 'notes', 'git@github.com:acme/notes.git', teamOf()),
    };
  }
  const { root, a, b } = checkouts;
  const bState = repositoryStateDir('github.com', 'acme/notes');
  t.after(() => {
    writeFileSync(path.join(a.dir, '.aidrian.local.json'), SWITCH_ON);
    for (const folder of [path.join(root, 'a-state'), bState, signoffFolder()]) rmSync(folder, { recursive: true, force: true });
  });
  // The driver of a run pinned to A, its run's main checkout A's.
  const source = () => ({ host: 'github.com', repo: 'acme/widgets', run: 'launch', home: a.project() });
  // B's own record of #7, in B's state folder, as B's review writes it.
  const bRecord = (edit) => {
    const state = emptyState(7, 'acme/notes');
    edit(state);
    const file = path.join(bState, 'reviews', 'pr-7-review-acme--notes.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  };
  const received = (head = HEAD) => (state) => {
    state.outcome = { status: 'received', head, at: '2026-12-10T09:00:00.000Z' };
  };
  return { root, a, b, bState, source, bRecord, received, text: JSON.stringify(team) };
}

// The merge guard's check of `command` by the driver, from A's main checkout, on a clock that stands at the call.
function guard(fx, { command = MERGE, trail = trailOf(fx.text), source = fx.source, mark = { root: fx.a.dir }, calls = [] } = {}) {
  const at = Date.now();
  const forge = () => ({
    repository: () => ({ default_branch: 'main' }),
    contents: () => {
      throw notFound();
    },
    reviewTrail: (repo, n, options) => (calls.push(['reviewTrail', repo, n, options?.host]), trail),
  });
  return checkAt(command, { cwd: fx.a.dir, env: {}, input: { session_id: 'driver-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD }), unattendedMark: () => mark, trustForge: forge, source, startedAt: at, now: () => at });
}

// `aidrian pr auto-merge 7 --check --json` by the driver, from the checkout of B.
function gate(t, fx, { trail = trailOf(fx.text), files = ['src/app.js'], source = fx.source, unattended = true } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const changed = files.map((each) => ({ path: each, changeType: 'MODIFIED' }));
  const forge = {
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', baseRefOid: 'b'.repeat(40), author: { login: 'adrian' }, url: 'https://github.com/acme/notes/pull/7', files: changed, changedFiles: changed.length, reviewDecision: '', latestReviews: [] }),
    repository: () => ({ default_branch: 'main' }),
    contents: (_repo, file) => {
      if (file !== '.aidrian/config.json') throw notFound();
      return { type: 'file', encoding: 'base64', content: Buffer.from(fx.text).toString('base64') };
    },
    compare: () => ({ behind_by: 0 }),
    viewer: () => 'adrian',
    conversationComments: () => [],
    reviews: () => [],
    reviewComments: () => [],
    reviewTrail: () => trail,
  };
  const code = runAutoMerge(['7', '--check', '--json'], fx.b.project(), { forge, unattended: () => unattended, source, mark: () => ({ mark: null }), runIssue: () => undefined });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')) };
}

test('a project run`s driver merges a pull request of another repository whose team lists the run`s repository, judged against that repository', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const calls = [];
  assert.equal(guard(fx, { calls }), null);
  assert.deepEqual(calls, [['reviewTrail', 'acme/notes', 7, 'github.com']], 'the forge is read for B, never A');
  assert.equal(guard(fx, { command: `gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}` }), null, 'named by its URL');
  const allowed = gate(t, fx);
  assert.equal(allowed.code, 0, allowed.result.why);
  assert.equal(allowed.result.repo, 'acme/notes');
  // The machine's switch is the run's main checkout's: off there, both refuse.
  writeFileSync(path.join(fx.a.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'off' } }));
  assert.match(guard(fx) ?? '', /this machine has not opted in to auto-merge \(github\.autoMerge in .*widgets\/\.aidrian\.local\.json, the project run's main checkout\)/u);
  assert.equal(gate(t, fx).result.reason, 'local');
});

test('a merge from another project is refused when that repository`s team does not list the run`s repository', (t) => {
  for (const team of [teamOf({ fromProjects: [] }), teamOf({ fromProjects: ['acme/other'] })]) {
    const fx = fixture(t, { team });
    fx.bRecord(fx.received());
    assert.match(guard(fx) ?? '', /^Blocked: no Human attends this session, and this merges pull request #7, but acme\/notes does not list acme\/widgets in github\.autoMerge\.fromProjects on main/u);
    const off = gate(t, fx);
    assert.deepEqual([off.code, off.result.reason], [1, 'team']);
    assert.match(off.result.why, /does not list acme\/widgets in github\.autoMerge\.fromProjects/u);
  }
  // A base whose config lists A, while the default branch does not, grants nothing.
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const bare = JSON.stringify(teamOf({ fromProjects: [] }));
  const trail = trailOf(fx.text, { base: 'release', branches: { default: { name: 'main', pointer: null, config: bare, knowledge: null }, base: { name: 'release', pointer: null, config: fx.text } } });
  assert.match(guard(fx, { trail }) ?? '', /does not list acme\/widgets in github\.autoMerge\.fromProjects on main\b/u);
  // A session that drives no run is held to its own repository, as before.
  assert.match(guard(fx, { source: () => null }) ?? '', /it names acme\/notes, and this session works in acme\/widgets/u);
});

test('a merge from another project never merges a change to that repository`s policy files, whatever its team lifts', (t) => {
  const fx = fixture(t, { team: teamOf({ includeGuardedPaths: true, includePolicyFiles: true }) });
  fx.bRecord(fx.received());
  const trail = trailOf(fx.text, { files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }] });
  assert.match(guard(fx, { trail }) ?? '', /it changes "\.aidrian\/config\.json"/u);
  const off = gate(t, fx, { trail, files: ['.aidrian/config.json'] });
  assert.deepEqual([off.code, off.result.reason], [1, 'paths']);
});

test('a merge from another project waits for the review bot`s pass of exactly the head', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const trail = trailOf(fx.text, { comments: [card(OLD)] });
  assert.match(guard(fx, { trail }) ?? '', /chatgpt-codex-connector\[bot\] has not passed head abcdef1 on the forge/u);
  const off = gate(t, fx, { trail });
  assert.deepEqual([off.code, off.result.reason, off.result.trust], [1, 'trust', 'bot']);
});

test('a merge from another project reads that repository`s record alone: one planted in the run`s own state folder counts for nothing', (t) => {
  const fx = fixture(t);
  // A record of B's #7, finished on the head, in A's state folder, which a confined session of A may write.
  const planted = emptyState(7, 'acme/notes');
  fx.received()(planted);
  writeLocalState(fx.a.project(), planted);
  assert.ok(recordFile(fx.a.project(), 7, 'acme/notes').startsWith(path.join(fx.root, 'a-state')));
  assert.match(guard(fx) ?? '', /this machine holds no review record of acme\/notes#7 in its state folder/u);
  assert.match(gate(t, fx).result.why, /holds no review record of acme\/notes#7/u);
  // B's own record of an earlier head holds the merge as any record does.
  fx.bRecord(fx.received(OLD));
  assert.match(guard(fx) ?? '', /the last review step covered 1234567, not head abcdef1/u);
  fx.bRecord(fx.received());
  assert.equal(guard(fx), null);
});

test('a session a Human attends merging another repository reads nothing of the route', (t) => {
  const fx = fixture(t);
  // B's record owes a review: the route would refuse on it, and an attended merge from A reads A's records as before.
  fx.bRecord((state) => {
    state.pending = [{ kind: 'review', id: 'r1', at: '2026-12-10T09:00:00.000Z' }];
  });
  let asked = 0;
  const calls = [];
  assert.equal(guard(fx, { mark: null, source: () => (asked += 1, fx.source()), calls }), null);
  assert.deepEqual([asked, calls], [0, []], 'no driver read, no forge read');
  assert.equal(fromProject({ repo: null, home: fx.a.project(), source: fx.source }), null, 'a merge that names no repository is the run`s own');
});
