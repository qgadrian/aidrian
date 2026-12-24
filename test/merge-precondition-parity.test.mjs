// An unattended merge has two authorities, and they are independent on purpose: the CLI verdict
// (lib/pr-auto-merge.mjs, `aidrian pr auto-merge`) says whether a session may merge, and the hook rule
// (lib/rules/github/merge-review.mjs) decides whether the `gh pr merge` call executes at all, so the hook can deny
// without trusting the CLI. A session that skips the CLI meets the hook alone, which makes the hook the last authority
// in the fail-closed path: a precondition the CLI holds and the hook does not is one a model walks around by not asking.
//
// This test enumerates the preconditions and fails when one is present in one path and absent in the other. The evidence
// is what each decision actually calls — the entry functions below and the local functions they reach, through
// test/merge-precondition-reach.mjs — never the module's whole text and never a function's own declaration. The first
// version matched `name(` anywhere in the file, so removing the gate's `pathsProblem` call while leaving its declaration
// in place left every assertion green (review finding b6abe666); the declaration case is asserted here now.
//
// Three rules keep it honest as the code moves:
//   - an asymmetry must sit in GAPS with its reason, the side it is missing from, what closing it looks like, and the
//     slice of 587-full-auto-mode-implementation.md that owns closing it. GAPS only shrinks: once the missing side
//     gains that call, the entry is stale and this fails until it is removed.
//   - every gate-shaped predicate one decision calls and the other does not must be placed in a row or in IGNORED with
//     why it is no precondition of a merge. Product feedback escaped the first version this way: the CLI calls
//     feedbackOwed and the hook feedbackHold, and removing the hook's call left every assertion green (finding 0def5ef3).
//   - every inline condition in INLINE — a precondition written as a comparison rather than a call, such as the host
//     capability — must be placed in a row too.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { decisionOf, importsOf } from './merge-precondition-reach.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const CLI = 'lib/pr-auto-merge.mjs';
const HOOK = 'lib/rules/github/merge-review.mjs';
// Where each authority's decision starts. The CLI's command wrapper is part of its decision, since it is what merges;
// the hook's two entry points are the Bash rule and the MCP tool rule.
const CLI_ENTRIES = ['gateVerdict', 'runAutoMerge', 'runAutoMergeCommand'];
const HOOK_ENTRIES = ['check', 'checkMcp'];

const read = (file) => readFileSync(path.join(PLUGIN, file), 'utf8');

// One authority: every call its decision makes, the source of the bodies that make them, and what the module imports.
function authority(file, entries) {
  const source = read(file);
  const calls = new Set();
  let text = '';
  for (const entry of entries) {
    const decision = decisionOf(source, entry);
    for (const call of decision.calls) calls.add(call);
    text += `\n${decision.text}`;
  }
  return { calls, text, imports: importsOf(source) };
}

// Whether `side` satisfies `want`: a bare name is a call its decision makes, a regular expression is a shape in the
// source of those bodies, and `{ call, unguarded }` is a call on a line that the named guard does not gate, for a
// precondition one side holds only on one route.
function holds(side, want) {
  if (typeof want === 'string') return side.calls.has(want);
  if (want instanceof RegExp) return want.test(side.text);
  const lines = side.text.split('\n').filter((line) => new RegExp(String.raw`\b${want.call}\s*\(`, 'u').test(line));
  return lines.length > 0 && lines.some((line) => !new RegExp(String.raw`\b${want.unguarded}\b`, 'u').test(line));
}

