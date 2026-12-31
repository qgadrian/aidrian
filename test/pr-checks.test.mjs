import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS } from '../plugins/aidrian/lib/config.mjs';
import { baseDeclinesNoChecks, checkoutRepos, computeVerdict, conflictsWithBase, currentRows, EXIT_BY_VERDICT, namesRemote, parseCliArgs, proves, readFailure, remoteRepo, runChecks, verdictNow } from '../plugins/aidrian/lib/pr-checks.mjs';

const row = (name, state) => ({ name, state });
const verdict = (rows, policy, options) => computeVerdict(rows, policy, options).verdict;

test('every check terminal and none failing is ready; a skip is named, never silent', () => {
  const result = computeVerdict([row('lint', 'SUCCESS'), row('unit', 'SUCCESS'), row('docs', 'SKIPPED')]);
  assert.deepEqual([result.verdict, result.reason], ['ready', '2 pass; skipped: docs']);
});

test('a hard failure wins over pending; pending wins over ready', () => {
  for (const state of ['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']) {
    assert.equal(verdict([row('unit', state), row('e2e', 'IN_PROGRESS')]), 'failing', state);
  }
  for (const state of ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED']) {
    assert.equal(verdict([row('unit', 'SUCCESS'), row('e2e', state)]), 'pending', state);
  }
});

test('CANCELLED fails unless an ignoreCancelledChecks entry is part of the name', () => {
  const rows = [row('unit', 'SUCCESS'), row('Vercel Preview', 'CANCELLED')];
  assert.equal(verdict(rows), 'failing');
  const result = computeVerdict(rows, { ignoreCancelledChecks: ['Vercel'] });
  assert.deepEqual([result.verdict, result.skipped], ['ready', ['Vercel Preview (cancelled)']]);
});

test('required checks must exist and pass: absent is pending, skipped or cancelled is failing', () => {
  const policy = { requiredChecks: ['e2e'], ignoreCancelledChecks: ['e2e'] };
  assert.equal(computeVerdict([row('unit', 'SUCCESS')], policy).reason, '1 not terminal: e2e (required, not reported yet)');
  assert.equal(verdict([row('unit', 'SUCCESS'), row('e2e shard 1', 'SUCCESS'), row('e2e shard 2', 'IN_PROGRESS')], policy), 'pending');
  assert.equal(verdict([row('unit', 'SUCCESS'), row('e2e shard 1', 'SUCCESS'), row('e2e shard 2', 'SUCCESS')], policy), 'ready');
  assert.equal(computeVerdict([row('e2e', 'SKIPPED')], policy).reason, 'e2e=SKIPPED (required)');
  assert.equal(verdict([row('e2e', 'CANCELLED')], policy), 'failing', 'a required check is never a routine cancel');
  assert.equal(verdict([row('unit', 'SUCCESS')], {}), 'ready', 'no required checks: nothing to wait for');
});

test('conditionalChecks: once it has an entry, only a listed check may skip; any other skip is unexpected and failing', () => {
  const rows = [row('lint', 'SUCCESS'), row('db tests', 'SKIPPED'), row('docs', 'NEUTRAL')];
  assert.equal(verdict(rows, { conditionalChecks: [] }), 'ready', 'an empty list lets every skip pass, as before');
  const result = computeVerdict(rows, { conditionalChecks: ['db'] });
  assert.deepEqual(
    [result.verdict, result.reason, result.skipped, result.unexpected_skips],
    ['failing', 'unexpected skip: docs', ['db tests'], ['docs']],
  );
  assert.equal(verdict(rows, { conditionalChecks: ['db', 'docs'] }), 'ready');
  assert.equal(verdict([row('docs', 'SKIPPED'), row('unit', 'IN_PROGRESS')], { conditionalChecks: ['db'] }), 'failing', 'a skip is final');
  const required = computeVerdict([row('e2e', 'SKIPPED')], { requiredChecks: ['e2e'], conditionalChecks: ['e2e'] });
  assert.deepEqual([required.verdict, required.reason], ['failing', 'e2e=SKIPPED (required)'], 'required wins over conditional');
});

test('on a draft, a skip the rules would fail has not run yet: named under draft_skips, and never failing; never once ready', () => {
  // The incident: a workflow gates its jobs on the pull request not being a draft, so on the draft they report SKIPPED,
  // and the ready step, which waits for a ready verdict, could never mark it ready. The verdict there is `unproven`,
  // the ready step's cue to mark it ready so they run: not a failure, and not a pass either.
  const rows = [row('Lint', 'SKIPPED'), row('E2E', 'SKIPPED'), row('Test DB', 'SKIPPED'), row('Vercel', 'SUCCESS')];
  const policy = { requiredChecks: ['E2E'], conditionalChecks: ['Test DB'] };
  const draft = computeVerdict(rows, policy, { draft: true });
  assert.deepEqual(
    [draft.verdict, draft.reason, draft.skipped, draft.unexpected_skips, draft.draft_skips],
    ['unproven', '1 pass, and none proves this draft; skipped: Test DB; not run on the draft, judged once it is marked ready: Lint, E2E; '
      + 'no check that must pass has passed here (E2E); mark it ready for the checks a draft holds back to run, then judge them again',
    ['Test DB'], [], ['Lint', 'E2E']],
  );
  // The same draft with its required check run and passed on it is proven, so it is ready. The row is replaced, not
  // added: a head where E2E both skipped and passed is one where a check that must pass did not run, and off the draft
  // that skipped row fails, so the draft may not read better than it.
  assert.equal(verdict([...rows.filter(({ name }) => name !== 'E2E'), row('E2E', 'SUCCESS')], policy, { draft: true }), 'ready', 'the required check ran and passed here');
  assert.equal(verdict([...rows, row('E2E', 'SUCCESS')], policy, { draft: true }), 'unproven', 'another row of the same required check was held back');
  const ready = computeVerdict(rows, policy);
  assert.deepEqual([ready.verdict, ready.reason, ready.draft_skips], ['failing', 'E2E=SKIPPED (required); unexpected skip: Lint', []]);
  // A draft relaxes only the skip: a failure, a pending check, a neutral result, and an unregistered required check still hold.
  assert.equal(verdict([row('E2E', 'SKIPPED'), row('unit', 'FAILURE')], policy, { draft: true }), 'failing');
  assert.equal(verdict([row('E2E', 'SKIPPED'), row('unit', 'IN_PROGRESS')], policy, { draft: true }), 'pending');
  assert.equal(computeVerdict([row('E2E', 'SUCCESS'), row('docs', 'NEUTRAL')], policy, { draft: true }).reason, 'unexpected skip: docs');
  // A required check with no row on the draft is held back by the draft like its skips, not pending: a workflow gated
  // on the draft state never reports it there, so waiting for it on the draft would wait for good.
  assert.equal(verdict([row('Lint', 'SKIPPED')], policy, { draft: true }), 'unproven', 'a required check that cannot report on the draft');
  assert.equal(verdict([row('Lint', 'SKIPPED'), row('other', 'QUEUED')], policy, { draft: true }), 'pending', 'a row of this head still running');
  assert.equal(verdict([row('Lint', 'SKIPPED')], policy), 'failing', 'off the draft the same rows fail, required check absent or not');
});

test('a draft whose substantive jobs never register is unproven, never ready: nothing failing is no evidence anything ran', () => {
  // The incident, found on a live pull request: 11 of its repository's 14 jobs gate on `!github.event.pull_request.draft`,
  // so the only checks the draft ever gets are a label sweep and a change detector, which run no test, lint, type check,
  // or build, and skip nothing to be listed under draft_skips: they are simply the whole set. Both pass, nothing fails,
  // and the stop rule and the ready gate, which asked only that the checks were `not failing`, were met on a head whose
  // tests, lint, type check, build, and E2E never ran at all.
  const rows = [row('🏷️ Sweep open PR status', 'SUCCESS'), row('🔎 Detect Changes', 'SUCCESS')];
  const unproven = computeVerdict(rows, {}, { draft: true });
  assert.equal(unproven.verdict, 'unproven', 'a draft with no check that proves the head is not ready');
  assert.deepEqual(unproven.reason, '2 pass, and none proves this draft; config.json github.requiredChecks names no check that must pass, '
    + 'so no check here proves anything ran; mark it ready for the checks a draft holds back to run, then judge them again');
  assert.deepEqual([unproven.failing, unproven.pending, unproven.unexpected_skips], [[], [], []], 'it names no problem: nothing is wrong, nothing is proven');
  // Marking it ready is what makes those jobs run, so the same rows on a pull request that is no longer a draft are the
  // whole set that repository gives it, and read as before.
  assert.equal(verdict(rows, {}, { draft: false }), 'ready', 'off the draft, every check it gets has run');
  assert.equal(verdict(rows, {}), 'ready', 'a caller that reads no draft state keeps the old verdict');
  // A policy that names what must pass is what turns evidence on: until such a check passes, the draft is never ready.
  const policy = { requiredChecks: ['⚫️ Unit'] };
  assert.equal(verdict([...rows, row('⬣ Lint + ʦ TypeCheck + ⚫️ Unit', 'SUCCESS')], policy, { draft: true }), 'ready', 'the check that proves it passed');
  assert.equal(verdict([...rows, row('⬣ Lint + ʦ TypeCheck + ⚫️ Unit', 'FAILURE')], policy, { draft: true }), 'failing', 'a failure still wins');
  // Every proving check of that repository is gated on the draft state, so none can hold a row on a draft whatever the
  // policy names: every one of these reads unproven, which is what the ready step acts on. Naming them must not turn
  // the draft into a wait that never ends, which is what a pending verdict for an unreported required check would be.
  const lists = [[], ['⬣ Lint + ʦ TypeCheck + ⚫️ Unit'], ['=🎭 E2E'], ['⬣ Lint + ʦ TypeCheck + ⚫️ Unit', '🏗️ Build Next.js', '=🎭 E2E']];
  for (const requiredChecks of lists) assert.equal(verdict(rows, { requiredChecks }, { draft: true }), 'unproven', JSON.stringify(requiredChecks));
  // A check of a name the policy does name, which passed here, is proof by that policy's own word: naming a change
  // detector is a project saying that detector proves its heads, and the docs say what to name instead.
  assert.equal(verdict(rows, { requiredChecks: ['Detect Changes'] }, { draft: true }), 'ready', 'the policy names what proves a head');
});

