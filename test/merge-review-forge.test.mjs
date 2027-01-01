import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { processUid } from '../plugins/aidrian/lib/fs.mjs';
import { projectAt, projectCheckouts, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { appendCheckRuns, checkRows } from '../plugins/aidrian/lib/check-runs.mjs';
import { sessionFolder } from '../plugins/aidrian/lib/session-folder.mjs';
import { stubGitSpawn, withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { prEnvDenial, signoffWriteDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { sandboxSettings } from '../plugins/aidrian/lib/hosts/claude-code-sandbox.mjs';
import codex from '../plugins/aidrian/lib/hosts/codex.mjs';
import { gateVerdict, localFileOf, runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { activeRuns, appendToRun, initRun } from '../plugins/aidrian/lib/project-run.mjs';
import { currentDriver, driverHold, drivesRun, endedIn, runDriver } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { stateWorkFolders } from '../plugins/aidrian/lib/project-start.mjs';
import { runSignoff } from '../plugins/aidrian/lib/review-gate.mjs';
import { driverSource } from '../plugins/aidrian/lib/review/from-projects.mjs';
import { botProblem, flowsFloor, NO_BOT, readHumanSignoffs, recordHumanSignoff, signoffFile, signoffFolder, signoffFolders, unsignedFlows } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { recordSignoff } from '../plugins/aidrian/lib/review/run.mjs';
import { emptyState, readLocalState, RECORD_LIST_CAP, recordFile, recordNames, recordProblem, withOwnRecords, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as checkAt, checkMcp as checkMcpAt, endpointOf, MERGE_MUTATIONS, pinnedFor, trailView, unattendedProblem } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { markDriver, markFolder, markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { check as signoffCheck, SUBAGENT_REASON, UNATTENDED_REASON } from '../plugins/aidrian/lib/rules/review-signoff.mjs';
import { BOT, CHECKS, HEAD, OLD, PAYMENTS, SESSION, TEAM, card, cliForge, configOf, forged, repo, trailOf, treeOf } from './merge-trust-fixture.mjs';
import { DRIVER, ISSUES, OTHER, recordIssue, runFixture, STARTED } from './project-start-fixture.mjs';

import { hookCall } from './hook-call.mjs';

// The merge guard's checks on a clock that stands at the call's start (its `startedAt` and `now`), so its 4 s budget
// (WAIVER_DEADLINE_MS) never runs out on a loaded machine, where its records folder walk then refused an unattended merge
// as "could not be listed in time". These tests check what the guard decides; the deadline's own tests give it the time
// spent, as recordProblem's `pastDeadline` below and test/review-waiver.test.mjs do. A test that gives its own clock keeps it.
const frozenAtCall = (options) => {
  const at = Date.now();
  return { startedAt: at, now: () => at, ...options };
};
const check = (command, options) => checkAt(command, frozenAtCall(options));
const checkMcp = (toolInput, options) => checkMcpAt(toolInput, frozenAtCall(options));

// An unattended merge never rests on a record a confined session can write (docs/review.md, Merge trust): the merge guard
// and `aidrian pr auto-merge` confirm the team's policy and the review bot's verdict on the forge, and read the Human's
// flow sign-offs from the sign-off store, which no such session writes. Attended merges are unchanged.

// The trail's address for a project run fixture's pull request, in acme/widgets.
const WIDGETS = { url: 'https://github.com/acme/widgets/pull/7' };
// The bot's clean receipt as it posts one on every clean pass, its footer quoting the trigger, by the bot, every edit
// the bot's: it names a 10-hex short commit, and its 👍 follows a few seconds later. Neither is a verdict.
const RECEIPT_TEXT = (short) => `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Breezy!\n\n**Reviewed commit:** \`${short}\`\n\n<details> <summary>About Codex in GitHub</summary>\n\nComment "@codex review" to ask for another review.\n</details>`;
const receipt = (short = HEAD.slice(0, 10), extra = {}) => ({ ...card(), id: 10, body: RECEIPT_TEXT(short), ...extra });
const changing = (...paths) => ({ files: paths.map((each) => ({ path: each, changeType: 'MODIFIED' })), filesTotal: paths.length });

// `held` follows `unattended`, as the guard's `mark` does: a session no Human attends stands under a hold that names
// its main checkout. The gate reads an unprovable session id as a hold it cannot read (pr-auto-merge.mjs holdOf), which
// refuses before every check below, so a case about those checks says which hold it means.
// `project` defaults to the fixture's, read when the fixture was made; a case that writes or removes the local file
// after that passes a project read since, as the gate's own run reads one at its start.
function autoMerge(t, r, { unattended = true, held = () => (unattended ? { root: r.dir } : null), project = r.project, ...options } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const { forge, calls } = cliForge(r.text, options);
  // The host is named: the suite proves none, and the gate refuses a caller that proves no host (T7).
  const code = runAutoMerge(['7', '--json'], project, { forge, unattended: () => unattended, held, runHost: codex, session: SESSION });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')), calls };
}

// The forge the merge guard's trust reads go through, as budgetedForge's `make`: `trail` as the review trail, and
// `config` for the REST reads a pointer to another folder needs, and `head` the config the head commit holds. Each
// call is kept in `calls`.
const guardForge = (config, trail, calls = [], head = config, compare = { behind_by: 0 }, headMode = undefined, headTree = undefined) => () => ({
  repository: () => (calls.push(['repository']), { default_branch: 'main' }),
  compare: (repoName, base, sha) => (calls.push(['compare', base, sha]), compare),
  tree: (repoName, sha) => (calls.push(['tree', sha]), treeOf(sha, headMode, headTree)),
  contents: (repoName, file, ref) => {
    calls.push(['contents', file]);
    if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
    return { type: 'file', encoding: 'base64', content: Buffer.from(ref === HEAD ? head : config).toString('base64') };
  },
  reviewTrail: (repoName, n, { host, paths } = {}) => {
    calls.push(['reviewTrail', repoName, n, host, paths]);
    return typeof trail === 'function' ? trail() : trail;
  },
});
const viewer = () => ({ number: 7, headRefOid: HEAD });
const merge = (r, command, { mark = { root: r.dir }, trail = trailOf(r.text), calls = [], input = { session_id: 'unattended-1' }, cwd = r.dir, head = r.text, compare, headMode, headTree, note } = {}) =>
  check(command, { cwd, env: {}, input, viewPr: viewer, unattendedMark: () => mark, trustForge: guardForge(r.text, trail, calls, head, compare, headMode, headTree), ...(note ? { note } : {}) });
const mcp = (r, toolInput, { mark = { root: r.dir }, trail = trailOf(r.text), cwd = r.dir, note } = {}) =>
  checkMcp(toolInput, { cwd, input: { session_id: 'unattended-1' }, viewPr: viewer, unattendedMark: () => mark, trustForge: guardForge(r.text, trail), ...(note ? { note } : {}) });
// A session no Human attends names the host and repository in the merge's own words (merge-review.mjs unattendedProblem).
const MERGE = `gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}`;
const WIDGETS_MERGE = `gh pr merge https://github.com/acme/widgets/pull/7 --squash --match-head-commit ${HEAD}`;
// The same merge as the merge tool's own call, the `toolInput` a host's connector passes (merge-review.mjs checkMcp).
const MCP_MERGE = { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD };
// The deny of a merge that does not name its host and repository in its own words, the merge tool's included.
const UNNAMED = /does not name its host and repository in its own words, so where gh or the merge tool sends it cannot be told/u;
const noBot = (r) => trailOf(r.text, { comments: [] });

// A git spawn that cannot start in the one folder `at`, as a machine out of processes answers a project read, and
// answers every other folder from the real repository. The reads of a project this guard makes each run in the folder
// they read (git.mjs checkoutRoots), so a stub keyed on the call's folder fails one read of one project and leaves the
// rest of the rule running as it does in a session: without that, a stub would fail every read at once and no case
// could say which read the refusal came from.
const failingGitIn = (at) => (program, args, options) => {
  let cwd = null;
  try {
    cwd = realpathSync(options?.cwd ?? process.cwd());
  } catch { /* a folder that cannot be resolved is not the one this stub fails for. */ }
  if (cwd === at) throw Object.assign(new Error('spawnSync git EAGAIN'), { code: 'EAGAIN' });
  // process-proof: every git read but that one folder's answers from the real repository, so only the read under test fails and the guard's later checks run as they do in a session.
  return spawnSync(program, args, options);
};

test('a forged review record with outcome received on the head, and no bot review of it on the forge, keeps auto-merge off and the merge guard denies an unattended merge', (t) => {
  const r = repo(t);
  r.record(forged());
  const off = autoMerge(t, r, { trail: noBot(r) });
  assert.equal(off.code, 1);
  assert.equal(off.result.reason, 'trust', 'its own reason, apart from the review record`s');
  assert.match(off.result.why, /chatgpt-codex-connector\[bot\] has not passed head abcdef1 on the forge/u);
  assert.deepEqual(off.calls.at(-1), ['reviewTrail', 'acme/notes', 7, 'github.com', { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' }]);
  assert.match(merge(r, MERGE, { trail: noBot(r) }) ?? '', /^Blocked: no Human attends this session, and this merges pull request #7, but chatgpt-codex-connector\[bot\] has not passed head abcdef1/u);
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }, { trail: noBot(r) }) ?? '', UNNAMED, 'the merge tool names no host');
  // The bot's passing card on that head lets both through.
  assert.equal(autoMerge(t, r).code, 0);
  assert.equal(merge(r, MERGE), null);
});

test('a pull request opened ready whose product feedback is owed is refused by the merge guard as by auto-merge; with it off, both allow it', (t) => {
  // The default branch runs product feedback on src/, which the pull request changes, and no record says it ran.
  const r = repo(t, configOf({ review: { productFeedback: { auto: true, files: ['src/**'] } } }));
  r.record(forged());
  const owed = /^Blocked: no Human attends this session, and this merges pull request #7, but product feedback is owed on #7 \(.*\): run the pr-product-feedback skill on #7 in a session the Human attends/u;
  // Read from the review trail the guard already took: no other forge call.
  const calls = [];
  assert.match(merge(r, MERGE, { calls }) ?? '', owed, 'gh pr merge');
  assert.deepEqual(calls.map(([name]) => name), ['reviewTrail'], 'the trail serves the check');
  const gate = autoMerge(t, r);
  assert.deepEqual([gate.code, gate.result.reason], [1, 'feedback'], 'auto-merge holds it for the same reason');
  // With it off on the default branch, both allow the merge: the same repository, its branches' config as GitHub gives it.
  const offText = JSON.stringify(configOf());
  const offTrail = trailOf(offText);
  assert.equal(merge(r, MERGE, { trail: offTrail, head: offText }), null);
  assert.equal(autoMerge(t, { ...r, text: offText }).code, 0);
  // Done feedback is found under GitHub's spelling of the repository, Acme/Notes, which the feedback commands keep the
  // record under, not the origin's acme/notes (merge-review.mjs trailView).
  const folder = path.join(r.root, 'state/product-feedback/Acme/Notes/pr-7');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'record.json'), JSON.stringify({ version: 1, pr: 7, repo: 'Acme/Notes', head: HEAD, report: null, read_by: 'product-manager', comment_id: null, recorded_at: '2026-11-18T09:00:00.000Z', items: [] }));
  const trail = trailOf(r.text, { url: 'https://github.com/Acme/Notes/pull/7' });
  // The view the check reads takes GitHub's spelling, on any disk.
  assert.equal(trailView(trail, { number: 7, repo: 'acme/notes', host: 'github.com' })?.url, 'https://github.com/Acme/Notes/pull/7');
  assert.equal(merge(r, MERGE, { trail }), null, 'done feedback under GitHub`s spelling');
  // A trail address of another pull request, or none, gives no view: the check then views it once.
  assert.equal(trailView(trailOf(r.text, { url: 'https://github.com/acme/notes/pull/8' }), { number: 7, repo: 'acme/notes', host: 'github.com' }), null);
  assert.equal(trailView(trailOf(r.text, { url: 'https://github.com/other/notes/pull/7' }), { number: 7, repo: 'acme/notes', host: 'github.com' }), null);
  assert.equal(trailView(trailOf(r.text, { url: null }), { number: 7, repo: 'acme/notes', host: 'github.com' }), null);
});

test('attended merges are unchanged: auto-merge reads no trail and needs no bot, and the guard asks the forge nothing', (t) => {
  const r = repo(t, configOf({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  r.record(forged());
  const attended = autoMerge(t, r, { unattended: false, trail: () => assert.fail('an attended run reads no trail') });
  assert.equal(attended.code, 0, 'no bot set, a received record: on, as before');
  assert.ok(!attended.calls.some((call) => call[0] === 'reviewTrail'));
  const unattended = autoMerge(t, r, { trail: noBot(r) });
  assert.deepEqual([unattended.code, unattended.result.reason], [1, 'trust']);
  assert.equal(unattended.result.why, NO_BOT, 'the refusal names its fix, once');
  assert.equal(unattended.result.trust, 'bot', 'which half is missing');
  assert.equal(attended.result.trust, undefined, 'no trust field off the trust reason');
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  runAutoMerge(['7'], r.project, { forge: cliForge(r.text, { trail: noBot(r) }).forge, unattended: () => true, held: () => ({ root: r.dir }), runHost: codex, session: SESSION });
  t.mock.restoreAll();
  assert.deepEqual(out, [`auto-merge off for #7 (trust: bot): ${NO_BOT}`, 'other refusals known so far, which may not be all: none'], 'the plain line names the reason and the half');
  const calls = [];
  assert.equal(merge(r, MERGE, { mark: null, trail: noBot(r), calls }), null);
  assert.equal(merge(r, 'gh pr merge 7 --auto', { mark: null }), null, '--auto stays the attended session`s to run');
  assert.deepEqual(calls, []);
});

// The circular-trust refusal (acceptance test T6), on the guard's side: the merge guard and `aidrian pr auto-merge`
// judge paths by the one function (pr-auto-merge.mjs pathsProblem), so a workflow change that the gate refuses is
// refused to a session's own `gh pr merge` too, with the team's lift committed on both branches.
test('a workflow change is refused by the merge guard as by auto-merge, even under includeGuardedPaths on both branches', (t) => {
  // process-proof: the guard and the gate judge the workflow change over one real repository whose committed config carries the lift, so both answers come from the branch text GitHub would serve.
  const r = repo(t, configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, includeGuardedPaths: true } } }));
  r.record(forged());
  const CIRCULAR = /it changes "\.github\/workflows\/ci\.yml", a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through/u;
  const workflow = trailOf(r.text, changing('.github/workflows/ci.yml'));
  assert.match(merge(r, MERGE, { trail: workflow }) ?? '', CIRCULAR, 'the merge guard');
  const gate = autoMerge(t, r, { trail: workflow, files: ['.github/workflows/ci.yml'] });
  assert.deepEqual([gate.code, gate.result.reason], [1, 'paths'], 'auto-merge');
  assert.match(gate.result.why, CIRCULAR, 'the same sentence');
  // Narrow, for both: the lift still releases the other guarded paths it has always released.
  const skill = trailOf(r.text, changing('SKILL.md'));
  assert.equal(merge(r, MERGE, { trail: skill }), null, 'the merge guard lets a SKILL.md through');
  assert.equal(autoMerge(t, r, { trail: skill, files: ['SKILL.md'] }).code, 0, 'auto-merge lets a SKILL.md through');

  // R1-3: where the two part company. The guard reaches the path check through unattendedProblem, which runs only for a
  // session no Human attends, and an attended merge is answered with no forge read at all (the case above this one
  // pins that). So an attended session's own `gh pr merge` of a workflow change is not refused by the guard; the gate
  // refuses it whoever attends the session, which is what the documentation now says.
  const attendedCalls = [];
  assert.equal(merge(r, MERGE, { mark: null, trail: workflow, calls: attendedCalls }), null, 'the guard answers an attended merge without judging its paths');
  assert.deepEqual(attendedCalls, [], 'and reads nothing of the forge to do it');
  const attendedGate = autoMerge(t, r, { unattended: false, trail: workflow, files: ['.github/workflows/ci.yml'] });
  assert.deepEqual([attendedGate.code, attendedGate.result.reason], [1, 'paths'], 'the gate refuses the workflow for an attended session too');
  assert.match(attendedGate.result.why, CIRCULAR, 'with the same sentence');
});

test('no record at all is no way around it: an unattended merge with none still needs the bot`s verdict', (t) => {
  const r = repo(t);
  assert.match(merge(r, MERGE, { trail: noBot(r) }) ?? '', /has not passed head abcdef1/u);
  assert.equal(merge(r, MERGE, { mark: null, trail: noBot(r) }), null, 'attended, with no record: the guard holds no review that never ran');
});

test('the bot`s verdict counts only as the bot`s own, on exactly the head, with nothing found', () => {
  const reviewer = `${BOT}[bot]`;
  const base = (over) => trailOf('{}', over);
  const passes = (trail) => botProblem(trail, HEAD, reviewer);
  assert.equal(passes(base()), null, 'its card, every edit its own');
  assert.equal(passes(base({ comments: [], reviews: [{ login: BOT, bot: true, state: 'APPROVED', commit: HEAD, at: 'x' }] })), null, 'an approving review of the head');
  assert.equal(passes(base({ comments: [card(HEAD.toUpperCase())] })), null, 'the SHA in any case');
  const refused = [
    ['a card of another commit', base({ comments: [card(OLD)] })],
    ['a card of a short SHA', base({ comments: [card(HEAD.slice(0, 10))] })],
    ['a card with findings left', base({ comments: [card(HEAD, { unresolved: true })] })],
    ['a card whose ledger still names a finding', base({ comments: [card(HEAD, { any: true, unresolved: false })] })],
    ['a card the user edited', base({ comments: [card(HEAD, { editors: [BOT, 'adrian'] })] })],
    ['a card with an edit from a deleted account', base({ comments: [card(HEAD, { editors: [null] })] })],
    ['a card a user posted under the bot`s name', base({ comments: [card(HEAD, { bot: false })] })],
    ['a card by another bot', base({ comments: [card(HEAD, { login: 'github-actions', editors: ['github-actions'] })] })],
    ['a clean receipt, which names a short SHA', base({ comments: [receipt()] })],
    ['a review with findings on the head beside a clean card', base({ reviews: [{ login: BOT, bot: true, state: 'COMMENTED', commit: HEAD, at: 'x' }] })],
    ['a dismissed review on the head', base({ reviews: [{ login: BOT, bot: true, state: 'DISMISSED', commit: HEAD, at: 'x' }] })],
    ['an approval by a person under the bot`s name', base({ comments: [], reviews: [{ login: BOT, bot: false, state: 'APPROVED', commit: HEAD, at: 'x' }] })],
    ['an approval of another commit', base({ comments: [], reviews: [{ login: BOT, bot: true, state: 'APPROVED', commit: OLD, at: 'x' }] })],
    ['a forge head other than the merge`s', base({ head: OLD })],
  ];
  for (const [what, trail] of refused) assert.match(passes(trail) ?? '', /./u, what);
  assert.match(passes(base({ comments: [card(HEAD, { editsComplete: false })] })) ?? '', /gave only part of its status card's edit history/u, 'cut short, said so');
  assert.match(passes(base({ comments: [card(HEAD, { editors: [BOT, 'adrian'] })] })) ?? '', /edited by another account/u);
  assert.equal(botProblem(base(), HEAD, null), NO_BOT);
  assert.match(passes(base({ comments: [], commentsComplete: false })) ?? '', /more comments than the forge read gives/u);
});

test('the bot`s verdict needs the whole review list: a cut one refuses even beside its passing card, so auto-merge and the guard agree (#448)', () => {
  const reviewer = `${BOT}[bot]`;
  for (const over of [{ reviewsComplete: false }, { reviewsComplete: undefined }]) {
    assert.match(botProblem(trailOf('{}', over), HEAD, reviewer) ?? '', /the forge gave only part of its reviews, so whether chatgpt-codex-connector\[bot\] reviewed head abcdef1 in a state that does not pass cannot be told/u, JSON.stringify(over));
  }
  const approved = { comments: [], reviews: [{ login: BOT, bot: true, state: 'APPROVED', commit: HEAD, at: 'x' }] };
  assert.match(botProblem(trailOf('{}', { ...approved, reviewsComplete: false }), HEAD, reviewer) ?? '', /only part of its reviews/u, 'an approval in a cut list');
  assert.equal(botProblem(trailOf('{}', approved), HEAD, reviewer), null, 'the same approval in a whole list');
});

test('a card of the head that still holds a finding of the bot`s own is refused by name, beside a clean receipt; one with both flags false passes', () => {
  const reviewer = `${BOT}[bot]`;
  const passes = (over) => botProblem(trailOf('{}', over), HEAD, reviewer);
  const held = /its status card of that commit says its review finished with a finding of its own still unresolved there: fix it, and the bot reviews the new head; a receipt does not pass it$/u;
  // The card of a pull request whose findings were all answered can keep this one flag on every later head.
  const earlier = /its status card of that commit says nothing is unresolved there but still records an earlier finding of its own, which a later review may never clear: the Human merges$/u;
  // The pull request this was learned on: the bot's card on the head kept its earlier finding, and the bot then posted a
  // clean receipt of the head, which speaks only of that run's new findings.
  assert.match(passes({ comments: [card(HEAD, { any: true, unresolved: true }), receipt()] }) ?? '', held, 'the card holds a finding beside a receipt of the head');
  assert.match(passes({ comments: [card(HEAD, { any: true, unresolved: false })] }) ?? '', earlier, 'has_any_findings alone still refuses, and names the Human merge');
  assert.match(passes({ comments: [card(HEAD, { any: true, unresolved: false }), receipt()] }) ?? '', earlier, 'beside the clean receipt that settles the review loop');
  assert.match(passes({ comments: [card(HEAD, { any: true, unresolved: null })] }) ?? '', held, 'a flag that is not exactly false reads as unresolved');
  assert.match(passes({ comments: [card(HEAD, { any: false, unresolved: true })] }) ?? '', held);
  // The bot's own whole card of the head with both flags false passes, whatever it said of an older commit.
  assert.equal(passes({ comments: [card(HEAD), receipt()], reviews: [{ login: BOT, bot: true, state: 'COMMENTED', commit: OLD, at: 'x' }] }), null, 'a review with findings of an older commit');
  // The other reasons keep their own words.
  const old = passes({ comments: [card(OLD, { unresolved: true })] }) ?? '';
  assert.match(old, /found nothing$/u, 'a card of another commit names no held finding');
  const edited = passes({ comments: [card(HEAD, { unresolved: true, editors: [BOT, 'adrian'] })] }) ?? '';
  assert.match(edited, /edited by another account$/u, 'an edited card keeps its reason');
  assert.doesNotMatch(edited, /still unresolved/u);
});

test('neither the bot`s clean receipt nor its 👍 passes a head, for auto-merge and the merge guard alike', (t) => {
  const r = repo(t);
  r.record(forged());
  const PREVIOUS = `7c806f2c55${'1'.repeat(30)}`;
  // A trigger the user posted for the head, and the bot's 👍, which names no commit: the trail reads no reaction.
  const trigger = { id: 11, login: 'adrian', bot: false, association: 'OWNER', body: `@codex review\n\n<!-- pr-await-review: head=${HEAD} -->`, at: '2026-11-18T10:05:00Z', editors: [], editsComplete: true };
  const thumbsUp = { reactions: [{ login: BOT, bot: false, content: '+1', at: '2026-11-18T10:06:10Z' }] };
  const refused = [
    // A short commit a commit ground to share it matches, with no push time on the forge to bind it to the head.
    ['a clean receipt by the bot naming the head`s short commit, after a trigger naming the head', { comments: [receipt(), trigger], ...thumbsUp }],
    // The pull request this rule was learned on: the receipt named the head before the push, and the 👍 came 70 s after it.
    ['the receipt names the previous head, its 👍 after the push', { comments: [receipt(PREVIOUS.slice(0, 10)), trigger], messages: [{ oid: PREVIOUS }, { oid: HEAD }], ...thumbsUp }],
    ['a 👍 alone after a trigger naming the head', { comments: [trigger], ...thumbsUp }],
  ];
  for (const [what, over] of refused) {
    const trail = trailOf(r.text, over);
    const off = autoMerge(t, r, { trail });
    assert.deepEqual([off.code, off.result.reason, off.result.trust], [1, 'trust', 'bot'], `auto-merge: ${what}`);
    assert.match(merge(r, MERGE, { trail }) ?? '', /^Blocked: no Human attends this session.*has not passed head abcdef1/su, `merge guard: ${what}`);
    assert.match(botProblem(trail, HEAD, `${BOT}[bot]`) ?? '', /has not passed head abcdef1/u, what);
  }
});

test('an unattended merge names its number and full head, in the repository the session is pinned to, and never leaves the merge to GitHub', (t) => {
  const r = repo(t);
  r.record(forged());
  const calls = [];
  assert.match(merge(r, 'gh pr merge 7 --squash', { calls }) ?? '', /does not name both its number and its full head commit/u);
  assert.match(merge(r, `gh pr merge 7 --match-head-commit ${HEAD.slice(0, 7)}`) ?? '', /full head commit/u, 'a short head');
  assert.match(merge(r, `gh pr merge 7 -R acme/other --match-head-commit ${HEAD}`) ?? '', /it names acme\/other, and this session works in acme\/notes/u);
  assert.match(merge(r, `gh pr merge 7 --auto --match-head-commit ${HEAD}`, { calls }) ?? '', /`--auto` leaves the merge to GitHub/u);
  // gh reads the last `--auto`; with a word the shell fills in, which may be an `--auto` or eat a false one, it counts as on.
  for (const command of [`gh pr merge 7 --auto=false --auto --match-head-commit ${HEAD}`, `gh pr merge 7 --auto=false --match-head-commit ${HEAD} "$X"`,
    `gh pr merge 7 --match-head-commit ${HEAD} "$X"`, `gh pr merge 7 $A --match-head-commit ${HEAD}`]) {
    assert.match(merge(r, command, { calls }) ?? '', /`--auto` leaves the merge to GitHub/u, command);
  }
  // The Codex connector's auto-merge tool names no head.
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7 }) ?? '', /does not name both its number and its full head/u);
  assert.deepEqual(calls, [], 'no forge read for a merge refused before it');
  assert.equal(merge(r, `gh pr merge 7 -R github.com/Acme/Notes --match-head-commit ${HEAD}`, { calls }), null);
  assert.deepEqual(calls, [['reviewTrail', 'acme/notes', 7, 'github.com', { pointer: '.aidrian.json', config: '.aidrian/config.json', knowledge: '.aidrian/knowledge' }]],
    'one forge read, the trail, which holds both branches` configs: the pinned repository and its host, passed explicitly');
  // gh api sends an endpoint and a body the guard reads only in part: no session no Human attends merges through it.
  assert.match(merge(r, `gh api -X PUT repos/acme/notes/pulls/7/merge -f sha=${HEAD}`) ?? '', /it merges through `gh api`, and a session no Human attends merges only through `gh pr merge`/u, 'the API merge naming its head');
  // A last `--auto` that is off merges at once, at the head it names: judged as that merge, never as auto-merge.
  assert.equal(merge(r, `gh pr merge https://github.com/acme/notes/pull/7 --auto --auto=false --match-head-commit ${HEAD}`), null, 'auto-merge turned off is a merge');
  // Any word the shell fills in, a quoted body included, makes the switches unknown: refused as a possible auto-merge.
  assert.match(merge(r, `gh pr merge 7 --auto=false --body "$BODY" --match-head-commit ${HEAD}`) ?? '', /`--auto` leaves the merge to GitHub/u);
  // The GitHub MCP server's own merge tool names the head as expectedHeadSha, but no host.
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, expectedHeadSha: HEAD }) ?? '', UNNAMED);
  const failing = merge(r, MERGE, { trail: () => { throw new Error('gh: Bad credentials (HTTP 401)'); } });
  assert.match(failing ?? '', /the forge could not confirm it in time \(gh: Bad credentials \(HTTP 401\)\); running the merge once more is safe/u);
});

