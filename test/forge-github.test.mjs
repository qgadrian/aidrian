import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GH_MAX_BUFFER_BYTES, runGh } from '../plugins/aidrian/lib/forges/github-cli.mjs';
import { createGithubForge, domains, FORGE_HOSTS, GITHUB_JSON, isTrustedCommenter, MAX_BODY, MAX_BODY_NODES, MAX_CHANGE_REFS, REVIEWS_PAGE, servedRepository, UPLOAD_TIMEOUT_MS } from '../plugins/aidrian/lib/forges/github.mjs';
import { remoteIdentity, repoIdentity } from '../plugins/aidrian/lib/forges/identity.mjs';
import * as facade from '../plugins/aidrian/lib/forges/index.mjs';
import { forgeFor } from '../plugins/aidrian/lib/forges/index.mjs';
import { isRefName } from '../plugins/aidrian/lib/git.mjs';
import { computeVerdict } from '../plugins/aidrian/lib/pr-checks.mjs';
import { isChangeRow } from '../plugins/aidrian/lib/session-prs.mjs';
import * as reviewState from '../plugins/aidrian/lib/review/state.mjs';
import { listForge, openPrBodies } from '../plugins/aidrian/lib/rules/github/pr-body.mjs';
import { viewForge, viewPrAt } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';

// Every name the facade gives its callers.
const FACADE = [
  'id', 'cwd', 'isTrustedCommenter', 'hosts', 'changeRef', 'changesState', 'changeUrl', 'pullUrl',
  'change', 'mergedChanges', 'openChanges', 'checks', 'repo', 'repository', 'branchHead', 'hasCommit', 'contents', 'tree', 'visibility', 'viewer', 'authToken', 'tokenCanPush', 'tokenReads',
  'conversationComments', 'comment', 'issue', 'addLabels', 'postComment', 'editComment', 'deleteComment', 'reactions',
  'pull', 'changesOnto', 'mergeStatus', 'diff', 'nodeChange', 'changeEdits', 'reviewTrail', 'reviews', 'reviewComments', 'changeEvidence', 'reviewsWithComments', 'reviewThreads',
  'postReview', 'reviewComment', 'deleteReviewComment', 'findingThreads', 'replyToReviewComment', 'resolveThread', 'unresolveThread',
  'commit', 'checkRuns', 'compare', 'compareFiles', 'compareUrl', 'deployments', 'deploymentStatuses', 'uploadImages',
  'mergeState', 'rerunFailedChecks', 'branchAllowsForce', 'updateBranch', 'changeCommits', 'changeEnds', 'workflowRun',
  'reviewerSeen', 'ciWorkflows', 'runners', 'refProtection', 'workflowSecrets',
];

// The adapter over a recording gh: `answer(args)` is what gh prints for one call. Each call is kept with its options.
function recorded(answer = () => '{}', adapter = {}) {
  const calls = [];
  const forge = createGithubForge({ ...adapter, cwd: '/repo', run: (args, options) => (calls.push({ args, options }), answer(args)) });
  return { forge, calls, args: () => calls.map((call) => call.args) };
}

test('forgeFor gives the GitHub adapter for a checkout, and no caller gets the raw gh it runs', () => {
  const forge = forgeFor('/repo');
  assert.equal(forge.id, 'github');
  assert.equal(forge.cwd, '/repo');
  assert.equal(forge.isTrustedCommenter, isTrustedCommenter);
  assert.ok(Object.isFrozen(forge));
  const run = () => '';
  for (const each of [forge, createGithubForge({ cwd: '/x', run })]) {
    assert.deepEqual(Object.keys(each).sort(), [...FACADE].sort(), 'the facade\'s own names only');
    assert.ok(!Object.values(each).includes(runGh) && !Object.values(each).includes(run), 'gh stays in the closure, a seam, not a method');
  }
});

test('isTrustedCommenter: only the people GitHub says belong to the repository', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(isTrustedCommenter({ author_association: association }), true, association);
  for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', 'NONE', 'owner', '', undefined]) {
    assert.equal(isTrustedCommenter({ author_association: association }), false, String(association));
  }
  for (const comment of [null, undefined, {}, 'OWNER']) assert.equal(isTrustedCommenter(comment), false, String(comment));
  assert.ok(!('MEMBER_ASSOCIATIONS' in reviewState), 'review/state.mjs asks isTrustedCommenter, and hands out no set of its own');
});

// Each test below holds the gh commands of one caller as that caller ran them before the facade, argument for argument.
test('change: gh pr view as each caller ran it, in the adapter`s folder', () => {
  const { forge, calls } = recorded(() => '{"number":7,"url":"u"}');
  assert.deepEqual(forge.change(7, 'number,url'), { number: 7, url: 'u' });
  forge.change('7', 'number,headRefOid,baseRefName,url,title,body');
  for (const none of [undefined, null, '']) forge.change(none, 'number,headRefOid,baseRefName,url,title,body');
  forge.change(null, 'number,headRepository,headRepositoryOwner,url');
  forge.change(5, 'headRefOid,url');
  forge.change(5, 'url');
  forge.change(0, 'url');
  forge.change('', 'number,headRefOid', { repo: 'acme/notes' });
  assert.deepEqual(calls.map((call) => call.args), [
    ['pr', 'view', '7', '--json', 'number,url'],
    // The review step and extend.
    ['pr', 'view', '7', '--json', 'number,headRefOid,baseRefName,url,title,body'],
    ...Array.from({ length: 3 }, () => ['pr', 'view', '--json', 'number,headRefOid,baseRefName,url,title,body']),
    // await-review, with no pull request given.
    ['pr', 'view', '--json', 'number,headRepository,headRepositoryOwner,url'],
    // aidrian pr request, and attest's and signoff's repository.
    ['pr', 'view', '5', '--json', 'headRefOid,url'],
    ['pr', 'view', '5', '--json', 'url'],
    ['pr', 'view', '0', '--json', 'url'],
    // The merge guard's view with a repository: an empty target still goes to gh.
    ['pr', 'view', '', '--json', 'number,headRefOid', '--repo', 'acme/notes'],
  ]);
  assert.ok(calls.every((call) => call.options.cwd === '/repo'), 'gh reads the repository at the adapter`s folder');
  const options = [];
  createGithubForge({ run: (_args, given) => (options.push(given), '{}') }).change(null, 'url');
  assert.deepEqual(options, [{ cwd: undefined }], 'no folder: gh runs where the command runs, as before');
});

test('the review step`s calls: gh`s default media type, pages joined, an empty list answer an empty list', () => {
  // gh prints one JSON array per page; only --slurp wraps them into one document.
  const answers = {
    'repos/o/r/issues/7/comments': '[[{"id":1}],[{"id":2}]]',
    'repos/o/r/commits/abc/check-runs': '[{"total_count":2,"check_runs":[{"name":"a"}]},{"total_count":2,"check_runs":[{"name":"b"}]},{"total_count":2}]',
    user: '{"login":"me"}',
  };
  const answer = (call) => {
    if (call[0] === 'repo') return '{"nameWithOwner":"o/r","visibility":"PRIVATE"}';
    return call.includes('--method') ? '{"id":9}' : answers[call[1]];
  };
  const { forge, args } = recorded(answer);
  assert.equal(forge.repo(), 'o/r');
  assert.deepEqual(forge.conversationComments('o/r', 7), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(forge.postComment('o/r', 7, 'body=with = signs\nand lines'), { id: 9 });
  assert.deepEqual(forge.editComment('o/r', 9, 'new'), { id: 9 });
  assert.equal(forge.viewer(), 'me');
  assert.equal(forge.visibility('o/r'), 'PRIVATE');
  assert.deepEqual(forge.checkRuns('o/r', 'abc'), [{ name: 'a' }, { name: 'b' }]);
  assert.deepEqual(args(), [
    ['repo', 'view', '--json', 'nameWithOwner'],
    ['api', 'repos/o/r/issues/7/comments', '--paginate', '--slurp'],
    ['api', 'repos/o/r/issues/7/comments', '--method', 'POST', '-f', 'body=body=with = signs\nand lines'],
    ['api', 'repos/o/r/issues/comments/9', '--method', 'PATCH', '-f', 'body=new'],
    ['api', 'user'],
    ['repo', 'view', 'o/r', '--json', 'visibility'],
    ['api', 'repos/o/r/commits/abc/check-runs', '--paginate', '--slurp'],
  ]);
  const empty = recorded(() => '').forge;
  assert.deepEqual([empty.conversationComments('o/r', 7), empty.checkRuns('o/r', 'abc')], [[], []]);
});

test('await-review`s calls: GitHub`s JSON media type on every REST call, and an empty answer is null', () => {
  const A = ['--header', 'Accept: application/vnd.github+json'];
  assert.equal(GITHUB_JSON, 'application/vnd.github+json');
  const { forge, args } = recorded((call) => (call.includes('--slurp') ? '[[{"id":1}],[{"id":2}]]' : '{"id":9,"login":"me"}'), { mediaType: GITHUB_JSON });
  for (const read of [forge.reviews, forge.reviewComments, forge.conversationComments, forge.reactions]) assert.deepEqual(read('acme/notes', 42), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(forge.pull('acme/notes', 42), { id: 9, login: 'me' });
  forge.commit('acme/notes', 'abc');
  forge.postComment('acme/notes', 42, '@codex review');
  forge.editComment('acme/notes', 9, 'record');
  assert.equal(forge.viewer(), 'me');
  forge.repo();
  forge.change(null, 'number,headRepository,headRepositoryOwner,url');
  assert.deepEqual(args(), [
    ['api', 'repos/acme/notes/pulls/42/reviews', ...A, '--paginate', '--slurp'],
    ['api', 'repos/acme/notes/pulls/42/comments', ...A, '--paginate', '--slurp'],
    ['api', 'repos/acme/notes/issues/42/comments', ...A, '--paginate', '--slurp'],
    ['api', 'repos/acme/notes/issues/42/reactions', ...A, '--paginate', '--slurp'],
    ['api', 'repos/acme/notes/pulls/42', ...A],
    ['api', 'repos/acme/notes/commits/abc', ...A],
    ['api', 'repos/acme/notes/issues/42/comments', ...A, '--method', 'POST', '-f', 'body=@codex review'],
    ['api', 'repos/acme/notes/issues/comments/9', ...A, '--method', 'PATCH', '-f', 'body=record'],
    ['api', 'user', ...A],
    ['repo', 'view', '--json', 'nameWithOwner'],
    ['pr', 'view', '--json', 'number,headRepository,headRepositoryOwner,url'],
  ]);
  const empty = recorded(() => '', { mediaType: GITHUB_JSON }).forge;
  assert.deepEqual([empty.reviews('acme/notes', 42), empty.conversationComments('acme/notes', 42), empty.pull('acme/notes', 42)], [null, null, null]);
});

test('forgeFor`s strictJson is the adapter`s GitHub JSON media type, the one await-review asks for', () => {
  const sent = (options, answer) => {
    const calls = [];
    const forge = forgeFor('/repo', { ...options, run: (args) => (calls.push(args), answer) });
    return { result: forge.pull('acme/notes', 42), args: calls[0] };
  };
  assert.deepEqual(sent({ strictJson: true }, ''), { result: null, args: ['api', 'repos/acme/notes/pulls/42', '--header', 'Accept: application/vnd.github+json'] });
  assert.deepEqual(sent({}, '{}').args, ['api', 'repos/acme/notes/pulls/42'], 'no media type by default');
  assert.deepEqual(sent({ mediaType: 'text/plain' }, '{}').args, ['api', 'repos/acme/notes/pulls/42'], 'only strictJson sets the media type');
  const source = readFileSync(new URL('../plugins/aidrian/lib/pr-await-review.mjs', import.meta.url), 'utf8');
  assert.match(source, /forgeFor\(undefined, \{ strictJson: true \}\)/u, 'await-review keeps the media type it has always sent');
});

test('docs/providers/adding-a-host.md names every method a forge adapter implements', () => {
  const doc = readFileSync(new URL('../docs/providers/adding-a-host.md', import.meta.url), 'utf8');
  const section = doc.slice(doc.indexOf('## Adding a forge'));
  assert.ok(section.startsWith('## Adding a forge'));
  assert.deepEqual(FACADE.filter((name) => !new RegExp('`' + name + '[`(]', 'u').test(section)), []);
  // Every place the file table names, past the adapter's own `<id>` files, is a file in the repository.
  const table = section.slice(0, section.indexOf('\n\n', section.indexOf('| File |')));
  const named = [...table.matchAll(/^\| `([^`]+)` \|/gmu)].map((row) => row[1]).filter((file) => !file.includes('<'));
  for (const file of ['plugins/aidrian-claude-mod/lib/format.mjs', 'plugins/aidrian/lib/rules/<id>/session-calls.mjs', 'plugins/aidrian/scripts/hook-bash-post.mjs']) {
    assert.ok(table.includes(`| \`${file}\` |`), `the table lists ${file}`);
  }
  assert.deepEqual(named.filter((file) => !existsSync(new URL(`../${file}`, import.meta.url))), []);
});

test('authToken: gh auth token for the host, trimmed, which reads gh`s login wherever gh keeps it, and throws with none', () => {
  const { forge, args } = recorded(() => 'gho_abc123\n');
  assert.equal(forge.authToken({ host: 'github.com' }), 'gho_abc123');
  assert.equal(forge.authToken(), 'gho_abc123');
  assert.deepEqual(args(), [['auth', 'token', '--hostname', 'github.com'], ['auth', 'token']]);
  const none = createGithubForge({ run: () => { throw new Error('no oauth token found for github.com'); } });
  assert.throws(() => none.authToken({ host: 'github.com' }), /no oauth token/u);
});

test('tokenCanPush: the push probe the adapter was given, for the repository and host, with the token', () => {
  const asked = [];
  const forge = createGithubForge({ cwd: '/repo', run: () => assert.fail('no gh'), probe: (repo, options) => (asked.push([repo, options]), { status: 403, type: 'text/plain' }) });
  assert.deepEqual(forge.tokenCanPush('acme/widgets', { host: 'github.com', token: 'github_pat_RO' }), { may: false, why: 'the forge answered 403' });
  assert.deepEqual(forge.tokenCanPush('acme/widgets', { token: 'github_pat_RO' }), { may: false, why: 'the forge answered 403' });
  assert.deepEqual(asked, [['acme/widgets', { host: 'github.com', token: 'github_pat_RO' }], ['acme/widgets', { host: 'github.com', token: 'github_pat_RO' }]]);
});

test('tokenReads: the read probe the adapter was given, route by route, with the token, and no gh', () => {
  const asked = [];
  const readProbe = (route, options) => {
    asked.push([route, options]);
    const read = { status: 200, parsed: true, number: null, branch: null, rollup: true, errors: [], array: true, keys: ['state', 'workflow_runs'], remaining: '4000', retry: null };
    if (route === 'repos/acme/widgets') return { ...read, branch: 'main' };
    if (route.startsWith('repos/acme/widgets/pulls')) return { ...read, number: 7 };
    return { ...read, status: route.includes('/reactions') ? 403 : 200 };
  };
  const forge = createGithubForge({ cwd: '/repo', run: () => assert.fail('no gh'), readProbe });
  const reads = forge.tokenReads('acme/widgets', { token: 'github_pat_RO' });
  assert.deepEqual(reads.missing.map((each) => [each.read, each.permission, each.why]), [['reactions', 'Issues: Read-only', 'the forge answered 403']]);
  assert.deepEqual([reads.unverified, reads.unanswered], [[], []]);
  assert.deepEqual(asked.map(([route]) => route), ['repos/acme/widgets', 'repos/acme/widgets/pulls?state=all&per_page=1', 'repos/acme/widgets/issues/7/reactions?per_page=1', 'repos/acme/widgets/commits/main/status', 'repos/acme/widgets/actions/runs?per_page=1', 'graphql']);
  assert.deepEqual(JSON.parse(asked.at(-1)[1].query).variables, { o: 'acme', r: 'widgets', n: 7 }, 'the check rollup of the newest pull request');
  assert.ok(asked.every(([, options]) => options.host === 'github.com' && options.token === 'github_pat_RO'));
});