test('a draft is unproven when a row a required entry names was held back, even though another row of it passed', () => {
  // One entry covers every row of a matrix, so asking only whether some row the entry names passed let a single green
  // shard prove the entry while its siblings never ran: five of the six checks that must pass were missing and the
  // draft still read ready. Off the draft those same five rows fail as required checks that skipped, and a verdict on a
  // draft is never weaker than the one the same rows get once it is marked ready.
  const shards = ['2/6', '3/6', '4/6', '5/6', '6/6'].map((n) => row(`Tests ${n}`, 'SKIPPED'));
  const rows = [row('Tests 1/6', 'SUCCESS'), ...shards];
  const policy = { requiredChecks: ['Tests'] };
  const draft = computeVerdict(rows, policy, { draft: true });
  assert.equal(draft.verdict, 'unproven', 'one shard of six is not the matrix');
  assert.deepEqual(draft.reason, '1 pass, and they do not prove this draft; not run on the draft, judged once it is marked ready: '
    + 'Tests 2/6, Tests 3/6, Tests 4/6, Tests 5/6, Tests 6/6; a check that must pass did not run here (Tests 2/6, Tests 3/6, '
    + 'Tests 4/6, Tests 5/6, Tests 6/6); mark it ready for the checks a draft holds back to run, then judge them again');
  assert.deepEqual([draft.failing, draft.pending, draft.unexpected_skips], [[], [], []], 'nothing failed: the gap is what never ran');
  assert.deepEqual(draft.draft_skips, shards.map((each) => each.name));
  assert.equal(verdict(rows, policy), 'failing', 'off the draft each held-back row fails as a required check that skipped');
  // Every row the entry names having run and passed is ready, draft or not: the rule asks for the matrix, not for more.
  const all = ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6'].map((n) => row(`Tests ${n}`, 'SUCCESS'));
  for (const draftState of [true, false]) assert.equal(verdict(all, policy, { draft: draftState }), 'ready', `draft: ${draftState}`);
  // An aggregate gate named with `=` is untouched by this: its shards are no required check of their own, so
  // conditionalChecks may let them skip and the gate's own SUCCESS proves the draft, which is what the form is for.
  const gate = [row('🎭 E2E', 'SUCCESS'), row('🎭 E2E Shard 1/6', 'SKIPPED'), row('🎭 E2E Report', 'SKIPPED')];
  const gatePolicy = { requiredChecks: ['=🎭 E2E'], conditionalChecks: ['🎭 E2E Shard', '🎭 E2E Report'] };
  assert.equal(verdict(gate, gatePolicy, { draft: true }), 'ready', 'the gate passed and binds no shard');
  // The gate itself held back on the draft is the case this rule catches: nothing failed, and nothing ran.
  assert.equal(verdict([row('🎭 E2E', 'SKIPPED')], gatePolicy, { draft: true }), 'unproven', 'the gate did not run');
});

test('verdictNow gives no verdict without the draft state, rather than the answer a missing one would read as', () => {
  // `draft: false` judges a draft by the rules of a pull request that is no longer one, which can read `ready` where the
  // truth is `unproven`, so it is the permissive answer and may not be what a caller that forgot to pass it receives.
  // Every caller takes it from the head read, which errors on a `gh pr view` with no `isDraft`, so no caller loses one.
  const forge = { checks: () => [row('🔎 Detect Changes', 'SUCCESS')] };
  const unread = { error: 'the draft state was not read, so no verdict is given' };
  for (const options of [undefined, {}, { draft: null }, { draft: 'true' }]) {
    assert.deepEqual(verdictNow(forge, 7, null, {}, options), unread, JSON.stringify(options ?? null));
  }
  assert.equal(verdictNow(forge, 7, null, {}, { draft: false }).result.verdict, 'ready');
  assert.equal(verdictNow(forge, 7, null, {}, { draft: true }).result.verdict, 'unproven', 'the state the caller read decides');
});