test('an unattended merge naming another host, in any spelling gh takes, is refused; the pinned host or none passes (#447)', (t) => {
  const r = repo(t);
  r.record(forged());
  const named = `--match-head-commit ${HEAD}`;
  for (const command of [
    `gh pr merge https://ghe.example.com/acme/notes/pull/7 ${named}`,
    `gh pr merge 7 -R ghe.example.com/acme/notes ${named}`,
    `gh pr merge 7 --repo https://ghe.example.com/acme/notes ${named}`,
    `GH_REPO=ghe.example.com/acme/notes gh pr merge 7 ${named}`,
    `GH_HOST=ghe.example.com gh pr merge 7 ${named}`,
    `env GH_HOST=ghe.example.com gh pr merge 7 -R acme/notes ${named}`,
  ]) assert.match(merge(r, command) ?? '', /^Blocked: no Human attends this session, and this merges pull request #7, but it names the host ghe\.example\.com, and this session works in acme\/notes on github\.com\./u, command);
  // curl is no merge the guard reads: a write to a merge URL is refused, on any host.
  assert.match(merge(r, `curl -X PUT https://api.github.com/repos/acme/notes/pulls/7/merge -d '{"sha":"${HEAD}"}'`) ?? '', /^Blocked: this curl call names a pull request's merge URL/u);
  for (const command of [`GH_HOST=$H gh pr merge 7 ${named}`, `GH_REPO="$R" gh pr merge 7 ${named}`]) {
    assert.match(merge(r, command) ?? '', /but it names its repository or its host in a word the shell builds/u, command);
  }
  // A word the shell fills in among gh's own words may be an `--auto`: refused as a possible auto-merge before the host read.
  assert.match(merge(r, `gh pr merge 7 -R "$R" ${named}`) ?? '', /holds a word the shell fills in that may be it/u);
  for (const command of [
    MERGE,
    `gh pr merge 7 -R github.com/acme/notes ${named}`,
    `GH_HOST=ghe.example.com gh pr merge 7 -R github.com/acme/notes ${named}`,
    `GH_REPO=github.com/acme/notes gh pr merge 7 ${named}`,
  ]) assert.equal(merge(r, command), null, command);
  // The pinned host alone is not enough: gh resolves a number against the checkout's remotes, and a bare owner/name on
  // GH_HOST or its default host, so the merge names both in its own words, and the deny names the pinned ones.
  for (const command of [`gh pr merge 7 -R acme/notes ${named}`, `GH_HOST=github.com gh pr merge 7 ${named}`]) {
    assert.match(merge(r, command) ?? '', new RegExp(`${UNNAMED.source}: merge with \`gh pr merge https://github\.com/acme/notes/pull/7 <the team's strategy flag, such as --squash> --match-head-commit <the 40-character head>\`, or with \`-R github\.com/acme/notes\``, 'u'), command);
  }
  // An attended merge is unchanged: the host is the unattended rule's.
  assert.equal(merge(r, `gh pr merge 7 -R ghe.example.com/acme/notes ${named}`, { mark: null }), null);
});

test('an unattended merge at the round cap with the waiver off is told to file and stop, never to ask (#352)', (t) => {
  const r = repo(t);
  const capped = (status, extensions = []) => (state) => {
    state.rounds.push({ head: HEAD, open: 1 });
    if (extensions.length) state.extensions = extensions;
    state.outcome = { status, head: HEAD, at: '2026-11-18T09:00:00.000Z' };
  };
  r.record(capped('round_limit'));
  const reason = merge(r, MERGE) ?? '';
  assert.match(reason, /^Blocked: this merges pull request #7 at abcdef1, and the review of head abcdef1 is `round_limit`: stopped at its round limit, with 1 finding open, and not running\. No Human attends this session to answer, so do not ask with AskUserQuestion\. /u);
  assert.match(reason, /do not merge: file what the review left open as a follow-up issue, report the pull request as stopped at its round limit with that issue, and stop\./u);
  assert.match(reason, /github\.unattendedWaiver\.allow true on the default and base branches, and github\.unattendedWaiver "on" in \.aidrian\.local\.json /u);
  assert.doesNotMatch(reason, /Only the Human decides|the options "Merge with the findings filed"|aidrian pr extend 7 --human/u);
  assert.equal(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }), reason, 'the MCP tool gets the same deny');
  // A check at the cap waiting for its judge names the judge's route, still with no question.
  r.record(capped('extension_check', [{ source: 'plan', round: 3, head: HEAD, status: 'judging', mode: 'auto', red_flags: [] }]));
  const judging = merge(r, MERGE) ?? '';
  assert.match(judging, /The check at round 3 waits for its judge: .*record its word with the `record` command of that dispatch, `aidrian pr extend 7 --verdict \.\.\.`\./u);
  assert.doesNotMatch(judging, /put .* to the Human with AskUserQuestion|Only the Human decides/u);
  // Any other denial in such a session asks no question either.
  r.record((state) => (state.outcome = { status: 'running', head: HEAD, at: '2026-11-18T09:00:00.000Z' }));
  const running = merge(r, MERGE) ?? '';
  assert.match(running, /No Human attends this session to waive this, so do not ask with AskUserQuestion: finish the review, or report the pull request unmerged\./u);
  assert.doesNotMatch(running, /"Merge anyway"/u);
  // The same records, attended: the Human's question, as before.
  r.record(capped('round_limit'));
  assert.match(merge(r, MERGE, { mark: null }) ?? '', /Only the Human decides this: ask with AskUserQuestion/u);
});

test('a GraphQL merge, auto-merge, or queue mutation is refused to a session no Human attends, and to an attended one in a project (#425)', (t) => {
  const r = repo(t);
  const query = path.join(r.root, 'merge.graphql');
  writeFileSync(query, 'mutation { mergePullRequest(input: { pullRequestId: "PR_x" }) { clientMutationId } }');
  const plain = path.join(r.root, 'viewer.graphql');
  writeFileSync(plain, 'query { viewer { login } }');
  for (const command of [
    'gh api graphql -f query=\'mutation { mergePullRequest(input: { pullRequestId: "PR_x" }) { clientMutationId } }\'',
    'gh api graphql -f query=\'mutation { enablePullRequestAutoMerge(input: { pullRequestId: "PR_x" }) { clientMutationId } }\'',
    'gh api graphql -f query=\'mutation { enqueuePullRequest(input: { pullRequestId: "PR_x" }) { clientMutationId } }\'',
    `gh api graphql -F query=@${query}`,
    `gh api graphql --input ${query}`,
    'gh api graphql -f query="$Q"',
    `gh api graphql -F query=@${path.join(r.root, 'missing.graphql')}`,
  ]) {
    assert.match(merge(r, command) ?? '', /GraphQL call/u, command);
    const attended = merge(r, command, { mark: null }) ?? '';
    assert.match(attended, /^Blocked: this is a GraphQL call .*by a node id the merge guard cannot match to a pull request's review record\. Merge with `gh pr merge <PR> <the team's strategy flag, such as --squash> --match-head-commit <sha>`/u, `attended: ${command}`);
  }
  assert.equal(merge(r, `gh api graphql -F query=@${plain} -F n="$N"`), null, 'a query that merges nothing');
  // An unquoted variable may split into a query field or --input: a session no Human attends is held to it, an attended
  // one is not.
  assert.match(merge(r, `gh api graphql -F query=@${plain} -F n=$N`) ?? '', /is a `gh api` call that may merge a pull request, as a word the shell fills in/u);
  assert.equal(merge(r, `gh api graphql -F query=@${plain} -F n=$N`, { mark: null }), null, 'attended: a query that merges nothing');
  assert.equal(merge(r, 'gh api -X PUT "$ENDPOINT"', { mark: null }), null, 'attended: a gh api call that merges only as the shell fills it in');
  assert.equal(merge(r, 'gh api repos/acme/notes/pulls/7', { mark: null }), null, 'attended: a GET of the pull request');
  assert.match(merge(r, 'echo mergePullRequest | bash') ?? '', /cannot read as commands/u, 'fed text naming one');
});

test('a session no Human attends is held to the projects its mark names, wherever its call runs', (t) => {
  const r = repo(t);
  r.record(forged());
  // A git folder of its own inside its checkout, with no project: the guard still holds it to the mark's.
  const nested = path.join(r.dir, 'q');
  mkdirSync(nested);
  execFileSync('git', ['init', '-q'], { cwd: nested });
  assert.match(merge(r, MERGE, { cwd: nested, trail: noBot(r) }) ?? '', /has not passed head abcdef1/u);
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }, { cwd: nested, trail: noBot(r) }) ?? '', UNNAMED);
  assert.equal(merge(r, MERGE, { cwd: nested, mark: null }), null, 'attended, outside a project: no guard, as before');
  // A mark that names no project the guard can read denies, wherever the call runs.
  const outside = mkdtempSync(path.join(tmpdir(), 'aidrian-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  for (const mark of [{ root: null }, { root: outside }]) {
    assert.match(merge(r, MERGE, { cwd: outside, mark }) ?? '', /the project its unattended mark names cannot be read/u);
    assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }, { cwd: outside, mark }) ?? '', /cannot be read/u);
  }
  // The gate's start folder gives the folder and the records, never the policy: a main checkout that is no project denies.
  assert.match(merge(r, MERGE, { cwd: outside, mark: { root: outside, cwd: r.dir } }) ?? '', /the project its unattended mark names cannot be read/u);
  assert.equal(merge(r, MERGE, { cwd: outside, mark: { root: r.dir, cwd: r.dir } }), null);
});

test('a session no Human attends reads the switch of the checkout its hold names, not of the clone it runs in', (t) => {
  // The guard reads the main checkout the hold names (merge-review.mjs markProjects). A session that runs the command
  // from a second clone of the same repository must read that same checkout, or deleting the local file there withdraws
  // consent from the guard and not from the command, and the two authorities answer differently about one machine.
  // process-proof: the two authorities read two real checkouts, so the mismatch shows only in a repository git answers for and a clone of it
  const r = repo(t, configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, default: 'on' } } }));
  r.record(forged());
  const clone = path.join(r.root, 'second-clone');
  cpSync(r.dir, clone, { recursive: true, verbatimSymlinks: true });
  // The operator withdrew consent where the hold points; the clone they never touched still says "on".
  rmSync(path.join(r.dir, '.aidrian.local.json'));
  writeFileSync(path.join(clone, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: { enabled: true } } }));
  const held = () => ({ root: r.dir });
  const fromClone = autoMerge(t, r, { project: projectAt(clone), held });
  assert.deepEqual([fromClone.code, fromClone.result.reason], [1, 'local'], JSON.stringify(fromClone.result));
  // The refusal must name the file it read, by its full path: the clone this session runs in holds a file of the same
  // name that says "on", so a bare name sends the operator to the one that is not the answer.
  assert.ok(fromClone.result.why.includes(path.join(r.dir, '.aidrian.local.json')), fromClone.result.why);
  // And the guard, asked about the same session, says the same, so neither authority is the looser one.
  assert.match(merge(r, MERGE, { trail: trailOf(r.text) }) ?? '', /this machine has not opted in to auto-merge/u);
  // Run from the clone, under a driver hold that names no start folder, which is the case neither authority's own
  // project object can see: the guard reads the held checkout's file and must name it by its path, not by the bare
  // name the operator would find beside them.
  const heldFile = path.join(r.dir, '.aidrian.local.json');
  for (const mark of [{ root: r.dir }, { root: r.dir, cwd: r.dir }]) {
    assert.ok((merge(r, MERGE, { cwd: clone, mark, trail: trailOf(r.text) }) ?? '').includes(heldFile), `from the clone, mark ${JSON.stringify(mark)}`);
  }
  // The reciprocal: run from the held checkout itself, the bare name, whether or not the mark names a start folder.
  // Two project objects of one checkout are still one checkout, so this is the half an identity test gets wrong.
  for (const mark of [{ root: r.dir }, { root: r.dir, cwd: r.dir }]) {
    const why = merge(r, MERGE, { mark, trail: trailOf(r.text) }) ?? '';
    assert.doesNotMatch(why, /the main checkout this session's hold names/u, `from the held checkout, mark ${JSON.stringify(mark)}`);
    assert.ok(!why.includes(heldFile), `from the held checkout, no full path, mark ${JSON.stringify(mark)}`);
  }
  // A call that starts in the held checkout and changes directory before merging runs in the clone, so the operator
  // reading the refusal stands beside the clone's own file of the same name, which says "on". The folder the command
  // really runs in is the one the sentence must be judged from, and the command walker tracks it already.
  const movedIn = merge(r, `cd ${clone} && ${MERGE}`, { trail: trailOf(r.text) }) ?? '';
  assert.ok(movedIn.includes(heldFile), `cd into the clone, then merge: ${movedIn}`);
  // And the reciprocal of that: a call that starts in the clone and changes into the held checkout runs where the
  // switch is, so the bare name is right there, and a directory change must not read as elsewhere by itself.
  const movedBack = merge(r, `cd ${r.dir} && ${MERGE}`, { cwd: clone, trail: trailOf(r.text) }) ?? '';
  assert.match(movedBack, /this machine has not opted in to auto-merge/u, movedBack);
  assert.ok(!movedBack.includes(heldFile), `cd into the held checkout, then merge: ${movedBack}`);
  // With the hold's own checkout opted in, both allow it again, whatever the clone says.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: { enabled: true } } }));
  writeFileSync(path.join(clone, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: { enabled: false } } }));
  assert.equal(autoMerge(t, r, { project: projectAt(clone), held }).code, 0, 'the hold`s checkout decides, not the clone');
  assert.equal(merge(r, MERGE, { trail: trailOf(r.text) }), null);
});

test('a linked worktree of the held checkout is elsewhere: its own copy of the file never counts', (t) => {
  // The case the two-clone fixture lacks. Its clone is a sibling of the main checkout, so any rule that asks "is this
  // folder under the held checkout" answers the same for it either way. A linked worktree is the half that separates
  // them: it sits inside the held checkout's own folder, in this project's layout at <main>/.worktrees/<task>, and is
  // still a checkout of its own whose copy of the file turns nothing on or off. The operator reading the refusal there
  // finds either no file beside them or one that decides nothing, so the sentence must give the held checkout's path.
  // process-proof: a linked worktree is git's own structure, and the rule's answer depends on git really having made one
  const r = repo(t, configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, default: 'on' } } }));
  r.record(forged());
  rmSync(path.join(r.dir, '.aidrian.local.json'));
  const wt = path.join(r.dir, '.worktrees/task');
  // process-proof: only git makes a linked worktree, whose `.git` file is the very thing this rule reads to tell it from a plain folder
  r.git('worktree', 'add', '-q', '-b', 'task', wt);
  const heldFile = path.join(r.dir, '.aidrian.local.json');
  // Run from the worktree, and after a `cd` into it from the held checkout: both run where the held file is not.
  for (const [how, why] of [
    ['from the worktree', merge(r, MERGE, { cwd: wt, trail: trailOf(r.text) }) ?? ''],
    ['cd into the worktree', merge(r, `cd ${wt} && ${MERGE}`, { cwd: r.dir, trail: trailOf(r.text) }) ?? ''],
  ]) {
    assert.match(why, /this machine has not opted in to auto-merge/u, how);
    assert.ok(why.includes(heldFile), `${how}: ${why}`);
    assert.match(why, /the main checkout this session's hold names/u, how);
  }
  // And the held checkout itself still gets the bare name, so this is not "every folder is elsewhere".
  const atHeld = merge(r, MERGE, { trail: trailOf(r.text) }) ?? '';
  assert.ok(!atHeld.includes(heldFile), atHeld);
  // A plain folder inside the held checkout is the held checkout: no nested checkout, so the file is beside the reader.
  const inside = path.join(r.dir, 'docs');
  mkdirSync(inside, { recursive: true });
  const atInside = merge(r, `cd ${inside} && ${MERGE}`, { cwd: r.dir, trail: trailOf(r.text) }) ?? '';
  assert.ok(!atInside.includes(heldFile), atInside);
});