test('the forge token helpers: GH_TOKEN, which gh and its git helper read, the login step, and a note on any token but a fine-grained one', () => {
  assert.equal(facade.forgeTokenVar('github.com'), 'GH_TOKEN');
  assert.equal(facade.forgeTokenVar('ghe.example.com'), 'GH_ENTERPRISE_TOKEN', 'a GitHub Enterprise Server host');
  for (const host of ['github.com', 'ghe.example.com']) assert.ok(facade.forgeTokenVars().includes(facade.forgeTokenVar(host)), 'the sandbox keeps the variable the token goes in');
  assert.equal(facade.forgeLoginStep('github.com'), 'gh auth login --hostname github.com --git-protocol https');
  // gh's own helper by its absolute path, quoted for the shell git runs it in; none without a gh on PATH.
  const bin = mkdtempSync(path.join(tmpdir(), "aidrian-gh's-"));
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(facade.forgeGitHelper({ PATH: `relative${path.delimiter}${bin}` }), `!'${path.join(bin, 'gh').replaceAll("'", "'\\''")}' auth git-credential`);
  assert.equal(facade.forgeGitHelper({ PATH: '' }), null);
  rmSync(bin, { recursive: true, force: true });
  assert.equal(facade.forgeTokenNote('github_pat_11AAAA'), null);
  assert.match(facade.forgeTokenNote('gho_abc'), /^it is an OAuth token of gh's own login, which reaches every repository and scope its user has/u);
  assert.match(facade.forgeTokenNote('ghp_abc'), /^it is a classic personal access token, which reaches every repository/u);
  assert.match(facade.forgeTokenNote('ghu_abc'), /^it is a user-to-server token/u);
  assert.match(facade.forgeTokenNote('sometoken'), /^it is a token of no kind GitHub names by prefix/u);
  for (const token of ['gho_secretvalue', 'github_pat_secretvalue']) assert.ok(!(facade.forgeTokenNote(token) ?? '').includes(token), 'a note never holds the token');
});

test('the facade index gives shared code forgeFor and its helpers, and nothing of GitHub`s by name', () => {
  assert.deepEqual(Object.keys(facade).sort(), ['MAX_BODY', 'REVIEWS_PAGE', 'changeNotFound', 'diffTooLarge', 'forgeApiWrite', 'forgeCiFolder', 'forgeCiJobReports', 'forgeCiJobs', 'forgeConfigCommands', 'forgeDomains', 'forgeFor', 'forgeGitHelper', 'forgeLoginStep', 'forgeReadFailure', 'forgeRefCommands', 'forgeTokenNote', 'forgeTokenVar', 'forgeTokenVars', 'forgeWorkflowFolders', 'isLogin', 'isTrustedCommenter', 'ownComment', 'remoteIdentity', 'repoIdentity', 'servedRepository']);
  assert.equal(facade.servedRepository, servedRepository);
  // The forge CLI's subcommands that write the user's config, for the unattended write allowlist.
  const commands = facade.forgeConfigCommands();
  assert.ok(commands.every((each) => each.programs.includes('gh') && typeof each.what === 'string'));
  assert.deepEqual(commands.flatMap((each) => each.subcommands.map((sub) => sub.join(' '))).sort(), ['alias delete', 'alias import', 'alias set', 'auth login', 'auth logout', 'auth refresh', 'auth setup-git', 'auth switch', 'config set', 'extension install']);
  assert.ok(commands.every((each) => each.valueOptions.includes('-R')), 'gh\'s repository option is skipped before the subcommand');
  // A pull request the forge has not: final. A forge that could not answer: not.
  const failed = (text) => Object.assign(new Error(text), { stderr: text });
  assert.equal(facade.changeNotFound(failed('gh: Not Found (HTTP 404)')), true);
  assert.equal(facade.changeNotFound(failed('GraphQL: Could not resolve to a PullRequest with the number of 999. (repository.pullRequest)')), true);
  assert.equal(facade.changeNotFound(failed('error connecting to api.github.com')), false);
  assert.equal(facade.changeNotFound(failed('gh: Server Error (HTTP 502)')), false);
  // A diff the forge refuses for its size, which a local diff stands in for: gh's own last line, and nothing else.
  const tooLarge = 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of files (300).\nPullRequest.diff too_large\n';
  assert.equal(facade.diffTooLarge(failed(tooLarge)), true);
  assert.equal(facade.diffTooLarge(failed(tooLarge.replace('too_large', 'not_available'))), false);
  assert.equal(facade.diffTooLarge(failed('gh: Server Error (HTTP 502)')), false);
  assert.equal(facade.diffTooLarge(failed('a branch named PullRequest.diff too_large-fix failed')), false);
  assert.equal(facade.diffTooLarge(null), false);
  // A read the forge refuses this user, from gh's own last line, against one it could not answer.
  assert.deepEqual(facade.forgeReadFailure(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: Must have admin rights to Repository. (HTTP 403)\n' })), { refused: true, reason: 'gh: Must have admin rights to Repository. (HTTP 403)' });
  assert.deepEqual(facade.forgeReadFailure(failed('gh: Server Error (HTTP 502)')), { refused: false, reason: 'gh: Server Error (HTTP 502)' });
  assert.deepEqual(facade.forgeReadFailure(new Error('spawnSync gh ETIMEDOUT')), { refused: false, reason: 'spawnSync gh ETIMEDOUT' });
  // The forge's naming of a job's checks: a filled-in expression, and a job with no name reported by its id.
  assert.equal(facade.forgeCiJobReports({ id: 'test', name: null, matrix: true }, 'test (22)'), true);
  assert.equal(facade.forgeCiJobReports({ id: 'test', name: null, matrix: false }, 'test (22)'), false, 'a job with no matrix reports its id alone');
  assert.equal(facade.forgeCiJobReports({ id: 'test', name: '${{ matrix.name }}' }, 'build'), false);
  assert.equal(facade.forgeWorkflowFolders()[0], facade.forgeCiFolder(), 'one workflows folder');
  assert.deepEqual(['amy', 'amy-d2', 'A'.repeat(39)].filter(facade.isLogin).length, 3);
  assert.deepEqual(['', '-amy', 'amy-', 'a--b', 'amy d', 'A'.repeat(40), null].filter(facade.isLogin), [], 'not a login');
  assert.equal(facade.isTrustedCommenter, isTrustedCommenter);
  assert.equal(facade.repoIdentity, repoIdentity);
  assert.equal(facade.remoteIdentity, remoteIdentity);
  assert.equal(facade.REVIEWS_PAGE, REVIEWS_PAGE);
  assert.equal(facade.MAX_BODY, 65_536, 'the adapter names GitHub\'s longest body, and the facade gives it to shared code');
});

// A recording gh that answers each REST route from `answers`, by the route's word, an Error thrown as gh would.
function routed(answers) {
  return recorded((call) => {
    const route = call.find((each) => each.startsWith('repos/') || each === 'user');
    const answer = answers[route];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'string' ? answer : JSON.stringify(answer ?? null);
  });
}

// What GitHub answers for a repository whose default branch a ruleset with no bypass holds to a pull request, and whose
// tags a ruleset over all of them, with no bypass, holds against creation and update.
// The signed-in user may push but does not administer the repository.
const HELD = {
  'repos/acme/notes': { default_branch: 'main', permissions: { admin: false, push: true } },
  'repos/acme/notes/rules/branches/main': [[{ type: 'pull_request', ruleset_id: 1 }, { type: 'deletion', ruleset_id: 1 }]],
  'repos/acme/notes/rulesets/1': { id: 1, name: 'main', enforcement: 'active', current_user_can_bypass: 'never' },
  'repos/acme/notes/rulesets?targets=tag&includes_parents=true': [[{ id: 7, target: 'tag', enforcement: 'active' }, { id: 8, target: 'tag', enforcement: 'evaluate' }, { id: 9, target: 'branch', enforcement: 'active' }]],
  'repos/acme/notes/rulesets/7': { name: 'tags', enforcement: 'active', conditions: { ref_name: { include: ['~ALL'], exclude: [] } }, rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }], current_user_can_bypass: 'never' },
};
const ALL_HELD = { name: 'tags', all: true, creation: true, update: true, bypass: 'never' };

test('refProtection holds the default branch protected only by a rule the signed-in user cannot bypass, and reads each active tag ruleset', () => {
  const { forge, args } = routed(HELD);
  assert.deepEqual(forge.refProtection('acme/notes', { host: 'github.com' }), { branch: 'main', protected: true, why: null, tags: [ALL_HELD] });
  assert.ok(args().every((each) => each.includes('--hostname')), 'the pinned host');
  assert.ok(!args().some((each) => each.some((word) => word.includes('/protection'))), 'a ruleset that holds needs no read of branch protection');
  // A ruleset whose pull request the signed-in user may bypass holds nothing, and branch protection is read instead.
  for (const bypass of ['always', 'pull_requests_only', 'exempt', undefined]) {
    const read = routed({ ...HELD, 'repos/acme/notes/rulesets/1': { ...HELD['repos/acme/notes/rulesets/1'], current_user_can_bypass: bypass }, 'repos/acme/notes/branches/main': { protected: false } }).forge.refProtection('acme/notes');
    assert.equal(read.protected, false, String(bypass));
    assert.match(read.why, /the ruleset "main" asks for a pull request, and lets the signed-in user bypass it.*it has no branch protection/u, String(bypass));
  }
  // Branch protection alone: it holds an administrator only when it includes administrators.
  const classic = (protection, about = HELD['repos/acme/notes'], more = {}) => routed({
    ...HELD, 'repos/acme/notes': about, 'repos/acme/notes/rules/branches/main': [[]], 'repos/acme/notes/branches/main': { protected: true },
    'repos/acme/notes/branches/main/protection': protection, user: { login: 'octo' }, ...more,
  }).forge.refProtection('acme/notes');
  const reviews = { required_approving_review_count: 1 };
  const admin = { default_branch: 'main', permissions: { admin: true } };
  const ADMIN = 'the signed-in user administers the repository, and that token can turn off or edit any rule on it, its bypass list included';
  assert.equal(classic({ required_pull_request_reviews: reviews, enforce_admins: { enabled: true } }).protected, true, 'administrators included');
  assert.equal(classic({ required_pull_request_reviews: reviews, enforce_admins: { enabled: false } }).protected, true, 'a user with no admin rights');
  // An administrator's token can turn off "include administrators" and edit a ruleset's bypass list: no rule holds it,
  // a ruleset it may never bypass and a protection that includes administrators among them.
  for (const [why, read] of [
    ['administrators included', classic({ required_pull_request_reviews: reviews, enforce_admins: { enabled: true } }, admin)],
    ['administrators not included', classic({ required_pull_request_reviews: reviews, enforce_admins: { enabled: false } }, admin)],
    ['no permissions said: counted an admin', classic({ required_pull_request_reviews: reviews, enforce_admins: { enabled: true } }, { default_branch: 'main' })],
    ['a ruleset with no bypass', routed({ ...HELD, 'repos/acme/notes': admin }).forge.refProtection('acme/notes')],
  ]) assert.deepEqual([read.protected, read.admin, read.why], [false, true, ADMIN], why);
  assert.deepEqual(routed({ ...HELD, 'repos/acme/notes': admin }).forge.refProtection('acme/notes').tags, [ALL_HELD], 'the tag rules are still listed');
  assert.equal(classic({ enforce_admins: { enabled: true } }).protected, false, 'no pull request asked');
  assert.equal(classic({ required_pull_request_reviews: { ...reviews, bypass_pull_request_allowances: { users: [{ login: 'Octo' }] } }, enforce_admins: { enabled: true } }).protected, false, 'the user may skip it');
  assert.equal(classic({ required_pull_request_reviews: { ...reviews, bypass_pull_request_allowances: { users: [{ login: 'other' }], teams: [] } }, enforce_admins: { enabled: true } }).protected, true, 'another user may skip it');
  assert.equal(classic({ required_pull_request_reviews: { ...reviews, bypass_pull_request_allowances: { teams: [{ slug: 'ops' }] } }, enforce_admins: { enabled: true } }).protected, false, 'a team may hold the user');
  const hidden = classic(new Error('gh: Not Found (HTTP 404)'), { default_branch: 'main', permissions: { admin: false } });
  assert.deepEqual([hidden.protected, hidden.why], [null, 'GitHub shows the settings of its branch protection only to an administrator']);
  assert.throws(() => classic(new Error('gh: connection reset')), /connection reset/u, 'any other failure throws');
  // A tag rule names every tag, excluding none, and says what it restricts and who may bypass it.
  const tag = (ruleset) => routed({ ...HELD, 'repos/acme/notes/rulesets/7': { ...HELD['repos/acme/notes/rulesets/7'], ...ruleset } }).forge.refProtection('acme/notes').tags[0];
  assert.equal(tag({ conditions: { ref_name: { include: ['refs/tags/**/*'] } } }).all, true);
  // A rule's `*` and `**` stop at a slash, so these let a tag such as release/v1 through.
  for (const pattern of ['refs/tags/*', 'refs/tags/**', 'refs/tags/v*']) assert.equal(tag({ conditions: { ref_name: { include: [pattern] } } }).all, false, pattern);
  assert.equal(tag({ conditions: { ref_name: { include: ['refs/tags/foo-*'] } } }).all, false, 'a narrow pattern');
  assert.equal(tag({ conditions: { ref_name: { include: ['~ALL'], exclude: ['refs/tags/v*'] } } }).all, false, 'an exclusion');
  assert.deepEqual(tag({ rules: [{ type: 'creation' }], current_user_can_bypass: 'always' }), { ...ALL_HELD, update: false, bypass: 'always' });
  assert.equal(tag({ enforcement: 'evaluate' }), undefined, 'a ruleset the detail names inactive');
  assert.throws(() => recorded(() => '{}').forge.refProtection('acme/notes'), /named no default branch/u);
});

test('refProtection and workflowSecrets with a token: every gh call carries that token in each variable gh reads, no GH_HOST, and names the host', () => {
  const answers = {
    ...HELD, 'repos/acme/notes/actions/secrets': { total_count: 0 }, 'repos/acme/notes/actions/organization-secrets': { total_count: 0 },
    user: 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo\r\n\r\n{"login":"octo"}', 'repos/acme/notes/environments': [{ total_count: 0, environments: [] }],
  };
  const { forge, calls } = routed(answers);
  const before = process.env.GH_HOST;
  process.env.GH_HOST = 'other.example';
  try {
    assert.equal(forge.refProtection('acme/notes', { host: 'github.com', token: 'github_pat_SESSION' }).protected, true);
    assert.equal(forge.workflowSecrets('acme/notes', { host: 'github.com', token: 'github_pat_SESSION' }).secrets, 0);
  } finally {
    if (before === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = before;
  }
  assert.ok(calls.length > 4);
  for (const { args, options } of calls) {
    assert.deepEqual(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].map((name) => options.env?.[name]), Array(4).fill('github_pat_SESSION'), args.join(' '));
    assert.equal(options.env.GH_HOST, undefined, 'gh picks no other host');
    assert.equal(args[args.indexOf('--hostname') + 1], 'github.com', args.join(' '));
  }
  // Without a token, gh's own login: no environment of its own.
  const own = routed(answers);
  own.forge.refProtection('acme/notes', { host: 'github.com' });
  assert.ok(own.calls.every(({ options }) => options.env === undefined));
  // A token goes to a named host alone.
  assert.throws(() => forge.refProtection('acme/notes', { token: 'github_pat_SESSION' }), /names the token and its host/u);
  assert.throws(() => forge.workflowSecrets('acme/notes', { token: 'github_pat_SESSION' }), /names the token and its host/u);
});

test('refProtection reads a private repository whose plan offers no rules as unprotected for that reason, and throws any other refusal', () => {
  // As gh fails on GitHub's answer for a private repository on the free plan: the body on stdout, the line on stderr.
  const gated = (route) => Object.assign(new Error(`Command failed: gh api --hostname github.com ${route} --paginate --slurp\ngh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)`), {
    stderr: 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)',
    stdout: '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","status":"403"}',
  });
  const PLAN = { branch: 'main', protected: false, plan: true, why: 'the plan offers no branch protection or rulesets for a private repository: GitHub Pro, or a public repository, offers them', tags: [] };
  const free = { 'repos/acme/notes': { default_branch: 'main', private: true, permissions: { admin: true }, owner: { login: 'acme', type: 'User' } } };
  assert.deepEqual(routed({ ...free, 'repos/acme/notes/rules/branches/main': gated('rules/branches/main') }).forge.refProtection('acme/notes', { host: 'github.com' }), PLAN, 'the rules of the branch');
  assert.deepEqual(routed({ ...HELD, ...free, 'repos/acme/notes/rulesets?targets=tag&includes_parents=true': gated('rulesets') }).forge.refProtection('acme/notes'), PLAN, 'the tag rulesets');
  // Branch protection's settings: the plan's 403, not an administrator's view.
  const classic = { ...HELD, ...free, 'repos/acme/notes/rules/branches/main': [[]], 'repos/acme/notes/branches/main': { protected: true } };
  assert.deepEqual(routed({ ...classic, 'repos/acme/notes/branches/main/protection': gated('protection') }).forge.refProtection('acme/notes'), PLAN, 'branch protection');
  const member = { ...classic, 'repos/acme/notes': { ...free['repos/acme/notes'], permissions: { admin: false, push: true } } };
  assert.equal(routed({ ...member, 'repos/acme/notes/branches/main/protection': new Error('gh: Not Found (HTTP 404)') }).forge.refProtection('acme/notes').protected, null, 'a hidden protection is still asked');
  assert.throws(() => routed({ ...free, 'repos/acme/notes/rules/branches/main': new Error('gh: Forbidden (HTTP 403)') }).forge.refProtection('acme/notes'), /Forbidden/u, 'another 403 throws');
  // GitHub Pro is a personal account's plan: an organization's repository needs GitHub Team, and an owner GitHub does not
  // name is told both.
  const owned = (type) => routed({ 'repos/acme/notes': { ...free['repos/acme/notes'], owner: { login: 'acme', type } }, 'repos/acme/notes/rules/branches/main': gated('rules/branches/main') }).forge.refProtection('acme/notes').why;
  assert.equal(owned('Organization'), 'the plan offers no branch protection or rulesets for a private repository: GitHub Team, or a public repository, offers them');
  assert.equal(owned(undefined), 'the plan offers no branch protection or rulesets for a private repository: GitHub Pro for a personal account or GitHub Team for an organization, or a public repository, offers them');
});

test('workflowSecrets counts the repository\'s and its organization\'s Actions secrets, and reads the token\'s workflow scope', () => {
  const headers = (scopes) => `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${scopes === null ? '' : `X-Oauth-Scopes: ${scopes}\r\n`}\r\n{"login":"octo"}`;
  const secrets = (more) => routed({
    'repos/acme/notes/actions/secrets': { total_count: 2 }, 'repos/acme/notes/actions/organization-secrets': { total_count: 1 }, 'repos/acme/notes/environments': [{ total_count: 0, environments: [] }],
    user: headers('gist, read:org, repo, workflow'), ...more,
  });
  const { forge, args } = secrets();
  assert.deepEqual(forge.workflowSecrets('acme/notes', { host: 'github.com' }), { secrets: 3, workflowPush: true });
  assert.ok(args().some((each) => each.includes('--include') && each.includes('user')), 'the scopes come from the user read\'s headers');
  assert.deepEqual(secrets({ user: headers('repo, read:org') }).forge.workflowSecrets('acme/notes'), { secrets: 3, workflowPush: false });
  assert.deepEqual(secrets({ user: headers(null) }).forge.workflowSecrets('acme/notes'), { secrets: 3, workflowPush: null }, 'a token that names no scopes');
  assert.deepEqual(secrets({ 'repos/acme/notes/actions/organization-secrets': new Error('gh: Not Found (HTTP 404)') }).forge.workflowSecrets('acme/notes').secrets, 2, 'no organization');
  assert.throws(() => secrets({ 'repos/acme/notes/actions/secrets': new Error('gh: Forbidden (HTTP 403)') }).forge.workflowSecrets('acme/notes'), /Forbidden/u);
  assert.throws(() => secrets({ 'repos/acme/notes/actions/secrets': {} }).forge.workflowSecrets('acme/notes'), /no count of secrets/u);
});

test('workflowSecrets counts no organization secret for a repository a user owns, whose organization route GitHub refuses with 422', () => {
  const headers = 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo, workflow\r\n\r\n{"login":"octo"}';
  const validation = Object.assign(new Error('Command failed: gh api repos/acme/notes/actions/organization-secrets\ngh: Validation Failed (HTTP 422)'), { stderr: 'gh: Validation Failed (HTTP 422)' });
  const secrets = (owner) => routed({
    'repos/acme/notes': { default_branch: 'main', owner: { login: 'acme', type: owner } }, 'repos/acme/notes/actions/secrets': { total_count: 2 },
    'repos/acme/notes/actions/organization-secrets': validation, 'repos/acme/notes/environments': [{ total_count: 0, environments: [] }], user: headers,
  });
  const user = secrets('User');
  assert.deepEqual(user.forge.workflowSecrets('acme/notes', { host: 'github.com' }), { secrets: 2, workflowPush: true });
  assert.ok(!user.args().some((each) => each.includes('repos/acme/notes/actions/organization-secrets')), 'a user\'s repository has no organization to ask');
  // An organization's repository that answers 422 is a failure the preflight names, not a count of none.
  assert.throws(() => secrets('Organization').forge.workflowSecrets('acme/notes'), /Validation Failed/u);
});