test('a checks read with no row names the conflict that left the head without one, and a real gh failure still says so', async (t) => {
  // The incident: a pull request pushed a head, no workflow ever started for it, and the gate answered "could not read
  // the checks with gh (Command failed: gh pr checks <n> --json ...)" with exit 3, which reads as a broken gh or a
  // network fault. `gh pr checks` alone said no check was reported on the branch, and the pull request's own fields
  // said mergeable CONFLICTING and mergeStateStatus DIRTY: GitHub computes no merge ref for a pull request it cannot
  // merge, so the `pull_request` workflows never start. The lane rebased, and CI queued within seconds of the push that
  // made the branch mergeable, with no other change. The session had waited ten minutes on checks that could not exist.
  // What gh leaves behind when it exits non-zero: Node's own message names the command, and gh's message is on stderr.
  const failed = 'no checks reported on the fix/checks-conflict branch';
  const ghError = () => Object.assign(new Error('Command failed: gh pr checks 7 --json name,state,workflow,event,link'), { stderr: `\n${failed}\n` });
  const unreadable = () => { throw ghError(); };
  const head = 'a'.repeat(40);
  const asked = [];
  // A forge whose head read always answers (that read is the one asking for `isDraft`), and whose mergeability read
  // answers `view`; an Error for `view` is a mergeability read that throws, as a network fault makes it.
  const forge = (checks, view) => ({
    checks: (ref) => {
      asked.push([ref, 'checks']);
      return typeof checks === 'function' ? checks() : checks;
    },
    change: (ref, fields) => {
      asked.push([ref, fields]);
      if (fields.includes('isDraft')) return { number: 7, headRefOid: head, isDraft: false };
      if (view instanceof Error) throw view;
      return view;
    },
  });
  const about = { draft: false, sha: head };
  const mergeability = 'mergeable,mergeStateStatus,baseRefName,headRefOid';
  const conflicted = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', baseRefName: 'main', headRefOid: head };
  const named = 'the pull request conflicts with main, so GitHub starts no pull_request workflow for this head: '
    + 'rebase onto main and push';
  // gh answered with an empty list: the conflict is the whole answer, there being no failed read to keep.
  assert.deepEqual(verdictNow(forge([], conflicted), 7, null, {}, about), { error: named });
  // gh failed instead: the conflict leads, and gh's own line rides with it. Neither is dropped for the other, so a
  // network fault on a pull request that also conflicts is not reported as a rebase and nothing else.
  assert.deepEqual(verdictNow(forge(unreadable, conflicted), 7, null, {}, about), { error: `${named} (the checks read failed too: ${failed})` });
  assert.deepEqual(verdictNow(forge(() => { throw Object.assign(new Error('Command failed: gh pr checks 7'), { stderr: 'HTTP 502: Bad gateway' }); }, conflicted), 7, null, {}, about),
    { error: `${named} (the checks read failed too: HTTP 502: Bad gateway)` }, 'the line is gh`s own, not the command Node names');
  // An error this plugin raised itself, such as its gh timeout, carries no stderr and speaks for itself.
  assert.deepEqual(verdictNow(forge(() => { throw new Error('gh pr checks 7 did not finish in 60 s and was stopped.'); }, conflicted), 7, null, {}, about),
    { error: `${named} (the checks read failed too: gh pr checks 7 did not finish in 60 s and was stopped.)` });
  assert.equal(readFailure(Object.assign(new Error('Command failed: gh x'), { stderr: '  \n  gh: Not Found (HTTP 404)\nsecond line\n' })), 'gh: Not Found (HTTP 404)');
  assert.equal(readFailure(Object.assign(new Error('Command failed: gh x'), { stderr: '   \n\n' })), 'Command failed: gh x', 'stderr with no text in it is no message');
  assert.equal(readFailure(new Error('gh: not found')), 'gh: not found');
  // Either field alone is the answer: GitHub fills them from one merge attempt, and a view may be read between the two.
  assert.equal(verdictNow(forge([], { mergeable: 'CONFLICTING', baseRefName: 'release/8', headRefOid: head }), 7, null, {}, about).error,
    'the pull request conflicts with release/8, so GitHub starts no pull_request workflow for this head: rebase onto release/8 and push');
  assert.match(verdictNow(forge([], { mergeStateStatus: 'DIRTY', headRefOid: head }), 7, null, {}, about).error ?? '', /^the pull request conflicts with its base,/u,
    'a view with no base branch still names the condition');
  // The gh failure path stays, and stays distinguishable: one names a branch to rebase, the other the command that
  // would not run. A mergeability GitHub has not computed yet, a view with no head at all, and a mergeability read that
  // fails itself, each keep it: a conflict is claimed for the head this verdict is about or not at all.
  const gh = `could not read the checks with gh (${failed})`;
  const views = [
    { mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', baseRefName: 'main', headRefOid: head },
    { mergeable: 'UNKNOWN', headRefOid: head },
    { ...conflicted, headRefOid: null },
    new Error('gh: HTTP 502'),
    null,
  ];
  for (const view of views) {
    assert.deepEqual(verdictNow(forge(unreadable, view), 7, null, {}, about), { error: gh }, JSON.stringify(view ?? null));
    assert.deepEqual(verdictNow(forge([], view), 7, null, {}, about), { error: 'gh returned no checks for this pull request' }, JSON.stringify(view ?? null));
  }
  // A view of another head is the branch having moved under the read, which this command words apart from an
  // unreadable read everywhere else: the caller retries that one and stops on the other, so it is reported as the move.
  const elsewhere = 'b'.repeat(40);
  for (const checks of [unreadable, []]) {
    assert.deepEqual(verdictNow(forge(checks, { ...conflicted, headRefOid: elsewhere }), 7, null, {}, about), { movedTo: elsewhere }, String(typeof checks));
  }
  assert.deepEqual(verdictNow(forge([], { mergeable: 'MERGEABLE', headRefOid: elsewhere }), 7, null, {}, about), { movedTo: elsewhere },
    'whatever that head`s own mergeability says: the move is what this read found');
  // With no head or no pull request to claim it for, nothing is asked of gh and nothing is claimed about either: a
  // lookup of the branch could answer about another pull request of it, whose base is another branch to rebase onto.
  asked.length = 0;
  for (const sha of [null, '', 'HEAD', head.slice(1)]) {
    assert.deepEqual(verdictNow(forge([], conflicted), 7, null, {}, { draft: false, sha }), { error: 'gh returned no checks for this pull request' }, String(sha));
  }
  for (const number of [null, '7', 7.5]) {
    assert.deepEqual(verdictNow(forge([], conflicted), number, null, {}, about), { error: 'gh returned no checks for this pull request' }, String(number));
  }
  assert.deepEqual(asked.filter(([, fields]) => fields === mergeability), [], 'no mergeability read for a head or a pull request no read established');
  // The mergeability is read on a read with no answer alone: a head that reported checks costs no gh call for it.
  asked.length = 0;
  assert.equal(verdictNow(forge([row('lint', 'SUCCESS')], conflicted), 7, null, {}, about).result.verdict, 'ready');
  assert.deepEqual(asked, [[7, 'checks']], 'no mergeability read while the rows answer');
  asked.length = 0;
  assert.deepEqual(verdictNow(forge([], conflicted), 7, null, {}, about), { error: named });
  assert.deepEqual(asked, [[7, 'checks'], [7, mergeability]], 'and one read, of those fields, when they do not');
  // The fields alone, with no forge: what each combination means. The sentence is about the one event whose workflows
  // the conflict stops: a `push` workflow runs on the pushed ref, and a `pull_request_target` one in the base
  // repository's context, so the conflict stops neither, whatever each of them then tests.
  assert.equal(conflictsWithBase({ mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND', baseRefName: 'main' }), null);
  assert.equal(conflictsWithBase({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), null, 'GitHub is still computing the merge: no answer either way');
  assert.equal(conflictsWithBase(null), null);
  assert.match(conflictsWithBase({ mergeable: 'conflicting', baseRefName: ' ' }) ?? '', /conflicts with its base/u, 'the state is read in any case, and a blank base names none');
  assert.match(named, /starts no pull_request workflow/u, 'what the conflict stops, not every workflow of the head');
  // What the operator reads: the same exit 3 as any unreadable check read, on a line that names the branch to rebase.
  const lines = [];
  t.mock.method(console, 'error', (line) => lines.push(line));
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['Check (Node 22)'] } };
  assert.equal(await runChecks(['7'], config, forge([], conflicted)), 3);
  assert.equal(lines.at(-1), `error: ${named}`);
  assert.equal(await runChecks(['7'], config, forge(unreadable, { mergeable: 'MERGEABLE', baseRefName: 'main', headRefOid: head })), 3);
  assert.equal(lines.at(-1), `error: ${gh}`);
  // And a head that moved under the read prints the move this command words apart, so the caller retries it.
  assert.equal(await runChecks(['7'], config, forge([], { ...conflicted, headRefOid: elsewhere })), 3);
  assert.equal(lines.at(-1), `error: the head moved while the checks were read (${head} → ${elsewhere})`);
  // With no number on the command line the first read resolves the branch, and every read after it names the pull
  // request that read gave: nothing asks the branch twice, so no later read can answer about another pull request of it.
  asked.length = 0;
  assert.equal(await runChecks([], config, forge([], conflicted)), 3);
  assert.equal(lines.at(-1), `error: ${named}`);
  assert.deepEqual(asked, [[undefined, 'number,headRefOid,isDraft,state'], [7, 'checks'], [7, mergeability]]);
});

test('a repository that declares it runs no check on the forge reads apart from one whose checks could not be read', async (t) => {
  // The incident (lesson c12b8d8f): a project whose GitHub workflows are deliberately off, its whole suite run by the
  // pre-push hook, pushed a green pull request. `gh pr checks` ends non-zero with "no checks reported" where there is
  // no check at all, so every call answered exit 3, and the ready step, which goes on at exit 0 or 4, could not pass
  // mechanically however green the local run had been: two pull requests were marked ready only because the Human
  // asked for it by name. Zero checks and a checks read that failed are different states, and only the second is what
  // exit 3 says. A project says which it is by writing the declaration: nothing is inferred from gh's failure, because
  // a repository whose workflows are merely late to register answers exactly as this one does.
  const head = 'c'.repeat(40);
  const asked = [];
  // The state the declaration is about: gh reporting no check for the head, by the two shapes it reports it in.
  const silent = 'no checks reported on the fix/local-ci branch';
  const empty = () => { throw Object.assign(new Error('Command failed: gh pr checks 7 --json name,state,workflow,event,link'), { stderr: `${silent}\n` }); };
  // The head read asks for `number,headRefOid,isDraft`; the read with no rows asks for the mergeability, and under the
  // declaration for the rollup and the draft state with it. They are told apart by the rollup, which only the second
  // asks for, since both now name `isDraft`.
  const forge = (checks, view, draft = false, last = {}) => ({
    checks: (ref) => {
      asked.push([ref, 'checks']);
      return typeof checks === 'function' ? checks() : checks;
    },
    change: (ref, fields) => {
      asked.push([ref, fields]);
      // The head read, then the read with no rows, then the read that this head, base, rollup and mergeability still
      // hold: `number` marks the first and `baseRefName` at the front the last, so `last` overrides what that one says.
      if (fields.includes('number')) return { number: 7, headRefOid: head, isDraft: draft };
      if (fields.startsWith('baseRefName')) {
        // The last read: the base and head it still has, its draft state, and every state this verdict rests on.
        return {
          baseRefName: (view instanceof Error ? null : view?.baseRefName) ?? 'main',
          headRefOid: head,
          isDraft: draft,
          baseRefOid: commit,
          statusCheckRollup: [],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          ...last,
        };
      }
      if (view instanceof Error) throw view;
      return view;
    },
  });
  const commit = 'b'.repeat(40);
  const counted = { draft: false, sha: head, declared: true, confirm: () => ({ declined: null, at: commit }) };
  const mergeable = { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', baseRefName: 'main', headRefOid: head };
  // The view the forge gives for a head no check reported: the rollup is a list, and it is empty.
  const none = { ...mergeable, statusCheckRollup: [], isDraft: false, url: 'https://github.com/acme/notes/pull/7' };
  const declared = { ...DEFAULTS.github, checks: 'none', requiredChecks: [] };
  const reason = 'no check on the forge, which config.json github.checks "none" declares this repository runs: '
    + 'nothing here proves this head, so the project\'s own CI is the evidence';
  // Both shapes of the empty read, on a repository that declares it runs none: a verdict, not an error.
  for (const checks of [empty, []]) {
    const read = verdictNow(forge(checks, none), 7, null, declared, counted);
    assert.deepEqual([read.result?.verdict, read.result?.reason, read.error], ['unchecked', reason, undefined], String(typeof checks));
    assert.deepEqual([read.result.failing, read.result.pending, read.result.skipped, read.result.draft_skips], [[], [], [], []],
      'there is no row to list, so every list of the verdict is empty');
  }
  // Without the declaration the same reads are the error they always were: a project whose checks are merely late to
  // register has written no such key, so its empty read is never taken for a repository that has none.
  const plain = { draft: false, sha: head };
  assert.deepEqual(verdictNow(forge(empty, none), 7, null, DEFAULTS.github, plain), { error: `could not read the checks with gh (${silent})` });
  assert.deepEqual(verdictNow(forge([], none), 7, null, DEFAULTS.github, plain), { error: 'gh returned no checks for this pull request' });
  assert.equal(DEFAULTS.github.checks, 'expected', 'a project opts in: the default is the forge reporting this repository`s checks');
  // The declaration is honoured only where the zero was read positively. A view that could not be read, one with no
  // rollup field, and one whose rollup holds a row, each keep exit 3: the two reads disagreeing is a checks read with
  // no answer, which is the state exit 3 is for.
  for (const view of [new Error('gh: HTTP 502'), mergeable, { ...mergeable, statusCheckRollup: null }, { ...mergeable, statusCheckRollup: [{ name: 'Deploy' }] }]) {
    assert.deepEqual(verdictNow(forge(empty, view), 7, null, declared, counted), { error: `could not read the checks with gh (${silent})` },
      view instanceof Error ? 'unreadable' : JSON.stringify(view.statusCheckRollup ?? null));
  }
  // Pull request 1393's case still answers as it did, in a repository that declares none too: a pull request GitHub
  // cannot merge starts no `pull_request` workflow, and that is a condition to clear before anything else, so the
  // conflict is read before the declaration and names the rebase rather than reading as a declared absence.
  const conflicted = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', baseRefName: 'main', headRefOid: head, statusCheckRollup: [] };
  assert.deepEqual(verdictNow(forge([], conflicted), 7, null, declared, counted),
    { error: 'the pull request conflicts with main, so GitHub starts no pull_request workflow for this head: rebase onto main and push' });
  // And a head that moved is still the move the caller retries.
  const elsewhere = 'd'.repeat(40);
  assert.deepEqual(verdictNow(forge([], { ...none, headRefOid: elsewhere }), 7, null, declared, counted), { movedTo: elsewhere });
  // Rows that did answer are judged by the lists as always: the declaration is read on the path with no rows alone, so
  // a check a deploy app posts on a repository that expects none still fails the head.
  assert.equal(verdictNow(forge([row('Deploy', 'FAILURE')], none), 7, null, declared, counted).result.verdict, 'failing');
  assert.equal(verdictNow(forge([row('Deploy', 'SUCCESS')], none), 7, null, declared, counted).result.verdict, 'ready');
  // The rollup and the draft state ride on the one view this path already makes, so the answer costs no gh call of its
  // own, and a repository that expects checks asks for neither.
  asked.length = 0;
  assert.equal(verdictNow(forge([], none), 7, null, declared, counted).result.verdict, 'unchecked');
  assert.deepEqual(asked, [[7, 'checks'], [7, 'mergeable,mergeStateStatus,baseRefName,headRefOid,statusCheckRollup,isDraft,url'],
    [7, 'baseRefName,baseRefOid,headRefOid,isDraft,statusCheckRollup,mergeable,mergeStateStatus']],
  'the rows, the view with no rows, and the one read that every state this verdict rests on still holds, the base commit with them');
  asked.length = 0;
  assert.deepEqual(verdictNow(forge([], none), 7, null, DEFAULTS.github, plain), { error: 'gh returned no checks for this pull request' });
  assert.deepEqual(asked, [[7, 'checks'], [7, 'mergeable,mergeStateStatus,baseRefName,headRefOid']]);
  // What the ready step reads: exit 0, the verdict named on the line with the pull request and the head it is about,
  // and on a draft the review loop it still owes, which in such a repository is the only thing left to do with it.
  const lines = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const config = { ...DEFAULTS, github: declared };
  const agrees = { baseDeclines: () => ({ declined: null, at: commit }) };
  assert.equal(await runChecks(['7'], config, forge([], none), () => [], agrees), 0);
  assert.equal(lines.at(-1), `unchecked: ${reason} (#7 head ${head})`);
  assert.equal(await runChecks(['7', '--json'], config, forge([], { ...none, isDraft: true }, true), () => [], agrees), 0);
  const named = JSON.parse(lines.at(-1));
  assert.deepEqual([named.verdict, named.number, named.head, named.draft], ['unchecked', 7, head, true]);
  assert.match(named.review_loop_owed, /^still a draft: config\.json github\.reviewLoop is "auto"/u,
    'a draft here has nothing to wait for from the moment it opens, so the line it rides on is the one that sends the session back');
  // The draft state reported is the last read's, the freshest there is, for the one verdict no draft rule entered: a
  // pull request marked ready while its branch policy was read keeps its head, and the line would otherwise owe a
  // review loop for a draft it is no longer. A read that gave no draft state leaves the state the head read gave.
  assert.equal(await runChecks(['7', '--json'], config, forge([], none, true, { isDraft: false }), () => [], agrees), 0);
  const fresher = JSON.parse(lines.at(-1));
  assert.deepEqual([fresher.draft, fresher.review_loop_owed], [false, undefined], 'the last read says it is no longer a draft');
  assert.equal(await runChecks(['7', '--json'], config, forge([], { ...none, isDraft: null }, true, { isDraft: null }), () => [], agrees), 0);
  assert.equal(JSON.parse(lines.at(-1)).draft, true, 'and with no draft state in either read, the head read`s state stands');
  // That read is also what keeps a retarget from resting on the former base's declaration: the head does not move when
  // a pull request is retargeted, so nothing else here would see it.
  assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefName: 'release/9' }), () => [], agrees), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the pull request moved to release/9 '
    + 'while its policy was read: run the command again)');
  const moved = 'f'.repeat(40);
  assert.equal(await runChecks(['7'], config, forge([], none, false, { headRefOid: moved }), () => [], agrees), 3);
  assert.equal(errors.at(-1), `error: the head moved while the checks were read (${head} → ${moved})`);
  // And the states the verdict rests on are read again there too: a deploy app can post a check, and a push to the base
  // can make the pull request unmergeable, each with this head and this base unchanged.
  assert.equal(await runChecks(['7'], config, forge([], none, false, { statusCheckRollup: [{ name: 'Deploy' }] }), () => [], agrees), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (a check arrived for this head while '
    + 'the branch policy was read: run the command again)');
  assert.equal(await runChecks(['7'], config, forge([], none, false, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }), () => [], agrees), 3);
  assert.match(errors.at(-1), /^error: the pull request conflicts with main, so GitHub starts no pull_request workflow/u);
  // A mergeability GitHub has not computed says nothing either way, and the conflict it has not computed yet is the one
  // this verdict would be given over, so it waits for the answer rather than reading its absence as a pass.
  // `UNKNOWN` is a state that has not settled, not a read with no answer: the `pending` verdict, which a caller with
  // `--wait` polls out and one without retries, where an error would have ended both. It carries this read's draft
  // state as the verdict it is waiting for does.
  assert.equal(await runChecks(['7', '--json'], config, forge([], none, true, { mergeable: 'UNKNOWN', isDraft: false }), () => [], agrees), 2);
  const pendingNow = JSON.parse(lines.at(-1));
  assert.match(pendingNow.reason, /^GitHub has not said whether this pull request can merge, and a conflict it has not computed yet is the one this verdict would be given over/u);
  assert.deepEqual([pendingNow.verdict, pendingNow.draft, pendingNow.review_loop_owed], ['pending', false, undefined],
    'the draft state of the read that answered, not the head read`s');
  // Any other value is a field the read did not give, or one this plugin does not know: a read with no answer, which
  // says which field it was rather than consuming a caller's whole wait budget on a poll that cannot settle.
  for (const [mergeable, said] of [[undefined, 'no mergeable field'], ['WHATEVER', 'mergeable WHATEVER']]) {
    assert.equal(await runChecks(['7'], config, forge([], none, false, { mergeable }), () => [], agrees), 3, String(mergeable));
    assert.equal(errors.at(-1), `error: gh returned no checks for this pull request (the read answered ${said}, `
      + 'which says nothing about whether this pull request can merge)');
  }
  // A field that is no string says nothing, where stringifying it would read the word it holds as the state it names.
  for (const mergeable of [['MERGEABLE'], ['UNKNOWN'], { state: 'MERGEABLE' }, 7, '']) {
    assert.equal(await runChecks(['7'], config, forge([], none, false, { mergeable }), () => [], agrees), 3, JSON.stringify(mergeable));
    assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the read answered no mergeable field, '
      + 'which says nothing about whether this pull request can merge)');
  }
  assert.equal(conflictsWithBase({ mergeable: ['CONFLICTING'], baseRefName: 'main' }), null, 'nor does it read as a conflict');
  // A base commit that differs only in case is the same commit, as every other commit comparison here reads it, and a
  // value of another type is no commit, where stringifying a one-element array would read the id it holds.
  assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefOid: commit.toUpperCase() }), () => [], agrees), 0);
  for (const baseRefOid of [[commit.toUpperCase()], [commit], { oid: commit }]) {
    assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefOid }), () => [], agrees), 3, JSON.stringify(baseRefOid));
    assert.match(errors.at(-1), /the read gave no commit for main, so nothing says the declaration still comes from the commit it merges into/u);
  }
  // A read that gave no base branch establishes neither a retarget nor a branch to hold to, on either side of the
  // comparison: an empty name is no destination to report a move to, and none is no origin to report one from.
  for (const baseRefName of [null, '', 7]) {
    assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefName }), () => [], agrees), 3, JSON.stringify(baseRefName));
    assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the read gave no base branch for this '
      + 'pull request, so nothing says which branch its declaration is from)');
  }
  assert.deepEqual(verdictNow(forge([], { ...none, baseRefName: '' }, false, { baseRefName: 'main' }), 7, null, declared,
    { ...counted, confirm: () => ({ declined: null, at: commit, branch: '' }) }),
  { error: 'gh returned no checks for this pull request (this read gave no base branch, and the declaration was read '
      + 'on a branch this run did not name: run the command again)' },
  'a read with no base name is no destination and no origin, whichever side of the comparison it is on');
  // And the wait does poll that pending out: one poll, one policy read, and the verdict once GitHub has computed it.
  let polls = 0;
  let policyReads = 0;
  let settled = false;
  const computing = {
    checks: () => [],
    change: (ref, fields) => {
      if (fields.includes('number')) return { number: 7, headRefOid: head, isDraft: false };
      if (fields.startsWith('baseRefName')) {
        const answer = { baseRefName: 'main', baseRefOid: commit, headRefOid: head, isDraft: false, statusCheckRollup: [], mergeable: settled ? 'MERGEABLE' : 'UNKNOWN', mergeStateStatus: 'CLEAN' };
        settled = true;
        return answer;
      }
      return none;
    },
  };
  const waited = await runChecks(['7', '--wait', '--timeout-sec', '70'], config, computing, () => [], {
    baseDeclines: () => { policyReads += 1; return { declined: null, at: commit }; },
    sleep: async () => { polls += 1; },
    now: () => polls * 30_000,
  });
  assert.deepEqual([waited, polls, policyReads], [0, 1, 1], 'one poll, one policy read, and the verdict once GitHub answered');
  assert.match(lines.at(-1), /^unchecked: no check on the forge/u);
  // And a poll whose own view gave no base branch, under a declaration a poll before it read: the comparison has
  // nothing to compare, so the cached policy is not accepted for a branch this poll never established.
  let round = 0;
  const silentBase = {
    checks: () => [],
    change: (ref, fields) => {
      if (fields.includes('number')) return { number: 7, headRefOid: head, isDraft: false };
      if (fields.startsWith('baseRefName')) {
        return { baseRefName: 'main', baseRefOid: commit, headRefOid: head, isDraft: false, statusCheckRollup: [], mergeable: round === 0 ? 'UNKNOWN' : 'MERGEABLE', mergeStateStatus: 'CLEAN' };
      }
      return round === 0 ? none : { ...none, baseRefName: null };
    },
  };
  assert.equal(await runChecks(['7', '--wait', '--timeout-sec', '70'], config, silentBase, () => [], {
    baseDeclines: () => ({ declined: null, at: commit }),
    sleep: async () => { round += 1; },
    now: () => round * 30_000,
  }), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (this read gave no base branch, and '
    + 'the declaration was read on main: run the command again)');
  // A retarget between polls reads as what it is: the pull request merges into another branch than the one its policy
  // was read on, which the within-poll comparison cannot see, and which the branch's own commit would otherwise read as
  // a move of a branch that never moved. Driven through the run's own cache, over two polls of one `--wait`: the first
  // is pending on a check still running, the second finds the pull request on another branch at another commit.
  let turn = 0;
  let cached = 0;
  const retargeted = {
    checks: () => [],
    change: (ref, fields) => {
      if (fields.includes('number')) return { number: 7, headRefOid: head, isDraft: false };
      const base = turn === 0 ? 'main' : 'release/9';
      if (fields.startsWith('baseRefName')) {
        // The first poll has no answer from GitHub about merging yet, so it is pending and the policy it read stays;
        // the second finds the pull request on another branch, at that branch's own commit.
        return { baseRefName: base, baseRefOid: turn === 0 ? commit : 'a'.repeat(40), headRefOid: head, isDraft: false, statusCheckRollup: [], mergeable: turn === 0 ? 'UNKNOWN' : 'MERGEABLE', mergeStateStatus: 'CLEAN' };
      }
      return { ...none, baseRefName: base };
    },
  };
  const retargetedRun = await runChecks(['7', '--wait', '--timeout-sec', '70'], config, retargeted, () => [], {
    // The production answer's shape: `declined` and `at` alone, so what names the branch is the run's own cache.
    baseDeclines: () => { cached += 1; return { declined: null, at: commit }; },
    sleep: async () => { turn += 1; },
    now: () => turn * 30_000,
  });
  assert.deepEqual([retargetedRun, cached, turn], [3, 1, 1], 'the policy is read once, on the branch of the poll that read it');
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the pull request now merges into '
    + 'release/9, and its declaration was read on main: run the command again)');
  // A rollup that read never gave is no empty rollup: it is a read that said nothing, worded apart from the check that
  // really did arrive.
  assert.equal(await runChecks(['7'], config, forge([], none, false, { statusCheckRollup: null }), () => [], agrees), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the read that would have confirmed '
    + 'it gave no checks field, so no verdict is given for this head)');
  // And the branch the declaration came from is held to the commit it was read at, since a push to it while the pull
  // request was read again leaves the verdict resting on a policy that branch no longer has.
  const since = 'a'.repeat(40);
  assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefOid: since }), () => [], agrees), 3);
  assert.equal(errors.at(-1), `error: gh returned no checks for this pull request (main moved to ${since.slice(0, 7)} while this `
    + 'pull request was read, so the declaration came from a commit it no longer merges into: run the command again)');
  assert.equal(await runChecks(['7'], config, forge([], none, false, { baseRefOid: null }), () => [], agrees), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (the read gave no commit for main, so '
    + 'nothing says the declaration still comes from the commit it merges into)',
  'a base commit this read did not give establishes nothing, and is not a move it established');
  // The draft state of the freshest read that gave one: a state read once is never dropped for a later read's silence,
  // so a pull request marked ready at the rollup read stays ready when the last read says nothing of it.
  assert.equal(await runChecks(['7', '--json'], config, forge([], { ...none, isDraft: false }, true, { isDraft: null }), () => [], agrees), 0);
  assert.deepEqual([JSON.parse(lines.at(-1)).draft, JSON.parse(lines.at(-1)).review_loop_owed], [false, undefined]);
  // A repository that expects checks still errors on the same read, and reads no branch at all for the key.
  let reads = 0;
  const counting = { baseDeclines: () => { reads += 1; return { declined: null, at: commit }; } };
  assert.equal(await runChecks(['7'], { ...DEFAULTS }, forge([], none), () => [], counting), 3);
  assert.deepEqual([reads, errors.at(-1)], [0, 'error: gh returned no checks for this pull request']);
  // Where the branch it merges into declines, the run exits 3 with that reason beside the read, so the operator reads
  // why their own key did not count; the branch is read once a run, however many polls it makes.
  assert.equal(await runChecks(['7'], config, forge([], none), () => [], counting), 0);
  assert.equal(reads, 1);
  assert.equal(await runChecks(['7'], config, forge([], none), () => [],
    { baseDeclines: () => ({ declined: 'main does not declare github.checks "none", and a branch does not lift this gate by itself', at: null }) }), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (config.json github.checks is "none" here, '
    + 'and main does not declare github.checks "none", and a branch does not lift this gate by itself)');
  // The confirmation is asked with the pull request's own url and base, from the view that found no check: the branch
  // read is the one this pull request merges into, in the repository the pull request is in.
  const pulls = [];
  assert.equal(await runChecks(['7'], config, forge([], { ...none, baseRefName: 'release/8' }), () => [],
    { baseDeclines: (pull) => { pulls.push(pull); return { declined: null, at: commit }; } }), 0);
  assert.deepEqual(pulls, [{ url: 'https://github.com/acme/notes/pull/7', baseRefName: 'release/8' }]);
  // The verdict has an exit of its own in the table every skill`s rows are held against, and it is 0: nothing on the
  // forge holds this head up. `github.reviewer` "none" ends `aidrian pr await-review` at exit 0 the same way.
  assert.equal(EXIT_BY_VERDICT.unchecked, 0);
});

