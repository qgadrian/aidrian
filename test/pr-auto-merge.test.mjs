import '../scripts/test-state.mjs';
import { privateRerecordedSupport, privateSupportCopy, withCountedSupport, withDuplicateSupport } from './review-support-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { commands } from '../plugins/aidrian/lib/pr.mjs';
import { computeVerdict } from '../plugins/aidrian/lib/pr-checks.mjs';
import { branchPolicies, closingProblems, headPolicyProblem, keepBranchWhy, movedPointer, pathsProblem, reviewProblem, runAutoMerge, runAutoMergeCommand, settingsProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { mergeConsent } from '../plugins/aidrian/lib/merge-consent.mjs';
import { markOnce } from '../plugins/aidrian/lib/closing-words.mjs';
import { configFromText, DEFAULTS, loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { isPolicyPath, projectAt } from '../plugins/aidrian/lib/project.mjs';
import { checkReview, reviewErrorsOf, reviewSettings } from '../plugins/aidrian/lib/review/config.mjs';
import { classify, evaluateRules } from '../plugins/aidrian/lib/review/plan.mjs';
import { ROUND_CAP_FILED } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/record.mjs';
import { CAPPED, emptyState, FINISHED, noteOutcome, readLocalState, recordFile, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { gateVerdicts, isGateRefusal } from '../plugins/aidrian/lib/pr-auto-merge-verdicts.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { recordHumanSignoff, signoffFolder } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { DELIVERS, SESSION } from './merge-trust-fixture.mjs';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const OLD = '1234567890abcdef1234567890abcdef12345678';
const TEAM = { allow: true, strategy: 'squash', deleteBranch: true, deleteWorktree: false };
const URL7 = 'https://github.com/acme/notes/pull/7';
const CHECKS = { requiredChecks: ['e2e'], conditionalChecks: ['docs'], ignoreCancelledChecks: ['preview'] };
const STATE = { dir: '../state' };
const configText = (autoMerge, lists = CHECKS, state = STATE) => JSON.stringify({ version: 1, state, github: { ...lists, autoMerge } });
// The reported state of the team's committed half of merge consent (lib/merge-consent.mjs) for a project that commits
// none, which is every fixture here but the ceiling-key cases: the gate reads it from the two branches it read already
// and reports it whether it is on or off, so every whole-answer case below carries it.
const noGrant = (...branches) => ({
  unattendedGrant: {
    state: 'none', until: null, branches, failedRead: null,
    why: `github.autoMerge.unattendedGrant is not committed on acme/notes ${branches.join(' and ')}; that is not a withdrawal, which is the machine file's word.`,
  },
});

// A temporary git repository (never a real one, and no GIT_DIR) whose working copy commits `working` as the team's
// github.autoMerge, with origin at `origin`, and a `.aidrian.local.json` that sets the machine's switch to `local`.
// The project's state folder is beside it.
function repo(t, { working = { ...TEAM, allow: true }, lists = CHECKS, local = 'on', origin = 'git@github.com:acme/notes.git' } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-auto-merge-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', origin);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: STATE, github: { ...lists, autoMerge: working } }));
  git('add', '.aidrian/config.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  if (local !== null) writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify(typeof local === 'string' ? { github: { autoMerge: local } } : local));
  const project = projectAt(dir);
  const record = (edit, repoName = 'acme/notes') => {
    const state = emptyState(7, repoName);
    edit(state);
    writeLocalState(project, state);
  };
  return { dir, git, project, record };
}

// The review settings a review step records on a finished outcome (state.mjs noteOutcome `settings`), as planned under
// `review` on `branch`: by default the fake forge's main, which commits no `review` group.
const plannedUnder = (review = {}, branch = 'main') => ({ branch, ...reviewSettings(checkReview(review, '.aidrian/config.json', [])) });
const PLANNED = plannedUnder();
const finished = (state, head = HEAD, status = 'received', settings = PLANNED) => (state.outcome = { status, head, at: '2026-11-03T14:00:00.000Z', settings });

// What the gate asks of the pull request: the shared fields, and what its head branch is.
const VIEW_FIELDS = 'number,headRefOid,baseRefName,baseRefOid,author,url,files,changedFiles,reviewDecision,latestReviews,headRefName,isCrossRepository';
// The base branch's tip, as the view's baseRefOid gives it.
const BASE_TIP = 'b'.repeat(40);

// The forge facade seam, with each call kept as [method, ...arguments, host]. `files` maps `<repo>@<branch>:<path>` to a
// file's text on GitHub; any other contents read is a 404, and a read whose ref is not `refs/heads/<branch>` is no call
// the command makes. `view` overrides fields of the pull request `change` gives; `defaultBranch` is every repository's
// default branch, or a function standing in for `repository`; `user` is the login, or a function standing in for
// `viewer`; `comments` holds the pull request's lists, `issues` (conversationComments), `reviews`, and `pulls` (reviewComments),
// each a list or a function standing in for the call. `restFiles` is the full file list `compareFiles` gives, or a
// function standing in for it (by default a 404); `pullHead` is the head `pull` gives beside the view's base, or a function standing in for it.
// A `files` value that is a list of names is a folder: `contents` lists it. `modes` maps a path from the top of the
// repository to its git mode at the head, over every file `files` holds there and every changed file of the view, each a
// regular file unless named; `tree` reads a folder of that tree by its SHA, the head itself for the root, or is a function
// standing in for it, given the SHA and the tree's folders by SHA. `onto` is the open pull requests `changesOnto` gives as
// based on the head branch, or a function standing in for it.
// What gh prints and how each call reads it is the adapter's (test/forge-github.test.mjs).
// The head's tree as the forge gives it, one folder a SHA: the root is HEAD, a folder `tree:<path>`. `modes` maps a path
// from the top of the repository to its git mode; a folder on the way is a tree entry.
function headTree(modes) {
  const folders = new Map([[HEAD, []]]);
  const shaOf = (folder) => (folder === '' ? HEAD : `tree:${folder}`);
  for (const [file, mode] of Object.entries(modes)) {
    const parts = file.split('/');
    parts.forEach((part, i) => {
      const parent = shaOf(parts.slice(0, i).join('/'));
      if (!folders.has(parent)) folders.set(parent, []);
      const entries = folders.get(parent);
      if (entries.some((entry) => entry.path === part)) return;
      const last = i === parts.length - 1;
      const type = !last ? 'tree' : mode === '160000' ? 'commit' : 'blob';
      entries.push({ path: part, mode: last ? mode : '040000', type, sha: last ? 'f'.repeat(40) : shaOf(parts.slice(0, i + 1).join('/')) });
    });
  }
  return folders;
}
const notStubbed = () => {
  throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)\n' });
};
function fakeForge({ files = { 'acme/notes@main:.aidrian/config.json': configText(TEAM) }, view = {}, user = 'Adrian', defaultBranch = 'main', comments = {}, restFiles = notStubbed, pullHead = HEAD, modes = {}, tree = null, compare = { behind_by: 0 }, onto = [] } = {}) {
  const calls = [];
  const list = (method, key) => (repo, n, { host } = {}) => {
    calls.push([method, repo, n, host]);
    const value = comments[key] ?? [];
    return typeof value === 'function' ? value() : value;
  };
  const described = { number: 7, headRefOid: HEAD, baseRefName: 'main', baseRefOid: BASE_TIP, author: { login: 'adrian' }, url: URL7, files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], changedFiles: 1, reviewDecision: '', latestReviews: [], headRefName: 'feat/x', isCrossRepository: false, ...view };
  const present = Array.isArray(described.files) ? described.files.filter((file) => typeof file?.path === 'string' && file.changeType !== 'DELETED').map((file) => file.path) : [];
  const paged = Array.isArray(restFiles) ? restFiles.filter((entry) => typeof entry?.filename === 'string' && entry.status !== 'removed').map((entry) => entry.filename) : [];
  const held = Object.keys(files).filter((key) => key.includes(`@${HEAD}:`)).map((key) => key.slice(key.indexOf(':') + 1));
  const folders = headTree({ ...Object.fromEntries([...held, ...present, ...paged].map((file) => [file, '100644'])), ...modes });
  const forge = {
    change: (target, fields) => {
      calls.push(['change', target, fields]);
      return described;
    },
    repository: (repo, { host } = {}) => {
      calls.push(['repository', repo, host]);
      return typeof defaultBranch === 'function' ? defaultBranch() : { default_branch: defaultBranch };
    },
    contents: (repo, file, ref, { host } = {}) => {
      calls.push(['contents', repo, file, ref, host]);
      assert.match(ref, /^(?:refs\/heads\/.|[0-9a-f]{40}$)/u, 'a branch, never a tag of the same name, or a commit by its SHA');
      const key = `${repo}@${ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref}:${file}`;
      if (!Object.hasOwn(files, key)) throw Object.assign(new Error(`Command failed: gh api ${repo} ${file}\ngh: Not Found (HTTP 404)`), { stderr: 'gh: Not Found (HTTP 404)\n' });
      if (typeof files[key] === 'function') return files[key]();
      if (Array.isArray(files[key])) return files[key].map((name) => ({ type: 'file', name, path: `${file}/${name}` }));
      return { type: 'file', encoding: 'base64', content: Buffer.from(files[key]).toString('base64') };
    },
    compare: (repo, base, head, { host } = {}) => {
      calls.push(['compare', repo, base, head, host]);
      return typeof compare === 'function' ? compare() : compare;
    },
    tree: (repo, sha, { host } = {}) => {
      calls.push(['tree', repo, sha, host]);
      if (typeof tree === 'function') return tree(sha, folders);
      if (!folders.has(sha)) throw Object.assign(new Error(`Command failed: gh api ${repo} tree ${sha}`), { stderr: 'gh: Not Found (HTTP 404)\n' });
      return { sha, tree: folders.get(sha), truncated: false };
    },
    viewer: ({ host } = {}) => {
      calls.push(['viewer', host]);
      return typeof user === 'function' ? user() : user;
    },
    compareFiles: (repo, base, head, { host } = {}) => {
      calls.push(['compareFiles', repo, base, head, host]);
      return typeof restFiles === 'function' ? restFiles() : restFiles;
    },
    pull: (repo, n, { host } = {}) => {
      calls.push(['pull', repo, n, host]);
      return typeof pullHead === 'function' ? pullHead() : { head: { sha: pullHead }, base: { ref: described.baseRefName, sha: described.baseRefOid } };
    },
    conversationComments: list('conversationComments', 'issues'),
    reviews: list('reviews', 'reviews'),
    reviewComments: list('reviewComments', 'pulls'),
    changesOnto: (repo, branch, { host } = {}) => {
      calls.push(['changesOnto', repo, branch, host]);
      return typeof onto === 'function' ? onto() : onto;
    },
  };
  return { forge, calls };
}

// The host a gate call runs under: the suite unsets every host variable (scripts/test-state.mjs), and the gate now
// refuses a caller that proves no host, so a case about anything else names one that delivers the merge guard.


// Runs the command and returns { code, out, err, calls }. A Human attends it unless a case says otherwise: these are
// the gate's own checks, and a case about a session no Human attends passes `unattended` itself.
function run(t, r, argv, ghOptions, { asIs = false } = {}) {
  const out = [];
  const err = [];
  if (!asIs) asPlanned(r, ghOptions);
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', (line) => err.push(line));
  const { forge, calls } = fakeForge(ghOptions);
  const code = runAutoMerge(argv, r.project, { forge, runHost: DELIVERS, session: SESSION });
  t.mock.restoreAll();
  return { code, out, err, calls };
}

const json = (result) => JSON.parse(result.out.join('\n'));
// The record's decided outcome as the review step would have left it for the forge `ghOptions` describes: planned under
// the `review` group the base branch commits there (state.mjs noteOutcome `settings`). Every runner here takes it, since
// a case changes the branches' configs between runs of one record; a case about the settings check passes `asIs`, and
// the gate then judges the record as it stands.
function asPlanned(r, ghOptions = {}) {
  const state = readLocalState(r.project, 7, 'acme/notes');
  if (!FINISHED.has(state?.outcome?.status) && !CAPPED.has(state?.outcome?.status)) return;
  const base = ghOptions.view?.baseRefName ?? 'main';
  const files = ghOptions.files ?? { 'acme/notes@main:.aidrian/config.json': configText(TEAM) };
  // The default folder's config.json, or the one a pointer file points to.
  const text = files[`acme/notes@${base}:.aidrian/config.json`] ?? Object.entries(files).find(([key]) => key.startsWith(`acme/notes@${base}:`) && key.endsWith('/config.json'))?.[1];
  if (typeof text !== 'string') return;
  state.outcome.settings = { branch: base, ...reviewSettings(configFromText(text, '.aidrian/config.json').review) };
  writeLocalState(r.project, state);
}
const reasonOf = (t, r, ghOptions, argv = ['7', '--json']) => {
  const result = run(t, r, argv, ghOptions);
  return [result.code, json(result).reason];
};
const userCalls = (calls) => calls.filter((call) => call[0] === 'viewer');
const contentsReads = (calls) => calls.filter((call) => call[0] === 'contents');

test('a violated attest makes the auto-merge check refuse the exact formerly finished head', (t) => {
  // process-proof: the gate must resolve real committed team policy and machine consent before judging the review.
  const r = repo(t);
  r.record((state) => finished(state));
  assert.equal(run(t, r, ['7', '--check', '--json']).code, 0, 'all unrelated gates permit this head');
  recordPass(r.project, { pr: 7, repo: 'acme/notes', head: HEAD, pass: 'agent:critic', reviewer: 'critic', findings: 0, fixed: 0,
    verdictsText: JSON.stringify([{ flow: 'pay', invariant: 'total', verdict: 'violated', evidence: 'src/app.js:1', reason: 'wrong total' }]) });
  const result = run(t, r, ['7', '--check', '--json']);
  assert.equal(result.code, 1);
  assert.equal(json(result).reason, 'review');
  assert.equal(json(result).head, HEAD);
  assert.match(json(result).why, /incomplete/u);
  assert.equal(result.calls.some(([method]) => /merge/iu.test(method)), false, 'the refused check has no merge effect');
});

test('withdrawn support makes auto-merge refuse a previously eligible overruled review without merge effects', (t) => {
  // process-proof: the same committed team policy and machine consent must allow this head before evidence withdrawal.
  const r = repo(t);
  r.record((state) => { finished(state); withCountedSupport(state, HEAD, true); });
  assert.equal(run(t, r, ['7', '--check', '--json']).code, 0, 'unrelated gates allow the completed review');
  recordPass(r.project, { pr: 7, repo: 'acme/notes', head: HEAD, pass: 'backer', reviewer: 'backer', findings: 0, fixed: 0, verdictsText: '[]' });
  const denied = run(t, r, ['7', '--check', '--json']);
  assert.equal(denied.code, 1);
  assert.equal(json(denied).reason, 'review');
  assert.match(json(denied).why, /incomplete/u);
  assert.equal(denied.calls.some(([method]) => /merge/iu.test(method)), false);
  r.record((state) => { finished(state); withCountedSupport(state, HEAD); });
  assert.equal(run(t, r, ['7', '--check', '--json']).code, 0, 'the complete local snapshot allows before private adoption');
  const adopted = privateSupportCopy(readLocalState(r.project, 7, 'acme/notes'));
  rmSync(recordFile(r.project, 7, 'acme/notes'));
  recordPass(r.project, { pr: 7, repo: 'acme/notes', head: HEAD, pass: 'unrelated', reviewer: 'other', findings: 0, fixed: 0, ...adopted });
  const withheld = run(t, r, ['7', '--check', '--json']);
  assert.equal(withheld.code, 1);
  assert.equal(json(withheld).reason, 'review');
  assert.match(json(withheld).why, /incomplete/u);
  assert.equal(withheld.calls.some(([method]) => /merge/iu.test(method)), false);
});

test('ambiguous private restoration cannot clear auto-merge after citation withdrawal', (t) => {
  // process-proof: real committed consent and review gates must allow before private evidence is ambiguously restored.
  const r = repo(t);
  r.record((state) => { finished(state); withDuplicateSupport(state, HEAD); });
  assert.equal(run(t, r, ['7', '--check', '--json']).code, 0);
  const state = readLocalState(r.project, 7, 'acme/notes');
  const adopted = privateSupportCopy(state, ['src/app.js:1', 'src/app.js:2']);
  recordPass(r.project, { pr: 7, repo: 'acme/notes', head: HEAD, pass: 'backer', reviewer: 'backer',
    findings: 0, fixed: 0, verdictsText: JSON.stringify([state.passes.backer.verdicts[0]]), ...adopted });
  const denied = run(t, r, ['7', '--check', '--json']);
  assert.equal(denied.code, 1);
  assert.equal(json(denied).reason, 'review');
  assert.match(json(denied).why, /incomplete/u);
  assert.equal(denied.calls.some(([method]) => /merge/iu.test(method)), false);
});

test('stale recording restoration cannot clear auto-merge after private adoption', (t) => {
  // process-proof: committed policy and consent must allow before cross-recording adoption reaches the real gate.
  const r = repo(t);
  r.record((state) => { finished(state); withCountedSupport(state, HEAD); });
  assert.equal(run(t, r, ['7', '--check', '--json']).code, 0);
  const state = readLocalState(r.project, 7, 'acme/notes');
  recordPass(r.project, { pr: 7, repo: 'acme/notes', head: HEAD, pass: 'backer', reviewer: 'backer', findings: 0, fixed: 0,
    verdictsText: JSON.stringify(state.passes.backer.verdicts), ...privateRerecordedSupport(state) });
  const denied = run(t, r, ['7', '--check', '--json']);
  assert.equal(denied.code, 1);
  assert.equal(json(denied).reason, 'review');
  assert.match(json(denied).why, /incomplete/u);
  assert.equal(denied.calls.some(([method]) => /merge/iu.test(method)), false);
});

test('both layers on, the Human\'s own pull request, and a finished review on its head: on, exit 0', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const result = run(t, r, ['7', '--json']);
  assert.equal(result.code, 0);
  assert.deepEqual(json(result), {
    effective: true, reason: null, why: null, allow: true, local: 'on', strategy: 'squash', deleteBranch: true, deleteWorktree: false,
    pr: 7, head: HEAD, repo: 'acme/notes', base: 'main', ...noGrant('main'),
  });
  // Every forge call of a whole passing verdict, as an exact list: the reported state of the team's committed half of
  // merge consent above costs none of its own, since the leaf reads the two branches' configs this list already holds
  // (lib/merge-consent.mjs). A consent read that reached the forge would add a call here.
  assert.deepEqual(result.calls, [
    ['change', '7', VIEW_FIELDS],
    ['repository', 'acme/notes', 'github.com'],
    ['contents', 'acme/notes', '.aidrian.json', 'refs/heads/main', 'github.com'],
    ['contents', 'acme/notes', '.aidrian/config.json', 'refs/heads/main', 'github.com'],
    ['contents', 'acme/notes', '.aidrian/knowledge', 'refs/heads/main', 'github.com'],
    ['viewer', 'github.com'],
    ['conversationComments', 'acme/notes', 7, 'github.com'],
    ['reviews', 'acme/notes', 7, 'github.com'],
    ['reviewComments', 'acme/notes', 7, 'github.com'],
    // The product feedback check reads the default branch's config again, as `status` does, and the base is that branch.
    ['contents', 'acme/notes', '.aidrian.json', 'refs/heads/main', 'github.com'],
    ['contents', 'acme/notes', '.aidrian/config.json', 'refs/heads/main', 'github.com'],
    ['changesOnto', 'acme/notes', 'feat/x', 'github.com'],
  ], 'the base is the default branch: its config is read once, then the knowledge folder beside it, then again for product feedback; last, what is based on the head branch');
  const human = run(t, r, ['7']);
  assert.equal(human.code, 0);
  assert.equal(human.out.length, 1);
  assert.match(human.out[0], /^auto-merge allowed for #7 at abcdef1, this check merges nothing: squash, delete the branch, keep the worktree$/);
});

test('product feedback owed, or unreadable, keeps it off for every merge; a default branch with it off lets it on', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  // The default branch runs product feedback on src/, which the pull request changes, and no record says it ran.
  const feedbackOn = JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: TEAM }, review: { productFeedback: { auto: true, files: ['src/**'] } } });
  const held = run(t, r, ['7', '--json'], { files: { 'acme/notes@main:.aidrian/config.json': feedbackOn } });
  assert.equal(held.code, 1);
  const out = json(held);
  assert.deepEqual([out.effective, out.reason], [false, 'feedback']);
  assert.match(out.why, /^product feedback is owed on #7 \(.*\): run the pr-product-feedback skill on #7 in a session the Human attends, then try again$/u);
  // Off on the default branch: on, as before.
  const off = run(t, r, ['7', '--json']);
  assert.deepEqual([off.code, json(off).reason], [0, null]);
  // A read of the feedback config that fails keeps it off too, never on: the gate's own read came first and passed. It is
  // an error a project run retries (exit 3), not owed feedback it parks.
  let reads = 0;
  const flaky = () => {
    reads += 1;
    if (reads > 1) throw Object.assign(new Error('Command failed'), { stderr: 'gh: Server Error (HTTP 502)\n' });
    return { type: 'file', encoding: 'base64', content: Buffer.from(configText(TEAM)).toString('base64') };
  };
  const unread = run(t, r, ['7', '--json'], { files: { 'acme/notes@main:.aidrian/config.json': flaky } });
  assert.equal(unread.code, 3);
  assert.deepEqual(unread.out, [], 'no verdict printed');
  assert.match(unread.err.join('\n'), /could not read the product feedback of #7 \(.*HTTP 502.*\); the merge stays off until it can/u);
});

// The command as `aidrian pr auto-merge` runs it: the gate, then, when it allows the merge, where the pull request stands
// on GitHub. `status` is what the forge's mergeStatus gives, or a function standing in for it.
function runCommand(t, r, argv, status, ghOptions = {}) {
  const out = [];
  const err = [];
  asPlanned(r, ghOptions);
  const { forge, calls } = fakeForge(ghOptions);
  const mergeStatus = (repo, n, { host } = {}) => {
    calls.push(['mergeStatus', repo, n, host]);
    return typeof status === 'function' ? status() : status;
  };
  const code = runAutoMergeCommand(argv, r.project, { forge: { ...forge, mergeStatus }, runHost: DELIVERS, session: SESSION, out: { log: (line) => out.push(line), error: (line) => err.push(line) } });
  return { code, out, err, calls };
}
const OPEN = { state: 'open', merged: false, mergedAt: null, head: HEAD, autoMerge: null, queued: false };
const MERGE_7 = `gh pr merge 7 --repo github.com/acme/notes --squash --match-head-commit ${HEAD} --delete-branch`;

test('aidrian pr auto-merge: a gate that allows a merge nothing ran exits 4, names the merge command, and never reads as done (#620, #622)', (t) => withGitFacts(() => {
  const r = repo(t);
  r.record((state) => finished(state));
  const plain = runCommand(t, r, ['7'], OPEN);
  assert.equal(plain.code, 4, 'allowed but not merged is not exit 0');
  assert.deepEqual(plain.out, [
    'auto-merge allowed for #7 at abcdef1, not merged: nothing merged it, and GitHub holds no auto-merge request and no merge queue entry. ' +
    `Run the pr-auto-merge skill: it waits until \`aidrian pr checks 7 -R github.com/acme/notes\` exits 0, then runs \`${MERGE_7}\``,
  ]);
  assert.doesNotMatch(plain.out[0], /auto-merge on\b/u, 'no line that reads as GitHub\'s auto-merge turned on');
  assert.deepEqual(plain.calls.at(-1), ['mergeStatus', 'acme/notes', 7, 'github.com'], 'the merge state is read last, after every gate check');
  const asJson = runCommand(t, r, ['7', '--json'], OPEN);
  assert.equal(asJson.code, 4);
  assert.deepEqual(json(asJson), {
    effective: true, reason: null, why: null, allow: true, local: 'on', strategy: 'squash', deleteBranch: true, deleteWorktree: false,
    pr: 7, head: HEAD, repo: 'acme/notes', base: 'main', ...noGrant('main'), merge: 'none', command: MERGE_7,
  });
  const ghe = runCommand(t, r, ['7'], OPEN, { view: { url: 'https://ghe.acme.io/acme/notes/pull/7' } });
  assert.match(ghe.out[0], /`aidrian pr checks 7 -R ghe\.acme\.io\/acme\/notes` exits 0, then runs `gh pr merge 7 --repo ghe\.acme\.io\/acme\/notes --squash /u, 'each command names the host');
  assert.deepEqual(ghe.calls.at(-1), ['mergeStatus', 'acme/notes', 7, 'ghe.acme.io']);
  const unset = { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, strategy: null, deleteBranch: false }) };
  const keep = runCommand(t, r, ['7'], OPEN, { files: unset });
  assert.match(keep.out[0], new RegExp(`picks a merge strategy, since the team sets none, then runs \`gh pr merge 7 --repo github\\.com/acme/notes --match-head-commit ${HEAD}\` with its flag$`, 'u'));
  const unsetDeleting = runCommand(t, r, ['7'], OPEN, { files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, strategy: null }) } });
  assert.match(unsetDeleting.out[0], new RegExp(`then runs \`gh pr merge 7 --repo github\\.com/acme/notes --match-head-commit ${HEAD} --delete-branch\` with its flag$`, 'u'), 'no strategy set: the branch flag the team asks for stays');
  assert.doesNotMatch(keep.out[0], /[<>|]/u, 'nothing a shell reads as a redirect or a pipe');
  assert.equal(json(runCommand(t, r, ['7', '--json'], OPEN, { files: unset })).command, null, 'no strategy set: no command to run as it is');
}));

test('a head branch that an open pull request is based on is kept: no command deletes it, and the verdict says why', (t) => withGitFacts(() => {
  // process-proof: only the gate over a real project's record and config shows that a kept branch changes no verdict.
  const r = repo(t);
  r.record((state) => finished(state));
  const kept = 'open pull request #8 is based on it, and deleting the base branch can close it';
  assert.match(run(t, r, ['7'], { onto: [8] }).out[0], /: squash, keep the branch \(open pull request #8 is based on it, and deleting the base branch can close it\), keep the worktree$/u);
  const command = runCommand(t, r, ['7', '--json'], OPEN, { onto: [8] });
  const given = json(command);
  assert.deepEqual([command.code, given.effective, given.deleteBranch, given.keepBranch], [4, true, false, kept], 'the merge stays allowed');
  assert.equal(given.command, MERGE_7.replace(' --delete-branch', ''));
  const noStrategy = runCommand(t, r, ['7'], OPEN, { onto: [8], files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, strategy: null }) } }).out[0];
  assert.doesNotMatch(noStrategy, /--delete-branch/u);
  assert.ok(noStrategy.endsWith(`. Keep the branch: ${kept}`), noStrategy);
  const fails = () => {
    throw Object.assign(new Error('Command failed'), { stderr: 'gh: Server Error (HTTP 502)\n' });
  };
  const unread = run(t, r, ['7', '--json'], { onto: fails });
  assert.deepEqual([unread.code, json(unread).deleteBranch], [0, false], 'a read that fails keeps the branch, and never the merge');
  assert.equal(json(unread).keepBranch, 'whether an open pull request is based on it could not be read (gh: Server Error (HTTP 502))');
  // The Human's own merge reads the answer too, when the gate is off or the team keeps branches.
  const off = run(t, r, ['7', '--json'], { onto: [8], view: { reviewDecision: 'CHANGES_REQUESTED' } });
  assert.deepEqual([off.code, json(off).reason, json(off).deleteBranch, json(off).keepBranch], [1, 'review', false, kept]);
  const offLine = run(t, r, ['7'], { onto: [8], view: { reviewDecision: 'CHANGES_REQUESTED' } }).out[0];
  assert.ok(offLine.startsWith('auto-merge off for #7: ') && offLine.endsWith(`. Keep the branch: ${kept}`), offLine);
  const queued = runCommand(t, r, ['7'], { ...OPEN, queued: true }, { onto: [8] }).out[0];
  assert.ok(queued.endsWith(`once the queue's checks pass. Keep the branch: ${kept}`), queued);
  const fork = json(runCommand(t, r, ['7', '--json'], OPEN, { view: { isCrossRepository: true } }));
  assert.deepEqual([fork.effective, fork.deleteBranch, fork.command], [true, false, MERGE_7.replace(' --delete-branch', '')], 'no command deletes the branch of a fork');
  const keeps = run(t, r, ['7', '--json'], { onto: [8], files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, deleteBranch: false }) } });
  assert.equal(json(keeps).keepBranch, kept, 'a --delete-branch the Human typed is answered too');
}));

test('keepBranchWhy names what is based on the head branch, or the read that failed, and asks nothing about a fork\'s branch', () => {
  const why = (onto, view = {}) => keepBranchWhy(fakeForge({ onto }).forge, { repo: 'acme/notes', host: 'github.com' }, { headRefName: 'feat/x', isCrossRepository: false, ...view });
  assert.match(why(() => null), /could not be read \(gh returned no list\)$/u);
  assert.match(why([], { headRefName: undefined }), /could not be read \(gh returned no head branch\)$/u);
  assert.equal(why([]), null);
  assert.equal(why([8, 9]), 'open pull requests #8, #9 are based on it, and deleting the base branch can close them');
  assert.equal(why([8, 9, 10, 11]), 'open pull requests #8, #9, #10 and 1 more are based on it, and deleting the base branch can close them');
  assert.equal(why(() => assert.fail('asked about a fork'), { isCrossRepository: true }), 'it is in a fork, which a merge deletes no branch of');
});