test('workflowSecrets counts the secrets of an environment no rule holds, and not those of one held to reviewers', () => {
  const headers = 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo, workflow\r\n\r\n{"login":"octo"}';
  const open = { name: 'prod deploy', deployment_branch_policy: null, protection_rules: [{ type: 'wait_timer', wait_timer: 5 }] };
  const user = (login) => ({ type: 'User', reviewer: { login } });
  const reviewers = (prevent, ...named) => ({ name: 'release', deployment_branch_policy: null, protection_rules: [{ type: 'required_reviewers', prevent_self_review: prevent, reviewers: named }] });
  const reviewed = reviewers(true, user('Octo'));
  // The signed-in user is no admin of the repository, so a reviewer rule can hold that user.
  const read = (environments, more = {}) => routed({
    'repos/acme/notes': { default_branch: 'main', owner: { login: 'acme', type: 'Organization' }, permissions: { admin: false } },
    'repos/acme/notes/actions/secrets': { total_count: 0 }, 'repos/acme/notes/actions/organization-secrets': { total_count: 0 }, user: headers,
    'repos/acme/notes/environments': [{ total_count: environments.length, environments }],
    'repos/acme/notes/environments/prod%20deploy/secrets': { total_count: 4 }, 'repos/acme/notes/environments/release/secrets': { total_count: 3 }, ...more,
  });
  // Every secret in an environment no rule holds: the preflight sees them.
  const { forge, args } = read([open]);
  assert.deepEqual(forge.workflowSecrets('acme/notes', { host: 'github.com' }), { secrets: 4, workflowPush: true });
  assert.ok(args().some((each) => each.includes('repos/acme/notes/environments/prod%20deploy/secrets')), 'the name of the environment is encoded in its route');
  const held = read([reviewed]);
  assert.equal(held.forge.workflowSecrets('acme/notes').secrets, 0);
  assert.ok(!held.args().some((each) => each.some((word) => /environments\/.+\/secrets/u.test(word))), 'a held environment\'s secrets are not read');
  assert.equal(read([open, reviewed]).forge.workflowSecrets('acme/notes').secrets, 4);
  // A reviewer rule holds only when the signed-in user cannot approve alone: self-review prevented, or every reviewer
  // another user. The user named, a team that may hold the user, or no reviewer at all: counted.
  const counted = (environment) => read([environment]).forge.workflowSecrets('acme/notes').secrets;
  assert.deepEqual([counted(reviewers(false, user('Octo'))), counted(reviewers(false, user('ada'), user('octo'))), counted(reviewers(false, { type: 'Team', reviewer: { slug: 'ops' } })), counted(reviewers(false)), counted(reviewers(undefined, user('octo')))], [3, 3, 3, 3, 3]);
  assert.deepEqual([counted(reviewers(true, user('octo'))), counted(reviewers(false, user('ada'))), counted(reviewers(false, user('ada'), user('grace')))], [0, 0, 0]);
  // A login the forge does not name may be any reviewer's.
  const anonymous = read([reviewers(false, user('ada'))], { user: 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo\r\n\r\nnot json' });
  assert.equal(anonymous.forge.workflowSecrets('acme/notes').secrets, 3);
  // A repository GitHub keeps no environments for has none; any other failure throws.
  assert.equal(read([], { 'repos/acme/notes/environments': new Error('gh: Not Found (HTTP 404)') }).forge.workflowSecrets('acme/notes').secrets, 0);
  assert.throws(() => read([open], { 'repos/acme/notes/environments/prod%20deploy/secrets': new Error('gh: Forbidden (HTTP 403)') }).forge.workflowSecrets('acme/notes'), /Forbidden/u);
});

test('workflowSecrets counts every environment when the signed-in user is an admin, whose token can edit its protection rules', () => {
  const held = (bypass) => ({ name: 'release', ...(bypass === undefined ? {} : { can_admins_bypass: bypass }), deployment_branch_policy: null, protection_rules: [{ type: 'required_reviewers', prevent_self_review: true, reviewers: [{ type: 'User', reviewer: { login: 'ada' } }] }] });
  // `permissions` undefined: the repository's read carries no permissions at all.
  const secrets = (environment, permissions) => routed({
    'repos/acme/notes': { default_branch: 'main', owner: { login: 'acme', type: 'Organization' }, ...(permissions === undefined ? {} : { permissions }) },
    'repos/acme/notes/actions/secrets': { total_count: 0 }, 'repos/acme/notes/actions/organization-secrets': { total_count: 0 },
    user: 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo\r\n\r\n{"login":"octo"}',
    'repos/acme/notes/environments': [{ total_count: 1, environments: [environment] }], 'repos/acme/notes/environments/release/secrets': { total_count: 3 },
  }).forge.workflowSecrets('acme/notes').secrets;
  // An admin's token can rewrite the reviewers and the self-review rule, so no reviewer holds it, whatever
  // `can_admins_bypass`, a field GitHub does not document, says.
  assert.deepEqual([secrets(held(true), { admin: true }), secrets(held(false), { admin: true }), secrets(held(undefined), { admin: true })], [3, 3, 3], 'an admin: counted');
  assert.deepEqual([secrets(held(true), { admin: false }), secrets(held(false), { admin: false }), secrets(held(undefined), { admin: false })], [0, 0, 0], 'no admin: the reviewer holds');
  assert.equal(secrets(held(false), undefined), 3, 'admin rights GitHub does not show count as an admin\'s');
  assert.equal(secrets(held(false), { push: true }), 3, 'a permissions answer that names no admin right counts as an admin\'s');
});

test('workflowSecrets counts every environment no reviewer other than the signed-in user holds, whatever its deployment branch policy', () => {
  const user = (login) => ({ type: 'User', reviewer: { login } });
  // The signed-in user is no admin of the repository, so a reviewer rule can hold that user.
  const read = (deployment_branch_policy, protection_rules = []) => routed({
    'repos/acme/notes': { default_branch: 'main', owner: { login: 'acme', type: 'Organization' }, permissions: { admin: false } },
    'repos/acme/notes/actions/secrets': { total_count: 0 }, 'repos/acme/notes/actions/organization-secrets': { total_count: 0 },
    user: 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo\r\n\r\n{"login":"octo"}',
    'repos/acme/notes/environments': [{ total_count: 1, environments: [{ name: 'deploy', deployment_branch_policy, protection_rules }] }],
    'repos/acme/notes/environments/deploy/secrets': { total_count: 5 },
    'repos/acme/notes/environments/deploy/deployment-branch-policies': [{ total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] }],
  });
  const secrets = (...given) => read(...given).forge.workflowSecrets('acme/notes').secrets;
  const branchRule = { type: 'branch_policy' };
  assert.equal(secrets(null), 5, 'no policy');
  assert.equal(secrets({ protected_branches: true, custom_branch_policies: false }, [branchRule]), 5, 'protected branches: a deployment branch rule is no hold');
  assert.equal(secrets({ protected_branches: false, custom_branch_policies: true }, [branchRule]), 5, 'a custom policy for main alone: no hold either');
  const custom = { protected_branches: false, custom_branch_policies: true };
  assert.equal(secrets(custom, [branchRule, { type: 'required_reviewers', prevent_self_review: true, reviewers: [user('octo')] }]), 0, 'held for a reviewer, with self-review prevented');
  assert.equal(secrets(custom, [branchRule, { type: 'required_reviewers', prevent_self_review: false, reviewers: [user('Octo')] }]), 5, 'the signed-in user may approve alone');
  // A branch policy is never read: what branches it lets deploy plays no part.
  const { forge, args } = read(custom, [branchRule]);
  forge.workflowSecrets('acme/notes');
  assert.ok(!args().some((each) => each.some((word) => /deployment-branch-policies|rulesets|protection|graphql/u.test(word))), 'no read of branch policies or branch rules');
});

test('mergedChanges takes a repo option, as openChanges does, and the repository check names only a repository the adapter serves', () => {
  const { forge, args } = recorded(() => '[]');
  forge.mergedChanges(400, { fields: 'headRefName,headRefOid', repo: 'github.com/acme/notes' });
  forge.mergedChanges(400, { fields: 'headRefName,headRefOid' });
  assert.deepEqual(args(), [
    ['pr', 'list', '--state', 'merged', '--limit', '400', '--json', 'headRefName,headRefOid', '--repo', 'github.com/acme/notes'],
    ['pr', 'list', '--state', 'merged', '--limit', '400', '--json', 'headRefName,headRefOid'],
  ]);
  assert.deepEqual(FORGE_HOSTS, ['github.com']);
  assert.ok(Object.isFrozen(FORGE_HOSTS));
  const served = (remote) => servedRepository(repoIdentity(remote));
  assert.equal(served('https://github.com/Acme/Notes.git'), 'github.com/acme/notes');
  assert.equal(served('git@github.com:acme/my.repo_name-2.git'), 'github.com/acme/my.repo_name-2');
  assert.equal(served('ssh://git@ssh.github.com:443/acme/notes.git'), 'github.com/acme/notes', 'an alias reads as its canonical host');
  assert.equal(served('acme/notes'), 'github.com/acme/notes');
  for (const remote of [
    'https://gitlab.com/acme/notes.git', 'https://github.example.com/acme/notes.git', 'https://github.com/acme%2Fsub/notes.git',
    'https://github.com/acme/sub/notes.git', 'git@github.com:acme/..', 'git@github.com:acme/.', 'git@github.com:../notes',
    'https://github.com/-acme/notes', `https://github.com/acme/${'n'.repeat(101)}`, '/srv/git/notes',
  ]) assert.equal(served(remote), null, remote);
  for (const identity of [null, undefined, {}, { host: 'github.com' }, { host: 'github.com', path: 7 }, { host: 'GITHUB.COM', path: 'a/b' }]) {
    assert.equal(servedRepository(identity), null, JSON.stringify(identity));
  }
});

test('hosts is the constant host list, and changeRef answers a ref only when every field has GitHub`s shape, with no gh call', () => {
  const { forge, calls } = recorded();
  assert.deepEqual(forge.hosts, ['github.com']);
  assert.equal(forge.hosts, FORGE_HOSTS, 'the adapter`s own constant: no config, remote, ledger row, or cache adds a host');
  const ref = (fields) => forge.changeRef(fields);
  assert.deepEqual(ref({ host: 'github.com', path: 'acme/notes', number: 12 }), { host: 'github.com', owner: 'acme', name: 'notes', number: 12, branch: null });
  assert.deepEqual(ref({ host: 'github.com', path: 'acme/my.repo_name-2', branch: 'feat/x' }), { host: 'github.com', owner: 'acme', name: 'my.repo_name-2', number: null, branch: 'feat/x' });
  assert.deepEqual(ref({ host: 'github.com', path: 'acme/notes', number: 3, branch: 'feat' }), { host: 'github.com', owner: 'acme', name: 'notes', number: 3, branch: 'feat' });
  assert.ok(Object.isFrozen(ref({ host: 'github.com', path: 'acme/notes', number: 1 })));
  const refused = [
    { host: 'gitlab.com', path: 'acme/notes', number: 1 },
    { host: 'git.example.test', path: 'acme/notes', number: 1 },
    { host: 'GITHUB.COM', path: 'acme/notes', number: 1 },
    { host: 'github.com', path: 'acme/sub/notes', number: 1 },
    { host: 'github.com', path: '-acme/notes', number: 1 },
    { host: 'github.com', path: 'acme/..', number: 1 },
    { host: 'github.com', path: `acme/${'n'.repeat(101)}`, number: 1 },
    { host: 'github.com', path: 'acme/notes' },
    { host: 'github.com', path: 'acme/notes', number: 0 },
    { host: 'github.com', path: 'acme/notes', number: -2 },
    { host: 'github.com', path: 'acme/notes', number: 1.5 },
    { host: 'github.com', path: 'acme/notes', number: '12' },
    { host: 'github.com', path: 'acme/notes', number: 2 ** 60 },
    { host: 'github.com', path: 'acme/notes', branch: 'a..b' },
    { host: 'github.com', path: 'acme/notes', branch: 'x'.repeat(256) },
    { host: 'github.com', path: 'acme/notes', branch: '' },
    { host: 'github.com', path: 'acme/notes', number: 1, branch: '-x' },
    { host: 'github.com', path: 'acme/notes', branch: 'feat\u202ex' },
    { host: 'github.com', path: 'acme/notes', branch: 'feat\u200bx' },
    { host: 'github.com', path: 'acme/notes', branch: 'feat\u2028x' },
  ];
  for (const fields of refused) assert.equal(ref(fields), null, JSON.stringify(fields).slice(0, 120));
  for (const fields of [null, undefined, 'github.com/acme/notes']) assert.equal(forge.changeRef(fields), null, String(fields));
  assert.deepEqual(calls, [], 'changeRef starts no process');
});

test('changeEvidence: a comment, review, or review comment of the pull request, each read by its id', () => {
  const notFound = () => { throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' }); };
  const { forge, args } = recorded((call) => {
    const route = call[1];
    if (route === 'repos/acme/notes/issues/comments/11') return '{"issue_url":"https://api.github.com/repos/acme/notes/issues/7"}';
    if (route === 'repos/acme/notes/issues/comments/12') return '{"issue_url":"https://api.github.com/repos/acme/notes/issues/8"}';
    if (route === 'repos/acme/notes/issues/comments/13') return notFound();
    if (route === 'repos/acme/notes/pulls/7/reviews/21') return '{"id":21}';
    if (route === 'repos/acme/notes/pulls/7/reviews/22') return notFound();
    if (route === 'repos/acme/notes/pulls/comments/31') return '{"pull_request_url":"https://api.github.com/repos/acme/notes/pulls/7"}';
    if (route === 'repos/acme/notes/pulls/comments/32') return notFound();
    return assert.fail(`no call for ${route}`);
  });
  const pr = 'https://github.com/acme/notes/pull/7';
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-11`), 'comment');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-12`), null, 'a comment of another pull request');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-13`), null, 'GitHub finds no such comment');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#pullrequestreview-21`), 'review');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}/files#pullrequestreview-22`), null, 'GitHub finds no such review');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#discussion_r31`), 'review_comment');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#discussion_r32`), null, 'GitHub finds no such review comment');
  assert.deepEqual(args(), [
    ['api', 'repos/acme/notes/issues/comments/11'],
    ['api', 'repos/acme/notes/issues/comments/12'],
    ['api', 'repos/acme/notes/issues/comments/13'],
    ['api', 'repos/acme/notes/pulls/7/reviews/21'],
    ['api', 'repos/acme/notes/pulls/7/reviews/22'],
    ['api', 'repos/acme/notes/pulls/comments/31'],
    ['api', 'repos/acme/notes/pulls/comments/32'],
  ]);
  const calls = args().length;
  for (const url of [
    'https://github.com/acme/other/pull/7#issuecomment-11',
    'https://github.com/acme/notes/pull/8#issuecomment-11',
    `${pr}#top`,
    pr,
    'http://github.com/acme/notes/pull/7#issuecomment-11',
    'nope',
    'https://github.com/user-attachments/assets/shot-1',
    'https://github.com/user-attachments/files/123/report.txt',
    'https://github.com/acme/notes/assets/1/shot.png',
    'https://user-images.githubusercontent.com/1/shot.png',
    'https://evil.example/acme/notes/pull/7#issuecomment-11',
    'https://gist.github.com/acme/notes/pull/7#issuecomment-11',
  ]) assert.equal(forge.changeEvidence('acme/notes', 7, url), null, url);
  assert.equal(args().length, calls, 'an upload, another repository, pull request, host, or kind is refused without asking GitHub');
  // A pull request on a GitHub Enterprise host: its links count there, with that host named to gh, and github.com's do not.
  const enterprise = recorded((call) => (call.includes('repos/acme/notes/issues/comments/11') ? '{"issue_url":"https://ghe.example/api/v3/repos/acme/notes/issues/7"}' : assert.fail(call.join(' '))));
  assert.equal(enterprise.forge.changeEvidence('acme/notes', 7, 'https://ghe.example/acme/notes/pull/7#issuecomment-11', { host: 'ghe.example' }), 'comment');
  assert.equal(enterprise.forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-11`, { host: 'ghe.example' }), null, 'github.com is another host there');
  assert.deepEqual(enterprise.args(), [['api', '--hostname', 'ghe.example', 'repos/acme/notes/issues/comments/11']]);
});

test('changeEvidence: a comment or review comment counts only when its API URL names this pull request exactly', () => {
  const { forge } = recorded((call) => ({
    'repos/acme/notes/issues/comments/1': '{"issue_url":"https://api.github.com/repos/acme/notes/issues/17"}',
    'repos/acme/notes/issues/comments/2': '{"issue_url":"https://api.github.com/repos/acme/other/issues/7"}',
    'repos/acme/notes/pulls/comments/3': '{"pull_request_url":"https://api.github.com/repos/acme/notes/issues/7"}',
    'repos/acme/notes/pulls/comments/4': '{"pull_request_url":"https://api.github.com/repos/ACME/notes/pulls/7"}',
  })[call[1]] ?? '{}');
  const pr = 'https://github.com/acme/notes/pull/7';
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-1`), null, 'another number that ends the same way');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#issuecomment-2`), null, 'another repository');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#discussion_r3`), null, 'an issue, not the pull request');
  assert.equal(forge.changeEvidence('acme/notes', 7, `${pr}#discussion_r4`), 'review_comment', 'the repository compares in any case');
});

test('changeEvidence: a gh failure other than not found throws', () => {
  const pr = 'https://github.com/acme/notes/pull/7';
  const broken = recorded(() => { throw new Error('gh: Bad Gateway (HTTP 502)'); }).forge;
  assert.throws(() => broken.changeEvidence('acme/notes', 7, `${pr}#issuecomment-11`), /HTTP 502/u, 'any other failure throws');
});

test('the reviews report`s calls: the merged list and its search string, +1 reactions with the paging flags first, and the compare', () => {
  // The reactions come one page of one each, which only --slurp wraps into one document.
  const { forge, args } = recorded((call) => (call[0] === 'pr' ? '[{"number":5,"reviews":[]}]' : call[1] === '--paginate' ? '[[{"content":"+1"}],[{"content":"+1"}]]' : '{"status":"ahead"}'));
  assert.deepEqual(forge.mergedChanges(20), [{ number: 5, reviews: [] }]);
  forge.mergedChanges(2, { sinceMs: Date.parse('2026-10-22T12:00:00.500Z') });
  assert.deepEqual(forge.reactions('acme/notes', 2, '+1'), [{ content: '+1' }, { content: '+1' }]);
  assert.deepEqual(forge.compare('acme/notes', 'c1', 'c2'), { status: 'ahead' });
  forge.compare('acme/notes', 'main', 'c2', { host: 'ghe.example.com' });
  assert.deepEqual(args(), [
    ['pr', 'list', '--state', 'merged', '--limit', '20', '--json', 'number,reviews'],
    ['pr', 'list', '--state', 'merged', '--limit', '2', '--search', 'merged:>=2026-10-22T12:00:00+00:00', '--json', 'number,reviews'],
    ['api', '--paginate', '--slurp', 'repos/acme/notes/issues/2/reactions?content=%2B1'],
    ['api', 'repos/acme/notes/compare/c1...c2'],
    ['api', '--hostname', 'ghe.example.com', 'repos/acme/notes/compare/main...c2'],
  ]);
});

test('reviewerSeen: a bot that only comments on a clean head is seen, and so is a formal review', () => {
  const receipt = 'Codex Review: Didn\'t find any major issues.';
  const seen = (changes, login = 'chatgpt-codex-connector') => {
    const { forge, args } = recorded(() => JSON.stringify(changes));
    return { result: forge.reviewerSeen('acme/notes', login, { limit: 5 }), args: args() };
  };
  const comment = seen([{ number: 6, reviews: [], comments: [{ author: { login: 'chatgpt-codex-connector' }, body: receipt }] }]);
  assert.deepEqual(comment.result, { changes: 1, seen: true }, 'a receipt comment alone');
  assert.deepEqual(comment.args, [['pr', 'list', '--repo', 'acme/notes', '--state', 'all', '--limit', '5', '--json', 'number,reviews,comments']]);
  for (const login of ['ChatGPT-Codex-Connector[bot]', 'chatgpt-codex-connector[bot]']) {
    assert.equal(seen([{ number: 6, reviews: [], comments: [{ author: { login: 'chatgpt-codex-connector' } }] }], login).result.seen, true, `${login}: any case, with or without [bot]`);
  }
  assert.equal(seen([{ number: 5, reviews: [{ author: { login: 'chatgpt-codex-connector' } }], comments: [] }]).result.seen, true, 'a formal review still counts');
  const quoted = seen([{ number: 7, reviews: [{ author: { login: 'adrian' } }], comments: [{ author: { login: 'adrian' }, body: `> ${receipt}` }] }]);
  assert.deepEqual(quoted.result, { changes: 1, seen: false }, 'another login quoting the receipt');
  assert.deepEqual(seen([{ number: 8 }]).result, { changes: 1, seen: false }, 'no reviews or comments listed');
  const notice = [{ number: 9, reviews: [], comments: [{ author: { login: 'chatgpt-codex-connector' }, body: 'You have reached your Codex usage limits.' }] }];
  const { forge } = recorded(() => JSON.stringify(notice));
  const counts = (body) => !/usage limits/u.test(body);
  assert.equal(forge.reviewerSeen('acme/notes', 'chatgpt-codex-connector', { counts }).seen, false, 'a comment counts refuses is not seen');
  const reviewed = [{ ...notice[0], reviews: [{ author: { login: 'chatgpt-codex-connector' } }] }];
  assert.equal(recorded(() => JSON.stringify(reviewed)).forge.reviewerSeen('acme/notes', 'chatgpt-codex-connector', { counts }).seen, true, 'counts reads comments only');
});

