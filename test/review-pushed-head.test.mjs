import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { remoteIdentity } from '../plugins/aidrian/lib/forges/index.mjs';
import { headRepoOf, headToReview } from '../plugins/aidrian/lib/review/pushed.mjs';
import { reviewStep } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';

// The fixture's origin: GitHub's o/r. A push goes to a bare repository on disk by its path, and moves origin's tracking
// ref the way a push to origin would, so no network is reached and origin's URL stays the one git fetches from.
const ORIGIN = 'https://github.com/o/r.git';

// A pull request on branch `feat`, pushed to `origin`, repository o/r on github.com, whose forge reports `reported.head`
// and head repository `reported.repo` (`[owner, name]`, or null for a deleted fork's): a test moves them to play a forge
// that has, or has not yet, seen a push, or a pull request from another repository's `feat`.
function pushedRepo(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-pushed-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'work');
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = (msg) => (git('add', '-A'), git('commit', '-q', '-m', msg), git('rev-parse', 'HEAD'));
  const bare = path.join(root, 'o', 'r.git');
  // process-proof: a real bare repository at o/r.git receives every push, by its path.
  spawnSync('git', ['init', '-q', '--bare', bare]);
  // A push to origin, played without the network: HEAD goes to the bare repository, and origin's tracking ref moves to it.
  const push = (branch) => {
    // process-proof: a real push of HEAD to the bare repository on disk, by its path.
    git('push', '-q', bare, `HEAD:refs/heads/${branch}`);
    // process-proof: origin's tracking ref moves to HEAD, as `git push origin <branch>` moves it.
    git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
  };
  mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  // process-proof: the step reads branch.feat.remote's real fetch URL, github.com's o/r, to match the head repository.
  git('remote', 'add', 'origin', ORIGIN);
  // Every fixture's origin is github.com's o/r, which keys the default state folder: each keeps its own.
  write('.aidrian/config.json', JSON.stringify({ version: 1, state: { dir: path.join(root, 'state') } }));
  write('src/app.js', 'export const app = 1;\n');
  const main = commit('base');
  push('main');
  git('switch', '-q', '-c', 'feat');
  write('src/app.js', 'export const app = 2;\n');
  const reported = { head: commit('change'), repo: ['o', 'r'] };
  push('feat');
  // process-proof: feat tracks origin/feat in git config, as `git push -u origin feat` sets.
  git('branch', '-q', '--set-upstream-to=origin/feat');
  const forge = {
    change: () => ({
      number: 7,
      headRefOid: reported.head,
      headRefName: 'feat',
      headRepository: reported.repo && { name: reported.repo[1], nameWithOwner: reported.repo.join('/') },
      headRepositoryOwner: reported.repo && { login: reported.repo[0] },
      baseRefName: 'main',
      // The forge's base commit, as a real forge reports it: with none, no earlier result is reused.
      baseRefOid: main,
      url: 'https://github.com/o/r/pull/7',
    }),
    repo: () => 'o/r',
    conversationComments: () => [],
    reviews: () => [],
    reviewComments: () => [],
    postComment: () => {},
    editComment: () => {},
  };
  const step = (exec) => {
    const project = projectAt(dir);
    return reviewStep({ pr: '7' }, { project, config: { ...loadConfig(project).config, review: { ...loadConfig(project).config.review, record: 'local' } }, forge, codex: () => ({ ok: true }), exec });
  };
  return { dir, git, write, commit, push: () => push('feat'), reported, step, forge, project: () => projectAt(dir) };
}

const finding = { file: 'src/app.js', line: 1, title: 'off by one', body: 'x', severity: 'high' };

test('the first review step after a push reviews the pushed head while the forge still reports the old one', async (t) => {
  const r = pushedRepo(t);
  const seen = [];
  const exec = async (_reviewer, input) => (seen.push([input.head, input.context]), seen.length === 1 ? { status: 'done', findings: [finding], verdicts: [], dropped: [] } : { status: 'done', findings: [], verdicts: [], dropped: [] });
  const first = await r.step(exec);
  assert.deepEqual([first.status, first.round, first.head], ['fix_required', 1, r.reported.head]);

  r.write('src/app.js', 'export const app = 3;\n');
  const fixed = r.commit('fix');
  r.push();
  // The forge has not seen the push yet: it still reports the head of round 1.
  const second = await r.step(exec);
  assert.deepEqual([second.status, second.round, second.head], ['received', 2, fixed], 'a new round on the pushed head, not round 1 re-served');
  assert.deepEqual(seen.at(-1), [fixed, 'delta']);
});