test('the refusal names the held checkout`s file without naming the account it is under', () => {
  // The refusal that names a file by its full path is a sentence the same refusal tells the session to report onward,
  // and a checkout under the account's home folder carries the account's name in it. It is written `~/…` there, which
  // an operator can still paste. A checkout anywhere else, as every fixture here is, reads as it is.
  const under = path.join(homedir(), 'work/notes');
  const machine = { root: under, paths: { local: '.aidrian.local.json' } };
  const said = localFileOf(machine, null, { elsewhere: true });
  assert.ok(said.startsWith(`${path.join('~', 'work/notes', '.aidrian.local.json')},`), said);
  assert.doesNotMatch(said, new RegExp(homedir().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'), said);
  // The same file read from the checkout the call runs in keeps its bare name, as before.
  assert.equal(localFileOf({ ...machine, switchFile: '.aidrian.local.json' }, null), '.aidrian.local.json');
  // And a path outside the home folder is untouched, so a checkout elsewhere still reads in full. A sibling of the home
  // folder, never the temporary folder: `TMPDIR` is itself under `$HOME` on some machines, where a temporary path would
  // be folded and this case would fail for the author's colleague and not the author.
  const outside = path.join(path.dirname(homedir()), 'aidrian-elsewhere-repo');
  assert.ok(localFileOf({ root: outside, paths: { local: '.aidrian.local.json' } }, null, { elsewhere: true })
    .startsWith(`${path.join(outside, '.aidrian.local.json')},`), outside);
});

test('a marked GitHub MCP merge makes no project lookup of its own folder, since the mark supplies the project', (t) => {
  // The refusal's sentence needs to know where the call runs (R4-12), and the project at that folder is the only thing
  // that answers it, but a marked call already has its project from the mark. Reading it anyway costs a git child
  // process, `rev-parse --path-format=absolute ...`, which quick-git declines because it carries four arguments, plus
  // the config and local-file reads of openProject. So the lookup must stay what it was, the `??` fallback for a call
  // with no mark. The behaviour is meant to be identical, so this counts the process rather than the answer.
  // process-proof: the whole point is the child process git really starts, which no in-process answer stands in for
  const r = repo(t);
  r.record(forged());
  const clone = path.join(r.root, 'mcp-clone');
  cpSync(r.dir, clone, { recursive: true, verbatimSymlinks: true });
  const roots = [];
  stubGitSpawn((program, args, options) => {
    if (args.includes('--show-toplevel')) roots.push(options?.cwd);
    // process-proof: the stub counts git's real calls and passes each through, so the guard answers from real git and the count is the production one
    return spawnSync(program, args, options);
  });
  t.after(() => stubGitSpawn());
  const tool = { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD };
  mcp(r, tool, { cwd: clone, mark: { root: r.dir } });
  assert.deepEqual(roots.filter((at) => at === clone), [], `the marked call read its own folder's project: ${JSON.stringify(roots)}`);
  // And an unmarked call still reads it, since that is where its project comes from at all.
  roots.length = 0;
  mcp(r, tool, { cwd: clone, mark: null });
  assert.ok(roots.includes(clone), `an unmarked call must still find its project: ${JSON.stringify(roots)}`);
});

test('an attended refusal of the machine`s switch explains the value that refused, not another', (t) => {
  // The team refuses on `allow`, so the primary verdict reads the switch under a closed team and gets "unset"; the
  // secondary check opens `allow`, which makes a tracked file read "off". The sentence must come from the value that
  // row resolved, or an attended operator is told a merge no Human asks for needs the file set on.
  // process-proof: a tracked local file is git's answer, and the primary and secondary switch values differ only for one
  const r = repo(t, configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false, default: 'on' } } }));
  r.record(forged());
  // Tracked, with no switch set on: an on switch in a tracked file is an error, which would read the unset auto-merge
  // switch as "off" for the primary verdict too and hide the mismatch this case is about.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ names: { ai: 'HAL9K' } }));
  // process-proof: git must actually track the file, since the switch reader asks git and no fixture flag stands in for that answer
  r.git('add', '-f', '.aidrian.local.json');
  const attended = autoMerge(t, r, { unattended: false, project: projectAt(r.dir) });
  assert.deepEqual([attended.code, attended.result.reason], [1, 'team'], JSON.stringify(attended.result));
  const row = attended.result.others.find(({ reason }) => reason === 'local')?.why ?? '';
  assert.match(row, /this machine has not opted in \(github\.autoMerge in /u, JSON.stringify(attended.result.others));
  assert.doesNotMatch(row, /a merge no Human asks for needs set on/u, row);
});

test('a read of the project a mark names that throws reads as no project, and the merge guard denies (#1206)', (t) => {
  // process-proof: the mark names a real checkout the guard reads whole when its read answers, so the refusal below comes from the failing read and not from a fixture that was never a project.
  const r = repo(t);
  r.record(forged());
  // The mark names a project the guard could read, and the read of it fails instead, as a git call that cannot start.
  // That read sits ahead of everything the rule does and outside its try, so a throw left the rule altogether and
  // hook-bash.mjs's `catch { continue; }` let the merge through that rule alone: a fail-open on the one rule that stops
  // an unattended merge. A read that cannot answer reads as no project, which is this refusal's own condition.
  t.after(() => stubGitSpawn());
  // The call runs outside any project, as a session no Human attends may, so the only read of a project that fails is
  // the mark's own: the start folder the rule falls back to has no project folder above it and asks git nothing.
  const outside = mkdtempSync(path.join(tmpdir(), 'aidrian-throws-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const mark = { root: r.dir, cwd: r.dir };
  stubGitSpawn(failingGitIn(realpathSync(r.dir)));
  assert.match(merge(r, MERGE, { cwd: outside, mark }) ?? '', /the project its unattended mark names cannot be read/u);
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }, { cwd: outside, mark }) ?? '', /cannot be read/u);
});

test('a read of the start folder a mark names that throws refuses, rather than standing in the main checkout it never read (#1210)', (t) => {
  // `findProject(mark.cwd)` in markProjects reads the folder the gate started the session in, and sat outside every
  // try: a throw there left the whole rule and hook-bash.mjs's `catch { continue; }` let the unattended merge through,
  // the same fail-open #1206 named one read earlier. A mark that names no start folder falls back to the main
  // checkout's project, which is that mark's own safe answer; a read that failed leaves the folder unknown instead, so
  // it is no such mark and the rule refuses with the project it cannot read, the answer every caller of markProjects
  // already has for one.
  // process-proof: the mark's own main checkout must still answer its read here, so the refusal below stands on the start folder's failing read and not on a root that was never a project.
  const r = repo(t);
  r.record(forged());
  t.after(() => stubGitSpawn());
  const start = path.join(r.dir, 'start');
  mkdirSync(start);
  const outside = mkdtempSync(path.join(tmpdir(), 'aidrian-start-throws-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const mark = { root: r.dir, cwd: start };
  // The mark's own root still reads, so the refusal below stands on the start folder's read alone.
  assert.equal(merge(r, MERGE, { cwd: outside, mark }), null, 'with both reads answering, this merge passes every check');
  stubGitSpawn(failingGitIn(realpathSync(start)));
  assert.match(merge(r, MERGE, { cwd: outside, mark }) ?? '', /the project its unattended mark names cannot be read/u);
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }, { cwd: outside, mark }) ?? '', /cannot be read/u);
});