test('reviewsWithComments: the reviews report`s GraphQL call, query and variables as it sent them', () => {
  const query = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100) {
        totalCount
        nodes {
          author { login }
          commit { oid }
          comments(first: 100) { totalCount nodes { path originalLine diffHunk replyTo { id } originalCommit { oid } } }
        }
      }
    }
  }
}`;
  const answer = { data: { repository: { pullRequest: { reviews: { totalCount: 0, nodes: [] } } } } };
  const { forge, args } = recorded(() => JSON.stringify(answer));
  assert.deepEqual(forge.reviewsWithComments('acme/notes', 7), answer);
  assert.deepEqual(args(), [['api', 'graphql', '-f', `query=${query}`, '-f', 'owner=acme', '-f', 'name=notes', '-F', 'number=7']]);
});

test('a gh failure reaches the caller as gh threw it', () => {
  const failing = createGithubForge({ run: () => { throw new Error('gh: Not Found (HTTP 404)'); } });
  for (const call of [() => failing.change(5, 'url'), () => failing.conversationComments('o/r', 5), () => failing.postComment('o/r', 5, 'x'), () => failing.repo()]) {
    assert.throws(call, /HTTP 404/u);
  }
});

test('checks: gh pr checks as aidrian pr checks ran it, and the rows gh prints while it exits 8 for a pending check', () => {
  const printed = [
    { name: 'e2e', state: 'SUCCESS', workflow: 'CI', event: 'pull_request', link: 'https://github.com/acme/notes/actions/runs/42854262636/job/129962858764' },
    { name: 'Vercel', state: 'SUCCESS', workflow: '', event: '', link: 'https://vercel.com/acme/notes/abc' },
  ];
  const { forge, args } = recorded(() => JSON.stringify(printed));
  assert.deepEqual(forge.checks('7', { repo: 'github.com/acme/notes' }), [
    { name: 'e2e', state: 'SUCCESS', workflow: 'CI', event: 'pull_request', run: 42854262636, host: 'github.com', repo: 'acme/notes', workflowId: null },
    { name: 'Vercel', state: 'SUCCESS', workflow: null, event: null, run: null, host: null, repo: null, workflowId: null },
  ], 'the run is the workflow run in the link; an app status has none; one run per name needs no workflow file read');
  forge.checks('7', { repo: null });
  forge.checks(null);
  const fields = 'name,state,workflow,event,link';
  assert.deepEqual(args(), [
    ['pr', 'checks', '7', '--repo', 'github.com/acme/notes', '--json', fields],
    ['pr', 'checks', '7', '--json', fields],
    ['pr', 'checks', '--json', fields],
  ]);
  // A name with several runs: one paginated list of the head's runs, on the link's own host, gives every run's workflow
  // file, however many groups there are, and the verdict over them drops every superseded skip.
  const SHA = 'a'.repeat(40);
  const link = (id) => `https://ghe.example/acme/notes/actions/runs/${id}/job/1`;
  const many = Array.from({ length: 14 }, (_, i) => ({ name: `gate ${i % 7}`, state: i < 7 ? 'SKIPPED' : 'SUCCESS', workflow: `W${i % 7}`, event: 'pull_request', link: link(100 + i) }));
  const reads = recorded((given) => {
    if (given[0] === 'pr' && given[1] === 'checks') return JSON.stringify(many);
    if (given[0] === 'pr') return JSON.stringify({ headRefOid: SHA });
    const runs = Array.from({ length: 14 }, (_, i) => ({ id: 100 + i, workflow_id: 10 + (i % 7) }));
    return JSON.stringify([{ workflow_runs: runs.slice(0, 8) }, { workflow_runs: runs.slice(8) }]);
  });
  const rows = reads.forge.checks('7', { repo: 'ghe.example/acme/notes' });
  assert.deepEqual(rows.map((row) => row.workflowId), Array.from({ length: 14 }, (_, i) => 10 + (i % 7)));
  assert.deepEqual(computeVerdict(rows, { conditionalChecks: ['docs'] }).verdict, 'ready', 'seven workflows, each with a superseded skip');
  assert.deepEqual(reads.args().slice(1), [
    ['pr', 'view', '7', '--repo', 'ghe.example/acme/notes', '--json', 'headRefOid'],
    ['api', '--hostname', 'ghe.example', `repos/acme/notes/actions/runs?head_sha=${SHA}&per_page=100`, '--paginate', '--slurp'],
  ]);
  const once = recorded((given) => (given[1] === 'checks' ? JSON.stringify(many.slice(0, 2)) : assert.fail('one run per name reads nothing more')));
  assert.deepEqual(once.forge.checks('7').map((row) => row.workflowId), [null, null]);
  const failed = recorded((given) => {
    if (given[1] === 'checks') return JSON.stringify(many);
    throw new Error('HTTP 502');
  });
  assert.deepEqual(new Set(failed.forge.checks('7').map((row) => row.workflowId)), new Set([null]), 'a list that fails leaves every run unread');
  // Review round 4: the lists follow the repositories of the workflow rows' runs, once each, never the first row's alone.
  const at = (repo, id) => `https://github.com/${repo}/actions/runs/${id}/job/1`;
  const mixed = [
    { name: 'Vercel', state: 'SUCCESS', workflow: '', event: '', link: at('acme/app-status', 900) },
    { name: 'gate', state: 'SKIPPED', workflow: 'CI', event: 'pull_request', link: at('acme/notes', 100) },
    { name: 'gate', state: 'SUCCESS', workflow: 'CI', event: 'pull_request', link: at('acme/notes', 200) },
    { name: 'lint', state: 'SUCCESS', workflow: 'Lint', event: 'pull_request', link: at('acme/other', 300) },
    { name: 'lint', state: 'SUCCESS', workflow: 'Lint', event: 'pull_request', link: at('acme/broken', 400) },
  ];
  const lists = { 'acme/notes': [{ id: 100, workflow_id: 1 }, { id: 200, workflow_id: 1 }], 'acme/other': [{ id: 300, workflow_id: 3 }, { id: 400, workflow_id: 3 }] };
  const listed = recorded((given) => {
    if (given[1] === 'checks') return JSON.stringify(mixed);
    if (given[0] === 'pr') return JSON.stringify({ headRefOid: SHA });
    const repo = /repos\/([^/]+\/[^/]+)\/actions/u.exec(given.find((arg) => arg.startsWith('repos/')))[1];
    if (!lists[repo]) throw new Error('HTTP 404');
    return JSON.stringify([{ workflow_runs: lists[repo] }]);
  });
  const mixedRows = listed.forge.checks('7');
  assert.deepEqual(mixedRows.map((row) => row.workflowId), [null, 1, 1, 3, null], 'a run of another repository is not read from this one\'s list, and an unread one keeps null');
  assert.deepEqual(listed.args().filter((each) => each[0] === 'api').map((each) => /repos\/([^/]+\/[^/]+)\//u.exec(each.find((arg) => arg.startsWith('repos/')))[1]),
    ['acme/notes', 'acme/other', 'acme/broken'], 'the leading app status chooses no repository');
  assert.equal(computeVerdict(mixedRows, { conditionalChecks: ['docs'] }).verdict, 'ready', 'the superseded skip goes although an app status leads');
  const pending = [{ name: 'e2e', state: 'PENDING' }];
  const exit8 = createGithubForge({ run: () => { throw Object.assign(new Error('exit 8'), { status: 8, stdout: JSON.stringify(pending) }); } });
  assert.deepEqual(exit8.checks('7'), [{ name: 'e2e', state: 'PENDING', workflow: null, event: null, run: null, host: null, repo: null, workflowId: null }], 'exit 8 with the rows on stdout is an answer');
  const missing = createGithubForge({ run: () => { throw new Error('gh: not found'); } });
  assert.throws(() => missing.checks('7'), /gh: not found/u, 'no rows on stdout: gh\'s own error');
  assert.throws(() => recorded(() => 'not json').forge.checks('7'), SyntaxError, 'a success that prints no JSON throws');
});

test('branchHead reads the commit a branch points to on its host, and gives null for an answer that names none', () => {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12';
  const { forge, args } = recorded(() => JSON.stringify({ name: 'main', commit: { sha } }));
  assert.equal(forge.branchHead('acme/notes', 'release/1.0', { host: 'ghe.acme.io' }), sha);
  assert.deepEqual(args(), [['api', '--hostname', 'ghe.acme.io', 'repos/acme/notes/branches/release%2F1.0']]);
  assert.equal(recorded(() => JSON.stringify({ commit: { sha: 'short' } })).forge.branchHead('acme/notes', 'main'), null);
  assert.equal(recorded(() => '{}').forge.branchHead('acme/notes', 'main'), null);
});

test('aidrian pr auto-merge`s calls: --hostname on every REST call, the contents route encoded, and every page of the lists', () => {
  const H = ['--hostname', 'ghe.acme.io'];
  const { forge, args } = recorded((call) => (call.includes('--slurp') ? '[[{"id":1}],[{"id":2}]]' : '{"login":"me","default_branch":"main","files":[{"id":3}]}'));
  forge.change('7', 'number,headRefOid,baseRefName,author,url,files,changedFiles,reviewDecision,latestReviews');
  forge.change(null, 'number,headRefOid,baseRefName,author,url,files,changedFiles,reviewDecision,latestReviews');
  assert.equal(forge.repository('acme/notes', { host: 'ghe.acme.io' }).default_branch, 'main');
  forge.contents('acme/notes', '.aidrian.json', 'refs/heads/main', { host: 'ghe.acme.io' });
  forge.contents('acme/notes', 'sub dir/.aidrian/config.json', 'refs/heads/feat/stack', { host: 'ghe.acme.io' });
  assert.equal(forge.viewer({ host: 'ghe.acme.io' }), 'me');
  for (const read of [forge.conversationComments, forge.reviews, forge.reviewComments]) assert.deepEqual(read('acme/notes', 7, { host: 'ghe.acme.io' }), [{ id: 1 }, { id: 2 }]);
  assert.equal(forge.pull('acme/notes', 7, { host: 'ghe.acme.io' }).login, 'me');
  assert.deepEqual(forge.compareFiles('acme/notes', 'c1', 'c2', { host: 'ghe.acme.io' }), [{ id: 3 }], 'the comparison`s file list alone');
  forge.tree('acme/notes', 'abcdef1234567890abcdef1234567890abcdef12', { host: 'ghe.acme.io' });
  assert.deepEqual(args(), [
    ['pr', 'view', '7', '--json', 'number,headRefOid,baseRefName,author,url,files,changedFiles,reviewDecision,latestReviews'],
    ['pr', 'view', '--json', 'number,headRefOid,baseRefName,author,url,files,changedFiles,reviewDecision,latestReviews'],
    ['api', ...H, 'repos/acme/notes'],
    ['api', ...H, 'repos/acme/notes/contents/.aidrian.json?ref=refs%2Fheads%2Fmain'],
    ['api', ...H, 'repos/acme/notes/contents/sub%20dir/.aidrian/config.json?ref=refs%2Fheads%2Ffeat%2Fstack'],
    ['api', ...H, 'user'],
    ['api', ...H, 'repos/acme/notes/issues/7/comments', '--paginate', '--slurp'],
    ['api', ...H, 'repos/acme/notes/pulls/7/reviews', '--paginate', '--slurp'],
    ['api', ...H, 'repos/acme/notes/pulls/7/comments', '--paginate', '--slurp'],
    ['api', ...H, 'repos/acme/notes/pulls/7'],
    // With a rename, or past gh pr view's 100 files: every file is on the first page, so one commit a page.
    ['api', ...H, 'repos/acme/notes/compare/c1...c2?per_page=1'],
    // The docs-only route: one folder of the head's tree at a time, never recursive.
    ['api', ...H, 'repos/acme/notes/git/trees/abcdef1234567890abcdef1234567890abcdef12'],
  ]);
  const empty = recorded(() => '').forge;
  assert.deepEqual(empty.reviews('acme/notes', 7, { host: 'ghe.acme.io' }), [], 'an empty answer is no entries');
  assert.throws(() => recorded(() => 'not json').forge.viewer({ host: 'github.com' }), SyntaxError, 'an answer that is no JSON throws');
});

test('changesOnto: the numbers of the open pull requests based on a branch, in one call, its name encoded; any other answer throws', () => {
  const { forge, args } = recorded(() => JSON.stringify([{ number: 8 }, { number: 9 }]));
  assert.deepEqual(forge.changesOnto('acme/notes', 'feat/x&state=closed', { host: 'ghe.acme.io' }), [8, 9]);
  assert.deepEqual(args(), [['api', '--hostname', 'ghe.acme.io', 'repos/acme/notes/pulls?state=open&base=feat%2Fx%26state%3Dclosed&per_page=100']]);
  assert.deepEqual(recorded(() => '[]').forge.changesOnto('acme/notes', 'feat/x'), []);
  for (const broken of ['{}', 'null', '[{}]']) assert.throws(() => recorded(() => broken).forge.changesOnto('acme/notes', 'feat/x'), /GitHub gave no list of the pull requests based on that branch/u, broken);
});

test('mergeStatus: one GraphQL call on the host, answered as merged, closed, an auto-merge request, or a merge queue entry', () => {
  const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
  const answer = (pr) => JSON.stringify({ data: { repository: { pullRequest: pr } } });
  const open = { state: 'OPEN', merged: false, mergedAt: null, headRefOid: HEAD, autoMergeRequest: null, mergeQueueEntry: null };
  const { forge, args } = recorded(() => answer(open));
  assert.deepEqual(forge.mergeStatus('acme/notes', 7, { host: 'ghe.acme.io' }), { state: 'open', merged: false, mergedAt: null, head: HEAD, autoMerge: null, queued: false });
  const [call] = args();
  assert.deepEqual([call.slice(0, 5), call.slice(6)], [['api', 'graphql', '--hostname', 'ghe.acme.io', '-f'], ['-f', 'o=acme', '-f', 'r=notes', '-F', 'n=7']]);
  assert.match(call[5], /^query=.*pullRequest\(number:\$n\)\{state merged mergedAt headRefOid autoMergeRequest\{mergeMethod\} mergeQueueEntry\{state\}\}/u);
  const read = (pr) => recorded(() => answer(pr)).forge.mergeStatus('acme/notes', 7);
  assert.deepEqual(read({ ...open, state: 'MERGED', merged: true, mergedAt: '2026-11-24T10:45:06Z' }), { state: 'merged', merged: true, mergedAt: '2026-11-24T10:45:06Z', head: HEAD, autoMerge: null, queued: false });
  assert.equal(read({ ...open, autoMergeRequest: { mergeMethod: 'SQUASH' } }).autoMerge, 'squash');
  assert.equal(read({ ...open, mergeQueueEntry: { state: 'QUEUED' } }).queued, true);
  const noHost = recorded(() => answer(open));
  noHost.forge.mergeStatus('acme/notes', 7);
  assert.deepEqual(noHost.args()[0].slice(0, 3), ['api', 'graphql', '-f'], 'no host: gh\'s own');
  for (const broken of [null, { ...open, merged: 'no' }, { ...open, headRefOid: null }, { ...open, state: 'DRAFT' }]) {
    assert.throws(() => read(broken), /GitHub gave no merge state for pull request #7/u, JSON.stringify(broken));
  }
  assert.throws(() => forge.mergeStatus('acme', 7), /a repository is owner\/name/u);
});

test('the hooks` calls: the merge guard`s view and the pull request body rule`s open list, each bounded at 3 s inside the hook`s 5', () => {
  const calls = [];
  const run = (answer) => (args, options) => (calls.push({ args, options }), answer);
  const view = viewPrAt('/repo', viewForge('/repo', { run: run('{"number":5,"headRefOid":"abc"}') }));
  assert.deepEqual(view(null, null), { number: 5, headRefOid: 'abc' });
  view(5, 'acme/notes');
  view('feat/x', null);
  // `gh pr merge "" -R acme/notes`: the empty target goes to gh, which reads it as the current branch's pull request.
  view('', 'acme/notes');
  const bodies = openPrBodies('/repo', listForge('/repo', { run: run('[{"number":1,"body":"b"}]') }));
  assert.deepEqual(bodies(null), [{ number: 1, body: 'b' }]);
  bodies(null);
  bodies('acme/notes');
  assert.deepEqual(calls.map((call) => call.args), [
    ['pr', 'view', '--json', 'number,headRefOid,baseRefName,url'],
    ['pr', 'view', '5', '--json', 'number,headRefOid,baseRefName,url', '--repo', 'acme/notes'],
    ['pr', 'view', 'feat/x', '--json', 'number,headRefOid,baseRefName,url'],
    ['pr', 'view', '', '--json', 'number,headRefOid,baseRefName,url', '--repo', 'acme/notes'],
    // Once a repository: the evidence check and the duplicate check of one hook share the list.
    ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,body,headRefName,headRepositoryOwner'],
    ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,body,headRefName,headRepositoryOwner', '--repo', 'acme/notes'],
  ]);
  assert.deepEqual(calls.map((call) => call.options), calls.map(() => ({ cwd: '/repo', timeoutMs: 3000 })), 'every call carries the hook`s bound');
  // A hook lets the action run: a gh that fails or times out is no answer, never an error.
  const failing = () => { throw new Error('gh pr view did not finish in 3 s and was stopped.'); };
  assert.equal(viewPrAt('/repo', viewForge('/repo', { run: failing }))(5, null), null);
  assert.equal(openPrBodies('/repo', listForge('/repo', { run: failing }))(null), null);
});

test('the worktree cleanup`s merged heads, the decisions record`s pull request, and the review bench`s reads', () => {
  const { forge, args } = recorded((call) => (call[0] === 'repo' ? '{"nameWithOwner":"acme/notes"}' : call[0] === 'pr' && call[1] === 'list' ? '[]' : '{"data":{},"base":{"sha":"b"}}'));
  forge.mergedChanges(100, { fields: 'headRefName,headRefOid' });
  forge.change(null, 'number');
  assert.equal(forge.repo(), 'acme/notes');
  forge.change(12, 'headRefOid,baseRefName,mergedAt', { repo: 'acme/notes' });
  assert.equal(forge.pull('acme/notes', 12).base.sha, 'b');
  forge.reviewThreads('acme/notes', 12);
  forge.reviewThreads('acme/notes', 12, 'Y3Vyc29y');
  const query = 'query($o:String!,$r:String!,$n:Int!,$after:String){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{isResolved comments(first:1){nodes{path line originalLine originalCommit{oid} author{login}}}}}}}}';
  const graphql = ['api', 'graphql', '-f', `query=${query}`, '-f', 'o=acme', '-f', 'r=notes', '-F', 'n=12'];
  assert.deepEqual(args(), [
    ['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'headRefName,headRefOid'],
    ['pr', 'view', '--json', 'number'],
    ['repo', 'view', '--json', 'nameWithOwner'],
    // The bench named the repository as `-R` before `--json`; gh reads `-R` and `--repo` alike, in any place.
    ['pr', 'view', '12', '--json', 'headRefOid,baseRefName,mergedAt', '--repo', 'acme/notes'],
    ['api', 'repos/acme/notes/pulls/12'],
    graphql,
    [...graphql, '-f', 'after=Y3Vyc29y'],
  ]);
});

test('uploadImages: gh image for the captures, with ten minutes to finish, and what it prints', () => {
  const { forge, calls } = recorded(() => '![a](https://github.com/user-attachments/assets/a)');
  assert.equal(UPLOAD_TIMEOUT_MS, 10 * 60_000);
  assert.equal(forge.uploadImages('acme/notes', ['/c/a.png', '/c/b.png']), '![a](https://github.com/user-attachments/assets/a)');
  assert.deepEqual(calls, [{ args: ['image', '--repo', 'acme/notes', '/c/a.png', '/c/b.png'], options: { cwd: '/repo', timeoutMs: UPLOAD_TIMEOUT_MS } }]);
  const bounded = recorded(() => '', { timeoutMs: 3000 });
  bounded.forge.uploadImages('acme/notes', ['/c/a.png']);
  assert.equal(bounded.calls[0].options.timeoutMs, UPLOAD_TIMEOUT_MS, 'the upload`s own limit, over the adapter`s');
});

test('the product feedback commands` calls: the pull request, its comment, the post or edit, and the diff, each on its host', () => {
  const H = ['--hostname', 'ghe.acme.io'];
  const { forge, calls } = recorded((call) => (call[1] === 'diff' ? 'diff --git a/x b/x\n' : '{"id":9}'));
  const fields = 'number,headRefOid,baseRefName,author,url,files,changedFiles,reviewDecision,latestReviews,isCrossRepository';
  forge.change('7', fields, { repo: 'ghe.acme.io/acme/notes' });
  assert.deepEqual(forge.pull('acme/notes', 7, { host: 'ghe.acme.io' }), { id: 9 });
  forge.pull('acme/notes', 7);
  assert.deepEqual(forge.comment('acme/notes', 41, { host: 'ghe.acme.io' }), { id: 9 });
  assert.deepEqual(forge.postComment('acme/notes', 7, '<!-- m -->\nbody', { host: 'ghe.acme.io' }), { id: 9 });
  forge.editComment('acme/notes', 41, '<!-- m -->\nbody', { host: 'ghe.acme.io' });
  forge.postComment('acme/notes', 7, 'b');
  assert.equal(forge.diff(7, { repo: 'ghe.acme.io/acme/notes' }), 'diff --git a/x b/x\n', 'the diff is text, not JSON');
  forge.diff('7');
  assert.deepEqual(forge.changeEnds(7, { repo: 'ghe.acme.io/acme/notes' }), { base: null, head: null }, 'an answer with no commits names none');
  assert.deepEqual(calls.map((call) => call.args), [
    ['pr', 'view', '7', '--json', fields, '--repo', 'ghe.acme.io/acme/notes'],
    ['api', ...H, 'repos/acme/notes/pulls/7'],
    ['api', 'repos/acme/notes/pulls/7'],
    ['api', ...H, 'repos/acme/notes/issues/comments/41'],
    ['api', ...H, 'repos/acme/notes/issues/7/comments', '--method', 'POST', '-f', 'body=<!-- m -->\nbody'],
    ['api', ...H, 'repos/acme/notes/issues/comments/41', '--method', 'PATCH', '-f', 'body=<!-- m -->\nbody'],
    ['api', 'repos/acme/notes/issues/7/comments', '--method', 'POST', '-f', 'body=b'],
    ['pr', 'diff', '7', '--repo', 'ghe.acme.io/acme/notes'],
    ['pr', 'diff', '7'],
    ['pr', 'view', '7', '--json', 'baseRefOid,headRefOid', '--repo', 'ghe.acme.io/acme/notes'],
  ]);
  const sha = (c) => c.repeat(40);
  const ends = recorded(() => JSON.stringify({ baseRefOid: sha('a'), headRefOid: sha('b') }));
  assert.deepEqual(ends.forge.changeEnds('7'), { base: sha('a'), head: sha('b') });
});

test('aidrian pr resolve`s deployment reads: the head`s deployments and one deployment`s statuses, a first page each, on the host', () => {
  const { forge, args } = recorded(() => '[{"id":3}]');
  const sha = 'a'.repeat(40);
  assert.deepEqual(forge.deployments('acme/notes', sha, { host: 'github.com' }), [{ id: 3 }]);
  assert.deepEqual(forge.deploymentStatuses('acme/notes', 3, { host: 'github.com' }), [{ id: 3 }]);
  assert.deepEqual(args(), [
    ['api', '--hostname', 'github.com', `repos/acme/notes/deployments?sha=${sha}`],
    ['api', '--hostname', 'github.com', 'repos/acme/notes/deployments/3/statuses'],
  ]);
});

test('the ready hold`s calls: a node id`s pull request through GraphQL, and SIGKILL at each call`s bound', () => {
  const { forge, calls } = recorded(() => '{"data":{"node":{"url":"https://github.com/acme/notes/pull/7"}}}', { timeoutMs: 1200, killSignal: 'SIGKILL' });
  assert.equal(forge.nodeChange('PR_kwDOabc123').data.node.url, 'https://github.com/acme/notes/pull/7');
  forge.change(null, 'url', { repo: 'acme/notes' });
  assert.deepEqual(calls, [
    { args: ['api', 'graphql', '-f', 'query=query($id:ID!){node(id:$id){... on PullRequest{url}}}', '-f', 'id=PR_kwDOabc123'], options: { cwd: '/repo', timeoutMs: 1200, killSignal: 'SIGKILL' } },
    { args: ['pr', 'view', '--json', 'url', '--repo', 'acme/notes'], options: { cwd: '/repo', timeoutMs: 1200, killSignal: 'SIGKILL' } },
  ]);
  // The signal reaches gh's process through the runner, and no signal is named when none is asked for.
  const given = [];
  const exec = (_file, _args, options) => (given.push(options), '{}');
  runGh(['api', 'user'], { exec, timeoutMs: 1200, killSignal: 'SIGKILL' });
  runGh(['api', 'user'], { exec });
  assert.deepEqual([given[0].killSignal, given[0].timeout], ['SIGKILL', 1200]);
  assert.ok(!('killSignal' in given[1]), 'gh`s runner keeps execFileSync`s default signal');
  assert.ok(!('killSignal' in recorded().calls), 'no option, no signal');
  const plain = recorded(() => '{}');
  plain.forge.pull('acme/notes', 7);
  assert.deepEqual(plain.calls[0].options, { cwd: '/repo' });
});

test('gh timeout diagnostics retain structured identity and the original child failure', () => {
  const failure = Object.assign(new Error('child stopped'), { code: 'ETIMEDOUT', signal: 'SIGKILL', stdout: 'partial' });
  assert.throws(() => runGh(['api', 'user'], { timeoutMs: 1200, exec: () => { throw failure; } }), (error) => {
    assert.equal(error.code, 'ETIMEDOUT');
    assert.equal(error.cause, failure);
    assert.match(error.message, /did not finish in 1.2 s/u);
    return true;
  });
  const outage = new Error('network unavailable');
  assert.throws(() => runGh(['api', 'user'], { exec: () => { throw outage; } }), (error) => error === outage);
});

test('the ready checks hold`s edit times: one GraphQL call, naming a host only when it is not github.com', () => {
  const { forge, args } = recorded(() => '{"data":{"repository":{"pullRequest":{"lastEditedAt":"2026-11-10T23:45:16Z","timelineItems":{"nodes":[]}}}}}');
  assert.equal(forge.changeEdits('acme/notes', 12).data.repository.pullRequest.lastEditedAt, '2026-11-10T23:45:16Z');
  forge.changeEdits('acme/notes', 12, { host: 'ghe.example.com' });
  const query = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){lastEditedAt timelineItems(last:1,itemTypes:[RENAMED_TITLE_EVENT]){nodes{... on RenamedTitleEvent{createdAt}}}}}}';
  const tail = ['-f', `query=${query}`, '-f', 'o=acme', '-f', 'r=notes', '-F', 'n=12'];
  assert.deepEqual(args(), [['api', 'graphql', ...tail], ['api', 'graphql', '--hostname', 'ghe.example.com', ...tail]]);
});

