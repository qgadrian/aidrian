import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { pluginRepository } from '../plugins/aidrian/lib/config.mjs';
import { recordPath } from '../plugins/aidrian/lib/feedback-record.mjs';
import { pathsProblem, runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt, repositoryStateDir } from '../plugins/aidrian/lib/project.mjs';
import { repoName } from '../plugins/aidrian/lib/remotes.mjs';
import { fromProject, fromProjectsProblem, fromProjectsProblems, isPluginTarget, policyLinkProblem, projectHash } from '../plugins/aidrian/lib/review/from-projects.mjs';
import { ONLY_NON_BEHAVIOUR } from '../plugins/aidrian/lib/review/plan.mjs';
import { mergeQueueProblem, signoffFolder } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { CAPPED, emptyState, FINISHED, foreignRecords, recordFile, recordFolders, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { guardWaiver } from '../plugins/aidrian/lib/review/waiver.mjs';
import { check as checkAt, checkMcp, judgeMerge, readMerge, unattendedProblem } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { lexCommand, readInvocation, sourceOf } from '../plugins/aidrian/lib/shell-lex.mjs';
import { DELIVERS, plannedOn, SESSION } from './merge-trust-fixture.mjs';

// A merge from another project (docs/review.md#a-merge-from-another-project): a project run's driver pinned to
// acme/widgets (A) merges pull request #7 of acme/notes (B), only when B's own team lists A on the forge, and every
// unattended check then runs against B, its review record read from B's own state folder, never A's.

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const OLD = '1234567890abcdef1234567890abcdef12345678';
const BOT = 'chatgpt-codex-connector';
const CHECKS = { requiredChecks: ['e2e'], conditionalChecks: [], ignoreCancelledChecks: [] };
// B's team: auto-merge allowed, A listed. No `state.dir`, so B's records are in its default state folder.
const teamOf = (autoMerge = {}) => ({ version: 1, github: { ...CHECKS, autoMerge: { allow: true, strategy: 'squash', deleteBranch: true, fromProjects: ['acme/widgets'], ...autoMerge } } });
// The merge names B's host in its own words, as the route needs.
const MERGE = `gh pr merge 7 -R github.com/acme/notes --squash --match-head-commit ${HEAD}`;

const card = (sha = HEAD) => ({
  id: 9, login: BOT, bot: true, association: 'NONE', at: '2026-12-10T10:00:00Z', editors: [BOT], editsComplete: true,
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: false, has_unresolved_findings: false, status: 'completed' } })} -->`,
});
// The forge's review trail of B's #7 at HEAD, holding B's config `text` on both branches, which every check passes.
const trailOf = (text, over = {}) => ({
  viewer: 'adrian', url: 'https://github.com/acme/notes/pull/7', head: HEAD, base: 'main', baseOid: 'b'.repeat(40), author: 'adrian', draft: false, mergeQueue: false, reviewDecision: '', latestReviews: [],
  checks: { head: HEAD, rows: [{ name: 'e2e', state: 'SUCCESS' }], complete: true },
  files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 1, filesComplete: true,
  reviews: [], reviewsComplete: true, comments: [card()], commentsComplete: true,
  branches: { default: { name: 'main', pointer: null, config: text, knowledge: null }, base: { name: 'main', pointer: null, config: text } },
  headRef: 'fix/merge-guard', title: 'fix(guard): a fix the run waits on', body: '', messages: [{ oid: HEAD, message: 'fix: guard' }], messagesComplete: true,
  closingIssues: [], closingIssuesComplete: true,
  ...over,
});
const notFound = () => Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
// B's git tree, one folder a SHA or ref, the same on both branches and at the head: the root holds the `.aidrian` folder
// and `docs/`, `.aidrian` holds config.json, the blob of `config` at mode `configMode`, and `docs/` a regular guide.md.
// `aidrian` is the root's entry for `.aidrian`, a folder unless a test makes it a link.
const AIDRIAN = { path: '.aidrian', mode: '040000', type: 'tree', sha: 'd'.repeat(40) };
const blobId = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
const treeOf = ({ config, configMode = '100644', aidrian = AIDRIAN } = {}) => (sha) => {
  const root = [aidrian, { path: 'docs', mode: '040000', type: 'tree', sha: 'e'.repeat(40) }];
  const entries = { main: root, [HEAD]: root, ['d'.repeat(40)]: [{ path: 'config.json', mode: configMode, type: 'blob', sha: blobId(config) }], ['e'.repeat(40)]: [{ path: 'guide.md', mode: '100644', type: 'blob', sha: 'a'.repeat(40) }] }[sha];
  if (!entries) throw notFound();
  return { sha, tree: entries, truncated: false };
};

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
  const local = path.join(dir, '.aidrian.local.json');
  writeFileSync(local, SWITCH_ON);
  // Its project, opened once, and again only after `setLocal` rewrites the local file: each opening costs git reads.
  let opened = null;
  let written = SWITCH_ON;
  const setLocal = (text) => {
    if (text === written) return;
    writeFileSync(local, text);
    written = text;
    opened = null;
  };
  return { dir, project: () => (opened ??= projectAt(dir)), setLocal };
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
  const folders = [path.join(root, 'a-state'), bState, signoffFolder()];
  t.after(() => {
    a.setLocal(SWITCH_ON);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });
  // The driver of a run pinned to A, its run's main checkout A's.
  const source = () => ({ host: 'github.com', repo: 'acme/widgets', run: 'launch', home: a.project() });
  // A record of #7 of `repo`, in the state folder of a checkout whose origin spells it `spelled`, as B's review writes it:
  // B's own by default.
  // A finished outcome is planned under the review settings B's team commits, as B's review step records them, unless
  // the edit set `settings` itself.
  const bRecord = (edit, { repo = 'acme/notes', spelled = repo } = {}) => {
    const state = emptyState(7, repo);
    edit(state);
    if ((FINISHED.has(state.outcome?.status) || CAPPED.has(state.outcome?.status)) && !Object.hasOwn(state.outcome, 'settings')) state.outcome.settings = plannedOn(JSON.stringify(team));
    const folder = repositoryStateDir('github.com', spelled);
    folders.push(folder);
    const file = recordFile(foreignRecords(folder, repo), 7, repo);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  };
  const received = (head = HEAD) => (state) => {
    state.outcome = { status: 'received', head, at: '2026-12-10T09:00:00.000Z' };
  };
  return { root, a, b, bState, source, bRecord, received, text: JSON.stringify(team) };
}

// The merge guard's check of `command` by the driver, from A's main checkout, on a clock that stands at the call; with
// `tool`, of that merge tool call instead.
function guard(fx, { command = MERGE, tool = null, trail = trailOf(fx.text), source = fx.source, mark = { root: fx.a.dir }, calls = [], tree = treeOf({ config: fx.text }), forge: more = {} } = {}) {
  const at = Date.now();
  const forge = () => ({
    repository: () => ({ default_branch: 'main' }),
    tree: (_repo, sha) => tree(sha),
    contents: () => {
      throw notFound();
    },
    reviewTrail: (repo, n, options) => (calls.push(['reviewTrail', repo, n, options?.host]), trail),
    ...more,
  });
  const options = { cwd: fx.a.dir, input: { session_id: 'driver-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD }), unattendedMark: () => mark, trustForge: forge, source, startedAt: at, now: () => at };
  return tool ? checkMcp(tool, options) : checkAt(command, { ...options, env: {} });
}

// `aidrian pr auto-merge 7 --check --json` by the driver, from the checkout of B, the pull request at `url`, the driver's
// hold naming `held`'s main checkout (A's), and the run's issue `runIssue` (none).
function gate(t, fx, { trail = trailOf(fx.text), files = ['src/app.js'], source = fx.source, unattended = true, url = 'https://github.com/acme/notes/pull/7', held = { root: fx.a.dir }, runIssue, tree = treeOf({ config: fx.text }) } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const changed = files.map((each) => ({ path: each, changeType: 'MODIFIED' }));
  const forge = {
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', baseRefOid: 'b'.repeat(40), author: { login: 'adrian' }, url, files: changed, changedFiles: changed.length, reviewDecision: '', latestReviews: [] }),
    repository: () => ({ default_branch: 'main' }),
    contents: (_repo, file) => {
      if (file !== '.aidrian/config.json') throw notFound();
      return { type: 'file', encoding: 'base64', content: Buffer.from(fx.text).toString('base64') };
    },
    compare: () => ({ behind_by: 0 }),
    tree: (_repo, sha) => tree(sha),
    viewer: () => 'adrian',
    conversationComments: () => [],
    reviews: () => [],
    reviewComments: () => [],
    reviewTrail: () => trail,
  };
  const code = runAutoMerge(['7', '--check', '--json'], fx.b.project(), { forge, held: () => held, unattended: () => unattended, source, mark: () => ({ mark: null }), runIssue: () => runIssue, runHost: DELIVERS, session: SESSION });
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
  fx.a.setLocal(JSON.stringify({ github: { autoMerge: 'off' } }));
  assert.match(guard(fx) ?? '', /this machine has not opted in to auto-merge \(github\.autoMerge in .*widgets\/\.aidrian\.local\.json, the project run's main checkout, which a merge from another project needs set on: unset is off\)/u);
  assert.equal(gate(t, fx).result.reason, 'local');
});

test('a merge from another project is refused when that repository`s team does not list the run`s repository', (t) => {
  for (const team of [teamOf({ fromProjects: [] }), { ...teamOf({ fromProjects: ['acme/other'] }), state: { dir: '../elsewhere' } }]) {
    const fx = fixture(t, { team });
    fx.bRecord(fx.received());
    assert.match(guard(fx) ?? '', /^Blocked: no Human attends this session, and this merges pull request #7, but acme\/notes does not list acme\/widgets in github\.autoMerge\.fromProjects on main/u);
    const off = gate(t, fx);
    assert.deepEqual([off.code, off.result.reason], [1, 'team']);
    assert.match(off.result.why, /does not list acme\/widgets in github\.autoMerge\.fromProjects/u);
    assert.equal(off.result.others.some(({ why }) => why.includes('sets state.dir on main')), 'state' in team, 'its other refusal is listed');
  }
  // A base whose config lists A, while the default branch does not, grants nothing.
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const bare = JSON.stringify(teamOf({ fromProjects: [] }));
  const trail = trailOf(fx.text, { base: 'release', branches: { default: { name: 'main', pointer: null, config: bare, knowledge: null }, base: { name: 'release', pointer: null, config: fx.text } } });
  assert.match(guard(fx, { trail }) ?? '', /does not list acme\/widgets in github\.autoMerge\.fromProjects on main\b/u);
  // A session that drives no run is held to its own repository, as before.
  assert.match(guard(fx, { source: () => null }) ?? '', /it names github\.com\/acme\/notes, and this session works in acme\/widgets/u);
});

// Review round 3 (R1-3): a config.json that does not parse reads as the defaults, whose list is empty. The gate and the
// merge guard name the failed read first, never the team's refusal, and both still refuse.
test('a merge from another project whose team config does not parse is refused as a failed read, never as a list that omits the run', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  fx.text = '{ not json';
  const denied = guard(fx) ?? '';
  assert.match(denied, /^Blocked: no Human attends this session, and this merges pull request #7, but acme\/notes's github\.autoMerge\.fromProjects could not be read \(.*does not parse.*\)/u);
  const off = gate(t, fx);
  assert.deepEqual([off.code, off.result.allow, off.result.reason], [1, false, 'team']);
  assert.match(off.result.why, /^acme\/notes's github\.autoMerge\.fromProjects could not be read \(.*does not parse.*\), so this project run of acme\/widgets may not merge in it$/u);
  assert.doesNotMatch(off.result.why, /does not list/u);
  // Review round 4 (R1-3): nor does the rest of the verdict say the team's list omits the run.
  assert.doesNotMatch(JSON.stringify(off.result.others ?? []), /does not list/u, JSON.stringify(off.result.others));
});

// Review round 4 (R1-3): only the branch whose config did not parse is left out of the list's refusal; a branch read
// whole that omits the run is still named, beside the failed read.
test('a cross-project refusal names the failed read of one branch, and the list refusal only of the branch that was read', () => {
  const from = { repo: 'acme/notes', host: 'github.com', source: { host: 'github.com', repo: 'acme/widgets' } };
  const read = { version: 1, github: { autoMerge: { fromProjects: [] } } };
  const failed = '".aidrian/config.json" on acme/notes main does not parse as a config of this folder version, so no key of it was read';
  const one = [...fromProjectsProblems({ main: 'main', policy: {}, basePolicy: {}, unread: failed, unreadOn: ['main'] }, null, from)];
  assert.deepEqual(one.map((why) => /could not be read|does not list/u.exec(why)?.[0]), ['could not be read']);
  const both = [...fromProjectsProblems({ main: 'main', policy: {}, basePolicy: read, unread: failed, unreadOn: ['main'] }, 'release', from)];
  assert.deepEqual(both.map((why) => /could not be read|does not list \S+ in github\.autoMerge\.fromProjects on [^\s,]+/u.exec(why)?.[0]), ['could not be read', 'does not list acme/widgets in github.autoMerge.fromProjects on release']);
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

test('a merge from another project leaves a base that requires a merge queue to the Human, and one the forge cannot tell', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  // On such a base gh asks GitHub to merge later, which it may do once the head has moved.
  const queued = /its base main requires a merge queue, where gh asks GitHub to merge it later/u;
  const trail = trailOf(fx.text, { mergeQueue: true });
  assert.match(guard(fx, { trail }) ?? '', queued);
  const off = gate(t, fx, { trail });
  assert.deepEqual([off.code, off.result.reason], [1, 'team']);
  assert.match(off.result.why, queued);
  assert.match(mergeQueueProblem({ mergeQueue: null }, 'main') ?? '', /whether its base main requires a merge queue cannot be told/u);
  assert.equal(mergeQueueProblem({ mergeQueue: false }, 'main'), null);
});

test('a session no Human attends merges only through gh pr merge: every gh api merge, and every gh api call its shell words may make one, is refused', () => {
  const read = (command) => readMerge(readInvocation(lexCommand(command)[0]), {});
  const at = Date.now();
  const deny = (command) => unattendedProblem({ project: null, merge: read(command), mark: { root: '/nowhere' }, startedAt: at, now: () => at }) ?? '';
  const sha = `-f sha=${HEAD}`;
  // GitHub routes a path with a query or fragment after /merge as the merge itself: read as one, attended or not.
  for (const suffix of ['?x=1', '#x']) {
    const merge = read(`gh api -X PUT repos/acme/widgets/pulls/7/merge${suffix} ${sha}`);
    assert.deepEqual([merge?.pr, merge?.head, merge?.repo, merge?.api], [7, HEAD, 'acme/widgets', true], suffix);
  }
  const only = /merges through `gh api`, and a session no Human attends merges only through `gh pr merge`, which sends the head it names to the host and repository it names: merge with `gh pr merge https:\/\/<host>\/<owner>\/<name>\/pull\/7 <the team's strategy flag, such as --squash> --match-head-commit <the 40-character head>`/u;
  for (const command of [
    `gh api -X PUT repos/acme/widgets/pulls/7/merge ${sha}`,
    `gh api -X PUT /repos/acme/widgets/pulls/7/merge?x=1 ${sha}`,
    `gh api --hostname github.com -X PUT https://ghe.example.com/api/v3/repos/acme/widgets/pulls/7/merge ${sha}`,
    `gh api -X PUT repos/acme/widgets/pulls/7/merge ${sha} --input body.json`,
    `gh api -X PUT "$BASE"/repos/acme/widgets/pulls/7/merge ${sha}`,
  ]) assert.match(deny(command), only, command);
  // A word the shell fills in may set the endpoint, the method, a field, or --input: such a call that may write to a path
  // that may reach a merge is held as one.
  const unsure = /is a `gh api` call that may merge a pull request, as a word the shell fills in, its method, or its path may make it/u;
  for (const command of [
    'gh api -X PUT "$ENDPOINT"',
    `gh api repos/acme/widgets/pulls/7/merge $ARGS`,
    `gh api "$X" repos/acme/widgets/pulls/7/merge`,
    'gh api -X PUT repos/acme/widgets/pulls/$N/comments',
    'gh api repos/acme/widgets/merges -f base=main -f head=fix/guard',
    'gh api -X PUT repos/acme/widgets/pulls/7//merge',
    'gh api -X PUT repos/acme/widgets/pulls/7/%6derge',
    'gh api graphql -F n=$N -f query=\'query { viewer { login } }\'',
  ]) {
    assert.equal(read(command)?.unsure, true, command);
    assert.match(deny(command), unsure, command);
  }
  // What only reads, or writes where no merge is, is no merge: a quoted variable stays one word.
  for (const command of [
    'gh api "repos/acme/widgets/pulls/$N/comments"',
    'gh api repos/acme/widgets/pulls/7/merge',
    'gh api repos/acme/widgets/issues/7/comments -f body="$BODY"',
    'gh api graphql -F n="$N" -f query=\'query { viewer { login } }\'',
  ]) assert.equal(read(command), null, command);
});