test('aidrian pr auto-merge exits 0 only when GitHub merged the pull request, queued it, or holds an auto-merge request for it, and says which', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const done = { ...OPEN, state: 'merged', merged: true, mergedAt: '2026-11-24T10:45:06Z' };
  const merged = runCommand(t, r, ['7'], done);
  assert.deepEqual([merged.code, merged.out], [0, ['auto-merge allowed for #7 at abcdef1, merged: GitHub merged it at 2026-11-24T10:45:06Z']]);
  const mergedJson = runCommand(t, r, ['7', '--json'], done);
  assert.deepEqual([mergedJson.code, json(mergedJson).merge, json(mergedJson).command], [0, 'merged', undefined]);
  const requested = runCommand(t, r, ['7'], { ...OPEN, autoMerge: 'squash' });
  assert.deepEqual([requested.code, requested.out], [0, ['auto-merge allowed for #7 at abcdef1, merge requested: GitHub holds an auto-merge request (squash) for it, and merges it once its required checks pass']]);
  assert.equal(json(runCommand(t, r, ['7', '--json'], { ...OPEN, autoMerge: 'squash' })).merge, 'requested');
  const queued = runCommand(t, r, ['7'], { ...OPEN, queued: true });
  assert.deepEqual([queued.code, queued.out], [0, ['auto-merge allowed for #7 at abcdef1, merge queued: GitHub\'s merge queue holds it, and merges it once the queue\'s checks pass']],
    'a merge queue entry is no auto-merge request, and no merge left to run');
  const closed = runCommand(t, r, ['7', '--json'], { ...OPEN, state: 'closed' });
  assert.deepEqual([closed.code, json(closed).merge], [1, 'closed'], 'closed with no merge: nothing to merge, and not done');
});

test('aidrian pr auto-merge --check is the gate alone; without it, the merge state must be of the head the gate passed', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const check = runCommand(t, r, ['7', '--check'], () => assert.fail('--check reads no merge state'));
  assert.deepEqual([check.code, check.out], [0, ['auto-merge allowed for #7 at abcdef1, this check merges nothing: squash, delete the branch, keep the worktree']]);
  const checkJson = runCommand(t, r, ['--check', '7', '--json'], () => assert.fail('--check reads no merge state'));
  assert.deepEqual([checkJson.code, json(checkJson).effective, json(checkJson).merge], [0, true, undefined]);
  for (const status of [OPEN, { ...OPEN, merged: true, state: 'merged' }, { ...OPEN, autoMerge: 'squash' }]) {
    const moved = runCommand(t, r, ['7'], { ...status, head: OLD });
    assert.deepEqual([moved.code, moved.out, moved.err], [3, [], ['aidrian pr auto-merge: the head of #7 moved from abcdef1 to 1234567 after the gate passed it: run the command again']],
      'a head pushed after the gate: its verdict is of the old head');
  }
  r.record((state) => finished(state, OLD));
  const off = runCommand(t, r, ['7'], () => assert.fail('a refusal reads no merge state'));
  assert.equal(off.code, 1, 'off is off, without --check too');
  assert.match(off.out[0], /^auto-merge off for #7: the last review covered 1234567, not head abcdef1$/u);
  r.record((state) => finished(state));
  const failed = runCommand(t, r, ['7'], () => { throw Object.assign(new Error('Command failed'), { stderr: 'gh: Bad credentials (HTTP 401)\n' }); });
  assert.deepEqual([failed.code, failed.out, failed.err], [3, [], ['aidrian pr auto-merge: could not read whether #7 merged with gh (gh: Bad credentials (HTTP 401))']]);
});

test('review: a waiver above low the body dropped, which the review of the head weighed again, no longer holds the gate (#623)', (t) => {
  const r = repo(t);
  const residual = 'Preserve citations: only `cites` is a citation';
  const ended = { id: 'R5-11', title: 'Preserve citations', already_ruled: 'Preserve citations', from: 'residual', severity: 'medium', settled_severity: 'medium', residual, ended: true, file: 'src/a.js', line: 3, ruled_id: 'R1-1' };
  r.record((state) => {
    finished(state);
    state.passes = { 'engine:codex-local': { head: HEAD, list: [], carried: [ended] } };
    state.index = { 'R1-1': { id: 'R1-1', title: 'Preserve citations', file: 'src/a.js', severity: 'medium', state: 'accepted', pass: 'engine:codex-local' } };
  });
  const body = (lines) => `## Summary\n\nx\n\n## Accepted residuals\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`;
  const at = (text, head = HEAD) => ({ pullHead: () => ({ head: { sha: head }, body: text }) });
  const gone = run(t, r, ['7'], at(body(['Another: reason'])));
  assert.deepEqual([gone.code, gone.out], [0, ['auto-merge allowed for #7 at abcdef1, this check merges nothing: squash, delete the branch, keep the worktree']]);
  assert.deepEqual(gone.calls.filter((call) => call[0] === 'pull'), [['pull', 'acme/notes', 7, 'github.com']], 'the body is read once, at the head');
  assert.deepEqual(run(t, r, ['7'], at(null)).code, 0, 'an empty body lists nothing');
  const listed = run(t, r, ['7'], at(body([residual])));
  assert.equal(listed.code, 1);
  assert.match(listed.out[0], /^auto-merge off for #7: the accepted residual "Preserve citations: only `cites` is a citation" waived a finding above low severity and no listing holds it fixed, so the merge waits for the Human$/u, 'a body that still lists it holds');
  const moved = run(t, r, ['7'], at(body([]), OLD));
  assert.deepEqual([moved.code, moved.err], [3, ['aidrian pr auto-merge: the head of #7 moved from abcdef1 to 1234567 while the gate read its body']]);
  const failed = run(t, r, ['7'], { pullHead: () => { throw Object.assign(new Error('Command failed'), { stderr: 'gh: Bad credentials (HTTP 401)\n' }); } });
  assert.deepEqual([failed.code, failed.err], [3, ['aidrian pr auto-merge: could not read the body of #7 with gh (gh: Bad credentials (HTTP 401))']]);
  r.record((state) => finished(state));
  assert.deepEqual(run(t, r, ['7'], { pullHead: () => assert.fail('no waiver: no body read') }).code, 0);
});

test('every forge call after the view names the host of the pull request\'s URL', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const result = run(t, r, ['7', '--json'], {
    view: { url: 'https://ghe.acme.io/acme/notes/pull/7' },
    files: { 'acme/notes@main:.aidrian/config.json': configText(TEAM) },
  });
  assert.equal(result.code, 0);
  const api = result.calls.filter((call) => call[0] !== 'change');
  assert.equal(api.length, 11, 'with the product feedback check\'s two config reads, and what is based on the head branch');
  for (const call of api) assert.equal(call.at(-1), 'ghe.acme.io', call[0]);
});

// A branch whose config.json does not parse gives the whole defaults and pushes no error: `configFromText` returns the
// frozen DEFAULTS object itself on exactly three paths - text that does not parse, text that is no JSON object, and
// text of another folder version. Every key of that branch then reads as unset, which for the team's committed half of
// merge consent would say the team did not commit it when the read is what failed. A branch with no such file at all is
// a different thing: it has nothing to read, and stays the defaults with no failure to report.
test('a branch config that does not parse reports the committed grant as unreadable, naming the read, and never as not committed', () => {
  // Read through branchPolicies on the stand-in forge, which starts no process: the defect is in what that read passes
  // on, and the gate's own reporting of the field is pinned by the whole-answer cases above.
  const grantOf = (files, base = 'main') => {
    const { forge } = fakeForge({ files });
    const pr = { repo: 'acme/notes', host: 'github.com', base };
    return mergeConsent({ repo: pr.repo, base, ...branchPolicies(forge, pr, '') });
  };
  const said = (branch) => `github.autoMerge.unattendedGrant was not read: ".aidrian/config.json" on acme/notes ${branch} does not parse as a config of this folder version, so no key of it was read.`;
  for (const [name, text] of [
    ['text that does not parse', '{ not json'],
    ['text that is no JSON object', '[]'],
    ['text of another folder version', JSON.stringify({ version: 99, github: { autoMerge: { unattendedGrant: { until: '2027-03-01' } } } })],
  ]) {
    const state = grantOf({ 'acme/notes@main:.aidrian/config.json': text });
    assert.deepEqual([state.state, state.until], ['unreadable', null], name);
    assert.equal(state.why, said('main'), name);
    assert.doesNotMatch(state.why, /not committed/u, name);
  }
  // The base is read the same way, and its failure is named even where the default branch commits a grant.
  const granted = configText({ ...TEAM, unattendedGrant: { until: '2027-03-01' } });
  const onBase = grantOf({ 'acme/notes@main:.aidrian/config.json': granted, 'acme/notes@feat/stack:.aidrian/config.json': '{ not json' }, 'feat/stack');
  assert.deepEqual([onBase.state, onBase.until, onBase.failedRead === null], ['unreadable', null, false], 'the base branch');
  assert.equal(onBase.why, said('feat/stack'));
  // The default branch is named first where both failed, since every key is read from it.
  assert.equal(grantOf({ 'acme/notes@main:.aidrian/config.json': '[]', 'acme/notes@feat/stack:.aidrian/config.json': '{ not json' }, 'feat/stack').why, said('main'), 'both branches');
  // No config.json on the branch at all: nothing was read because there is nothing to read, and no grant is committed.
  assert.deepEqual([grantOf({}).state, grantOf({}).failedRead], ['none', null], 'no config.json on the branch');
  // A branch whose config reads whole still answers from its values, so the failure is the identity of that one read.
  assert.equal(grantOf({ 'acme/notes@main:.aidrian/config.json': granted }).state, 'granted', 'a config that reads whole');
});

test('the team keys come from the base on GitHub, never the working copy: a branch allowing it over a base that does not is off (team)', (t) => {
  const r = repo(t, { working: { ...TEAM, allow: true, strategy: 'merge' } });
  r.record((state) => finished(state));
  const result = run(t, r, ['--json'], { files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false, strategy: 'rebase' }) } });
  assert.equal(result.code, 1);
  assert.deepEqual(json(result), {
    effective: false, reason: 'team', why: 'the team does not allow it (github.autoMerge.allow on acme/notes main)', allow: false, local: 'on', strategy: 'rebase', deleteBranch: true, deleteWorktree: false,
    pr: 7, head: HEAD, repo: 'acme/notes', base: 'main', ...noGrant('main'), others: [], othersComplete: false,
  });
  assert.deepEqual(result.calls[0], ['change', null, VIEW_FIELDS], 'no argument: the current branch');
  assert.deepEqual(userCalls(result.calls), [], 'team off: no gh api user call');
  const missing = run(t, r, ['7', '--json'], { files: {} });
  assert.deepEqual([missing.code, json(missing).reason, json(missing).allow], [1, 'team', false], 'no config.json on the base: the defaults, off');
  // A config.json that does not parse is off too, named as the failed read and never as the team's refusal.
  const broken = run(t, r, ['7', '--json'], { files: { 'acme/notes@main:.aidrian/config.json': '{ not json' } });
  assert.deepEqual([broken.code, json(broken).reason, json(broken).allow], [1, 'team', false], 'a config.json that does not parse: off');
  assert.equal(json(broken).why, 'the team\'s github.autoMerge.allow could not be read (".aidrian/config.json" on acme/notes main does not parse as a config of this folder version, so no key of it was read)');
});

test('the strategy comes from the base branch', (t) => {
  const r = repo(t, { working: { ...TEAM, strategy: 'merge' } });
  r.record((state) => finished(state));
  const result = run(t, r, ['7', '--json'], { files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, strategy: 'rebase' }) } });
  assert.deepEqual([result.code, json(result).strategy], [0, 'rebase']);
});

test('a fork checkout reads the ceiling of the pull request\'s repository, not origin\'s', (t) => {
  const r = repo(t, { origin: 'git@github.com:me/notes.git' });
  r.record((state) => finished(state));
  const files = {
    'acme/notes@main:.aidrian/config.json': configText(TEAM),
    'me/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }),
  };
  const result = run(t, r, [URL7, '--json'], { files });
  assert.deepEqual([result.code, json(result).repo], [0, 'acme/notes']);
  assert.ok(result.calls.filter((call) => !['change', 'viewer'].includes(call[0])).every((call) => call[1] === 'acme/notes'));
  const upstreamOff = run(t, r, [URL7, '--json'], { files: { ...files, 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }), 'me/notes@main:.aidrian/config.json': configText(TEAM) } });
  assert.deepEqual([upstreamOff.code, json(upstreamOff).reason], [1, 'team']);
});

test('a local branch or tag named origin/<base>, and a stale fetch, have no effect: GitHub\'s base now decides', (t) => {
  const r = repo(t, { working: { ...TEAM, allow: true } });
  r.record((state) => finished(state));
  // The local refs all commit allow: true; GitHub's main says false.
  r.git('branch', 'origin/main');
  r.git('tag', 'origin/main');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.deepEqual(reasonOf(t, r, { files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }) } }), [1, 'team']);
  // The fetched origin/main says false; GitHub's main has since allowed it: honoured without a fetch.
  const stale = repo(t, { working: { ...TEAM, allow: false } });
  stale.record((state) => finished(state));
  stale.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.deepEqual(reasonOf(t, stale, { files: { 'acme/notes@main:.aidrian/config.json': configText(TEAM) } }), [0, null]);
});

test('the base\'s .aidrian.json folder override is read at the base, never the working copy\'s', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  writeFileSync(path.join(r.dir, '.aidrian.json'), JSON.stringify({ dir: 'elsewhere' }));
  const files = {
    'acme/notes@main:.aidrian.json': JSON.stringify({ dir: 'harness' }),
    'acme/notes@main:harness/config.json': configText({ ...TEAM, strategy: 'merge' }),
    'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }),
  };
  const result = run(t, r, ['7', '--json'], { files });
  assert.deepEqual([result.code, json(result).strategy], [0, 'merge']);
  assert.ok(contentsReads(result.calls).some((call) => call[2] === 'harness/config.json' && call[3] === 'refs/heads/main'));
  const escaping = { ...files, 'acme/notes@main:.aidrian.json': JSON.stringify({ dir: '../out' }) };
  assert.deepEqual(reasonOf(t, r, { files: escaping }), [1, 'team'], 'an override that escapes keeps the default folder');
});

test('a team default of "on": a machine with no setting follows it unless its local file is tracked or opts out', (t) => {
  const working = { ...TEAM, default: 'on' };
  const gh = { files: { 'acme/notes@main:.aidrian/config.json': configText(working) } };
  const none = repo(t, { working, local: null });
  none.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, none, gh), [0, null], 'no local file');
  const untracked = repo(t, { working, local: {} });
  untracked.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, untracked, gh), [0, null], 'an untracked file with no setting');
  const out = repo(t, { working, local: { github: { autoMerge: { enabled: false } } } });
  out.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, out, gh), [1, 'local'], 'opted out');
  const tracked = repo(t, { working, local: {} });
  tracked.record((state) => finished(state));
  tracked.git('add', '-f', '.aidrian.local.json');
  const result = run(t, tracked, ['7', '--json'], gh);
  assert.deepEqual([result.code, json(result).reason, json(result).local], [1, 'local', 'off'], 'tracked');
  const deleted = repo(t, { working, local: {} });
  deleted.record((state) => finished(state));
  deleted.git('add', '-f', '.aidrian.local.json');
  rmSync(path.join(deleted.dir, '.aidrian.local.json'));
  assert.deepEqual(reasonOf(t, deleted, gh), [1, 'local'], 'tracked, and gone from the disk');
  const otherCase = repo(t, { working, local: null });
  otherCase.record((state) => finished(state));
  writeFileSync(path.join(otherCase.dir, '.AIDRIAN.LOCAL.JSON'), '{}');
  otherCase.git('add', '-f', '.AIDRIAN.LOCAL.JSON');
  rmSync(path.join(otherCase.dir, '.AIDRIAN.LOCAL.JSON'));
  assert.deepEqual(reasonOf(t, otherCase, gh), [1, 'local'], 'tracked under another case');
});

test('the machine has not opted in: off (local), with no gh api user call, and a broken local file is named', (t) => {
  const off = repo(t, { local: 'off' });
  off.record((state) => finished(state));
  const result = run(t, off, ['7', '--json']);
  assert.deepEqual([result.code, json(result).reason, userCalls(result.calls)], [1, 'local', []]);
  const broken = repo(t, { local: { github: { autoMerge: 'yes' } } });
  broken.record((state) => finished(state));
  const human = run(t, broken, ['7']);
  assert.equal(human.code, 1);
  assert.match(human.out[0], /^auto-merge off for #7: this machine has not opted in/);
  assert.deepEqual(human.err, ['.aidrian.local.json: "github.autoMerge" must be { "enabled": true } or { "enabled": false }']);
});

test('another author\'s pull request is off (author), before the review; the login compares without case', (t) => {
  const r = repo(t);
  assert.deepEqual(reasonOf(t, r, { view: { author: { login: 'someone-else' } } }), [1, 'author'], 'no record: author still comes first');
  r.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, r, { view: { author: { login: 'someone-else' } } }), [1, 'author']);
  assert.deepEqual(reasonOf(t, r, { view: { author: { login: 'ADRIAN' } }, user: 'adrian' }), [0, null]);
});

test('review: no record, an outcome on an older head, an unfinished outcome, or an owed entry is off', (t) => {
  const r = repo(t);
  assert.deepEqual(reasonOf(t, r), [1, 'review'], 'no record');
  r.record((state) => finished(state, OLD));
  assert.deepEqual(reasonOf(t, r), [1, 'review'], 'an outcome on an older head');
  r.record((state) => finished(state, HEAD, 'dispatch'));
  assert.deepEqual(reasonOf(t, r), [1, 'review'], 'an outcome that has not finished');
  r.record((state) => {
    finished(state);
    state.pending.push({ kind: 'request', head: HEAD, at: '2026-11-03T14:10:00.000Z', by: 'the Human' });
  });
  assert.deepEqual(reasonOf(t, r), [1, 'review'], 'an entry still owed');
  r.record((state) => finished(state, HEAD, 'none_needed'));
  assert.deepEqual(reasonOf(t, r, { view: { files: [{ path: 'docs/guide.md', changeType: 'MODIFIED' }] } }), [1, 'review'], 'a none_needed record that names no plan reason, as one written before the reason was kept, waits for the Human');
});

// A `none_needed` outcome as the review step writes it for a pull request of only non-behaviour files: noteOutcome is
// the writer, so the gate reads what a real step leaves.
const ONLY_PROSE = 'only files that cannot change behaviour';
const noneNeeded = (state, head = HEAD, reasons = [ONLY_PROSE], depth = 'none', settings = PLANNED) =>
  noteOutcome(state, { status: 'none_needed', head, plan: { depth, reasons, flows: [], stages: [] }, settings });
const changing = (...paths) => ({ files: paths.map((path) => ({ path, changeType: 'MODIFIED' })), changedFiles: paths.length });
const reviewOf = (t, r, ghOptions) => {
  const result = run(t, r, ['7'], ghOptions);
  return [result.code, result.out[0]];
};
// A team's github.autoMerge with `unreviewedPaths`, and a branch's config.json with it and an optional `review` group.
const LISTED = ['README.md', 'guide/**', 'img/**'];
const listing = (paths = LISTED, extra = {}) => ({ ...TEAM, unreviewedPaths: paths, ...extra });
const policy = (autoMerge = listing(), review = null) => JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge }, ...(review === null ? {} : { review }) });
const onMain = (autoMerge, review) => ({ 'acme/notes@main:.aidrian/config.json': policy(autoMerge, review) });
const listed = (view, extra = {}) => ({ files: onMain(), view, ...extra });
const OFF = /^auto-merge off for #7: the review of head abcdef1 is `none_needed`, and /u;
const named = (file) => JSON.stringify(file).replaceAll('.', '\\.');

test('review: none_needed on the current head, of files the team lists in github.autoMerge.unreviewedPaths, is on', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  assert.deepEqual(reasonOf(t, r, listed(changing('README.md'))), [0, null], 'README.md');
  assert.deepEqual(reasonOf(t, r, listed(changing('README.md', 'guide/a.md', 'img/b.png', 'img/d.ico', 'img/e.webp', 'img/f.jpeg', 'img/g.gif'))), [0, null], 'listed prose and raster images');
  assert.deepEqual(reasonOf(t, r, { files: onMain(listing(), { nonBehaviour: ['**/*.md', '**/*.avif'] }), view: changing('README.md', 'img/c.avif') }), [0, null], 'an .avif the default branch\'s own list names');
  const human = run(t, r, ['7'], listed(changing('README.md')));
  assert.deepEqual([human.code, human.out], [0, ['auto-merge allowed for #7 at abcdef1, this check merges nothing: squash, delete the branch, keep the worktree']]);
});

test('review: none_needed for an earlier head, a missing record, or an owed review is off, as for a received review', (t) => {
  const r = repo(t);
  const docs = listed(changing('README.md'));
  assert.deepEqual(reviewOf(t, r, docs), [1, 'auto-merge off for #7: this machine holds no review record for it: run `aidrian pr review`']);
  r.record((state) => noneNeeded(state));
  assert.deepEqual(reasonOf(t, r, docs), [0, null], 'on the current head it is on, so each refusal below is its own');
  r.record((state) => noneNeeded(state, OLD));
  assert.deepEqual(reviewOf(t, r, docs), [1, 'auto-merge off for #7: the last review covered 1234567, not head abcdef1']);
  r.record((state) => noneNeeded(state, HEAD.slice(0, 7)));
  assert.deepEqual(reasonOf(t, r, docs), [1, 'review'], 'a prefix of the head');
  r.record((state) => {
    noneNeeded(state);
    state.pending.push({ kind: 'request', head: HEAD, at: '2026-11-03T14:10:00.000Z', by: 'the Human' });
  });
  assert.deepEqual(reviewOf(t, r, docs), [1, 'auto-merge off for #7: 1 review entry is still owed']);
  r.record((state) => {
    noneNeeded(state);
    state.passes['engine:codex-local'] = { head: OLD, carried: [{ title: 'T', file: 'a.js', severity: 'medium', settled_severity: 'medium', already_ruled: 'T', from: 'residual', residual: 'T: why' }] };
  });
  assert.match(reviewOf(t, r, docs)[1], /accepted residual "T: why" waived a finding above low severity/u, 'a held waiver holds a none_needed too');
});