test('the review trail gives each check run its workflow run, so a run a later one of the same workflow replaced is not judged', () => {
  const sha = 'b'.repeat(40);
  const node = (run, conclusion, prs = 1, number = 7) => ({ __typename: 'CheckRun', name: 'Conventional Commit title', status: 'COMPLETED', conclusion, checkSuite: { matchingPullRequests: { totalCount: prs, nodes: [{ number }] }, workflowRun: { databaseId: run, event: 'pull_request', workflow: { databaseId: 77 } } } });
  const nodes = [node(901, 'CANCELLED'), node(902, 'SUCCESS'), { __typename: 'CheckRun', name: 'app', status: 'COMPLETED', conclusion: 'SUCCESS', checkSuite: { workflowRun: null } }];
  const answer = { data: { viewer: { login: 'adrian' }, repository: { defaultBranchRef: null, pullRequest: {
    headRefOid: sha, headRefName: 'x', baseRefName: 'main', title: 't', body: '', history: { totalCount: 0, nodes: [] }, isDraft: false, reviewDecision: null,
    author: { login: 'adrian' }, baseRef: null, latestReviews: { nodes: [] }, files: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, comments: { totalCount: 0, nodes: [] },
    commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: { contexts: { totalCount: 3, nodes } } } }] },
  } } } };
  const { forge, args } = recorded(() => JSON.stringify(answer));
  const { rows } = forge.reviewTrail('acme/notes', 7, { paths: { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' } }).checks;
  const query = args()[0].find((arg) => String(arg).startsWith('query='));
  assert.match(query, /\.\.\. on CheckRun \{ name status conclusion checkSuite \{ matchingPullRequests\(first: 2\) \{ totalCount nodes \{ number \} \} workflowRun \{ databaseId event workflow \{ databaseId \} \} \} \}/u, 'the query asks for what each row needs');
  assert.deepEqual(rows.map((row) => [row.run, row.workflowId, row.event]), [[901, 77, 'pull_request'], [902, 77, 'pull_request'], [null, null, null]]);
  assert.equal(computeVerdict(rows, { requiredChecks: ['Conventional Commit title'] }).verdict, 'ready', 'the cancelled run was replaced');
  assert.equal(computeVerdict(rows.slice().reverse().map((row) => (row.run === 902 ? { ...row, state: 'CANCELLED' } : row)), { requiredChecks: ['Conventional Commit title'] }).verdict, 'failing', 'a latest run that was cancelled still fails');
  // A head two open pull requests share: the later run may be the other one's, so the cancelled run still counts.
  const shared = { data: { ...answer.data, repository: { ...answer.data.repository, pullRequest: { ...answer.data.repository.pullRequest,
    commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: { contexts: { totalCount: 2, nodes: [node(901, 'CANCELLED', 2), node(902, 'SUCCESS', 2)] } } } }] } } } } };
  const both = recorded(() => JSON.stringify(shared)).forge.reviewTrail('acme/notes', 7, { paths: { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' } }).checks.rows;
  assert.equal(computeVerdict(both, { requiredChecks: ['Conventional Commit title'] }).verdict, 'failing', 'no run is taken for replaced');
  // Two suites, each of one open pull request, but the later one of another: it replaces nothing of #7.
  const other = { data: { ...answer.data, repository: { ...answer.data.repository, pullRequest: { ...answer.data.repository.pullRequest,
    commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: { contexts: { totalCount: 2, nodes: [node(901, 'CANCELLED'), node(902, 'SUCCESS', 1, 8)] } } } }] } } } } };
  const apart = recorded(() => JSON.stringify(other)).forge.reviewTrail('acme/notes', 7, { paths: { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' } }).checks.rows;
  assert.equal(computeVerdict(apart, { requiredChecks: ['Conventional Commit title'] }).verdict, 'failing', 'another pull request`s later run');
});

test('the review trail: one GraphQL call naming the host and the policy paths it is given, answered in the facade`s shape', () => {
  const sha = 'a'.repeat(40);
  const blob = (text) => ({ object: { text, isTruncated: false } });
  const answer = {
    data: {
      viewer: { login: 'adrian' },
      repository: {
        defaultBranchRef: { name: 'main', target: { pointer: null, config: blob('{"version":1}'), knowledge: { object: { entries: [{ name: '10-x.json', type: 'blob', object: { text: '{}', isTruncated: false } }] } } } },
        pullRequest: {
          url: 'https://github.com/Acme/Notes/pull/7',
          headRefOid: sha,
          headRefName: 'feat/x',
          baseRefName: 'release',
          baseRefOid: 'c'.repeat(40),
          title: 'feat: x',
          body: 'Fixes ENG-1',
          history: { totalCount: 101, nodes: [{ commit: { oid: sha, message: 'feat: x' } }] },
          closingIssuesReferences: { totalCount: 2, nodes: [{ number: 12, repository: { name: 'Notes', owner: { login: 'Acme' } } }, { number: 3, repository: null }] },
          isDraft: false,
          isMergeQueueEnabled: true,
          reviewDecision: 'APPROVED',
          author: { login: 'adrian' },
          baseRef: { name: 'release', target: { pointer: { object: { text: 'cut', isTruncated: true } }, config: blob('{}') } },
          latestReviews: { nodes: [{ author: { login: 'lead' }, state: 'APPROVED' }] },
          commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: { contexts: { totalCount: 2, nodes: [{ __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: null }, { __typename: 'StatusContext', context: 'deploy', state: 'SUCCESS' }] } } } }] },
          files: { totalCount: 2, nodes: [{ path: 'src/a.js', changeType: 'MODIFIED' }] },
          reviews: { totalCount: 1, nodes: [{ author: { login: 'review-bot', __typename: 'Bot' }, authorAssociation: 'NONE', state: 'APPROVED', commit: { oid: sha }, submittedAt: '2026-11-18T10:00:00Z' }] },
          comments: {
            totalCount: 2,
            nodes: [
              { fullDatabaseId: '42', author: { login: 'review-bot', __typename: 'Bot' }, authorAssociation: 'NONE', editor: { login: 'adrian' }, body: 'card', updatedAt: '2026-11-18T10:01:00Z', userContentEdits: { totalCount: 2, nodes: [{ editor: { login: 'review-bot' }, deletedBy: null }, { editor: null, deletedBy: { login: 'adrian' } }] } },
              { fullDatabaseId: '43', author: null, authorAssociation: 'NONE', editor: null, body: 'gone', updatedAt: '2026-11-18T10:02:00Z', userContentEdits: { totalCount: 101, nodes: [] } },
            ],
          },
        },
      },
    },
  };
  const { forge, args } = recorded(() => JSON.stringify(answer));
  const paths = { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' };
  assert.deepEqual(forge.reviewTrail('acme/notes', 7, { paths }), {
    viewer: 'adrian', url: 'https://github.com/Acme/Notes/pull/7', head: sha, headRef: 'feat/x', title: 'feat: x', body: 'Fixes ENG-1', messages: [{ oid: sha, message: 'feat: x' }], messagesComplete: false,
    closingIssues: [{ number: 12, repo: 'acme/notes' }, { number: 3, repo: null }], closingIssuesComplete: true,
    base: 'release', baseOid: 'c'.repeat(40), author: 'adrian', draft: false, mergeQueue: true, reviewDecision: 'APPROVED',
    latestReviews: [{ author: { login: 'lead' }, state: 'APPROVED' }],
    checks: { head: sha, rows: [{ name: 'e2e', state: 'IN_PROGRESS', run: null, workflowId: null, event: null }, { name: 'deploy', state: 'SUCCESS' }], complete: true },
    files: [{ path: 'src/a.js', changeType: 'MODIFIED' }], filesTotal: 2, filesComplete: false,
    reviews: [{ login: 'review-bot', bot: true, association: 'NONE', state: 'APPROVED', commit: sha, at: '2026-11-18T10:00:00Z' }], reviewsComplete: true,
    comments: [
      { id: 42, login: 'review-bot', bot: true, association: 'NONE', body: 'card', at: '2026-11-18T10:01:00Z', editors: ['adrian', 'review-bot', null, 'adrian'], editsComplete: true },
      { id: 43, login: null, bot: false, association: 'NONE', body: 'gone', at: '2026-11-18T10:02:00Z', editors: [], editsComplete: false },
    ],
    commentsComplete: true,
    branches: {
      default: { name: 'main', pointer: null, config: '{"version":1}', knowledge: [{ name: '10-x.json', type: 'blob', text: '{}' }] },
      base: { name: 'release', pointer: false, config: '{}' },
    },
  }, 'the last editor, each edit`s editor, whoever deleted an edit, and a file given only in part as false');
  // The issues GitHub links to close at the merge, a sidebar link among them, with the count that says the list is whole (#448).
  assert.match(args()[0].find((arg) => String(arg).startsWith('query=')), /closingIssuesReferences\(first: 100\) \{ totalCount nodes \{ number repository \{ name owner \{ login \} \} \} \}/u);
  // Whether the base requires a merge queue, which a merge from another project never leaves the merge to; not given, unknown.
  assert.match(args()[0].find((arg) => String(arg).startsWith('query=')), /\bisMergeQueueEnabled\b/u);
  const unknown = { data: { ...answer.data, repository: { ...answer.data.repository, pullRequest: { ...answer.data.repository.pullRequest, isMergeQueueEnabled: undefined } } } };
  assert.equal(recorded(() => JSON.stringify(unknown)).forge.reviewTrail('acme/notes', 7, { paths }).mergeQueue, null);
  const cut = { data: { ...answer.data, repository: { ...answer.data.repository, pullRequest: { ...answer.data.repository.pullRequest, closingIssuesReferences: { totalCount: 101, nodes: [] } } } } };
  assert.equal(recorded(() => JSON.stringify(cut)).forge.reviewTrail('acme/notes', 7, { paths }).closingIssuesComplete, false, 'a list shorter than its count');
  const none = { data: { ...answer.data, repository: { ...answer.data.repository, pullRequest: { ...answer.data.repository.pullRequest, closingIssuesReferences: undefined } } } };
  assert.equal(recorded(() => JSON.stringify(none)).forge.reviewTrail('acme/notes', 7, { paths }).closingIssuesComplete, false, 'no list at all');
  forge.reviewTrail('acme/notes', 7, { host: 'ghe.example.com', paths: { pointer: 'web/.aidrian.json', config: 'web/.aidrian/config.json', knowledge: 'web/.aidrian/knowledge' } });
  const [plain, enterprise] = args();
  assert.deepEqual(plain.slice(0, 2), ['api', 'graphql']);
  assert.deepEqual(plain.slice(-12), ['-f', 'o=acme', '-f', 'r=notes', '-F', 'n=7', '-f', 'pointer=.aidrian.json', '-f', 'config=.aidrian/config.json', '-f', 'knowledge=.aidrian/knowledge']);
  assert.deepEqual(enterprise.slice(0, 4), ['api', 'graphql', '--hostname', 'ghe.example.com']);
  assert.deepEqual(enterprise.slice(-6), ['-f', 'pointer=web/.aidrian.json', '-f', 'config=web/.aidrian/config.json', '-f', 'knowledge=web/.aidrian/knowledge']);
  assert.throws(() => forge.reviewTrail('acme/notes', '7; rm', { paths }), /positive whole number/u, 'no number from text');
  assert.throws(() => forge.reviewTrail('acme', 7, { paths }), /owner\/name/u);
  assert.throws(() => forge.reviewTrail('acme/notes', 7), /needs the paths of the policy files/u, 'the caller names the paths');
  assert.throws(() => recorded(() => '{"data":{"repository":{"pullRequest":null}}}').forge.reviewTrail('acme/notes', 7, { paths }), /no pull request #7/u);
  // A policy file the branch has not is GraphQL's NOT_FOUND on that field, with gh exiting 1: the answer stands.
  const missing = { data: { ...answer.data, repository: { ...answer.data.repository, defaultBranchRef: { name: 'main', target: { pointer: null, config: blob('{}'), knowledge: null } } } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'defaultBranchRef', 'target', 'pointer'] }] };
  const partial = createGithubForge({ cwd: '/repo', run: () => { throw Object.assign(new Error('exit 1'), { stdout: JSON.stringify(missing) }); } });
  assert.equal(partial.reviewTrail('acme/notes', 7, { paths }).branches.default.knowledge, null);
  const other = createGithubForge({ cwd: '/repo', run: () => { throw Object.assign(new Error('exit 1'), { stdout: JSON.stringify({ ...missing, errors: [{ type: 'FORBIDDEN', path: ['repository'] }] }) }); } });
  assert.throws(() => other.reviewTrail('acme/notes', 7, { paths }), /exit 1/u, 'any other error throws');
});

test('compareUrl: a link from two full-hex SHAs on the forge`s own address of the repository, read once, and none from anything else', () => {
  const [a, b] = ['a'.repeat(40), '0123456789abcdef0123456789abcdef01234567'];
  const home = (url) => recorded((args) => (args.includes('repos/o/r') ? JSON.stringify({ html_url: url }) : '{}'));
  const { forge, calls } = home('https://github.com/o/r');
  assert.equal(forge.compareUrl('o/r', a, b), `https://github.com/o/r/compare/${a}...${b}`);
  assert.equal(forge.compareUrl('O/R', b, a), `https://github.com/o/r/compare/${b}...${a}`, 'GitHub`s own spelling of the repository');
  assert.equal(calls.length, 1, 'the repository is read once');
  assert.deepEqual(calls[0].args.slice(0, 2), ['api', 'repos/o/r']);
  const enterprise = home('https://ghe.example.com/o/r');
  assert.equal(enterprise.forge.compareUrl('o/r', a, b), `https://ghe.example.com/o/r/compare/${a}...${b}`, 'a GitHub Enterprise repository links to its own host');
  for (const url of ['http://github.com/o/r', 'https://github.com/o/other', 'https://github.com/o/r?x=1', 'https://github.com:8443/o/r', 'javascript:alert(1)', '']) {
    assert.equal(home(url).forge.compareUrl('o/r', a, b), null, `the forge answered ${url}`);
  }
  const failing = recorded(() => { throw new Error('gh: Not Found (HTTP 404)'); });
  assert.equal(failing.forge.compareUrl('o/r', a, b), null, 'a read that fails gives no link');
  const none = home('https://github.com/o/r');
  for (const [repo, from, to] of [
    ['o/r', a.slice(0, 7), b], ['o/r', a, b.slice(0, 39)], ['o/r', a.toUpperCase(), b], ['o/r', `${a}x`, b], ['o/r', null, b], ['o/r', a, 'HEAD'],
    ['o/r/x', a, b], ['o', a, b], ['-o/r', a, b], ['o/..', a, b], ['o/r?x=1', a, b], ['o/r#7', a, b], [null, a, b],
  ]) assert.equal(none.forge.compareUrl(repo, from, to), null, `${repo} ${from} ${to}`);
  assert.equal(none.calls.length, 0, 'no call for SHAs or a name that fail');
});

// ---- The inline review's writes and reads (lib/review/inline.mjs) ----

const SHA40 = 'a'.repeat(40);
const httpError = (status) => Object.assign(new Error(`Command failed: gh api\ngh: Something (HTTP ${status})`), { stderr: `gh: Something (HTTP ${status})` });

test('postReview: one POST of the review as JSON on stdin, the event always COMMENT, then its inline comments read back', () => {
  const { forge, calls } = recorded((call) => (call.includes('--method') ? '{"id":501}' : '[[{"id":61,"body":"b1","path":"src/a.js","line":3,"extra":1}]]'));
  const answer = forge.postReview('o/r', 7, { commitId: SHA40, body: '<!-- m -->\nbody', comments: [{ path: 'src/a.js', line: 3, side: 'RIGHT', body: 'b1' }], event: 'APPROVE' });
  assert.deepEqual(answer, { refused: false, id: 501, login: null, comments: [{ id: 61, body: 'b1', path: 'src/a.js', line: 3 }] });
  assert.deepEqual(calls.map((call) => call.args), [
    ['api', 'repos/o/r/pulls/7/reviews', '--method', 'POST', '--input', '-'],
    ['api', 'repos/o/r/pulls/7/reviews/501/comments', '--paginate', '--slurp'],
  ]);
  assert.deepEqual(JSON.parse(calls[0].options.input), {
    commit_id: SHA40, body: '<!-- m -->\nbody', event: 'COMMENT', comments: [{ path: 'src/a.js', line: 3, side: 'RIGHT', body: 'b1' }],
  }, 'an event passed in changes nothing: the adapter sets COMMENT, and takes no event');
  assert.ok(!calls[0].args.includes('-F') && !calls[0].args.includes('-f'), 'no field flag carries pull request text');
});

test('postReview: a path and a body that start with @, and a body "true", reach GitHub as literal strings', () => {
  const { forge, calls } = recorded((call) => (call.includes('--method') ? '{"id":5}' : '[]'));
  forge.postReview('o/r', 7, { commitId: SHA40, body: 'true', comments: [{ path: '@etc/passwd', line: 1, side: 'RIGHT', body: '@/etc/hosts' }] });
  const sent = JSON.parse(calls[0].options.input);
  assert.deepEqual([sent.body, sent.comments[0].path, sent.comments[0].body], ['true', '@etc/passwd', '@/etc/hosts']);
  assert.equal(typeof sent.body, 'string');
  // The conversation writes send their body as a raw -f field, which gh never reads as a file or a boolean.
  const plain = recorded(() => '{"id":9}');
  plain.forge.postComment('o/r', 7, '@/etc/passwd');
  plain.forge.editComment('o/r', 9, 'true');
  assert.deepEqual(plain.args(), [
    ['api', 'repos/o/r/issues/7/comments', '--method', 'POST', '-f', 'body=@/etc/passwd'],
    ['api', 'repos/o/r/issues/comments/9', '--method', 'PATCH', '-f', 'body=true'],
  ]);
});

test('postReview: any 4xx answer is a refusal in the result, any other failure throws, and a failed read of its comments keeps the review', () => {
  for (const status of [400, 403, 404, 422]) {
    const { forge } = recorded(() => { throw httpError(status); });
    assert.deepEqual(forge.postReview('o/r', 7, { commitId: SHA40, body: 'b', comments: [] }), { refused: true }, String(status));
  }
  for (const status of [500, 502]) {
    const { forge } = recorded(() => { throw httpError(status); });
    assert.throws(() => forge.postReview('o/r', 7, { commitId: SHA40, body: 'b', comments: [] }), new RegExp(`HTTP ${status}`, 'u'));
  }
  const network = recorded(() => { throw new Error('gh api did not finish in 60 s and was stopped'); });
  assert.throws(() => network.forge.postReview('o/r', 7, { commitId: SHA40, body: 'b', comments: [] }), /did not finish/u);
  const unread = recorded((call) => (call.includes('--method') ? '{"id":8}' : (() => { throw httpError(502); })()));
  assert.deepEqual(unread.forge.postReview('o/r', 7, { commitId: SHA40, body: 'b', comments: [] }), { refused: false, id: 8, login: null, comments: null });
  assert.throws(() => recorded().forge.postReview('o/r', 7, { commitId: 'abc', body: 'b' }), /full SHA/u);
});