// The preconditions of an unattended merge. Every name a side lists must hold, so one call going missing is an
// asymmetry rather than a spelling difference its siblings cover. An empty side is an asymmetry and must be in GAPS.
const PRECONDITIONS = [
  { id: 'team-allows', what: 'both branches allow auto-merge', cli: ['refusingBranches'], hook: ['refusingBranches'] },
  { id: 'machine-opted-in', what: 'this machine opted in, and a committed team default is not its consent', cli: ['resolveAutoMerge', 'mergeSwitch'], hook: ['resolveAutoMerge', 'mergeSwitch'] },
  { id: 'required-checks-named', what: 'the default branch names github.requiredChecks', cli: [/requiredChecks\.length/u], hook: [/requiredChecks\.length/u] },
  { id: 'check-lists-equal', what: 'the working copy\'s three check lists are the default branch\'s, since aidrian pr checks reads the working copy', cli: ['checksProblems'], hook: [] },
  { id: 'state-dir-equal', what: 'the working copy\'s state.dir is the default branch\'s, since the review record is read from it', cli: ['stateDirProblem'], hook: [] },
  { id: 'checks-rows-judged', what: 'the check rows of the pinned head are read and judged inside the decision', cli: [], hook: ['computeVerdict'] },
  { id: 'guarded-paths', what: 'no changed file instructs an AI session or runs in CI, past the lifts', cli: ['pathsProblem', 'isGuardedPath'], hook: ['pathsProblem', 'includesGuardedPaths', 'includesPolicyFiles'] },
  { id: 'head-policy', what: 'the head commits no ceiling key of its own and is not behind its base', cli: ['headPolicyProblem'], hook: ['headPolicyProblem'] },
  { id: 'author-is-viewer', what: 'the pull request is the gh user\'s own', cli: [/author\.toLowerCase\(\) !== user\.toLowerCase\(\)/u], hook: [/author\.toLowerCase\(\) !== trail\.viewer\.toLowerCase\(\)/u] },
  { id: 'outsider-conversation', what: 'every issue comment and review author is a member of the repository or the reviewer bot', cli: ['isTrustedCommenter'], hook: ['isTrustedCommenter'] },
  { id: 'outsider-inline', what: 'every inline review comment is by a member too, so a reply in an existing thread is seen', cli: [/reviewComments/u], hook: [] },
  { id: 'no-changes-requested', what: 'nobody\'s latest review requests changes', cli: ['changesRequested'], hook: ['changesRequested'] },
  { id: 'review-record-cross-project', what: 'a merge from another project rests on this machine\'s review record', cli: ['reviewProblem'], hook: ['routeReviewProblem'] },
  { id: 'review-record-same-project', what: 'a merge in this project rests on this machine\'s review record too', cli: [{ call: 'reviewProblem', unguarded: 'from' }], hook: [{ call: 'routeReviewProblem', unguarded: 'from' }] },
  { id: 'body-acceptance', what: 'no finding a residual line of the body accepted still holds the merge for the Human', cli: ['bodyProblems', 'acceptanceProblem'], hook: [] },
  { id: 'unattended-mark', what: 'whether a Human attends is read from the mark, never inferred', cli: ['holdOf'], hook: ['heldMark'] },
  { id: 'merge-trust', what: 'the base has not moved, no merge queue entry, and the review bot passed this head', cli: ['baseMovedProblem', 'mergeQueueProblem', 'botProblem', 'trustVerdict'], hook: ['baseProblem', 'mergeQueueProblem', 'trustProblem'] },
  { id: 'human-signoff', what: 'no sign-off the Human owes on this head', cli: ['signoffVerdict'], hook: ['readHumanSignoffs'] },
  { id: 'closing-words', what: 'the merge closes no issue other than the run\'s own', cli: ['closingTextsProblems', 'forgeClosingProblems'], hook: ['closingTextsProblem', 'forgeClosingProblem'] },
  { id: 'product-feedback', what: 'no product feedback is owed on the head', cli: ['feedbackOwed'], hook: ['feedbackHold'] },
  { id: 'from-projects', what: 'a merge from another project is listed by both branches', cli: ['fromProjectsProblems'], hook: ['fromProjectsProblem'] },
  { id: 'policy-link', what: 'the pinned policy link of a cross-project merge', cli: ['policyLinkProblem'], hook: ['policyLinkProblem'] },
  { id: 'host-merge-guard', what: 'the session\'s host delivers the merge guard at all', cli: [/capabilities\?\.mergeGuard/u], hook: [] },
  { id: 'record-readable', what: 'a review record the process cannot read denies rather than reading as none', cli: ['scopedReview'], hook: ['recordProblem'] },
];