test('a gh api path the shell fills in passes a session no Human attends only as whole digit segments, which cannot reach a merge', () => {
  const read = (command) => readMerge(readInvocation(lexCommand(command)[0]), {});
  const at = Date.now();
  const deny = (command) => unattendedProblem({ project: null, merge: read(command), mark: { root: '/nowhere' }, startedAt: at, now: () => at }) ?? '';
  const digits = (name) => `\${${name}//[^0-9]/}`;
  // Double-quoted, `${NAME//[^0-9]/}` fills a whole segment with digits alone, whatever the variable holds, so the
  // path is its literal parts', and none of these reaches a merge, whatever the method.
  for (const command of [
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -f body='Addressed in abc1234.' --jq .html_url`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/\${CID//[!0-9]/}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/${digits('N')}/comments/${digits('CID')}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/issues/${digits('N')}/comments" -f body=x`,
    `gh api --method POST "repos/OWNER/REPO/issues/comments/${digits('CID')}/reactions" -f content=+1`,
    `gh api -X PUT "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -f body=x`,
    `gh api -X "$M" "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/${digits('N')}/merge"`,
  ]) assert.equal(read(command), null, command);
  // A variable that may hold anything may hold `../../merge?x=`, which makes the reply the merge, `/replies` its query:
  // unread, as before, with a POST, a PUT, or a method the shell fills in. The refusal names the form that passes.
  const unsure = /this may merge a pull request, but it is a `gh api` call that may merge a pull request, as a word the shell fills in, its method, or its path may make it/u;
  const passes = /A call that does not merge passes with every word written out, its owner and repository included, never gh's `\{owner\}`, `\{repo\}`, or `\{branch\}`, which gh fills unchecked, or with a number in its path kept a variable only as a whole segment `\$\{NAME\/\/\[\^0-9\]\/\}` in a double-quoted endpoint, which the shell fills with digits alone, as `gh api "repos\/OWNER\/REPO\/pulls\/<n>\/comments\/\$\{ID\/\/\[\^0-9\]\/\}\/replies"/u;
  for (const command of [
    'gh api repos/OWNER/REPO/pulls/37/comments/$CID/replies -f body=\'Addressed.\' --jq .html_url',
    'gh api "repos/OWNER/REPO/pulls/37/comments/$CID/replies" -f body=x',
    'gh api -X PUT "repos/OWNER/REPO/pulls/37/comments/$CID/replies" -f body=x',
    'gh api -X "$M" "repos/OWNER/REPO/pulls/37/comments/$CID/replies" -f body=x',
    'gh api "repos/OWNER/REPO/issues/$N/comments" -f body=x',
    'gh api repos/OWNER/REPO/issues/${N}/comments -f body=x',
    // Unquoted, the word splits and globs, and may add `-X PUT` or a second endpoint.
    `gh api repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies -f body=x`,
    // Not a whole segment: an empty value leaves `merge`.
    `gh api -X PUT "repos/OWNER/REPO/pulls/37/me${digits('X')}rge" -f sha=${HEAD}`,
    `gh api -X PUT "repos/OWNER/REPO/pulls/37/merge${digits('X')}" -f sha=${HEAD}`,
    // Literal parts that may reach a merge reach it still, and an empty segment may leave `//graphql`, which gh sends to GraphQL.
    `gh api "/${digits('X')}/graphql" -f body=x`,
    `gh api -X PUT "repos/OWNER/REPO/pulls/37/merge/${digits('X')}"`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/../../merge" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/%6derge/${digits('CID')}" -f body=x`,
    // A quoted pattern matches as written, so it bounds nothing; another expansion beside it is unread.
    `gh api "repos/OWNER/REPO/pulls/37/comments/\${CID//\\[^0-9]/}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/\${CID//'[^0-9]'/}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/$P/comments/${digits('CID')}/replies" -f body=x`,
    // A word that splits beside a digit endpoint may still set the method or a second endpoint.
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" $ARGS`,
  ]) {
    assert.equal(read(command)?.unsure, true, command);
    assert.match(deny(command), unsure, command);
    assert.match(deny(command), passes, command);
  }
  // A merge path whose number or repository is a digit segment is a merge the guard cannot check, in every session.
  for (const command of [`gh api -X PUT "repos/OWNER/REPO/pulls/${digits('N')}/merge" -f sha=${HEAD}`, `gh api "repos/${digits('O')}/REPO/pulls/7/merge" -f sha=${HEAD}`]) {
    const merge = read(command);
    assert.deepEqual([merge?.pr, merge?.unreadable, merge?.api, merge?.unsure], [null, true, true, undefined], command);
  }
  // GraphQL stays the query's: a query from a file, or a field name the shell fills in, beside a digit endpoint is read
  // as a GraphQL call that may merge; so is one naming a merge mutation.
  for (const command of [
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -F query=@missing-query.graphql`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -f "$K=x"`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies" -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
    'gh api graphql -F query=@missing-query.graphql',
  ]) assert.equal(read(command)?.graphql, true, command);
});