test('review: none_needed whose plan reasons are not exactly only files that cannot change behaviour is off', (t) => {
  const r = repo(t);
  const docs = listed(changing('README.md'));
  r.record((state) => noneNeeded(state));
  assert.deepEqual(reasonOf(t, r, docs), [0, null], 'the exact reason is on');
  for (const [label, reasons] of [
    ['nothing to review', ['nothing to review']],
    ['a rule that lowered the depth', ['rule 1: none']],
    ['an extra reason beside it', [ONLY_PROSE, 'rule 1: none']],
    ['the reason twice', [ONLY_PROSE, ONLY_PROSE]],
    ['no reason', []],
    ['a reason in other words', ['only files that cannot change behaviour.']],
  ]) {
    r.record((state) => noneNeeded(state, HEAD, reasons));
    const [code, line] = reviewOf(t, r, docs);
    assert.equal(code, 1, label);
    assert.match(line, /is `none_needed`, and its plan's reasons are not exactly \["only files that cannot change behaviour"\]/u, label);
  }
  r.record((state) => {
    noneNeeded(state);
    state.outcome.reasons = ONLY_PROSE;
  });
  assert.deepEqual(reasonOf(t, r, docs), [1, 'review'], 'reasons that are no list');
  for (const depth of ['single', 'split', null]) {
    r.record((state) => noneNeeded(state, HEAD, [ONLY_PROSE], depth));
    const [code, line] = reviewOf(t, r, docs);
    assert.equal(code, 1, `depth ${depth}`);
    assert.match(line, /is `none_needed`, and its plan's depth is not `none`/u, `depth ${depth}`);
  }
});

test('review: only a file github.autoMerge.unreviewedPaths lists on both the default branch and the base takes the none_needed route', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  assert.deepEqual(reasonOf(t, r, listed(changing('README.md'))), [0, null], 'a listed file');
  const [code, line] = reviewOf(t, r, listed(changing('README.md', 'notes/a.md')));
  assert.equal(code, 1, 'a file the list does not name');
  assert.equal(line, 'auto-merge off for #7: the review of head abcdef1 is `none_needed`, and it changes "notes/a.md", which github.autoMerge.unreviewedPaths on acme/notes main does not list, so the merge waits for the Human');
  for (const [label, autoMerge] of [['no list', TEAM], ['an empty list', listing([])]]) {
    const [empty, said] = reviewOf(t, r, { files: onMain(autoMerge), view: changing('README.md') });
    assert.equal(empty, 1, label);
    assert.match(said, /and the team lists no github\.autoMerge\.unreviewedPaths on acme\/notes main, so the merge waits for the Human/u, label);
  }
  // The working copy, which is the head here, widens the list to every file; the default branch lists none.
  writeFileSync(path.join(r.dir, '.aidrian/config.json'), policy(listing(['**'])));
  assert.deepEqual(reasonOf(t, r, { files: onMain(TEAM), view: changing('README.md') }), [1, 'review'], 'a list on the head only');
  const feature = (main, base) => ({
    view: { ...changing('README.md'), baseRefName: 'feature' },
    files: { ...onMain(main), 'acme/notes@feature:.aidrian/config.json': policy(base) },
  });
  assert.deepEqual(reasonOf(t, r, feature(listing(), listing())), [0, null], 'listed on both');
  assert.match(reviewOf(t, r, feature(listing(), TEAM))[1], /lists no github\.autoMerge\.unreviewedPaths on acme\/notes feature/u, 'on the default branch, not the base');
  assert.match(reviewOf(t, r, feature(TEAM, listing()))[1], /lists no github\.autoMerge\.unreviewedPaths on acme\/notes main/u, 'on the base, not the default branch');
  assert.match(reviewOf(t, r, feature(listing(['guide/**']), listing()))[1], /it changes "README\.md", which github\.autoMerge\.unreviewedPaths on acme\/notes main does not list/u, 'each branch\'s list must name the file');
  assert.match(reviewOf(t, r, feature(listing(), listing(['guide/**'])))[1], /it changes "README\.md", which github\.autoMerge\.unreviewedPaths on acme\/notes feature does not list/u, 'the base\'s list must name the file too');
  assert.deepEqual(reasonOf(t, r, feature(listing(['re:^README\\.md$']), listing())), [0, null], 'a re: entry');
  assert.deepEqual(reasonOf(t, r, feature(listing(['re:README\\.md']), listing())), [0, null], 'a re: entry matches the whole path');
  assert.deepEqual(reasonOf(t, r, { files: onMain(listing(['re:README\\.md$'])), view: changing('prompts/README.md') }), [1, 'review'], 'a re: entry is anchored at both ends');
  assert.deepEqual(reasonOf(t, r, { files: onMain(listing(['README.md'])), view: changing('prompts/README.md') }), [1, 'review'], 'a glob matches the whole path');
});

test('github.autoMerge.unreviewedPaths is a list of globs: a bad entry is a config error, and the gate refuses on it', (t) => {
  for (const [value, problem] of [['README.md', 'must be a list of globs'], [[1], 'must be a list of globs'], [['README.md', 're:('], 'must be a list of globs, and it has re:\\(: Invalid regular expression'], [['README.md', 're:'], 'must be a list of globs, and it has re: with no expression']]) {
    const errors = [];
    const config = configFromText(JSON.stringify({ version: 1, github: { autoMerge: { unreviewedPaths: value } } }), '.aidrian/config.json', errors);
    assert.match(errors.join('\n'), new RegExp(`"github\\.autoMerge\\.unreviewedPaths" ${problem}`, 'u'), JSON.stringify(value));
    assert.deepEqual(config.github.autoMerge.unreviewedPaths, [], 'the default, an empty list');
  }
  const fine = [];
  assert.deepEqual(configFromText(JSON.stringify({ version: 1, github: { autoMerge: { unreviewedPaths: ['README.md', 're:^docs/'] } } }), '.aidrian/config.json', fine).github.autoMerge.unreviewedPaths, ['README.md', 're:^docs/']);
  assert.deepEqual(fine, []);
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  for (const [label, files] of [
    ['on the default branch', onMain(listing(['README.md', 're:(']))],
    ['on the base', { ...onMain(), 'acme/notes@feature:.aidrian/config.json': policy(listing(['re:['])) }],
  ]) {
    const [code, line] = reviewOf(t, r, { files, view: { ...changing('README.md'), baseRefName: label === 'on the base' ? 'feature' : 'main' } });
    assert.equal(code, 1, label);
    assert.match(line ?? '', /and the team's config cannot say which files may merge with no review \("\.aidrian\/config\.json on acme\/notes (?:main|feature): \\"github\.autoMerge\.unreviewedPaths\\" must be a list of globs/u, label);
  }
});

test('review: a listed file that is a dot path, a host instruction file, a guarded path, a test file, ignored, behaviour, or of an unsafe extension keeps a none_needed off', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const everything = (extra = {}) => onMain(listing(['**'], extra));
  assert.deepEqual(reasonOf(t, r, { files: everything(), view: changing('README.md') }), [0, null], 'the list of every file lets a plain one through');
  const refused = (file, pattern, files = everything()) => {
    const [code, line] = reviewOf(t, r, { files, view: changing('README.md', file) });
    assert.equal(code, 1, file);
    assert.match(line ?? '', OFF, file);
    assert.match(line, new RegExp(`it changes ${named(file)}, ${pattern}`, 'u'), file);
  };
  for (const file of ['.github/prompts/a.prompt.md', '.kiro/steering/a.md', '.changeset/a.md', '.vscode/a.md', 'docs/.md']) {
    refused(file, 'whose path has a folder or file name that starts with "\\.", which tools and AI hosts read as settings');
  }
  // Every host's instruction file is on GUARDED_PATHS (issue #256): the paths check refuses it first, and with
  // includeGuardedPaths on, this route still does.
  for (const file of ['GEMINI.md', 'docs/GEMINI.md', 'AGENTS.override.md', 'sub/AGENTS.override.md', 'CLAUDE.local.md', 'AGENT.md', 'QWEN.md', 'WARP.md', 'CRUSH.md', 'CONVENTIONS.md', 'sub/conventions.md', '.github/copilot-instructions.md', 'packages/x/.cursor/rules/a.md', '.cursorrules',
    '.opencode/a.md', 'packages/x/.opencode/plugins/a.js', 'opencode.jsonc', 'packages/x/opencode.json']) {
    assert.deepEqual(reasonOf(t, r, { files: everything(), view: changing('README.md', file) }), [1, 'paths'], file);
    refused(file, 'which instructs AI sessions', everything({ includeGuardedPaths: true }));
  }
  for (const file of ['CLAUDE.md', 'docs/AGENTS.md', 'skills/x/SKILL.md']) {
    refused(file, 'which instructs AI sessions', everything({ includeGuardedPaths: true }));
  }
  for (const file of ['test/a.md', 'pkg/tests/a.md', 'a.test.md', 'b.spec.md', 'pkg/__tests__/a.md', 'spec/a.md', 'docs/fixtures/a.md', 'src/__fixtures__/a.md', 'testdata/a.md', 'golden/a.md', 'pkg/goldens/a.png']) {
    refused(file, 'a test file, fixture, or golden file, which a test reads');
  }
  for (const file of ['package-lock.json', 'vendor/x.go', 'web/app.min.js', '__snapshots__/a.snap']) {
    refused(file, 'which the default branch\'s review\\.ignore lists, so no review read it');
  }
  refused('src/app.js', 'which the default branch\'s review\\.nonBehaviour does not list');
  for (const file of ['notes.txt', 'docs/a.mdx', 'logo.svg', 'docs/page.html', 'LICENSE', 'docs/conf.py']) {
    refused(file, 'whose extension is not one a merge with no review may change \\(\\.md, \\.png, \\.jpg, \\.jpeg, \\.gif, \\.webp, \\.avif, \\.ico\\)', onMain(listing(['**']), { nonBehaviour: ['**'] }));
  }
  const [code, line] = reviewOf(t, r, { files: everything(), view: { files: [{ path: 'README.md', changeType: 'CHANGED' }], changedFiles: 1 } });
  assert.equal(code, 1, 'a type change');
  assert.match(line, /it changes "README\.md" as CHANGED, a type change, which may make it a link or a submodule/u);
  const [copied, why] = reviewOf(t, r, { files: everything(), view: { files: [{ path: 'README.md', changeType: 'COPIED' }], changedFiles: 1 } });
  assert.equal(copied, 1, 'a copy');
  assert.match(why, /it adds "README\.md" as a copy of another file, which gh does not name/u);
  // A rename is judged by both its paths, each by every rule above.
  const renaming = (from, to) => reviewOf(t, r, { files: onMain(), view: { files: [{ path: to, changeType: 'RENAMED' }], changedFiles: 1 }, restFiles: [{ filename: to, status: 'renamed', previous_filename: from }] });
  assert.deepEqual(renaming('guide/a.md', 'guide/b.md')[0], 0, 'a rename between two listed files');
  assert.match(renaming('src/app.js', 'guide/b.md')[1], /it changes "src\/app\.js", which the default branch's review\.nonBehaviour does not list/u, 'renamed out of code');
  assert.match(renaming('guide/a.md', 'notes/b.md')[1], /it changes "notes\/b\.md", which github\.autoMerge\.unreviewedPaths on acme\/notes main does not list/u, 'renamed to an unlisted path');
});

// A finished review stands only under the review settings it was planned under (#257): the review step records its
// base branch and the digest of that branch's `review` group, and the gate reads both branches' groups from GitHub now.
const PAY_FLOW = { pay: { files: ['src/pay/**'] } };
const SPLIT_RULE = [{ when: { anyFiles: ['src/**'] }, depth: 'split' }];
const AGAIN = 'run `aidrian pr review` again, which plans the review under the settings the branches hold now';
// A visual target whose widths and locales ask for 63 images per route, past the limit of 60.
const TOO_MANY_IMAGES = { platform: 'web', targets: [{ files: ['src/**'], routes: ['/'] }], viewports: [320, 360, 390, 414, 768, 1024, 1280], locales: ['en', 'el', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'sv'] };
const settingsGate = (t, r, ghOptions) => {
  const result = run(t, r, ['7', '--json'], ghOptions, { asIs: true });
  return [result.code, json(result).reason, json(result).why];
};
const onFeature = (main, base) => ({ view: { baseRefName: 'feat/stack' }, files: { ...onMain(TEAM, main), 'acme/notes@feat/stack:.aidrian/config.json': policy(TEAM, base) } });

test('review: a received review planned under other review settings than the default branch or the base holds now is off, naming the keys (#257)', (t) => {
  for (const review of [{ flows: PAY_FLOW }, { rules: SPLIT_RULE }]) {
    const errors = [];
    checkReview(review, 'c', errors);
    assert.deepEqual(errors, [], 'a setting the checker keeps');
  }
  // process-proof: the gate reads the committed team policy and this machine's switch from a real checkout before it compares a received review's settings.
  const r = repo(t);
  r.record((state) => finished(state));
  assert.deepEqual(settingsGate(t, r), [0, null, null], 'planned under main as main holds it now');
  assert.deepEqual(settingsGate(t, r, { files: onMain(TEAM, { flows: PAY_FLOW }) }),
    [1, 'review', `the review of head abcdef1 is \`received\`, and it was planned under other review settings than main holds now (review.flows): ${AGAIN}`], 'the default branch added a flow');
  assert.deepEqual(settingsGate(t, r, { files: onMain(TEAM, { rules: SPLIT_RULE, flows: PAY_FLOW }) })[2],
    `the review of head abcdef1 is \`received\`, and it was planned under other review settings than main holds now (review.flows, review.rules): ${AGAIN}`, 'every key that moved');
  // A setting the checker leaves out hashes as its default, so an error in the group refuses whatever the digest says.
  assert.match(settingsGate(t, r, { files: onMain(TEAM, { flows: [] }) })[2] ?? '',
    /is `received`, and the review settings of main have an error \(\.aidrian\/config\.json: "review\.flows" must be an object\), so the ones it was planned under cannot be confirmed: fix the config on main, then run `aidrian pr review` again/u, 'a review.flows that is no object, which hashes as no flows');
  // An error whose line quotes no key, as a visual target past the image limit words it: the checker drops the whole
  // visual group, which then hashes as the default a review planned before it was added holds.
  assert.match(settingsGate(t, r, { files: onMain(TEAM, { visual: TOO_MANY_IMAGES }) })[2] ?? '',
    /is `received`, and the review settings of main have an error \(\.aidrian\/config\.json: review\.visual\.targets\[0\] asks for 63 images per route/u, 'a visual target past the image limit');
  // A feature base: planned under its settings, which are not the default branch's.
  r.record((state) => finished(state, HEAD, 'received', plannedUnder({ flows: PAY_FLOW }, 'feat/stack')));
  assert.deepEqual(settingsGate(t, r, onFeature(undefined, { flows: PAY_FLOW })),
    [1, 'review', `the review of head abcdef1 is \`received\`, and the review settings of feat/stack are not the ones main holds (review.flows), and a review run again plans under feat/stack's alone: make the review settings of feat/stack and main agree, then ${AGAIN}`], 'a feature base whose settings the default branch does not hold: no rerun helps until they agree');
  assert.deepEqual(settingsGate(t, r, onFeature({ flows: PAY_FLOW }, { flows: PAY_FLOW })), [0, null, null], 'both branches hold the settings it was planned under');
  assert.deepEqual(settingsGate(t, r, onFeature({ flows: PAY_FLOW }, undefined))[2],
    `the review of head abcdef1 is \`received\`, and the review settings of feat/stack are not the ones main holds (review.flows), and a review run again plans under feat/stack's alone: make the review settings of feat/stack and main agree, then ${AGAIN}`, 'the base dropped the flow main holds: no rerun helps until they agree');
  // Planned under the base's settings, which the base changed since and the default branch still holds: a rerun would
  // plan under the base's new ones, which main does not hold, so the branches' disagreement is named first.
  r.record((state) => finished(state, HEAD, 'received', plannedUnder(undefined, 'feat/stack')));
  assert.deepEqual(settingsGate(t, r, onFeature(undefined, { flows: PAY_FLOW }))[2],
    `the review of head abcdef1 is \`received\`, and the review settings of feat/stack are not the ones main holds (review.flows), and a review run again plans under feat/stack's alone: make the review settings of feat/stack and main agree, then ${AGAIN}`, 'the base moved, main did not');
  r.record((state) => {
    finished(state, HEAD, 'received', plannedUnder(undefined, 'feat/stack'));
    delete state.outcome.settings;
  });
  assert.match(settingsGate(t, r, onFeature(undefined, { flows: PAY_FLOW }))[2] ?? '', /and the review settings of feat\/stack are not the ones main holds/u, 'a record with no settings, on branches that disagree');
  // Planned under main, and the pull request's base is now a feature branch with the same settings.
  r.record((state) => finished(state));
  assert.deepEqual(settingsGate(t, r, onFeature(undefined, undefined))[2],
    `the review of head abcdef1 is \`received\`, and it was planned under the review settings of main, and the pull request's base is feat/stack: ${AGAIN}`, 'a base it was not planned under');
});

test('review: a none_needed review planned under other review settings is off too, a feature base included (#257)', (t) => {
  // process-proof: the gate reads the committed team policy and this machine's switch from a real checkout before it compares a none_needed review's settings.
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const docs = (files, view = {}) => ({ files, view: { ...changing('README.md'), ...view } });
  assert.deepEqual(settingsGate(t, r, docs(onMain())), [0, null, null], 'unchanged');
  assert.deepEqual(settingsGate(t, r, docs(onMain(listing(), { rules: SPLIT_RULE }))),
    [1, 'review', `the review of head abcdef1 is \`none_needed\`, and it was planned under other review settings than main holds now (review.rules): ${AGAIN}`], 'a rule added on the default branch');
  const feature = { ...onMain(), 'acme/notes@feature:.aidrian/config.json': policy(listing(), { flows: PAY_FLOW }) };
  r.record((state) => noneNeeded(state, HEAD, [ONLY_PROSE], 'none', plannedUnder({ flows: PAY_FLOW }, 'feature')));
  assert.deepEqual(settingsGate(t, r, docs(feature, { baseRefName: 'feature' })),
    [1, 'review', `the review of head abcdef1 is \`none_needed\`, and the review settings of feature are not the ones main holds (review.flows), and a review run again plans under feature's alone: make the review settings of feature and main agree, then ${AGAIN}`], 'a feature base');
});

test('review: a record with no review settings is off, and a carried review planned under the settings both branches hold passes (#257)', (t) => {
  // process-proof: the gate reads the committed team policy and this machine's switch from a real checkout before it judges a record with no settings or a carried one.
  const r = repo(t);
  r.record((state) => {
    finished(state);
    delete state.outcome.settings;
  });
  assert.deepEqual(settingsGate(t, r), [1, 'review', `the review of head abcdef1 is \`received\`, and its record holds no review settings it was planned under, as a review recorded before the gate compared them: ${AGAIN}`]);
  r.record((state) => {
    noneNeeded(state);
    delete state.outcome.settings;
  });
  assert.deepEqual(settingsGate(t, r, { files: onMain(), view: changing('README.md') })[1], 'review', 'a none_needed with none');
  r.record((state) => {
    finished(state);
    Object.assign(state.outcome, { carried_from: OLD, carried_base: BASE_TIP });
  });
  assert.deepEqual(settingsGate(t, r), [0, null, null], 'a carried review under the settings main holds');
  assert.deepEqual(settingsGate(t, r, { files: onMain(TEAM, { flows: PAY_FLOW }) })[1], 'review', 'and off once main moved');
});

test('the review group`s own errors are the lines checkReview added, whatever words they use, and no other group`s (#257)', () => {
  const invalid = [{ flows: [] }, { visual: TOO_MANY_IMAGES }, { productFeedback: { auto: true } }, { rules: [{ depth: 'deep' }] }, { nope: 1 }, 'no object'];
  for (const review of invalid) {
    const errors = ['another group`s line'];
    const out = checkReview(review, 'c', errors);
    assert.ok(errors.length > 1, `${JSON.stringify(review)} is invalid`);
    assert.deepEqual(reviewErrorsOf(out), errors.slice(1), JSON.stringify(review));
  }
  const errors = [];
  const config = configFromText(JSON.stringify({ version: 1, github: { maxReviewRounds: 'x' }, review: { visual: TOO_MANY_IMAGES } }), '.aidrian/config.json', errors);
  assert.equal(errors.length, 2, 'one line of github, one of review');
  assert.deepEqual(reviewErrorsOf(config.review), errors.filter((line) => line.includes('images per route')), 'the gate reads the review group`s line alone');
  assert.deepEqual(reviewErrorsOf(configFromText(JSON.stringify({ version: 1 }), '.aidrian/config.json').review), [], 'a config with no review group has none');
  const main = configFromText(JSON.stringify({ version: 1, review: { visual: TOO_MANY_IMAGES } }), '.aidrian/config.json');
  assert.match(settingsProblem({ status: 'received', head: HEAD, settings: PLANNED }, { policies: { main: 'main', policy: main, basePolicy: main, unreadOn: [] }, base: 'main' }) ?? '', /have an error \(\.aidrian\/config\.json: review\.visual\.targets\[0\] asks for 63 images/u, 'which settingsProblem refuses on, with no errors list beside it');
});

test('settingsProblem refuses a branch whose config.json could not be read, and an outcome it cannot compare (#257)', () => {
  const main = configFromText(policy(TEAM), '.aidrian/config.json');
  const outcome = { status: 'received', head: HEAD, settings: PLANNED };
  const policies = (over = {}) => ({ main: 'main', policy: main, basePolicy: main, unreadOn: [], ...over });
  assert.equal(settingsProblem(outcome, { policies: policies(), base: 'main' }), null);
  assert.match(settingsProblem(outcome, { policies: policies({ unreadOn: ['main'] }), base: 'main' }) ?? '', /the review settings of main could not be read from its config\.json/u, 'a branch whose config did not parse');
  assert.match(settingsProblem(outcome, { policies: policies({ policy: DEFAULTS, basePolicy: DEFAULTS }), base: 'main' }) ?? '', /could not be read/u, 'the defaults a failed read gives');
  const stacked = { ...outcome, settings: { ...PLANNED, branch: 'feature' } };
  assert.match(settingsProblem(stacked, { policies: policies({ unreadOn: ['feature'] }), base: 'feature' }) ?? '', /the review settings of feature could not be read/u, 'the base too');
  assert.match(settingsProblem(outcome, { policies: null, base: 'main' }) ?? '', /could not be read/u, 'no policies');
  assert.match(settingsProblem(outcome, { policies: policies(), base: null }) ?? '', /could not be read/u, 'no base');
  assert.match(settingsProblem({ ...outcome, settings: { ...PLANNED, digest: 'x' } }, { policies: policies(), base: 'main' }) ?? '', /holds no review settings/u, 'a digest of another shape');
});

test('review: files are sorted by the default branch\'s review lists, built-in or its own, never the head\'s or the base\'s', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const all = listing(['**']);
  assert.deepEqual(reasonOf(t, r, { files: onMain(all), view: changing('README.md') }), [0, null], 'the built-in lists');
  // The built-in review.nonBehaviour names no docs/ folder, so a docs site's config is behaviour, refused before its
  // extension is looked at.
  assert.match(reviewOf(t, r, { files: onMain(all), view: changing('docs/conf.py') })[1] ?? '', /it changes "docs\/conf\.py", which the default branch's review\.nonBehaviour does not list/u, 'docs/conf.py under the built-in list');
  assert.deepEqual(reasonOf(t, r, { files: onMain(all, { nonBehaviour: ['docs/**'] }), view: changing('docs/a.md') }), [0, null], 'its own list');
  assert.match(reviewOf(t, r, { files: onMain(all, { nonBehaviour: ['docs/**'] }), view: changing('README.md') })[1], /it changes "README\.md", which the default branch's review\.nonBehaviour does not list/u, 'its own list leaves README.md out');
  writeFileSync(path.join(r.dir, '.aidrian/config.json'), policy(all, { nonBehaviour: ['**'] }));
  assert.deepEqual(reasonOf(t, r, { files: onMain(all, { nonBehaviour: ['docs/**'] }), view: changing('src/app.md') }), [1, 'review'], 'the head widens its own list');
  const feature = { view: { ...changing('src/app.md'), baseRefName: 'feature' }, files: { ...onMain(all, { nonBehaviour: ['docs/**'] }), 'acme/notes@feature:.aidrian/config.json': policy(all, { nonBehaviour: ['**'] }) } };
  assert.deepEqual(reasonOf(t, r, feature), [1, 'review'], 'a feature base widens its list');
  assert.match(reviewOf(t, r, { files: onMain(all, { ignore: ['src/**'], nonBehaviour: ['docs/**'] }), view: changing('docs/a.md', 'src/app.md') })[1], /it changes "src\/app\.md", which the default branch's review\.ignore lists/u, 'an ignored file beside prose');
  const badMain = { view: { ...changing('README.md'), baseRefName: 'feature' }, files: { ...onMain(all, { nonBehaviour: ['**/*.md', 're:('] }), 'acme/notes@feature:.aidrian/config.json': policy(all) } };
  assert.match(reviewOf(t, r, badMain)[1] ?? '', /the default branch's config cannot say which files cannot change behaviour/u, 'a bad list on the default branch, whatever the base says');
  for (const [label, review] of [['a review group that is no object', 5], ['a nonBehaviour that is no list', { nonBehaviour: '**' }], ['an ignore that is no list', { ignore: [1] }], ['a bad regular expression', { nonBehaviour: ['re:('] }], ['a bad regular expression in ignore', { ignore: ['re:[a'] }], ['a misspelt key', { nonBehavior: ['**'] }]]) {
    const [broken, said] = reviewOf(t, r, { view: changing('README.md'), files: onMain(all, review) });
    assert.equal(broken, 1, label);
    assert.match(said ?? '', /is `none_needed`, and the default branch's config cannot say which files cannot change behaviour \("\.aidrian\/config\.json: (?:unknown key )?\\"review/u, label);
  }
});

test('review.ignore and review.nonBehaviour check their re: entries, so a bad one is a config error, never a crash', () => {
  for (const key of ['ignore', 'nonBehaviour']) {
    const errors = [];
    const config = configFromText(JSON.stringify({ version: 1, review: { [key]: ['docs/**', 're:('] } }), '.aidrian/config.json', errors);
    assert.match(errors.join('\n'), new RegExp(`"review\\.${key}" has re:\\(`, 'u'), key);
    assert.deepEqual(config.review[key], ['docs/**'], `${key} keeps the team's valid entries, never the built-in list`);
    const fine = [];
    assert.deepEqual(configFromText(JSON.stringify({ version: 1, review: { [key]: ['re:^docs/'] } }), '.aidrian/config.json', fine).review[key], ['re:^docs/'], key);
    assert.deepEqual(fine, [], key);
  }
});

test('a bad re: entry in review.nonBehaviour never widens the list: a code file stays behaviour, and the plan is no none_needed', () => {
  const errors = [];
  const { review } = configFromText(JSON.stringify({ version: 1, review: { nonBehaviour: ['README.md', 're:^a\\-b$'] } }), '.aidrian/config.json', errors);
  assert.match(errors.join('\n'), /"review\.nonBehaviour" has re:\^a\\-b\$/u);
  assert.deepEqual(review.nonBehaviour, ['README.md']);
  const sorted = classify([{ file: 'docs/conf.py', added: 1, removed: 0 }], review);
  assert.deepEqual(sorted.behaviour, ['docs/conf.py']);
  assert.equal(evaluateRules([], ['docs/conf.py'], sorted).depth, 'single');
});

test('review: past gh pr view`s 100 files, a none_needed is judged on the whole paged list', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const docs = Array.from({ length: 100 }, (_, i) => `guide/f-${String(i).padStart(3, '0')}.md`);
  const view = { files: docs.map((path) => ({ path, changeType: 'MODIFIED' })), changedFiles: 101 };
  const rest = (last, status = 'modified') => [...docs.map((filename) => ({ filename, status: 'modified' })), { filename: last, status }];
  const [code, line] = reviewOf(t, r, listed(view, { restFiles: rest('src/app.js') }));
  assert.equal(code, 1, 'the 101st file is code');
  assert.match(line, /it changes "src\/app\.js", which/u);
  assert.deepEqual(reasonOf(t, r, listed(view, { restFiles: rest('guide/f-100.md') })), [0, null], 'all 101 are listed docs');
  assert.deepEqual(reasonOf(t, r, listed(view, { restFiles: rest('guide/f-100.md', 'changed') })), [1, 'review'], 'a REST status of changed');
  assert.deepEqual(reasonOf(t, r, listed(view, { restFiles: rest('guide/f-100.md', 'removed') })), [0, null], 'a removed file');
});

test('review: none_needed on the head leaves every other refusal standing', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const docs = changing('README.md');
  assert.deepEqual(reasonOf(t, r, listed(docs)), [0, null], 'the same pull request with none of these is on, so each refusal below is its own');
  assert.deepEqual(reasonOf(t, r, { files: onMain(listing(['**'])), view: changing('AGENTS.md') }), [1, 'paths'], 'a guarded prose file');
  assert.deepEqual(reasonOf(t, r, listed({ ...docs, reviewDecision: 'CHANGES_REQUESTED' })), [1, 'review'], 'changes requested');
  assert.deepEqual(reasonOf(t, r, listed({ ...docs, latestReviews: [{ author: { login: 'lead' }, state: 'CHANGES_REQUESTED' }] })), [1, 'review'], 'a latest review that requests changes');
  assert.deepEqual(reasonOf(t, r, listed({ ...docs, author: { login: 'someone-else' } })), [1, 'author'], 'another author');
  assert.deepEqual(reasonOf(t, r, listed(docs, { comments: { issues: [{ user: { login: 'mallory' }, author_association: 'NONE' }] } })), [1, 'outsider'], 'an outsider\'s comment');
  assert.deepEqual(reasonOf(t, repo(t, { local: 'off' }), listed(docs)), [1, 'local'], 'a machine that has not opted in');
});

// A project in `folder` below the root of a temporary repository (never a real one, and no GIT_DIR), whose working copy
// commits `config`, with a `none_needed` record on HEAD. The machine's switch is set on the project object the gate
// reads, so no local file is written: { project }.
function projectBelow(t, folder, config) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-auto-merge-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  const below = path.join(dir, folder);
  mkdirSync(path.join(below, '.aidrian'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  writeFileSync(path.join(below, '.aidrian/config.json'), config);
  git('add', `${folder}/.aidrian/config.json`);
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  const project = { ...projectAt(below), localAutoMerge: 'on' };
  const state = emptyState(7, 'acme/notes');
  noneNeeded(state);
  writeLocalState(project, state);
  return { project };
}

test('review: a project below the root matches unreviewedPaths from its own folder, and refusals read the repository path too', (t) => {
  const below = projectBelow(t, 'apps/web', policy());
  const own = (autoMerge, folder = 'apps/web') => ({ [`acme/notes@main:${folder}/.aidrian/config.json`]: policy(autoMerge) });
  assert.deepEqual(reasonOf(t, below, { files: own(listing()), view: changing('apps/web/README.md') }), [0, null], 'README.md from the project root');
  assert.deepEqual(reasonOf(t, below, { files: own(listing(['apps/web/README.md'])), view: changing('apps/web/README.md') }), [1, 'review'], 'a list entry is a path from the project root, not the repository');
  const lifted = listing(['**'], { includeGuardedPaths: true });
  const [guarded, why] = reviewOf(t, below, { files: own(lifted), view: changing('apps/web/.claude/notes.md') });
  assert.equal(guarded, 1, 'a guarded folder at the project root, with includeGuardedPaths on');
  assert.match(why, /it changes "apps\/web\/\.claude\/notes\.md", which instructs AI sessions/u);

  const dotted = projectBelow(t, '.x/web', policy());
  assert.deepEqual(reasonOf(t, dotted, { files: own(listing(), '.x/web'), view: changing('.x/web/guide/a.md') }), [1, 'review'], 'a dot folder above the project root');
  assert.match(reviewOf(t, dotted, { files: own(listing(), '.x/web'), view: changing('.x/web/README.md') })[1], /it changes "\.x\/web\/README\.md", whose path has a folder or file name that starts with "\."/u);

  for (const folder of ['fixtures/consumer', 'tests/consumer', 'golden/consumer', 'test/consumer', 'pkg/__fixtures__/consumer']) {
    const nested = projectBelow(t, folder, policy());
    const [code, line] = reviewOf(t, nested, { files: own(listing(), folder), view: changing(`${folder}/README.md`) });
    assert.equal(code, 1, `a test or fixture folder above the project root: ${folder}`);
    assert.match(line ?? '', new RegExp(`it changes ${JSON.stringify(`${folder}/README.md`).replaceAll('.', '\\.')}, a test file, fixture, or golden file, which a test reads`, 'u'), folder);
  }

  const plugin = projectBelow(t, 'plugins/aidrian', policy());
  const [repoGuarded, said] = reviewOf(t, plugin, { files: own(lifted, 'plugins/aidrian'), view: changing('plugins/aidrian/skills/x/a.md') });
  assert.equal(repoGuarded, 1, 'a file guarded by its repository path alone, with includeGuardedPaths on');
  assert.match(said, /it changes "plugins\/aidrian\/skills\/x\/a\.md", which instructs AI sessions/u);
});

test('reviewProblem: a none_needed is judged on the forge\'s files from the project root, and with no lists it is off', () => {
  const state = { pending: [], passes: {}, outcome: { status: 'none_needed', head: HEAD, reasons: [ONLY_PROSE], depth: 'none' } };
  const review = { ignore: [], nonBehaviour: ['docs/**'] };
  const lists = [['acme/notes main', ['docs/**']]];
  const at = (...paths) => paths.map((path) => ({ path, changeType: 'MODIFIED' }));
  const startDocs = { docs: ['apps/web/docs/rules.md'], folder: 'apps/web/.aidrian/knowledge' };
  const regular = (sha) => ({ sha, tree: [{ path: 'apps', type: 'tree', mode: '040000', sha: 'apps' }, { path: 'web', type: 'tree', mode: '040000', sha: 'web' }, { path: 'docs', type: 'tree', mode: '040000', sha: 'docs' }, { path: 'a.md', type: 'blob', mode: sha === 'docs' ? '100644' : '120000', sha: 'f' }], truncated: false });
  const judged = (files, extra = {}) => reviewProblem(state, HEAD, { files: at(...files), prefix: 'apps/web/', review, lists, startDocs, tree: regular, ...extra });
  assert.equal(judged(['apps/web/docs/a.md']), null, 'a path from the project root');
  assert.match(judged(['docs/a.md']) ?? '', /it changes "docs\/a\.md", outside this project's folder/u);
  assert.match(judged(['apps/web/src/a.md']) ?? '', /it changes "apps\/web\/src\/a\.md", which the default branch's review\.nonBehaviour does not list/u);
  assert.match(judged(['apps/web/docs/.github/a.md']) ?? '', /starts with "\."/u, 'a dot folder below the project root');
  assert.match(judged(['apps/web/docs/AGENTS.override.md']) ?? '', /which instructs AI sessions/u, 'a host name below the project root');
  assert.match(judged(['apps/web/.github/in\ufb06ructions/a.md']) ?? '', /which instructs AI sessions/u, 'a guarded folder by its fold');
  assert.match(judged(['apps/web/docs/rules.md']) ?? '', /a knowledge doc the start hook loads into every session/u, 'an always doc');
  assert.match(judged(['apps/web/docs/a.md'], { startDocs: 'x.json: invalid JSON' }) ?? '', /the default branch's knowledge cannot say which docs the start hook loads into every session \(x\.json: invalid JSON\)/u);
  assert.match(judged(['apps/web/docs/a.md'], { startDocs: undefined }) ?? '', /has not read what the start hook loads/u, 'no start docs: off');
  assert.match(judged(['apps/web/docs/a.md'], { tree: undefined }) ?? '', /cannot read the head's tree/u, 'no tree reader: off');
  assert.match(judged(['apps/web/docs/a.md'], { tree: (sha) => ({ ...regular(sha), tree: regular(sha).tree.map((entry) => ({ ...entry, mode: entry.type === 'blob' ? '120000' : entry.mode })) }) }) ?? '', /a symbolic link at the head/u);
  assert.match(reviewProblem(state, HEAD) ?? '', /^the review of head abcdef1 is `none_needed`/u, 'no file list or lists: as before');
  assert.match(judged([]) ?? '', /nothing was reviewed/u, 'an empty file list');
  assert.match(judged(['apps/web/docs/a.md'], { lists: [['acme/notes main', ['docs/**']], ['acme/notes feature', []]] }) ?? '', /lists no github\.autoMerge\.unreviewedPaths on acme\/notes feature/u);
});

test('a config like this repository\'s, listing its plain README files in github.autoMerge.unreviewedPaths, passes config check', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-auto-merge-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.aidrian'));
  const unreviewedPaths = ['README.md', 'examples/consumer/README.md'];
  const own = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '.aidrian/config.json'), 'utf8'));
  own.github.autoMerge = { ...own.github.autoMerge, unreviewedPaths };
  writeFileSync(path.join(root, '.aidrian/config.json'), JSON.stringify(own));
  const { config, errors } = loadConfig(projectAt(root));
  assert.deepEqual(errors, []);
  assert.deepEqual(config.github.autoMerge.unreviewedPaths, unreviewedPaths);
});

test('review: a record for another repository with the same number is not this pull request\'s', (t) => {
  const r = repo(t);
  r.record((state) => finished(state), 'upstream/notes');
  assert.deepEqual(reasonOf(t, r), [1, 'review']);
});

test('the first failing reason wins, in the order team, checks, paths, local, author, outsider, review', (t) => {
  const r = repo(t, { local: 'off' });
  const stranger = { user: { login: 'mallory' }, author_association: 'NONE' };
  const everything = {
    view: { author: { login: 'someone-else' }, files: [{ path: 'AGENTS.md', changeType: 'MODIFIED' }], latestReviews: [{ author: { login: 'lead' }, state: 'CHANGES_REQUESTED' }] },
    comments: { issues: [stranger] },
  };
  const named = (files) => ({ ...everything, files: { 'acme/notes@main:.aidrian/config.json': files } });
  assert.equal(reasonOf(t, r, named(configText({ ...TEAM, allow: false })))[1], 'team');
  assert.equal(reasonOf(t, r, named(configText(TEAM, {})))[1], 'checks');
  assert.equal(reasonOf(t, r, everything)[1], 'paths');
  const noPaths = { ...everything, view: { ...everything.view, files: [{ path: 'src/app.js', changeType: 'MODIFIED' }] } };
  assert.equal(reasonOf(t, r, noPaths)[1], 'local');
  const on = repo(t);
  assert.equal(reasonOf(t, on, noPaths)[1], 'author');
  const own = { ...noPaths, view: { ...noPaths.view, author: { login: 'adrian' } } };
  assert.equal(reasonOf(t, on, own)[1], 'outsider');
  assert.equal(reasonOf(t, on, { ...own, comments: {} })[1], 'review');
});

test('a comment, review, or inline comment by anyone outside the repository is off (outsider), except the review bot', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const mallory = { user: { login: 'mallory' }, author_association: 'NONE' };
  for (const key of ['issues', 'reviews', 'pulls']) {
    assert.deepEqual(reasonOf(t, r, { comments: { [key]: [mallory] } }), [1, 'outsider'], key);
    for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', undefined]) {
      assert.deepEqual(reasonOf(t, r, { comments: { [key]: [{ user: { login: 'mallory' }, author_association: association }] } }), [1, 'outsider'], `${key} ${association}`);
    }
    for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
      assert.deepEqual(reasonOf(t, r, { comments: { [key]: [{ user: { login: 'lead' }, author_association: association }] } }), [0, null], `${key} ${association}`);
    }
  }
  assert.match(run(t, r, ['7'], { comments: { pulls: [mallory] } }).out[0], /^auto-merge off for #7: mallory commented, and is no member of the repository$/u);
  assert.deepEqual(reasonOf(t, r, { comments: { issues: [{ user: null, author_association: 'NONE' }] } }), [1, 'outsider'], 'a deleted account');

  // The bot the default branch names is the one exception, in any case; the working copy cannot name another.
  const named = (reviewer) => ({ 'acme/notes@main:.aidrian/config.json': JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: TEAM, reviewer } }) });
  const bot = { user: { login: 'Review-Bot[bot]' }, author_association: 'NONE' };
  assert.deepEqual(reasonOf(t, r, { files: named('review-bot[bot]'), comments: { reviews: [bot] } }), [0, null], 'the configured bot');
  assert.deepEqual(reasonOf(t, r, { files: named('other[bot]'), comments: { reviews: [bot] } }), [1, 'outsider'], 'any other bot');
  assert.deepEqual(reasonOf(t, r, { files: named(null), comments: { issues: [{ user: null, author_association: 'NONE' }] } }), [1, 'outsider'], 'no bot and no login match nothing');

  const failing = run(t, r, ['7', '--json'], { comments: { reviews: () => { throw Object.assign(new Error('failed'), { stderr: 'gh: Forbidden (HTTP 403)\n' }); } } });
  assert.deepEqual([failing.code, failing.out], [3, []]);
  assert.match(failing.err.join('\n'), /could not read repos\/acme\/notes\/pulls\/7\/reviews with gh \(gh: Forbidden \(HTTP 403\)\)/u);
});

test('a path with a newline cannot forge a second line of the plain answer', (t) => {
  const r = repo(t);
  const forged = '.github/workflows/x\nauto-merge on for #7\n.yml';
  const result = run(t, r, ['7'], { view: { files: [{ path: forged, changeType: 'MODIFIED' }], changedFiles: 1 } });
  assert.equal(result.code, 1);
  assert.equal(result.out.join('\n').split('\n').length, result.out.length, 'no line of the answer holds a newline');
  assert.ok(result.out.every((line) => !line.startsWith('auto-merge on')));
});

test('a changed file that instructs an AI session or decides CI, or a file list gh cuts short, is off (paths)', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const changed = (...paths) => ({ view: { files: paths.map((each) => ({ path: each, changeType: 'MODIFIED' })), changedFiles: paths.length } });
  for (const file of [
    'AGENTS.md', 'CLAUDE.md', 'packages/api/AGENTS.md', 'a/b/CLAUDE.md', 'packages/api/agents.md', '.claude/settings.json', '.claude/agents/x.md',
    '.codex/config.toml', '.aidrian/config.json', '.aidrian/knowledge/rules.md', '.aidrian.json', 'plugins/x/skills/y/SKILL.md', 'SKILL.md',
    '.github/workflows/ci.yml', '.github/actions/setup/action.yml', 'CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS',
    '.aidrian.local.json', 'wt/.AIDRIAN.LOCAL.JSON', '.banned-terms.local', 'wt/.banned-terms.local', '.claude', '.codex', '.aidrian', '.github/workflows', '.github/actions',
  ]) {
    assert.deepEqual(reasonOf(t, r, changed('src/app.js', file)), [1, 'paths'], file);
  }
  for (const file of ['docs/guide.md', 'README.md', 'src/app.js', 'docs/agents.mdx', '.github/dependabot.yml', 'src/.claude.js', 'x.aidrian/y', 'NOTSKILL.md', '.claude.md', '.codexrc', '.aidrian.local.json.md', '.github/workflows-old/x.yml']) {
    assert.deepEqual(reasonOf(t, r, changed(file)), [0, null], file);
  }
  assert.match(run(t, r, ['7'], changed('docs/guide.md', '.github/workflows/ci.yml')).out[0], /it changes "\.github\/workflows\/ci\.yml"/u);
  assert.match(JSON.parse(run(t, r, ['7', '--json'], changed('.github/workflows/ci.yml')).out[0]).why, /it changes "\.github\/workflows\/ci\.yml"/u, 'the JSON says why too');
  assert.equal(JSON.parse(run(t, r, ['7', '--json'], changed('docs/guide.md')).out[0]).why, null, 'and nothing when on');
  for (const changeType of ['ADDED', 'CHANGED', 'COPIED', 'DELETED', 'MODIFIED']) {
    assert.deepEqual(reasonOf(t, r, { view: { files: [{ path: 'docs/guide.md', changeType }] } }), [0, null], changeType);
  }
  for (const changeType of ['RENAMED', '', null, undefined]) {
    assert.deepEqual(reasonOf(t, r, { view: { files: [{ path: 'docs/guide.md', changeType }] } }), [1, 'paths'], String(changeType));
  }
  assert.match(run(t, r, ['7'], { view: { files: [{ path: 'notes.md', changeType: 'RENAMED' }] } }).out[0], /could not read the 1 changed files of #7 with gh/u, 'a rename whose old path gh does not give (test/renamed-files.test.mjs)');
  const cut = { view: { files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], changedFiles: 101 } };
  assert.deepEqual(reasonOf(t, r, cut), [1, 'paths'], 'a shorter list hides files, and no full list could be read');
  assert.match(run(t, r, ['7'], cut).out[0], /could not read the 101 changed files of #7 with gh \(gh: Not Found \(HTTP 404\)\)/u);
  const over = { view: { files: [{ path: 'src/app.js', changeType: 'MODIFIED' }, { path: 'src/b.js', changeType: 'MODIFIED' }], changedFiles: 1 } };
  assert.match(run(t, r, ['7'], over).out[0], /gh listed 2 of its 1 changed files/u, 'a longer list than the count is off too');
});

test("the plugin repository's release script is off there, and another project's scripts/version.mjs is not (paths)", (t) => {
  const changed = { view: { files: [{ path: 'scripts/version.mjs', changeType: 'MODIFIED' }], changedFiles: 1 } };
  const other = repo(t);
  other.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, other, changed), [0, null], 'a project that is not the plugin repository');
  // The plugin's own repository, as its manifest names it.
  const origin = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'plugins/aidrian/plugin.json'), 'utf8')).repository;
  const plugin = repo(t, { origin });
  plugin.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, plugin, changed), [1, 'paths']);
  assert.match(run(t, plugin, ['7'], changed).out[0], /it changes "scripts\/version\.mjs", the plugin repository's release script/u);
});