test('the no-checks declaration counts only where the branch the pull request merges into declares it on the forge', () => {
  // Review round 5, R5-11: `aidrian pr checks` takes its policy from the checkout, and this key is the one value of it
  // that lifts a refusal rather than holding a head back. Emptying `github.requiredChecks` does not reach exit 0 on a
  // head with no row at all - that head never reaches the rules an empty list changes, and exits 3 - so a checkout that
  // declares the key can turn exit 3 into exit 0 where no other edit of the policy can. The branch the head is judged
  // against therefore has to declare it too.
  // The read is the merge gate's own (pr-auto-merge.mjs branchConfig), which reads a branch as the forge serves it now,
  // so no local ref, fetch state, or commit of the checkout's answers for it; here it is the seam, since a real read
  // takes a forge.
  const pull = { url: 'https://github.com/acme/notes/pull/7', baseRefName: 'release/8' };
  const commit = 'a'.repeat(40);
  // The tip per ref, so a case that read the wrong ref reads the wrong commit with it.
  const tips = { 'release/8': commit, 'release/8\u00a0': 'e'.repeat(40) };
  const forge = { branchHead: (repo, branch) => tips[branch] ?? null };
  const declinedOf = (...args) => baseDeclinesNoChecks(...args).declined ?? '';
  const asked = [];
  const reader = (github) => (given, repo, branch, prefix, ref) => {
    asked.push([given, repo, branch, prefix, ref]);
    return { github: { checks: 'expected', requiredChecks: [], ...github } };
  };
  assert.deepEqual(baseDeclinesNoChecks(forge, pull, { prefix: 'app/', read: reader({ checks: 'none' }) }), { declined: null, at: commit },
    'the branch it merges into declares it, so the declaration counts, and the commit it was read at comes back with it');
  assert.deepEqual(asked, [[forge, { repo: 'acme/notes', host: 'github.com' }, 'release/8', 'app/', commit]],
    'the repository, host and branch are the pull request`s own, the prefix rides with them, and every file is read at one commit');
  assert.equal(baseDeclinesNoChecks(forge, pull, { prefix: '', read: reader({}) }).declined,
    'release/8 does not declare github.checks "none", and a branch does not lift this gate by itself');
  // The production read is the strict one, which throws on any error of that branch's config, the contradicting pair
  // included, so a branch holding it declines rather than confirming a policy its own readers refuse.
  assert.equal(baseDeclinesNoChecks(forge, pull, { prefix: '', read: () => { throw new Error('.aidrian/config.json: github.checks is "none" while github.requiredChecks has 1 entry: …'); } }).declined,
    'the release/8 branch of acme/notes could not be read (.aidrian/config.json: github.checks is "none" while github.requiredChecks has 1 entry: …)');
  assert.equal(baseDeclinesNoChecks(forge, pull, { prefix: '', read: () => null }).declined,
    'release/8 of acme/notes commits no config this plugin reads, so it declares nothing');
  // A project folder lookup that failed is no empty prefix: taking it for the repository root would read another
  // project's policy.
  assert.equal(baseDeclinesNoChecks(forge, pull, { prefix: null, read: reader({ checks: 'none' }) }).declined,
    "the project's folder in this repository could not be read, so no branch policy is read");
  // A forge on another host keeps its host, so the read asks that forge and not github.com.
  asked.length = 0;
  baseDeclinesNoChecks(forge, { ...pull, url: 'https://github.acme.dev/acme/notes/pull/7' }, { prefix: '', read: reader({ checks: 'none' }) });
  assert.deepEqual(asked, [[forge, { repo: 'acme/notes', host: 'github.acme.dev' }, 'release/8', '', commit]]);
  // A read that failed is never a branch that agrees, and says which read it was.
  assert.equal(baseDeclinesNoChecks(forge, pull, { prefix: '', read: () => { throw new Error('gh: HTTP 502\nmore'); } }).declined,
    'the release/8 branch of acme/notes could not be read (gh: HTTP 502)');
  // And with no base branch or no repository to read it on, nothing is claimed either way.
  // The ref name is the forge's own, untrimmed: git allows one to end in whitespace a trim would drop, and the trimmed
  // name is another ref whose declaration this would borrow.
  asked.length = 0;
  assert.equal(baseDeclinesNoChecks(forge, { ...pull, baseRefName: 'release/8\u00a0' }, { prefix: '', read: reader({ checks: 'none' }) }).declined, null);
  assert.deepEqual(asked, [[forge, { repo: 'acme/notes', host: 'github.com' }, 'release/8\u00a0', '', tips['release/8\u00a0']]],
    'the ref the forge named, and the commit that ref points at, not the trimmed ref`s');
  for (const given of [{}, { url: pull.url }, { baseRefName: 'main' }, { ...pull, url: 'https://github.com/acme/notes/issues/7' }, { ...pull, baseRefName: '' }]) {
    assert.equal(baseDeclinesNoChecks(forge, given, { prefix: '', read: reader({ checks: 'none' }) }).declined,
      'the pull request named no base branch and repository to read the declaration on', JSON.stringify(given));
  }
});