// The asymmetries this repository holds today, each with why it stands, what closing it looks like on the missing side,
// and the slice that owns closing it. A line goes when its reason does.
const GAPS = {
  'check-lists-equal': {
    side: 'hook', closedBy: 'checksProblems', slice: 'S5b',
    why: 'the hook judges the forge\'s rows with the default branch\'s policy and never compares the working copy\'s three check lists against it, so a checkout whose lists were relaxed meets the weaker authority by calling gh pr merge directly',
  },
  'state-dir-equal': {
    side: 'hook', closedBy: 'stateDirProblem', slice: 'S5b',
    why: 'the hook reaches the review record through its own reads and does not compare the working copy\'s state.dir with the default branch\'s, so a branch that points the record elsewhere is refused by the CLI alone',
  },
  'checks-rows-judged': {
    side: 'cli', closedBy: 'computeVerdict', slice: 'S5b',
    why: 'gateVerdict never reads a check row: it can answer effective while CI is pending or failing, because the skill runs `aidrian pr checks` as a separate command and the row judgement lives there. The hook judges the pinned head itself. Recorded as the difference it is, rather than treating a skill\'s prose as part of the authority (review finding R1-3)',
  },
  'outsider-inline': {
    side: 'hook', closedBy: 'reviewComments', slice: 'S5b',
    why: 'the CLI reads conversation comments, reviews and inline review comments; the hook\'s trail gives conversation comments and review authors only, so an outsider\'s reply inside an existing inline thread leaves the hook green (review finding R1-5)',
  },
  'review-record-same-project': {
    side: 'hook', closedBy: 'routeReviewProblem', slice: 'S5b',
    why: 'the hook\'s only review-record call sits behind `from ?`, the cross-project route, so for a merge in this project an absent or unfinished local review record passes the hook and is refused by the CLI alone (review finding R1-4)',
  },
  'body-acceptance': {
    side: 'hook', closedBy: 'bodyProblems', slice: 'S5b',
    why: 'the hook weighs the body\'s residual lines only inside the cross-project route, so for a same-project merge an accepted finding that holds the merge for the Human is weighed by the CLI alone',
  },
  'host-merge-guard': {
    side: 'hook', closedBy: 'mergeGuard', slice: 'S14',
    why: 'the hook is the delivery path that capability names, so it cannot ask whether itself was delivered; the guard receipt is what makes that answerable, and until it lands a host that never ran the hook is caught by the CLI alone',
  },
};

// Gate-shaped predicates one decision calls and the other does not, that are no precondition of a merge. Each line says
// why, and the list only shrinks: a name here that both decisions call, or that neither calls, fails below.
const IGNORED = {
  planProblem: 'the review plan\'s own shape, read while judging a record the CLI already holds the hook to through recordProblem',
  noneNeededProblems: 'the none_needed route\'s file rules, inside the CLI\'s review-record judgement, which the hook reaches through routeReviewProblem',
  startLoadProblem: 'why the start hook\'s knowledge could not be read, a read the hook performs through startDocs instead',
  stepAcceptedHeld: 'a finding\'s acceptance on its reviewer\'s own axes, part of the body-acceptance row\'s judgement rather than a precondition of its own',
  trailAccepts: 'the body matcher the CLI passes into its record judgement, which the hook builds inline in routeReviewProblem',
  filedStands: 'the round-cap stand-in, which lifts a refusal rather than adding one',
  standProblem: 'a residual stand-in\'s own refusal, inside the lift the CLI alone offers',
  standInProblem: 'the same lift, for the stand-ins the CLI offers at the round cap',
  waivedReview: 'the unattended waiver, which lifts the review refusal rather than adding one',
  recourse: 'what the hook tells the session to run next: words, not a condition',
  guardFiled: 'the hook\'s wording for a filed round-cap finding, which the CLI expresses as a stand-in',
  guardResidual: 'the hook\'s wording for a filed residual',
  guardWaiver: 'the hook\'s wording for a judge\'s waiver',
  owedElsewhere: 'the hook\'s wording for a sign-off owed in another checkout, beside the readHumanSignoffs row',
  pendingOf: 'which review the hook names as pending, after the record refused',
  delegationFor: 'who a finding was delegated to, in the hook\'s wording',
  gateVerdict: 'the CLI authority\'s own entry point: the decision, not a condition inside it',
  unattendedProblem: 'the hook authority\'s own entry point for a session no Human attends',
  policyProblem: 'the hook\'s policy stage, which the rows below it name call by call',
  checksProblem: 'the one-line form of checksProblems, which the check-lists row names',
  bodyProblem: 'one sentence of bodyProblems, which the body-acceptance row names',
  stepProblems: 'the step acceptances inside the CLI\'s review-record judgement, which the review-record rows name',
  waiverProblems: 'the waivers inside that same judgement',
  outcomeProblems: 'the outcome sentences inside that same judgement',
  owedProblem: 'what the record says is owed, inside that same judgement',
  headEntryProblem: 'why the head\'s own config could not be read, inside the head-policy row\'s judgement',
  closingProblems: 'the CLI\'s wrapper over closingTextsProblems and forgeClosingProblems, which the closing-words row names',
  mergeClosesProblem: 'the hook\'s wrapper over the same two, which that row names',
  noVerdict: 'the CLI\'s wording when a judge left no verdict: words, not a condition',
  printVerdict: 'what the command prints',
};