// github.autoMerge.includeGuardedPaths: the plain line of today's guarded-path refusal, and a view whose base is a
// feature branch, so the default branch and the base are two configs.
const GUARDED_LINE = /it changes "\.github\/workflows\/ci\.yml", which instructs AI sessions, or decides CI's verdict or auto-merge/u;
const onStack = (files, ...changes) => ({
  files,
  view: { baseRefName: 'feat/stack', files: changes.map((each) => (typeof each === 'string' ? { path: each, changeType: 'MODIFIED' } : each)), changedFiles: changes.length },
});
const branches = (main, base) => {
  const files = {};
  if (main !== undefined) files['acme/notes@main:.aidrian/config.json'] = configText(main);
  if (base !== undefined) files['acme/notes@feat/stack:.aidrian/config.json'] = configText(base);
  return files;
};
const LIFTED = { ...TEAM, includeGuardedPaths: true };

test('includeGuardedPaths true on the default branch and the base lets a guarded path through, but never a policy file, and every other refusal stays', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const both = branches(LIFTED, LIFTED);
  // `.github/workflows/ci.yml` stood in this list until the workflow carve-out: the old expectation encoded the defect,
  // since the gate reads its verdict off the conclusions that file emits (project.mjs WORKFLOW_PATHS). The case below
  // refuses it, and these are the paths the lift still releases.
  for (const file of ['SKILL.md', 'AGENTS.md', 'plugins/aidrian/lib/pr-auto-merge.mjs']) {
    const result = run(t, r, ['7', '--json'], onStack(both, 'src/app.js', file));
    assert.deepEqual([result.code, json(result).reason, json(result).why], [0, null, null], file);
  }
  const one = { 'acme/notes@main:.aidrian/config.json': configText(LIFTED) };
  assert.deepEqual(reasonOf(t, r, { files: one, view: { files: [{ path: 'AGENTS.md', changeType: 'MODIFIED' }] } }), [0, null], 'the base is the default branch: its one config');

  // A policy file of aidrian stays off, at any depth and in any case, beside guarded files the key lets through.
  const policyLine = (file) => `auto-merge off for #7: it changes ${JSON.stringify(file)}, a policy file of aidrian, which includeGuardedPaths never lets through`;
  for (const file of ['.aidrian/config.json', '.aidrian.json', 'apps/web/.aidrian/config.json', '.aidrian.local.json', 'wt/.AIDRIAN.LOCAL.JSON', 'apps/web/.aidrian.json', '.aidrian']) {
    const result = run(t, r, ['7'], onStack(both, 'AGENTS.md', 'SKILL.md', file));
    assert.deepEqual([result.code, result.out[0]], [1, policyLine(file)], file);
    assert.deepEqual(reasonOf(t, r, onStack(both, file)), [1, 'paths'], file);
  }
  for (const file of ['.aidrian/knowledge/rules.md', 'docs/aidrian.json', '.aidrian/config.json.md']) {
    assert.deepEqual(reasonOf(t, r, onStack(both, file)), [0, null], `${file} is no policy file`);
  }
  assert.match(pathsProblem({ files: [{ path: 'apps/web/.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 }, 'apps/web/', { includeGuardedPaths: true }) ?? '', /a policy file of aidrian/u);

  // Every other refusal of the paths check stays.
  const renamed = run(t, r, ['7'], onStack(both, { path: 'notes.md', changeType: 'RENAMED' }));
  assert.deepEqual([renamed.code, renamed.out[0]], [1, 'auto-merge off for #7: could not read the 1 changed files of #7 with gh (gh: Not Found (HTTP 404))']);
  assert.deepEqual(reasonOf(t, r, onStack(both, { path: '.github/workflows/ci.yml', changeType: 'RENAMED' })), [1, 'paths'], 'a guarded rename whose old path gh does not give');
  const typeless = run(t, r, ['7'], onStack(both, { path: 'notes.md', changeType: '' }));
  assert.deepEqual([typeless.code, typeless.out[0]], [1, 'auto-merge off for #7: gh lists "notes.md" as no change type, which may hide the path it replaced']);
  const cut = { files: both, view: { baseRefName: 'feat/stack', files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], changedFiles: 101 } };
  assert.deepEqual(reasonOf(t, r, cut), [1, 'paths'], 'a view of 1 of 101 files whose paged list is a 404');
  assert.match(run(t, r, ['7'], cut).out[0], /could not read the 101 changed files of #7 with gh \(gh: Not Found \(HTTP 404\)\)/u);
  assert.match(pathsProblem({ files: [{ path: 'notes.md', changeType: 'RENAMED' }], changedFiles: 1 }, '', { includeGuardedPaths: true }) ?? '', /RENAMED/u);
  assert.match(pathsProblem({ files: [{ path: 'src/a.js', changeType: 'MODIFIED' }], changedFiles: 2 }, '', { includeGuardedPaths: true }) ?? '', /gh listed 1 of its 2 changed files/u);
  assert.match(pathsProblem({ files: [], changedFiles: 0 }, null, { includeGuardedPaths: true }) ?? '', /git could not give/u);
  assert.equal(pathsProblem({ files: [{ path: 'AGENTS.md', changeType: 'MODIFIED' }], changedFiles: 1 }, '', { includeGuardedPaths: true }), null);
  assert.match(pathsProblem({ files: [{ path: 'AGENTS.md', changeType: 'MODIFIED' }], changedFiles: 1 }) ?? '', /instructs AI sessions/u, 'off by default');

  // github.autoMerge.includePolicyFiles on both branches, with includeGuardedPaths, lets each policy file through too.
  const policies = { ...LIFTED, includePolicyFiles: true };
  // The head's own config, read at its SHA, keeps the default branch's check lists and state folder.
  const open = { ...branches(policies, policies), [`acme/notes@${HEAD}:.aidrian/config.json`]: configText(policies) };
  for (const file of ['.aidrian/config.json', 'apps/web/.aidrian/config.json', '.aidrian.local.json', '.aidrian', 'apps/web/.aidrian.json']) {
    assert.deepEqual(reasonOf(t, r, onStack(open, 'AGENTS.md', file)), [0, null], `includePolicyFiles: ${file}`);
  }
  const read = { files: { ...pointing('main', 'tools/policy', policies), ...pointing(HEAD, 'tools/policy', policies) }, view: { files: [{ path: 'tools/policy/config.json', changeType: 'MODIFIED' }], changedFiles: 1 } };
  assert.deepEqual(reasonOf(t, r, read), [0, null], 'a file the gate reads its policy from');
  // On one branch only, or without includeGuardedPaths, it lifts nothing: the pull request that sets it is refused.
  for (const [name, files, line] of [
    ['the default branch only', branches(policies, LIFTED), policyLine('.aidrian/config.json')],
    ['the base only', branches(LIFTED, policies), policyLine('.aidrian/config.json')],
    ['includeGuardedPaths off', branches({ ...TEAM, includePolicyFiles: true }, { ...TEAM, includePolicyFiles: true }), `auto-merge off for #7: it changes ".aidrian/config.json", which instructs AI sessions, or decides CI's verdict or auto-merge`],
  ]) {
    const result = run(t, r, ['7'], onStack(files, '.aidrian/config.json'));
    assert.deepEqual([result.code, result.out[0]], [1, line], name);
  }
  assert.deepEqual(reasonOf(t, r, { files: { 'acme/notes@main:.aidrian/config.json': configText(LIFTED) }, view: { files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }] } }), [1, 'paths'], 'the pull request that turns it on, into a default branch without it');
  // Every other refusal of the paths check stays.
  assert.deepEqual(reasonOf(t, r, onStack(open, { path: '.aidrian/config.json', changeType: 'RENAMED' })), [1, 'paths'], 'a rename');
  const lifted = { includeGuardedPaths: true, includePolicyFiles: true };
  assert.equal(pathsProblem({ files: [{ path: 'apps/web/.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 }, 'apps/web/', lifted), null);
  assert.match(pathsProblem({ files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 }, 'apps/web/', lifted) ?? '', /outside this project's folder/u);
  assert.match(pathsProblem({ files: [{ path: 'notes.md', changeType: 'MODIFIED' }], changedFiles: 2 }, '', lifted) ?? '', /gh listed 1 of its 2/u);
  assert.match(pathsProblem({ files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 }, '', { includePolicyFiles: true }) ?? '', /instructs AI sessions/u, 'alone');

  // The head's config, read from the forge at the head, must keep the check lists and state.dir: the checkout here is
  // the unchanged base, which the checks row compares.
  const headed = (config) => onStack({ ...branches(policies, policies), [`acme/notes@${HEAD}:.aidrian/config.json`]: config }, '.aidrian/config.json');
  const dropped = run(t, r, ['7'], headed(configText(policies, { ...CHECKS, requiredChecks: [] })));
  assert.deepEqual([dropped.code, dropped.out[0]], [1, 'auto-merge off for #7: its config at head abcdef1 changes github.requiredChecks from acme/notes main, which includePolicyFiles never lets a pull request change by itself']);
  assert.match(run(t, r, ['7'], headed(configText(policies, { ...CHECKS, conditionalChecks: [], ignoreCancelledChecks: ['x'] }))).out[0], /changes github\.conditionalChecks and github\.ignoreCancelledChecks from/u);
  assert.match(run(t, r, ['7'], headed(configText(policies, CHECKS, { dir: '../elsewhere' }))).out[0], /changes state\.dir from/u);
  // Each key that sets how far a session may go without the Human is the Human's to change, as the check lists are:
  // merged by itself, such a pull request would raise its own ceiling for every later one.
  const ceiling = (more) => JSON.stringify({ ...JSON.parse(configText(policies)), ...more, github: { ...JSON.parse(configText(policies)).github, ...more.github } });
  // One through the gate; the rest through headPolicyProblem on the same stand-in forge, which reads no git.
  const raised = run(t, r, ['7'], headed(ceiling({ autonomy: { full: { allow: true } } })));
  assert.deepEqual([raised.code, raised.out[0]], [1, 'auto-merge off for #7: its config at head abcdef1 changes autonomy.full.allow from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself']);
  const held = (head, main = configText(policies), base = main) => headPolicyProblem(fakeForge({ files: { [`acme/notes@${HEAD}:.aidrian/config.json`]: head } }).forge,
    { repo: 'acme/notes', head: HEAD, base: 'feat/stack', baseOid: BASE_TIP },
    { policy: configFromText(main, 'config.json', []), basePolicy: configFromText(base, 'config.json', []), policyFiles: ['.aidrian/config.json'], configFile: '.aidrian/config.json', main: 'main' },
    [{ path: '.aidrian/config.json' }]);
  for (const [key, more] of [
    ['autonomy.full.allow', { autonomy: { full: { allow: true } } }],
    ['solo', { solo: true }],
    ['github.reviewer', { github: { reviewer: 'none' } }],
    ['github.reviewer', { github: { reviewer: 'someone-else[bot]' } }],
    ['github.unattendedWaiver.allow', { github: { unattendedWaiver: { allow: true } } }],
    ['review.unattendedSignoff.allow', { review: { unattendedSignoff: { allow: true } } }],
    ['github.autoMerge.unattendedGrant.until', { github: { autoMerge: { ...policies, unattendedGrant: { until: '2027-03-01' } } } }],
  ]) {
    assert.equal(held(ceiling(more)), `its config at head abcdef1 changes ${key} from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself`, JSON.stringify(more));
  }
  assert.match(held(ceiling({ solo: true, autonomy: { full: { allow: true } } })), /changes solo and autonomy\.full\.allow from acme\/notes feat\/stack,/u, 'every key it changes');
  // A ceiling key is read against the base, the branch the merge writes; the check lists against the default branch.
  assert.equal(held(ceiling({ solo: true, github: { requiredChecks: [] } })), 'its config at head abcdef1 changes github.requiredChecks from acme/notes main, and solo from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself', 'each change names its branch');
  const soloMain = ceiling({ solo: true });
  const unchanged = configText(policies);
  // The committed half of merge consent is a ceiling key like the rest, and this is the configuration where it has to
  // be one: with both lifts committed on both branches the paths check lets `.aidrian/config.json` through, so nothing
  // else here would keep an unattended session from placing or extending its own grant through this merge route
  // (docs/config.md#ceiling-keys). Adding, raising, lowering and removing it each wait for the Human; keeping the
  // base's day does not. Run through the whole command first, so the refusal is an observation of the gate's answer.
  const grant = (until) => ceiling({ github: { autoMerge: { ...policies, unattendedGrant: { until } } } });
  const grantLine = 'its config at head abcdef1 changes github.autoMerge.unattendedGrant.until from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself';
  const placed = run(t, r, ['7'], headed(grant('2027-03-01')));
  assert.deepEqual([placed.code, placed.out[0]], [1, `auto-merge off for #7: ${grantLine}`], 'a head that places a grant the base does not commit');
  const dated = grant('2027-03-01');
  assert.equal(held(grant('2029-01-01'), dated, dated), grantLine, 'a head that raises the day a committed grant lapses on');
  assert.equal(held(grant('2026-01-01'), dated, dated), grantLine, 'a head that lowers it');
  assert.equal(held(unchanged, dated, dated), grantLine, 'a head that removes the key the base commits');
  assert.equal(held(dated, dated, dated), null, 'a head that keeps the base\'s day changes nothing');
  assert.equal(held(dated, unchanged, dated), null, 'the default branch commits no grant, the base does: the base is what the merge writes');
  const withVisual = (text) => JSON.stringify({ ...JSON.parse(text), review: { visual: { platform: 'web', targets: [{ files: ['src/**'], routes: ['/'] }], viewports: [390] } } });
  // Raising the base to the default branch's value is a change from the base: a reader needs both branches to allow a key.
  assert.equal(held(soloMain, soloMain, unchanged), 'its config at head abcdef1 changes solo from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself', 'the base raised to the default branch');
  assert.equal(held(unchanged, soloMain, soloMain), 'its config at head abcdef1 changes solo from acme/notes feat/stack, which includePolicyFiles never lets a pull request change by itself', 'a lowering');
  assert.equal(held(soloMain, soloMain, soloMain), null, 'kept as both branches hold it');
  // Branches that already differ on a ceiling key: an unrelated change to the base, which keeps the base's value, passes.
  assert.equal(held(withVisual(unchanged), soloMain, unchanged), null, 'the default branch solo, the base not, an unrelated edit');
  assert.equal(held(withVisual(soloMain), unchanged, soloMain), null, 'the base solo, the default branch not, an unrelated edit');
  assert.match(held(unchanged, unchanged, soloMain) ?? '', /changes solo from acme\/notes feat\/stack,/u, 'a lowering of the base to the default branch\'s value');
  const visual = JSON.stringify({ ...JSON.parse(configText(policies)), review: { visual: { platform: 'web', targets: [{ files: ['src/**'], routes: ['/'] }], viewports: [390] } } });
  assert.deepEqual(reasonOf(t, r, headed(visual)), [0, null], 'a head that changes only review.visual');
  assert.match(run(t, r, ['7'], headed('{ not json')).out[0], /its config at head abcdef1 cannot be read whole/u, 'a head config that does not parse');
  assert.match(run(t, r, ['7'], onStack(branches(policies, policies), '.aidrian/config.json')).out[0], /head abcdef1 has no config/u, 'a head with no config');
  // The head must hold the base's tip, so its config is the merged one; a compare that fails refuses.
  const behind = run(t, r, ['7'], { ...headed(configText(policies)), compare: { behind_by: 2 } });
  assert.deepEqual([behind.code, behind.out[0]], [1, 'auto-merge off for #7: head abcdef1 is behind its base feat/stack by 2 commits, so the merged config is not the one checked; merge the base first']);
  const unread = run(t, r, ['7'], { ...headed(configText(policies)), compare: () => { throw new Error('gh: Not Found (HTTP 404)'); } });
  assert.match(unread.out[0], /head abcdef1 cannot be compared with its base on the forge, so the merged config is not the one checked/u);
  assert.ok(run(t, r, ['7'], headed(configText(policies))).calls.some((call) => call[0] === 'compare' && call[2] === BASE_TIP && call[3] === HEAD), 'the base tip by its SHA...head');
  // A base whose name a route would read otherwise, as `release#next`, is compared by its SHA alone; no SHA refuses.
  const hashed = { files: { ...branches(policies), 'acme/notes@release#next:.aidrian/config.json': configText(policies), [`acme/notes@${HEAD}:.aidrian/config.json`]: configText(policies) }, view: { baseRefName: 'release#next', files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 } };
  const named = run(t, r, ['7'], hashed);
  assert.equal(named.code, 0, named.out[0]);
  assert.deepEqual(named.calls.filter((call) => call[0] === 'compare').map((call) => call.slice(2, 4)), [[BASE_TIP, HEAD]], 'never the branch name');
  assert.match(run(t, r, ['7'], { ...hashed, view: { ...hashed.view, baseRefOid: 'release#next' } }).out[0], /head abcdef1 cannot be compared with its base on the forge/u, 'a base tip that is no SHA');
  // A pointer file the pull request changes, a config the head moves, and a malformed pointer at the head refuse.
  const pointed = run(t, r, ['7'], onStack({ ...branches(policies, policies), [`acme/notes@${HEAD}:.aidrian/config.json`]: configText(policies) }, '.aidrian/config.json', '.aidrian.json'));
  assert.match(pointed.out[0], /it changes "\.aidrian\.json", the pointer file that locates the config/u);
  const relocated = { ...branches(policies, policies), ...pointing(HEAD, 'tools/policy', policies) };
  assert.match(run(t, r, ['7'], onStack(relocated, '.aidrian/config.json')).out[0], /its config at head abcdef1 is "tools\/policy\/config\.json", not "\.aidrian\/config\.json"/u, 'a pointer the base changed underneath');
  const malformed = { ...branches(policies, policies), [`acme/notes@${HEAD}:.aidrian.json`]: '{ "dir": ', [`acme/notes@${HEAD}:.aidrian/config.json`]: configText(policies) };
  assert.match(run(t, r, ['7'], onStack(malformed, '.aidrian/config.json')).out[0], /cannot be read whole \(\.aidrian\.json: invalid JSON/u, 'a malformed pointer with a valid fallback config');
  // Each policy file the head holds is a regular file there, by its mode in the head's git tree (issue #672).
  const regular = headed(configText(policies));
  const at = (options) => run(t, r, ['7'], { ...regular, ...options });
  const plain = at({});
  assert.deepEqual([plain.code, plain.calls.filter((call) => call[0] === 'tree')], [0, [['tree', 'acme/notes', HEAD, 'github.com'], ['tree', 'acme/notes', 'tree:.aidrian', 'github.com']]], 'a regular config and no pointer: the head, then its folder by the sha its entry gave, each once');
  assert.deepEqual(plain.calls.filter((call) => call[0] === 'contents' && call[3] === HEAD).map((call) => call[2]), ['.aidrian.json', '.aidrian/config.json'], 'no folder is listed');
  assert.equal(at({ modes: { '.aidrian/config.json': '100755' } }).code, 0, 'an executable config is a regular file');
  const throughPointer = run(t, r, ['7'], onStack({ ...pointing('main', 'tools/policy', policies), ...pointing('feat/stack', 'tools/policy', policies), ...pointing(HEAD, 'tools/policy', policies) }, 'tools/policy/config.json'));
  assert.deepEqual([throughPointer.code, [...new Set(throughPointer.calls.filter((call) => call[0] === 'contents' && call[3] === HEAD).map((call) => call[2]))]], [0, ['.aidrian.json', 'tools/policy/config.json']], 'a regular pointer: the config is read from the folder it names, at the head');
  assert.deepEqual(throughPointer.calls.filter((call) => call[0] === 'tree').map((call) => call[2]), [HEAD, 'tree:tools', 'tree:tools/policy'], 'a regular pointer: the tree is walked to the folder it names');
  // The tree as `edit` changes one folder's answer, and a folder grown past the contents route's 1,000 entries.
  const edited = (folder, edit) => ({ tree: (sha, folders) => {
    const body = { sha, tree: folders.get(sha), truncated: false };
    return sha === (folder === '' ? HEAD : `tree:${folder}`) ? { ...body, ...edit(body.tree) } : body;
  } });
  const many = Array.from({ length: 1200 }, (_, i) => ({ path: `f${i}.md`, mode: '100644', type: 'blob', sha: 'f'.repeat(40) }));
  const grown = (folder, change = (entry) => entry) => edited(folder, (entries) => ({ tree: [...many, ...entries.map(change)] }));
  for (const folder of ['', '.aidrian']) assert.equal(at(grown(folder)).code, 0, `a regular config, 1,200 entries in ${JSON.stringify(folder)}`);
  const refuses = (options, why, name) => {
    const result = at(options);
    assert.equal(result.code, 1, name);
    assert.ok(result.out[0].startsWith('auto-merge off for #7: '), name);
    assert.match(result.out[0], why, name);
  };
  const link = { mode: '120000', type: 'blob' };
  const configLink = '".aidrian/config.json" at head abcdef1 is a symlink, not a regular file, which includePolicyFiles never lets through';
  const symlinked = at({ modes: { '.aidrian/config.json': '120000' } });
  assert.deepEqual([symlinked.code, symlinked.out[0]], [1, `auto-merge off for #7: ${configLink}`]);
  assert.equal(at(grown('.aidrian', (entry) => ({ ...entry, ...link }))).out[0], `auto-merge off for #7: ${configLink}`, 'a config link among 1,200 entries');
  const pointerLink = /"\.aidrian\.json" at head abcdef1 is a symlink, not a regular file/u;
  refuses({ modes: { '.aidrian.json': '120000' } }, pointerLink, 'a pointer that is a link');
  refuses(edited('', (entries) => ({ tree: [...many, ...entries, { path: '.aidrian.json', ...link, sha: 'f'.repeat(40) }] })), pointerLink, 'a pointer link among 1,200 entries');
  refuses({ modes: { '.aidrian.json': '160000' } }, /"\.aidrian\.json" at head abcdef1 is a submodule, not a regular file/u, 'a submodule');
  refuses({ modes: { '.aidrian.json/x': '100644' } }, /"\.aidrian\.json" at head abcdef1 is a folder, not a regular file/u, 'a folder');
  refuses({ modes: { '.aidrian/config.json': '100664' } }, /"\.aidrian\/config\.json" at head abcdef1 is an entry of mode 100664, not a regular file/u, 'an unknown mode');
  // A folder on the way that is a link, a submodule, or a file.
  for (const [mode, type, kind] of [['120000', 'blob', 'a symlink'], ['160000', 'commit', 'a submodule'], ['100644', 'blob', 'a file']]) {
    refuses(edited('', (entries) => ({ tree: entries.map((entry) => ({ ...entry, mode, type })) })), new RegExp(`"\\.aidrian" at head abcdef1, on the path to "\\.aidrian/config\\.json", is ${kind}, not a folder, which includePolicyFiles never lets through`, 'u'), `the config folder is ${kind}`);
  }
  refuses(edited('.aidrian', () => ({ tree: [] })), /head abcdef1 holds no "\.aidrian\/config\.json"/u, 'a config the tree does not hold');
  refuses(edited('.aidrian', (entries) => ({ tree: entries.map((entry) => ({ ...entry, path: 'CONFIG.json' })) })), /head abcdef1 holds no "\.aidrian\/config\.json"/u, 'a config in another case');
  // A tree that cannot be read whole refuses, at the root, where the pointer may be absent, and at the config's folder.
  const missing = () => { throw Object.assign(new Error('gh'), { stderr: 'gh: Not Found (HTTP 404)\n' }); };
  for (const [folder, named, where] of [['', '"\\.aidrian\\.json"', 'the repository root'], ['.aidrian', '"\\.aidrian/config\\.json"', '"\\.aidrian"']]) {
    const told = `, so whether ${named} is a regular file cannot be told`;
    const unread = (why) => new RegExp(`it changes a policy file, and ${why}${told}`, 'u');
    refuses(edited(folder, missing), unread("the head's tree at abcdef1 cannot be read \\(gh: Not Found \\(HTTP 404\\)\\)"), `a 404 of ${where}`);
    refuses(edited(folder, serverError), unread("the head's tree at abcdef1 cannot be read \\(gh: Server Error \\(HTTP 500\\)\\)"), `a failed read of ${where}`);
    const partial = unread(`the forge returned no whole tree of ${where} at head abcdef1`);
    for (const [name, edit] of [
      ['truncated', () => ({ truncated: true })], ['no truncated', () => ({ truncated: undefined })], ['no list', () => ({ tree: undefined })], ['a list that is an object', (entries) => ({ tree: { ...entries } })],
      ['a name twice', (entries) => ({ tree: [...entries, ...entries] })], ['an entry that is null', (entries) => ({ tree: [...entries, null] })],
      ...['path', 'mode', 'type', 'sha'].map((key) => [`an entry with no ${key}`, (entries) => ({ tree: entries.map((entry) => ({ ...entry, [key]: undefined })) })]),
      ['a regular mode on a submodule', (entries) => ({ tree: entries.map((entry) => ({ ...entry, mode: '100644', type: 'commit' })) })],
    ]) refuses(edited(folder, edit), partial, `${name}, in ${where}`);
  }
  // Below the repository root, a project folder the tree does not hold holds no pointer, and one that is a link refuses.
  const below = (tree) => headPolicyProblem({ ...fakeForge({ files: { [`acme/notes@${HEAD}:apps/web/.aidrian/config.json`]: configText(LIFTED) } }).forge, ...tree }, { repo: 'acme/notes', head: HEAD, base: 'main', baseOid: BASE_TIP }, { policy: JSON.parse(configText(policies)), basePolicy: JSON.parse(configText(policies)), policyFiles: [], configFile: 'apps/web/.aidrian/config.json', main: 'main' }, [{ path: 'apps/web/.aidrian/config.json' }], 'apps/web/');
  assert.match(below({ tree: (repoName, sha) => ({ sha, tree: [], truncated: false }) }) ?? '', /head abcdef1 holds no "apps\/web\/\.aidrian\/config\.json"/u, 'no project folder: the pointer passes as absent, the config refuses');
  assert.match(below({ tree: (repoName, sha) => ({ sha, tree: [{ path: 'apps', ...link, sha: 'x' }], truncated: false }) }) ?? '', /"apps" at head abcdef1, on the path to "apps\/web\/\.aidrian\.json", is a symlink, not a folder/u, 'a linked folder above the project');
  assert.match(below({ tree: undefined }) ?? '', /the head's tree at abcdef1 cannot be read/u, 'a forge with no tree reader');
  assert.equal(headPolicyProblem(null, { repo: 'acme/notes', head: HEAD }, { policy: JSON.parse(configText(LIFTED)), basePolicy: JSON.parse(configText(LIFTED)), policyFiles: [] }, [{ path: '.aidrian/config.json' }]), null, 'no lift, no read');
});

// The circular-trust refusal (acceptance test T6): the gate's whole verdict is the check conclusions, and
// `.github/workflows` emits every one of them, so no key, branch, or lift may let a pull request merge a change to one
// by the green it wrote for itself. Before this, `includeGuardedPaths: true` on both branches let a ci.yml merge
// unattended, which is live on the plugin's own repository today.
test('a fully green pull request that changes a workflow is refused under includeGuardedPaths, naming the workflow, before any check conclusion is read', (t) => {
  // process-proof: the refusal is read over a real repository whose committed config lifts guarded paths, so "no check conclusion was read" is an observation of the whole command, not of one function.
  const r = repo(t);
  r.record((state) => finished(state));
  const both = branches(LIFTED, LIFTED);
  const CIRCULAR = (file) => `auto-merge off for #7: it changes ${JSON.stringify(file)}, a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through`;
  for (const file of ['.github/workflows/ci.yml', '.github/actions/setup/action.yml', '.github/workflows', '.github/actions']) {
    const result = run(t, r, ['7'], onStack(both, 'src/app.js', file));
    assert.deepEqual([result.code, result.out[0]], [1, CIRCULAR(file)], file);
    assert.deepEqual(reasonOf(t, r, onStack(both, file)), [1, 'paths'], file);
  }
  // Under both lifts too: `includePolicyFiles` releases the policy files, never a workflow.
  const open = { ...LIFTED, includePolicyFiles: true };
  const opened = run(t, r, ['7'], onStack(branches(open, open), '.github/workflows/ci.yml'));
  assert.deepEqual([opened.code, opened.out[0]], [1, CIRCULAR('.github/workflows/ci.yml')], 'includePolicyFiles too');
  // No check conclusion was read for the refusal: the gate read neither the pull request's checks nor the review trail
  // that carries them, and asked for no user, tree, or comment either.
  const refused = run(t, r, ['7', '--json'], onStack(both, '.github/workflows/ci.yml'));
  // `changesOnto` is the keep-the-branch note's read of the open pull requests based on this one, no check conclusion.
  const after = refused.calls.map(([call]) => call).filter((call) => !['change', 'repository', 'contents', 'changesOnto'].includes(call));
  assert.deepEqual(after, [], `the gate read ${after.join(', ') || 'nothing'} past the two branches' configs`);
  assert.deepEqual([json(refused).effective, json(refused).reason], [false, 'paths']);
  // And the forbidden effect did not happen: the merging path refuses with no merge read and nothing merged.
  const merging = runCommand(t, r, ['7', '--json'], () => assert.fail('the gate asked whether it merged'), onStack(both, '.github/workflows/ci.yml'));
  assert.equal(merging.code, 1, 'the merging path refuses too');
  assert.deepEqual(merging.calls.filter(([call]) => call === 'mergeStatus'), [], 'no merge status read');
  assert.equal(JSON.parse(merging.out[0]).merge, undefined, 'and reported no merge');
});

test('includeGuardedPaths false, missing, or true on only one branch keeps a guarded path off (paths), with today\'s message', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const off = { ...TEAM, includeGuardedPaths: false };
  for (const [name, files] of [
    ['false on both', branches(off, off)],
    ['missing on both', branches(TEAM, TEAM)],
    ['true on the default branch only', branches(LIFTED, off)],
    ['missing on the base only', branches(LIFTED, TEAM)],
    ['true on the base only', branches(off, LIFTED)],
    ['missing on the default branch, true on the base', branches(TEAM, LIFTED)],
  ]) {
    assert.deepEqual(reasonOf(t, r, onStack(files, 'src/app.js', '.github/workflows/ci.yml')), [1, 'paths'], name);
    const human = run(t, r, ['7'], onStack(files, 'src/app.js', '.github/workflows/ci.yml'));
    assert.match(human.out[0], GUARDED_LINE, name);
  }
  const single = { 'acme/notes@main:.aidrian/config.json': configText(off) };
  assert.match(run(t, r, ['7'], { files: single, view: { files: [{ path: '.github/workflows/ci.yml', changeType: 'MODIFIED' }] } }).out[0], GUARDED_LINE, 'false on a default branch that is the base');
});

test('includeGuardedPaths is read from GitHub, never the working copy', (t) => {
  const raised = repo(t, { working: LIFTED });
  raised.record((state) => finished(state));
  const unset = { 'acme/notes@main:.aidrian/config.json': configText(TEAM) };
  const ci = (files) => ({ files, view: { files: [{ path: '.github/workflows/ci.yml', changeType: 'MODIFIED' }] } });
  assert.deepEqual(reasonOf(t, raised, ci(unset)), [1, 'paths'], 'a committed working copy cannot raise it');
  assert.match(run(t, raised, ['7'], ci(unset)).out[0], GUARDED_LINE);
  const uncommitted = repo(t);
  uncommitted.record((state) => finished(state));
  writeFileSync(path.join(uncommitted.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: LIFTED } }));
  assert.deepEqual(reasonOf(t, uncommitted, ci(unset)), [1, 'paths'], 'nor an uncommitted one');

  const lowered = repo(t, { working: { ...TEAM, includeGuardedPaths: false } });
  lowered.record((state) => finished(state));
  const both = branches(LIFTED, LIFTED);
  // A guarded path the lift releases, not a workflow: no branch and no key lifts a workflow (project.mjs WORKFLOW_PATHS).
  assert.deepEqual(reasonOf(t, lowered, onStack(both, 'AGENTS.md')), [0, null], 'a working copy that sets it false does not lower it');
});

// The forge's files for a branch whose pointer file names `dir`, with that folder's config.json.
const pointing = (branch, dir, autoMerge, root = '') => ({
  [`acme/notes@${branch}:${root}.aidrian.json`]: JSON.stringify({ dir }),
  [`acme/notes@${branch}:${root}${dir}/config.json`]: configText(autoMerge),
});
const readLine = (file) => `auto-merge off for #7: it changes ${JSON.stringify(file)}, a file the gate reads its policy from`;
const standsLine = (file) => `auto-merge off for #7: it changes ${JSON.stringify(file)}, which stands where the default branch keeps the knowledge folder or a doc the start hook loads`;

test('a folder the pointer file names holds policy too: a change to the config.json the gate read is off (paths), with the key on or off', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const changing = (files, ...changes) => ({ files, view: { files: changes.map((each) => (typeof each === 'string' ? { path: each, changeType: 'MODIFIED' } : each)), changedFiles: changes.length } });
  for (const [name, autoMerge] of [['key off', TEAM], ['key on', LIFTED]]) {
    const files = pointing('main', 'tools/policy', autoMerge);
    assert.deepEqual(reasonOf(t, r, changing(files, 'src/app.js')), [0, null], `${name}: the folder's config is the policy`);
    const edit = run(t, r, ['7'], changing(files, 'src/app.js', 'tools/policy/config.json'));
    assert.deepEqual([edit.code, edit.out[0]], [1, readLine('tools/policy/config.json')], `${name}: an edit`);
    const swap = run(t, r, ['7'], changing(files, { path: 'tools/policy', changeType: 'ADDED' }, { path: 'tools/policy/config.json', changeType: 'DELETED' }));
    // With the key off, what holds the knowledge folder refuses first.
    assert.deepEqual([swap.code, swap.out[0]], [1, name === 'key on' ? readLine('tools/policy/config.json') : standsLine('tools/policy')], `${name}: the folder replaced by a file`);
    assert.deepEqual(reasonOf(t, r, changing(files, 'Tools/Policy/CONFIG.json')), [1, 'paths'], `${name}: in any case`);
    assert.deepEqual(reasonOf(t, r, changing(files, 'tools/policy/notes.md')), [0, null], `${name}: a file beside it is no policy`);
  }
  const lifted = run(t, r, ['7'], changing(pointing('main', 'tools/policy', LIFTED), '.aidrian.json'));
  assert.match(lifted.out[0], /a policy file of aidrian/u, 'the pointer file, with the key on');
  const off = run(t, r, ['7'], changing(pointing('main', 'tools/policy', TEAM), '.aidrian.json'));
  assert.match(off.out[0], /which instructs AI sessions, or decides CI's verdict or auto-merge/u, 'the pointer file keeps today\'s message with the key off');

  // A feature base names its own folder, and both branches' reads count.
  const stacked = { ...pointing('main', 'tools/policy', TEAM), ...pointing('feat/stack', 'ci/policy', TEAM) };
  for (const file of ['tools/policy/config.json', 'ci/policy/config.json']) {
    const result = run(t, r, ['7'], onStack(stacked, file));
    assert.deepEqual([result.code, result.out[0]], [1, readLine(file)], file);
  }
  assert.equal(pathsProblem({ files: [{ path: 'Tools/Policy/config.json', changeType: 'MODIFIED' }], changedFiles: 1 }, '', { policyFiles: ['tools/policy/config.json'] }), 'it changes "Tools/Policy/config.json", a file the gate reads its policy from');
});

// The pointer files that do not read strictly (project.mjs strictConfigPathIn), each with the sentence its error starts
// with: configPathIn falls back to the default folder for every one, which here is stale and allows auto-merge.
const BAD_POINTERS = [
  ['invalid JSON', '{ "dir": ', 'invalid JSON'],
  ['an unknown key', JSON.stringify({ dir: '.aidrian', extra: true }), 'unknown key "extra"'],
  ['a folder outside the project', JSON.stringify({ dir: '../elsewhere' }), '"dir" must be a relative folder inside the project'],
  ['a folder with no config.json', JSON.stringify({ dir: 'team' }), 'it names team, which holds no config.json'],
];

test('a pointer file that does not read strictly, on the default branch or the base, turns auto-merge off with reason team, and no key of the fallback folder is read', (t) => {
  // process-proof: the passing control cases need the machine's switch and the review record read from a real checkout, so only the pointer can refuse.
  const r = repo(t);
  r.record((state) => finished(state));
  // The stale default folder allows auto-merge on both branches, and names a review bot and required checks.
  const stale = branches(TEAM, TEAM);
  for (const [branch, base] of [['main', 'main'], ['feat/stack', 'feat/stack']]) {
    const view = { ...onStack(stale, 'src/app.js').view, baseRefName: base };
    // No pointer, and a valid pointer to a folder that allows it, give today's verdict.
    assert.deepEqual(reasonOf(t, r, { files: stale, view }, ['7', '--check', '--json']), [0, null], `${branch}: no pointer`);
    assert.deepEqual(reasonOf(t, r, { files: { ...stale, ...pointing(branch, 'team', TEAM) }, view }, ['7', '--check', '--json']), [0, null], `${branch}: a valid pointer`);
    for (const [kind, text, error] of BAD_POINTERS) {
      const name = `${kind} on ${branch}`;
      const result = run(t, r, ['7', '--check', '--json'], { files: { ...stale, [`acme/notes@${branch}:.aidrian.json`]: text }, view });
      const got = json(result);
      assert.deepEqual([result.code, got.effective, got.reason, got.allow], [1, false, 'team', false], name);
      assert.ok(got.why.startsWith(`the team's github.autoMerge could not be read (.aidrian.json: ${error}`), `${name}: ${got.why}`);
      assert.ok(got.why.endsWith(`, on ${branch})`), `${name}: the branch is named: ${got.why}`);
      // The grant was not read either, and says so rather than "none".
      assert.equal(got.unattendedGrant.state, 'unreadable', `${name}: grant`);
      // Nothing the fallback folder says is reported as the team's: no allowLine, no check-list comparison.
      assert.ok(!(got.others ?? []).some((each) => /github\.autoMerge\.allow on|github\.requiredChecks/u.test(JSON.stringify(each))), `${name}: others ${JSON.stringify(got.others)}`);
      // It stops before the gh user or the review record is read.
      assert.deepEqual(userCalls(result.calls), [], `${name}: no viewer read`);
      // A fallback config.json the forge cannot read is still the pointer's refusal, not a failed read (exit 3).
      const broken = () => {
        throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Server Error (HTTP 500)\n' });
      };
      const unread = run(t, r, ['7', '--check', '--json'], { files: { ...stale, [`acme/notes@${branch}:.aidrian/config.json`]: broken, [`acme/notes@${branch}:.aidrian.json`]: text }, view });
      assert.equal(unread.code, 1, `${name}, the fallback unreadable: ${unread.err.join('\n')}`);
      assert.deepEqual([json(unread).reason, json(unread).why], ['team', got.why], `${name}, the fallback unreadable`);
      // On a feature base, the default branch's own config.json the forge cannot read, read before the base's pointer.
      if (branch === 'main') continue;
      const first = run(t, r, ['7', '--check', '--json'], { files: { ...stale, 'acme/notes@main:.aidrian/config.json': broken, [`acme/notes@${branch}:.aidrian.json`]: text }, view });
      assert.equal(first.code, 1, `${name}, the default branch unreadable: ${first.err.join('\n')}`);
      assert.deepEqual([json(first).reason, json(first).why], ['team', got.why], `${name}, the default branch unreadable`);
      // Only the reads the base's pointer check needs: never the default folder's config.json it would fall back to.
      const baseReads = contentsReads(first.calls).filter((call) => call[3] === `refs/heads/${branch}`).map((call) => call[2]);
      assert.deepEqual(baseReads, kind === 'a folder with no config.json' ? ['.aidrian.json', 'team/config.json'] : ['.aidrian.json'], `${name}, the default branch unreadable: the base's reads`);
    }
    if (branch === 'feat/stack') {
      // A base whose own pointer read failed is not read again, and the read's failure is what the gate reports.
      const broken = () => {
        throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Server Error (HTTP 500)\n' });
      };
      const failed = run(t, r, ['7', '--check', '--json'], { files: { ...stale, [`acme/notes@${branch}:.aidrian.json`]: broken }, view });
      assert.equal(failed.code, 3, 'a failed read of the base`s pointer');
      assert.equal(contentsReads(failed.calls).filter((call) => call[2] === '.aidrian.json' && call[3] === `refs/heads/${branch}`).length, 1, 'read once');
      // A default branch whose own pointer decides the refusal, and whose fallback config.json fails, reads no base.
      for (const [kind, text, error] of BAD_POINTERS.slice(0, 3)) {
        const own = run(t, r, ['7', '--check', '--json'], { files: { ...stale, 'acme/notes@main:.aidrian/config.json': broken, 'acme/notes@main:.aidrian.json': text }, view });
        assert.deepEqual([own.code, json(own).reason], [1, 'team'], `${kind} on main, under ${branch}`);
        assert.ok(json(own).why.includes(`${error}`) && json(own).why.endsWith(', on main)'), `${kind} on main, under ${branch}: ${json(own).why}`);
        assert.deepEqual(contentsReads(own.calls).filter((call) => call[3] === `refs/heads/${branch}`), [], `${kind} on main, under ${branch}: no base read`);
      }
    }
  }
});

// The view of a pull request of 110 files, as gh gives it: the first 100, and the count.
const NAMES = Array.from({ length: 110 }, (_, i) => `src/file-${String(i).padStart(3, '0')}.js`);
const VIEW_110 = { files: NAMES.slice(0, 100).map((path) => ({ path, changeType: 'MODIFIED' })), changedFiles: 110 };
const restEntries = (paths = NAMES, status = 'modified') => paths.map((filename) => ({ filename, status, additions: 1, patch: '@@' }));

test('past gh pr view`s 100 files, the full list is read at the commits the view gave, before a read of the head and base, and every file is judged', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const whole = run(t, r, ['7', '--json'], { view: VIEW_110, restFiles: restEntries() });
  assert.deepEqual([whole.code, json(whole).reason], [0, null], 'a 110-file pull request whose files all pass is on');
  const reads = whole.calls.map((call) => call[0]);
  const lists = ({ calls }) => calls.filter((call) => ['compareFiles', 'pull'].includes(call[0]));
  assert.deepEqual(lists(whole), [['compareFiles', 'acme/notes', BASE_TIP, HEAD, 'github.com'], ['pull', 'acme/notes', 7, 'github.com']]);
  assert.ok(reads.indexOf('pull') < reads.indexOf('viewer'), 'the list, then the head and base again, then the login');
  const many = run(t, r, ['7', '--json'], { view: { ...VIEW_110, changedFiles: 301 }, restFiles: restEntries() });
  assert.deepEqual([many.code, json(many).reason, json(many).why, lists(many)], [1, 'paths', 'it changes 301 files, more than the 300 GitHub lists between two commits, so no read can tie the whole list to the commits judged, and the Human merges it', []]);
  const ghe = run(t, r, ['7', '--json'], { view: { ...VIEW_110, url: 'https://ghe.acme.io/acme/notes/pull/7' }, restFiles: restEntries() });
  assert.equal(ghe.code, 0);
  for (const call of ghe.calls.filter((each) => each[0] !== 'change')) assert.equal(call.at(-1), 'ghe.acme.io', call[0]);

  for (const status of ['added', 'removed', 'modified', 'copied', 'changed', 'unchanged']) {
    assert.deepEqual(reasonOf(t, r, { view: VIEW_110, restFiles: restEntries(NAMES, status) }), [0, null], status);
  }
  const renamed = run(t, r, ['7'], { view: VIEW_110, restFiles: [...restEntries(NAMES.slice(0, 109)), { filename: NAMES[109], status: 'renamed', previous_filename: 'AGENTS.md' }] });
  assert.deepEqual([renamed.code, renamed.out[0]], [1, 'auto-merge off for #7: it changes "AGENTS.md", which instructs AI sessions, or decides CI\'s verdict or auto-merge'], 'a rename past the first 100, by its old path');
  const moved = [...restEntries(NAMES.slice(0, 109)), { filename: NAMES[109], status: 'renamed', previous_filename: 'src/old.js' }];
  assert.deepEqual(reasonOf(t, r, { view: VIEW_110, restFiles: moved }), [0, null], 'a rename between two plain paths');
  const guarded = run(t, r, ['7'], { view: VIEW_110, restFiles: restEntries([...NAMES.slice(0, 109), '.github/workflows/ci.yml']) });
  assert.deepEqual([guarded.code, guarded.out[0]], [1, 'auto-merge off for #7: it changes ".github/workflows/ci.yml", which instructs AI sessions, or decides CI\'s verdict or auto-merge'], 'a guarded file past the first 100');
  assert.equal(run(t, r, ['7'], { view: { changedFiles: 1 }, restFiles: () => assert.fail('no list read') }).code, 0, 'a whole view reads no list');
});

test('a full file list that is short, fails, holds a malformed entry, or was read after the head or the base moved is off (paths)', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const off = (options) => {
    const result = run(t, r, ['7', '--json'], { view: VIEW_110, ...options });
    assert.deepEqual([result.code, json(result).reason, json(result).effective], [1, 'paths', false]);
    assert.equal(userCalls(result.calls).length, 0, 'off before the login is read');
    return json(result).why;
  };
  assert.equal(off({ restFiles: restEntries(NAMES.slice(0, 105)) }), 'gh listed 105 of its 110 changed files, and GitHub lists at most 300');
  const failed = () => {
    throw Object.assign(new Error('Command failed: gh api'), { stderr: 'some detail\ngh: Bad Gateway (HTTP 502)\n' });
  };
  assert.equal(off({ restFiles: failed }), 'could not read the 110 changed files of #7 with gh (gh: Bad Gateway (HTTP 502))');
  assert.equal(off({ restFiles: null }), 'gh returned no list of the changed files of #7');
  assert.equal(off({ restFiles: { filename: 'x' } }), 'gh returned no list of the changed files of #7');
  for (const [entry, status] of [[null, 'null'], [{}, 'null'], [{ filename: '', status: 'modified' }, '"modified"'], [{ filename: 'x.js' }, 'null'], [{ filename: 5, status: 'added' }, '"added"'],
    [{ filename: 'x.js', status: 'gone' }, '"gone"'], [{ filename: 'x.js', status: 'constructor' }, '"constructor"'], [{ filename: 'x.js', status: 'MODIFIED' }, '"MODIFIED"']]) {
    assert.equal(off({ restFiles: [...restEntries(NAMES.slice(0, 109)), entry] }), `gh listed changed file 110 of #7 with no path or no known status (${status})`, JSON.stringify(entry));
  }
  assert.equal(off({ restFiles: restEntries([...NAMES.slice(0, 109), NAMES[3]]) }), 'gh listed a changed file of #7 twice');
  assert.equal(off({ restFiles: restEntries([...NAMES.slice(1), 'src/extra.js']) }), 'the full file list leaves out "src/file-000.js", which the view lists');
  const past = { restFiles: restEntries() };
  assert.equal(off({ ...past, pullHead: OLD }), 'the head moved from abcdef1 to 1234567 while gh listed its files');
  assert.equal(off({ ...past, pullHead: () => ({}) }), 'the head moved from abcdef1 to none while gh listed its files');
  const live = { pullHead: () => ({ head: { sha: HEAD }, base: { ref: 'release', sha: 'c'.repeat(40) } }) };
  assert.equal(off({ ...past, ...live }), 'its base moved from main at bbbbbbb to release at ccccccc while gh listed its files', 'a retarget at the same head');
  const headFailed = () => {
    throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)\n' });
  };
  assert.equal(off({ ...past, pullHead: headFailed }), 'could not read the head and base of #7 again with gh (gh: Not Found (HTTP 404))');
});

test('a pull request whose files or reviews gh does not describe exits 3', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  for (const view of [{ files: undefined }, { files: [{}] }, { changedFiles: undefined }, { reviewDecision: undefined }, { latestReviews: undefined }]) {
    assert.deepEqual([run(t, r, ['7', '--json'], { view }).code], [3], JSON.stringify(view));
  }
});

test('a working copy whose state.dir differs from the default branch\'s is off (checks): a branch cannot pick the record', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const elsewhere = { 'acme/notes@main:.aidrian/config.json': configText(TEAM, CHECKS, { dir: null }) };
  assert.deepEqual(reasonOf(t, r, { files: elsewhere }), [1, 'checks']);
  assert.ok(run(t, r, ['7'], { files: elsewhere }).out[0].includes("the working copy's state.dir differs from acme/notes main, and the review record is read from it"));
});

test('review: requested changes are off, from the decision or from anyone\'s latest review, whatever the record says', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, r, { view: { reviewDecision: 'CHANGES_REQUESTED' } }), [1, 'review'], 'the decision');
  const latestReviews = [{ author: { login: 'lead' }, state: 'APPROVED' }, { author: { login: 'second' }, state: 'CHANGES_REQUESTED' }];
  assert.deepEqual(reasonOf(t, r, { view: { reviewDecision: 'APPROVED', latestReviews } }), [1, 'review'], 'one person\'s latest review');
  assert.match(run(t, r, ['7'], { view: { latestReviews } }).out[0], /second requested changes/u);
  for (const reviewDecision of ['', 'APPROVED', 'REVIEW_REQUIRED']) {
    assert.deepEqual(reasonOf(t, r, { view: { reviewDecision, latestReviews: [{ author: { login: 'lead' }, state: 'APPROVED' }, { author: { login: 'second' }, state: 'DISMISSED' }] } }), [0, null], reviewDecision);
  }
});