test('a read of the project at the folder a call runs in that throws reads as no project, and a mark still holds the merge (#1210)', (t) => {
  // `checkCommand`'s own `findProject(cwd)` sits ahead of the loop and outside every try, so a throw there left the
  // rule before it read the mark at all, and the unattended merge went through that rule alone. The folder a call runs
  // in decides nothing for a session no Human attends — the mark's projects do (markProjects) — so a read that cannot
  // answer reads as no project and the guard judges the merge as it does from anywhere else.
  // process-proof: the clone the call runs in is copied from a real checkout, so the read that fails is of a project git would otherwise answer for, and the forge refusal below shows the rule ran on rather than skipped the merge.
  const r = repo(t);
  r.record(forged());
  t.after(() => stubGitSpawn());
  // A second clone of the same repository, the folder the call runs in, whose own project read is the one that fails.
  const clone = path.join(r.root, 'call-clone');
  cpSync(r.dir, clone, { recursive: true, verbatimSymlinks: true });
  // An unmarked merge tool call that names no pull request, whose answer past the project read is always a refusal:
  // with the clone's read answering, the folder's own project is the only one such a call has, and the rule judges it.
  const unnamed = { ...MCP_MERGE, pullNumber: null };
  assert.match(mcp(r, unnamed, { mark: null, cwd: clone }) ?? '', /could not read which one, or its head commit/u);
  stubGitSpawn(failingGitIn(realpathSync(clone)));
  // The notes of every call below, in the order the rule gives them: a session no Human attends gets none, since the
  // mark's own projects decide there and an unreadable one of those refuses on its own.
  const notes = [];
  const noted = (text) => notes.push(text);
  assert.match(merge(r, MERGE, { cwd: clone, trail: noBot(r), note: noted }) ?? '', /has not passed head abcdef1/u);
  // And the merge the guard allows is still allowed: the failing read adds no refusal of its own.
  assert.equal(merge(r, MERGE, { cwd: clone, note: noted }), null);
  assert.deepEqual(notes, [], 'the unattended path says nothing: its refusal names the project it cannot read');
  // The same read for an unmarked call, where `checkTool` makes it lazily and it is the only project such a call has.
  // With it failing, that call must reach the rule's own no-project decision instead of leaving `checkMcp` and
  // hook-mcp-github.mjs's `handle()` by a throw, which would skip any rule the hook comes to run after this one; the
  // same call refused above, so this null is the failing read answering as no project and nothing else.
  assert.equal(mcp(r, unnamed, { mark: null, cwd: clone }), null);
});

test('for a session a Human attends, a project read that failed is noted by the folder it read, and refuses nothing (#1210)', async (t) => {
  // security-engineer's second finding of the #1210 round: a failed project read reads as no project, so for a session
  // a Human attends the guard's own checks never run on a merge it would otherwise judge, and the session was told
  // nothing. The fall-through stays — a hook lets the action run when it cannot read its input
  // (docs/working-agreement.md), and a Human is present — and the note names the folder whose read failed. It says
  // nothing about whether the guard would have refused, which it never read enough to know.
  // process-proof: the clone the call runs in is copied from a real checkout, so the read that fails is of a project git would otherwise answer for, and the note below stands on that read and not on a folder that held no project.
  const r = repo(t);
  r.record(forged());
  t.after(() => stubGitSpawn());
  const clone = path.join(r.root, 'attended-clone');
  cpSync(r.dir, clone, { recursive: true, verbatimSymlinks: true });
  const notes = [];
  const noted = (text) => notes.push(text);
  // With the clone's read answering, the folder's own project is the one the guard judges this merge against, and it
  // passes every check: so the note below comes from the failing read and the silence here is not the rule's own.
  assert.equal(merge(r, MERGE, { mark: null, cwd: clone, note: noted }), null);
  assert.deepEqual(notes, [], 'a read that answers notes nothing');
  stubGitSpawn(failingGitIn(realpathSync(clone)));
  const said = `Note: the merge guard could not read the project at ${clone}, so it did not judge this merge.`;
  assert.equal(merge(r, MERGE, { mark: null, cwd: clone, note: noted }), null, 'the note refuses nothing');
  // And once for a command that holds two merges: the folder is the call's, and the session needs it said once.
  assert.equal(merge(r, `${MERGE} && ${MERGE}`, { mark: null, cwd: clone, note: noted }), null);
  // The same read in `checkTool`, where it is made lazily and is the only project an unmarked call has.
  assert.equal(mcp(r, MCP_MERGE, { mark: null, cwd: clone, note: noted }), null);
  assert.deepEqual(notes, [said, said, said]);
  // And the note reaches the session: the GitHub MCP hook, which runs this one rule for the merge tool, prints what the
  // rule collected as the call's own additional context and lets the call run. A note the rule never made prints
  // nothing, so a hook that always printed an object would pass nothing of this.
  const context = `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: said } })}\n`;
  const hook = (script, payload, cwd) => hookCall(path.resolve(import.meta.dirname, `../plugins/aidrian/scripts/${script}`), { input: JSON.stringify({ ...payload, cwd }), cwd });
  assert.deepEqual(await hook('hook-mcp-github.mjs', { tool_name: 'mcp__github__merge_pull_request', tool_input: MCP_MERGE }, clone), { status: 0, stderr: '', stdout: context });
  // The Bash hook prints the rules' notes the same way, once every rule has run.
  assert.deepEqual(await hook('hook-bash.mjs', { tool_name: 'Bash', tool_input: { command: MERGE } }, clone), { status: 0, stderr: '', stdout: context });
});

test('for a session no Human attends, the merge guard asks auto-merge`s policy of the forge too', (t) => {
  const r = repo(t);
  r.record(forged());
  const off = (over, why, text = r.text) => assert.match(merge(r, MERGE, { trail: trailOf(text, over) }) ?? '', why, String(why));
  off({}, /the team does not allow auto-merge \(github\.autoMerge\.allow on main\)/u, JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false } } })));
  off({ base: 'release', branches: { default: { name: 'main', pointer: null, config: r.text, knowledge: null }, base: { name: 'release', pointer: null, config: JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { allow: false } } })) } } }, /allow on release/u);
  off({}, /names no required checks/u, JSON.stringify(configOf({ github: { requiredChecks: [], autoMerge: TEAM } })));
  off(changing('AGENTS.md'), /instructs AI sessions/u);
  off(changing('.aidrian/config.json'), /instructs AI sessions|policy/u);
  off({ ...changing('src/app.js'), filesTotal: 101, filesComplete: false }, /gh listed 1 of its 101 changed files/u);
  off({ author: 'mallory' }, /it is mallory's pull request, not adrian's/u);
  off({ comments: [card(), { id: 2, login: 'mallory', bot: false, association: 'NONE', body: 'hi', editors: [], editsComplete: true }] }, /mallory commented, and is no member/u);
  off({ latestReviews: [{ author: { login: 'lead' }, state: 'CHANGES_REQUESTED' }] }, /lead requested changes/u);
  off({ draft: true }, /it is a draft/u);
  // On a base that requires a merge queue, gh asks GitHub to merge later, at whatever head it has then.
  off({ mergeQueue: true }, /its base main requires a merge queue, where gh asks GitHub to merge it later, at whatever head it has then, so a merge no Human asks for leaves it to the Human/u);
  off({ checks: { head: HEAD, rows: [{ name: 'e2e', state: 'IN_PROGRESS' }], complete: true } }, /checks on head abcdef1 are pending/u);
  off({ checks: { head: HEAD, rows: [{ name: 'e2e', state: 'FAILURE' }], complete: true } }, /are failing/u);
  off({ checks: { head: HEAD, rows: [], complete: true } }, /e2e \(required, not reported yet\)/u);
  off({ checks: { head: OLD, rows: [{ name: 'e2e', state: 'SUCCESS' }], complete: true } }, /did not give every check of head abcdef1/u);
  // The main checkout's own switch, off.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'off' } }));
  off({}, /this machine has not opted in to auto-merge/u);
});

// A passing run of `command` at the files `tree`, as the hook files it in a session folder of the project's state: the
// record the "none" lift reads as a head's proof (pr-auto-merge.mjs headRunProblem).
function ranSuite(r, { command = 'npm test', output = 'ℹ pass 12\nℹ fail 0\n', exitZero = true, tree = HEAD } = {}) {
  const rows = checkRows({ command, cwd: r.dir, output, exitZero, tree: () => ({ tree, trackedTree: tree, untrackedCode: [] }) });
  assert.ok(appendCheckRuns(sessionFolder(stateDir(r.project), 'suite-session', { checkouts: projectCheckouts(r.project) }), rows));
}

test('for a session no Human attends, the merge guard passes an empty requiredChecks only where both branches declare github.checks "none"', (t) => {
  const none = JSON.stringify(configOf({ github: { checks: 'none', autoMerge: TEAM } }));
  // process-proof: the guard reads the machine's switch, the working copy, and the check-run record from a real checkout
  const r = repo(t, JSON.parse(none));
  r.record(forged());
  const at = (over = {}, base = none) => trailOf(none, { checks: { head: HEAD, rows: [], complete: true }, branches: { default: { name: 'main', pointer: null, config: none, knowledge: null }, base: { name: 'release', pointer: null, config: base } }, base: 'release', ...over });
  // No run of the suite on the head's files: the forge shows nothing, and nothing on this machine proves the head.
  assert.match(merge(r, MERGE, { trail: at() }) ?? '', /no passing run of `npm test` or `npm run test` \(testing\.fullSuite on the default branch\) is on this machine's record for the files of head abcdef1/u);
  // A run on other files, as a head the forge made by bringing the branch up to date has, proves nothing of this head.
  ranSuite(r, { tree: OLD });
  assert.match(merge(r, MERGE, { trail: at() }) ?? '', /no passing run of `npm test`/u, 'a run on another tree');
  ranSuite(r);
  assert.equal(merge(r, MERGE, { trail: at() }), null, 'no check on the forge, declared on both branches, the suite passed on the head');
  // A check the forge does report is still judged.
  assert.match(merge(r, MERGE, { trail: at({ checks: { head: HEAD, rows: [{ name: 'deploy', state: 'FAILURE' }], complete: true } }) }) ?? '', /are failing/u);
  assert.match(merge(r, MERGE, { trail: at({ checks: { head: HEAD, rows: [{ name: 'deploy', state: 'IN_PROGRESS' }], complete: true } }) }) ?? '', /are pending/u);
  // A base that does not declare it keeps the refusal, as does a default branch that does not.
  const expected = JSON.stringify(configOf({ github: { autoMerge: TEAM } }));
  assert.match(merge(r, MERGE, { trail: at({}, expected) }) ?? '', /names no required checks/u);
  assert.match(merge(r, MERGE, { trail: at({ branches: { default: { name: 'main', pointer: null, config: expected, knowledge: null }, base: { name: 'release', pointer: null, config: none } } }) }) ?? '', /names no required checks/u);
  // Read strictly: a base that pairs "none" with a required check, whose empty default-branch list would otherwise
  // pass, and one whose pointer does not parse, so the permissive reader falls back to the default folder's "none".
  const contradicting = JSON.stringify(configOf({ github: { checks: 'none', requiredChecks: ['test'], autoMerge: TEAM } }));
  assert.match(merge(r, MERGE, { trail: at({}, contradicting) }) ?? '', /names no required checks/u, 'a base that pairs "none" with a required check');
  const brokenPointer = at({ branches: { default: { name: 'main', pointer: null, config: none, knowledge: null }, base: { name: 'release', pointer: '{ "dir": ', config: none } } });
  assert.match(merge(r, MERGE, { trail: brokenPointer }) ?? '', /names no required checks/u, 'a base pointer that does not parse');
  // A base with no config, or one that does not parse, allows no auto-merge, so the team check refuses first.
  assert.match(merge(r, MERGE, { trail: at({}, null) }) ?? '', /the team does not allow auto-merge/u, 'a base with no config');
  assert.match(merge(r, MERGE, { trail: at({}, '{ "version": 1') }) ?? '', /the team does not allow auto-merge/u, 'a base config that does not parse');
});

test('for a session no Human attends, a committed github.autoMerge.default of "on" is no consent from this machine', (t) => {
  // The team commits the default that opts a machine in, and this machine holds no local file at all: before this, the
  // absent file read as consent, so deleting it withdrew nothing. A merge no Human asks for needs this machine's word.
  const config = configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, default: 'on' } } });
  // process-proof: the guard reads the machine's switch from the real local file in a real checkout, so the refusal needs a repository whose file this test removes
  const r = repo(t, config);
  r.record(forged());
  rmSync(path.join(r.dir, '.aidrian.local.json'));
  const why = merge(r, MERGE, { trail: trailOf(r.text) }) ?? '';
  assert.match(why, /this machine has not opted in to auto-merge \(github\.autoMerge in \.aidrian\.local\.json/u, why);
  assert.match(why, /the team's github\.autoMerge\.default of "on" is the team's permission/u, why);
  // `aidrian pr auto-merge` must say the same of the same fixture, or a session is approved by the command and blocked
  // by the guard, and project-stops.mjs acts on the approving answer. The two are asserted together for that reason.
  const cli = autoMerge(t, r, { project: projectAt(r.dir) });
  assert.deepEqual([cli.code, cli.result.reason], [1, 'local'], JSON.stringify(cli.result));
  // The bare name, since the switch came from this very checkout: every reader of a project holds its own object, so a
  // sameness test by object identity would call this "elsewhere" and print an absolute path nobody needed.
  assert.match(cli.result.why, /this machine has not opted in \(github\.autoMerge in \.aidrian\.local\.json/u, cli.result.why);
  assert.doesNotMatch(cli.result.why, /the main checkout this session's hold names/u, cli.result.why);
  assert.match(cli.result.why, /the team's github\.autoMerge\.default of "on" is the team's permission/u, cli.result.why);
  // A verdict stopped at an earlier row still reports this one as the merge would find it, so the secondary refusal in
  // the `others` list reads the same attendance as the primary verdict; otherwise a reader of the list is told the
  // machine opted in while `reason` says the team refused.
  const stopped = autoMerge(t, r, { project: projectAt(r.dir), files: ['AGENTS.md'], trail: trailOf(r.text, changing('AGENTS.md')) });
  assert.deepEqual([stopped.code, stopped.result.reason], [1, 'paths'], JSON.stringify(stopped.result));
  assert.match(stopped.result.others.find(({ reason }) => reason === 'local')?.why ?? '', /this machine has not opted in \(github\.autoMerge in \.aidrian\.local\.json/u, JSON.stringify(stopped.result.others));
  // A machine that opted in merges, so the refusal is the absent word and nothing else of this configuration.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: { enabled: true } } }));
  assert.equal(merge(r, MERGE, { trail: trailOf(r.text) }), null);
  assert.equal(autoMerge(t, r, { project: projectAt(r.dir) }).code, 0, 'and the command agrees on that too');
  // The Human's own attended run under the same team default and no local file is unchanged: the gate is on for it.
  rmSync(path.join(r.dir, '.aidrian.local.json'));
  assert.equal(autoMerge(t, r, { unattended: false, project: projectAt(r.dir) }).code, 0);
});

test('a project run`s issue session merges only in the repository its run pinned, read from the run`s ledger', (t) => {
  const fx = runFixture(t, { local: { handoff: { background: 'on' }, github: { autoMerge: 'on' } } });
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const record = emptyState(7, 'acme/widgets');
  record.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' };
  writeLocalState(fx.project, record);
  const text = JSON.stringify({ ...fx.committed, github: { ...CHECKS, autoMerge: TEAM } });
  const calls = [];
  const run = (command, mark) => check(command, { cwd: fx.dir, env: {}, input: { session_id: 'issue-1' }, viewPr: viewer, unattendedMark: () => mark, trustForge: guardForge(text, trailOf(text, WIDGETS), calls) });
  const mark = { root: fx.dir, project: 'launch', issue: 'ENG-1' };
  assert.equal(run(WIDGETS_MERGE, mark), null);
  assert.deepEqual(calls.map((call) => call.slice(0, 4)), [['reviewTrail', 'acme/widgets', 7, 'github.com']]);
  assert.match(run(`gh pr merge 7 -R acme/notes --match-head-commit ${HEAD}`, mark) ?? '', /it names acme\/notes, and this session works in acme\/widgets/u);
  assert.match(run(WIDGETS_MERGE, { ...mark, project: 'other-run' }) ?? '', /cannot be told: no project run of its mark pinned one/u, 'a run its mark names that is not there');
});

test('a forged sign-off in the review record, a sandbox-writable folder, does not count as the Human`s: only the sign-off store does', (t) => {
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS } } }));
  r.record(forged(['payments']));
  // A copy of a store file planted in the reviews folder, which a confined session can write, is no store either.
  const planted = path.join(path.dirname(recordFile(r.project, 7, 'acme/notes')), 'signoffs', 'acme', 'notes', '7.json');
  mkdirSync(path.dirname(planted), { recursive: true });
  writeFileSync(planted, JSON.stringify({ version: 1, repo: 'acme/notes', pr: 7, flows: { payments: { head: HEAD, by: 'the Human', at: 'x' } } }));
  const trail = trailOf(r.text, changing('src/pay/charge.js'));
  const off = autoMerge(t, r, { files: ['src/pay/charge.js'], trail });
  assert.equal(off.code, 1);
  assert.match(off.result.why, /flow payments needs the Human's sign-off on head abcdef1 \(it changes a file of the flow\), and this machine's sign-off store holds none/u);
  assert.equal(off.result.trust, 'signoff');
  assert.deepEqual([off.result.flow, off.result.signoffClass], ['payments', 'product'], 'a flow with no security tag or reviewer is a product decision');
  assert.match(merge(r, MERGE, { trail }) ?? '', /flow payments needs the Human's sign-off/u);
  // The record naming no flow at all does not lift the floor the forge's file list gives.
  r.record(forged([]));
  assert.match(merge(r, MERGE, { trail }) ?? '', /flow payments needs the Human's sign-off on head abcdef1 \(it changes a file of the flow\)/u);
  recordHumanSignoff({ repo: 'acme/notes', pr: 7, flow: 'payments', head: OLD, by: 'Adrian' });
  assert.match(merge(r, MERGE, { trail }) ?? '', /holds none for that head/u, 'a sign-off of another head');
  recordHumanSignoff({ repo: 'acme/notes', pr: 7, flow: 'payments', head: HEAD, by: 'Adrian' });
  assert.equal(merge(r, MERGE, { trail }), null);
  assert.equal(autoMerge(t, r, { files: ['src/pay/charge.js'], trail }).code, 0);
  rmSync(signoffFolder(), { recursive: true, force: true });
  assert.equal(merge(r, MERGE), null, 'a file outside the flow asks for no sign-off');
});