// Preconditions written as a comparison rather than a call. Each must be placed in a row, so an inline condition cannot
// be added to one authority alone without this test noticing.
const INLINE = [/capabilities\?\.mergeGuard/u, /requiredChecks\.length/u, /author\.toLowerCase\(\)/u, /reviewComments/u];

// Whether a name is shaped like a gate condition of this repository: every precondition precedent is named this way.
const GATE_SHAPE = /(?:Problems?|Hold|Owed|Verdict|Held|Stands|Accepts)$/u;

const placedNames = () => new Set(PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook]).map((want) => (typeof want === 'string' ? want : want?.call)).filter(Boolean));
const placedShapes = () => PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook]).filter((want) => want instanceof RegExp);
const satisfiedBy = (entry, cli, hook) => ({
  cli: entry.cli.length > 0 && entry.cli.every((want) => holds(cli, want)),
  hook: entry.hook.length > 0 && entry.hook.every((want) => holds(hook, want)),
});

const sides = () => ({ cli: authority(CLI, CLI_ENTRIES), hook: authority(HOOK, HOOK_ENTRIES) });

test('every precondition of an unattended merge is consulted by both authorities, or recorded as a gap with its owner', () => {
  const { cli, hook } = sides();
  const asymmetric = [];
  for (const entry of PRECONDITIONS) {
    const found = satisfiedBy(entry, cli, hook);
    if (found.cli && found.hook) continue;
    const gap = GAPS[entry.id];
    if (!found.cli && !found.hook) {
      asymmetric.push(`${entry.id}: ${entry.what} — held by neither authority now, and a gap records only which side holds it`);
      continue;
    }
    const missing = found.cli ? 'hook' : 'cli';
    if (!gap || gap.side !== missing) asymmetric.push(`${entry.id}: ${entry.what} — held by the ${found.cli ? 'CLI' : 'hook'} alone`);
  }
  assert.deepEqual(asymmetric, [], 'state the precondition once and have both authorities read it (docs/hooks.md#merge-guard), or record the gap in GAPS with its reason and owning slice');
});

test('the gap list only shrinks: an asymmetry that no longer holds comes off it', () => {
  const { cli, hook } = sides();
  const stale = [];
  for (const [id, gap] of Object.entries(GAPS)) {
    const entry = PRECONDITIONS.find((each) => each.id === id);
    assert.ok(entry, `GAPS names ${id}, which is no precondition in the table`);
    assert.ok(typeof gap.why === 'string' && gap.why.length > 40, `${id}: a gap carries why it stands`);
    assert.match(gap.slice, /^S\d+[a-z]?$/u, `${id}: a gap names the slice that owns closing it`);
    assert.ok(gap.closedBy, `${id}: a gap says what closing it looks like`);
    const found = satisfiedBy(entry, cli, hook);
    const missing = gap.side === 'hook' ? hook : cli;
    // A side that lists satisfiers is judged by them; a side that lists nothing yet is judged by what closing it looks
    // like, since an empty list can never read as satisfied.
    const listed = gap.side === 'hook' ? entry.hook : entry.cli;
    const closed = listed.length > 0 ? found.cli && found.hook : holds(missing, gap.closedBy) || new RegExp(gap.closedBy, 'u').test(missing.text);
    if (closed) stale.push(id);
  }
  assert.deepEqual(stale, [], 'both authorities hold this precondition now: take its entry out of GAPS');
});