test('the default confirmer reads the branch policy strictly, through the reader and the forge the command really uses', async (t) => {
  // Review round 7, R7-19: every case above replaces the confirmer or its reader, so each would pass with the strict
  // options gone from `forgeConfirmer`. This one runs `aidrian pr checks` with its own confirmer, against a forge whose
  // `contents` serves the branch's files, so what decides is the reader the command builds: a branch that declares the
  // key is exit 0, and a branch whose config is one this plugin refuses - the contradicting pair, or a pointer that
  // names no config - is exit 3, with the reason naming that read.
  const head = 'c'.repeat(40);
  const commit = 'b'.repeat(40);
  const file = (text) => ({ type: 'file', encoding: 'base64', content: Buffer.from(text, 'utf8').toString('base64') });
  const missing = () => { throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' }); };
  // The branch's files, by path from the top of the repository: no folder pointer, and the config the default folder
  // holds. A path this map has not got is a 404, which the reader takes for no file.
  const serving = (files) => ({
    checks: () => [],
    change: (ref, fields) => {
      if (fields.includes('number')) return { number: 7, headRefOid: head, isDraft: false };
      if (fields.startsWith('baseRefName')) {
        return { baseRefName: 'main', baseRefOid: commit, headRefOid: head, isDraft: false, statusCheckRollup: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' };
      }
      return {
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', baseRefName: 'main', headRefOid: head,
        statusCheckRollup: [], isDraft: false, url: 'https://github.com/acme/notes/pull/7',
      };
    },
    branchHead: (repo, branch) => (repo === 'acme/notes' && branch === 'main' ? commit : null),
    contents: (repo, path, ref) => {
      assert.deepEqual([repo, ref], ['acme/notes', commit], 'every file is read from the one commit of that branch');
      return files[path] ? file(files[path]) : missing();
    },
  });
  const lines = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const config = { ...DEFAULTS, github: { ...DEFAULTS.github, checks: 'none' } };
  const text = (github) => JSON.stringify({ version: 1, github });
  const at = '.aidrian/config.json';
  // The branch declares it: the verdict stands.
  assert.equal(await runChecks(['7'], config, serving({ [at]: text({ checks: 'none' }) }), () => []), 0);
  assert.match(lines.at(-1), /^unchecked: no check on the forge/u);
  // The branch's own config is one no reader of this plugin accepts: the pair it refuses, and a value that failed its
  // check, which a permissive read would drop for the default and confirm the declaration with.
  for (const github of [{ checks: 'none', requiredChecks: ['Tests'] }, { checks: 'none', requiredChecks: 'CI' }]) {
    assert.equal(await runChecks(['7'], config, serving({ [at]: text(github) }), () => []), 3, JSON.stringify(github));
    assert.match(errors.at(-1), /^error: gh returned no checks for this pull request \(config\.json github\.checks is "none" here, and the main branch of acme\/notes could not be read \(/u, errors.at(-1));
  }
  // A branch with no config at all declares nothing, and neither does one whose pointer names a folder with none.
  assert.equal(await runChecks(['7'], config, serving({}), () => []), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (config.json github.checks is "none" here, '
    + 'and main of acme/notes commits no config this plugin reads, so it declares nothing)');
  assert.equal(await runChecks(['7'], config, serving({ '.aidrian.json': JSON.stringify({ dir: 'elsewhere' }), [at]: text({ checks: 'none' }) }), () => []), 3);
  assert.match(errors.at(-1), /could not be read \(\.aidrian\.json: it names elsewhere, which holds no config\.json\)\)$/u,
    'the pointer of that commit chooses the file, so the config beside it is not the policy, and the strict read says so');
  // And a branch that does not declare the key declines by name.
  assert.equal(await runChecks(['7'], config, serving({ [at]: text({ requiredChecks: ['Tests'] }) }), () => []), 3);
  assert.equal(errors.at(-1), 'error: gh returned no checks for this pull request (config.json github.checks is "none" here, '
    + 'and main does not declare github.checks "none", and a branch does not lift this gate by itself)');
});

test('an entry with a leading = names a whole check, so an aggregate gate binds neither its shards nor its report job', () => {
  // Found while this change was in review: a repository's always-run E2E gate is `🎭 E2E`, and its matrix reports
  // `🎭 E2E Shard 1/6` … `6/6` and `🎭 E2E Report` beside it, every one of which holds `🎭 E2E` in its name. As a part,
  // the entry made the gate unrequirable: each shard became a required check, so a shard `conditionalChecks` allows to
  // skip failed the head and no entry could exempt it, and any one of the eight passing proved the head, the report job
  // included. The whole-name form names the gate alone.
  const shards = (state) => [1, 2, 3, 4, 5, 6].map((n) => row(`🎭 E2E Shard ${n}/6`, state));
  const base = [row('⬣ Lint + ʦ TypeCheck + ⚫️ Unit', 'SUCCESS'), row('🏗️ Build Next.js', 'SUCCESS')];
  const policy = { requiredChecks: ['=🎭 E2E'], conditionalChecks: ['⚫️ Test DB', '🎭 E2E Shard', '🎭 E2E Report'] };
  const green = [...base, row('🎭 E2E', 'SUCCESS'), ...shards('SUCCESS'), row('🎭 E2E Report', 'SUCCESS')];
  assert.deepEqual([verdict(green, policy), computeVerdict(green, policy).reason], ['ready', '10 pass']);
  // A shard the conditional list allows to skip is a skip, not a required check that failed.
  const skipped = [...base, row('🎭 E2E', 'SUCCESS'), ...shards('SKIPPED'), row('🎭 E2E Report', 'SKIPPED')];
  const held = computeVerdict(skipped, policy);
  assert.deepEqual([held.verdict, held.failing, held.skipped.length], ['ready', [], 7]);
  // Only the gate's own SUCCESS proves the head: neither a single shard nor the report job stands in for it.
  assert.equal(proves([row('🎭 E2E', 'SUCCESS')], ['=🎭 E2E']), true);
  for (const name of ['🎭 E2E Shard 1/6', '🎭 E2E Report']) {
    assert.equal(proves([row(name, 'SUCCESS')], ['=🎭 E2E']), false, name);
    assert.equal(verdict([row(name, 'SUCCESS')], policy, { draft: true }), 'unproven', `${name}: the gate has not reported`);
  }
  assert.equal(verdict([row('🎭 E2E', 'SUCCESS')], policy, { draft: true }), 'ready', 'the gate passed on the draft itself');
  // What the gate must still do, and what a part-of-the-name entry still does.
  assert.equal(verdict([...base, row('🎭 E2E', 'FAILURE'), ...shards('SUCCESS')], policy), 'failing', 'the gate itself failed');
  assert.equal(computeVerdict([...base, ...shards('SUCCESS')], policy).reason, '1 not terminal: =🎭 E2E (required, not reported yet)',
    'the entry is reported as written when no check of that name registered');
  assert.equal(verdict([...base, row('🎭 E2E', 'SUCCESS'), ...shards('SUCCESS').map((each, i) => (i === 2 ? row(each.name, 'IN_PROGRESS') : each))], policy),
    'pending', 'every row on the head is judged, required or not: a shard still running holds the verdict');
  assert.equal(verdict([row('e2e shard 1', 'SUCCESS'), row('e2e shard 2', 'SUCCESS')], { requiredChecks: ['e2e'] }), 'ready', 'a part of a name still covers a matrix');
  assert.equal(verdict([row('Vercel – acme (Preview)', 'CANCELLED'), row('unit', 'SUCCESS')], { ignoreCancelledChecks: ['Vercel'] }), 'ready', 'and still covers a forge`s own suffixes');
  assert.equal(verdict([row('=odd name', 'SUCCESS')], { requiredChecks: ['=odd name'] }), 'pending', 'a check whose own name starts with = is named by a part of it');
  assert.equal(verdict([row('=odd name', 'SUCCESS')], { requiredChecks: ['odd name'] }), 'ready');
});

test('a superseded run and a skipped matrix template row are left out: a draft-then-ready pull request reads ready', () => {
  // The incident: the run started while the pull request was a draft skipped the matrix job under its template name, and
  // the run after it was marked ready, on the same head, passed every expanded shard and the aggregator.
  const run = (id, name, state, extra = {}) => ({ name, state, workflow: 'E2E', event: 'pull_request', run: id, workflowId: 7, ...extra });
  const rows = [
    run(100, '🎭 E2E Shard ${{ matrix.shard }}', 'SKIPPED'),
    run(100, 'E2E gate', 'SKIPPED'),
    ...[1, 2, 3, 4, 5, 6].map((shard) => run(200, `🎭 E2E Shard ${shard}`, 'SUCCESS')),
    run(200, 'E2E gate', 'SUCCESS'),
    { name: 'Vercel', state: 'SUCCESS', workflow: null, event: null, run: null },
  ];
  const policy = { conditionalChecks: ['Test DB'] };
  assert.deepEqual(computeVerdict(rows, policy), { verdict: 'ready', reason: '8 pass', failing: [], pending: [], skipped: [], unexpected_skips: [], draft_skips: [] });
  assert.deepEqual(currentRows(rows).map((row) => row.name), [...[1, 2, 3, 4, 5, 6].map((shard) => `🎭 E2E Shard ${shard}`), 'E2E gate', 'Vercel']);
  // Without the newer run, the template row is still dropped, and the old run's own skip is still named.
  assert.equal(computeVerdict(rows.slice(0, 2), policy).reason, 'unexpected skip: E2E gate');
  // Two workflow files may share a display name: only the same file's newer run supersedes a row, whatever its state.
  const security = { workflow: 'CI', workflowId: 1 };
  const lint = { workflow: 'CI', workflowId: 2 };
  assert.equal(computeVerdict([run(100, 'security', 'FAILURE', security), run(200, 'lint', 'SUCCESS', lint)]).verdict, 'failing');
  assert.equal(computeVerdict([run(100, 'security', 'SKIPPED', security), run(200, 'lint', 'SUCCESS', lint)], { conditionalChecks: ['docs'] }).reason,
    'unexpected skip: security', 'another file`s skip is still unexpected');
  assert.equal(computeVerdict([run(100, 'security', 'FAILURE', security), run(200, 'security', 'SUCCESS', security)]).verdict, 'ready', 'a rerun of the same file replaces its failure');
  // After review round 5: workflow ids are per installation, so the same id on two hosts is two workflows.
  const ghe = { workflow: 'CI', workflowId: 1, host: 'ghe.example', repo: 'acme/notes' };
  const dotcom = { workflow: 'CI', workflowId: 1, host: 'github.com', repo: 'acme/notes' };
  assert.equal(computeVerdict([run(100, 'security', 'FAILURE', ghe), run(200, 'security', 'SUCCESS', dotcom)]).verdict, 'failing');
  // A run whose workflow file the forge could not read is never taken for superseded.
  assert.equal(computeVerdict([run(100, 'security', 'FAILURE', { workflowId: null }), run(200, 'security', 'SUCCESS', { workflowId: null })]).verdict, 'failing');
  // Another event's run of the same workflow is no supersession, and a failure under a template name still fails.
  assert.deepEqual(currentRows([run(100, 'lint', 'SUCCESS', { event: 'push' }), run(200, 'lint', 'SUCCESS')]).length, 2);
  assert.equal(computeVerdict([run(300, 'Shard ${{ matrix.shard }}', 'FAILURE')]).verdict, 'failing');
  assert.equal(computeVerdict([{ name: 'plain', state: 'SUCCESS' }]).verdict, 'ready', 'a row without run fields reads as before');
});

test('two workflows of one head are judged side by side: a green one-job sibling clears no row of an incomplete matrix', () => {
  // The incident, twice in one session: the infrastructure cancelled one shard of the matrix workflow, so every
  // `Check (Node N)` aggregator reported FAILURE while the one-job title workflow reported success for the same commit.
  // Read through `gh run list` by hand that looks like a duplicate run having cancelled the other and the green run
  // being the real one; the green run is a different, smaller workflow. Both heads cleared on `gh run rerun --failed`
  // with all 24 matrix jobs green, so the cause was infrastructure, not the code. Nothing here groups by head:
  // supersession is per workflow file and event (currentRows), so this pins the shape that would have been misread
  // rather than adding a rule of its own.
  const nodes = [22, 24, 26];
  const shards = [1, 2, 3, 4, 5, 6];
  const ci = (name, state) => ({ name, state, workflow: 'CI', event: 'pull_request', run: 500, workflowId: 11 });
  const sibling = { name: 'Conventional Commit title', state: 'SUCCESS', workflow: 'PR title', event: 'pull_request', run: 501, workflowId: 12 };
  const rows = [
    ...nodes.flatMap((node) => shards.map((shard) => ci(`Tests (Node ${node}, ${shard}/6)`, node === 24 && shard === 3 ? 'CANCELLED' : 'SUCCESS'))),
    ...nodes.map((node) => ci(`Static checks (Node ${node})`, 'SUCCESS')),
    ...nodes.map((node) => ci(`Check (Node ${node})`, 'FAILURE')),
    sibling,
  ];
  const policy = { requiredChecks: [...nodes.map((node) => `Check (Node ${node})`), ...nodes.flatMap((node) => shards.map((shard) => `Tests (Node ${node}, ${shard}/6)`)), 'Conventional Commit title'] };
  const result = computeVerdict(rows, policy, { draft: false });
  assert.equal(result.verdict, 'failing');
  assert.deepEqual(result.failing, ['Tests (Node 24, 3/6)=CANCELLED (required)', 'Check (Node 22)=FAILURE', 'Check (Node 24)=FAILURE', 'Check (Node 26)=FAILURE']);
  // The sibling's newer run supersedes no row of the other workflow: every row the matrix reported is still judged.
  for (const name of [...nodes.map((node) => `Check (Node ${node})`), 'Tests (Node 24, 3/6)']) {
    assert.ok(currentRows(rows).some((kept) => kept.name === name), `${name} still speaks for the head`);
  }
  assert.equal(currentRows(rows).length, rows.length);
  // And what the green sibling proves on its own, which is why it may not stand in for the matrix: nothing of it.
  assert.equal(computeVerdict([sibling], policy, { draft: false }).verdict, 'pending');
  assert.equal(proves([sibling], policy.requiredChecks), false);
  // What a head-grouped verdict would make of this head, which is why the rule is per workflow file: it keeps the
  // sibling alone, and what that then reads depends on the policy. Under the incident's own, this repository's, which
  // names every matrix row, those rows read as required checks that never reported, so the failure is lost to
  // `pending`. Under a policy whose required checks the sibling satisfies - one naming the one-job workflow alone, as
  // a project with no matrix in its list has - it reads `ready`, a green head nothing tested. The incident was the
  // first; the second is what the same grouping costs a project of the second kind. The verdict gives neither.
  const siblingOnly = { requiredChecks: ['Conventional Commit title'] };
  assert.equal(computeVerdict([sibling], policy, { draft: false }).verdict, 'pending', 'the incident policy: the failure is lost, not turned green');
  assert.equal(computeVerdict([sibling], siblingOnly, { draft: false }).verdict, 'ready', 'a one-job policy: the same loss reads green');
  assert.equal(computeVerdict(rows, siblingOnly, { draft: false }).verdict, 'failing', 'whatever the policy names, the shard and the aggregators decide');
  // The cancelled shard decides on its own too, without the aggregators, and no routine-cancel entry exempts it:
  // `ignoreCancelledChecks` never covers a check that must pass, whatever its name matches.
  const withoutAggregators = rows.filter((each) => !each.name.startsWith('Check (Node'));
  assert.equal(computeVerdict(withoutAggregators, { ...policy, ignoreCancelledChecks: ['Tests (Node'] }, { draft: false }).reason, 'Tests (Node 24, 3/6)=CANCELLED (required)');
});

test('parseCliArgs reads a number, #number, -R, and --json, and reports anything else', () => {
  assert.deepEqual(parseCliArgs(['#12', '-R', 'acme/notes', '--json']),
    { repo: 'acme/notes', asJson: true, prNumber: '12', unknown: undefined, usage: null, head: null, wait: false, timeoutSec: 840, intervalSec: 30 });
  assert.equal(parseCliArgs(['--watch']).unknown, '--watch');
  for (const args of [['12', '-R'], ['12', '-R', '--json'], ['12', '--repo', '-x'], ['12', '--repo=']]) {
    assert.match(parseCliArgs(args).usage ?? '', /needs owner\/repo/, args.join(' '));
  }
});

// A forge facade whose `checks` answers with `rows`, or runs `rows` when it is a function.
const forgeWith = (rows) => ({
  checks: (...given) => (typeof rows === 'function' ? rows(...given) : rows),
  // Every call reads the head, the number, and the draft state before the rows: these cases are about the rows, so this
  // read always succeeds.
  change: () => ({ number: 7, headRefOid: 'a'.repeat(40), isDraft: false }),
});
const identity = (value) => ({ host: 'github.com', path: value });

test('runChecks exits by verdict, reads the rows of a pending check, and exits 3 on errors', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['e2e'] } };
  assert.equal(await runChecks(['7'], config, forgeWith([row('e2e', 'SUCCESS')])), 0);
  assert.equal(await runChecks([], config, forgeWith([row('e2e', 'FAILURE')])), 1);
  // The facade reads the rows gh prints while it exits 8 for a pending check (test/forge-github.test.mjs).
  assert.equal(await runChecks([], config, forgeWith([row('e2e', 'PENDING')])), 2);
  assert.equal(await runChecks([], config, forgeWith([])), 3);
  assert.equal(await runChecks(['-R', 'acme/notes'], config, forgeWith([])), 3);
  assert.equal(await runChecks([], config, forgeWith(() => { throw new Error('gh: not found'); })), 3);
  assert.deepEqual(lines.slice(0, 3), ['ready: 1 pass (#7 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)', 'failing: e2e=FAILURE (#7 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)', 'pending: 1 not terminal: e2e (#7 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)']);
  assert.equal(lines.at(-1), 'error: could not read the checks with gh (gh: not found)');
});

test('the draft state comes from the head read, costs no call of its own, and a read without it is no verdict', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['E2E'] } };
  const views = [];
  const forge = (rows, isDraft) => ({
    checks: () => rows,
    change: (...given) => {
      views.push(given);
      if (isDraft instanceof Error) throw isDraft;
      return { number: 7, headRefOid: 'a'.repeat(40), ...(isDraft === undefined ? {} : { isDraft }) };
    },
  });
  const skipped = [row('E2E', 'SKIPPED')];
  // A draft whose required check is one of the jobs it holds back: unproven, the ready step's cue, not a pass.
  assert.equal(await runChecks(['7', '-R', 'acme/notes'], config, forge(skipped, true), () => [identity('acme/notes')]), 4);
  assert.deepEqual(views, [['7', 'number,headRefOid,isDraft,state', { repo: 'acme/notes' }]], 'one read gives the head, the number, and the draft state');
  assert.equal(lines.at(-1), 'unproven: 0 pass, and none proves this draft; not run on the draft, judged once it is marked ready: E2E; '
    + 'no check that must pass has passed here (E2E); mark it ready for the checks a draft holds back to run, then judge them again '
    + '(#7 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) — still a draft: config.json github.reviewLoop is "auto", so this pull '
    + 'request owes a pr-review-loop run before the ready step github.markReady names; checks alone end nothing.');
  assert.equal(await runChecks(['7'], config, forge(skipped, false)), 1, 'a ready pull request');
  assert.equal(await runChecks(['7'], config, forge(skipped, new Error('gh: HTTP 502'))), 3, 'an unreadable view is no verdict');
  assert.equal(lines.at(-1), 'error: the head could not be read (gh: HTTP 502)');
  assert.equal(await runChecks(['7'], config, forge(skipped, undefined)), 3, 'a view with no draft state is no verdict');
  assert.equal(lines.at(-1), 'error: the head could not be read (gh gave no draft state)');
  views.length = 0;
  assert.equal(await runChecks(['7'], config, forge([row('E2E', 'SUCCESS')], true)), 0, 'a draft its required check passed on');
  assert.deepEqual(views.map((call) => call[1]), ['number,headRefOid,isDraft,state', 'number,headRefOid,isDraft,state'], 'the ready verdict reads the head again, and nothing else');
});