test('review: the record must name the exact head: a prefix a branch can grind for is no match', (t) => {
  const r = repo(t);
  r.record((state) => finished(state, HEAD.slice(0, 7)));
  assert.deepEqual(reasonOf(t, r), [1, 'review']);
  r.record((state) => finished(state, HEAD.slice(0, 39)));
  assert.deepEqual(reasonOf(t, r), [1, 'review']);
});

test('gh api user that fails or names no login exits 3', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  // A login gh cannot give: a failure, an answer with no login, an answer that is no JSON, and an empty login.
  for (const user of [() => { throw new Error('gh: HTTP 401'); }, () => undefined, () => { throw new SyntaxError('Unexpected token \'o\', "not json" is not valid JSON'); }, '']) {
    const result = run(t, r, ['7', '--json'], { user });
    assert.deepEqual([result.code, result.out], [3, []]);
    assert.match(result.err.join('\n'), /gh user|no login/);
  }
});

test('a pull request gh describes only in part exits 3: no number, head, base, author, or URL, or a short head', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const views = [
    { number: undefined }, { headRefOid: undefined }, { baseRefName: undefined }, { baseRefName: '' }, { author: undefined },
    { author: { login: '' } }, { url: undefined }, { url: 'not a url' }, { headRefOid: 'abcdef1' }, { headRefOid: 'main' },
  ];
  for (const view of views) {
    const result = run(t, r, ['7', '--json'], { view });
    assert.deepEqual([result.code, result.out], [3, []], JSON.stringify(view));
    assert.equal(result.calls.length, 1, `${JSON.stringify(view)}: nothing read after the view`);
  }
});

test('a gh read that fails, a contents read other than a 404, or an unknown argument exits 3', (t) => {
  const r = repo(t);
  assert.equal(run(t, r, ['7', '--watch']).code, 3);
  assert.equal(run(t, r, ['7', '8']).code, 3);
  assert.equal(run(t, r, ['main']).code, 3);
  // The fake forge with `methods` in place of its own.
  const call = (methods) => {
    const err = [];
    t.mock.method(console, 'error', (line) => err.push(line));
    const code = runAutoMerge(['7'], r.project, { forge: { ...fakeForge().forge, ...methods } });
    t.mock.restoreAll();
    return [code, err.join('\n')];
  };
  const [viewCode, viewErr] = call({ change: () => { throw new Error('gh: no pull requests found'); } });
  assert.equal(viewCode, 3);
  assert.match(viewErr, /no pull requests found/);
  const { forge } = fakeForge();
  const [contentsCode, contentsErr] = call({
    contents: () => { throw Object.assign(new Error('Command failed: gh api ...\nfirst stderr line'), { stderr: 'first stderr line\ngh: Bad credentials (HTTP 401)\n\n' }); },
  });
  assert.equal(contentsCode, 3);
  assert.match(contentsErr, /could not read \.aidrian\.json on acme\/notes main with gh \(gh: Bad credentials \(HTTP 401\)\)$/u, 'gh\'s last stderr line');
  const [plainCode, plainErr] = call({ change: () => { throw new Error('spawn gh ENOENT\nmore'); } });
  assert.deepEqual([plainCode, plainErr], [3, 'aidrian pr auto-merge: could not read the pull request with gh (spawn gh ENOENT)'], 'no stderr: the message\'s first line');
  const [dirCode] = call({ contents: (repo, file, ...rest) => (file === '.aidrian/config.json' ? [] : forge.contents(repo, file, ...rest)) });
  assert.equal(dirCode, 3, 'a folder where config.json should be is no file');
});