test('a digit segment passes only as the intact filter, in one double-quoted endpoint with no quote, backslash, or gh placeholder', () => {
  const read = (command) => readMerge(readInvocation(lexCommand(command)[0]), {});
  const reply = (segment) => `gh api "repos/OWNER/REPO/pulls/37/comments/${segment}/replies" -f body=x`;
  // These dollar introducers are active. The lexer removes quotes or escapes inside their filters, but bash and
  // zsh read those filter characters literally, so the filter may keep what it should strip, `../../merge?x=` included.
  // An escaped dollar introducer instead makes the whole expression literal; the separate endpoint case covers it.
  for (const segment of [
    '${CID//["^"0-9]/}',
    '${CID//[^"0-9"]/}',
    '${CID//["!"0-9]/}',
    '${CID//[^0"-"9]/}',
    '${CID//[^"0"-"9"]/}',
    '${CID//"["^0-9"]"/}',
    '${CID//[^0-9"]"/}',
    '${CID"//"[^0-9]/}',
    '${CID//[^0-9]"/"}',
    '${CID//""[^0-9]/}',
    "${CID//['^'0-9]/}",
    "${CID//[^'0-9']/}",
    "${CID//['!'0-9]/}",
    "${CID//[^0'-'9]/}",
    "${CID//'['^0-9']'/}",
    "${CID'//'[^0-9]/}",
    '${CID//[\\^0-9]/}',
    '${CID//[\\!0-9]/}',
    '${CID//[^0\\-9]/}',
    '${CID//[^\\0-9]/}',
    '${CID//\\[^0-9\\]/}',
    '${CID\\/\\/[^0-9]/}',
    '${CID//[^0-9]\\/}',
  ]) assert.equal(read(reply(segment))?.unsure, true, segment);
  // Quoted only in part, the endpoint is not the one double-quoted string the form names.
  for (const command of [
    'gh api repos/OWNER/REPO/pulls/37/comments/"${CID//[^0-9]/}"/replies -f body=x',
    'gh api "repos/OWNER/REPO/pulls/37/comments/"${CID//[^0-9]/}"/replies" -f body=x',
    'gh api "repos/OWNER/REPO/pulls/37/comments/""${CID//[^0-9]/}/replies" -f body=x',
  ]) assert.equal(read(command)?.unsure, true, command);
  assert.equal(read(reply('${CID//[^0-9]/}')), null, 'the intact filter passes');
  assert.equal(sourceOf(lexCommand('gh api "a/${X}"')[0][2]), '"a/${X}"', 'the lexer keeps a token\'s source, quotes included');
});