test('every gate-shaped predicate one decision calls and the other does not is placed in a row or in IGNORED', () => {
  const { cli, hook } = sides();
  const named = placedNames();
  // Imported or declared in the module itself: a precondition wired into one authority alone arrives either way, and
  // restricting this to imports let a locally declared one through.
  const oneSided = (side, other) => [...side.calls]
    .filter((name) => GATE_SHAPE.test(name) && !other.calls.has(name))
    .filter((name) => !named.has(name) && !Object.hasOwn(IGNORED, name));
  const unplaced = [...oneSided(cli, hook), ...oneSided(hook, cli)].sort();
  assert.deepEqual(unplaced, [], 'add a PRECONDITIONS entry naming what satisfies it on each authority, and wire the other authority too; or record in IGNORED why it is no precondition');
  // The ignore list only shrinks: a name both decisions call, or that neither calls any more, comes off it.
  const stale = Object.keys(IGNORED).filter((name) => (cli.calls.has(name) && hook.calls.has(name)) || (!cli.calls.has(name) && !hook.calls.has(name)));
  assert.deepEqual(stale, [], 'this name is no longer a one-sided gate-shaped call: take it off IGNORED');
  for (const why of Object.values(IGNORED)) assert.ok(why.length > 20, why);
});

test('every inline precondition is placed in a row, so a condition written as a comparison cannot be wired into one authority alone', () => {
  const { cli, hook } = sides();
  const shapes = placedShapes();
  const unplaced = INLINE.filter((inline) => !shapes.some((shape) => shape.source.includes(inline.source)));
  assert.deepEqual(unplaced.map((shape) => shape.source), [], 'place this inline condition in a PRECONDITIONS row');
  // Each inline shape still exists on at least one authority: a shape that matches nothing proves nothing.
  for (const inline of INLINE) assert.ok(inline.test(cli.text) || inline.test(hook.text), `${inline.source} matches neither decision any more`);
});

test('the evidence is a call the decision makes, not a declaration and not code it never reaches', () => {
  const { cli, hook } = sides();
  // The walk goes deep rather than stopping at the entry, and reaches each authority's own refusal helpers.
  assert.ok(cli.calls.has('checksProblems') && cli.calls.has('stateDirProblem'), 'the CLI walk reaches the checks helpers');
  assert.ok(hook.calls.has('policyProblem') && hook.calls.has('unattendedProblem'), 'the hook walk reaches its policy helpers');
  // A declaration is no call, and code the decision never reaches is no evidence.
  const synthetic = [
    'export function entry(a) { return helper(a); }',
    'export function helper(b) { return other(b); }',
    'const other = (c) => c + 1;',
    'export function unreached() { return pathsProblem(1); }',
    'export function* generated() { yield stateDirProblem(1); }',
  ].join('\n');
  const walked = decisionOf(synthetic, 'entry');
  assert.deepEqual([...walked.calls].sort(), ['helper', 'other'], 'the walk follows local calls and stops at what the decision reaches');
  assert.equal(walked.calls.has('pathsProblem'), false, 'a call in a function no decision reaches is no evidence');
  assert.equal(walked.calls.has('entry'), false, 'a declaration is no call of itself');
  // A generator declares a body too, which is how the CLI's own checks helper is reached.
  assert.ok(decisionOf(synthetic, 'generated').calls.has('stateDirProblem'), 'a generator body is read');
  // The satisfier kinds answer what they say they answer.
  const side = { calls: new Set(['a']), text: 'if (from) b(x);\nc(y);\n', imports: new Map() };
  assert.equal(holds(side, 'a'), true);
  assert.equal(holds(side, 'b'), false, 'a name the decision does not call');
  assert.equal(holds(side, /c\(y\)/u), true);
  assert.equal(holds(side, { call: 'b', unguarded: 'from' }), false, 'a call only on the guarded route');
  assert.equal(holds(side, { call: 'c', unguarded: 'from' }), true);
  // The table is well formed.
  assert.equal(new Set(PRECONDITIONS.map((entry) => entry.id)).size, PRECONDITIONS.length);
  for (const entry of PRECONDITIONS) {
    assert.match(entry.id, /^[a-z][a-z-]*$/u);
    assert.ok(entry.what.length > 10, entry.id);
    assert.ok(entry.cli.length + entry.hook.length > 0, entry.id);
  }
});