test('a pull request URL or #number is passed to the forge as the target', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  assert.deepEqual(run(t, r, [URL7]).calls[0], ['change', URL7, VIEW_FIELDS]);
  assert.deepEqual(run(t, r, ['#7']).calls[0], ['change', '7', VIEW_FIELDS]);
});

test('aidrian --help lists the auto-merge action', () => {
  assert.match(commands.pr.usage, /\| auto-merge \[PR\] \[--json\]/);
});

test('the default branch must allow it too: a feature base that allows it under a default branch that does not is off (team)', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const view = { baseRefName: 'feat/stack' };
  const files = {
    'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false, strategy: 'rebase' }),
    'acme/notes@feat/stack:.aidrian/config.json': configText({ ...TEAM, strategy: 'merge' }),
  };
  const result = run(t, r, ['7', '--json'], { view, files });
  assert.equal(result.code, 1);
  assert.deepEqual(json(result), {
    effective: false, reason: 'team', why: 'the team does not allow it (github.autoMerge.allow on acme/notes main)', allow: false, local: 'on', strategy: 'rebase', deleteBranch: true, deleteWorktree: false,
    pr: 7, head: HEAD, repo: 'acme/notes', base: 'feat/stack', ...noGrant('main', 'feat/stack'), others: [], othersComplete: false,
  });
  assert.ok(contentsReads(result.calls).some((call) => call[2] === '.aidrian/config.json' && call[3] === 'refs/heads/feat/stack'), 'the base is read at its own ref');
  const human = run(t, r, ['7'], { view, files });
  assert.match(human.out[0], /not allow it \(github\.autoMerge\.allow on acme\/notes main\)$/u, 'names the branch that refuses');
  const baseOff = { ...files, 'acme/notes@main:.aidrian/config.json': configText(TEAM), 'acme/notes@feat/stack:.aidrian/config.json': configText({ ...TEAM, allow: false }) };
  assert.deepEqual(reasonOf(t, r, { view, files: baseOff }), [1, 'team'], 'a base that refuses, under a default branch that allows');
});

test('both branches allow it: on, with the strategy and cleanup of the default branch', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const files = {
    'acme/notes@trunk:.aidrian/config.json': configText({ allow: true, strategy: 'rebase', deleteBranch: false, deleteWorktree: true }),
    'acme/notes@main:.aidrian/config.json': configText({ allow: true, strategy: 'merge', deleteBranch: true, deleteWorktree: false }),
  };
  const result = run(t, r, ['7', '--json'], { files, defaultBranch: 'trunk' });
  assert.equal(result.code, 0);
  const out = json(result);
  assert.deepEqual([out.allow, out.strategy, out.deleteBranch, out.deleteWorktree, out.base], [true, 'rebase', false, true, 'main']);
  assert.equal(contentsReads(result.calls).length, 9, 'two branches: each read once, the default branch\'s knowledge folder, and each again for product feedback');
});

test('a default branch gh cannot name exits 3', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  for (const defaultBranch of [() => ({}), () => { throw Object.assign(new Error('Command failed'), { stderr: 'gh: Not Found (HTTP 404)\n' }); }]) {
    const result = run(t, r, ['7', '--json'], { defaultBranch });
    assert.deepEqual([result.code, result.out], [3, []]);
    assert.match(result.err.join('\n'), /default branch/u);
  }
});

test('no required checks named on the default branch is off (checks): a check that has not registered would read as passed', (t) => {
  const r = repo(t, { lists: {} });
  r.record((state) => finished(state));
  const files = { 'acme/notes@main:.aidrian/config.json': configText(TEAM, {}) };
  const result = run(t, r, ['7', '--json'], { files });
  assert.deepEqual([result.code, json(result).reason, json(result).effective, userCalls(result.calls)], [1, 'checks', false, []]);
  const human = run(t, r, ['7'], { files });
  assert.match(human.out[0], /^auto-merge off for #7: the default branch names no required checks \(github\.requiredChecks on acme\/notes main\)/u);
  // A feature base's list does not count: the default branch's policy judges the merge.
  const onBase = { ...files, 'acme/notes@feat/stack:.aidrian/config.json': configText(TEAM) };
  assert.deepEqual(reasonOf(t, r, { view: { baseRefName: 'feat/stack' }, files: onBase }), [1, 'checks']);
});

test('a working copy that relaxes a check list, committed or uncommitted, is off (checks)', (t) => {
  for (const [key, weaker] of [['requiredChecks', ['unit']], ['conditionalChecks', ['docs', 'e2e']], ['ignoreCancelledChecks', ['preview', 'e2e']]]) {
    const committed = repo(t, { lists: { ...CHECKS, [key]: weaker } });
    committed.record((state) => finished(state));
    assert.deepEqual(reasonOf(t, committed), [1, 'checks'], `committed ${key}`);
    const human = run(t, committed, ['7']);
    assert.match(human.out[0], new RegExp(`working copy's github\\.${key} differ from acme/notes main`, 'u'));

    const uncommitted = repo(t);
    uncommitted.record((state) => finished(state));
    assert.deepEqual(reasonOf(t, uncommitted), [0, null], 'the lists match before the edit');
    writeFileSync(path.join(uncommitted.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, [key]: weaker, autoMerge: TEAM } }));
    assert.deepEqual(reasonOf(t, uncommitted), [1, 'checks'], `uncommitted ${key}`);
  }
  // A list dropped altogether differs too.
  const dropped = repo(t, { lists: { requiredChecks: ['e2e'] } });
  dropped.record((state) => finished(state));
  assert.deepEqual(reasonOf(t, dropped), [1, 'checks'], 'no conditionalChecks in the working copy');
});

test('matching check lists are on, compared as sets: order and repeats do not matter', (t) => {
  const r = repo(t, { lists: { requiredChecks: ['unit', 'e2e', 'e2e'], conditionalChecks: ['docs'], ignoreCancelledChecks: ['preview'] } });
  r.record((state) => finished(state));
  const files = { 'acme/notes@main:.aidrian/config.json': configText(TEAM, { ...CHECKS, requiredChecks: ['e2e', 'unit'] }) };
  assert.deepEqual(reasonOf(t, r, { files }), [0, null]);
});

test('a working copy config that cannot be read, or has errors, is off (checks), never a crash', (t) => {
  const write = (r, text) => writeFileSync(path.join(r.dir, '.aidrian/config.json'), text);
  for (const [name, text] of [['not JSON', '{'], ['another version', JSON.stringify({ version: 99 })], ['a bad value', JSON.stringify({ version: 1, github: { ...CHECKS, requiredChecks: 'e2e' } })]]) {
    const r = repo(t);
    r.record((state) => finished(state));
    write(r, text);
    assert.deepEqual(reasonOf(t, r), [1, 'checks'], name);
  }
  const gone = repo(t);
  gone.record((state) => finished(state));
  rmSync(path.join(gone.dir, '.aidrian/config.json'));
  assert.deepEqual(reasonOf(t, gone), [1, 'checks'], 'no config file');
  assert.match(run(t, gone, ['7']).out[0], /working copy's config cannot be read/u);
});

test('a required check missing from the rows is pending, so a draft\'s partial set of checks is not ready', () => {
  const rows = [{ name: 'lint', state: 'SUCCESS' }];
  const named = computeVerdict(rows, { requiredChecks: ['e2e'] });
  assert.equal(named.verdict, 'pending');
  assert.deepEqual(named.pending, ['e2e (required, not reported yet)']);
  assert.equal(computeVerdict(rows, { requiredChecks: [] }).verdict, 'ready', 'why auto-merge needs named required checks');
});

test('a project below the root reads its own auto-merge setting, and a file outside its folder or guarded inside it keeps auto-merge off', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-auto-merge-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  const web = path.join(dir, 'apps/web');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  mkdirSync(path.join(web, '.aidrian'), { recursive: true });
  writeFileSync(path.join(web, '.aidrian/config.json'), JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: { ...TEAM, allow: true } } }));
  git('add', 'apps/web/.aidrian/config.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  writeFileSync(path.join(web, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' } }));
  const project = projectAt(web);
  const state = emptyState(7, 'acme/notes');
  finished(state);
  writeLocalState(project, state);
  const r = { project };
  const own = { 'acme/notes@main:apps/web/.aidrian/config.json': configText(TEAM) };
  const changing = (file) => ({ files: own, view: { files: [{ path: file, changeType: 'MODIFIED' }] } });
  assert.deepEqual(reasonOf(t, r, changing('apps/web/src/a.js')), [0, null], 'its own setting, read below the root');
  assert.deepEqual(reasonOf(t, r, { ...changing('apps/web/src/a.js'), files: { 'acme/notes@main:.aidrian/config.json': configText(TEAM) } }), [1, 'team'], 'the root\'s setting is not this project\'s');
  for (const file of ['apps/api/b.js', 'README.md', 'apps/web/.aidrian/config.json', 'apps/web/.claude/settings.json', 'apps/web/.github/workflows/ci.yml', '.github/workflows/ci.yml']) {
    assert.deepEqual(reasonOf(t, r, changing(file)), [1, 'paths'], file);
  }
  const lifted = { 'acme/notes@main:apps/web/.aidrian/config.json': configText(LIFTED) };
  const outside = run(t, r, ['7'], { files: lifted, view: { files: [{ path: 'apps/api/b.js', changeType: 'MODIFIED' }] } });
  assert.deepEqual([outside.code, outside.out[0]], [1, 'auto-merge off for #7: it changes "apps/api/b.js", outside this project\'s folder, which its review does not cover'], 'includeGuardedPaths never lifts the folder');
  assert.deepEqual(reasonOf(t, r, { files: lifted, view: { files: [{ path: 'apps/web/.claude/settings.json', changeType: 'MODIFIED' }] } }), [0, null], 'its own guarded file, with the key on');
  // Its own workflow folder is the exception the key never lifts, at the project root as at the repository root: this
  // line read [0, null] before the carve-out, which is the defect it closes.
  const ownWorkflow = run(t, r, ['7'], { files: lifted, view: { files: [{ path: 'apps/web/.github/workflows/ci.yml', changeType: 'MODIFIED' }] } });
  assert.deepEqual([ownWorkflow.code, ownWorkflow.out[0]], [1, 'auto-merge off for #7: it changes "apps/web/.github/workflows/ci.yml", a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through']);
  assert.deepEqual(reasonOf(t, r, { files: lifted, view: { files: [{ path: 'apps/web/.aidrian/config.json', changeType: 'MODIFIED' }] } }), [1, 'paths'], 'never its own policy file');
  const named = pointing('main', 'tools/policy', TEAM, 'apps/web/');
  const below = (...changes) => ({ files: named, view: { files: changes, changedFiles: changes.length } });
  assert.deepEqual(reasonOf(t, r, below({ path: 'apps/web/src/a.js', changeType: 'MODIFIED' })), [0, null], 'the folder its pointer file names holds its policy');
  const edited = run(t, r, ['7'], below({ path: 'apps/web/tools/policy/config.json', changeType: 'MODIFIED' }));
  assert.deepEqual([edited.code, edited.out[0]], [1, readLine('apps/web/tools/policy/config.json')], 'an edit of that config.json');
  const swapped = run(t, r, ['7'], below({ path: 'apps/web/tools/policy', changeType: 'ADDED' }, { path: 'apps/web/tools/policy/config.json', changeType: 'DELETED' }));
  assert.deepEqual([swapped.code, swapped.out[0]], [1, standsLine('apps/web/tools/policy')], 'its folder replaced by a file');
  const rootAllows = { 'acme/notes@main:.aidrian/config.json': configText(TEAM) };
  const lost = { project: { ...project, root: path.join(dir, 'gone') } };
  assert.equal(reasonOf(t, lost, { files: rootAllows, view: changing('apps/api/a.js').view })[0], 1, 'a folder git cannot read is never taken for the root');
  assert.match(pathsProblem({ files: [], changedFiles: 0 }, null), /git could not give/u);
});

test('the gate never approves a change to what decides auto-merge', () => {
  const lib = 'plugins/aidrian/lib';
  const off = (file) => pathsProblem({ files: [{ path: file, changeType: 'MODIFIED' }], changedFiles: 1 });
  for (const file of ['plugins/aidrian/bin/aidrian', `${lib}/cli.mjs`, `${lib}/pr.mjs`, `${lib}/fs.mjs`, `${lib}/pr-auto-merge.mjs`, `${lib}/pr-checks.mjs`, `${lib}/project.mjs`, `${lib}/config.mjs`, `${lib}/git.mjs`, `${lib}/forges/github-cli.mjs`, `${lib}/forges/github.mjs`, `${lib}/forges/index.mjs`, `${lib}/forges/identity.mjs`, `${lib}/review-gate.mjs`, `${lib}/shell-lex.mjs`, `${lib}/rules/github/merge-review.mjs`, `${lib}/rules/main-checkout.mjs`, `${lib}/review/state.mjs`, `${lib}/pr-await-review.mjs`, `${lib}/finding-disposition.json`, `${lib}/hosts/codex.mjs`, `${lib}/trackers/linear.mjs`, 'plugins/aidrian/plugin.json', 'plugins/aidrian/.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', `${lib}/usage.mjs`, `${lib}/hook-io.mjs`, 'plugins/aidrian/scripts/session-row.mjs', 'plugins/aidrian/agents/security-engineer.md', 'plugins/aidrian/agents-src/review/security-engineer.md', 'plugins/aidrian/scripts/hook-bash.mjs', 'plugins/aidrian/scripts/hook-mcp-github.mjs', 'plugins/aidrian/hooks/hooks.json']) {
    assert.match(off(file) ?? '', /instructs AI sessions, or decides CI's verdict or auto-merge/u, file);
    assert.ok(existsSync(path.join(import.meta.dirname, '..', file)), `${file} is a real file, so the list has not gone stale`);
  }
  for (const file of [`${lib}/report-health.mjs`, `${lib}/quorum.mjs`, 'docs/config.md', 'test/pr-auto-merge.test.mjs', 'src/lib/review/a.js']) assert.equal(off(file), null, file);
});

test('reviewProblem: a finding above low that an accepted residual waived waits for the Human, on any head and for any entry it cannot weigh', () => {
  const received = (passes) => ({ passes, pending: [], outcome: { status: 'received', head: HEAD } });
  const residual = 'The retry loop has no cap: every caller times out first';
  const anchor = { title: 'The retry loop has no cap', file: 'a.js', severity: 'medium', settled_severity: 'medium', already_ruled: 'The retry loop has no cap', from: 'residual', residual };
  for (const [label, entry, key] of [
    ['a ruled repeat', anchor, 'ruled'],
    ['a carried anchor', anchor, 'carried'],
    ['a low repeat under a medium anchor', { ...anchor, severity: 'low' }, 'ruled'],
    ['an unknown severity', { ...anchor, severity: 'dire', settled_severity: undefined }, 'carried'],
    ['no severity', { title: 't', residual }, 'carried'],
    ['an unknown cap', { ...anchor, severity: 'low', settled_severity: 'dire' }, 'ruled'],
  ]) {
    const problem = reviewProblem(received({ 'slice:codex-local:0123456789': { head: 'an-older-head', [key]: [entry] } }), HEAD);
    assert.match(problem ?? '', /accepted residual "The retry loop has no cap: every caller times out first" waived a finding above low severity, so the merge waits for the Human/u, label);
  }
  for (const [label, passes] of [
    ['no waiver', { p: { head: HEAD, list: [] } }],
    ['a low anchor', { p: { head: HEAD, carried: [{ ...anchor, severity: 'low', settled_severity: 'low' }] } }],
    ['a low bare residual', { p: { head: HEAD, ruled: [{ title: 't', file: 'a.js', severity: 'low', already_ruled: 'x', from: 'residual' }] } }],
    ['a ruling on a prior finding', { p: { head: HEAD, ruled: [{ title: 't', file: 'a.js', severity: 'medium', settled_severity: 'medium', already_ruled: 'x', from: 'prior' }] } }],
  ]) assert.equal(reviewProblem(received(passes), HEAD), null, label);
});

test('reviewProblem: a waiver above low that ended holds until a listing holds its title and file as fixed', () => {
  const received = (passes) => ({ passes, pending: [], outcome: { status: 'received', head: HEAD } });
  const residual = 'The retry loop has no cap: every caller times out first';
  const anchor = { title: 'Repeat', file: 'a.js', severity: 'medium', settled_severity: 'medium', already_ruled: 'The retry loop has no cap', from: 'residual', residual };
  const ended = { ...anchor, ended: true };
  const listing = (title, file, state = 'fixed') => ({ q: { head: HEAD, list: [{ title, file, state }] } });
  const problem = (entry, other) => reviewProblem(received({ p: { head: HEAD, carried: [entry] }, ...other }), HEAD);
  assert.match(problem(ended) ?? '', /waived a finding above low severity and no listing holds it fixed, so the merge waits for the Human/u);
  assert.equal(problem(ended, listing('The retry loop has no cap', 'a.js')), null, 'a fixed listing of the raised title and its file ends it');
  assert.match(problem(ended, listing('Repeat', 'a.js')) ?? '', /no listing holds it fixed/u, 'the repeat\'s wording is not the finding');
  assert.match(problem(ended, listing('The retry loop has no cap', 'b.js')) ?? '', /no listing holds it fixed/u, 'nor is another file');
  assert.match(problem(ended, listing('The retry loop has no cap', 'a.js', 'open')) ?? '', /no listing holds it fixed/u, 'nor is any other state');
  assert.match(problem(anchor, listing('The retry loop has no cap', 'a.js')) ?? '', /waived a finding above low severity, so the merge waits/u, 'a standing waiver holds until a pass re-runs');
  assert.equal(problem({ ...ended, severity: 'low', settled_severity: 'low' }), null, 'one at low holds nothing');
});

test('auto-merge refuses a head whose record holds a residual waiver above low', (t) => {
  const r = repo(t);
  r.record((state) => {
    finished(state);
    state.passes['engine:codex-local'] = { head: HEAD, carried: [{ title: 'T', file: 'a.js', severity: 'medium', settled_severity: 'medium', already_ruled: 'T', from: 'residual', residual: 'T: why' }] };
  });
  const { code, out, err } = run(t, r, ['7']);
  assert.equal(code, 1);
  assert.match([...out, ...err].join('\n'), /accepted residual "T: why" waived a finding above low severity/u);
});

// Issue #256: the paths check guards every AI host's instruction files, and the knowledge docs the start hook loads.
const HOST_FILES = [
  'AGENTS.md', 'packages/api/AGENTS.md', 'CLAUDE.md', 'a/b/CLAUDE.md', 'GEMINI.md', 'docs/GEMINI.md',
  'AGENTS.override.md', 'sub/AGENTS.override.md', 'CLAUDE.local.md', 'sub/CLAUDE.local.md', 'AGENT.md', 'QWEN.md', 'sub/qwen.md',
  '.github/copilot-instructions.md', '.github/instructions/a.instructions.md',
  '.cursor/rules/a.mdc', 'packages/x/.cursor/rules/a.mdc', '.cursorrules', '.clinerules', '.clinerules/a.md', '.windsurf/rules/a.md', 'pkg/.windsurf/rules/a.md', '.windsurfrules',
];

test('a changed instruction file of any AI host is off (paths), at the root and nested, and includeGuardedPaths lifts it', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  for (const file of HOST_FILES) {
    assert.deepEqual(reasonOf(t, r, onStack(branches(TEAM, TEAM), 'src/app.js', file)), [1, 'paths'], file);
    assert.match(run(t, r, ['7'], onStack(branches(TEAM, TEAM), file)).out[0], new RegExp(`it changes ${named(file)}, which instructs AI sessions`, 'u'), file);
    assert.deepEqual(reasonOf(t, r, onStack(branches(LIFTED, LIFTED), 'src/app.js', file)), [0, null], `lifted: ${file}`);
  }
});

// The default branch's knowledge folder: `index` is each index file by name, as its text or a function standing in for
// the read; `folder` the knowledge folder from the top of the repository; `listing` the folder's read, when not its names.
const knowledge = (index = { '10-rules.json': { dir: 'docs', always: ['rules.md'], docs: {} } }, folder = '.aidrian/knowledge', listing = null) => ({
  [`acme/notes@main:${folder}`]: listing ?? Object.keys(index),
  ...Object.fromEntries(Object.entries(index).map(([name, raw]) => [`acme/notes@main:${folder}/${name}`, typeof raw === 'string' || typeof raw === 'function' ? raw : JSON.stringify(raw)])),
});
const started = (autoMerge = TEAM, index, folder) => ({ 'acme/notes@main:.aidrian/config.json': configText(autoMerge), ...knowledge(index, folder) });
const changes = (files, ...paths) => ({ files, view: { files: paths.map((each) => (typeof each === 'string' ? { path: each, changeType: 'MODIFIED' } : each)), changedFiles: paths.length } });
const LOADED = 'auto-merge off for #7: it changes "docs/rules.md", a knowledge doc the start hook loads into every session';
const serverError = () => {
  throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Server Error (HTTP 500)\n' });
};

test('a knowledge doc the default branch loads into every session is off (paths); a doc of its bucket it does not load is not', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const human = run(t, r, ['7'], changes(started(), 'src/app.js', 'docs/rules.md'));
  assert.deepEqual([human.code, human.out[0]], [1, LOADED]);
  assert.ok(contentsReads(human.calls).some((call) => call[2] === '.aidrian/knowledge' && call[3] === 'refs/heads/main'), 'the default branch\'s folder');
  assert.ok(contentsReads(human.calls).some((call) => call[2] === '.aidrian/knowledge/10-rules.json' && call[3] === 'refs/heads/main'), 'and its index');
  assert.deepEqual(reasonOf(t, r, changes(started(), 'DOCS/Rules.md')), [1, 'paths'], 'compared ignoring case');
  for (const file of ['docs/guide.md', 'docs/rules.md.bak', 'other/rules.md']) assert.deepEqual(reasonOf(t, r, changes(started(), file)), [0, null], file);
  const two = { '10-rules.json': { dir: 'docs', always: ['rules.md'], docs: {} }, '20-api.json': { dir: 'api/docs', always: ['a.md', 'deep/b.md'], docs: {} } };
  for (const file of ['api/docs/a.md', 'api/docs/deep/b.md']) assert.deepEqual(reasonOf(t, r, changes(started(TEAM, two), file)), [1, 'paths'], `every bucket: ${file}`);
  assert.deepEqual(reasonOf(t, r, changes(started(TEAM, { 'README.md': 'not an index' }, '.aidrian/knowledge'), 'docs/rules.md')), [0, null], 'a file that is no .json index');
  assert.deepEqual(reasonOf(t, r, changes({ 'acme/notes@main:.aidrian/config.json': configText(TEAM) }, 'docs/rules.md')), [0, null], 'no knowledge folder on the default branch (404): no docs');
  assert.deepEqual(reasonOf(t, r, changes(started(LIFTED), 'docs/rules.md')), [0, null], 'includeGuardedPaths lifts it');

  // A base other than the default branch: the default branch's indexes decide.
  const stacked = { ...started(), 'acme/notes@feat/stack:.aidrian/config.json': configText(TEAM) };
  assert.deepEqual(reasonOf(t, r, onStack(stacked, 'docs/rules.md')), [1, 'paths'], 'on a stack');
});

test('the knowledge folder a pointer file names is guarded whole, and a project below the root reads its own', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const moved = {
    'acme/notes@main:.aidrian.json': JSON.stringify({ dir: 'harness' }),
    'acme/notes@main:harness/config.json': configText(TEAM),
    ...knowledge(undefined, 'harness/knowledge'),
  };
  const added = run(t, r, ['7'], changes(moved, { path: 'harness/knowledge/20-new.json', changeType: 'ADDED' }));
  assert.deepEqual([added.code, added.out[0]], [1, 'auto-merge off for #7: it changes "harness/knowledge/20-new.json", in the default branch\'s knowledge folder, which decides what the start hook loads']);
  assert.deepEqual(reasonOf(t, r, changes(moved, 'docs/rules.md')), [1, 'paths'], 'its always doc');
  assert.deepEqual(reasonOf(t, r, changes(moved, 'harness/notes.md')), [0, null], 'beside the folder');
  // Where that folder, or one that holds it or an always doc, is now a link, a file, or a submodule.
  const loaded = { docs: ['apps/web/docs/rules.md'], folder: 'harness/knowledge' };
  for (const file of ['harness/knowledge', 'harness', 'Harness', 'apps', 'apps/web/docs']) {
    assert.equal(pathsProblem({ files: [{ path: file, changeType: 'ADDED' }], changedFiles: 1 }, '', { startDocs: loaded }), `it changes ${JSON.stringify(file)}, which stands where the default branch keeps the knowledge folder or a doc the start hook loads`);
  }
  // By the fold of a path, as a disk that ignores case or Unicode form reads it: a long s, a Kelvin sign, a sharp s, a ligature, and each form of an accent.
  const spelled = { docs: ['docs/stra\u00dfe.md', 'docs/caf\u00e9.md', 'docs/rules.md', 'docs/fig.md'], folder: 'ma\u00df/knowledge' };
  for (const file of ['docs/STRASSE.md', 'docs/cafe\u0301.md', 'docs/CAFE\u0301.md', 'docs/rule\u017f.md', 'docs/\ufb01g.md', 'ma\u00df/\u212anowledge/x.json', 'MASS/knowledge/x.json', 'mass/knowledge', 'MASS']) {
    assert.match(pathsProblem({ files: [{ path: file, changeType: 'ADDED' }], changedFiles: 1 }, '', { startDocs: spelled }) ?? '', /the start hook loads/u, file);
  }
  for (const file of ['docs/strase.md', 'docs/cafe.md', 'docs/g.md']) assert.equal(pathsProblem({ files: [{ path: file, changeType: 'ADDED' }], changedFiles: 1 }, '', { startDocs: spelled }), null, file);
  for (const file of ['.AIDRIAN.json', 'x/.aidrian/con\ufb01g.json', 'harne\u017f\u017f/CON\ufb01G.json', 'harne\u00df/config.json']) assert.equal(isPolicyPath(file, ['harness/config.json']), true, file);
  const one = (file, options) => pathsProblem({ files: [{ path: file, changeType: 'ADDED' }], changedFiles: 1 }, '', options);
  assert.match(one('.github/work\ufb02ows/ci.yml') ?? '', /which instructs AI sessions, or decides CI's verdict/u, 'a ligature in the workflow folder');
  for (const [file, policy] of [['harne\u00df/config.json', 'harness/config.json'], ['STRA\u1e9eE/config.json', 'stra\u00dfe/config.json']]) {
    for (const includeGuardedPaths of [false, true]) assert.equal(one(file, { policyFiles: [policy], includeGuardedPaths }), `it changes ${JSON.stringify(file)}, a file the gate reads its policy from`, file);
  }
  assert.match(one('x/.aidrian/con\ufb01g.json', { includeGuardedPaths: true }) ?? '', /a policy file of aidrian/u, 'a policy name, with the key on');
  assert.equal(movedPointer([{ path: 'harne\u00df/.aidrian.json' }], 'harness/')?.path, 'harne\u00df/.aidrian.json');
  assert.equal(movedPointer([{ path: 'other/.aidrian.json' }], 'harness/'), undefined);
  for (const file of ['harness/config.jso', 'x/harness/config.json']) assert.equal(isPolicyPath(file, ['harness/config.json']), false, file);
  for (const file of ['harness/know', 'app', 'apps/web/docs/rules.md.bak']) assert.equal(pathsProblem({ files: [{ path: file, changeType: 'ADDED' }], changedFiles: 1 }, '', { startDocs: loaded }), null, file);

  const below = projectBelow(t, 'apps/web', configText(TEAM));
  const own = { 'acme/notes@main:apps/web/.aidrian/config.json': configText(TEAM), ...knowledge(undefined, 'apps/web/.aidrian/knowledge') };
  const nested = run(t, below, ['7'], changes(own, 'apps/web/docs/rules.md'));
  assert.deepEqual([nested.code, nested.out[0]], [1, 'auto-merge off for #7: it changes "apps/web/docs/rules.md", a knowledge doc the start hook loads into every session']);
});

test('a knowledge index the default branch cannot give is off (paths), naming it; includeGuardedPaths lifts it as it lifts the guard', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const cases = [
    ['invalid JSON', started(TEAM, { '10-rules.json': '{' }), /\.aidrian\/knowledge\/10-rules\.json: invalid JSON/u],
    ['an always doc outside the bucket', started(TEAM, { '10-rules.json': { dir: 'docs', always: ['../x.md'] } }), /10-rules\.json: "always": "\.\.\/x\.md" must be a relative \.md path inside the bucket/u],
    ['an index read that fails', started(TEAM, { '10-rules.json': serverError }), /could not read \.aidrian\/knowledge\/10-rules\.json on acme\/notes main with gh \(gh: Server Error \(HTTP 500\)\)/u],
    ['an index with no file content', started(TEAM, { '10-rules.json': () => ({ type: 'symlink', target: 'x' }) }), /no file content for \.aidrian\/knowledge\/10-rules\.json/u],
    ['a folder read that fails', { ...started(), 'acme/notes@main:.aidrian/knowledge': serverError }, /could not read \.aidrian\/knowledge on acme\/notes main with gh \(gh: Server Error \(HTTP 500\)\)/u],
    ['a folder that is a file', { ...started(), 'acme/notes@main:.aidrian/knowledge': () => ({ type: 'file', encoding: 'base64', content: '' }) }, /no listing of \.aidrian\/knowledge on acme\/notes main/u],
  ];
  for (const [name, files, why] of cases) {
    const result = run(t, r, ['7'], changes(files, 'src/app.js'));
    assert.equal(result.code, 1, name);
    assert.match(result.out[0], /^auto-merge off for #7: the default branch's knowledge cannot say which docs the start hook loads into every session \(/u, name);
    assert.match(result.out[0], why, name);
  }
  const lifted = { ...started(LIFTED), 'acme/notes@main:.aidrian/knowledge': serverError };
  assert.deepEqual(reasonOf(t, r, changes(lifted, 'src/app.js')), [0, null], 'with includeGuardedPaths on, as for every guard');
});