test('`aidrian pr signoff` stores the head the Human typed, resolved in their checkout, never a full head the record names', async (t) => {
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS }, record: 'local' } }));
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const quiet = console.log;
  console.log = () => {};
  t.after(() => (console.log = quiet));
  // A forged record whose full head shares the typed prefix, but is no commit of this checkout.
  const forgedHead = `${r.commit.slice(0, 7)}${'f'.repeat(33)}`;
  r.record((state) => {
    state.signoffable = { head: forgedHead, flows: ['payments'] };
  });
  const forge = { change: () => ({ url: 'https://github.com/acme/notes/pull/7', baseRefName: 'main' }), reviewTrail: () => { throw new Error('offline'); } };
  const sign = (head, flags = []) => runSignoff(['7', '--flow', 'payments', '--head', head, '--repo', 'acme/notes', ...flags], r.project, loadConfig(r.project).config, { forge });
  await sign(r.commit.slice(0, 7), ['--check']);
  assert.deepEqual(readHumanSignoffs({ repo: 'acme/notes', pr: 7 }).flows, {}, '--check writes nothing');
  await sign(r.commit.slice(0, 7));
  assert.equal(readHumanSignoffs({ repo: 'acme/notes', pr: 7 }).flows.payments.head, r.commit, 'the typed head, resolved here');
  assert.equal(readLocalState(r.project, 7, 'acme/notes').signoffs.payments.head, r.commit.slice(0, 7), 'the record keeps what it kept');
  await assert.rejects(sign('deadbeef'), /is not one commit of this repository/u, 'a head this checkout does not have');
});

test('every flow the forge-only floor names on a head is one `aidrian pr signoff` accepts there', (t) => {
  const flows = { payments: PAYMENTS, refunds: { ...PAYMENTS, files: ['src/refund/**'], added: ['refund\\('] }, search: { files: ['src/search/**'], tests: ['test/search/**'], invariants: 'docs/search.md' } };
  const config = configOf({ review: { flows, planCommand: 'node plan.mjs' } });
  const r = repo(t, config);
  r.record(() => {});
  const files = [{ path: 'src/pay/a.js', changeType: 'MODIFIED' }, { path: 'test/search/a.test.js', changeType: 'DELETED' }];
  const floor = [...flowsFloor({ files, configs: [loadConfig(r.project).config], prefix: '' }).flows].sort();
  assert.deepEqual(floor, ['harness-config', 'payments', 'refunds', 'search']);
  for (const flow of floor) {
    recordSignoff(r.project, { pr: 7, repo: 'acme/notes', flow, head: HEAD, floor, by: 'Adrian', dryRun: true });
    assert.throws(() => recordSignoff(r.project, { pr: 7, repo: 'acme/notes', flow, head: HEAD, by: 'Adrian', dryRun: true }), /no review of acme\/notes#7 ran/u, 'without the floor, as before');
  }
});

test('the floor of flows a merge needs the Human for comes from the forge`s file list and configs alone, as the plan selects', () => {
  const flows = { payments: PAYMENTS, search: { files: ['src/search/**'], tests: ['test/search/**'], invariants: 'docs/search.md' }, cited: { ...PAYMENTS, files: ['src/cite/**'], invariants: [{ id: 'c1', cite: 'docs/rules.md#money' }] } };
  const base = { review: { flows, planCommand: null, ignore: ['dist/**'], nonBehaviour: ['**/*.md'] } };
  const floor = (paths, { changeType = 'MODIFIED', complete = true, configs = [base], prefix = '', policyFiles = [] } = {}) =>
    [...flowsFloor({ files: paths.map((each) => ({ path: each, changeType })), complete, configs, prefix, policyFiles }).flows].sort();
  assert.deepEqual(floor(['src/app.js']), []);
  assert.deepEqual(floor(['src/pay/charge.js']), ['payments']);
  assert.deepEqual(floor(['src/pay/README.md']), [], 'a file the config sorts as no behaviour, as detectFlows does');
  assert.deepEqual(floor(['dist/pay/x.js'], { configs: [{ review: { ...base.review, flows: { payments: { ...PAYMENTS, files: ['dist/pay/**'] } } } }] }), [], 'an ignored file');
  assert.deepEqual(floor(['src/search/index.js']), [], 'a flow its reviewer signs');
  assert.deepEqual(floor(['test/search/a.test.js'], { changeType: 'DELETED' }), ['search'], 'a deleted test of any flow');
  assert.deepEqual(floor(['docs/search.md']), ['harness-config'], 'a flow`s invariants doc');
  assert.deepEqual(floor(['docs/rules.md']), ['harness-config'], 'a doc an invariant cites');
  assert.deepEqual(floor(['.aidrian/config.json']), ['harness-config'], 'the review config');
  assert.deepEqual(floor(['conf/aidrian/config.json'], { policyFiles: ['.aidrian.json', 'conf/aidrian/config.json'] }), ['harness-config'], 'a config a pointer relocates');
  // By its fold, as a disk that ignores case or Unicode form reads it: a ligature, and a sharp s.
  assert.deepEqual(floor(['conf/aidrian/con\ufb01g.json'], { policyFiles: ['.aidrian.json', 'conf/aidrian/config.json'] }), ['harness-config'], 'a relocated config in another spelling');
  assert.deepEqual(floor(['.aidrian/con\ufb01g.json']), ['harness-config'], 'the review config in another spelling');
  assert.deepEqual(floor(['stra\u1e9ee/config.json'], { policyFiles: ['.aidrian.json', 'stra\u00dfe/config.json'] }), ['harness-config'], 'a capital sharp s');
  // github.autoMerge.includePolicyFiles with includeGuardedPaths on every config lifts the review config's sign-off alone.
  const lifted = { ...base, github: { autoMerge: { includeGuardedPaths: true, includePolicyFiles: true } } };
  assert.deepEqual(floor(['.aidrian/config.json', 'conf/aidrian/config.json'], { configs: [lifted, lifted], policyFiles: ['conf/aidrian/config.json'] }), [], 'lifted on both branches');
  assert.deepEqual(floor(['.aidrian/config.json'], { configs: [lifted, base] }), ['harness-config'], 'on one branch only');
  assert.deepEqual(floor(['.aidrian/config.json'], { configs: [{ ...base, github: { autoMerge: { includePolicyFiles: true } } }] }), ['harness-config'], 'without includeGuardedPaths');
  assert.deepEqual(floor(['docs/rules.md', 'src/pay/charge.js'], { configs: [lifted] }), ['harness-config', 'payments'], 'a cited doc and a flow still ask the Human');
  assert.deepEqual(floor(['src/app.js'], { changeType: 'RENAMED' }), ['cited', 'harness-config', 'payments', 'search'], 'a rename may hide a deleted path');
  assert.deepEqual(floor(['src/app.js'], { complete: false }), ['cited', 'harness-config', 'payments', 'search'], 'a list cut short');
  const commanded = (review) => floor(['src/app.js'], { configs: [{ review: { ...base.review, ...review } }] });
  for (const review of [{ planCommand: 'node plan.mjs' }, { reviewers: { mine: { kind: 'exec', command: ['node', 'r.mjs'] } } }, { visual: { login: 'node login.mjs' } }, { visual: { preview: 'npm run preview' } }]) {
    assert.deepEqual(commanded(review), ['cited', 'harness-config', 'payments'], JSON.stringify(review));
  }
  assert.deepEqual(floor(['src/app.js'], { configs: [{ review: { flows: { payments: { ...PAYMENTS, added: ['charge\\('] } } } }] }), ['payments'], 'selected by added lines');
  assert.deepEqual(floor(['src/app.js'], { configs: [base, { review: { flows: { refunds: { ...PAYMENTS, files: ['src/app.js'] } } } }] }), ['refunds'], 'the base`s flows too');
  assert.deepEqual(floor(['web/src/pay/charge.js', 'src/pay/x.js'], { prefix: 'web/' }), ['payments'], 'paths from the project root; a file outside it selects nothing');
});

test('the review record is read bounded: a FIFO, a link, or a huge file never stalls the guard, and an unattended merge refuses on it', (t) => {
  const r = repo(t);
  r.record(forged());
  const file = recordFile(r.project, 7, 'acme/notes');
  rmSync(file);
  execFileSync('mkfifo', [file]);
  const started = Date.now();
  assert.match(merge(r, MERGE) ?? '', /the review record file .* is not a regular file/u);
  assert.ok(Date.now() - started < 3000, 'well inside the hook`s time');
  assert.equal(merge(r, MERGE, { mark: null }), null, 'attended: read as no record, at once');
  rmSync(file);
  writeFileSync(path.join(r.root, 'elsewhere.json'), '{}');
  symlinkSync(path.join(r.root, 'elsewhere.json'), file);
  assert.match(merge(r, MERGE) ?? '', /cannot be opened as a plain file/u, 'a link is never followed');
  rmSync(file);
  writeFileSync(file, '');
  truncateSync(file, 33 * 1024 * 1024);
  assert.match(merge(r, MERGE) ?? '', /is larger than/u);
});

test('`aidrian pr signoff` is refused to a subagent and a session no Human attends, whatever an answer says; the dry run still runs', (t) => {
  const r = repo(t);
  const command = `aidrian pr signoff 7 --flow payments --head ${HEAD}`;
  const free = () => false;
  assert.equal(signoffCheck(command, { cwd: r.dir, input: { agent_id: 'a1' }, unattendedMark: () => null, drives: free }), SUBAGENT_REASON, 'a subagent is told to return the question');
  assert.equal(signoffCheck(command, { cwd: r.dir, input: { session_id: 's1' }, unattendedMark: () => ({ root: r.dir }), drives: free }), UNATTENDED_REASON);
  assert.equal(signoffCheck('aidrian pr signoff 7 --last', { cwd: r.dir, input: {}, unattendedMark: () => ({ root: null }), drives: free }), UNATTENDED_REASON);
  assert.equal(signoffCheck(command, { cwd: r.dir, input: { session_id: 's1' }, unattendedMark: () => null, drives: () => true }), UNATTENDED_REASON, 'a run`s driver');
  assert.equal(signoffCheck(`${command} --check`, { cwd: r.dir, input: { agent_id: 'a1' }, unattendedMark: () => ({ root: r.dir }), drives: () => true }), null);
  assert.notEqual(signoffCheck(command, { cwd: r.dir, input: {}, unattendedMark: () => null, drives: free }), UNATTENDED_REASON, 'an attended main session keeps its answer route');
});

test('the sign-off store reads only files of this user`s alone, never through a link', (t) => {
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  recordHumanSignoff({ repo: 'Acme/Notes', pr: 3, flow: 'payments', head: HEAD, by: 'Adrian' });
  const file = signoffFile('acme/notes', 3);
  assert.equal(readFileSync(file, 'utf8').includes('"payments"'), true);
  assert.equal(readHumanSignoffs({ repo: 'acme/notes', pr: 3 }).flows.payments.head, HEAD);
  assert.deepEqual(readHumanSignoffs({ repo: 'acme/notes', pr: 4 }), { flows: {} }, 'no file, no sign-off');
  chmodSync(file, 0o666);
  assert.match(readHumanSignoffs({ repo: 'acme/notes', pr: 3 }).problem ?? '', /may be written another way/u);
  chmodSync(file, 0o600);
  const elsewhere = path.join(mkdtempSync(path.join(tmpdir(), 'aidrian-planted-')), '5.json');
  t.after(() => rmSync(path.dirname(elsewhere), { recursive: true, force: true }));
  writeFileSync(elsewhere, JSON.stringify({ version: 1, repo: 'acme/notes', pr: 5, flows: { payments: { head: HEAD, by: 'x', at: 'x' } } }));
  symlinkSync(elsewhere, signoffFile('acme/notes', 5));
  assert.match(readHumanSignoffs({ repo: 'acme/notes', pr: 5 }).problem ?? '', /cannot be read/u, 'a link is never followed');
  const folder = path.dirname(signoffFile('other/repo', 1));
  mkdirSync(path.dirname(folder), { recursive: true });
  symlinkSync(path.dirname(elsewhere), folder);
  assert.match(readHumanSignoffs({ repo: 'other/repo', pr: 1 }).problem ?? '', /is not a plain folder/u, 'nor a linked folder');
  assert.throws(() => recordHumanSignoff({ repo: 'acme/notes', pr: 3, flow: 'payments', head: HEAD.slice(0, 7), by: 'x' }), /full commit SHA/u);
  assert.equal(signoffFile('../etc', 1), null);
  assert.equal(signoffFile('acme/..', 1), null);
});

test('the agent gate refuses a subagent, and a session no Human attends, a write to the sign-off store; the sandbox denies it to commands and file tools', (t) => {
  const r = repo(t);
  const store = signoffFile('acme/notes', 7);
  const names = { names: { human: 'Adrian' } };
  const write = { tool_name: 'Write', tool_input: { file_path: store, content: '{}' }, cwd: r.dir };
  const marked = signoffWriteDenial(write, names, { unattended: () => true })?.reason ?? '';
  assert.match(marked, /changes the sign-off store/u);
  // Its reason names what holds it: the background route that started it, not a project run it never drove.
  assert.match(marked, /background handoff route started this session, with no Human/u);
  assert.doesNotMatch(marked, /has driven a project run/u);
  assert.match(signoffWriteDenial({ ...write, agent_id: 'a1' }, names)?.reason ?? '', /only `aidrian pr signoff` in a main session the Human attends writes/u);
  assert.ok(signoffWriteDenial({ tool_name: 'Bash', tool_input: { command: `mkdir -p ${path.dirname(store)} && echo '{}' > ${store}` }, cwd: r.dir }, names, { unattended: () => true }));
  assert.ok(signoffWriteDenial({ tool_name: 'Bash', tool_input: { command: 'cd "$S" && rm -rf signoffs' }, cwd: r.dir }, names, { unattended: () => true }), 'by its name in a folder no path gives');
  assert.equal(signoffWriteDenial(write, names, { unattended: () => false }), null, 'an attended main session');
  const hook = spawnSync(process.execPath, ['plugins/aidrian/scripts/hook-agent-gates.mjs'], {
    input: JSON.stringify({ session_id: 'attended-1', agent_id: 'a5f0c1', agent_type: 'aidrian:explorer', tool_name: 'Bash', tool_input: { command: `printf x > ${store}` }, cwd: r.dir }),
    encoding: 'utf8', env: { ...process.env, AIDRIAN_TELEMETRY: '0' },
  });
  assert.equal(hook.status, 2, hook.stderr);
  assert.match(hook.stderr, /the sign-off store/u);
  const home = path.join(r.root, 'home');
  const folders = signoffFolders({ home });
  assert.ok(folders.includes(signoffFolder()) && folders.includes(path.join(home, '.local/state/aidrian/signoffs')));
  const settings = sandboxSettings({ work: '/w', git: '/g', grants: ['/g'], domains: ['github.com'], temp: [], home, platform: 'linux', guarded: folders });
  for (const each of folders) {
    assert.ok(settings.sandbox.filesystem.denyWrite.includes(each), each);
    assert.ok(settings.permissions.deny.includes(`Edit(/${each})`) && settings.permissions.deny.includes(`Edit(/${each}/**)`), `the file tools: ${each}`);
  }
});

test('a session no Human attends may not move the state root of an `aidrian pr` command', () => {
  const names = { names: { human: 'Adrian' } };
  const bash = (command) => ({ tool_name: 'Bash', tool_input: { command }, cwd: '/w' });
  const held = { unattended: () => true };
  for (const command of ['XDG_STATE_HOME=/tmp/x aidrian pr auto-merge 7', 'env -u HOME aidrian pr signoff 7 --last', 'HOME=/w aidrian "$SUB" 7']) {
    assert.match(prEnvDenial(bash(command), names, held)?.reason ?? '', /would move the state root/u, command);
    assert.equal(prEnvDenial(bash(command), names, { unattended: () => false }), null, `attended: ${command}`);
  }
  assert.equal(prEnvDenial(bash('AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr await-review 7 --request'), names, held), null, 'a variable that moves no state root');
  assert.equal(prEnvDenial(bash('XDG_STATE_HOME=/tmp/x aidrian check'), names, held), null, 'not an `aidrian pr` command');
});

test('a session no Human attends may not say a Human attends an `aidrian pr` command', () => {
  const names = { names: { human: 'Adrian' } };
  const command = { tool_name: 'Bash', tool_input: { command: 'CLAUDE_CODE_SESSION_ATTENDED=1 aidrian pr auto-merge 7' }, cwd: '/w' };
  assert.match(prEnvDenial(command, names, { unattended: () => true })?.reason ?? '', /CLAUDE_CODE_SESSION_ATTENDED set or unset .* whether a Human attends it/u);
  assert.equal(prEnvDenial(command, names, { unattended: () => false }), null, 'an attended session');
});

test('Codex: a writable root or a temporary folder that reaches the sign-off store halts the start; a state work folder linked to it is a problem', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-codex-store-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_STATE_HOME: path.join(root, 'state'), CODEX_HOME: path.join(root, 'codex'), HOME: path.join(root, 'home'), TMPDIR: path.join(root, 'tmp') };
  mkdirSync(env.CODEX_HOME);
  const store = path.join(env.XDG_STATE_HOME, 'aidrian', 'signoffs');
  mkdirSync(store, { recursive: true });
  const guarded = signoffFolders({ env, home: env.HOME });
  const access = codex.capabilities.projectStart.access;
  const toml = (lines) => writeFileSync(path.join(env.CODEX_HOME, 'config.toml'), `[sandbox_workspace_write]\nnetwork_access = true\nexclude_slash_tmp = true\n${lines}`);
  toml(`writable_roots = [${JSON.stringify(path.join(env.XDG_STATE_HOME, 'aidrian', 'signoffs'))}]\n`);
  assert.match(access({ env, guarded }) ?? '', /makes .*signoffs writable .* which reaches .*signoffs/u);
  toml('');
  assert.equal(access({ env, guarded }), null);
  assert.match(access({ env: { ...env, TMPDIR: env.XDG_STATE_HOME }, guarded }) ?? '', /lets a session write .* which reaches .*signoffs.*exclude_tmpdir_env_var/u, '$TMPDIR holding the store');
  toml('exclude_tmpdir_env_var = true\n');
  assert.equal(access({ env: { ...env, TMPDIR: env.XDG_STATE_HOME }, guarded }), null, 'excluded');
  writeFileSync(path.join(env.CODEX_HOME, 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = true\n');
  const underTmp = ['/tmp'].map((each) => realpathSync(each)).find((each) => guarded.some((folder) => folder.startsWith(`${each}${path.sep}`)));
  if (underTmp) assert.match(access({ env, guarded }) ?? '', /exclude_slash_tmp/u, '/tmp holding the store');
  // A state work folder that is a link to the store is no plain folder of the state folder.
  const state = path.join(root, 'project-state');
  mkdirSync(state);
  symlinkSync(store, path.join(state, 'tmp'));
  assert.match(stateWorkFolders(state, { env, home: env.HOME }).problem ?? '', /tmp/u);
  assert.equal(existsSync(path.join(store, 'x')), false);
});

test('a pull request that changes .aidrian/config.json, where projectRun widens what runs outside the sandbox, never auto-merges itself', (t) => {
  // includeGuardedPaths on both branches lifts the guarded-path refusals, never a policy file's (POLICY_PATHS).
  const config = configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, includeGuardedPaths: true } }, projectRun: { allow: true } });
  const r = repo(t, config);
  r.record(forged());
  for (const file of ['.aidrian/config.json', 'apps/web/.aidrian/config.json', '.aidrian.json']) {
    for (const unattended of [false, true]) {
      const off = autoMerge(t, r, { files: [file], unattended, trail: trailOf(r.text, changing(file)) });
      assert.equal(off.result.reason, 'paths', `${file}, unattended ${unattended}`);
      assert.match(off.result.why, /a policy file of aidrian|a file the gate reads its policy from/u, file);
    }
    assert.match(merge(r, MERGE, { trail: trailOf(r.text, changing(file)) }) ?? '', /a policy file of aidrian|a file the gate reads its policy from/u, `the guard: ${file}`);
  }
  assert.equal(existsSync(signoffFolder()), false, 'nothing reached the store');
});