test('every write route and every read of one comment is built from a safe positive integer alone', () => {
  const { forge, args } = recorded(() => '{"id":9}');
  for (const bad of ['1/../../x', '12abc', '@1', 1.5, -3, 0, '', null, undefined, Number.MAX_SAFE_INTEGER + 1, '9'.repeat(17)]) {
    assert.throws(() => forge.deleteComment('o/r', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.deleteReviewComment('o/r', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.reviewComment('o/r', 7, bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.comment('o/r', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.editComment('o/r', bad, 'b'), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.postComment('o/r', bad, 'b'), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.postReview('o/r', bad, { commitId: SHA40, body: 'b' }), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.postReview('o/r', 7, { commitId: SHA40, body: 'b', comments: [{ path: 'a', line: bad, body: 'b' }] }), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.replyToReviewComment('o/r', 7, bad, 'b'), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.replyToReviewComment('o/r', bad, 61, 'b'), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.findingThreads('o/r', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.unresolveThread('o/r', 7, bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.resolveThread('o/r', bad, 61), /must be a positive whole number/u, String(bad));
  }
  assert.deepEqual(args(), [], 'no call is made for any of them');
});

test('the two deletes: DELETE of one review comment and of one conversation comment, an empty answer read as null', () => {
  const { forge, args } = recorded(() => '');
  assert.equal(forge.deleteReviewComment('o/r', 61), null);
  assert.equal(forge.deleteComment('o/r', '62'), null);
  assert.deepEqual(args(), [
    ['api', 'repos/o/r/pulls/comments/61', '--method', 'DELETE'],
    ['api', 'repos/o/r/issues/comments/62', '--method', 'DELETE'],
  ]);
  const broken = recorded(() => { throw httpError(403); }).forge;
  assert.throws(() => broken.deleteComment('o/r', 62), /HTTP 403/u, 'a failed delete throws, so the step names it and tries again');
});

// One page of GraphQL review threads: each [id, isResolved, root comment id, more comments], with `next` the cursor; each
// comment's id is its fullDatabaseId, a string, as GitHub answers it.
const threadsPage = (threads, next = null) => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
  pageInfo: { hasNextPage: next !== null, endCursor: next },
  nodes: threads.map(([id, resolved, root, extra = []]) => ({ id, isResolved: resolved, comments: { totalCount: 1 + extra.length, nodes: [
    { fullDatabaseId: String(root), body: `<!-- root ${root} -->`, authorAssociation: 'OWNER', author: { login: 'me' } },
    ...extra.map((each) => ({ fullDatabaseId: String(each), body: 'reply', authorAssociation: 'NONE', author: { login: 'someone' } })),
  ] } })),
} } } } });

test('findingThreads: every review thread of the pull request, read page by page through GraphQL once, in the facade`s comment shape', () => {
  const { forge, calls } = recorded((call) => (call.some((arg) => arg === 'after=c1') ? threadsPage([['T2', true, 62, [63]]]) : threadsPage([['T1', false, 61]], 'c1')));
  assert.deepEqual(forge.findingThreads('o/r', 7), [
    { resolved: false, complete: true, comments: [{ id: 61, body: '<!-- root 61 -->', user: { login: 'me' }, author_association: 'OWNER' }] },
    {
      resolved: true,
      complete: true,
      comments: [
        { id: 62, body: '<!-- root 62 -->', user: { login: 'me' }, author_association: 'OWNER' },
        { id: 63, body: 'reply', user: { login: 'someone' }, author_association: 'NONE' },
      ],
    },
  ]);
  assert.equal(calls.length, 2, 'every page, once');
  const [first, second] = calls.map((call) => call.args);
  assert.deepEqual(first.slice(0, 2), ['api', 'graphql']);
  assert.ok(first.includes('o=o') && first.includes('r=r') && first.includes('n=7'));
  assert.equal(first[first.indexOf('n=7') - 1], '-F', 'only the pull request number, a checked integer, goes as a typed field');
  assert.equal(first[first.indexOf('o=o') - 1], '-f');
  assert.ok(second.includes('after=c1'));
  assert.deepEqual(recorded(() => threadsPage([])).forge.findingThreads('o/r', 7), [], 'a pull request with no thread');
  const long = recorded(() => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'T', isResolved: false, comments: { totalCount: 101, nodes: [{ fullDatabaseId: '5', body: 'x', author: { login: 'me' } }] } }] } } } } }));
  assert.equal(long.forge.findingThreads('o/r', 7)[0].complete, false, 'a thread past the 100 comments read is read only in part');
  assert.throws(() => recorded(() => '{"data":null}').forge.findingThreads('o/r', 7), /no list/u);
  // A page that says more follow and names no cursor, or does not say: part of the list, never the whole one.
  for (const pageInfo of [{ hasNextPage: true, endCursor: null }, {}, undefined]) {
    const cut = JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo, nodes: [] } } } } });
    assert.throws(() => recorded(() => cut).forge.findingThreads('o/r', 7), /only part of the review threads/u, JSON.stringify(pageInfo));
    assert.deepEqual(recorded(() => cut).forge.findingThreads('o/r', 7, { roots: [61] }), [], 'a read for named roots stays as it was');
  }
  assert.throws(() => recorded(() => threadsPage([['T1', false, 61]], 'again')).forge.findingThreads('o/r', 7), /more than 10000 review threads/u, 'a read past the page limit throws');
  // Review comment ids are past 32 bits: the query asks for fullDatabaseId, never the deprecated databaseId.
  const big = 4552514677;
  const wide = recorded(() => threadsPage([['T9', false, big, [big + 1]]]));
  assert.deepEqual(wide.forge.findingThreads('o/r', 7)[0].comments.map((each) => each.id), [big, big + 1]);
  const query = wide.calls[0].args.find((arg) => arg.startsWith('query='));
  assert.ok(query.includes('fullDatabaseId') && !/[{\s]databaseId\b/u.test(query), 'fullDatabaseId alone');
  // An id of any other shape names no comment.
  const odd = (value) => recorded(() => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'T', isResolved: false, comments: { totalCount: 1, nodes: [{ fullDatabaseId: value, body: 'x', author: { login: 'me' } }] } }] } } } } }));
  for (const value of ['5x', '-5', '5.0', '99999999999999999', null, { n: 5 }]) assert.equal(odd(value).forge.findingThreads('o/r', 7)[0].comments[0].id, null, JSON.stringify(value));
  assert.equal(odd(5).forge.findingThreads('o/r', 7)[0].comments[0].id, 5, 'a number answer reads as the same id');
});

test('findingThreads with roots: one read that stops at the page where the last root it looks for is found', () => {
  const pages = { first: threadsPage([['T1', false, 61]], 'c1'), c1: threadsPage([['T2', true, 62]], 'c2'), c2: threadsPage([['T3', false, 63]]) };
  const answer = (call) => pages[call.find((arg) => arg.startsWith('after='))?.slice(6) ?? 'first'];
  const found = recorded(answer);
  assert.deepEqual(found.forge.findingThreads('o/r', 7, { roots: [62, 61] }).map((thread) => thread.comments[0].id), [61, 62]);
  assert.equal(found.calls.length, 2, 'no page after the one that holds the last root');
  const missing = recorded(answer);
  assert.equal(missing.forge.findingThreads('o/r', 7, { roots: [99] }).length, 3, 'a root no thread starts at reads every page');
  assert.equal(missing.calls.length, 3);
  const all = recorded(answer);
  assert.equal(all.forge.findingThreads('o/r', 7).length, 3, 'with no roots, every page');
  assert.throws(() => recorded(answer).forge.findingThreads('o/r', 7, { roots: [61, 'x'] }), /must be a positive whole number/u);
});

test('unresolveThread: the thread found by its root comment`s id, then one unresolveReviewThread mutation; no node id reaches the caller', () => {
  const unresolved = '{"data":{"unresolveReviewThread":{"thread":{"isResolved":false}}}}';
  const { forge, calls } = recorded((call) => (call.some((arg) => arg.startsWith('query=mutation')) ? unresolved : threadsPage([['PRRT_kw1', true, 61]])));
  assert.deepEqual(forge.unresolveThread('o/r', 7, 61), { resolved: false });
  const mutation = calls[1].args;
  assert.deepEqual(mutation.slice(0, 2), ['api', 'graphql']);
  assert.match(mutation[3], /^query=mutation\(\$id:ID!\)\{unresolveReviewThread\(input:\{threadId:\$id\}\)/u);
  assert.deepEqual(mutation.slice(4), ['-f', 'id=PRRT_kw1']);
  const open = recorded(() => threadsPage([['PRRT_kw1', false, 61]]));
  assert.deepEqual(open.forge.unresolveThread('o/r', 7, 61), { resolved: false });
  assert.equal(open.calls.length, 1, 'a thread already open needs no mutation');
  assert.throws(() => recorded(() => threadsPage([])).forge.unresolveThread('o/r', 7, 61), /no review thread/u);
  const refused = recorded((call) => (call.some((arg) => arg.startsWith('query=mutation')) ? '{"data":{"unresolveReviewThread":null}}' : threadsPage([['PRRT_kw1', true, 61]])));
  assert.throws(() => refused.forge.unresolveThread('o/r', 7, 61), /did not unresolve/u, 'an answer that is not an open thread throws, so the step tries again');
  const odd = recorded(() => threadsPage([['bad id; x', true, 61]]));
  assert.throws(() => odd.forge.unresolveThread('o/r', 7, 61), /no id/u);
  assert.equal(odd.calls.length, 1, 'a node id of another shape is never sent back');
});

test('replyToReviewComment: one POST to the comment`s replies, its body a raw -f field that starts with @ or reads true', () => {
  const { forge, args } = recorded(() => '{"id":88,"body":"b"}');
  assert.deepEqual(forge.replyToReviewComment('o/r', 7, 61, '@/etc/passwd'), { id: 88, body: 'b' });
  forge.replyToReviewComment('o/r', '7', '61', 'true');
  assert.deepEqual(args(), [
    ['api', 'repos/o/r/pulls/7/comments/61/replies', '--method', 'POST', '-f', 'body=@/etc/passwd'],
    ['api', 'repos/o/r/pulls/7/comments/61/replies', '--method', 'POST', '-f', 'body=true'],
  ]);
  assert.ok(!args().flat().includes('-F'), 'no typed field carries the body');
});

test('resolveThread: the thread found by its root comment`s id, then one resolveReviewThread mutation; no node id reaches the caller', () => {
  const { forge, calls } = recorded((call) => (call.some((arg) => arg.startsWith('query=mutation')) ? '{"data":{"resolveReviewThread":{"thread":{"isResolved":true}}}}' : threadsPage([['PRRT_kw1', false, 61]])));
  assert.deepEqual(forge.resolveThread('o/r', 7, 61), { resolved: true });
  const mutation = calls[1].args;
  assert.deepEqual(mutation.slice(0, 2), ['api', 'graphql']);
  assert.match(mutation[3], /^query=mutation\(\$id:ID!\)\{resolveReviewThread\(input:\{threadId:\$id\}\)/u);
  assert.deepEqual(mutation.slice(4), ['-f', 'id=PRRT_kw1']);
  const done = recorded(() => threadsPage([['PRRT_kw1', true, 61]]));
  assert.deepEqual(done.forge.resolveThread('o/r', 7, 61), { resolved: true });
  assert.equal(done.calls.length, 1, 'a thread already resolved needs no mutation');
  assert.throws(() => recorded(() => threadsPage([])).forge.resolveThread('o/r', 7, 61), /no review thread/u);
  const refused = recorded((call) => (call.some((arg) => arg.startsWith('query=mutation')) ? '{"data":{"resolveReviewThread":null}}' : threadsPage([['PRRT_kw1', false, 61]])));
  assert.throws(() => refused.forge.resolveThread('o/r', 7, 61), /did not resolve/u, 'an answer that is not a resolved thread throws, so the step tries again');
  // With `only`, the thread read just now must hold no other comment: one that landed since the caller's read keeps it open.
  const others = recorded(() => threadsPage([['PRRT_kw1', false, 61, [62, 63]]]));
  assert.deepEqual(others.forge.resolveThread('o/r', 7, 61, { only: [61, 62] }), { resolved: false, others: true });
  assert.equal(others.calls.length, 1, 'no mutation is sent');
  const alone = recorded((call) => (call.some((arg) => arg.startsWith('query=mutation')) ? '{"data":{"resolveReviewThread":{"thread":{"isResolved":true}}}}' : threadsPage([['PRRT_kw1', false, 61, [62]]])));
  assert.deepEqual(alone.forge.resolveThread('o/r', 7, 61, { only: [61, 62] }), { resolved: true });
  assert.equal(alone.calls.length, 2, 'a thread of the allowed comments alone is resolved');
  const partial = recorded(() => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'PRRT_kw1', isResolved: false, comments: { totalCount: 101, nodes: [{ fullDatabaseId: '61', body: 'x', author: { login: 'me' } }] } }] } } } } }));
  assert.deepEqual(partial.forge.resolveThread('o/r', 7, 61, { only: [61] }), { resolved: false, others: true }, 'a thread read only in part is not resolved');
  assert.equal(partial.calls.length, 1);
  for (const bad of ['1/../x', -1, 1.5, '@2']) assert.throws(() => recorded().forge.resolveThread('o/r', 7, 61, { only: [61, bad] }), /must be a positive whole number/u, String(bad));
  const odd = recorded(() => threadsPage([['bad id; x', false, 61]]));
  assert.throws(() => odd.forge.resolveThread('o/r', 7, 61), /no id/u);
  assert.equal(odd.calls.length, 1, 'a node id of another shape is never sent back');
});

test('reviewComment and comment with the pull request named: each held to that pull request, and comment without it answers as before', () => {
  const { forge, args } = recorded((call) => ({
    'repos/o/r/pulls/comments/1': '{"id":1,"pull_request_url":"https://api.github.com/repos/o/r/pulls/7"}',
    'repos/o/r/pulls/comments/2': '{"id":2,"pull_request_url":"https://api.github.com/repos/o/r/pulls/8"}',
    'repos/o/r/issues/comments/3': '{"id":3,"issue_url":"https://api.github.com/repos/o/r/issues/7"}',
    'repos/o/r/issues/comments/4': '{"id":4,"issue_url":"https://api.github.com/repos/o/other/issues/7"}',
  })[call[1]] ?? (() => { throw httpError(404); })());
  assert.equal(forge.reviewComment('o/r', 7, 1).id, 1);
  assert.equal(forge.reviewComment('o/r', 7, 2), null, 'a review comment of another pull request');
  assert.equal(forge.reviewComment('o/r', 7, 5), null, 'GitHub finds no such comment');
  assert.equal(forge.comment('o/r', 3, { pr: 7 }).id, 3);
  assert.equal(forge.comment('o/r', 4, { pr: 7 }), null, 'a comment of another repository');
  assert.equal(forge.comment('o/r', 5, { pr: 7 }), null, 'GitHub finds no such comment');
  assert.equal(forge.comment('o/r', 4).id, 4, 'without the option, the comment as GitHub answers it');
  assert.throws(() => forge.comment('o/r', 5), /HTTP 404/u, 'and a 404 throws, as before');
  assert.deepEqual(args().map((call) => call[1]), ['repos/o/r/pulls/comments/1', 'repos/o/r/pulls/comments/2', 'repos/o/r/pulls/comments/5', 'repos/o/r/issues/comments/3', 'repos/o/r/issues/comments/4', 'repos/o/r/issues/comments/5', 'repos/o/r/issues/comments/4', 'repos/o/r/issues/comments/5']);
  const broken = recorded(() => { throw httpError(502); }).forge;
  assert.throws(() => broken.reviewComment('o/r', 7, 1), /HTTP 502/u);
  assert.throws(() => broken.comment('o/r', 1, { pr: 7 }), /HTTP 502/u);
});

test('issue: one issue in the forge-neutral shape, a pull request marked as one, null when GitHub does not find it', () => {
  const { forge, args } = recorded((call) => ({
    'repos/o/r/issues/9': '{"number":9,"state":"open","title":"Follow-up","body":"From #5","html_url":"https://github.com/o/r/issues/9","created_at":"2026-11-03T14:20:00Z","user":{"login":"x"},"labels":[{"name":"aidrian-substitute"},{"name":"bug"}]}',
    'repos/o/r/issues/5': '{"number":5,"state":"closed","title":"A pull request","body":null,"html_url":"https://github.com/o/r/pull/5","pull_request":{"url":"u"}}',
  })[call[1]] ?? (() => { throw httpError(404); })());
  assert.deepEqual(forge.issue('o/r', 9), { number: 9, state: 'open', title: 'Follow-up', body: 'From #5', url: 'https://github.com/o/r/issues/9', change: false, created: '2026-11-03T14:20:00Z', labels: ['aidrian-substitute', 'bug'] });
  assert.deepEqual(forge.issue('o/r', '5'), { number: 5, state: 'closed', title: 'A pull request', body: '', url: 'https://github.com/o/r/pull/5', change: true, created: null, labels: [] });
  assert.equal(forge.issue('o/r', 7), null, 'GitHub finds no such issue');
  assert.deepEqual(args().map((call) => call[1]), ['repos/o/r/issues/9', 'repos/o/r/issues/5', 'repos/o/r/issues/7']);
  for (const bad of ['1/../x', -1, 0, '@2']) assert.throws(() => forge.issue('o/r', bad), /an issue number must be a positive whole number/u, String(bad));
  assert.throws(() => recorded(() => { throw httpError(502); }).forge.issue('o/r', 9), /HTTP 502/u, 'any other failure throws');
});

test('addLabels: one POST of the labels as a JSON body on the issue route, on the host given; a failure throws', () => {
  const { calls } = (() => {
    const made = recorded(() => '[{"name":"aidrian-substitute"}]');
    made.forge.addLabels('o/r', 7, ['aidrian-substitute'], { host: 'ghe.acme.io' });
    return made;
  })();
  const [{ args, options }] = calls;
  assert.deepEqual(args, ['api', '--hostname', 'ghe.acme.io', 'repos/o/r/issues/7/labels', '--method', 'POST', '--input', '-']);
  assert.deepEqual(JSON.parse(options.input), { labels: ['aidrian-substitute'] });
  assert.throws(() => recorded(() => { throw httpError(403); }).forge.addLabels('o/r', 7, ['x']), /HTTP 403/u);
  assert.throws(() => recorded().forge.addLabels('o/r', '1/../x', ['x']), /an issue number must be a positive whole number/u);
});

test('changeEvidence withBody: the item`s kind and its text, so a sign-off can refuse an engine post', () => {
  const { forge } = recorded((call) => ({
    'repos/o/r/issues/comments/11': '{"issue_url":"https://api.github.com/repos/o/r/issues/7","body":"<!-- aidrian-review-summary -->"}',
    'repos/o/r/pulls/7/reviews/21': '{"id":21,"body":"looks right"}',
    'repos/o/r/pulls/comments/31': '{"pull_request_url":"https://api.github.com/repos/o/r/pulls/7"}',
  })[call[1]] ?? (() => { throw httpError(404); })());
  const pr = 'https://github.com/o/r/pull/7';
  assert.deepEqual(forge.changeEvidence('o/r', 7, `${pr}#issuecomment-11`, { withBody: true }), { kind: 'comment', body: '<!-- aidrian-review-summary -->' });
  assert.deepEqual(forge.changeEvidence('o/r', 7, `${pr}#pullrequestreview-21`, { withBody: true }), { kind: 'review', body: 'looks right' });
  assert.deepEqual(forge.changeEvidence('o/r', 7, `${pr}#discussion_r31`, { withBody: true }), { kind: 'review_comment', body: '' });
  assert.equal(forge.changeEvidence('o/r', 7, `${pr}#discussion_r32`, { withBody: true }), null);
  assert.equal(forge.changeEvidence('o/r', 7, `${pr}#issuecomment-11`), 'comment', 'without it, the kind alone, as before');
});