test('review: a none_needed of a knowledge doc the start hook loads, or with indexes the default branch cannot give, is off whatever includeGuardedPaths says', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const lifted = listing(['**'], { includeGuardedPaths: true });
  const withKnowledge = (extra = {}) => ({ ...onMain(lifted), ...knowledge(), ...extra });
  assert.deepEqual(reasonOf(t, r, changes(withKnowledge(), 'docs/guide.md')), [0, null], 'a doc it does not load');
  const [code, line] = reviewOf(t, r, changes(withKnowledge(), 'docs/rules.md'));
  assert.equal(code, 1);
  assert.match(line, OFF);
  assert.match(line, /it changes "docs\/rules\.md", a knowledge doc the start hook loads into every session/u);
  const [broken, why] = reviewOf(t, r, changes(withKnowledge({ 'acme/notes@main:.aidrian/knowledge/10-rules.json': '{' }), 'docs/guide.md'));
  assert.equal(broken, 1);
  assert.match(why, OFF);
  assert.match(why, /the default branch's knowledge cannot say which docs the start hook loads into every session \(.*10-rules\.json: invalid JSON/u);
});

// Issue #259: the none_needed route reads each changed file's mode at the head, and only a regular file passes.
test('review: a none_needed whose changed file is a symlink or a submodule at the head, or whose tree cannot be read, is off', (t) => {
  const r = repo(t);
  r.record((state) => noneNeeded(state));
  const every = onMain(listing(['**']));
  const plain = run(t, r, ['7', '--json'], { files: every, view: changing('README.md', 'docs/deep/x.md') });
  assert.deepEqual([plain.code, json(plain).reason], [0, null], 'an ordinary file passes');
  assert.deepEqual(plain.calls.filter((call) => call[0] === 'tree'), [
    ['tree', 'acme/notes', HEAD, 'github.com'], ['tree', 'acme/notes', 'tree:docs', 'github.com'], ['tree', 'acme/notes', 'tree:docs/deep', 'github.com'],
  ], 'the head, then each folder on the way, each once');
  assert.deepEqual(reasonOf(t, r, { files: every, view: changing('README.md'), modes: { 'README.md': '100755' } }), [0, null], 'an executable file is a regular file');
  const removed = { files: [{ path: 'README.md', changeType: 'MODIFIED' }, { path: 'docs/old.md', changeType: 'DELETED' }], changedFiles: 2 };
  assert.deepEqual(reasonOf(t, r, { files: every, view: removed }), [0, null], 'a deleted file is not at the head, and is not looked up');

  const off = (options, why, name) => {
    const [code, line] = reviewOf(t, r, { files: every, ...options });
    assert.equal(code, 1, name);
    assert.match(line ?? '', OFF, name);
    assert.match(line, why, name);
  };
  off({ view: changing('README.md'), modes: { 'README.md': '120000' } }, /it changes "README\.md", a symbolic link at the head, which a server or site builder may follow/u, 'a symlink at README.md');
  off({ view: changing('docs/x.md'), modes: { 'docs/x.md': '160000' } }, /it changes "docs\/x\.md", a submodule at the head, whose files no review read/u, 'a submodule at docs/x.md');
  off({ view: changing('README.md'), tree: serverError }, /the head's tree at abcdef1 cannot be read \(gh: Server Error \(HTTP 500\)\)/u, 'a tree read that fails');
  off({ view: changing('README.md'), tree: () => ({ sha: HEAD, tree: [{ path: 'README.md', mode: '100644', type: 'blob' }], truncated: true }) }, /the forge returned no whole tree of the repository root at head abcdef1/u, 'a truncated tree');
  off({ view: changing('README.md'), tree: () => ({ sha: HEAD }) }, /the forge returned no whole tree of the repository root/u, 'no entries');
  off({ view: changing('README.md'), tree: () => ({ sha: HEAD, tree: [], truncated: false }) }, /it changes "README\.md", which the head's tree does not hold/u, 'a file the head does not hold');
  off({ view: changing('docs/x.md'), tree: () => ({ sha: HEAD, tree: [{ path: 'docs', mode: '120000', type: 'blob', sha: 'x' }], truncated: false }) }, /it changes "docs\/x\.md", below "docs", which is no folder at the head/u, 'a folder that is a link');
  off({ view: changing('README.md'), modes: { 'README.md': '100664' } }, /whose mode at the head is 100664, not a regular file's/u, 'any other mode');
  const received = repo(t);
  received.record((state) => finished(state));
  assert.deepEqual(run(t, received, ['7'], { files: every, view: changing('README.md') }).calls.filter((call) => call[0] === 'tree'), [], 'a received review reads no tree');
});

test('reviewProblem holds on a waiver whose record holds no text, and names the finding by id', () => {
  const head = 'b'.repeat(40);
  const state = { ...emptyState(5, 'acme/notes'), outcome: { status: 'received', head, at: '2026-11-11T00:00:00Z' }, passes: {
    'engine:codex-local': { head, list: [], carried: [{ id: 'R2-3', mint: '0000000a', ruled_id: 'R1-1', file: 'src/a.js', severity: 'medium', settled_severity: 'medium', residual: true, from: 'residual' }] },
  } };
  assert.equal(reviewProblem(state, head), 'an accepted residual waived finding R1-1, above low severity, so the merge waits for the Human');
  state.passes['engine:codex-local'].carried[0].ended = true;
  state.passes['agent:code-reviewer'] = { head, list: [{ id: 'R1-9', file: 'src/a.js', state: 'fixed' }, { file: 'src/a.js', state: 'fixed' }] };
  assert.match(reviewProblem(state, head), /finding R1-1, above low severity and no listing holds it fixed/u, 'a listing of another id, or of none, ends nothing');
});

// The closing-word refusal (reason `closes`): a project run's issue session, whose unattended mark names its issue,
// merges only a pull request whose title, body, and commits close, and whose title links, no other issue of a team the
// run knows (lib/closing-words.mjs).
const TEAM_KEYS = { own: 'ENG-1', prefixes: new Set(['ENG', 'TAX']) };
// `title` and `body` are the pull request's as the review trail gives them, with the issues the forge links to close at
// the merge (none by default); `trail` overrides fields of that trail, and 'down' makes its read fail. The REST view
// (`forge.pull`) gives the commit count, and a title and body of its own, `pullTitle` and `pullBody`, which the gate
// never judges: the trail is its one snapshot of the text and the links. `duringCommits(trail)` runs while the commits
// are listed, as an edit on the forge would land then.
function closing(t, { title = 'feat(export): add CSV export', body = 'Fixes ENG-1', messages = ['feat: export'], context = TEAM_KEYS, runIssue = () => context, commits, pullHead = HEAD, trail = {}, pullTitle = 'chore: an older title', pullBody = '', duringCommits = () => {} } = {}) {
  const r = repo(t);
  r.record((state) => finished(state));
  const { forge, calls } = fakeForge();
  const listed = messages.map((message, i) => ({ sha: `${i}`.repeat(40), commit: { message } }));
  forge.pull = (repo, n, { host } = {}) => (calls.push(['pull', repo, n, host]), { head: { sha: pullHead }, title: pullTitle, body: pullBody, commits: commits ?? listed.length });
  forge.changeCommits = (repo, n, { host } = {}) => (calls.push(['changeCommits', repo, n, host]), duringCommits(trail, listed), listed);
  forge.reviewTrail = (...args) => {
    calls.push(['reviewTrail', ...args.slice(0, 2)]);
    if (trail === 'down') throw Object.assign(new Error('trail'), { stderr: 'HTTP 502\n' });
    return { head: HEAD, base: 'main', title, body, closingIssues: [], closingIssuesComplete: true, mergeQueue: false, ...trail };
  };
  const out = [];
  const err = [];
  // A session no Human attends, named: its hold is this checkout, as such a session's mark is, and its id is one a mark
  // can be filed under, since the gate refuses a caller that proves none whatever its host.
  const code = runAutoMerge(['7', '--json'], r.project, { forge, unattended: () => true, held: () => ({ root: r.dir }), runHost: DELIVERS, session: SESSION, runIssue, out: { log: (line) => out.push(line), error: (line) => err.push(line) } });
  const { reason = null, why = null, others } = out.length ? JSON.parse(out[0]) : {};
  return { code, out, err, calls, reason, why, others };
}
// Past closes, on to merge trust, which this trail, with no review of the bot's, does not pass.
const passes = (result, label) => {
  assert.deepEqual([result.code, result.reason], [1, 'trust'], `${label}: ${result.why}`);
};

test('closes: an issue session\'s pull request that closes only its own issue goes on to merge trust', (t) => {
  for (const given of [
    {},
    { body: 'Fixes eng-1 and refs ENG-2', messages: ['fix(api): handle ENG-3 in the export', 'Resolves: ENG-1'] },
    { context: { own: '5', prefixes: new Set() }, body: 'Closes #5, and https://github.com/acme/notes/issues/5' },
    // Tokens shaped like keys of no team the run knows, and a list a line break ends.
    { title: 'fix: utf-8 BOM', messages: ['fix: x86-64 build', 'Fixed SHA-256 check', 'fix: e2e-2 flake'] },
    { body: 'Closes ENG-1\n\nTAX-13 covers the rest' },
    { title: 'feat(ENG-1): export' },
    { title: 'ENG-1-export: x', body: 'Fixes ENG-1-export\r\nENG-9 is next' },
  ]) {
    const result = closing(t, given);
    passes(result, JSON.stringify(given, (k, v) => (v instanceof Set ? [...v] : v)));
    assert.deepEqual(result.calls.filter((call) => ['pull', 'changeCommits'].includes(call[0])).map((call) => call[0]), ['pull', 'changeCommits']);
  }
  // Merge trust takes no policy of a base the trail says a retarget moved the pull request from.
  const moved = closing(t, { trail: { base: 'release' } });
  assert.deepEqual([moved.code, moved.reason], [1, 'team'], moved.why);
  assert.match(moved.why, /the review trail reads its base as release, not main/u);
});

test('closes: a title, body, or commit that closes, or a title that names, another issue of a known team is off (closes), before merge trust', (t) => {
  for (const [given, where] of [
    [{ body: 'Fixes ENG-1, ENG-9' }, /its body says "Fixes ENG-9"/u],
    [{ title: 'fix: export (closes ENG-4)' }, /its title says "closes ENG-4"/u],
    [{ messages: ['feat: export', 'Completes TAX-2'] }, /commit 1111111 says "Completes TAX-2"/u],
    [{ body: 'Resolves https://linear.app/acme/issue/ENG-7/slug' }, /ENG-7/u],
    [{ context: { own: '5', prefixes: new Set() }, body: 'Closes other/repo#5' }, /"Closes other\/repo#5"/u],
    [{ body: 'Fixes #3' }, /"Fixes #3"/u],
    [{ body: 'Fixes https://example.com/x, ENG-9' }, /"Fixes ENG-9"/u],
    // Any white space but a line break separates: a no-break space, an em space, a lone CR.
    [{ body: 'Fixes ENG-9' }, /"Fixes ENG-9"/u],
    [{ body: 'Fixes ENG-1, ENG-9' }, /"Fixes ENG-9"/u],
    [{ body: 'Fixes\rENG-9' }, /"Fixes ENG-9"/u],
    // Before the first reference, a line break separates too: the forge reads the word and the key on the next line.
    [{ body: 'Fixes\nTAX-5' }, /"Fixes TAX-5"/u],
    [{ body: 'Closes:\r\n\r\n  ENG-9 and more' }, /"Closes ENG-9"/u],
    // A key a hyphen joins to more text still counts.
    [{ body: 'Fixes ENG-9-export' }, /"Fixes ENG-9"/u],
    [{ title: 'ENG-9-export: x' }, /its title names "ENG-9"/u],
    // A key of a team the run does not know is passed over, and the list goes on.
    [{ body: 'Fixes ACME-1, TAX-40' }, /"Fixes TAX-40"/u],
    [{ body: 'Fixes utf-8 and TAX-40' }, /"Fixes TAX-40"/u],
    [{ context: { own: null, prefixes: null } }, /the issue its unattended mark names, and that mark names none it can read/u],
    [{ context: { own: 'ENG-1', prefixes: null }, title: 'fix: utf-8 BOM' }, /its title says "fix utf-8"/u],
  ]) {
    const result = closing(t, given);
    assert.deepEqual([result.code, result.reason], [1, 'closes'], JSON.stringify(given));
    assert.match(result.why, where);
  }
  // A key in the title links that issue, with or without a closing word.
  const links = [{ number: 8, repo: 'acme/notes' }, { number: 9, repo: 'acme/notes' }];
  const titled = closing(t, { title: 'feat: export, see TAX-12 and TAX-13', body: 'Fixes ENG-8, ENG-9', trail: { closingIssues: links } });
  assert.deepEqual([titled.reason, /its title names "TAX-12", which links that issue/u.test(titled.why)], ['closes', true]);
  // Every other issue the merge would close is a refusal of its own, each the forge links included.
  assert.deepEqual(titled.others.filter(({ reason }) => reason !== 'trust').map(({ reason, why }) => [reason, /"(TAX-\d+|Fixes ENG-\d)"|notes#\d/u.exec(why)?.[0]]), ['"TAX-13"', '"Fixes ENG-8"', '"Fixes ENG-9"', 'notes#8', 'notes#9'].map((each) => ['closes', each]));
});

test('closes: a list longer than the gate reads is off; a cut commit list is off; a head that moved is an error, not a refusal', (t) => {
  const long = closing(t, { body: `Fixes ${Array(50).fill('ENG-1').join(', ')}, ENG-9` });
  assert.deepEqual([long.reason, /lists more than 50 references after a closing word/u.test(long.why)], ['closes', true]);
  const cut = closing(t, { commits: 300, body: 'Fixes ENG-9' });
  assert.match(cut.why, /gh listed 1 of its 300 commits, and GitHub lists at most 250/u);
  assert.match(cut.others[0].why, /its body says "Fixes ENG-9"/u, 'and what the gate did read is listed');
  const moved = closing(t, { pullHead: OLD });
  assert.equal(moved.code, 3, 'the stop command waits on an error');
  assert.match(moved.err.join('\n'), /the head of #7 moved from abcdef1 to 1234567 while the gate read its commits/u);
  const down = closing(t, { trail: 'down' });
  assert.equal(down.code, 3);
  assert.match(down.err.join('\n'), /could not read the review trail of #7 with gh \(HTTP 502\)/u);
  assert.match(closing(t, { trail: { title: null } }).why, /the forge gave no title or body for #7/u);
  // What the forge did give is judged after it: the title or the body, whichever is there, and the links of a list cut short.
  const partly = (trail, commits = []) => closingProblems({ pull: () => ({ head: { sha: HEAD }, commits: commits.length && 300 }), changeCommits: () => commits }, { repo: 'acme/notes', host: 'github.com', number: 7, head: HEAD }, TEAM_KEYS, () => ({ head: HEAD, title: 'see TAX-12', body: 'Fixes ENG-9', closingIssues: [], closingIssuesComplete: true, ...trail }))
    .map((why) => /listed 2 of its 300|with no message|no title or body|names "TAX-12"|says "Fixes ENG-9"|gave only part|notes#8/u.exec(why)?.[0]);
  assert.deepEqual(partly({ title: undefined }), ['no title or body', 'says "Fixes ENG-9"']);
  assert.deepEqual(partly({ body: undefined }), ['no title or body', 'names "TAX-12"']);
  assert.deepEqual(partly({ body: null, closingIssues: [{ number: 8, repo: 'acme/notes' }], closingIssuesComplete: false }), ['names "TAX-12"', 'gave only part', 'notes#8']);
  assert.deepEqual(partly({ title: '', body: '', closingIssues: null }), ['gave only part']);
  // A commit with no message is named beside a list cut short.
  assert.deepEqual(partly({ title: '', body: '' }, [{}, { commit: { message: 'Fixes ENG-9' } }]), ['listed 2 of its 300', 'with no message', 'says "Fixes ENG-9"']);
});

test('closes: an issue the forge links to close at the merge, by hand in the sidebar included, other than the run\'s own, or a cut list of them, is off (closes) (#448)', (t) => {
  const linked = (closingIssues, extra = {}) => ({ closingIssues, closingIssuesComplete: true, ...extra });
  for (const [trail, why] of [
    [linked([{ number: 12, repo: 'acme/notes' }]), /the forge links issue acme\/notes#12 to the pull request to close at the merge, which may be by hand in its sidebar, so its merge would close an issue other than its own issue ENG-1/u],
    [linked([{ number: 5, repo: 'other/repo' }]), /links issue other\/repo#5/u],
    [linked([], { closingIssuesComplete: false }), /the forge gave only part of the issues it links to the pull request to close at the merge/u],
    [{ closingIssues: undefined, closingIssuesComplete: undefined }, /only part of the issues it links/u],
  ]) {
    const result = closing(t, { trail });
    assert.deepEqual([result.code, result.reason], [1, 'closes'], JSON.stringify(trail));
    assert.match(result.why, why);
  }
  // Its own issue alone, linked: past closes, on to merge trust, which reads the same trail once.
  const own = closing(t, { context: { own: '12', prefixes: new Set() }, body: 'Closes #12', trail: linked([{ number: 12, repo: 'acme/notes' }]) });
  assert.equal(own.reason, 'trust', own.why);
  assert.equal(own.calls.filter((call) => call[0] === 'reviewTrail').length, 1, 'one trail read serves closes and merge trust');
  const none = closing(t, { trail: linked([]) });
  assert.equal(none.reason, 'trust', 'no issue linked');
  // A trail of another head is a race, an error the stop waits on.
  const moved = closing(t, { trail: linked([], { head: OLD }) });
  assert.equal(moved.code, 3);
  assert.match(moved.err.join('\n'), /the head of #7 moved from abcdef1 to 1234567 while the gate read its title, body, and the issues it closes/u);
});

test('closes: the title and body are judged from the review trail, the same snapshot as the closing links, never the REST view read beside it (#448)', (t) => {
  // An edit between the reads, the head unchanged: the REST view still shows an older title and body.
  const edited = closing(t, { title: 'fix: export, closes ENG-9', pullTitle: 'fix: export', pullBody: 'Fixes ENG-1' });
  assert.deepEqual([edited.reason, /its title says "closes ENG-9"/u.test(edited.why)], ['closes', true], edited.why);
  const cleaned = closing(t, { body: 'Fixes ENG-1', pullTitle: 'fix: export, closes ENG-9', pullBody: 'Fixes ENG-9' });
  passes(cleaned, 'the REST view\'s older text is not judged');
  assert.equal(cleaned.calls.filter((call) => call[0] === 'reviewTrail').length, 1, 'one trail serves the text, the links, and merge trust');
});

test('closes: a push while the commits are read, which changes their count, is a moved head the stop retries on, never closes (#448)', (t) => {
  const pushed = closing(t, { duringCommits: (trail, listed) => {
    listed.push({ sha: '9'.repeat(40), commit: { message: 'fix: later' } });
    trail.head = OLD;
  } });
  assert.equal(pushed.code, 3, `an error, not a refusal: ${pushed.why}`);
  assert.match(pushed.err.join('\n'), /the head of #7 moved from abcdef1 to 1234567 while the gate read its title, body, and the issues it closes/u);
  // A commit with no message on a head that moved: the same retry.
  const blank = closing(t, { duringCommits: (trail, listed) => {
    listed[0].commit.message = null;
    trail.head = OLD;
  } });
  assert.equal(blank.code, 3);
  // The head unchanged, the list still short: closes, as before.
  assert.match(closing(t, { commits: 300 }).why, /gh listed 1 of its 300 commits/u);
  assert.match(closing(t, { duringCommits: (trail, listed) => (listed[0].commit.message = null) }).why, /gh returned a commit of #7 with no message/u);
});

test('closes: a sidebar link added while the commits are read is seen: the trail is taken after them (#448)', (t) => {
  const linked = closing(t, { duringCommits: (trail) => (trail.closingIssues = [{ number: 12, repo: 'acme/notes' }]) });
  assert.deepEqual([linked.code, linked.reason], [1, 'closes'], linked.why);
  assert.match(linked.why, /the forge links issue acme\/notes#12 to the pull request to close at the merge/u);
  const order = linked.calls.map((call) => call[0]).filter((name) => ['pull', 'changeCommits', 'reviewTrail'].includes(name));
  assert.deepEqual(order, ['pull', 'changeCommits', 'reviewTrail'], 'the commits first, then the one snapshot');
});

test('closes: a session no mark names an issue for, and an attended one, read no closing words', (t) => {
  const unmarked = closing(t, { runIssue: () => undefined, body: 'Fixes ENG-9' });
  passes(unmarked, 'unmarked');
  assert.ok(!unmarked.calls.some((call) => call[0] === 'changeCommits'));
  const r = repo(t);
  r.record((state) => finished(state));
  const { forge, calls } = fakeForge();
  const out = [];
  assert.equal(runAutoMerge(['7', '--json'], r.project, { forge, session: SESSION, runHost: DELIVERS, runIssue: () => TEAM_KEYS, out: { log: (line) => out.push(line), error: () => {} } }), 0);
  assert.ok(!calls.some((call) => call[0] === 'pull'), 'an attended session reads no closing words');
});

// ---- a judge's verdict at the round cap (docs/config.md#unattended-waiver)

const CAP_AT = '2026-11-03T14:00:00.000Z';
const BOT = 'chatgpt-codex-connector';
// The review bot's status card on `sha`, as the review trail gives a comment, passing it with nothing found.
const botCard = (sha = HEAD) => ({
  id: 9, login: BOT, bot: true, association: 'NONE', at: '2026-11-03T14:10:00Z', editors: [BOT], editsComplete: true,
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: false, has_unresolved_findings: false, status: 'completed' } })} -->`,
});
// The default branch's config with the unattended waiver allowed, or as `waiver` says.
const waiverConfig = (waiver = { allow: true }) => JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: TEAM, unattendedWaiver: waiver } });
// A record stopped at the round cap on `head`, with a judge's `waive` there, its agent id and session named.
// Its cause is open findings of this machine's reviewers alone, here none (review/run.mjs capCause), and it names no flow
// for the Human on that head.
const capped = (head = HEAD, entry = {}, cause = {}) => (state) => {
  state.outcome = {
    status: 'round_limit', head, at: CAP_AT,
    cap: { head, reviewed: head, items: [], counted: 0, itemized: true, unrun: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [], ...cause },
  };
  state.signoffable = { head, flows: [] };
  state.waivers = [{ head, kind: 'round_cap', verdict: 'waive', reason: 'every open finding is a nit', judge: 'unknown', judge_id: 'judge-1', session: 'sess-1', at: '2026-11-03T14:40:00.000Z', ...entry }];
};
// The judge's dispatch in the recording session's dispatch log.
function logJudge(r, rows = [{ event: 'dispatch', ts: '2026-11-03T14:30:00.000Z', session_id: 'sess-1', dispatcher: 'main', agent_id: 'judge-1', agent_type: 'aidrian:code-reviewer' }]) {
  const file = logPath(r.project, loadConfig(r.project).config);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
}

// auto-merge over fakeForge with the default branch's config `config` and a review trail whose bot card passes `card`.
// A host whose hook confirms a judge's dispatch, as Claude Code's does.
const CONFIRMS = { name: 'claude-code', capabilities: { mergeGuard: true, judgeDispatch: true } };
// `closing`, when given, is { context, title?, body? }: the pull request's title and body on the forge, and the issue
// and teams its project run holds it to. `mark`, when given, is the one read of the session's mark that both the run's
// budget and the closing words come from, in place of `run`.
function waived(t, r, { config = waiverConfig(), card = HEAD, run = undefined, unattended = false, head = HEAD, runHost = CONFIRMS, closing = null, mark = null, body = null, trail = {}, view = {}, restFiles, asIs = false } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  if (!asIs) asPlanned(r, { files: { 'acme/notes@main:.aidrian/config.json': config } });
  const { forge, calls } = fakeForge({ files: { 'acme/notes@main:.aidrian/config.json': config }, view: { headRefOid: head, ...view }, restFiles, ...(body === null ? {} : { pullHead: () => ({ head: { sha: head }, body }) }) });
  // The issues the forge links to close at the merge: `closing.linkDuringCommits` is linked while the commits are read.
  const live = { closingIssues: [] };
  forge.reviewTrail = (repoName, n, { host, paths } = {}) => {
    calls.push(['reviewTrail', repoName, n, host, paths]);
    return {
      viewer: 'adrian', head, base: 'main', baseOid: BASE_TIP, author: 'adrian', draft: false, mergeQueue: false, reviewDecision: '', latestReviews: [],
      checks: { head, rows: [{ name: 'e2e', state: 'SUCCESS' }], complete: true }, files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 1, filesComplete: true,
      reviews: [], reviewsComplete: true, comments: card === null ? [] : [botCard(card)], commentsComplete: true,
      closingIssues: live.closingIssues, closingIssuesComplete: true, title: closing?.title ?? 'feat: export', body: closing?.body ?? '',
      branches: { default: { name: 'main', pointer: null, config, knowledge: null }, base: { name: 'main', pointer: null, config } },
      ...trail,
    };
  };
  if (closing) {
    forge.pull = (repoName, n, { host } = {}) => (calls.push(['pull', repoName, n, host]), { head: { sha: head }, title: 'chore: an older title', body: 'Fixes OTHER-1', commits: 1 });
    forge.changeCommits = (repoName, n, { host } = {}) => {
      calls.push(['changeCommits', repoName, n, host]);
      if (closing.linkDuringCommits) live.closingIssues = closing.linkDuringCommits;
      return [{ sha: '0'.repeat(40), commit: { message: 'feat: export' } }];
    };
  }
  const reads = mark ? { mark } : { run: () => run, ...(closing ? { runIssue: () => closing.context } : {}) };
  const code = runAutoMerge(['7', '--json'], r.project, { forge, unattended: () => unattended, held: () => (unattended ? { root: r.dir } : null), runHost, session: SESSION, ...reads });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')), calls };
}
const waiverRepo = (t, local = { github: { autoMerge: 'on', unattendedWaiver: 'on' } }) => repo(t, { local });

// Full autonomy's stand-in at the round cap that no longer stands, here with full autonomy off, never closes the
// waiver's route: the gate tries the judge's verdict as the merge guard does after rejecting the stand-in.
test('auto-merge falls back to a judge\'s waive at the cap when the round-cap-filed entry recorded for the head cannot stand', (t) => {
  const r = waiverRepo(t);
  r.record((state) => {
    capped()(state);
    state.substitutes = [{ kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', url: 'https://github.com/acme/notes/issues/9', findings: [], comment: 101, by: 't', session: null, at: '2026-11-03T14:50:00.000Z' }];
  });
  logJudge(r);
  const on = waived(t, r);
  assert.equal(on.code, 0, on.result.why);
  assert.deepEqual([on.result.effective, on.result.waived, on.result.substitutes], [true, true, undefined]);
});

test('a round_limit a judge\'s waiver or full autonomy\'s stand-in lets through stands only under the review settings it was planned under (#257)', (t) => {
  const r = waiverRepo(t);
  const stale = plannedUnder({ flows: PAY_FLOW });
  const moved = `the review of head abcdef1 is \`round_limit\`, and it was planned under other review settings than main holds now (review.flows): ${AGAIN}`;
  r.record((state) => (capped()(state), state.outcome.settings = stale));
  logJudge(r);
  const judged = waived(t, r, { asIs: true });
  assert.deepEqual([judged.code, judged.result.reason, judged.result.why], [1, 'review', moved], 'a judge\'s waiver');
  assert.deepEqual([waived(t, r).code], [0], 'the same waiver under the settings main holds');
  r.record((state) => {
    capped()(state);
    state.outcome.settings = stale;
    state.substitutes = [{ kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', url: 'https://github.com/acme/notes/issues/9', findings: [], comment: 101, by: 't', session: null, at: '2026-11-03T14:50:00.000Z' }];
  });
  const filed = waived(t, r, { asIs: true });
  assert.deepEqual([filed.code, filed.result.reason, filed.result.why], [1, 'review', moved], 'full autonomy\'s stand-in');
});

test('auto-merge takes round_limit on the head with a judge\'s waive there, the gate on, and the bot\'s pass of that head: waived, exit 0', (t) => {
  const r = waiverRepo(t);
  r.record(capped());
  logJudge(r);
  const on = waived(t, r);
  assert.equal(on.code, 0, on.result.why);
  assert.deepEqual([on.result.effective, on.result.reason, on.result.waived], [true, null, true]);
  assert.equal(on.calls.filter(([name]) => name === 'reviewTrail').length, 1, 'the trail read once');
  // A session no Human attends meets merge trust too, on the same trail: read once still.
  const held = waived(t, r, { unattended: true });
  assert.deepEqual([held.code, held.result.waived], [0, true]);
  assert.equal(held.calls.filter(([name]) => name === 'reviewTrail').length, 1, 'merge trust reuses the waiver\'s trail');
  // A trail that lists a rename is judged by both its paths, as the guard judges it: here no flow of the Human's has either.
  const flows = { payments: { files: ['src/pay/**'], signoff: 'human', invariants: [{ id: 'p1', text: 'a payment is never charged twice' }] } };
  const paid = JSON.stringify({ ...JSON.parse(waiverConfig()), review: { flows } });
  const renaming = (from, to) => waived(t, r, { config: paid, view: { files: [{ path: to, changeType: 'RENAMED' }] }, restFiles: [{ filename: to, status: 'renamed', previous_filename: from }], trail: { files: [{ path: to, changeType: 'RENAMED' }] } });
  assert.deepEqual([renaming('src/a.js', 'src/b.js').result.why], [null]);
  assert.match(renaming('src/pay/a.js', 'src/b.js').result.why, /flow payments needs the Human's sign-off on head abcdef1 \(it changes a file of the flow\)/u);
  // A session no Human attends never leaves the merge to a merge queue, nor to a base whose queue the forge cannot tell;
  // an attended one is unchanged.
  for (const [mergeQueue, why] of [[true, /its base main requires a merge queue/u], [null, /whether its base main requires a merge queue cannot be told/u]]) {
    const queued = waived(t, r, { unattended: true, trail: { mergeQueue } });
    assert.deepEqual([queued.code, queued.result.reason], [1, 'team'], String(mergeQueue));
    assert.match(queued.result.why, why);
  }
  assert.equal(waived(t, r, { trail: { mergeQueue: true } }).code, 0, 'attended');
  // Nor takes the policy of a base the trail says a retarget moved it from.
  const moved = waived(t, r, { unattended: true, trail: { base: 'release' } });
  assert.equal(moved.code, 1);
  assert.match(moved.result.why, /the review trail reads its base as release, not main/u);
  // Without a verdict, round_limit is the review refusal as ever, and no waived field.
  r.record((state) => (capped()(state), (state.waivers = [])));
  const none = waived(t, r);
  assert.deepEqual([none.code, none.result.reason, none.result.waived], [1, 'review', undefined]);
  assert.match(none.result.why, /is `round_limit`, and no judge's verdict lets it merge: no judge's `waive` verdict stands for head abcdef1/u);
});

test('auto-merge refuses round_limit unless every part of the waiver holds: the exact head, the team on both branches, the machine, the bot, the findings, the judge', (t) => {
  const cases = [
    ['a new push voids the verdict', { head: OLD }, (r) => r.record(capped(HEAD)), /the last review covered abcdef1, not head 1234567/u],
    ['the team does not allow it', { config: waiverConfig({ allow: false }) }, (r) => r.record(capped()), /no judge's verdict lets it merge: the team does not allow it \(github\.unattendedWaiver\.allow on acme\/notes main\)/u],
    ['the bot has not passed the head', { card: null }, (r) => r.record(capped()), /a verdict never stands in for the review bot, and chatgpt-codex-connector\[bot\] has not passed head abcdef1/u],
    ['the bot passed another head', { card: OLD }, (r) => r.record(capped()), /has not passed head abcdef1/u],
    ['a high finding open', {}, (r) => r.record(capped(HEAD, {}, { items: [{ id: 'R1-1', severity: 'high', stage: 'local', reviewer: 'self', pass: 'self:0' }], counted: 1 })), /finding R1-1 is high, above medium/u],
    ['a violated invariant behind the cap', {}, (r) => r.record(capped(HEAD, {}, { flows: ['payments', 'search'] })), /flow payments has an invariant violated, unverified, or unsigned/u],
    ['a host that does not confirm a judge', { runHost: { name: 'codex', capabilities: { mergeGuard: true } } }, (r) => r.record(capped()), /this host \(codex\) does not confirm a judge's dispatch/u],
    ['a refuse after the waive', {}, (r) => r.record((state) => (capped()(state), state.waivers.push({ ...state.waivers[0], verdict: 'refuse', at: '2026-11-03T14:50:00.000Z' }))), /no judge's `waive` verdict stands for head abcdef1/u],
    ['a verdict naming no judge', {}, (r) => r.record(capped(HEAD, { judge_id: undefined, session: undefined })), /the verdict names no judge agent and session/u],
    ['a judge the dispatch log does not show', {}, (r) => r.record(capped(HEAD, { judge_id: 'judge-9' })), /the dispatch log holds no dispatch of the code-reviewer judge-9 by session sess-1/u],
    ['a project run whose ledger cannot be read', { run: 'gone' }, (r) => r.record(capped()), /the ledger of project run gone cannot be read, so its waived merges cannot be counted/u],
  ];
  for (const [name, options, edit, pattern] of cases) {
    const r = waiverRepo(t);
    edit(r);
    logJudge(r);
    const off = waived(t, r, options);
    assert.deepEqual([off.code, off.result.reason, off.result.waived], [1, 'review', undefined], name);
    assert.match(off.result.why, pattern, name);
    // A cause of the cap past the one named is listed, and the round cap itself never twice.
    assert.deepEqual(off.result.others.map(({ why }) => /verdict lets it merge: flow (\w+)/u.exec(why)?.[1]), name === 'a violated invariant behind the cap' ? ['search'] : [], name);
  }
  // This machine's switch off: the verdict counts for nothing, whatever the team says.
  const local = waiverRepo(t, { github: { autoMerge: 'on' } });
  local.record(capped());
  logJudge(local);
  const off = waived(t, local);
  assert.deepEqual([off.code, off.result.reason], [1, 'review']);
  assert.match(off.result.why, /this machine has not opted in \(github\.unattendedWaiver in \.aidrian\.local\.json\)/u);
  // The working copy allowing it lifts nothing: the team's switch is read on the forge.
  const working = repo(t, { local: { github: { autoMerge: 'on', unattendedWaiver: 'on' } } });
  writeFileSync(path.join(working.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: STATE, github: { ...CHECKS, autoMerge: TEAM, unattendedWaiver: { allow: true } } }));
  working.record(capped());
  logJudge(working);
  assert.equal(waived(t, working, { config: waiverConfig({ allow: false }) }).code, 1);
});

test('a judge\'s waiver at the cap never lets through a fix_now a body line accepted: above low it waits for the Human, low only while the body names it', (t) => {
  const TITLE = 'Tiles below the touch target';
  const named = `## Summary\n\nWhy.\n\n## Accepted residuals\n\n- ${TITLE}: ruled by product-manager\n`;
  const accepted = (severity) => (state) => {
    capped()(state);
    state.passes = { 'agent:ux': { head: HEAD, itemized: true, open: 0, list: [{ id: 'R1-2', title: TITLE, file: 'src/app.js', severity, likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual' }] } };
  };
  const medium = waiverRepo(t);
  medium.record(accepted('medium'));
  logJudge(medium);
  const held = waived(t, medium, { body: named });
  assert.deepEqual([held.code, held.result.reason, held.result.waived], [1, 'review', undefined]);
  assert.match(held.result.why, /a residual line of the body accepted a fix_now finding above low severity or marked security, and only the Human lets that merge/u);
  const low = waiverRepo(t);
  low.record(accepted('low'));
  logJudge(low);
  const still = waived(t, low, { body: named });
  assert.deepEqual([still.code, still.result.waived], [0, true], still.result.why);
  const dropped = waived(t, low, { body: '## Summary\n\nWhy.\n' });
  assert.deepEqual([dropped.code, dropped.result.reason, dropped.result.waived], [1, 'review', undefined]);
  assert.match(dropped.result.why, /the body at head abcdef1 no longer names finding R1-2, which a residual line of it accepted: run `aidrian pr review` again/u);
});

test('a waived round cap never lets auto-merge skip the Human\'s sign-off of a flow, attended or not: with it in the store, it merges', (t) => {
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const r = waiverRepo(t);
  r.record((state) => (capped()(state), (state.signoffable.flows = ['payments'])));
  logJudge(r);
  const attended = waived(t, r);
  // Reported as merge trust reports an owed sign-off, so a run parks it as a decision for the Human.
  assert.deepEqual([attended.code, attended.result.reason, attended.result.trust], [1, 'trust', 'signoff']);
  assert.match(attended.result.why, /flow payments needs the Human's sign-off on head abcdef1/u);
  // The Human signs it off on that head, in the store only a session they attend writes.
  recordHumanSignoff({ repo: 'acme/notes', pr: 7, flow: 'payments', head: HEAD, by: 'Adrian' });
  const signed = waived(t, r);
  assert.deepEqual([signed.code, signed.result.waived], [0, true]);
  // A deleted flow test in the cause needs the same, and the cause refuses it whatever the store holds.
  r.record(capped(HEAD, {}, { tests_removed: ['payments'] }));
  assert.match(waived(t, r).result.why, /deletes a test of flow payments/u);
});

test('a waived round cap still meets the closing-word check, first, and an owed sign-off names its flow and class', (t) => {
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const context = { own: 'ENG-1', prefixes: new Set(['ENG', 'OTHER']) };
  const r = waiverRepo(t);
  r.record(capped());
  logJudge(r);
  // Its own issue only: the waived merge goes on, once the closing words are read.
  const own = waived(t, r, { unattended: true, closing: { context, body: 'Fixes ENG-1' } });
  assert.deepEqual([own.code, own.result.waived], [0, true], own.result.why);
  assert.ok(own.calls.some(([name]) => name === 'changeCommits'), 'the closing words were read');
  // The judge's verdict reads the trail first; the closing check takes it again after its commit reads, and that
  // snapshot gives the title, body, and closing links, and serves merge trust. The REST view's older body, which closes
  // OTHER-1, is never judged (#448).
  const names = own.calls.map(([name]) => name);
  assert.equal(names.filter((name) => name === 'reviewTrail').length, 2, 'the waiver\'s read, then the closing check\'s');
  assert.ok(names.lastIndexOf('reviewTrail') > names.indexOf('changeCommits'), 'the snapshot comes after the commit reads');
  // A sidebar link added while the commits are read: off, closes, though the waiver read the trail before it.
  const late = waived(t, r, { unattended: true, closing: { context, body: 'Fixes ENG-1', linkDuringCommits: [{ number: 12, repo: 'acme/notes' }] } });
  assert.deepEqual([late.code, late.result.reason], [1, 'closes'], late.result.why);
  assert.match(late.result.why, /links issue acme\/notes#12/u);
  // Another issue after a closing word: off, closes, though the judge's verdict stands.
  const other = waived(t, r, { unattended: true, closing: { context, body: 'Fixes ENG-1\nFixes OTHER-9' } });
  assert.deepEqual([other.code, other.result.reason], [1, 'closes']);
  assert.match(other.result.why, /its body says "Fixes OTHER-9"/u);
  // A sign-off the Human owes, of a security flow: merge trust's stop, with the flow and its class for the run's park.
  r.record((state) => (capped()(state), (state.signoffable.flows = ['payments-security'])));
  const owed = waived(t, r, { unattended: true, closing: { context, body: 'Fixes ENG-1' } });
  assert.deepEqual([owed.code, owed.result.reason, owed.result.trust, owed.result.flow, owed.result.signoffClass], [1, 'trust', 'signoff', 'payments-security', 'security']);
  // With another issue closed too, closes comes first, as it comes before merge trust on any merge.
  const both = waived(t, r, { unattended: true, closing: { context, body: 'Fixes OTHER-9' } });
  assert.deepEqual([both.code, both.result.reason, both.result.flow], [1, 'closes', undefined]);
  // A record that names no flows for the head owes the same, and is listed after closes as well.
  r.record((state) => (capped()(state), delete state.signoffable));
  const untold = waived(t, r, { unattended: true, closing: { context, body: 'Fixes OTHER-9' } });
  assert.equal(untold.result.reason, 'closes');
  assert.match(untold.result.others.find(({ reason }) => reason === 'trust')?.why ?? '', /^the record names no flows the Human signs off on this head/u);
});

test('auto-merge reads the session\'s mark once, and the waiver\'s run budget comes from that read', (t) => {
  const r = waiverRepo(t);
  r.record(capped());
  logJudge(r);
  const gone = waived(t, r, { mark: () => ({ mark: { root: r.dir, project: 'gone', issue: 'ENG-1' } }) });
  assert.deepEqual([gone.code, gone.result.reason], [1, 'review']);
  assert.match(gone.result.why, /the ledger of project run gone cannot be read, so its waived merges cannot be counted/u);
  // A mark that cannot be read names a run whose budget cannot be counted.
  const unreadable = waived(t, r, { mark: () => ({ unreadable: true }) });
  assert.match(unreadable.result.why, /names a project run that cannot be read, so the run's waived merges cannot be counted/u);
  // markOnce reads once and gives that read on every call.
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-mark-once-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const read = markOnce('no-such-session', { home });
  assert.deepEqual(read(), { mark: null });
  assert.equal(read(), read(), 'the same read');
});

// ---- what else refuses, and what the config let through (issue #783)
const MORE = 'other refusals known so far, which may not be all: ';
const guardedWhy = (file) => `it changes ${JSON.stringify(file)}, which instructs AI sessions, or decides CI's verdict or auto-merge`;
const modified = (...files) => ({ files: files.map((each) => ({ path: each, changeType: 'MODIFIED' })), changedFiles: files.length });
const NO_RECORD = 'this machine holds no review record for it: run `aidrian pr review`';
const NOT_OPTED_IN = 'this machine has not opted in (github.autoMerge in .aidrian.local.json)';

test('a refusal keeps its first line, and lists every other one known with no further forge read, each refused path among them', (t) => {
  const r = repo(t, { local: 'off' });
  const view = { ...modified('AGENTS.md', 'src/app.js', '.github/workflows/ci.yml', 'CLAUDE.md'), latestReviews: ['bob', 'eve'].map((login) => ({ state: 'CHANGES_REQUESTED', author: { login } })) };
  const plain = run(t, r, ['7'], { view });
  assert.equal(plain.code, 1);
  assert.deepEqual(plain.out, [
    `auto-merge off for #7: ${guardedWhy('AGENTS.md')}`,
    `${MORE}6`,
    `- paths: ${guardedWhy('.github/workflows/ci.yml')}`,
    `- paths: ${guardedWhy('CLAUDE.md')}`,
    `- local: ${NOT_OPTED_IN}`,
    '- review: bob requested changes',
    '- review: eve requested changes',
    `- review: ${NO_RECORD}`,
  ]);
  assert.deepEqual(plain.calls.map(([name]) => name), ['change', 'repository', 'contents', 'contents', 'contents', 'changesOnto'], 'the reads the first refusal took, then what is based on the head branch, for a merge the Human asks for, and no other');
  const asJson = json(run(t, r, ['7', '--json'], { view }));
  assert.deepEqual([asJson.reason, asJson.why, asJson.othersComplete], ['paths', guardedWhy('AGENTS.md'), false]);
  assert.deepEqual(asJson.others.map(({ reason }) => reason), ['paths', 'paths', 'local', 'review', 'review', 'review']);
  // Both forms are one verdict, of one path, to the Stop hook's reader; the plain one is marked so, as it prints no route.
  assert.deepEqual(gateVerdicts(plain.out.join('\n')), [{ pr: 7, path: 'AGENTS.md', plain: true }]);
  assert.deepEqual(gateVerdicts(JSON.stringify(asJson)), [{ pr: 7, path: 'AGENTS.md' }]);
  for (const output of [plain.out.join('\n'), JSON.stringify(asJson)]) {
    assert.equal(isGateRefusal(output), true, 'actual gate output is a candidate');
    assert.equal(isGateRefusal(JSON.stringify({ content: output })), true, 'the transcript-escaped output is a candidate');
  }
  for (const output of ['merged pull request acme/notes#7', '{"status":"received","pr":7}', '{"effective":true,"reason":null,"pr":7}']) {
    assert.equal(isGateRefusal(output), false);
  }

  // With the team off nothing after it was judged, and no list read: what the view and this checkout say is still known, a
  // rename by its new path alone, and a view that holds more files than it counts, which no read would settle.
  const off = run(t, r, ['7', '--json'], {
    files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }, { ...CHECKS, requiredChecks: [] }) },
    view: { files: [{ path: 'SKILL.md', changeType: 'RENAMED' }, { path: 'b.js', changeType: 'RENAMED' }], changedFiles: 1 },
  });
  assert.deepEqual([off.code, json(off).reason, off.calls.some(([name]) => name === 'changeFiles')], [1, 'team', false]);
  const [none, differ, ...rest] = json(off).others;
  assert.match(none.why, /^the default branch names no required checks/u);
  assert.match(differ.why, /^the working copy's github\.requiredChecks differ from acme\/notes main/u);
  const listing = { reason: 'paths', why: 'gh listed 2 of its 1 changed files' };
  assert.deepEqual([none.reason, differ.reason, rest], ['checks', 'checks', [listing, { reason: 'paths', why: guardedWhy('SKILL.md') }, { reason: 'local', why: NOT_OPTED_IN }, { reason: 'review', why: NO_RECORD }]]);

  // Nothing else known: the answer still says that there may be more.
  const on = repo(t);
  on.record((state) => finished(state));
  assert.deepEqual(run(t, on, ['7'], { user: 'bob' }).out, ['auto-merge off for #7: it is adrian\'s pull request, not bob\'s', `${MORE}none`]);
  // A pull request of another repository than the one an unattended session works in is judged by nothing of this checkout.
  const out = [];
  const { forge } = fakeForge({ files: { 'acme/other@main:.aidrian/config.json': configText({ ...TEAM, allow: false }) }, view: { ...view, url: 'https://github.com/acme/other/pull/7' } });
  assert.equal(runAutoMerge(['7', '--json'], r.project, { forge, held: () => ({ root: r.dir }), source: () => null, runHost: DELIVERS, session: SESSION, out: { log: (line) => out.push(line) } }), 1);
  const stray = JSON.parse(out[0]);
  assert.match(stray.why, /acme\/notes/u);
  assert.deepEqual(stray.others, [{ reason: 'team', why: 'the team does not allow it (github.autoMerge.allow on acme/other main)' }]);
});

test('a refusal that only a further forge read could settle is never listed as known', (t) => {
  const r = waiverRepo(t);
  const others = (edit, { why = guardedWhy('AGENTS.md'), ...options } = {}) => {
    r.record(edit);
    const result = run(t, r, ['7', '--json'], { view: modified('AGENTS.md'), ...options });
    assert.equal(json(result).why, why);
    assert.ok(!result.calls.some(([name]) => ['pull', 'tree', 'viewer'].includes(name)), 'no read for the list');
    return json(result).others.map((each) => each.why);
  };
  // A review at the round cap: a judge's verdict may lift it only where the team allows that.
  const config = (waiver) => ({ files: { 'acme/notes@main:.aidrian/config.json': waiverConfig(waiver) } });
  assert.deepEqual(others(capped(), config({ allow: true })), []);
  assert.deepEqual(others(capped(), config({ allow: false })), ['the review of head abcdef1 is `round_limit`']);
  // Once the first line says it, with the team's refusal, it is not said again.
  r.record(capped());
  const cap = json(run(t, r, ['7', '--json'], config({ allow: false })));
  assert.deepEqual([/^the review of head abcdef1 is `round_limit`, and no judge's verdict .* the team does not allow it/u.test(cap.why), cap.others], [true, []]);
  // What stopped it there may keep any verdict from standing: each flow, pass, and finding that does is listed.
  const held = capped(HEAD, {}, { flows: ['pay'], unsigned: ['search'], unrun: ['agent:ux'], counted: 2, items: ['R1-1', 'R1-3'].map((id) => ({ id, severity: 'high', stage: 'local' })) });
  assert.deepEqual(others(held, config({ allow: true })).map((why) => why.replace(/^the review of head abcdef1 is `round_limit`, and no judge's verdict lets it merge: (\w+ \S+) .*$/u, '$1')), ['flow pay', 'flow search', 'pass agent:ux', 'finding R1-1', 'finding R1-3']);
  // A finding a line of the body accepted: only the body at the head says whether it still names a low one. Each above low,
  // and each an accepted residual waived, waits for the Human whatever the body says.
  const accepted = (id, severity) => ({ id, title: `The ${id} one`, file: 'src/app.js', severity, likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual' });
  const waiver = (title) => ({ title, file: 'src/app.js', severity: 'medium', settled_severity: 'medium', already_ruled: title, from: 'residual', residual: `${title}: why` });
  assert.deepEqual(others((state) => {
    finished(state, OLD);
    state.passes = { 'agent:ux': { head: OLD, itemized: true, open: 0, list: [accepted('R1-2', 'low'), accepted('R1-4', 'medium'), accepted('R1-5', 'medium')], carried: [waiver('First'), waiver('Second'), { ...waiver('First'), ended: true }] } };
  }), [
    'the last review covered 1234567, not head abcdef1',
    ...['R1-4, a fix_now finding of medium', 'R1-5, a fix_now finding of medium'].map((each) => `a residual line of the body accepted finding ${each} severity, so the merge waits for the Human, or, once a later head fixes it and its review finished, for \`aidrian pr attest\` over agent:ux, the pass that holds it, listing ${each.slice(0, 4)} as fixed by its id`),
    ...['First', 'Second'].map((each) => `the accepted residual "${each}: why" waived a finding above low severity, so the merge waits for the Human`),
  ]);
  // A `none_needed` review is judged by the whole file list, which a team refusal never read.
  const team = { files: { 'acme/notes@main:.aidrian/config.json': configText({ ...TEAM, allow: false }) }, why: 'the team does not allow it (github.autoMerge.allow on acme/notes main)', view: modified('docs/a.md') };
  assert.deepEqual(others((state) => noneNeeded(state), team), []);
  // More files than any read can judge is known from the count alone.
  assert.deepEqual(others((state) => finished(state, OLD), { ...team, view: { ...team.view, changedFiles: 301 } }).map((why) => why.slice(0, 24)), ['it changes 301 files, mo', 'the last review covered ']);
  // What the record alone refuses needs no file list.
  assert.deepEqual(others((state) => noneNeeded(state, OLD), team), ['the last review covered 1234567, not head abcdef1']);
  const owing = (head) => (state) => (noneNeeded(state, head), state.pending.push({ kind: 'request', head: HEAD, at: CAP_AT, by: 'the Human' }));
  assert.deepEqual(others(owing(HEAD), team), ['1 review entry is still owed']);
  assert.deepEqual(others(owing(OLD), team), ['1 review entry is still owed', 'the last review covered 1234567, not head abcdef1']);
  assert.deepEqual(others((state) => noneNeeded(state, HEAD, undefined, 'single'), team), ['the review of head abcdef1 is `none_needed`, and its plan\'s depth is not `none`, so the merge waits for the Human']);
  // Nor does the list read the head's tree, which says whether each file of such a review is a regular file: it names each
  // file that review does not cover by its path alone.
  const switchedOff = repo(t, { local: 'off' });
  switchedOff.record((state) => noneNeeded(state));
  const modes = run(t, switchedOff, ['7', '--json'], listed(changing('README.md', 'src/a.js', 'src/b.js')));
  assert.deepEqual([json(modes).reason, json(modes).others.map(({ why }) => /it changes "([^"]+)"/u.exec(why)?.[1]), modes.calls.some(([name]) => name === 'tree')], ['local', ['src/a.js', 'src/b.js'], false]);
  // An outsider's comment is named before a review already judged: the list then holds that answer, with no second read.
  const mallory = { comments: { issues: [{ user: { login: 'mallory' }, author_association: 'NONE' }], reviews: ['mallory', 'trent'].map((login) => ({ user: { login }, author_association: 'NONE' })) } };
  const trent = 'trent commented, and is no member of the repository';
  r.record((state) => noneNeeded(state));
  const judged = run(t, r, ['7', '--json'], listed(changing('README.md'), { ...mallory, modes: { 'README.md': '120000' } }));
  assert.equal(json(judged).reason, 'outsider');
  assert.deepEqual(json(judged).others.map((each) => each.why.replace(/^.*(?="README)/u, '')), [trent, '"README.md", a symbolic link at the head, which a server or site builder may follow, so the merge waits for the Human']);
  assert.equal(judged.calls.filter(([name]) => name === 'tree').length, 1);
  // One at the round cap stays out: the gate asks no judge's verdict on a pull request an outsider commented on.
  r.record(capped());
  assert.deepEqual(json(run(t, r, ['7', '--json'], { ...mallory, ...config({ allow: true }) })).others, [{ reason: 'outsider', why: trent }]);
});

test('the gate names the guarded paths only the config let through, on a pass and a refusal, and no path it refuses', (t) => {
  const r = repo(t);
  r.record((state) => finished(state));
  const both = branches(LIFTED, LIFTED);
  const line = (...files) => `guarded paths the config let through (github.autoMerge.includeGuardedPaths): ${files.map((each) => JSON.stringify(each)).join(', ')}`;
  // `.github/workflows/ci.yml` was one of these three until the workflow carve-out: no lift lets a workflow through, so
  // it is never named as let through either.
  const changed = ['src/app.js', 'AGENTS.md', 'SKILL.md'];
  const pass = run(t, r, ['7'], onStack(both, ...changed));
  assert.deepEqual([pass.code, pass.out], [0, ['auto-merge allowed for #7 at abcdef1, this check merges nothing: squash, delete the branch, keep the worktree', line('AGENTS.md', 'SKILL.md')]]);
  const asJson = json(run(t, r, ['7', '--json'], onStack(both, ...changed)));
  assert.deepEqual([asJson.guardedPathsLetThrough, 'others' in asJson], [['AGENTS.md', 'SKILL.md'], false]);
  assert.deepEqual(runCommand(t, r, ['7'], { ...OPEN, merged: true, state: 'closed', mergedAt: 'now' }, onStack(both, 'AGENTS.md')).out.slice(1), [line('AGENTS.md')], 'and once merged');
  assert.equal(run(t, r, ['7'], onStack(both, 'src/app.js')).out.length, 1, 'none changed: the one line of before');
  // A refused policy file is never named as let through, beside a guarded path that is.
  const refused = json(run(t, r, ['7', '--json'], onStack(both, 'AGENTS.md', '.aidrian/config.json', '.aidrian.json')));
  assert.deepEqual([refused.others.map(({ why }) => /"([^"]+)"/u.exec(why)?.[1]), refused.guardedPathsLetThrough], [['.aidrian.json'], ['AGENTS.md']]);
  const unknown = json(run(t, r, ['7', '--json'], onStack(both, 'AGENTS.md', { path: 'CLAUDE.md', changeType: 'SWAPPED' })));
  assert.deepEqual([unknown.reason, unknown.guardedPathsLetThrough], ['paths', ['AGENTS.md']], 'a guarded path refused for its change type');
  // A path is named only from a whole list, each rename of it by both paths: one nothing read may hide a refused one.
  const hidden = { ...onStack(both, { path: 'AGENTS.md', changeType: 'RENAMED' }, 'CLAUDE.md') };
  const rest = (from) => ({ restFiles: [{ filename: 'AGENTS.md', status: 'renamed', previous_filename: from }, { filename: 'CLAUDE.md', status: 'modified' }] });
  const through = (options) => {
    const result = json(run(t, r, ['7', '--json'], { ...hidden, ...options }));
    return [result.reason, result.guardedPathsLetThrough];
  };
  assert.deepEqual(through(rest('docs/a.md')), [null, ['AGENTS.md', 'CLAUDE.md']]);
  assert.deepEqual(through(rest(undefined)), ['paths', undefined], 'no old path');
  assert.deepEqual(through({ files: branches(LIFTED, { ...LIFTED, allow: false }) }), ['team', undefined], 'a rename the gate never read');
  // includePolicyFiles lets one through only once the head's own config passed.
  const policies = { ...LIFTED, includePolicyFiles: true };
  const open = { ...branches(policies, policies), [`acme/notes@${HEAD}:.aidrian/config.json`]: configText(policies) };
  const lifted = (options = {}) => json(run(t, r, ['7', '--json'], { ...onStack(open, 'AGENTS.md', '.aidrian/config.json'), ...options }));
  const [passed, behind] = [lifted(), lifted({ compare: { behind_by: 1 } })];
  assert.deepEqual([passed.reason, passed.guardedPathsLetThrough], [null, ['AGENTS.md', '.aidrian/config.json']]);
  assert.deepEqual([behind.reason, behind.guardedPathsLetThrough], ['paths', ['AGENTS.md']]);
  // With the lift on, knowledge the gate cannot read refuses nothing, and names no plain file as guarded.
  const broken = { ...both, 'acme/notes@main:.aidrian/knowledge': ['x.json'], 'acme/notes@main:.aidrian/knowledge/x.json': '{' };
  assert.deepEqual(json(run(t, r, ['7', '--json'], onStack(broken, 'src/app.js', 'AGENTS.md'))).guardedPathsLetThrough, ['AGENTS.md']);
});

test('in a session no Human attends, a refusal lists the sign-offs still owed, and what the review trail it read says', (t) => {
  const r = waiverRepo(t);
  r.record((state) => finished(state));
  const flows = { payments: { files: ['src/pay/**'], signoff: 'human', invariants: [{ id: 'p1', text: 'a payment is never charged twice' }] } };
  const paid = JSON.stringify({ ...JSON.parse(waiverConfig()), review: { flows } });
  const judged = (options) => waived(t, r, { unattended: true, config: paid, view: modified('src/pay/a.js'), ...options }).result;
  const owing = (options) => {
    const { reason, trust, others } = judged(options);
    return [reason, trust ?? null, others.map((each) => `${each.reason}: ${/flow (payments) needs the Human's sign-off|merge (queue)/u.exec(each.why)?.slice(1).find(Boolean) ?? 'bot'}`)];
  };
  assert.deepEqual(owing({ view: modified('src/pay/a.js', 'AGENTS.md') }), ['paths', null, ['trust: payments']], 'no trail read yet');
  assert.deepEqual(owing({ card: OLD }), ['trust', 'bot', ['trust: payments']]);
  assert.deepEqual(owing({ trail: { mergeQueue: true, base: 'release' } }), ['team', null, ['team: queue', 'trust: payments']]);
  assert.deepEqual(owing({ trail: { mergeQueue: true }, card: OLD }), ['team', null, ['trust: bot', 'trust: payments']]);
  assert.deepEqual(owing({}), ['trust', 'signoff', []], 'the refusal itself is listed once');
  assert.deepEqual(owing({ unattended: false, view: modified('src/pay/a.js', 'AGENTS.md') }), ['paths', null, []], 'an attended session owes none');
  // Each flow without its sign-off is a line of its own, the one the refusal names only there.
  const two = JSON.stringify({ ...JSON.parse(waiverConfig()), review: { flows: { ...flows, search: { ...flows.payments, files: ['src/search/**'] } } } });
  const named = (files, options) => {
    const { reason, why, others } = judged({ config: two, view: modified(...files), ...options });
    return [reason, ...[why, ...others.map((each) => each.why)].map((each) => /^flow (\w+) needs the Human's sign-off/u.exec(each)?.[1] ?? null)];
  };
  const both = ['src/search/a.js', 'src/pay/a.js'];
  assert.deepEqual(named([...both, 'AGENTS.md']), ['paths', null, 'payments', 'search']);
  assert.deepEqual(named(both), ['trust', 'payments', 'search']);
  // At the round cap the sign-offs come from the waiver's own check, the flow its last round left to the Human included.
  r.record(capped(HEAD, {}, { human: ['refunds'] }));
  const trail = { files: modified(...both).files, filesTotal: 2 };
  assert.deepEqual(named(both, { trail, unattended: false }), ['trust', 'payments', 'refunds', 'search']);
});