test('includePolicyFiles with includeGuardedPaths on both branches lets a .aidrian/config.json change merge unattended, with no sign-off of the Human', (t) => {
  const config = configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, includeGuardedPaths: true, includePolicyFiles: true } }, projectRun: { allow: true } });
  const r = repo(t, config);
  r.record(forged());
  const file = '.aidrian/config.json';
  const trail = trailOf(r.text, changing(file));
  assert.deepEqual([autoMerge(t, r, { files: [file], unattended: false, trail }).code], [0], 'attended: every check passes');
  assert.deepEqual([autoMerge(t, r, { files: [file], trail }).code], [0], 'unattended: no sign-off is asked');
  assert.equal(merge(r, MERGE, { trail }), null, 'the guard');
  assert.equal(existsSync(signoffFolder()), false, 'nothing in the store');
  // The bot stays: with no pass of the head on the forge, an unattended merge is off.
  const unpassed = autoMerge(t, r, { files: [file], trail: trailOf(r.text, { ...changing(file), comments: [] }) });
  assert.deepEqual([unpassed.code, unpassed.result.reason, unpassed.result.trust], [1, 'trust', 'bot']);
  // On the base alone, the default branch without it: paths refuses, and the guard too.
  const half = JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, includeGuardedPaths: true } }, projectRun: { allow: true } }));
  const split = trailOf(r.text, { ...changing(file), branches: { default: { name: 'main', pointer: null, config: half, knowledge: null }, base: { name: 'main', pointer: null, config: r.text } } });
  assert.match(merge(r, MERGE, { trail: split }) ?? '', /a policy file of aidrian|a file the gate reads its policy from/u, 'the default branch does not hold it');
  // A head whose own config drops github.requiredChecks, with the checkout the unchanged base, is off in the gate and
  // the guard alike; one that changes only review.visual merges.
  const dropped = JSON.stringify({ ...config, github: { ...config.github, requiredChecks: [] } });
  const refused = autoMerge(t, r, { files: [file], trail, head: dropped });
  assert.deepEqual([refused.code, refused.result.reason], [1, 'paths']);
  assert.match(refused.result.why, /its config at head abcdef1 changes github\.requiredChecks from acme\/notes main/u);
  assert.match(merge(r, MERGE, { trail, head: dropped }) ?? '', /its config at head abcdef1 changes github\.requiredChecks from acme\/notes main/u, 'the guard');
  assert.match(merge(r, MERGE, { trail, head: '{ not json' }) ?? '', /cannot be read whole/u, 'the guard, a head config that does not parse');
  const visual = JSON.stringify({ ...config, review: { visual: { platform: 'web', targets: [{ files: ['src/**'], routes: ['/'] }], viewports: [390] } } });
  assert.equal(autoMerge(t, r, { files: [file], trail, head: visual }).code, 0, 'the gate, only review.visual');
  assert.equal(merge(r, MERGE, { trail, head: visual }), null, 'the guard, only review.visual');
  // A head behind its base is off in both: its config is not the one the merge leaves.
  const stale = autoMerge(t, r, { files: [file], trail, compare: { behind_by: 1 } });
  assert.match(stale.result.why, /head abcdef1 is behind its base main by 1 commit, so the merged config is not the one checked; merge the base first/u);
  const calls = [];
  assert.match(merge(r, MERGE, { trail, compare: { behind_by: 1 }, calls }) ?? '', /is behind its base main by 1 commit/u, 'the guard');
  assert.ok(calls.some((call) => call[0] === 'compare' && call[1] === 'b'.repeat(40) && call[2] === HEAD), 'the guard compares the base tip by its SHA with the head');
  assert.match(merge(r, MERGE, { trail: { ...trail, baseOid: null } }) ?? '', /cannot be compared with its base on the forge/u, 'the guard, a trail with no base tip');
  // A head whose config is a symbolic link is off in both, by its mode in the head's git tree; a regular one merges, also
  // in a folder of more than 1,000 entries, the root or the config's, where a link is still off (issue #672).
  const link = /"\.aidrian\/config\.json" at head abcdef1 is a symlink, not a regular file, which includePolicyFiles never lets through/u;
  const many = Array.from({ length: 1200 }, (_, i) => ({ path: `f${i}.md`, mode: '100644', type: 'blob', sha: 'f'.repeat(40) }));
  const grown = (sha, body) => ({ ...body, tree: [...many, ...body.tree] });
  const pointerLink = (sha, body) => (sha === HEAD ? { ...body, tree: [...body.tree, { path: '.aidrian.json', mode: '120000', type: 'blob', sha: 'f'.repeat(40) }] } : body);
  const linkedFolder = (sha, body) => ({ ...body, tree: body.tree.map((entry) => ({ ...entry, mode: '120000', type: 'blob' })) });
  for (const [name, options, why] of [
    ['a config link', { headMode: '120000' }, link],
    ['a config link among 1,200 entries', { headMode: '120000', headTree: grown }, link],
    ['a pointer link', { headTree: pointerLink }, /"\.aidrian\.json" at head abcdef1 is a symlink, not a regular file/u],
    ['a pointer link among 1,200 entries', { headTree: (sha, body) => grown(sha, pointerLink(sha, body)) }, /"\.aidrian\.json" at head abcdef1 is a symlink, not a regular file/u],
    ['a linked config folder', { headTree: linkedFolder }, /"\.aidrian" at head abcdef1, on the path to "\.aidrian\/config\.json", is a symlink, not a folder/u],
    ['a failed read', { headTree: () => { throw Object.assign(new Error('gh'), { stderr: 'gh: Server Error (HTTP 500)\n' }); } }, /the head's tree at abcdef1 cannot be read \(gh: Server Error \(HTTP 500\)\)/u],
    ['a truncated read', { headTree: (sha, body) => ({ ...body, truncated: true }) }, /the forge returned no whole tree of the repository root at head abcdef1/u],
  ]) {
    const off = autoMerge(t, r, { files: [file], trail, ...options });
    assert.deepEqual([off.code, off.result.reason], [1, 'paths'], `the gate, ${name}`);
    assert.match(off.result.why, why, `the gate, ${name}`);
    assert.match(merge(r, MERGE, { trail, ...options }) ?? '', why, `the guard, ${name}`);
  }
  for (const [name, options] of [['a regular config', {}], ['an executable config', { headMode: '100755' }], ['a regular config among 1,200 entries', { headTree: grown }]]) {
    const reads = [];
    assert.equal(autoMerge(t, r, { files: [file], trail, ...options }).code, 0, `the gate, ${name}`);
    assert.equal(merge(r, MERGE, { trail, ...options, calls: reads }), null, `the guard, ${name}`);
    assert.deepEqual(reads.filter((call) => call[0] === 'tree'), [['tree', HEAD], ['tree', 'd'.repeat(40)]], `the guard's tree reads, ${name}`);
  }
  // The key alone, with includeGuardedPaths off, lifts nothing.
  const alone = JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { ...TEAM, includePolicyFiles: true } }, projectRun: { allow: true } }));
  assert.match(merge({ ...r, text: alone }, MERGE, { trail: trailOf(alone, changing(file)) }) ?? '', /which instructs AI sessions/u, 'the guard, the key alone');
});

test('`aidrian project init` marks its session the run`s driver, held as one no Human attends for the runs folder, the marks, and the sign-off store, until the run`s recorded end', async (t) => {
  const fx = runFixture(t);
  const seen = { env: fx.env, home: fx.home };
  const state = realpathSync(fx.state);
  assert.deepEqual(runDriver(DRIVER, seen), { run: 'launch', project: fx.project, root: fx.run().init.main, state }, 'by its mark alone, naming its state folder');
  assert.equal(drivesRun(OTHER, seen), false);
  // The call's folder plays no part: a nested git folder, or one outside the project.
  const nested = path.join(fx.dir, 'q');
  mkdirSync(nested);
  execFileSync('git', ['init', '-q'], { cwd: nested });
  const outside = mkdtempSync(path.join(tmpdir(), 'aidrian-driver-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  // The hook called in this process, as the host runs its script.
  const hook = (session, command, cwd) => hookCall(path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs'), {
    input: JSON.stringify({ session_id: session, tool_name: 'Bash', tool_input: { command }, cwd }), encoding: 'utf8', env: { ...fx.env, AIDRIAN_TELEMETRY: '0' },
  });
  const ledger = path.join(fx.state, 'runs', 'launch', 'ledger.jsonl');
  const snapshot = path.join(fx.state, 'runs', 'launch', 'snapshot.json');
  const store = path.join(signoffFolder(fx.env), 'acme', 'widgets', '7.json');
  for (const cwd of [fx.dir, nested, outside]) {
    for (const command of [`echo '{}' >> ${ledger}`, `printf x > ${snapshot}`, `printf x > ${store}`]) {
      const result = await hook(DRIVER, command, cwd);
      assert.equal(result.status, 2, `${cwd}: ${command}: ${result.stderr}`);
    }
  }
  assert.equal((await hook(OTHER, `printf x > ${store}`, fx.dir)).status, 0, 'a session the Human attends, with no driver mark');
  const signoff = `aidrian pr signoff 7 --flow payments --head ${HEAD}`;
  for (const cwd of [fx.dir, nested]) {
    assert.equal(signoffCheck(signoff, { cwd, input: { session_id: DRIVER }, unattendedMark: () => null, drives: () => drivesRun(DRIVER, seen) }), UNATTENDED_REASON, `the driver, from ${cwd}`);
    assert.equal(signoffCheck(signoff, { cwd, input: { session_id: OTHER }, unattendedMark: () => ({ root: fx.dir }), drives: () => false }), UNATTENDED_REASON, `a marked session, from ${cwd}`);
  }
  assert.notEqual(signoffCheck(signoff, { cwd: fx.dir, input: { session_id: OTHER }, unattendedMark: () => null, drives: () => drivesRun(OTHER, seen) }), UNATTENDED_REASON);
  // Whatever its age, the mark holds; one that cannot be read holds, and so does a state folder with no such ledger.
  const mark = path.join(fx.env.XDG_STATE_HOME, 'aidrian', 'unattended', `driver.${DRIVER}.json`);
  const old = Date.now() / 1000 - 400 * 24 * 3600;
  utimesSync(mark, old, old);
  assert.equal(runDriver(DRIVER, seen)?.run, 'launch', 'a year-old mark still holds');
  const text = readFileSync(mark, 'utf8');
  writeFileSync(mark, 'not json');
  assert.deepEqual(runDriver(DRIVER, seen), { run: null, project: null, root: null, state: null });
  writeFileSync(mark, text.replace(JSON.stringify(state), JSON.stringify(outside)));
  assert.equal(runDriver(DRIVER, seen)?.run, 'launch', 'the ledger is read only in the state folder the mark names; none there holds');
  writeFileSync(mark, text);
  // Every issue parked is no end: sign-offs are still owed. Only the driver's recorded end releases it.
  for (const issue of fx.run().snapshot.issues) recordIssue(fx.state, 'launch', { key: issue.key, state: 'parked', decision: 'd1' });
  assert.equal(drivesRun(DRIVER, seen), true, 'a run whose issues are all parked still holds its driver');
  assert.notEqual(fx.cmd(['end', 'launch'], { session: OTHER }).exitCode, 0, 'only the driver records the end');
  assert.equal(fx.cmd(['end', 'launch']).exitCode, 0);
  assert.equal(runDriver(DRIVER, seen), null, 'the recorded end releases it');
  assert.match(fx.cmd(['start', 'launch', 'ENG-1']).err.join('\n'), /ended/u, 'a run that ended starts no issue');
});

test('an end row a session other than the run`s driver wrote releases nothing: the driver stays held and the run active', (t) => {
  const fx = runFixture(t);
  const seen = { env: fx.env, home: fx.home };
  const ledger = path.join(fx.state, 'runs', 'launch', 'ledger.jsonl');
  // A stray end row, as a session that may write the ledger by mistake, or a planted one, would leave it.
  appendFileSync(ledger, `${JSON.stringify({ event: 'end', session: OTHER, at: new Date().toISOString() })}\n`);
  assert.equal(endedIn(fx.run()), false);
  assert.equal(runDriver(DRIVER, seen)?.run, 'launch', 'the driver is still held');
  assert.equal(currentDriver(DRIVER, seen)?.run, 'launch', 'and still the run`s driver');
  assert.deepEqual(activeRuns(fx.state), [{ run: 'launch' }], 'the run is still under way');
  assert.doesNotMatch(fx.cmd(['start', 'launch', 'ENG-1']).err.join('\n'), /ended/u, 'a stray end row ends no run');
  // The driver's own end row, by custody, releases it, once the issue that start began has settled and its session
  // ended: end refuses while an issue runs, or its session runs on.
  recordIssue(fx.state, 'launch', { key: 'ENG-1', state: 'parked', decision: 'd1' });
  fx.claude.states[STARTED[0].session] = 'done';
  assert.equal(fx.cmd(['end', 'launch']).exitCode, 0);
  assert.equal(endedIn(fx.run()), true);
  assert.equal(runDriver(DRIVER, seen), null);
  assert.deepEqual(activeRuns(fx.state), []);
});

test('`aidrian project init` refuses when it cannot file the driver mark, before any row', (t) => {
  const fx = runFixture(t, { init: false });
  const folder = path.join(fx.env.XDG_STATE_HOME, 'aidrian', 'unattended');
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(path.dirname(folder), { recursive: true });
  writeFileSync(folder, 'a file where the marks folder goes');
  const file = path.join(fx.dir, 'snapshot.json.input');
  writeFileSync(file, JSON.stringify({ issues: ISSUES }));
  const result = fx.cmd(['init', 'launch', '--file', file]);
  assert.equal(result.exitCode, 1);
  assert.match(result.err.join('\n'), /driver mark cannot be filed/u);
  assert.equal(existsSync(path.join(fx.state, 'runs', 'launch')), false, 'no run folder, no row');
});

test('a project run`s driver whose run`s ledger cannot be read pins no repository: the guard and auto-merge refuse its merge', (t) => {
  const r = repo(t);
  r.record(forged());
  const home = path.join(r.root, 'home');
  const session = 'abcd1234-0000-4000-8000-00000000d0d0';
  const state = path.join(r.root, 'state-of-run');
  mkdirSync(state);
  markDriver(session, { run: 'launch', root: r.dir, state });
  t.after(() => rmSync(path.join(markFolder(), `driver.${session}.json`), { force: true }));
  // Its mark names a run whose ledger its state folder does not hold, so the repository it works in cannot be told:
  // never the checkout's origin, which may have changed since the run began.
  const guard = check(`gh pr merge 7 -R github.com/acme/notes --squash --match-head-commit ${HEAD}`, { cwd: r.dir, env: {}, input: { session_id: session }, viewPr: viewer, home, trustForge: guardForge(r.text, noBot(r)) });
  assert.match(guard ?? '', /^Blocked: no Human attends this session, and this merges pull request #7, but the repository it merges in cannot be told/u, 'by the default reader, from its driver mark');
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  const code = runAutoMerge(['7', '--json'], r.project, { forge: cliForge(r.text, { trail: noBot(r) }).forge, session, home, runHost: codex });
  t.mock.restoreAll();
  const gated = JSON.parse(out.join('\n'));
  assert.deepEqual([code, gated.reason], [1, 'team']);
  assert.match(gated.why, /the repository it works in cannot be told/u);
  // A driver held with no project it can read authorizes nothing.
  writeFileSync(path.join(markFolder(), `driver.${session}.json`), 'not json');
  assert.match(check(MERGE, { cwd: r.dir, env: {}, input: { session_id: session }, viewPr: viewer, home, trustForge: guardForge(r.text, trailOf(r.text)) }) ?? '', /cannot be read/u);
});

test('many planted record files, or too many bytes of them, refuse an unattended merge inside the hook`s time', (t) => {
  const r = repo(t);
  r.record(forged());
  const folder = path.dirname(recordFile(r.project, 7, 'acme/notes'));
  const body = JSON.stringify({ ...emptyState(7, 'acme/notes'), pad: 'x'.repeat(200_000) });
  for (let i = 0; i < 20; i += 1) writeFileSync(path.join(folder, `pr-7-review-o${i}--n.json`), body);
  const started = Date.now();
  assert.match(merge(r, MERGE) ?? '', /more than 8 review record files of #7/u);
  assert.ok(Date.now() - started < 3000, 'well inside the hook`s time');
  for (let i = 0; i < 20; i += 1) rmSync(path.join(folder, `pr-7-review-o${i}--n.json`));
  for (let i = 0; i < 5; i += 1) {
    const file = path.join(folder, `pr-7-review-b${i}--n.json`);
    writeFileSync(file, '');
    truncateSync(file, 2 * 1024 * 1024 - 1);
  }
  assert.match(merge(r, MERGE) ?? '', /hold more than 8388608 bytes/u);
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }) ?? '', /hold more than/u);
});