test('runGh hands a request body to a real gh child on its stdin, and gives a call with none no stdin', (t) => {
  // A fake gh on PATH that logs what it reads on stdin, one line a call: execFileSync drops `input` unless stdin is a
  // pipe. It answers a call that sends a body with a review id, and any other call with an empty list.
  const bin = mkdtempSync(path.join(tmpdir(), 'aidrian-fake-gh-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = path.join(bin, 'stdin.log');
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$(cat)" >> '${log}'\ncase "$*" in *--input*) printf '{"id":5}' ;; *) printf '[]' ;; esac\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  const read = () => readFileSync(log, 'utf8').split('\n').slice(0, -1);
  assert.equal(runGh(['api', 'x', '--input', '-'], { input: '{"a":1}' }), '{"id":5}');
  runGh(['api', 'x']);
  assert.deepEqual(read(), ['{"a":1}', ''], 'the body reaches gh, and a call with no input reads an empty stdin');
  // The adapter's postReview through the same real child: the whole request arrives, its text as written.
  const forge = createGithubForge({ cwd: bin });
  const sha = 'a'.repeat(40);
  assert.deepEqual(forge.postReview('o/r', 7, { commitId: sha, body: '@/etc/passwd', comments: [{ path: '@a.js', line: 2, side: 'RIGHT', body: 'true' }] }), { refused: false, id: 5, login: null, comments: [] });
  assert.deepEqual(JSON.parse(read()[2]), { commit_id: sha, body: '@/etc/passwd', event: 'COMMENT', comments: [{ path: '@a.js', line: 2, side: 'RIGHT', body: 'true' }] });
});

// The hosts a confined project session's sandbox may reach (lib/hosts/claude-code-sandbox.mjs): git over HTTPS to the
// host, and gh's API host for github.com; an Enterprise host serves its API under its own name.
test('the forge\'s network hosts are the host and, for github.com, its API host', () => {
  assert.deepEqual(domains('github.com'), ['github.com', 'api.github.com']);
  assert.deepEqual(domains('GitHub.com'), ['github.com', 'api.github.com']);
  assert.deepEqual(domains('ghe.example.com'), ['ghe.example.com']);
  assert.deepEqual(facade.forgeDomains({ host: 'github.com', owner: 'o', name: 'r' }), ['github.com', 'api.github.com']);
});

// changesState's batched read. test/fixtures/forges/github/changes-state.json records one answer GitHub gave to it,
// read-only, against public repositories, on 2026-11-18, with the query that ranks by viewerDidAuthor and
// authorAssociation and reads no root field: gh exited 1 on it, since one alias did not resolve. It was recorded before
// the query asked for pageInfo, so its pages hold none and read as whole. It also predates bodyText and
// closingIssuesReferences, so its rows give `closes: []`; the closes tests replay hand-built nodes for those two fields,
// which a read-only call on github.com answered on 2026-11-19.
const RECORDED = JSON.parse(readFileSync(new URL('./fixtures/forges/github/changes-state.json', import.meta.url), 'utf8'));
const replay = (answer, status = 0) => recorded(() => {
  if (status === 0) return JSON.stringify(answer);
  throw Object.assign(new Error(`gh exited ${status}`), { status, stdout: JSON.stringify(answer) });
});
const bodyOf = (call) => JSON.parse(call.options.input);
const branchRef = (repoPath, branch) => ({ host: 'github.com', path: repoPath, number: null, branch });
const numberRef = (repoPath, number) => ({ host: 'github.com', path: repoPath, number, branch: null });

test('changesState sends one query operation, its aliases from indexes, every value a variable in the body on stdin', () => {
  const run = (refs) => {
    const { forge, calls } = recorded(() => '{"data":{}}');
    forge.changesState(refs);
    assert.equal(calls.length, 1);
    return calls[0];
  };
  // x"){viewer{login}} passes isRefName, so changeRef keeps it: GraphQL syntax and a root field's name, sent as a value.
  assert.ok(isRefName('x"){viewer{login}}'), 'the hostile branch is a valid ref name');
  const hostile = run([branchRef('acme/notes', '@/etc/hosts'), branchRef('acme/notes', '{owner}'), branchRef('acme/notes', 'x") { viewer { login } }'), branchRef('acme/notes', 'x"){viewer{login}}'), numberRef('acme/notes', 7)]);
  const plain = run([branchRef('acme/notes', 'feat/a'), branchRef('acme/notes', 'feat/b'), branchRef('acme/notes', 'feat/c'), numberRef('acme/notes', 9)]);
  assert.deepEqual(hostile.args, ['api', 'graphql', '--hostname', 'github.com', '--input', '-'], 'no -F, no -f, and no value in argv');
  const { query, variables } = bodyOf(hostile);
  assert.equal(query, bodyOf(plain).query, 'the query text is the same whatever the values');
  assert.match(query, /^query changes\(/u);
  assert.doesNotMatch(query, /mutation|@\/etc|\{owner\}|x"\)/u);
  // The closing references and the body text are read in the same operation: one `query changes(`, no other operation.
  assert.equal(query.match(/\bquery\b/gu).length, 1, 'one operation');
  assert.equal(query.match(/query changes\(/gu).length, 1);
  assert.match(query, /\bbodyText\b/u);
  assert.match(query, /\bclosingIssuesReferences\(first: 10\) \{ nodes \{ number repository \{ name owner \{ login \} \} \} \}/u);
  // The ranking's fields, read on each pull request, and no root field: a non-null root one a token cannot resolve, such
  // as an app installation token's viewer, would null the whole answer.
  assert.match(query, /\bviewerDidAuthor\b/u);
  assert.match(query, /\bauthorAssociation\b/u);
  assert.doesNotMatch(query, /\bviewer\s*\{/u, 'no root viewer read');
  assert.equal(query.match(/viewer/gu).length, 1, 'viewer appears once, as viewerDidAuthor, never from a value');
  assert.deepEqual(variables, {
    o0: 'acme', n0: 'notes', b0: '@/etc/hosts', o1: 'acme', n1: 'notes', b1: '{owner}', o2: 'acme', n2: 'notes', b2: 'x"){viewer{login}}', o3: 'acme', n3: 'notes', p3: 7,
  }, 'the ref that fails the ref-name check is dropped; the one that passes it reaches the variables as its own b-index');
  assert.deepEqual(Object.keys(hostile.options).sort(), ['cwd', 'input'], 'no environment of its own');
  const many = run(Array.from({ length: 30 }, (_, i) => numberRef('acme/notes', i + 1)));
  assert.equal(Object.keys(bodyOf(many).variables).filter((name) => name.startsWith('p')).length, MAX_CHANGE_REFS, 'at most 25 refs, the first ones');
  assert.equal(bodyOf(many).variables.p24, 25);
});

test('changesState asks nothing for refs that fail changeRef, and answers null for each', () => {
  const { forge, calls } = recorded();
  const bad = [branchRef('-acme/notes', 'x'), numberRef('acme/notes', 0), { host: 'gitlab.com', path: 'acme/notes', number: 1, branch: null }, { host: 'ghe.example.test', path: 'a/b', number: 1, branch: null }, null];
  assert.deepEqual(forge.changesState(bad), [null, null, null, null, null]);
  assert.deepEqual(forge.changesState([]), []);
  assert.deepEqual(calls, []);
});

test('changesState on recorded answers: a branch pushed to a fork resolves to its pull request on the parent, the newest of them', () => {
  const [fork] = replay(RECORDED.answer, RECORDED.status).forge.changesState(RECORDED.refs);
  assert.deepEqual(RECORDED.refs[0], branchRef('leonxljx/cli', 'fix/11247-pr-create-json'));
  assert.equal(RECORDED.answer.data.r0.parent.pullRequests.nodes.length, 5, 'the branch has five pull requests on the parent');
  assert.equal(RECORDED.answer.data.r0.parent.pullRequests.pageInfo, undefined, 'recorded before the query asked for pageInfo: a page with none is whole');
  assert.deepEqual([fork.repo, fork.number, fork.url], ['cli/cli', 15035, 'https://github.com/cli/cli/pull/15035']);
});

test('changesState on recorded answers: a newer pull request from a fork with a branch of the same name does not resolve the row', () => {
  const rows = replay(RECORDED.answer, RECORDED.status).forge.changesState(RECORDED.refs);
  const nodes = RECORDED.answer.data.r1.pullRequests.nodes;
  assert.notEqual(nodes[0].headRepository.owner.login, 'nodejs', 'the newest pull request on that branch name comes from a fork');
  assert.ok(Date.parse(nodes[0].createdAt) > Date.parse(nodes[1].createdAt));
  assert.deepEqual(nodes.map((node) => [node.viewerDidAuthor, node.authorAssociation]), [[false, 'NONE'], ...Array(4).fill([false, 'COLLABORATOR'])],
    'GitHub answers the ranking`s fields: the fork`s author an outsider, the repository`s own a collaborator');
  assert.deepEqual([rows[1].repo, rows[1].number], ['nodejs/node', nodes[1].number], 'the newest whose head is the row`s own repository');
});

test('changesState on recorded answers: a branch with none gives no row, a number its own, and a repository that does not resolve none', () => {
  const { forge, calls } = replay(RECORDED.answer, RECORDED.status);
  const rows = forge.changesState(RECORDED.refs);
  assert.equal(calls.length, 1);
  assert.equal(rows[2], null, 'a branch with no pull request');
  assert.deepEqual([rows[3].repo, rows[3].number], ['cli/cli', 15035]);
  assert.equal(rows[4], null, 'a null alias gives no row; the others still come');
  assert.ok(RECORDED.answer.errors.length > 0 && RECORDED.status !== 0, 'gh exited non-zero on an answer that holds errors');
  for (const each of rows.filter(Boolean)) {
    assert.deepEqual(Object.keys(each), ['forge', 'host', 'repo', 'number', 'title', 'url', 'isDraft', 'state', 'mergeable', 'reviewDecision', 'unresolvedThreads', 'checks', 'head', 'headBranch', 'headRepo', 'closes']);
    assert.deepEqual([each.closes, each.head], [[], null], 'the recorded answer predates bodyText, closingIssuesReferences, and headRefOid');
    assert.ok(!JSON.stringify(each).includes('Could not resolve'), 'no error text');
  }
});

// The head commit GitHub answers for PR_NODE: a GitObjectID, 40 hex.
const PR_HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PR_NODE = {
  number: 7, title: 'Add notes', url: 'https://github.com/acme/notes/pull/7', isDraft: true, state: 'OPEN', mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED',
  createdAt: '2026-11-18T00:00:00Z', headRefName: 'feat/x', headRefOid: PR_HEAD, headRepository: { name: 'notes', owner: { login: 'acme' } }, repository: { name: 'notes', owner: { login: 'acme' } },
  reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }, { isResolved: false }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [], statusContextCountsByState: [] } } } }] },
};
const one = (node) => replay({ data: { r0: { pullRequest: node } } }).forge.changesState([numberRef('acme/notes', 7)])[0];

test('changesState: a branch with two pull requests resolves to the newer, by its time and not its place in the answer', () => {
  const node = (number, createdAt, owner = 'acme') => ({ ...PR_NODE, number, createdAt, url: `https://github.com/acme/notes/pull/${number}`, headRepository: { name: 'notes', owner: { login: owner } } });
  const answer = { data: { r0: { pullRequests: { nodes: [node(4, '2026-11-01T00:00:00Z'), node(9, '2026-11-17T00:00:00Z'), node(12, '2026-11-18T00:00:00Z', 'someone')] }, parent: null } } };
  const [row] = replay(answer).forge.changesState([branchRef('acme/notes', 'feat/x')]);
  assert.equal(row.number, 9);
});

test('changesState: a branch resolves to the token user`s own pull request, then a member`s, then an open one, then the newest', () => {
  const node = (number, createdAt, { mine = false, state = 'OPEN', ...given } = {}) => ({
    ...PR_NODE, number, createdAt, state, viewerDidAuthor: mine, authorAssociation: Object.hasOwn(given, 'association') ? given.association : 'COLLABORATOR', url: `https://github.com/acme/notes/pull/${number}`,
  });
  const resolve = (nodes) => replay({ data: { r0: { pullRequests: { nodes }, parent: null } } }).forge.changesState([branchRef('acme/notes', 'feat/x')])[0].number;
  const outsider = node(9, '2026-11-17T00:00:00Z', { association: 'NONE' });
  const collaborator = node(4, '2026-11-01T00:00:00Z', { state: 'MERGED' });
  assert.equal(resolve([outsider, collaborator]), 4, 'an outside author`s newer open pull request loses to a collaborator`s merged one');
  const mine = node(2, '2026-10-01T00:00:00Z', { mine: true, association: 'CONTRIBUTOR', state: 'CLOSED' });
  assert.equal(resolve([outsider, collaborator, mine]), 2, 'the token user`s own beats both: closed, older, and an outsider by association');
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.equal(resolve([outsider, node(4, '2026-11-01T00:00:00Z', { association, state: 'CLOSED' })]), 4, `${association} is trusted`);
  }
  for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', 'NONE', 'owner', 'MAINTAINER', 'has', undefined, null]) {
    assert.equal(resolve([node(4, '2026-11-01T00:00:00Z', { association, state: 'MERGED' }), outsider]), 9, `${association} is untrusted: the open one wins`);
  }
  assert.equal(resolve([node(4, '2026-11-01T00:00:00Z', { mine: 'true' }), node(9, '2026-11-17T00:00:00Z')]), 9, 'only viewerDidAuthor true counts as the token user`s');
  assert.equal(resolve([node(4, '2026-11-01T00:00:00Z'), node(9, '2026-11-17T00:00:00Z', { state: 'MERGED' })]), 4, 'an open one beats a newer merged one');
  assert.equal(resolve([node(4, '2026-11-01T00:00:00Z', { state: 'CLOSED' }), node(9, '2026-11-17T00:00:00Z', { state: 'MERGED' })]), 9, 'then the newest');
  const noViewer = replay({ data: { viewer: null, r0: { pullRequests: { nodes: [collaborator] }, parent: null } } });
  assert.equal(noViewer.forge.changesState([branchRef('acme/notes', 'feat/x')])[0].number, 4, 'no root viewer is read, so an answer without one still resolves');
});

test('changesState: on a page with more a branch resolves only to the top class its rank asks for, since a better one may lie past it', () => {
  const node = (number, { mine = false, state = 'CLOSED', owner = 'acme' } = {}) => ({
    ...PR_NODE, number, createdAt: `2026-11-${10 + number}T00:00:00Z`, state, viewerDidAuthor: mine, authorAssociation: 'COLLABORATOR',
    url: `https://github.com/acme/notes/pull/${number}`, headRepository: { name: 'notes', owner: { login: owner } },
  });
  const forks = [1, 2, 3, 4].map((number) => node(number, { state: 'OPEN', owner: `fork${number}` }));
  const resolve = (nodes, rank, more = true) => replay({ data: { r0: { pullRequests: { nodes, pageInfo: { hasNextPage: more } }, parent: null } } })
    .forge.changesState([{ ...branchRef('acme/notes', 'feat/x'), rank }])[0]?.number ?? null;
  assert.equal(resolve([node(9), ...forks], 'open'), null, 'a touched branch: its only closed one on a page with more');
  assert.equal(resolve([node(9), ...forks], 'open', false), 9, 'exactly five, and GitHub says no more: the page is whole');
  assert.equal(resolve([node(9), ...forks.slice(1)], 'open', false), 9, 'the same with room left on the page');
  assert.equal(resolve([node(9, { state: 'OPEN' }), ...forks], 'open'), 9, 'an open one is the top class');
  assert.equal(resolve([node(9, { mine: true, state: 'MERGED' }), ...forks], 'own'), null, 'a pushed branch: the user`s merged one on a page with more');
  assert.equal(resolve([node(9, { mine: true, state: 'MERGED' }), ...forks], 'own', false), 9, 'the same on a whole page of exactly five');
  assert.equal(resolve([node(9, { mine: true, state: 'OPEN' }), ...forks], 'own'), 9, 'the user`s own open one is the top class');
  const parentMore = replay({ data: { r0: { pullRequests: { nodes: [node(9)], pageInfo: { hasNextPage: false } }, parent: { pullRequests: { nodes: forks, pageInfo: { hasNextPage: true } } } } } });
  assert.equal(parentMore.forge.changesState([{ ...branchRef('acme/notes', 'feat/x'), rank: 'open' }])[0], null, 'either page with more fails closed');
});

test('changesState asks GitHub whether each branch page has more', () => {
  const { forge, calls } = recorded(() => '{"data":{}}');
  forge.changesState([branchRef('acme/notes', 'feat/x')]);
  const { query } = bodyOf(calls[0]);
  assert.equal(query.match(/pullRequests\(headRefName: \$b0, first: 5, [^)]*\) \{ nodes \{ \.\.\.change(?: bodyText)? \} pageInfo \{ hasNextPage \} \}/gu)?.length, 2, 'the repository`s page and its parent`s');
});

test('changesState reads the body text of MAX_BODY_NODES pull requests at most, the newest refs first, so the answer is bounded before gh returns it', () => {
  // The aliases whose pull requests carry bodyText, and how many pull requests that asks for: 1 a number, 5 a page.
  const read = (refs) => {
    const { forge, calls } = recorded(() => '{"data":{}}');
    forge.changesState(refs);
    const [operation, fragment] = bodyOf(calls[0]).query.split('\n');
    assert.doesNotMatch(fragment, /bodyText/u, 'the shared fragment reads no body');
    const aliases = operation.split(/ (?=r\d+: repository\()/u).slice(1);
    const bodied = aliases.filter((alias) => alias.includes('bodyText'));
    return { bodied: bodied.map((alias) => alias.match(/^r\d+/u)[0]), nodes: bodied.reduce((sum, alias) => sum + (alias.match(/\.\.\.change bodyText \} pageInfo/gu)?.length ?? 0) * 5 + (alias.includes('pullRequest(number:') ? 1 : 0), 0) };
  };
  const branches = read(Array.from({ length: MAX_CHANGE_REFS }, (_, i) => branchRef('acme/notes', `feat/${i}`)));
  assert.deepEqual(branches, { bodied: ['r0', 'r1', 'r2'], nodes: 30 }, '25 branches: the first 3 read bodies, not all 250 pull requests');
  const numbers = read(Array.from({ length: MAX_CHANGE_REFS }, (_, i) => numberRef('acme/notes', i + 1)));
  assert.deepEqual(numbers.bodied.length, MAX_CHANGE_REFS, 'every one of 25 numbers reads its body');
  const mixed = read([numberRef('acme/notes', 1), branchRef('acme/notes', 'a'), branchRef('acme/notes', 'b'), branchRef('acme/notes', 'c'), numberRef('acme/notes', 2)]);
  assert.deepEqual(mixed, { bodied: ['r0', 'r1', 'r2', 'r4'], nodes: 22 }, 'a branch past the budget reads none; a later number that still fits reads its own');
  // GitHub caps a body at MAX_BODY characters, and JSON writes one character in 6 bytes at most (\u001b), so the bodies
  // of one answer stay far under gh's stdout ceiling, with room for the rest of each pull request.
  assert.equal(MAX_BODY_NODES, 30);
  assert.ok(MAX_BODY_NODES * MAX_BODY * 6 < GH_MAX_BUFFER_BYTES / 4, 'the bodies of one answer take under a quarter of the ceiling');
});

test('a pull request number past GraphQL`s Int is refused before any call: the batch still resolves the others, and no read sends it', () => {
  const past = 2 ** 31;
  const { forge, calls } = replay({ data: { r0: { pullRequest: PR_NODE } } });
  assert.equal(forge.changeRef(numberRef('acme/notes', past)), null);
  assert.equal(forge.changeRef(numberRef('acme/notes', past - 1)).number, past - 1, 'the largest Int is a ref');
  const rows = forge.changesState([numberRef('acme/notes', past), numberRef('acme/notes', 7)]);
  assert.deepEqual(rows.map((row) => row?.number ?? null), [null, 7], 'the bad number answers null and the other still resolves');
  assert.equal(calls.length, 1);
  assert.deepEqual(bodyOf(calls[0]).variables, { o0: 'acme', n0: 'notes', p0: 7 }, 'no variable holds the bad number');
  assert.ok(!calls[0].options.input.includes(String(past)));
  const reads = [() => forge.reviewsWithComments('acme/notes', past), () => forge.reviewThreads('acme/notes', past), () => forge.changeEdits('acme/notes', past), () => forge.findingThreads('acme/notes', past)];
  for (const read of reads) assert.throws(read, /GraphQL/u);
  assert.equal(calls.length, 1, 'no GraphQL read starts with it');
  forge.comment('acme/notes', 2 ** 40);
  assert.ok(calls.at(-1).args.includes('repos/acme/notes/issues/comments/1099511627776'), 'a REST id stays unbounded');
});

test('changesState: every row carries the adapter`s id, from the one constant that names it', () => {
  const { forge } = replay({ data: { r0: { pullRequest: PR_NODE } } });
  assert.equal(forge.changesState([numberRef('acme/notes', 7)])[0].forge, forge.id);
  const source = readFileSync(new URL('../plugins/aidrian/lib/forges/github.mjs', import.meta.url), 'utf8');
  assert.equal(source.match(/'github'/gu).length, 1, 'the id is written once');
});