test('a merged or closed pull request gets no verdict: its head is frozen, so the branch\'s pushes count for nothing', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const config = { github: { ...DEFAULTS.github } };
  let checksRead = false;
  const forge = (state) => ({
    checks: () => { checksRead = true; return [row('E2E', 'SUCCESS')]; },
    change: () => ({ number: 7, headRefOid: 'b'.repeat(40), isDraft: false, state }),
  });
  // A merged one's own commits reached the base; a closed one's did not, so its guidance carries them too.
  const next = {
    merged: 'carry commits made after it in a new pull request from the current base.',
    closed: 'reopen it, or carry every commit of its branch the base lacks, its own included, in a new pull request from the current base.',
  };
  // A closed one's head is frozen only while it stays closed: reopening it is a way on.
  const frozen = { merged: '', closed: ' while it stays closed' };
  for (const [state, word] of [['MERGED', 'merged'], ['CLOSED', 'closed']]) {
    assert.equal(await runChecks(['7'], config, forge(state)), 3, state);
    assert.equal(lines.at(-1), `error: pull request #7 is ${word}, and its head is frozen${frozen[word]} at bbbbbbbbb. `
      + `A push to its branch reaches neither it nor its base: ${next[word]}`);
  }
  assert.equal(checksRead, false, 'no check row of the frozen head is read');
  assert.equal(await runChecks(['7'], config, forge('OPEN')), 0, 'an open one is judged as before');
});