// The decision's own reads, not the precheck's. `recordProblem` checks the folder as it stands before the merge is
// judged; a file another local account puts there or swaps in after it is one no check by name can see, and the guard,
// the trust check and the auto-merge gate all reopen those names to decide. Requiring a user that owns nothing is what
// such a file looks like to those reads: the precheck still asks for this process's own user and passes, and every read
// the decision makes then refuses. A refused record is not an absent one — the account that may write that folder could
// have replaced the record the merge would have rested on — so both routes wait rather than deciding from what is left.
test('a record file of another user that the decision reads refuses the merge and the auto-merge gate, though the precheck passed', (t) => {
  // process-proof: only a real checkout and its records folder let the guard and the gate judge one merge end to end, which is where the decision's own reads are.
  const r = repo(t);
  r.record(forged());
  assert.equal(merge(r, MERGE), null, 'this user`s own record: the merge is judged and passes');
  assert.equal(autoMerge(t, r).code, 0, 'and the gate passes it too');
  const other = { uid: processUid() + 1 };
  const [hook] = withOwnRecords(() => merge(r, MERGE), other);
  assert.match(hook ?? '', /^Blocked: this merges pull request #7, but the review record file .+ belongs to another user, so what it holds is no review record of this machine's\./u,
    'the guard names the file and waits');
  const [gate] = withOwnRecords(() => autoMerge(t, r), other);
  assert.equal(gate.code, 1, 'and the gate refuses rather than merging on a record it may not read');
  assert.match(gate.result.why ?? '', /belongs to another user/u);
  assert.equal(recordProblem(r.project, 7), null, 'while the precheck, which asks for this process`s own user, passed throughout');
});

// A record file another local account owns is one an unattended merge must refuse rather than read, so recordProblem
// asks for this process's own user, where the record reader's own default asks for none: a reader that reports what it
// finds need not, and every caller of this one decides from the record. It is the precondition both merge routes share
// (test/merge-precondition-parity.test.mjs, `record-readable`), so what it refuses, the guard and auto-merge refuse.
// No test can own a file as another user, so the user it compares against is injected, and both directions are asserted
// of one and the same record file; the owner is judged on the descriptor the file is read from, so no entry swapped
// after a check by name can get past it.
test('a review record file of another user refuses an unattended merge, and the same file of this user does not', (t) => {
  // process-proof: the walk is over the records folders this checkout's remotes name, which is the guard's own input and not the one folder a hand-made recordsAt project would give.
  const r = repo(t);
  r.record(forged());
  const file = recordFile(r.project, 7, 'acme/notes');
  assert.equal(recordProblem(r.project, 7), null, 'the record this test wrote is this user`s own, and no caller changed');
  // The reason names the file and ends in the clause, in the vocabulary recordText's other refusals use. The path is
  // compared as text and the uid matched on its own: built into a pattern, a fixture folder holding `(` or `[` would
  // reject the right refusal or leave the expression uncompilable.
  const refusal = recordProblem(r.project, 7, { uid: processUid() + 1 }) ?? '';
  assert.ok(refusal.startsWith(`the review record file ${file} it is owned by another user (uid `),
    `and the very same file, for a user it is not owned by, is a record the merge may not read: ${refusal}`);
  assert.match(refusal, /\(uid \d+\)$/u);
});

test('a records folder a confined session filled with planted entries refuses an unattended merge inside the hook`s time', (t) => {
  const r = repo(t);
  r.record(forged());
  const folder = path.dirname(recordFile(r.project, 7, 'acme/notes'));
  // Entries of another number: no record file of #7 among them, so only the listing itself could stall the guard.
  for (let i = 0; i <= RECORD_LIST_CAP; i += 1) writeFileSync(path.join(folder, `pr-9${i}-x.json`), '');
  const started = Date.now();
  assert.match(merge(r, MERGE) ?? '', new RegExp(`holds more than ${RECORD_LIST_CAP} entries`, 'u'));
  assert.match(mcp(r, { owner: 'acme', repo: 'notes', pullNumber: 7, sha: HEAD }) ?? '', /holds more than/u);
  assert.ok(Date.now() - started < 2500, `inside the agent gate hook's budget: ${Date.now() - started} ms`);
  // Past the hook's deadline, the walk stops and refuses too.
  assert.match(recordProblem(r.project, 7, { pastDeadline: () => true }) ?? '', /could not be listed in time/u);
  assert.ok(RECORD_LIST_CAP >= 10_000, 'far above what a project`s records take');
});

test('a records folder that cannot be opened, or whose listing fails partway, refuses an unattended merge', (t) => {
  const r = repo(t);
  r.record(forged());
  const folder = path.dirname(recordFile(r.project, 7, 'acme/notes'));
  const failing = (code, after = 0) => () => {
    if (after < 0) throw Object.assign(new Error(code), { code });
    let read = 0;
    return { readSync: () => {
      if (read >= after) throw Object.assign(new Error(code), { code });
      read += 1;
      return { name: `pr-7-review-x${read}--y.json` };
    }, closeSync() {} };
  };
  assert.match(recordNames(folder, 7, { opendir: failing('EACCES', -1) }).problem, /cannot be listed \(EACCES\)/u);
  assert.deepEqual(recordNames(folder, 7, { opendir: failing('ENOENT', -1) }), { names: [] }, 'a folder that is not there holds none');
  const partway = recordNames(folder, 7, { opendir: failing('EIO', 3) });
  assert.match(partway.problem, /failed partway \(EIO\)/u);
  assert.equal(partway.names.length, 3);
  // Through the guard: a folder it cannot open refuses the merge.
  chmodSync(folder, 0o000);
  try {
    assert.match(merge(r, MERGE) ?? '', /cannot be listed/u);
  } finally {
    chmodSync(folder, 0o700);
  }
});

test('a merge mutation is read in every `gh api` call, whatever the endpoint`s spelling', (t) => {
  const r = repo(t);
  for (const mutation of MERGE_MUTATIONS) {
    const field = `-f query='mutation { ${mutation}(input: { pullRequestId: "PR_x" }) { clientMutationId } }'`;
    for (const endpoint of ['graphql', '/graphql', 'graphql/', 'https://api.github.com/graphql', "'graphql?x=1'", 'repos/acme/notes']) {
      const command = `gh api -X POST ${endpoint} ${field}`;
      assert.match(merge(r, command) ?? '', /GraphQL call/u, command);
      assert.match(merge(r, command, { mark: null }) ?? '', /GraphQL call/u, `attended: ${command}`);
    }
  }
  const query = path.join(r.root, 'm.graphql');
  writeFileSync(query, 'mutation { enqueuePullRequest(input: { pullRequestId: "PR_x" }) { clientMutationId } }');
  for (const endpoint of ['/graphql', 'https://api.github.com/graphql/', '"$EP"']) {
    assert.match(merge(r, `gh api ${endpoint} -F query=@${query}`) ?? '', /GraphQL call/u, `a query file at ${endpoint}`);
    assert.match(merge(r, `gh api ${endpoint} -f query="$Q"`) ?? '', /GraphQL call/u, `a dynamic query at ${endpoint}`);
  }
  assert.equal(endpointOf('https://ghe.example.com/api/graphql?x=1'), 'graphql');
  assert.equal(endpointOf('/repos/acme/notes/pulls/7/'), 'repos/acme/notes/pulls/7');
});

test('a review or comment list the forge cut short refuses an unattended merge', (t) => {
  const r = repo(t);
  r.record(forged());
  assert.match(merge(r, MERGE, { trail: trailOf(r.text, { commentsComplete: false }) }) ?? '', /gave only part of its comments/u);
  assert.match(merge(r, MERGE, { trail: trailOf(r.text, { reviewsComplete: false }) }) ?? '', /gave only part of its reviews/u);
});

test('an in-process sign-off is refused to a session with an unattended mark or a driver mark', async (t) => {
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS }, record: 'local' } }));
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.record((state) => {
    state.signoffable = { head: r.commit, flows: ['payments'] };
  });
  const forge = { change: () => ({ url: 'https://github.com/acme/notes/pull/7', baseRefName: 'main' }), reviewTrail: () => { throw new Error('offline'); } };
  const sign = (session, extra = []) => runSignoff(['7', '--flow', 'payments', '--head', r.commit, '--repo', 'acme/notes', ...extra], r.project, loadConfig(r.project).config, { forge, session });
  const marked = 'abcd1234-0000-4000-8000-00000000e0e0';
  const driver = 'abcd1234-0000-4000-8000-00000000e0e1';
  markUnattended(marked, { root: r.dir });
  markDriver(driver, { run: 'launch', root: r.dir, state: r.root });
  t.after(() => ['', 'driver.'].forEach((prefix) => [marked, driver].forEach((id) => rmSync(path.join(markFolder(), `${prefix}${id}.json`), { force: true }))));
  for (const session of [marked, driver]) await assert.rejects(sign(session), /this session has no Human at hand .* or drives a project run/u, session);
  const quiet = console.log;
  console.log = () => {};
  t.after(() => (console.log = quiet));
  await sign(marked, ['--check']);
  assert.deepEqual(readHumanSignoffs({ repo: 'acme/notes', pr: 7 }).flows, {}, 'the dry run records nothing');
  await sign('abcd1234-0000-4000-8000-00000000e0e2');
  assert.equal(readHumanSignoffs({ repo: 'acme/notes', pr: 7 }).flows.payments.head, r.commit, 'a session the Human attends');
});

// The closing-word rule at merge time (lib/closing-words.mjs, merge-review.mjs mergeClosesProblem): a merge no Human asks
// for, of a project run's issue's pull request, closes or links no other issue of a team the run knows, whatever its
// title, body, and commits say on the forge then, and whatever subject and body the merge itself gives.
function closingRun(t, { teams } = {}) {
  const fx = runFixture(t, { local: { handoff: { background: 'on' }, github: { autoMerge: 'on' } }, config: { github: { ...CHECKS, autoMerge: TEAM } }, init: teams === undefined });
  if (teams !== undefined) {
    // The driver's snapshot names every team of the tracker workspace.
    const file = path.join(fx.dir, 'snapshot.json.input');
    writeFileSync(file, JSON.stringify({ issues: ISSUES, teams }));
    const started = initRun({ project: fx.project, config: fx.config, run: 'launch', file, session: DRIVER, env: fx.env, home: fx.home });
    assert.equal(started.exitCode, 0, started.err.join('\n'));
  }
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const record = emptyState(7, 'acme/widgets');
  record.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' };
  writeLocalState(fx.project, record);
  const text = JSON.stringify(fx.committed);
  const run = (command, { mark = { root: fx.dir, project: 'launch', issue: 'ENG-1' }, over = {} } = {}) =>
    check(command, { cwd: fx.dir, env: {}, input: { session_id: 'issue-1' }, viewPr: viewer, unattendedMark: () => mark, trustForge: guardForge(text, trailOf(text, { ...WIDGETS, ...over })) });
  const mcpRun = (toolInput, { mark = { root: fx.dir, project: 'launch', issue: 'ENG-1' }, over = {} } = {}) =>
    checkMcp(toolInput, { cwd: fx.dir, input: { session_id: 'issue-1' }, viewPr: viewer, unattendedMark: () => mark, trustForge: guardForge(text, trailOf(text, { ...WIDGETS, ...over })) });
  return { fx, run, mcpRun };
}

