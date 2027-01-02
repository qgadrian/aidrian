// The fixture of the tests of a merge no Human attends (merge-review-forge, merge-confined): a repository whose origin is
// acme/notes, its review record of #7, and the forge `aidrian pr auto-merge` reads, with the review bot's passing card.

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { signoffFolder } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { configFromText } from '../plugins/aidrian/lib/config.mjs';
import { reviewSettings } from '../plugins/aidrian/lib/review/config.mjs';
import { CAPPED, emptyState, FINISHED, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';

export const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
// The host and the session a gate case runs as, for every case that is about something other than identity: the suite
// unsets every host variable (scripts/test-state.mjs), and the gate refuses a caller that proves no host or no session
// id (pr-auto-merge.mjs, the `host` row), so a case about anything else names both. No mark is filed under SESSION, so
// the gate reads it as a session a Human attends, which is what such a case means.
export const DELIVERS = Object.freeze({ id: 'claude-code', name: 'claude-code', capabilities: Object.freeze({ mergeGuard: true }) });
export const SESSION = 'session-1';
export const OLD = '1234567890abcdef1234567890abcdef12345678';
export const BOT = 'chatgpt-codex-connector';
export const TEAM = { allow: true, strategy: 'squash', deleteBranch: true, deleteWorktree: false };
export const CHECKS = { requiredChecks: ['e2e'], conditionalChecks: [], ignoreCancelledChecks: [] };
export const PAYMENTS = { files: ['src/pay/**'], signoff: 'human', invariants: [{ id: 'p1', text: 'a payment is never charged twice' }] };
export const configOf = (extra = {}) => ({ version: 1, state: { dir: '../state' }, github: { ...CHECKS, autoMerge: TEAM }, ...extra });

// The bot's status card, as the forge's reviewTrail gives a comment: by the bot, every edit the bot's.
export const card = (sha = HEAD, { unresolved = false, any = unresolved, ...extra } = {}) => ({
  id: 9, login: BOT, bot: true, association: 'NONE', at: '2026-11-18T10:00:00Z', editors: [BOT], editsComplete: true,
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: any, has_unresolved_findings: unresolved, status: 'completed' } })} -->`,
  ...extra,
});
// The forge's review trail of #7 at HEAD, by default one the policy and the bot both pass: the gh user's own pull
// request, its checks passed, the bot's card on the head, and both branches' config `text` from the forge.
export const trailOf = (text, over = {}) => ({
  viewer: 'adrian', url: 'https://github.com/acme/notes/pull/7', head: HEAD, base: 'main', baseOid: 'b'.repeat(40), author: 'adrian', draft: false, mergeQueue: false, reviewDecision: '', latestReviews: [],
  checks: { head: HEAD, rows: [{ name: 'e2e', state: 'SUCCESS' }], complete: true },
  files: [{ path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 1, filesComplete: true,
  reviews: [], reviewsComplete: true, comments: [card()], commentsComplete: true,
  branches: { default: { name: 'main', pointer: null, config: text, knowledge: null }, base: { name: 'main', pointer: null, config: text } },
  headRef: 'feat/eng-1-export', title: 'feat(export): add CSV export', body: 'Fixes ENG-1', messages: [{ oid: HEAD, message: 'feat: export' }], messagesComplete: true,
  closingIssues: [], closingIssuesComplete: true,
  ...over,
});

const gitIn = (dir) => (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

// Keep one pristine repository per test file. Copies share the initial commit and its timestamp,
// but each gets its own working tree, index, refs, objects and local settings.
let seed;
after(() => {
  if (seed) rmSync(seed.dir, { recursive: true, force: true });
});

function seedFor(text) {
  if (seed?.text === text) return seed;
  if (seed) rmSync(seed.dir, { recursive: true, force: true });
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-trust-seed-'));
  seed = { dir };
  const git = gitIn(dir);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), text);
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  seed = { dir, text, commit: git('rev-parse', 'HEAD') };
  return seed;
}

// A temporary git repository (never a real one, and no GIT_DIR) whose working copy commits `config`, with its origin on
// GitHub, the machine's auto-merge switch on, and its state folder beside it.
export function repo(t, config = configOf()) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-trust-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  const { dir: source, text, commit } = seedFor(JSON.stringify(config));
  cpSync(source, dir, { recursive: true, verbatimSymlinks: true });
  const git = gitIn(dir);
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' } }));
  const project = projectAt(dir);
  // A finished outcome is planned under the review settings the fixture's main commits, as the review step records them
  // (state.mjs noteOutcome `settings`), unless the edit set `settings` itself, as a case about that check does.
  const record = (edit, pr = 7) => {
    const state = emptyState(pr, 'acme/notes');
    edit(state);
    if ((FINISHED.has(state.outcome?.status) || CAPPED.has(state.outcome?.status)) && !Object.hasOwn(state.outcome, 'settings')) state.outcome.settings = plannedOn(text);
    writeLocalState(project, state);
  };
  return { root, dir, git, project, record, text, commit };
}

// The settings a review step records on a finished outcome it planned under the config `text` of `branch`.
export const plannedOn = (text, branch = 'main') => ({ branch, ...reviewSettings(configFromText(text, '.aidrian/config.json').review) });

// A record a session wrote by hand: a finished `received` review of the head, and, with `flows`, the flows it names for
// the Human's sign-off on that head, each signed off in the record itself.
export const forged = (flows = []) => (state) => {
  state.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' };
  state.signoffable = { head: HEAD, flows };
  for (const flow of flows) state.signoffs[flow] = { head: HEAD, by: 'the Human', at: '2026-11-18T09:01:00.000Z' };
};

// The head's git tree the policy-file lift reads (pr-auto-merge.mjs headPolicyProblem), one folder a SHA: the root holds
// the `.aidrian` folder and no pointer, and `.aidrian` holds config.json at mode `headMode`, a regular file unless a test
// makes it a link. `headTree` stands in for the whole read, given the SHA and that folder's answer.
export const treeOf = (sha, headMode = '100644', headTree = (id, body) => body) => {
  const entries = { [HEAD]: [{ path: '.aidrian', mode: '040000', type: 'tree', sha: 'd'.repeat(40) }], ['d'.repeat(40)]: [{ path: 'config.json', mode: headMode, type: 'blob', sha: 'f'.repeat(40) }] }[sha];
  if (!entries) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
  return headTree(sha, { sha, tree: entries, truncated: false });
};

// The forge facade `aidrian pr auto-merge` reads through, holding `config` on the default branch and `trail` as the
// review trail. `files` are the pull request's changed paths; `head` is the config the head commit holds, `config` by default.
export function cliForge(config, { trail = trailOf(config), files = ['src/app.js'], head = config, compare = { behind_by: 0 }, headMode, headTree } = {}) {
  const calls = [];
  const changed = files.map((each) => ({ path: each, changeType: 'MODIFIED' }));
  const forge = {
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', baseRefOid: 'b'.repeat(40), author: { login: 'adrian' }, url: 'https://github.com/acme/notes/pull/7', files: changed, changedFiles: changed.length, reviewDecision: '', latestReviews: [], headRefName: 'feat/x', isCrossRepository: false }),
    changesOnto: () => [],
    repository: () => ({ default_branch: 'main' }),
    contents: (repoName, file, ref) => {
      calls.push(['contents', file]);
      if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
      return { type: 'file', encoding: 'base64', content: Buffer.from(ref === HEAD ? head : config).toString('base64') };
    },
    compare: () => compare,
    tree: (repoName, sha) => treeOf(sha, headMode, headTree),
    viewer: () => 'adrian',
    conversationComments: () => [],
    reviews: () => [],
    reviewComments: () => [],
    reviewTrail: (repoName, n, { host, paths } = {}) => {
      calls.push(['reviewTrail', repoName, n, host, paths]);
      return typeof trail === 'function' ? trail() : trail;
    },
  };
  return { forge, calls };
}