test('-R works only for a remote of this checkout, whose config.json holds the policy; another repository is an error', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['e2e'] } };
  const calls = [];
  const gh = forgeWith((...given) => (calls.push(given), [row('e2e', 'SUCCESS')]));
  const remotes = () => [identity('acme/notes'), identity('upstream-org/notes')];
  assert.equal(await runChecks(['7', '-R', 'Acme/Notes'], config, gh, remotes), 0);
  assert.equal(await runChecks(['7', '-R', 'github.com/upstream-org/notes'], config, gh, remotes), 0, 'a fork upstream is the same project');
  // The `-R` value goes to the forge as given; the pull request goes as the number the head read established, which is
  // what every read after that first one names, rather than as the text the argument carried.
  assert.deepEqual(calls.at(-1), [7, { repo: 'github.com/upstream-org/notes' }]);
  const before = calls.length;
  assert.equal(await runChecks(['7', '-R', 'other/app'], config, gh, remotes), 3);
  assert.equal(calls.length, before, 'gh is never asked about another repository');
  assert.equal(lines.at(-1), "error: other/app is not a remote of this checkout, and the check policy comes from this checkout's config.json: " +
    'run aidrian pr checks from a checkout of other/app');
  assert.equal(await runChecks(['7'], config, gh, () => []), 0, 'without -R, gh reads the current repository');
});

test('namesRemote reads -R values and remote URLs to one repository; checkoutRepos lists a checkout\'s remotes', async (t) => {
  for (const value of ['acme/notes', 'github.com/Acme/notes', 'https://github.com/acme/notes.git', 'git@github.com:acme/notes.git',
    'ssh://git@github.com/acme/notes/']) {
    assert.equal(namesRemote(value, [identity('acme/notes')]), true, value);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-pr-checks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir }).status, 0, args.join(' '));
  git('init', '-q');
  git('remote', 'add', 'origin', 'git@github.com:me/notes.git');
  git('remote', 'add', 'upstream', 'https://github.com/acme/notes');
  assert.deepEqual(checkoutRepos(dir).sort((a, b) => a.path.localeCompare(b.path)), [identity('acme/notes'), identity('me/notes')]);
  assert.deepEqual(checkoutRepos(tmpdir()), [], 'outside a checkout: no remotes, so any -R is refused');
});

test('-R compares the host and the whole path: a namespaced repository on another host is another repository', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-pr-checks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir }).status, 0, args.join(' '));
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://gitlab.com/a/sub/project.git');
  const remotes = checkoutRepos(dir);
  assert.deepEqual(remotes, [{ host: 'gitlab.com', path: 'a/sub/project' }]);
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['e2e'] } };
  const forge = forgeWith([row('e2e', 'SUCCESS')]);
  const checks = (repo) => runChecks(['7', '-R', repo], config, forge, () => remotes);
  assert.equal(await checks('gitlab.com/a/sub/project'), 0);
  assert.equal(await checks('https://GitLab.com/a/sub/project.git'), 0);
  assert.equal(await checks('other.host/b/sub/project'), 3, 'another host and another namespace: another repository');
  assert.equal(await checks('other.host/a/sub/project'), 3, 'the same path on another host: another repository');
  assert.equal(await checks('gitlab.com/b/sub/project'), 3, 'the same host, another namespace: another repository');
  assert.equal(namesRemote('gitlab.com/a/sub/project', [{ host: 'other.host', path: 'b/sub/project' }]), false);
  assert.equal(namesRemote('acme/notes', [{ host: 'ghe.acme.io', path: 'acme/notes' }]), true, 'a bare owner/repo names no host');
  assert.equal(namesRemote('github.com/acme/notes', [{ host: 'ghe.acme.io', path: 'acme/notes' }]), false, 'a named host must match');
  assert.match(lines.at(-1), /gitlab\.com\/b\/sub\/project is not a remote of this checkout/u);
});

test('-R still names a GitHub remote reached through an SSH alias, ssh.github.com, or a path on the disk, and never with spaces', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const config = { github: { ...DEFAULTS.github, requiredChecks: ['e2e'] } };
  const forge = forgeWith([row('e2e', 'SUCCESS')]);
  const checksAt = (remote) => (repo) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-pr-checks-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', remote]]) assert.equal(spawnSync('git', args, { cwd: dir }).status, 0, args.join(' '));
    const remotes = checkoutRepos(dir);
    return runChecks(['7', '-R', repo], config, forge, () => remotes);
  };
  // A host with no dot is a name from ~/.ssh/config: it hides the real host, so the path decides.
  const alias = checksAt('git@github-work:acme/notes.git');
  assert.equal(await alias('github.com/acme/notes'), 0, 'an SSH alias, -R with the host');
  assert.equal(await alias('acme/notes'), 0, 'an SSH alias, a bare -R');
  assert.equal(await alias('github.com/acme/other'), 3, 'an SSH alias, another path');
  const port443 = checksAt('ssh://git@ssh.github.com:443/acme/notes.git');
  assert.equal(await port443('github.com/acme/notes'), 0, 'ssh.github.com is github.com');
  assert.equal(await port443('ghe.acme.io/acme/notes'), 3, 'a dotted host that differs is still another repository');
  // A bare `acme/notes.git` is a folder git reads relative to the checkout, and a file: URL's host is no network host.
  for (const local of ['/srv/git/acme/notes.git', 'file:///srv/git/acme/notes.git', 'acme/notes.git', 'file://github.com/acme/notes']) {
    assert.deepEqual(remoteRepo(local), { host: null, path: 'acme/notes' }, local);
    assert.equal(await checksAt(local)('acme/notes'), 0, `${local}: its last two parts`);
    assert.equal(await checksAt(local)('github.com/acme/notes'), 0, `${local}: no host to compare`);
    assert.equal(await checksAt(local)('ghe.acme.io/acme/notes'), 0, `${local}: no host to compare, so no host refuses it`);
  }
  const plain = checksAt('git@github.com:acme/notes.git');
  for (const spaced of [' acme/notes', 'acme/notes ']) assert.equal(await plain(spaced), 3, JSON.stringify(spaced));
  assert.equal(await checksAt('https://gitlab.com/a/sub/project.git')('other.host/b/sub/project'), 3);
  // A backslash path is split on `/` and `:` alone, as the owner/repo key always read it: it names no owner/repo.
  assert.equal(await checksAt('C:\\repos\\acme\\notes.git')('acme/notes'), 3, 'a Windows backslash remote');
});

// #1202: the verdict was headless, so the only tie between a verdict and a commit was two shell reads in the skill's
// step 1, and #1201: the command could not wait, so the wait was a prose loop too. Both now live in the command.
const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);

// A forge facade whose `checks` answers with `rows`, and whose `change` answers the head read and the draft read.
// `head` may be an Error to throw, a value to give back, or a function called per read; `calls` collects every read.
const forgeHead = (rows, { head = HEAD, isDraft = false, calls = [] } = {}) => ({
  calls,
  checks: (...given) => (calls.push(['checks', ...given]), typeof rows === 'function' ? rows(...given) : rows),
  change: (ref, fields, options) => {
    calls.push([fields, ref, options]);
    const value = typeof head === 'function' ? head() : head;
    if (value instanceof Error) throw value;
    return { number: 7, headRefOid: value, isDraft: typeof isDraft === 'function' ? isDraft() : isDraft };
  },
});

const policy = () => ({ github: { ...DEFAULTS.github, requiredChecks: ['e2e'] } });
const capture = (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  t.mock.method(console, 'error', (line) => lines.push(line));
  return lines;
};