test('changesState fills the forge-neutral row: its values, and every check counted from the rollup`s counts by state', () => {
  const rollup = {
    checkRunCountsByState: [{ state: 'SUCCESS', count: 120 }, { state: 'FAILURE', count: 3 }, { state: 'TIMED_OUT', count: 1 }, { state: 'IN_PROGRESS', count: 10 },
      { state: 'QUEUED', count: 4 }, { state: 'SKIPPED', count: 5 }, { state: 'NEUTRAL', count: 2 }, { state: 'STALE', count: 1 }, { state: '\u001b]52;c;x\u0007', count: 1 }, { state: 'SUCCESS', count: -3 }],
    statusContextCountsByState: [{ state: 'SUCCESS', count: 1 }, { state: 'ERROR', count: 1 }, { state: 'PENDING', count: 1 }, { state: 'EXPECTED', count: 1 }],
  };
  const row = one({ ...PR_NODE, repository: { name: 'notes', owner: { login: 'Acme' } }, url: 'https://github.com/Acme/notes/pull/7', commits: { nodes: [{ commit: { statusCheckRollup: { contexts: rollup } } }] } });
  assert.deepEqual(row, {
    forge: 'github', host: 'github.com', repo: 'acme/notes', number: 7, title: 'Add notes', url: 'https://github.com/Acme/notes/pull/7', isDraft: true,
    state: 'open', mergeable: false, reviewDecision: 'changes_requested', unresolvedThreads: 2, checks: { passed: 121, failed: 5, pending: 18, skipped: 7 }, head: PR_HEAD,
    headBranch: 'feat/x', headRepo: 'acme/notes', closes: [],
  });
  assert.equal(Object.values(row.checks).reduce((sum, n) => sum + n, 0), 151, 'a pull request with more than 100 checks is counted whole');
  const states = [['MERGED', 'MERGEABLE', 'APPROVED'], ['CLOSED', 'UNKNOWN', 'REVIEW_REQUIRED'], ['OPEN', null, null]];
  const none = { passed: 0, failed: 0, pending: 0, skipped: 0 };
  assert.deepEqual(states.map(([state, mergeable, reviewDecision]) => {
    const each = one({ ...PR_NODE, state, mergeable, reviewDecision, commits: { nodes: [] } });
    return [each.state, each.mergeable, each.reviewDecision, each.checks];
  }), [['merged', true, 'approved', none], ['closed', null, 'review_required', none], ['open', null, null, none]]);
});

test('changesState reads the head commit from headRefOid, and nulls only what GitHub gives as no string', () => {
  const head = (headRefOid) => one({ ...PR_NODE, headRefOid }).head;
  assert.equal(head(PR_HEAD), PR_HEAD);
  assert.equal(head(PR_HEAD.toUpperCase()), PR_HEAD.toUpperCase(), 'the commit as GitHub wrote it, in its own letter case');
  for (const given of [null, undefined, 7, true, { oid: PR_HEAD }, [PR_HEAD]]) assert.equal(head(given), null, `${JSON.stringify(given) ?? 'undefined'} is no string`);
  // Any other text is passed on, not nulled: isChangeRow (lib/session-prs.mjs) is the one shape check, and makes such a
  // row no row, so no reader takes a head of an unknown shape for a known one, nor a null for one it could not read.
  for (const given of ['nope', `${PR_HEAD}9`, PR_HEAD.slice(0, 7)]) assert.equal(head(given), given);
  assert.equal(one({ ...PR_NODE, headRefName: 'feat/y' }).head, PR_HEAD, 'the branch name is no part of it');
  // And the branch that head sits on, from headRefName, the same field a branch ref resolves by: the row's `headBranch`,
  // which is what ties a pull request to a plan (lib/session-snapshot-review.mjs).
  const branch = (headRefName) => one({ ...PR_NODE, headRefName }).headBranch;
  assert.equal(branch('feat/y'), 'feat/y');
  assert.equal(branch('Feat/Y'), 'Feat/Y', 'the branch as GitHub wrote it: refs differing in case are distinct refs');
  for (const given of [null, undefined, 7, true, { name: 'feat/y' }, ['feat/y']]) assert.equal(branch(given), null, `${JSON.stringify(given) ?? 'undefined'} is no string`);
  for (const given of ['-no', 'a..b', 'has space']) assert.equal(branch(given), given, 'text of another shape is passed on; headBranchOf is what refuses to compare it');
});

// The repository that head branch lives in, from headRepository, the field the branch lookups already match on: the
// row's `headRepo`, the half of the tie that says whose `feat/x` a pull request is on
// (docs/handoff.md#the-tie). It is the pull request's own repository unless the head comes from a fork.
test('changesState reads the head branch`s own repository from headRepository, lower-cased as repo is', () => {
  const source = (headRepository) => one({ ...PR_NODE, headRepository }).headRepo;
  assert.equal(source({ name: 'notes', owner: { login: 'acme' } }), 'acme/notes');
  assert.equal(source({ name: 'Notes', owner: { login: 'Acme' } }), 'acme/notes', 'lower-cased, as the row`s own repo is: GitHub`s paths ignore letter case');
  assert.equal(source({ name: 'notes', owner: { login: 'contributor' } }), 'contributor/notes', 'a fork is named as itself, not as the pull request`s repository');
  const row = one({ ...PR_NODE, headRepository: { name: 'notes', owner: { login: 'contributor' } } });
  assert.deepEqual([row.repo, row.number], ['acme/notes', 7], 'and the pull request is still its own repository`s #7');
  for (const given of [{ name: 'notes', owner: null }, { name: 'notes', owner: { login: 7 } }, { name: null, owner: { login: 'acme' } }, {}, null, undefined]) {
    assert.equal(source(given), null, `${JSON.stringify(given) ?? 'undefined'}: no login and name, as for a fork since deleted`);
  }
  assert.ok(isChangeRow(one({ ...PR_NODE, headRepository: { name: 'notes', owner: null } })), 'and a row with none is still a row: unknown ties nothing');
});

test('changesState omits a cancellation replaced by a later success of the same Actions job', () => {
  const job = (conclusion, minute, databaseId = 42, event = 'pull_request') => ({
    name: 'Conventional Commit title', conclusion, startedAt: `2026-01-01T00:${minute}:00Z`,
    checkSuite: { workflowRun: { event, workflow: { databaseId } } },
  });
  const counts = (nodes) => one({ ...PR_NODE, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: {
    checkRunCountsByState: [{ state: 'CANCELLED', count: 1 }, { state: 'SUCCESS', count: 13 }],
    nodes,
  } } } }] } }).checks;
  const cancelled = job('CANCELLED', '02');
  assert.deepEqual(counts([job('SUCCESS', '03'), cancelled]), { passed: 13, failed: 0, pending: 0, skipped: 0 });
  assert.equal(counts([job('SUCCESS', '01'), cancelled]).failed, 1, 'earlier success');
  assert.equal(counts([job('SUCCESS', '03', 43), cancelled]).failed, 1, 'same name in another workflow');
  assert.equal(counts([job('SUCCESS', '03', 42, 'push'), cancelled]).failed, 1, 'same workflow from another event');
  assert.equal(counts([cancelled]).failed, 1, 'no verified replacement');
});

test('changesState: url is built from what GitHub answered, and GitHub`s own kept only when it equals that', () => {
  assert.equal(one(PR_NODE).url, 'https://github.com/acme/notes/pull/7');
  for (const url of ['https://evil.example/acme/notes/pull/7', 'https://github.com/acme/notes/pull/7?x=1', 'javascript:alert(1)', 'https://github.com/other/notes/pull/7', null]) {
    assert.equal(one({ ...PR_NODE, url }).url, null, String(url));
  }
  for (const repository of [{ name: 'notes', owner: { login: '-acme' } }, { name: '..', owner: { login: 'acme' } }, { name: 'notes', owner: null }, null]) {
    assert.equal(one({ ...PR_NODE, repository }), null, JSON.stringify(repository));
  }
  assert.equal(one({ ...PR_NODE, state: 'DRAFT' }), null, 'a state outside open, closed, and merged');
});

const closing = (...pairs) => ({ nodes: pairs.map(([path, number]) => ({ number, repository: { name: path.split('/')[1], owner: { login: path.split('/')[0] } } })) });
// One pull request whose author belongs to the repository, so its body's keys count (closesOf), through changesState; every
// row it gives passes the row check shared code applies (isChangeRow), so the adapter's bounds and the check's stay in step.
const keyed = (fields) => {
  const row = one({ ...PR_NODE, authorAssociation: 'MEMBER', ...fields });
  assert.ok(isChangeRow(row), `the row check takes what the adapter gives: ${JSON.stringify(row.closes)}`);
  return row;
};

test('changesState: closes holds the forge`s closing references of the pull request`s own repository, then the keys after a closing keyword', () => {
  const row = keyed({ closingIssuesReferences: closing(['acme/notes', 12], ['other/repo', 5]), bodyText: 'Fixes ABC-12 and closes: xy-3. See DEF-9. Resolved  GH-4x' });
  assert.deepEqual(row.closes, ['#12', 'ABC-12', 'xy-3']);
  assert.deepEqual(keyed({ closingIssuesReferences: closing(['ACME/Notes', 12]) }).closes, ['#12'], 'the own repository, ignoring letter case');
  const words = ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved', 'FIXES', 'Closed'];
  for (const word of words) assert.deepEqual(keyed({ bodyText: `${word} ABC-1` }).closes, ['ABC-1'], word);
  assert.deepEqual(keyed({ bodyText: 'Fixes:\tABC-1\nfixed        ABC-2' }).closes, ['ABC-1', 'ABC-2'], 'a colon, a tab, and up to 8 spaces');
  for (const bodyText of ['Fixes         ABC-1', 'Fixes\nABC-1', 'Fixes ABC-1', 'Fixing ABC-1', 'Refs ABC-1', 'unresolved ABC-1', 'Fixes 1BC-1', 'Fixes ABCDEFGHIJKLMNOPQ-1']) {
    assert.deepEqual(keyed({ bodyText }).closes, [], JSON.stringify(bodyText));
  }
  assert.ok(!JSON.stringify(row).includes('See DEF-9'), 'no body text in the row');
  assert.ok(!('bodyText' in row) && !('closingIssuesReferences' in row));
});

test('changesState: the body`s keys count only from the token`s user or a member of the repository; GitHub`s own references from anyone', () => {
  const fields = { closingIssuesReferences: closing(['acme/notes', 12]), bodyText: 'Fixes ABC-1' };
  for (const authorAssociation of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.deepEqual(keyed({ ...fields, authorAssociation }).closes, ['#12', 'ABC-1'], authorAssociation);
  }
  assert.deepEqual(keyed({ ...fields, authorAssociation: 'NONE', viewerDidAuthor: true }).closes, ['#12', 'ABC-1'], 'the token`s user`s own');
  const outsiders = [
    { authorAssociation: 'NONE' }, { authorAssociation: 'CONTRIBUTOR' }, { authorAssociation: 'FIRST_TIME_CONTRIBUTOR' }, { authorAssociation: 'FIRST_TIMER' },
    { authorAssociation: 'MANNEQUIN' }, { authorAssociation: 'member' }, { authorAssociation: null }, { authorAssociation: undefined },
    { authorAssociation: 'NONE', viewerDidAuthor: 'true' }, { authorAssociation: 'NONE', viewerDidAuthor: 1 },
  ];
  for (const author of outsiders) assert.deepEqual(keyed({ ...fields, ...author }).closes, ['#12'], `an outsider: ${JSON.stringify(author)}`);
  assert.deepEqual(keyed({ bodyText: 'Fixes ABC-1', authorAssociation: 'NONE' }).closes, [], 'an outsider`s "Fixes ABC-1" gives no key');
  assert.deepEqual(keyed({ bodyText: 'Fixes ABC-1', authorAssociation: 'MEMBER' }).closes, ['ABC-1'], 'a member`s gives ABC-1');
});

test('changesState: closes is bounded', () => {
  const many = Array.from({ length: 30 }, (_, i) => `Fixes ABC-${i + 1}`).join('\n');
  assert.deepEqual(keyed({ bodyText: many }).closes, Array.from({ length: 10 }, (_, i) => `ABC-${i + 1}`), '30 keyworded keys give 10');
  const refs = closing(...Array.from({ length: 10 }, (_, i) => ['acme/notes', i + 1]));
  assert.deepEqual(keyed({ closingIssuesReferences: refs, bodyText: 'Fixes ABC-1' }).closes, Array.from({ length: 10 }, (_, i) => `#${i + 1}`), 'references first, 10 in all');
  assert.deepEqual(keyed({ closingIssuesReferences: closing(['acme/notes', 4], ['acme/notes', 4]), bodyText: 'Fixes ABC-12. Closes ABC-12' }).closes, ['#4', 'ABC-12'], 'a repeat once');
  // The longest shapes the adapter keeps are the longest the row check takes: GraphQL's largest Int as a number, and a key
  // of 16 characters before its `-` and 9 digits after it, 10 of them at once.
  const longest = Array.from({ length: 9 }, (_, i) => `Fixes ${String.fromCharCode(65 + i)}${'b'.repeat(15)}-${'9'.repeat(9)}`).join('\n');
  assert.deepEqual(keyed({ closingIssuesReferences: closing(['acme/notes', 2_147_483_647]), bodyText: longest }).closes,
    ['#2147483647', ...Array.from({ length: 9 }, (_, i) => `${String.fromCharCode(65 + i)}${'b'.repeat(15)}-${'9'.repeat(9)}`)], 'the longest shapes, 10 in all');
  const none = [
    { closingIssuesReferences: null }, {}, { closingIssuesReferences: { nodes: null } }, { closingIssuesReferences: { nodes: [{ number: 3 }, null, { number: 3, repository: null }] } },
    { closingIssuesReferences: closing(['acme/notes', 0], ['acme/notes', -2], ['acme/notes', 1.5], ['acme/notes', '7'], ['acme/notes', 2_147_483_648], ['acme/notes', 12_345_678_901]) },
    { bodyText: null }, { bodyText: 42 }, { bodyText: ['Fixes ABC-1'] }, { bodyText: { toString: () => 'Fixes ABC-1' } },
    { bodyText: 'prefixes ABC-12' }, { bodyText: 'Fixes ABC-12345678901' }, { bodyText: 'Fixes ABC-0x1' },
  ];
  for (const fields of none) assert.deepEqual(keyed(fields).closes, [], JSON.stringify(fields));
  assert.deepEqual(keyed({ bodyText: 'Fixes ABC-12, ABC-13' }).closes, ['ABC-12'], 'each key needs its own keyword');
  assert.deepEqual(keyed({ bodyText: `${' '.repeat(65_536 - 10)}Fixes ABC-1 Fixes ABC-2` }).closes, [], 'only the first 65,536 characters are read');
  assert.deepEqual(keyed({ bodyText: `${' '.repeat(65_536 - 11)}Fixes ABC-1` }).closes, ['ABC-1'], 'a key that ends at the end of a body of the limit`s length is read');
  // A longer body is cut at the limit, and a key that ends at the cut may be the start of a longer one: it is dropped.
  const cut = `${' '.repeat(65_537 - 12)}Fixes ABC-12`;
  assert.equal(cut.length, 65_537);
  assert.deepEqual(keyed({ bodyText: cut }).closes, [], 'no ABC-1 from a cut ABC-12');
  assert.deepEqual(keyed({ bodyText: `Fixes ABC-3 ${cut.slice(12)}` }).closes, ['ABC-3'], 'the keys before the cut still count');
  const bodies = [
    `${'fixes '.repeat(10_922)}fix`, `Fixes ${'A1'.repeat(32_000)}`, 'a'.repeat(65_536), 'a'.repeat(70_000), `Fixes ${'a'.repeat(65_530)}`, `Fixes${' '.repeat(65_531)}`,
    `Fixes:${'\t'.repeat(65_530)}`, `Fixes A-${'1'.repeat(65_528)}`, `Fixes ${'a'.repeat(32_000)}-${'1'.repeat(32_000)}`, 'a-'.repeat(32_768), 'fix a'.repeat(13_107),
  ];
  // Bounded in processor time, never the wall clock, so a suspended or loaded runner does not count against it: 10 µs
  // a character, far above a linear scan's cost, and far below a scan that backtracks over the body, which costs on the
  // order of the body's length for each character.
  const characters = bodies.reduce((sum, body) => sum + body.length, 0);
  const started = process.cpuUsage();
  for (const bodyText of bodies) keyed({ bodyText });
  const used = process.cpuUsage(started);
  assert.ok(used.user + used.system < characters * 10, 'the scan stays linear on a body built to backtrack');
});

test('changesState: no hidden character of a body reaches closes', () => {
  const hostile = '\u001b]52;c;eA==\u0007\u001b[2J‮‏​⁠﻿\u{E0041}\u0085 ';
  const bodyText = [`Fixes ${hostile}ABC-1`, `Fixes AB${hostile}C-2`, `Fixes ABC-${hostile}3`, `Fixes ABC-4${hostile}`, `${hostile}closes DEF-5`, `Fixes ſBC-6`, `Fixes KBC-7`, `Fixes ＡBC-8`].join('\n');
  const row = keyed({ bodyText, closingIssuesReferences: { nodes: [{ number: 9, repository: { name: `notes${hostile}`, owner: { login: 'acme' } } }] } });
  assert.deepEqual(row.closes, ['ABC-4', 'DEF-5']);
  for (const entry of row.closes) assert.match(entry, /^(?:#[1-9][0-9]{0,9}|[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,9})$/u);
});

test('changesState: an answer that does not parse, or holds no data, throws; so does a gh that stopped with no answer', () => {
  for (const text of ['', 'not json', '{"errors":[{"message":"x"}]}', '{"data":null}', '{"data":[]}']) {
    const { forge } = recorded(() => text);
    assert.throws(() => forge.changesState([numberRef('acme/notes', 7)]), Error, text);
  }
  const { forge } = recorded(() => {
    throw new Error('gh api graphql did not finish in 4 s and was stopped.');
  });
  assert.throws(() => forge.changesState([numberRef('acme/notes', 7)]), /did not finish/u);
});

test('reviewThreads, changeEdits, and reviewsWithComments send the owner and name with -f, and a number only through idOf', () => {
  const { forge, args } = recorded(() => '{"data":{}}');
  forge.reviewThreads('@/etc/hosts', 12);
  forge.changeEdits('@/etc/hosts', 12);
  forge.reviewsWithComments('@/etc/hosts', 12);
  for (const call of args()) {
    const owner = call.findIndex((arg) => /^(?:o|owner)=@$/u.test(arg));
    const name = call.findIndex((arg) => /^(?:r|name)=etc$/u.test(arg));
    assert.deepEqual([call[owner - 1], call[name - 1]], ['-f', '-f'], call.join(' '));
    assert.deepEqual(call.slice(-2), ['-F', call.at(-1)]);
    assert.match(call.at(-1), /^(?:n|number)=12$/u);
  }
  for (const bad of ['@/etc/hosts', '12abc', 0, -1, null]) {
    assert.throws(() => forge.reviewThreads('acme/notes', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.changeEdits('acme/notes', bad), /must be a positive whole number/u, String(bad));
    assert.throws(() => forge.reviewsWithComments('acme/notes', bad), /must be a positive whole number/u, String(bad));
  }
  assert.equal(args().length, 3, 'no gh call for a number that fails');
});

test('hasCommit: the git database read of one commit, false only when GitHub confirms it has none', () => {
  const sha = 'a'.repeat(40);
  const { forge, args } = recorded(() => JSON.stringify({ sha }));
  assert.equal(forge.hasCommit('acme/widgets', sha, { host: 'ghe.example.com' }), true);
  assert.deepEqual(args(), [['api', '--hostname', 'ghe.example.com', `repos/acme/widgets/git/commits/${sha}`]]);
  const fails = (text) => Object.assign(new Error(text), { stderr: text });
  // A 404 of the commit, while the same route reads the default branch's head: the commit is missing.
  const main = 'c'.repeat(40);
  const answers = (commit) => (call) => {
    const route = call.at(-1);
    if (route === `repos/acme/widgets/git/commits/${sha}`) throw fails('gh: Not Found (HTTP 404)');
    if (route === 'repos/acme/widgets') return JSON.stringify({ default_branch: 'main' });
    if (route === 'repos/acme/widgets/branches/main') return JSON.stringify({ commit: { sha: main } });
    return commit(route);
  };
  const missing = recorded(answers(() => JSON.stringify({ sha: main })));
  assert.equal(missing.forge.hasCommit('acme/widgets', sha), false);
  assert.deepEqual(missing.args().map((call) => call.at(-1)), [`repos/acme/widgets/git/commits/${sha}`, 'repos/acme/widgets', 'repos/acme/widgets/branches/main', `repos/acme/widgets/git/commits/${main}`]);
  // A token that reads the repository but not its commits, as one without Contents read: nothing is confirmed.
  const noContents = recorded(answers(() => {
    throw fails('gh: Not Found (HTTP 404)');
  }));
  assert.throws(() => noContents.forge.hasCommit('acme/widgets', sha), /HTTP 404/u);
  // A 404 of the repository too, as for a token that cannot see it.
  const hidden = recorded(() => {
    throw fails('gh: Not Found (HTTP 404)');
  });
  assert.throws(() => hidden.forge.hasCommit('acme/widgets', sha), /HTTP 404/u);
  for (const text of ['gh: Bad Gateway (HTTP 502)', 'gh: Validation Failed (HTTP 422)']) {
    assert.throws(() => recorded(() => {
      throw fails(text);
    }).forge.hasCommit('acme/widgets', sha), /HTTP/u, text);
  }
  assert.throws(() => recorded(() => JSON.stringify({ sha: 'b'.repeat(40) })).forge.hasCommit('acme/widgets', sha), /another commit/u, 'an answer that names another commit');
  assert.throws(() => forge.hasCommit('acme/widgets', 'HEAD'), /a commit is a full hex id/u, 'no call for a ref that is not a commit id');
});