test('a local commit past the pull request\'s head is named, not answered with the older round', async (t) => {
  const r = pushedRepo(t);
  let ran = 0;
  const exec = async () => (ran += 1, { status: 'done', findings: [finding], verdicts: [], dropped: [] });
  assert.equal((await r.step(exec)).status, 'fix_required');
  r.write('src/app.js', 'export const app = 3;\n');
  const local = r.commit('fix, not pushed');
  const result = await r.step(exec);
  assert.deepEqual([result.status, result.head, result.local_head, result.retry_recommended], ['incomplete', r.reported.head, local, true]);
  assert.match(result.reason, /push, then run the step again/u);
  assert.equal(ran, 1, 'nothing ran on the older head');
});

test('a local commit past the pull request`s head still deletes the engine`s own comment for a security finding first', async (t) => {
  const r = pushedRepo(t);
  assert.equal((await r.step(async () => ({ status: 'done', findings: [finding], verdicts: [], dropped: [] }))).status, 'fix_required');
  // The high finding's inline comment, as an earlier record posted it, on a repository that does not read as PRIVATE.
  const state = readLocalState(r.project(), 7);
  state.index['R1-1'].thread = { reviewId: 900, commentId: 61 };
  writeLocalState(r.project(), state);
  const calls = [];
  const posted = { id: 61, body: '<!-- aidrian-review-finding:R1-1 -->\naidrian review, finding R1-1\ntext', user: { login: 'me' }, author_association: 'MEMBER', pull_request_review_id: 900 };
  Object.assign(r.forge, {
    visibility: () => 'PUBLIC',
    viewer: () => 'me',
    reviewComments: () => [posted],
    reviewComment: (_repo, _n, id) => (calls.push(['read', id]), id === 61 ? posted : null),
    deleteReviewComment: (_repo, id) => (calls.push(['delete', id]), null),
  });
  r.write('src/app.js', 'export const app = 3;\n');
  r.commit('fix, not pushed');
  const result = await r.step(() => assert.fail('nothing runs on the older head'));
  assert.equal(result.status, 'incomplete');
  assert.match(result.reason, /push, then run the step again/u);
  assert.deepEqual(result.comment_deletes.deleted, [{ finding: 'R1-1', kind: 'review_comment', id: 61 }], 'the stop comes after the delete');
  assert.deepEqual(calls, [['read', 61], ['delete', 61]]);
});

test('a checkout on another branch, stacked on the pull request, reviews the head the forge reports', async (t) => {
  const r = pushedRepo(t);
  r.git('switch', '-q', '-c', 'stacked');
  r.write('src/other.js', 'export const other = 1;\n');
  r.commit('stacked work');
  // codex-local reads the checkout, so this step stops on the checkout, with the reported head named: never `stacked`.
  const result = await r.step(async () => ({ status: 'done', findings: [], verdicts: [], dropped: [] }));
  assert.equal(result.head, r.reported.head);
  assert.equal(result.local_head, undefined);
});

// The forge has not seen a push: the checkout's `origin/feat` is one commit past the head it reports.
const pushedPast = (r) => {
  r.write('src/app.js', 'export const app = 3;\n');
  const pushed = r.commit('pushed');
  // process-proof: a real push moves origin/feat past the head the fake forge still reports.
  r.push();
  return pushed;
};
const clean = async () => ({ status: 'done', findings: [], verdicts: [], dropped: [] });

test('a fork\'s pull request on a branch of the same name reviews the head the forge reports, not this checkout\'s upstream', async (t) => {
  const r = pushedRepo(t);
  pushedPast(r);
  r.reported.repo = ['other', 'r'];
  // codex-local reads the checkout, which sits on this checkout's own `feat`, so the step stops there, with the reported
  // head named: never the unrelated upstream commit.
  const result = await r.step(clean);
  assert.equal(result.head, r.reported.head);
  assert.equal(result.checkout_head, r.reported.head);
  assert.equal(result.local_head, undefined);
});

test('a fork\'s pull request on a branch of the same name names no unpushed commit past this checkout\'s upstream', async (t) => {
  const r = pushedRepo(t);
  r.reported.repo = ['other', 'r'];
  r.write('src/app.js', 'export const app = 3;\n');
  r.commit('local, not pushed');
  const result = await r.step(clean);
  assert.equal(result.local_head, undefined);
  assert.equal(result.head, r.reported.head);
  assert.doesNotMatch(result.reason ?? '', /push, then run the step again/u);
});