test('the merge guard refuses a run issue\'s merge whose body, title, commits, or merge text close or name another issue, read at merge time', (t) => {
  const { run, mcpRun } = closingRun(t);
  assert.equal(run(WIDGETS_MERGE), null, 'its own issue only');
  for (const [over, why] of [
    [{ body: 'Fixes ENG-1, ENG-2' }, /its body says "Fixes ENG-2", so its merge would close an issue other than its own issue ENG-1/u],
    [{ title: 'feat: export for ENG-4' }, /its title names "ENG-4"/u],
    [{ messages: [{ oid: HEAD, message: 'Closes ENG-2' }] }, /commit abcdef1 says "Closes ENG-2"/u],
    [{ messagesComplete: false }, /the forge did not give its title and every commit message/u],
  ]) assert.match(run(WIDGETS_MERGE, { over }) ?? '', why, JSON.stringify(over));
  // The body edited after a passing auto-merge: the guard reads the forge again at the merge.
  assert.equal(run(WIDGETS_MERGE, { over: { body: 'Fixes ENG-1' } }), null);
  assert.match(run(WIDGETS_MERGE, { over: { body: 'Fixes ENG-1\nFixes ENG-4' } }) ?? '', /"Fixes ENG-4"/u);
  // The merge's own commit subject and body, and text the guard cannot read.
  assert.match(run(`gh pr merge 7 -R github.com/acme/widgets -t 'Closes ENG-2' --match-head-commit ${HEAD}`) ?? '', /the merge commit's subject says "Closes ENG-2"/u);
  assert.match(run(`gh pr merge 7 -R github.com/acme/widgets -b 'resolves ENG-4' --match-head-commit ${HEAD}`) ?? '', /the merge commit's body says "resolves ENG-4"/u);
  assert.match(run(`gh pr merge 7 -R github.com/acme/widgets -F body.md --match-head-commit ${HEAD}`) ?? '', /comes from a file or a variable the guard cannot read/u);
  // The merge tool names no host, so a session no Human attends never merges through it, whatever its text.
  assert.match(mcpRun({ owner: 'acme', repo: 'widgets', pullNumber: 7, sha: HEAD, commit_message: 'Fixes ENG-1' }) ?? '', UNNAMED);
});

test('the merge guard refuses a run issue\'s merge the forge links to close another issue, by hand in its sidebar included, or a cut list of them (#448)', (t) => {
  const { run } = closingRun(t);
  // A sidebar link: no text names #12, and the body still says only Fixes ENG-1.
  for (const [over, why] of [
    [{ closingIssues: [{ number: 12, repo: 'acme/widgets' }] }, /the forge links issue acme\/widgets#12 to the pull request to close at the merge, which may be by hand in its sidebar, so its merge would close an issue other than its own issue ENG-1/u],
    [{ closingIssues: [{ number: 1, repo: 'other/repo' }] }, /links issue other\/repo#1/u],
    [{ closingIssues: [{ number: null, repo: null }] }, /links issue of no repository#\?/u],
    [{ closingIssuesComplete: false }, /the forge gave only part of the issues it links to the pull request to close at the merge/u],
    [{ closingIssues: undefined, closingIssuesComplete: undefined }, /only part of the issues it links/u],
  ]) assert.match(run(WIDGETS_MERGE, { over }) ?? '', why, JSON.stringify(over));
});

test('a run whose issue is a forge issue merges when the forge links that issue alone (#448)', (t) => {
  const { fx, run } = closingRun(t);
  const mark = { root: fx.dir, project: 'launch', issue: '12' };
  assert.equal(run(WIDGETS_MERGE, { mark, over: { body: 'Closes #12', closingIssues: [{ number: 12, repo: 'acme/widgets' }] } }), null, 'its own issue, linked');
  assert.match(run(WIDGETS_MERGE, { mark, over: { body: 'Closes #12', closingIssues: [{ number: 12, repo: 'acme/widgets' }, { number: 13, repo: 'acme/widgets' }] } }) ?? '', /links issue acme\/widgets#13/u);
});

test('the merge guard holds the run\'s driver, whose mark names no issue, to the issue whose branch the pull request is from; an attended merge reads none of it', (t) => {
  const { fx, run } = closingRun(t);
  // Its real hold, which stands until the run ends, asked to merge by the Human or not.
  const driver = driverHold(DRIVER, { env: fx.env, home: fx.home });
  assert.equal(driver?.driving, 'launch');
  const gate = (over = {}) => {
    const text = JSON.stringify(fx.committed);
    const { forge } = cliForge(text, { trail: trailOf(text, { ...WIDGETS, ...over }) });
    const view = { ...forge.change(), url: WIDGETS.url };
    const { code, result } = gateVerdict(['7', '--check'], fx.project, { forge: { ...forge, change: () => view }, session: DRIVER, home: fx.home, held: () => driver, runHost: codex });
    return [code, result.reason];
  };
  // The route of project-autopilot's references/merge-request.md: the gate and the guard let a clean pull request of its
  // run through, and the gate still asks the review bot's pass. Nothing changes the repository between these three.
  withGitFacts(() => {
    assert.deepEqual([gate(), run(WIDGETS_MERGE, { mark: driver })], [[0, null], null], 'a clean pull request of its run merges');
    assert.deepEqual(gate({ comments: [] }), [1, 'trust']);
  });
  assert.match(run(WIDGETS_MERGE, { mark: driver, over: { body: 'Fixes ENG-1 and ENG-4' } }) ?? '', /"Fixes ENG-4", so its merge would close an issue other than its own issue ENG-1/u);
  assert.equal(run(WIDGETS_MERGE, { mark: driver, over: { headRef: 'feat/not-a-run-issue', body: 'Fixes ENG-4' } }), null, 'a pull request of no run issue is not held');
  // A mark whose tags name an issue it cannot read names none: any reference refuses.
  assert.match(run(WIDGETS_MERGE, { mark: { root: fx.dir, project: null, issue: null } }) ?? '', /mark names none it can read/u);
  const attended = check(`gh pr merge 7 -t 'Closes ENG-2' --match-head-commit ${HEAD}`, { cwd: fx.dir, env: {}, input: {}, viewPr: viewer, unattendedMark: () => null, trustForge: () => assert.fail('an attended merge asks the forge nothing') });
  assert.equal(attended, null);
});

test('a missing sign-off of a security flow is a security decision: a flow whose id holds security, or whose require names security-engineer', (t) => {
  for (const [flows, id] of [
    [{ 'payments-security': PAYMENTS }, 'payments-security'],
    [{ payments: { ...PAYMENTS, require: ['agent:security-engineer'] } }, 'payments'],
  ]) {
    const r = repo(t, configOf({ review: { flows } }));
    r.record((state) => (state.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' }));
    const off = autoMerge(t, r, { files: ['src/pay/charge.js'], trail: trailOf(r.text, changing('src/pay/charge.js')) });
    assert.deepEqual([off.result.trust, off.result.flow, off.result.signoffClass], ['signoff', id, 'security'], id);
  }
});

test('a run whose snapshot names the workspace\'s teams refuses a key of a team outside the run, in a body, a title, and a merge body', (t) => {
  const { run } = closingRun(t, { teams: ['ENG', 'OPS', 'SEC'] });
  assert.match(run(WIDGETS_MERGE, { over: { body: 'Fixes ENG-1, OPS-5' } }) ?? '', /its body says "Fixes OPS-5"/u);
  assert.match(run(WIDGETS_MERGE, { over: { title: 'feat: export for SEC-2' } }) ?? '', /its title names "SEC-2"/u);
  assert.match(run(`gh pr merge 7 -R github.com/acme/widgets -b 'Closes OPS-5' --match-head-commit ${HEAD}`) ?? '', /the merge commit's body says "Closes OPS-5"/u);
  // No team is named UTF or SHA: those tokens are still no keys.
  assert.equal(run(WIDGETS_MERGE, { over: { title: 'fix: utf-8 BOM', messages: [{ oid: HEAD, message: 'Fixed SHA-256 check' }] } }), null);
  // With no teams in the snapshot, only the run's own teams are known, the residual docs/config.md names.
  const { run: plain } = closingRun(t);
  assert.equal(plain(WIDGETS_MERGE, { over: { body: 'Fixes ENG-1, OPS-5' } }), null);
});

test('a missing sign-off is a security decision when any unsigned flow is a security one, even when the first is not', (t) => {
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS, 'zz-security': { ...PAYMENTS } } } }));
  r.record((state) => (state.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' }));
  const off = autoMerge(t, r, { files: ['src/pay/charge.js'], trail: trailOf(r.text, changing('src/pay/charge.js')) });
  assert.deepEqual([off.result.trust, off.result.flow, off.result.signoffClass], ['signoff', 'payments', 'security']);
});

test('a sign-off store that cannot be read counts every flow that needs a sign-off unsigned: a security decision when any is a security one', (t) => {
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS, 'zz-security': { ...PAYMENTS } } } }));
  r.record((state) => (state.outcome = { status: 'received', head: HEAD, at: '2026-11-18T09:00:00.000Z' }));
  const file = signoffFile('acme/notes', 7);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, '{ not json', { mode: 0o600 });
  const off = autoMerge(t, r, { files: ['src/pay/charge.js'], trail: trailOf(r.text, changing('src/pay/charge.js')) });
  assert.deepEqual([off.result.trust, off.result.flow, off.result.signoffClass], ['signoff', 'payments', 'security']);
  assert.match(off.result.why, /cannot be read as a sign-off store file/u);
  assert.deepEqual(unsignedFlows({ flows: new Set(['zz-security', 'payments']), signoffs: { problem: 'x' }, head: HEAD }), ['payments', 'zz-security']);
});

// A record stopped at the round cap on HEAD with nothing but findings behind it, naming no flow for the Human, and a
// judge's waive there.
const waivedCap = (state) => {
  state.outcome = {
    status: 'round_limit', head: HEAD, at: '2026-11-18T09:00:00.000Z',
    cap: { head: HEAD, reviewed: HEAD, items: [], counted: 0, itemized: true, unrun: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [] },
  };
  state.signoffable = { head: HEAD, flows: [] };
  state.waivers = [{ head: HEAD, kind: 'round_cap', verdict: 'waive', reason: 'nits', judge: 'unknown', judge_id: 'judge-1', session: 'sess-judge', at: '2026-11-18T09:30:00.000Z' }];
};

// The dispatch of the judge waivedCap names, between the cap and the verdict, in `project`'s dispatch log.
function judgeDispatched(project) {
  const log = logPath(project, loadConfig(project).config);
  mkdirSync(path.dirname(log), { recursive: true });
  appendFileSync(log, `${JSON.stringify({ event: 'dispatch', ts: '2026-11-18T09:10:00.000Z', session_id: 'sess-judge', dispatcher: 'main', agent_id: 'judge-1', agent_type: 'aidrian:code-reviewer' })}\n`);
}

// A project run whose pull request #7 stopped at the round cap with a judge's waive, under both waiver switches, merged
// by `mark`'s session through the guard; `rows` are the run's ledger rows of waived merges taken so far.
function waivedRun(t) {
  const fx = runFixture(t, { local: { handoff: { background: 'on' }, github: { autoMerge: 'on', unattendedWaiver: 'on' } } });
  t.after(() => rmSync(signoffFolder(), { recursive: true, force: true }));
  const record = emptyState(7, 'acme/widgets');
  waivedCap(record);
  writeLocalState(fx.project, record);
  judgeDispatched(fx.project);
  const text = JSON.stringify({ ...fx.committed, github: { ...CHECKS, autoMerge: TEAM, unattendedWaiver: { allow: true } } });
  const run = (mark, over = {}) => {
    const forge = () => ({ ...guardForge(text, trailOf(text, { ...WIDGETS, ...over }))(), change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/7' }) });
    return check(WIDGETS_MERGE, { cwd: fx.dir, env: {}, input: { session_id: 'issue-1' }, viewPr: viewer, unattendedMark: () => mark, waiverForge: forge, trustForge: forge });
  };
  const taken = () => fx.rows().filter((row) => row.event === 'waived').map((row) => row.pr);
  return { fx, run, taken };
}

test('a session no Human attends merging on a judge`s verdict at the round cap: the guard reads the review trail once, and still asks merge trust', (t) => {
  const config = configOf({ github: { ...CHECKS, autoMerge: TEAM, unattendedWaiver: { allow: true } } });
  const r = repo(t, config);
  // The machine opts in to the waiver beside auto-merge, which repo() turned on.
  const local = path.join(r.dir, '.aidrian.local.json');
  writeFileSync(local, JSON.stringify({ github: { ...JSON.parse(readFileSync(local, 'utf8')).github, unattendedWaiver: 'on' } }));
  r.record(waivedCap);
  judgeDispatched(r.project);
  const text = JSON.stringify(config);
  const run = (trail, { url = 'https://github.com/acme/notes/pull/7', mark = { root: r.dir }, command = MERGE } = {}) => {
    const calls = [];
    const forge = () => ({ ...guardForge(text, trail, calls)(), change: (ref) => (calls.push(['change', ref]), { number: 7, headRefOid: HEAD, baseRefName: 'main', url }) });
    const reason = check(command, { cwd: r.dir, env: {}, input: { session_id: 'unattended-1' }, viewPr: viewer, unattendedMark: () => mark, waiverForge: forge, trustForge: forge });
    return { reason, trails: calls.filter(([name]) => name === 'reviewTrail').length, rest: calls.filter(([name]) => name === 'repository' || name === 'contents').length, calls };
  };
  const { calls: _calls, ...once } = run(trailOf(text));
  assert.deepEqual(once, { reason: null, trails: 1, rest: 0 }, 'the waiver`s trail serves merge trust, and no policy is read over REST');
  // Merge trust still holds the waived merge: a draft is refused on the same trail.
  const draft = run(trailOf(text, { draft: true }));
  assert.match(draft.reason ?? '', /^Blocked: no Human attends this session, .* it is a draft/u);
  assert.equal(draft.trails, 1);
  // With no bot pass, the verdict does not stand, and the guard's own denial names why.
  assert.match(run(noBot(r)).reason ?? '', /is `round_limit`.*A judge's verdict cannot stand for this head: it never stands in for the review bot/su);
  // The waiver reads the pull request on the host and in the repository the merge names: when gh finds another, no
  // verdict stands, and no trail of that other repository is read.
  const other = run(trailOf(text), { url: 'https://github.com/other/fork/pull/7' });
  assert.match(other.reason ?? '', /A judge's verdict cannot stand for this head: gh found https:\/\/github\.com\/other\/fork\/pull\/7, not the pull request the merge names, https:\/\/github\.com\/acme\/notes\/pull\/7\./u);
  assert.equal(other.trails, 0);
  // A merge that names no host takes no verdict: gh resolves a bare owner/name on whichever host it is signed in to.
  const bare = run(trailOf(text), { command: `gh pr merge 7 --squash --match-head-commit ${HEAD}` });
  assert.match(bare.reason ?? '', /A judge's verdict stands only for a merge that names its host and repository in its own words: merge with `gh pr merge https:\/\/<host>\/<owner>\/<name>\/pull\/7 /u);
  // A session of a project run is held to the run's budget of waived merges in the guard too: a run whose ledger cannot
  // be read counts nothing, and the verdict does not stand.
  assert.match(run(trailOf(text), { mark: { root: r.dir, project: 'gone', issue: 'WID-1' } }).reason ?? '', /A judge's verdict cannot stand for this head: the ledger of project run gone cannot be read/u);
});

test('a waived merge a trust check refuses takes nothing from the project run\'s budget; one every check passes takes it once', (t) => {
  const { fx, run, taken } = waivedRun(t);
  const mark = { root: fx.dir, project: 'launch', issue: 'ENG-1' };
  assert.match(run(mark, { draft: true }) ?? '', /^Blocked: no Human attends this session, .* it is a draft/u);
  assert.match(run(mark, { comments: [] }) ?? '', /A judge's verdict cannot stand for this head: it never stands in for the review bot/u);
  assert.deepEqual(taken(), [], 'refused merges spend none of the budget');
  assert.equal(run(mark), null);
  assert.deepEqual(taken(), [7], 'taken once every check passed');
  assert.equal(run(mark), null, 'a retry of the same pull request');
  assert.deepEqual(taken(), [7]);
});

test('a merge from another project is the run`s current driver`s alone: a driver that handed the run over is held, and takes no route', (t) => {
  const fx = runFixture(t);
  const options = { env: fx.env, home: fx.home };
  assert.equal(driverSource(DRIVER, options)?.repo, 'acme/widgets', 'the driver, by custody');
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'driver', session: OTHER, from: DRIVER, sha256: 'a'.repeat(64), at: new Date().toISOString() }] }));
  assert.equal(runDriver(DRIVER, options)?.run, 'launch', 'its driver mark still holds it');
  assert.equal(driverSource(DRIVER, options), null, 'custody moved to another session');
});

test('a project run\'s driver merging on a judge\'s verdict is held to the run\'s budget of waived merges', (t) => {
  const { fx, run, taken } = waivedRun(t);
  const hold = driverHold(DRIVER, { env: fx.env, home: fx.home });
  assert.deepEqual(hold, { root: fx.dir, cwd: null, driving: 'launch', state: fx.state }, 'the driver\'s hold names its run and the state folder of its ledger');
  // The repository a merge from another project starts from is the run's pinned one, read from its ledger.
  const source = driverSource(DRIVER, { env: fx.env, home: fx.home });
  assert.deepEqual({ ...source, home: source?.home?.root }, { host: 'github.com', repo: 'acme/widgets', run: 'launch', home: fx.project.root });
  assert.equal(driverSource('issue-1', { env: fx.env, home: fx.home }), null, 'a session that drives no run');
  appendToRun(fx.state, 'launch', () => ({ rows: [1, 2, 3].map((pr) => ({ event: 'waived', pr, head: HEAD, at: new Date().toISOString() })) }));
  assert.match(run(hold) ?? '', /A judge's verdict cannot stand for this head: project run launch merged 3 pull requests on a judge's verdict already, its most \(3\)/u);
  assert.deepEqual(taken(), [1, 2, 3]);
  assert.match(run({ ...hold, driving: null }) ?? '', /A judge's verdict cannot stand for this head: this session's unattended mark names a project run that cannot be read/u, 'a driver mark that names no run counts nothing');
  // The repository a driver's hold works in is its run's pin, from the ledger, never the checkout's origin, which may
  // change after the run began; a hold whose run or ledger cannot be read pins nothing.
  execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com:acme/other.git'], { cwd: fx.dir });
  assert.deepEqual(pinnedFor(fx.project, hold), { host: 'github.com', owner: 'acme', name: 'widgets' });
  assert.equal(pinnedFor(fx.project, { ...hold, driving: null }), null);
  assert.equal(pinnedFor(fx.project, { ...hold, state: null }), null);
  assert.equal(pinnedFor(fx.project, { ...hold, driving: 'another-run' }), null);
  // gh resolves a merge that names no repository against the checkout's remotes, which now name another: a driver's merge
  // names its host and repository, or it is refused before the forge is read, told the run's own.
  const at = Date.now();
  const unnamed = unattendedProblem({ project: fx.project, merge: { pr: 7, head: HEAD, repo: null }, mark: hold, startedAt: at, now: () => at }) ?? '';
  assert.match(unnamed, new RegExp(`${UNNAMED.source}: merge with \`gh pr merge https://github\.com/acme/widgets/pull/7 `, 'u'));
  const named = unattendedProblem({ project: fx.project, merge: { pr: 7, head: HEAD, repo: 'github.com/acme/widgets', hosts: ['github.com'], hostGiven: true }, mark: hold, startedAt: at, now: () => at, forge: () => {
    throw new Error('no forge here');
  } }) ?? '';
  assert.doesNotMatch(named, UNNAMED);
  assert.match(named, /the forge could not confirm it in time/u, 'past the check, to the forge');
});