test('an escaped dollar makes the non-merge endpoint literal, not an active digit filter', () => {
  const command = 'gh api "repos/OWNER/REPO/pulls/37/comments/\\${CID//[^0-9]/}/replies" -f body=x';
  const invocation = readInvocation(lexCommand(command)[0]);
  const endpoint = invocation.args[1];
  assert.equal(invocation.args[0].text, 'api');
  assert.equal(endpoint.text, 'repos/OWNER/REPO/pulls/37/comments/${CID//[^0-9]/}/replies');
  assert.equal(sourceOf(endpoint), '"repos/OWNER/REPO/pulls/37/comments/\\${CID//[^0-9]/}/replies"');
  assert.equal(endpoint.dynamic, false);
  assert.equal(endpoint.splits, undefined);
  assert.equal(endpoint.expands, undefined);
  assert.equal(readMerge(invocation, {}), null);
});

test('a gh placeholder in a writing gh api endpoint is unread, the leading repos/{owner}/{repo} included, for a session no Human attends', () => {
  const read = (command, env = {}) => readMerge(readInvocation(lexCommand(command)[0]), env);
  const at = Date.now();
  const deny = (command) => unattendedProblem({ project: null, merge: read(command), mark: { root: '/nowhere' }, startedAt: at, now: () => at }) ?? '';
  const digits = (name) => `\${${name}//[^0-9]/}`;
  // gh fills `{branch}` or `:branch` after the guard reads the path, and a branch may hold slashes and any segment: one
  // named `merge` makes `pulls/37/{branch}` the merge. gh fills `{owner}` and `{repo}` from GH_REPO or the remote
  // verbatim, unchecked as GitHub names, so a `..`, `?`, `#`, or escape there changes the path, and a GH_REPO the shell
  // exported earlier is not one the guard sees: a writing call holds no placeholder in its endpoint's path, before the
  // first `?` or `#` written in it.
  for (const command of [
    'gh api -X PUT repos/OWNER/REPO/pulls/37/{branch} -f sha=x',
    'gh api repos/OWNER/REPO/pulls/37/:branch -f sha=x',
    'gh api -X PUT repos/OWNER/REPO/pulls/37/{branch}/replies',
    'gh api -X PUT repos/{owner}/{repo}/pulls/37/{repo}',
    'gh api -X PUT repos/:owner/:repo/pulls/37/comments/5/replies',
    'gh api -X PUT repos/OWNER/REPO/pulls/37/x:owner',
    'gh api https://{branch}/repos/OWNER/REPO/issues/7/comments -f body=x',
    'gh api https://api.github.com/repos/{owner}/{repo}/issues/7/comments -f body=x',
    'gh api repos/{owner}/{repo}/pulls/37/comments/5/replies -f body=x',
    'gh api /repos/{owner}/{repo}/issues/7/comments -f body=x',
    'gh api -X DELETE repos/{owner}/{repo}/issues/comments/5',
    'gh api "repos/OWNER/REPO/issues/{branch}?x=1" -f body=x',
    'gh api "repos/OWNER/REPO/issues/7/{branch}#x" -f body=x',
    'gh api repos/OWNER/{repo}/issues/7/comments -f body=x',
    `gh api "repos/{owner}/{repo}/pulls/37/comments/${digits('CID')}/replies" -f body=x`,
    `gh api "repos/:owner/:repo/pulls/37/comments/${digits('CID')}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/{branch}" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/:branch" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/{branch}?b=1" -f body=x`,
  ]) {
    assert.equal(read(command)?.unsure, true, command);
    assert.equal(read(command, { GH_REPO: 'acme/widgets' })?.unsure, true, `${command} with GH_REPO`);
    // The refusal names the form that passes, the owner and repository written out.
    assert.match(deny(command), /its owner and repository included, never gh's `\{owner\}`, `\{repo\}`, or `\{branch\}`, which gh fills unchecked/u, command);
    assert.match(deny(command), /`gh api "repos\/OWNER\/REPO\/pulls\/<n>\/comments\//u, command);
  }
  // One only after the first `?` or `#` written in the endpoint stays in the query or fragment, whatever gh fills: it
  // cannot move the path, so a writing call that reaches no merge passes, the digit form included.
  for (const command of [
    'gh api "repos/OWNER/REPO/issues/7/comments?x={branch}" -f body=x',
    'gh api "repos/OWNER/REPO/issues/7/comments#{branch}" -f body=x',
    'gh api -X PUT "repos/OWNER/REPO/pulls/37/comments/5/replies?x=:owner&y={repo}"',
    'gh api "https://api.github.com/repos/OWNER/REPO/issues/7/comments?x={branch}" -f body=x',
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies?b={branch}" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies#{branch}" -f body=x`,
  ]) {
    assert.equal(read(command), null, command);
    assert.equal(read(command, { GH_REPO: 'o/r?' }), null, `${command} with GH_REPO`);
  }
  // A read writes nothing, a placeholder included.
  for (const command of [
    'gh api repos/OWNER/REPO/pulls/37/{branch}',
    'gh api --paginate repos/{owner}/{repo}/pulls/37/comments',
    'gh api -X GET repos/{owner}/{repo}/issues/37/comments -f per_page=100',
  ]) assert.equal(read(command), null, command);
  // A merge path with any placeholder is a merge the guard cannot check, in every session, whatever GH_REPO says:
  // `{branch}` may name another repository or path, and `{owner}` or `{repo}` another one gh never checks.
  for (const command of [
    `gh api -X PUT repos/{owner}/{repo}/pulls/7/merge -f sha=${HEAD}`,
    `gh api repos/{owner}/{repo}/pulls/7/merge -f merge_method=squash`,
    `gh api -X PUT repos/acme/{repo}/pulls/7/merge -f sha=${HEAD}`,
    `gh api -X PUT repos/{owner}/{branch}/pulls/7/merge -f sha=${HEAD}`,
    `gh api -X PUT {branch}/repos/OWNER/REPO/pulls/7/merge -f sha=${HEAD}`,
    `gh api -X PUT repos/:owner/:repo/pulls/7/merge -f sha=${HEAD}`,
    `gh api -X PUT "repos/OWNER/REPO/pulls/7/merge?x={owner}" -f sha=${HEAD}`,
    `gh api -X PUT "repos/OWNER/REPO/pulls/7/merge?x={branch}" -f sha=${HEAD}`,
  ]) {
    for (const env of [{}, { GH_REPO: 'acme/widgets' }]) {
      const merge = read(command, env);
      assert.deepEqual([merge?.pr, merge?.unreadable, merge?.api, merge?.unsure], [null, true, true, undefined], command);
    }
  }
});

test('a placeholder only in a merge path\'s fragment is read: a request never sends its fragment', () => {
  const read = (command, env = {}) => readMerge(readInvocation(lexCommand(command)[0]), env);
  for (const env of [{}, { GH_REPO: 'acme/widgets' }]) {
    const merge = read(`gh api -X PUT "repos/acme/notes/pulls/7/merge#{branch}" -f sha=${HEAD}`, env);
    assert.deepEqual([merge?.pr, merge?.repo, merge?.head, merge?.unreadable], [7, 'acme/notes', HEAD, undefined]);
    const queried = read(`gh api -X PUT "repos/acme/notes/pulls/7/merge?x={branch}#y" -f sha=${HEAD}`, env);
    assert.deepEqual([queried?.pr, queried?.unreadable], [null, true]);
  }
});

test('a lower-case braced name gh does not fill is no placeholder: it passes as written', () => {
  const read = (command) => readMerge(readInvocation(lexCommand(command)[0]), {});
  const digits = (name) => `\${${name}//[^0-9]/}`;
  // gh's pattern meets any `{name}` of lower-case letters, but fills only `{owner}`, `{repo}`, and `{branch}`, and
  // `:owner`, `:repo`, and `:branch` before a character that is no letter, digit, or `_`; it sends the rest as written.
  for (const command of [
    'gh api repos/OWNER/REPO/issues/7/comments/{draft} -f body=x',
    'gh api -X PATCH repos/OWNER/REPO/issues/{draft}/comments -f body=x',
    'gh api "repos/OWNER/REPO/issues/7/comments?state={draft}" -f body=x',
    'gh api repos/OWNER/REPO/issues/7/comments/{Owner} -f body=x',
    'gh api repos/OWNER/REPO/issues/7/comments/:owners -f body=x',
    'gh api repos/OWNER/REPO/issues/7/comments/:repo_x -f body=x',
    `gh api "repos/OWNER/REPO/{draft}/pulls/37/comments/${digits('CID')}/replies" -f body=x`,
    `gh api "repos/OWNER/REPO/pulls/37/comments/${digits('CID')}/replies?tag={draft}" -f body=x`,
  ]) assert.equal(read(command), null, command);
  // A name gh fills beside one it does not is still unread.
  assert.equal(read('gh api repos/OWNER/REPO/issues/7/{draft}/{branch} -f body=x')?.unsure, true);
});

test('a merge names its host and repository in its own words only by a URL, a host-named -R, or a GH_REPO the command itself assigns', () => {
  const read = (command, env = {}) => readMerge(readInvocation(lexCommand(command)[0]), env);
  const named = `--squash --match-head-commit ${HEAD}`;
  for (const command of [`gh pr merge https://github.com/acme/notes/pull/7 ${named}`, `gh pr merge 7 -R github.com/acme/notes ${named}`, `GH_REPO=github.com/acme/notes gh pr merge 7 ${named}`]) {
    assert.equal(read(command).hostGiven, true, command);
  }
  // gh resolves a number against the checkout's remotes, a bare owner/name on GH_HOST or its default host, and a GH_REPO
  // the shell exported may not be the one the guard reads.
  for (const [command, env] of [[`gh pr merge 7 ${named}`, {}], [`gh pr merge 7 -R acme/notes ${named}`, {}], [`GH_HOST=github.com gh pr merge 7 ${named}`, {}],
    [`gh pr merge 7 ${named}`, { GH_REPO: 'github.com/acme/notes' }], [`GH_REPO=acme/notes gh pr merge 7 ${named}`, {}]]) {
    assert.equal(read(command, env).hostGiven, undefined, `${command} ${JSON.stringify(env)}`);
  }
});

test('a merge takes its number, repository, and host from one read of its pull request URL, in the one form gh and the guard read alike', () => {
  const read = (command) => readMerge(readInvocation(lexCommand(command)[0]), {});
  const named = `--squash --match-head-commit ${HEAD}`;
  const plain = read(`gh pr merge https://github.com/acme/notes/pull/7/ ${named}`);
  assert.deepEqual([plain.pr, plain.repo, plain.hosts, plain.hostGiven, plain.unreadable], [7, 'acme/notes', ['github.com'], true, false]);
  // gh resolves the pull request from the URL's decoded path, which any other form may make another than its text shows.
  for (const url of ['https://github.com/acme/n%6Ftes/pull/7', 'https://github.com/acme/notes/pull/%37', 'https://github.com/acme/notes/pull/7?x=1', 'https://github.com/acme/notes/pull/7#x',
    'https://me@github.com/acme/notes/pull/7', 'https://github.com/acme/notes/pull/7/files', `https://github.com/acme/${'.'.repeat(2)}/notes/pull/7`, 'http://github.com/acme/notes/pull/7',
    'https://github.com/acme\\notes/pull/7']) {
    const merge = read(`gh pr merge '${url}' ${named}`);
    assert.deepEqual([merge.pr, merge.unreadable, merge.hostGiven, merge.hostUnread], [null, true, undefined, true], url);
  }
  // A selector gh may read otherwise is refused too, as is a branch whose name holds a pull request's path.
  for (const command of [`gh pr merge 7 -R github.com/acme/n%6Ftes ${named}`, `GH_REPO=github.com/acme/n%6Ftes gh pr merge 7 ${named}`,
    `gh pr merge https://github.com/acme/notes/pull/7 -R github.com/acme/n%6Ftes ${named}`]) assert.equal(read(command).unreadable, true, command);
  assert.equal(read(`gh pr merge fix/pull/7 ${named}`).pr, null, 'a branch gh looks up');
  // gh takes a URL's hostname with no port and a lowercase `www.` dropped: so does the guard, and those match the host.
  for (const command of [`gh pr merge https://github.com:443/acme/notes/pull/7 ${named}`, `gh pr merge https://www.github.com/acme/notes/pull/7 ${named}`]) {
    const merge = read(command);
    assert.deepEqual([merge.pr, merge.repo, merge.hosts, merge.unreadable], [7, 'acme/notes', ['github.com'], false], command);
  }
  // A selector's host gh may rewrite once or twice is refused, not guessed: upper case, a port, or `www.` in any case.
  for (const command of [`gh pr merge 7 -R https://WWW.github.com/acme/notes ${named}`, `gh pr merge 7 -R https://Www.Github.com/acme/notes ${named}`,
    `gh pr merge 7 -R https://github.com:443/acme/notes ${named}`, `gh pr merge 7 -R https://www.github.com:443/acme/notes ${named}`,
    `GH_REPO=WWW.github.com/acme/notes gh pr merge 7 ${named}`, `gh pr merge 7 -R GitHub.com/acme/notes ${named}`]) {
    const merge = read(command);
    assert.deepEqual([merge.unreadable, merge.hostUnread], [true, true], command);
  }
  for (const command of [`gh pr merge 7 -R https://github.com/acme/notes ${named}`, `GH_REPO=github.com/acme/notes gh pr merge 7 ${named}`]) {
    const merge = read(command);
    assert.deepEqual([merge.unreadable, merge.hosts], [false, ['github.com']], command);
  }
  // GH_REPO selects nothing beside a pull request URL, which gh resolves first: it is not read there.
  assert.equal(read(`GH_REPO=github.com/acme/n%6Ftes gh pr merge https://github.com/acme/notes/pull/7 ${named}`).unreadable, false);
  // A merge the guard cannot read is refused before anything is read, attended or not.
  const at = Date.now();
  assert.match(judgeMerge({ project: null, ...read(`gh pr merge https://github.com/acme/n%6Ftes/pull/7 ${named}`), viewPr: () => assert.fail('no view'), startedAt: at, now: () => at }) ?? '', /could not read which one/u);
});

test('a judge`s verdict stands only for the pull request the merge names, read on its host', (t) => {
  const state = emptyState(7, 'acme/notes');
  state.outcome = { status: 'round_limit', head: HEAD, at: '2026-11-18T09:00:00.000Z' };
  const project = { localUnattendedWaiver: 'on', root: '/nowhere' };
  const at = Date.now();
  const asked = [];
  const forge = (url) => () => ({ change: (ref, fields, given) => (asked.push(given?.repo), { number: 7, headRefOid: HEAD, baseRefName: 'main', url }) });
  const waive = (over) => guardWaiver({ project, state, pr: 7, head: HEAD, named: true, repo: 'acme/notes', startedAt: at, now: () => at, ...over });
  // The verdict's pull request is read on the named host, and must be the one the merge names.
  const destination = { host: 'github.com', repo: 'acme/notes', number: 7 };
  const other = waive({ unattended: true, destination, forge: forge('https://ghe.example.com/acme/notes/pull/7') });
  assert.match(other.route, /A judge's verdict cannot stand for this head: gh found https:\/\/ghe\.example\.com\/acme\/notes\/pull\/7, not the pull request the merge names, https:\/\/github\.com\/acme\/notes\/pull\/7\./u);
  assert.equal(other.allow, false);
  assert.deepEqual(asked, ['github.com/acme/notes'], 'read with the host in --repo');
  // gh's view may give the host as a URL with a port or a `www.`: read as gh reads it, it is the same pull request, and
  // the review trail is read on that host. A checkout of its own gives the project's folder; the trail read then fails.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-waiver-host-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  const trailHosts = [];
  const reaching = (url) => () => ({ ...forge(url)(), reviewTrail: (name, n, given) => (trailHosts.push([name, n, given?.host]), assert.fail('trail down')) });
  for (const url of ['https://www.github.com/acme/notes/pull/7', 'https://github.com:443/acme/notes/pull/7']) {
    assert.doesNotMatch(waive({ project: { ...project, root: dir }, unattended: true, destination, forge: reaching(url) }).route ?? '', /gh found/u, url);
  }
  assert.deepEqual(trailHosts, [['acme/notes', 7, 'github.com'], ['acme/notes', 7, 'github.com']], 'the trail is read on gh\'s host');
  assert.match(waive({ destination, forge: forge('https://github.com/acme/notes/pull/8') }).route, /gh found https:\/\/github\.com\/acme\/notes\/pull\/8, not the pull request the merge names/u, 'another number');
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

test('a merge from another project needs the switch set on in the run`s main checkout: the other team`s default never opts this machine in', (t) => {
  const fx = fixture(t, { team: teamOf({ default: 'on' }) });
  fx.bRecord(fx.received());
  // Unset in A's main checkout, untracked, and B's team defaults to on.
  fx.a.setLocal('{}');
  assert.match(guard(fx) ?? '', /this machine has not opted in to auto-merge \(github\.autoMerge in .*widgets\/\.aidrian\.local\.json, the project run's main checkout, which a merge from another project needs set on: unset is off\)/u);
  const off = gate(t, fx);
  assert.deepEqual([off.code, off.result.reason, off.result.local], [1, 'local', 'off']);
  assert.match(off.result.why, /needs set on: unset is off/u);
});

test('a merge from another project never merges the plugin repository`s release script, even where that team lifts guarded paths', (t) => {
  const plugin = repoName(pluginRepository());
  const fx = fixture(t, { team: teamOf({ includeGuardedPaths: true }) });
  fx.bRecord(fx.received(), { repo: plugin });
  const url = `https://github.com/${plugin}/pull/7`;
  const command = `gh pr merge ${url} --squash --match-head-commit ${HEAD}`;
  const trail = trailOf(fx.text, { url, files: [{ path: 'scripts/version.mjs', changeType: 'MODIFIED' }] });
  assert.match(guard(fx, { command, trail }) ?? '', /it changes "scripts\/version\.mjs", the plugin repository's release script/u);
  const off = gate(t, fx, { trail, url, files: ['scripts/version.mjs'] });
  assert.deepEqual([off.code, off.result.reason], [1, 'paths']);
  assert.match(off.result.why, /the plugin repository's release script/u);
  // Nor its release workflow, which holds the same write token.
  const workflow = trailOf(fx.text, { url, files: [{ path: '.github/workflows/release.yml', changeType: 'MODIFIED' }] });
  assert.match(guard(fx, { command, trail: workflow }) ?? '', /it changes "\.github\/workflows\/release\.yml", the plugin repository's release workflow/u);
  // The accepted residual: the team's lift still lets its other guarded paths through, such as another workflow. The guard
  // and the gate judge paths by this one function, so it answers for both.
  const changing = (file) => ({ files: [{ path: file, changeType: 'MODIFIED' }], changedFiles: 1 });
  const route = { includeGuardedPaths: true, pluginRepository: true, holdRelease: true };
  // Until the workflow carve-out this line read null, which was the defect: no lift releases a workflow on any route.
  assert.match(pathsProblem(changing('.github/workflows/ci.yml'), '', route) ?? '', /a workflow or action that produces the check conclusions this gate trusts/u);
  assert.equal(pathsProblem(changing('SKILL.md'), '', route), null, 'the lift still releases its other guarded paths');
  // The plugin repository's own merges keep the lift as documented: only this route holds the release script and workflow.
  for (const file of ['scripts/version.mjs', '.github/workflows/release.yml']) {
    // Off this route the release script still merges under the lift; the release workflow is refused as every workflow
    // is (project.mjs WORKFLOW_PATHS), which read null here until that carve-out.
    const own = pathsProblem(changing(file), '', { includeGuardedPaths: true, pluginRepository: true });
    if (file.startsWith('.github/')) assert.match(own ?? '', /a workflow or action that produces the check conclusions this gate trusts/u, file);
    else assert.equal(own, null, file);
    assert.match(pathsProblem(changing(file), '', { ...route, includePolicyFiles: true }) ?? '', /the plugin repository's release (?:script|workflow)/u);
  }
  // In another repository, a file at the release workflow's path is its own: the route's lift lets it through.
  assert.match(pathsProblem(changing('.github/workflows/release.yml'), '', { ...route, pluginRepository: false }) ?? '', /a workflow or action that produces the check conclusions this gate trusts/u, 'another repository\'s workflow is still a workflow');
});

test('the plugin`s own repository is told by its name, in whatever case its manifest writes it', () => {
  assert.equal(isPluginTarget({ host: 'github.com', repo: 'owner/name' }, 'https://github.com/Owner/Name'), true);
  assert.equal(isPluginTarget({ host: 'github.com', repo: 'owner/name' }, 'git@github.com:OWNER/NAME.git'), true);
  assert.equal(isPluginTarget({ host: 'ghe.example.com', repo: 'owner/name' }, 'https://github.com/Owner/Name'), false);
  assert.equal(isPluginTarget({ host: 'github.com', repo: 'owner/other' }, 'https://github.com/Owner/Name'), false);
  assert.equal(isPluginTarget({ host: 'github.com', repo: 'owner/name' }, null), false);
});

test('a merge from another project finds that repository`s record under its name as GitHub spells it', (t) => {
  const fx = fixture(t);
  // B's checkout was cloned as GitHub spells B, so its state folder keeps that case.
  fx.bRecord(fx.received(), { spelled: 'Acme/Notes' });
  const url = 'https://github.com/Acme/Notes/pull/7';
  const trail = trailOf(fx.text, { url });
  const calls = [];
  assert.equal(guard(fx, { trail, calls }), null);
  assert.equal(calls.length, 1, 'the trail read for the spelling serves the trust check too');
  assert.equal(gate(t, fx, { trail, url }).code, 0);
  // A forge that spells B in lower case: the record is in neither folder the route reads, and the deny says which origin.
  assert.match(guard(fx) ?? '', /holds no review record of acme\/notes#7 .*whose origin names it in lower case or as GitHub spells it/u);
});

test('a merge from another project is refused when that repository moves its records with state.dir, or is on another host', (t) => {
  const moved = fixture(t, { team: { ...teamOf(), state: { dir: '../elsewhere' } } });
  moved.bRecord(moved.received());
  assert.match(guard(moved) ?? '', /acme\/notes sets state\.dir on main, so this machine's review record of it is not in the state folder its name gives/u);
  const off = gate(t, moved);
  assert.deepEqual([off.code, off.result.reason], [1, 'team']);
  assert.match(off.result.why, /sets state\.dir on main/u);
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const url = 'https://ghe.example.com/acme/notes/pull/7';
  assert.match(guard(fx, { command: `gh pr merge ${url} --squash --match-head-commit ${HEAD}` }) ?? '', /it names the host ghe\.example\.com, and this session works in acme\/widgets on github\.com/u);
  const elsewhere = gate(t, fx, { url });
  assert.deepEqual([elsewhere.code, elsewhere.result.reason], [1, 'team']);
  assert.match(elsewhere.result.why, /it is a pull request of ghe\.example\.com, and this project run's repository acme\/widgets is on github\.com/u);
});

test('a merge from another project takes no judge`s verdict at the round cap', (t) => {
  const fx = fixture(t, { team: teamOf() });
  // B's review stopped at its round cap on the head, and a judge waived it, under both waiver switches.
  fx.a.setLocal(JSON.stringify({ github: { autoMerge: 'on', unattendedWaiver: 'on' } }));
  fx.bRecord((state) => {
    state.outcome = {
      status: 'round_limit', head: HEAD, at: '2026-12-10T09:00:00.000Z',
      cap: { head: HEAD, reviewed: HEAD, items: [], counted: 0, itemized: true, unrun: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [] },
    };
    state.signoffable = { head: HEAD, flows: [] };
    state.waivers = [{ head: HEAD, kind: 'round_cap', verdict: 'waive', reason: 'nits', judge: 'unknown', judge_id: 'judge-1', session: 'sess-judge', at: '2026-12-10T09:30:00.000Z' }];
  });
  const denied = guard(fx) ?? '';
  assert.match(denied, /No Human attends this session to waive this, so do not ask with AskUserQuestion: finish the review, or report the pull request unmerged/u);
  assert.doesNotMatch(denied, /unattended waiver/u, 'no waiver to turn on is named');
  const off = gate(t, fx);
  assert.deepEqual([off.code, off.result.reason], [1, 'review']);
  assert.doesNotMatch(off.result.why, /judge's verdict/u);
});

test('a merge from another project is `gh pr merge` naming its host in its own words: a bare owner/name, the merge tool, and gh api get no route', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const unnamed = /it merges in acme\/notes, another repository than this project run's, and does not name its host and repository in its own words, so where gh or the merge tool sends it cannot be told: merge with `gh pr merge https:\/\/github\.com\/acme\/notes\/pull\/7 <the team's strategy flag, such as --squash> --match-head-commit <the 40-character head>`, or with `-R github\.com\/acme\/notes`/u;
  // gh sends a bare -R to GH_HOST, which the shell may set out of the guard's sight, or to its default host.
  assert.match(guard(fx, { command: `gh pr merge 7 -R acme/notes --squash --match-head-commit ${HEAD}` }) ?? '', unnamed);
  // The merge tool names no host at all.
  assert.match(guard(fx, { tool: { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD } }) ?? '', unnamed);
  // gh api may send an absolute endpoint to another host, or a body from --input with no head or another: never the route,
  // with --hostname or without.
  const api = /it merges through `gh api`, and a session no Human attends merges only through `gh pr merge`/u;
  for (const command of [
    `gh api -X PUT repos/acme/notes/pulls/7/merge -f sha=${HEAD}`,
    `gh api --hostname github.com -X PUT repos/acme/notes/pulls/7/merge -f sha=${HEAD}`,
    `gh api --hostname github.com -X PUT https://ghe.example.com/api/v3/repos/acme/notes/pulls/7/merge -f sha=${HEAD}`,
    `gh api --hostname github.com -X PUT repos/acme/notes/pulls/7/merge -f sha=${HEAD} --input body.json`,
  ]) assert.match(guard(fx, { command }) ?? '', api, command);
});

test('a merge from another project holds that repository`s review to the review settings its branches commit now (#257)', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  assert.equal(guard(fx), null, 'planned under the settings its team commits');
  fx.bRecord((state) => {
    fx.received()(state);
    state.outcome.settings = plannedOn(JSON.stringify({ version: 1, review: { flows: { pay: { files: ['src/pay/**'] } } } }));
  });
  const moved = /the review of head abcdef1 is `received`, and the review settings of main changed since this review \(review\.flows\): the Human reviews the change again or merges it by hand/u;
  assert.match(guard(fx) ?? '', moved, 'the guard');
  assert.match(gate(t, fx).result.why, moved, 'as the gate decides it');
  fx.bRecord((state) => {
    fx.received()(state);
    state.outcome.settings = undefined;
  });
  assert.match(guard(fx) ?? '', /its record holds no review settings it was planned under/u, 'a record with none');
});

test('a merge from another project waits for the Human on a none_needed review that team`s unreviewedPaths do not let stand', (t) => {
  const fx = fixture(t);
  fx.bRecord((state) => {
    state.outcome = { status: 'none_needed', head: HEAD, at: '2026-12-10T09:00:00.000Z', reasons: [ONLY_NON_BEHAVIOUR], depth: 'none' };
  });
  const trail = trailOf(fx.text, { files: [{ path: 'docs/guide.md', changeType: 'MODIFIED' }] });
  const waits = /the review of head abcdef1 is `none_needed`, and the team lists no github\.autoMerge\.unreviewedPaths on acme\/notes main/u;
  assert.match(guard(fx, { trail }) ?? '', waits);
  assert.match(gate(t, fx, { trail, files: ['docs/guide.md'] }).result.why, waits, 'as the gate decides it');
  // With the list on both branches, the same record stands.
  const listed = fixture(t, { team: teamOf({ unreviewedPaths: ['docs/**'] }) });
  assert.equal(guard(listed, { trail: trailOf(listed.text, { files: [{ path: 'docs/guide.md', changeType: 'MODIFIED' }] }) }), null);
  // A rename is judged by both its paths there too.
  const renamed = guard(listed, {
    trail: trailOf(listed.text, { files: [{ path: 'docs/guide.md', changeType: 'RENAMED' }] }),
    forge: { compareFiles: () => [{ filename: 'docs/guide.md', status: 'renamed', previous_filename: 'notes/old.md' }], pull: () => ({ head: { sha: HEAD }, base: { ref: 'main', sha: 'b'.repeat(40) } }) },
  });
  assert.match(renamed ?? '', /it changes "notes\/old\.md", which github\.autoMerge\.unreviewedPaths on acme\/notes main does not list/u);
});

test('a merge from another project refuses when both of that repository`s state folders hold a record of the pull request', (t) => {
  const fx = fixture(t);
  // An earlier review, finished, from a checkout whose origin names B in lower case; a review still owed on the head,
  // from a checkout cloned as GitHub spells B.
  fx.bRecord(fx.received());
  fx.bRecord((state) => {
    state.pending = [{ kind: 'review', id: 'r1', at: '2026-12-10T09:30:00.000Z' }];
  }, { spelled: 'Acme/Notes' });
  const both = /holds review record files of #7 in both of acme\/notes's state folders .*so which review stands cannot be told/u;
  assert.match(guard(fx, { trail: trailOf(fx.text, { url: 'https://github.com/Acme/Notes/pull/7' }) }) ?? '', both);
  // GitHub's spelling unread, with a record in the lower-case folder, cannot rule the other folder out.
  const unread = fromProject({ repo: 'acme/notes', home: fx.a.project(), source: fx.source(), pr: 7, spelled: () => {
    throw new Error('no time left');
  } });
  assert.match(unread.problem, /acme\/notes's name as GitHub spells it could not be read/u);
  // The gate reads the same two folders, by the spelling its view of the pull request gives.
  assert.match(gate(t, fx, { url: 'https://github.com/Acme/Notes/pull/7' }).result.why, both);
});

test('a merge from another project refuses when either of that repository`s state folders cannot be listed', (t) => {
  const fx = fixture(t);
  // A finished review in the lower-case folder, and the folder for GitHub's spelling a link to itself, which no listing
  // reads: it may hold a review still owed.
  fx.bRecord(fx.received());
  const [unlisted] = recordFolders(foreignRecords(repositoryStateDir('github.com', 'Acme/Notes'), 'acme/notes'));
  mkdirSync(path.dirname(unlisted), { recursive: true });
  t.after(() => rmSync(repositoryStateDir('github.com', 'Acme/Notes'), { recursive: true, force: true }));
  symlinkSync(path.basename(unlisted), unlisted);
  const from = fromProject({ repo: 'acme/notes', home: fx.a.project(), source: fx.source(), pr: 7, spelled: 'Acme/Notes' });
  assert.match(from?.problem ?? '', /the review records folder .* cannot be listed/u);
});

test('a merge from another project reads that repository`s list only from regular files on both branches', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  // The config.json the forge's file read followed is a link on the default branch.
  const linked = treeOf({ config: fx.text, configMode: '120000' });
  const link = /"\.aidrian\/config\.json" on acme\/notes main is a symlink, not a regular file/u;
  assert.match(guard(fx, { tree: linked }) ?? '', link);
  const off = gate(t, fx, { tree: linked });
  assert.deepEqual([off.code, off.result.reason], [1, 'team']);
  assert.match(off.result.why, link);
  // A link on the way to it, and a tree that cannot tell, refuse too.
  const policies = { main: 'main', texts: [{ branch: 'main', file: '.aidrian.json', text: null }, { branch: 'main', file: '.aidrian/config.json', text: fx.text }] };
  assert.match(policyLinkProblem(treeOf({ config: fx.text, aidrian: { ...AIDRIAN, mode: '120000', type: 'blob' } }), policies, null, 'acme/notes') ?? '', /"\.aidrian" on acme\/notes main, on the path to "\.aidrian\/config\.json", is a symlink, not a folder/u);
  assert.match(policyLinkProblem(() => {
    throw new Error('gh: timeout');
  }, policies, null, 'acme/notes') ?? '', /cannot be told/u);
  assert.match(policyLinkProblem(treeOf({ config: fx.text }), policies, 'release', 'acme/notes') ?? '', /acme\/notes's policy on release was not read/u, 'a base with no read');
  assert.equal(policyLinkProblem(treeOf({ config: fx.text }), policies, null, 'acme/notes'), null, 'no pointer on the branch, and a regular config');
});

test('a merge from another project refuses when that repository`s branch changed between the read of its config and of its tree', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  // The tree's config.json is another text than the one read: the branch moved between the two reads.
  const moved = /"\.aidrian\/config\.json" on acme\/notes main changed between the read of its text and the read of its tree/u;
  assert.match(guard(fx, { tree: treeOf({ config: '{}' }) }) ?? '', moved);
  assert.match(gate(t, fx, { tree: treeOf({ config: '{}' }) }).result.why, moved);
  // A pointer the read found absent, which the tree holds, moved too; a branch with no read cannot be checked.
  const pointer = (sha) => {
    const read = treeOf({ config: fx.text })(sha);
    return sha === 'main' ? { ...read, tree: [...read.tree, { path: '.aidrian.json', mode: '100644', type: 'blob', sha: 'c'.repeat(40) }] } : read;
  };
  const texts = [{ branch: 'main', file: '.aidrian.json', text: null }, { branch: 'main', file: '.aidrian/config.json', text: fx.text }];
  assert.match(policyLinkProblem(pointer, { main: 'main', texts }, null, 'acme/notes') ?? '', /"\.aidrian\.json" on acme\/notes main changed between/u);
  assert.match(policyLinkProblem(treeOf({ config: fx.text }), { main: 'main' }, null, 'acme/notes') ?? '', /which files acme\/notes's policy was read from cannot be told/u);
});

test('a merge from another project reads product feedback from that repository`s state folder alone', (t) => {
  const fx = fixture(t, { team: { ...teamOf(), review: { productFeedback: { auto: true, files: ['src/**'] } } } });
  fx.bRecord(fx.received());
  const read = (state) => {
    const file = recordPath(state, 'acme/notes', 7);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, pr: 7, repo: 'acme/notes', items: [], read_by: 'product-manager' }));
  };
  assert.match(guard(fx) ?? '', /product feedback is owed on #7/u);
  assert.equal(gate(t, fx).result.reason, 'feedback');
  // A record in the run's own state folder, which a confined session of A may write, counts for nothing.
  read(path.join(fx.root, 'a-state'));
  assert.match(guard(fx) ?? '', /product feedback is owed on #7/u);
  read(fx.bState);
  assert.equal(guard(fx), null);
  assert.equal(gate(t, fx).code, 0);
});

test('a merge from another project leaves that repository`s closing words to it, whatever issue the run holds', (t) => {
  const fx = fixture(t);
  fx.bRecord(fx.received());
  const trail = trailOf(fx.text, { body: 'Fixes #12' });
  // A hold that names a run's issue would hold a merge of the run's own repository to that issue.
  assert.equal(guard(fx, { trail, mark: { root: fx.a.dir, project: 'launch', issue: 'ENG-1' } }), null);
  assert.equal(gate(t, fx, { trail, runIssue: { own: 'ENG-1', prefixes: null } }).code, 0);
});

test('the gate takes the route only when the session`s hold names the run`s main checkout', (t) => {
  const fx = fixture(t, { team: teamOf({ fromProjects: [] }) });
  fx.bRecord(fx.received());
  assert.match(gate(t, fx).result.why, /does not list acme\/widgets/u, 'the route, refused by B`s list');
  assert.doesNotMatch(gate(t, fx, { held: { root: fx.b.dir } }).result.why ?? '', /fromProjects/u, 'a hold of another main checkout takes no route');
  // A session held to A that drives no run, such as a driver that handed the run over, or an issue session, is refused
  // on B's checkout as the merge guard refuses it, never judged under B's switch and records.
  const ok = fixture(t);
  const former = gate(t, ok, { source: () => null });
  assert.deepEqual([former.code, former.result.reason], [1, 'team']);
  assert.match(former.result.why, /it is a pull request of acme\/notes on github\.com, while this session works in acme\/widgets on github\.com/u);
  const issue = gate(t, ok, { source: () => null, held: { root: ok.a.dir, project: 'launch', issue: 'ENG-1' } });
  assert.deepEqual([issue.code, issue.result.reason], [1, 'team']);
});

test('a repository lists a project run`s repository by the hash of its lower-cased host and name, and no other hash grants it', () => {
  const sha = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
  assert.equal(projectHash('github.com', 'acme/widgets'), sha('github.com/acme/widgets'));
  assert.equal(projectHash('GitHub.com', 'Acme/Widgets'), projectHash('github.com', 'acme/widgets'), 'case never changes the hash');
  const from = { source: { host: 'github.com', repo: 'acme/widgets' }, repo: 'acme/notes', host: 'github.com' };
  const policies = (main, base = main) => ({ main: 'main', policy: teamOf({ fromProjects: main }), basePolicy: teamOf({ fromProjects: base }) });
  const hashed = projectHash('github.com', 'acme/widgets');
  // Listed only by its hash on both branches, the route is granted, beside other entries of either form too.
  assert.equal(fromProjectsProblem(policies([hashed]), null, from), null);
  assert.equal(fromProjectsProblem(policies(['acme/other', projectHash('github.com', 'acme/other'), hashed]), 'release', from), null);
  // The hash of another repository, of the run's name on another host, of its name with no host, or in another spelling
  // grants nothing, and the refusal names the hash the run's repository is listed by.
  for (const other of [projectHash('github.com', 'acme/other'), projectHash('ghe.example.com', 'acme/widgets'), sha('acme/widgets'), hashed.toUpperCase(), hashed.slice('sha256:'.length)]) {
    const problem = fromProjectsProblem(policies([other]), null, from) ?? '';
    assert.match(problem, /^acme\/notes does not list acme\/widgets in github\.autoMerge\.fromProjects on main, by name or as sha256:[0-9a-f]{64}, so\b/u, other);
    assert.ok(problem.includes(hashed), other);
  }
  // A base that lists it by hash, while the default branch does not, grants nothing.
  assert.match(fromProjectsProblem(policies([], [hashed]), 'release', from) ?? '', /in github\.autoMerge\.fromProjects on main, by name/u);
  // Each thing the other repository's config refuses has its own sentence, for the list of what else refuses.
  const moved = { ...policies([]), policy: { ...teamOf({ fromProjects: [] }), state: { dir: 'state' } } };
  assert.deepEqual([...fromProjectsProblems(moved, null, { ...from, host: 'ghe.example.com' })].map((why) => /another project stays on|does not list|sets state\.dir/u.exec(why)?.[0]), ['another project stays on', 'does not list', 'sets state.dir']);
});