// One fixture for the cases below, each asking headToReview itself, which is what the step asks (the two fork cases
// above run the step): origin/feat is one commit past the head the forge reports, and each case restores what it moves.
test('the upstream counts only on a remote that names the head repository on the pull request\'s host', async (t) => {
  const r = pushedRepo(t);
  const pushed = pushedPast(r);
  const reported = r.reported.head;
  const at = (headRepo) => headToReview(r.dir, reported, 'feat', headRepo);
  // process-proof: git's own fetch URL for origin is the value headToReview reads as the fixture's repository.
  assert.deepEqual(remoteIdentity(r.git('remote', 'get-url', 'origin')), { host: 'github.com', path: 'o/r' }, 'the fixture names o/r');

  await t.test('the head repository itself, in any case, is trusted', () => {
    assert.deepEqual(at('github.com/o/r'), { head: pushed });
    assert.deepEqual(at('GitHub.com/O/R'), { head: pushed });
  });
  await t.test('no head repository, as a deleted fork\'s, reads the report', () => {
    assert.deepEqual(at(null), { head: reported });
  });
  await t.test('another repository on the same host reads the report', () => {
    assert.deepEqual(at('github.com/other/r'), { head: reported });
  });
  await t.test('the same owner and name on another host reads the report', () => {
    assert.deepEqual(at('ghe.example.com/o/r'), { head: reported });
    // process-proof: headToReview reads origin's fetch URL, now on another host, the same o/r path kept.
    r.git('config', 'remote.origin.url', 'https://ghe.example.com/o/r.git');
    assert.deepEqual(at('github.com/o/r'), { head: reported });
    // process-proof: the next cases read origin at github.com's o/r again.
    r.git('config', 'remote.origin.url', ORIGIN);
  });
  await t.test('an insteadOf rewrite that sends the configured URL to another host reads the report', () => {
    // process-proof: git fetches origin from ghe.example.com's o/r, though remote.origin.url still names github.com's.
    r.git('config', 'url.https://ghe.example.com/.insteadOf', 'https://github.com/');
    // process-proof: git's own raw remote.origin.url still names github.com's o/r under the rewrite.
    assert.equal(r.git('config', '--get', 'remote.origin.url'), ORIGIN);
    assert.deepEqual(at('github.com/o/r'), { head: reported });
    // process-proof: the next cases read origin at github.com's o/r again, with no rewrite.
    r.git('config', '--unset', 'url.https://ghe.example.com/.insteadOf');
  });
  await t.test('a remote in a folder on disk names no forge repository, and reads the report', () => {
    // process-proof: headToReview reads origin's fetch URL, now a folder whose last two parts are o/r.
    r.git('config', 'remote.origin.url', '/srv/git/o/r.git');
    assert.deepEqual(at('github.com/o/r'), { head: reported });
    // process-proof: the no-tracking-remote case reads origin back at github.com's o/r, off the folder on disk.
    r.git('config', 'remote.origin.url', ORIGIN);
  });
  await t.test('a pushurl naming another repository reads the report', () => {
    // process-proof: git pushes origin to other/r, so origin/feat moves on a push the head repository never received.
    r.git('config', 'remote.origin.pushurl', 'https://github.com/other/r.git');
    assert.deepEqual(at('github.com/o/r'), { head: reported });
    // process-proof: the next cases push origin back to its fetch URL, github.com's o/r.
    r.git('config', '--unset', 'remote.origin.pushurl');
  });
  await t.test('a pushInsteadOf rewrite that sends pushes to another repository reads the report', () => {
    // process-proof: git still fetches origin from github.com's o/r, but pushes to ghe.example.com under this rewrite.
    r.git('config', 'url.https://ghe.example.com/.pushInsteadOf', 'https://github.com/');
    assert.deepEqual(at('github.com/o/r'), { head: reported });
    // process-proof: the next cases push origin to github.com's o/r again, with no push rewrite.
    r.git('config', '--unset', 'url.https://ghe.example.com/.pushInsteadOf');
  });
  await t.test('a branch with no tracking remote reads the report', () => {
    // process-proof: headToReview reads branch.feat.remote from git config, which this unset removes.
    r.git('config', '--unset', 'branch.feat.remote');
    assert.deepEqual(at('github.com/o/r'), { head: reported });
  });
});

test('headRepoOf builds host/owner/name from the pull request, or null when any part is missing', () => {
  const url = 'https://github.com/base/r/pull/7';
  assert.equal(headRepoOf({ url, headRepository: { name: 'r' }, headRepositoryOwner: { login: 'o' } }), 'github.com/o/r');
  assert.equal(headRepoOf({ url: 'https://ghe.example.com/base/r/pull/7', headRepository: { name: 'r' }, headRepositoryOwner: { login: 'o' } }), 'ghe.example.com/o/r');
  assert.equal(headRepoOf({ url, headRepository: null, headRepositoryOwner: { login: 'o' } }), null);
  assert.equal(headRepoOf({ url, headRepository: { name: 'r' } }), null);
  assert.equal(headRepoOf({ headRepository: { name: 'r' }, headRepositoryOwner: { login: 'o' } }), null);
  assert.equal(headRepoOf({ url, headRepository: { name: 'x/r' }, headRepositoryOwner: { login: 'o' } }), null);
  assert.equal(headRepoOf({}), null);
});