test('the verdict names the head it is about, in the printed line and in --json', async (t) => {
  const lines = capture(t);
  const forge = forgeHead([row('e2e', 'SUCCESS')]);
  assert.equal(await runChecks(['7'], policy(), forge), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`, 'the <verdict>: prefix stays, and the head follows the reason');
  assert.equal(await runChecks(['7', '--json'], policy(), forgeHead([row('e2e', 'SUCCESS')])), 0);
  const json = JSON.parse(lines.at(-1));
  assert.deepEqual([json.verdict, json.head, json.number], ['ready', HEAD, 7]);
  // The head is read before the rows, so no verdict is computed for a pull request whose head could not be read, and
  // again after them for a ready verdict, which is the one a merge would act on.
  assert.deepEqual(forge.calls.map((call) => call[0]), ['number,headRefOid,isDraft,state', 'checks', 'number,headRefOid,isDraft,state']);
});

test('a head read that fails refuses with the failed read, and never prints a verdict', async (t) => {
  const lines = capture(t);
  const rows = [row('e2e', 'SUCCESS')];
  for (const [head, why] of [
    [new Error('gh: HTTP 401: Bad credentials'), 'gh: HTTP 401: Bad credentials'],
    ['', 'gh gave no 40-character commit SHA'],
    [null, 'gh gave no 40-character commit SHA'],
    ['abc', 'gh gave no 40-character commit SHA'],
  ]) {
    const forge = forgeHead(rows, { head });
    assert.equal(await runChecks(['7'], policy(), forge), 3, why);
    assert.equal(lines.at(-1), `error: the head could not be read (${why})`);
    assert.deepEqual(forge.calls.map((call) => call[0]), ['number,headRefOid,isDraft,state'], 'the checks are never read');
  }
  // A pull request gh answers for with no number is as unestablished as one with no head.
  const noNumber = { checks: () => rows, change: () => ({ headRefOid: HEAD }) };
  assert.equal(await runChecks(['7'], policy(), noNumber), 3);
  assert.equal(lines.at(-1), 'error: the head could not be read (gh gave no pull request number)');
});

test('a head that moved while the checks were read is a refusal of its own, told apart from an unreadable head', async (t) => {
  const lines = capture(t);
  const rows = [row('e2e', 'SUCCESS')];
  const heads = [HEAD, MOVED];
  assert.equal(await runChecks(['7'], policy(), forgeHead(rows, { head: () => heads.shift() ?? MOVED })), 3);
  assert.equal(lines.at(-1), `error: the head moved while the checks were read (${HEAD} → ${MOVED})`);
  // The second read runs only when the verdict would be ready: a failing or pending verdict ends no merge.
  const failing = forgeHead([row('e2e', 'FAILURE')]);
  assert.equal(await runChecks(['7'], policy(), failing), 1);
  assert.deepEqual(failing.calls.map((call) => call[0]), ['number,headRefOid,isDraft,state', 'checks']);
  const second = forgeHead(rows, { head: () => (second.calls.length > 1 ? new Error('gh: HTTP 403: rate limit') : HEAD) });
  assert.equal(await runChecks(['7'], policy(), second), 3);
  assert.equal(lines.at(-1), 'error: the head could not be read (gh: HTTP 403: rate limit)', 'the failed read is named, not a moving branch');
});

// The head is read before the rows, so the rows never reach a verdict while that read failed. Crossing every failure
// with the rows of each verdict holds that order for all three, not for the ready one alone: a head read moved after
// the rows would still refuse a ready verdict, by the second read, and report a failing or a pending one for a head
// nothing established.
test('no row set reports a verdict while the head read failed, whatever it would have said', async (t) => {
  const lines = capture(t);
  const failures = [
    [new Error('gh: HTTP 401: Bad credentials'), 'gh: HTTP 401: Bad credentials'],
    ['', 'gh gave no 40-character commit SHA'],
    [null, 'gh gave no 40-character commit SHA'],
  ];
  for (const [would, rows] of [['ready', [row('e2e', 'SUCCESS')]], ['failing', [row('e2e', 'FAILURE')]], ['pending', [row('e2e', 'PENDING')]]]) {
    for (const [head, why] of failures) {
      const forge = forgeHead(rows, { head });
      // --wait too: no amount of polling turns a head nothing established into one.
      const code = await runChecks(['7', '--wait', '--interval-sec', '1'], policy(), forge, () => [], { sleep: async () => {}, now: () => 0 });
      assert.equal(code, 3, `${would}: ${why}`);
      assert.equal(lines.at(-1), `error: the head could not be read (${why})`);
      assert.deepEqual(forge.calls.map((call) => call[0]), ['number,headRefOid,isDraft,state'], `the ${would} rows are never read`);
    }
  }
  // With a head that reads, the second read still runs only for a ready verdict: a pending verdict ends no merge either.
  const pending = forgeHead([row('e2e', 'PENDING')]);
  assert.equal(await runChecks(['7'], policy(), pending), 2);
  assert.deepEqual(pending.calls.map((call) => call[0]), ['number,headRefOid,isDraft,state', 'checks']);
});

test('--head is checked for its shape at the argument, before any forge call, and pins the verdict to that head', async (t) => {
  const lines = capture(t);
  for (const given of ['', 'abc', `${HEAD}x`, 'g'.repeat(40), '-R']) {
    const forge = forgeHead([row('e2e', 'SUCCESS')]);
    assert.equal(await runChecks(['7', '--head', given], policy(), forge), 3, JSON.stringify(given));
    assert.equal(lines.at(-1), 'error: --head needs a 40-character commit SHA');
    assert.deepEqual(forge.calls, [], 'nothing is asked of the forge for a head of the wrong shape');
  }
  assert.equal(await runChecks(['7', `--head=${HEAD.toUpperCase()}`], policy(), forgeHead([row('e2e', 'SUCCESS')])), 0);
  assert.match(lines.at(-1), new RegExp(`head ${HEAD}\\)$`, 'u'), 'a SHA is compared in lower case');
  assert.equal(await runChecks(['7', '--head', MOVED], policy(), forgeHead([row('e2e', 'SUCCESS')])), 3);
  assert.equal(lines.at(-1), `error: the head moved while the checks were read (${MOVED} → ${HEAD})`);
});

test('--wait polls while the checks are pending, and reports the pending verdict at the timeout', async (t) => {
  const lines = capture(t);
  const states = ['PENDING', 'PENDING', 'SUCCESS'];
  const slept = [];
  const forge = forgeHead(() => [row('e2e', states.shift() ?? 'SUCCESS')]);
  const seams = { sleep: async (ms) => slept.push(ms), now: () => 0 };
  assert.equal(await runChecks(['7', '--wait', '--interval-sec', '30'], policy(), forge, () => [], seams), 0);
  assert.deepEqual(slept, [30_000, 30_000]);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`);
  // Without --wait the command still reads once.
  assert.equal(await runChecks(['7'], policy(), forgeHead([row('e2e', 'PENDING')])), 2);
  assert.equal(lines.at(-1), `pending: 1 not terminal: e2e (#7 head ${HEAD})`);
  // At the timeout the pending verdict is the answer, with its head: the caller runs the command again.
  let clock = 0;
  const timed = { sleep: async (ms) => (clock += ms, slept.push(ms)), now: () => clock };
  assert.equal(await runChecks(['7', '--wait', '--timeout-sec', '45', '--interval-sec', '30'], policy(), forgeHead([row('e2e', 'PENDING')]), () => [], timed), 2);
  assert.equal(lines.at(-1), `pending: 1 not terminal: e2e (#7 head ${HEAD})`);
  for (const args of [['7', '--timeout-sec', '0'], ['7', '--interval-sec', 'soon'], ['7', '--timeout-sec']]) {
    assert.equal(await runChecks(args, policy(), forgeHead([])), 3, args.join(' '));
    assert.match(lines.at(-1), /needs a number of seconds above 0/u);
  }
});

test('with no number given, the first read resolves the branch and every read after it names the pull request it gave', async (t) => {
  // Found in review: the checks read and both head re-reads still asked for the branch, which a reverted follow-up
  // reader showed no case held. A branch may come to name another pull request between two reads, and two of them may
  // share a head while their bases differ, so a later read of the branch could answer about the other one with every
  // check of identity here still passing. Only the first read resolves it; the number it gives names the rest.
  const lines = capture(t);
  const states = ['PENDING', 'SUCCESS'];
  const calls = [];
  const forge = forgeHead(() => [row('e2e', states.shift() ?? 'SUCCESS')], { calls });
  const seams = { sleep: async () => {}, now: () => 0 };
  assert.equal(await runChecks(['--wait', '--interval-sec', '30'], policy(), forge, () => [], seams), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`);
  // In order: the head, the rows, the poll's head, its rows, and the head the ready verdict is checked against again.
  const head = 'number,headRefOid,isDraft,state';
  assert.deepEqual(calls.map(([what, ref]) => [what, ref]),
    [[head, undefined], ['checks', 7], [head, 7], ['checks', 7], [head, 7]]);
});

const OWED = 'still a draft: config.json github.reviewLoop is "auto", so this pull request owes a pr-review-loop run '
  + 'before the ready step github.markReady names; checks alone end nothing.';
const loop = (reviewLoop) => ({ github: { ...DEFAULTS.github, requiredChecks: ['e2e'], reviewLoop } });

test('a draft with nothing left to wait for is told what it still owes under github.reviewLoop "auto", and the exit is unchanged', async (t) => {
  // The incident: six drafts were opened with a bare `gh pr create --draft`, pushed green, and sat unreviewed, because
  // the Stop hook's review-loop check derives a draft from a transcript and two of the three hosts read none
  // (docs/hooks.md#review-loop-check). This command is what every host runs the same way, and a draft whose checks have
  // nothing left to report is the state such a draft sits in, so it is where the obligation is named.
  const lines = capture(t);
  const green = [row('e2e', 'SUCCESS')];

  assert.equal(await runChecks(['7'], loop('auto'), forgeHead(green, { isDraft: true })), 0, 'the obligation is no refusal');
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD}) — ${OWED}`);
  assert.equal(await runChecks(['7', '--json'], loop('auto'), forgeHead(green, { isDraft: true })), 0);
  assert.deepEqual(JSON.parse(lines.at(-1)).review_loop_owed, OWED, '--json carries the same sentence');
  assert.equal(JSON.parse(lines.at(-1)).draft, true, 'the state the verdict was computed with');
  // An unproven draft is asked for the review before the ready step its own reason names, never after it.
  assert.equal(await runChecks(['7'], loop('auto'), forgeHead([row('e2e', 'SKIPPED')], { isDraft: true })), 4);
  assert.equal(lines.at(-1), 'unproven: 0 pass, and none proves this draft; not run on the draft, judged once it is marked ready: e2e; '
    + 'no check that must pass has passed here (e2e); mark it ready for the checks a draft holds back to run, then judge them again '
    + `(#7 head ${HEAD}) — ${OWED}`);

  // Nothing is owed off the draft, where the loop is off, or while the checks still have something to say.
  assert.equal(await runChecks(['7'], loop('auto'), forgeHead(green)), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`, 'a pull request that is no draft');
  assert.equal(await runChecks(['7'], loop('ask'), forgeHead(green, { isDraft: true })), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`, 'github.reviewLoop "ask"');
  assert.equal(await runChecks(['7'], loop('auto'), forgeHead([row('e2e', 'FAILURE')], { isDraft: true })), 1);
  assert.doesNotMatch(lines.at(-1), /still a draft:/u, 'a failing draft owes a fix first');
  assert.equal(await runChecks(['7'], loop('auto'), forgeHead([row('e2e', 'PENDING')], { isDraft: true })), 2);
  assert.doesNotMatch(lines.at(-1), /still a draft:/u, 'a pending draft is not done being judged');
});

test('under --wait the draft state reported is the one the verdict was judged with, at the last poll', async (t) => {
  // A pull request can be marked ready, or sent back to draft, while the checks are pending, and its head does not
  // move: the verdict already reads the state again at each poll, so the line and `--json` must read the same one.
  const lines = capture(t);
  const seams = { sleep: async () => {}, now: () => 0 };
  const polls = (states, drafts) => forgeHead(() => [row('e2e', states.shift() ?? 'SUCCESS')], { isDraft: () => drafts.shift() ?? false });

  // Marked ready during the wait: the verdict is of a pull request that is no draft, so nothing is owed.
  assert.equal(await runChecks(['7', '--wait'], loop('auto'), polls(['PENDING', 'SUCCESS'], [true, false, false]), () => [], seams), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD})`, 'the first read saw a draft; the verdict did not');
  assert.equal(await runChecks(['7', '--wait', '--json'], loop('auto'), polls(['PENDING', 'SUCCESS'], [true, false, false]), () => [], seams), 0);
  assert.equal(JSON.parse(lines.at(-1)).draft, false);

  // Sent back to draft during the wait: the verdict is of a draft, so the obligation is named.
  assert.equal(await runChecks(['7', '--wait'], loop('auto'), polls(['PENDING', 'SUCCESS'], [false, true, true]), () => [], seams), 0);
  assert.equal(lines.at(-1), `ready: 1 pass (#7 head ${HEAD}) — ${OWED}`);
  assert.equal(await runChecks(['7', '--wait', '--json'], loop('auto'), polls(['PENDING', 'SUCCESS'], [false, true, true]), () => [], seams), 0);
  assert.equal(JSON.parse(lines.at(-1)).draft, true);
});

test('a pull request given as a URL or owner/repo#n is refused as data, with what the command takes instead', async (t) => {
  const lines = capture(t);
  for (const given of ['https://github.com/acme/notes/pull/7?x=1&y=2', 'acme/notes#7', 'https://github.com/acme/notes/pull/7']) {
    const forge = forgeHead([row('e2e', 'SUCCESS')]);
    assert.equal(await runChecks([given], policy(), forge), 3, given);
    assert.equal(lines.at(-1), 'error: the pull request must be a number here: pass its number, and -R <owner>/<repo> for another checkout');
    assert.deepEqual(forge.calls, [], 'a reference of another shape never reaches gh');
  }
});
