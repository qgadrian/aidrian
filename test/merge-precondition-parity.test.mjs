// A registry of the preconditions of an unattended merge, held to both authorities that decide one, and to the routes
// each authority answers on.
//
// WHAT THIS ESTABLISHES, exactly:
//   1. every gate-shaped predicate either decision calls is placed in a row of PRECONDITIONS or in IGNORED with a reason;
//   2. for each row, the call or source shape it names is present on every route of each authority that should hold it,
//      or the asymmetry is recorded in GAPS with its reason and the slice that owns closing it;
//   3. GAPS and IGNORED only shrink: an entry whose reason no longer holds fails here.
//
// WHAT IT DOES NOT ESTABLISH: that a precondition is *enforced* — that the predicate's result can turn an otherwise
// effective verdict into a refusal. Three rounds of review settled that question, and the answer is no: reading the call
// graph cannot establish enforcement. `pathsProblem` is called four times in the CLI decision, and only one of those
// results reaches the verdict; the others build the advisory `others` list and the `guardedPathsLetThrough` field
// (bot 5048963938). Every attempt to decide that statically — reachability, then a backward slice over statements,
// then three different statement boundaries — traded false negatives for false positives, because which call's result
// becomes the verdict is a semantic question about data flow through a 400-line function, and a registry that guesses it
// wrongly records false asymmetries, which misleads exactly as much as over-claiming.
//
// Two things are done about that instead of claiming it away:
//   - a row whose predicate is also called in a reported position pins the deciding call site by its argument shape, so
//     the mutation that removes that site fails this test even though calls of the same name remain;
//   - enforcement itself is named as the gap, owned by the behavioural harness slice: a test that drives both
//     authorities over fixtures and asserts each refuses, which is the only thing that can establish it.
//
// Evidence is what each decision calls: the entry function and the local functions it reaches, with comments and quoted
// text blanked, through test/merge-precondition-reach.mjs. Evidence is kept per entry point, never unioned, because an
// intact route otherwise conceals one that lost its decision entirely (bot 5048963942).
//
// THE ACCEPTED RESIDUAL, which is the honest boundary of this test: textual evidence catches **inadvertent** divergence
// and not a deliberate rewrite. The drift this exists to catch is someone adding a precondition to one authority and
// forgetting the other, or dropping a call while refactoring: both change the text and both fail here. What it cannot
// catch is a rewrite by someone editing its own subject — renaming a variable a row pins, restructuring a call into an
// equivalent form, or passing the same value by another spelling, as `hostGiven: true` and a shorthand `hostGiven` do.
// No rule over source text separates those from a removal, because the subject and the evidence are the same file. What
// closes it is a behavioural harness that drives both authorities over fixtures and asserts each refuses, which is the
// only thing that establishes enforcement rather than presence; it is owned by S5b and is larger than this slice.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { codeOf, decisionOf } from './merge-precondition-reach.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const CLI = 'lib/pr-auto-merge.mjs';
const HOOK = 'lib/rules/github/merge-review.mjs';
// Every route each authority answers on. The CLI's command wrapper is part of its decision, since it is what merges; the
// hook answers on the Bash rule and on the MCP tool rule, and each must hold what it is the route for.
// The CLI's command has two branches and they are not the same route: `--check` delegates to runAutoMerge, and the merge
// branch calls the gate itself, so a branch that loses its decision must not be covered by the other (finding R3-12).
const ROUTES = {
  cli: { file: CLI, entries: ['gateVerdict', 'runAutoMerge', 'runAutoMergeCommand'] },
  hook: { file: HOOK, entries: ['check', 'checkMcp'] },
};

const read = (file) => readFileSync(path.join(PLUGIN, file), 'utf8');
// A module's code, with comments and quoted text blanked. A route check that read the raw text counted a statement
// someone moved into a trailing comment as evidence (finding R3-12, second round on the same mint), the defect the
// inline inventory had before R3-19. decisionOf blanks what it walks itself, so only the direct reads need this.
const codeIn = (file) => codeOf(read(file));

// Each authority's routes, as route name → { calls, text }, plus what its module imports.
function authority({ file, entries }) {
  const source = read(file);
  const routes = Object.fromEntries(entries.map((entry) => [entry, decisionOf(source, entry)]));
  const calls = new Set(Object.values(routes).flatMap((route) => [...route.calls]));
  return { routes, calls };
}

// Whether one route satisfies `want`: a bare name is a call it makes, a regular expression is a shape in the code it
// reaches, and `{ call, unguarded }` is a call on a line the named guard does not gate, which tells one route of a
// decision from another.
function holds(route, want) {
  if (typeof want === 'string') return route.calls.has(want);
  if (want instanceof RegExp) return want.test(route.text);
  const declares = new RegExp(String.raw`(?:function\*?|const|let|var)\s+${want.call}\b`, 'u');
  const all = route.text.split('\n');
  // The guard may sit on the line above the call, as a `??` chain writes it, so a call carries its previous line with it
  // (finding R3-20).
  const lines = all.map((line, index) => `${all[index - 1] ?? ''}\n${line}`)
    .filter((pair) => new RegExp(String.raw`\b${want.call}\s*\(`, 'u').test(pair.split('\n')[1]) && !declares.test(pair.split('\n')[1]));
  // Guarded means the call sits behind `<guard> ?`, not merely that the guard's name appears: the same name is usually
  // passed to the call as well, and reading that as a guard would hide the day an unguarded call arrives.
  return lines.length > 0 && lines.some((line) => !new RegExp(String.raw`\b${want.unguarded}\s*\?`, 'u').test(line));
}

// Whether a side satisfies a row: every satisfier holds, on every route the row names for that side.
function satisfies(side, wants, entries) {
  if (!wants.length) return false;
  return entries.every((entry) => wants.every((want) => holds(side.routes[entry], want)));
}

const PRECONDITIONS = [
  { id: 'team-allows', what: 'both branches allow auto-merge', cli: ['refusingBranches'], hook: ['refusingBranches'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  // The deciding call is pinned by its arguments: the unattended waiver's own `pointerProblem` also sits on the guard's
  // route (review/waiver.mjs waiverGate), and removing only the auto-merge one must still fail here. The guard alone
  // reads a review trail, so it alone names the pointer the trail held when the REST read that stands in for it fails.
  { id: 'pointer-strict', what: 'the pointer file on both branches reads strictly, so no key is read from a stale default folder', cli: [/pointer = pointerProblem\(policies, pr\.base\)/u], hook: [/const pointer = pointerProblem\(policies, base \?\? policies\.main\)/u, /const held = trailPointerProblem\(trail, target, prefix\)/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'machine-opted-in', what: 'this machine opted in, and a committed team default is not its consent', cli: ['resolveAutoMerge', 'mergeSwitch'], hook: ['resolveAutoMerge', 'mergeSwitch'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'required-checks-named', what: 'the default branch names github.requiredChecks', cli: [/requiredChecks\.length/u], hook: [/requiredChecks\.length/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'check-lists-equal', what: 'the working copy\'s three check lists are the default branch\'s, since aidrian pr checks reads the working copy', cli: [/const problem = checksProblem\(policy, loadConfig\(project\)/u], hook: [], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'state-dir-equal', what: 'the working copy\'s state.dir is the default branch\'s, since the review record is read from it', cli: ['stateDirProblem'], hook: ['baseProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'checks-rows-judged', what: 'the check rows of the pinned head are read and judged inside the decision', cli: [], hook: ['computeVerdict'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  // The hook refuses these inline, before it judges a row; the CLI verdict has no counterpart for either (finding R3-14).
  { id: 'not-a-draft', what: 'the pull request is not a draft', cli: [], hook: [/trail\.draft/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'checks-complete-at-the-head', what: 'the forge gave every check of the named head, not part of them', cli: [], hook: [/trail\.checks\.complete !== true/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  // The deciding call is pinned by its arguments: `pathsProblem` is also called for the advisory list and for the
  // guarded-paths report, and removing only the deciding one left an earlier version of this test green.
  { id: 'guarded-paths', what: 'no changed file instructs an AI session or runs in CI, past the lifts', cli: [/pathsProblem\(listed, prefix,/u], hook: [/pathsProblem\(\{ files: listed\.files/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'head-policy', what: 'the head commits no ceiling key of its own and is not behind its base', cli: ['headPolicyProblem'], hook: ['headPolicyProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'author-is-viewer', what: 'the pull request is the gh user\'s own', cli: [/author\.toLowerCase\(\) !== user\.toLowerCase\(\)/u], hook: [/author\.toLowerCase\(\) !== trail\.viewer\.toLowerCase\(\)/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'outsider-conversation', what: 'every issue comment and review author is a member of the repository or the reviewer bot', cli: [/outsiders = outsidersOn\(forge, pr,/u], hook: [/const outsider = \[\.\.\.\(trail\.comments/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'outsider-inline', what: 'every inline review comment is by a member too, so a reply in an existing thread is seen', cli: [/reviewComments/u], hook: [], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'no-changes-requested', what: 'nobody\'s latest review requests changes', cli: ['changesRequested'], hook: ['changesRequested'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'review-record-cross-project', what: 'a merge from another project rests on this machine\'s review record', cli: ['reviewProblem'], hook: ['routeReviewProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'review-record-same-project', what: 'a merge in this project rests on this machine\'s review record too', cli: [{ call: 'reviewProblem', unguarded: 'from' }], hook: [{ call: 'routeReviewProblem', unguarded: 'from' }], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'review-settings', what: 'a review that may let a merge through, a waived round limit included, was planned under the review settings the default branch and the base hold now', cli: ['plannedProblem'], hook: ['plannedProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'body-acceptance', what: 'no finding a residual line of the body accepted still holds the merge for the Human', cli: ['bodyProblems', 'acceptanceProblem'], hook: [], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'unattended-mark', what: 'whether a Human attends is read from the mark, never inferred', cli: ['holdOf'], hook: ['heldMark'], routes: { cli: ['runAutoMergeCommand'] } },
  { id: 'merge-trust', what: 'the base has not moved, no merge queue entry, and the review bot passed this head', cli: [/const queued = baseMovedProblem\(trail, pr\.base\) \?\? mergeQueueProblem/u, /trustVerdict\(\{ trail, reviewer:/u], hook: ['trustProblem', 'mergeQueueProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'human-signoff', what: 'no sign-off the Human owes on this head', cli: [/owedLines = verdict\.whys/u], hook: [/signoffs: readHumanSignoffs/u], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'closing-words', what: 'the merge closes no issue other than the run\'s own', cli: ['closingTextsProblems', 'forgeClosingProblems'], hook: ['closingTextsProblem', 'forgeClosingProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'product-feedback', what: 'no product feedback is owed on the head', cli: ['feedbackOwed'], hook: ['feedbackHold'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'from-projects', what: 'a merge from another project is listed by both branches', cli: ['fromProjectsProblems'], hook: ['fromProjectsProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'policy-link', what: 'the pinned policy link of a cross-project merge', cli: ['policyLinkProblem'], hook: ['policyLinkProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'host-merge-guard', what: 'the session\'s host delivers the merge guard, unconditionally or by a guard of its setup having judged a call of this session', cli: [/capabilities\?\.mergeGuard/u, /writesGuardReceipt\(runHost\)/u], hook: [], routes: { cli: ['gateVerdict'], hook: ['check'] } },
  { id: 'record-readable', what: 'a review record the process cannot read denies rather than reading as none', cli: ['scopedReview'], hook: ['recordProblem'], routes: { cli: ['gateVerdict'], hook: ['check'] } },
];

const GAPS = {
  'checks-rows-judged': {
    side: 'cli', closedBy: 'computeVerdict', slice: 'S5b',
    why: 'gateVerdict reads no check row: it can answer effective while CI is pending or failing, because the skill runs `aidrian pr checks` as a separate command and the row judgement lives there, while the hook judges the pinned head itself. Recorded as the difference it is, rather than treating a skill\'s prose as part of the authority',
  },
  'outsider-inline': {
    side: 'hook', closedBy: 'reviewComments', slice: 'S5b',
    why: 'the CLI reads conversation comments, reviews and inline review comments; the hook\'s trail gives conversation comments and review authors only, so an outsider\'s reply inside an existing inline thread leaves the hook green',
  },
  'review-record-same-project': {
    side: 'hook', closedBy: 'routeReviewProblem', slice: 'S5b',
    why: 'the hook\'s only review-record call sits behind `from ?`, the cross-project route. judgeMerge runs before it on both routes and already refuses an owed review and an unfinished or stale outcome, so what passes the hook on a same-project merge is an absent record, and a finished one that the CLI\'s fuller reviewProblem assessment would still refuse',
  },
  'body-acceptance': {
    side: 'hook', closedBy: 'bodyProblems', slice: 'S5b',
    why: 'the hook weighs the body\'s residual lines only inside the cross-project route. On the same-project route guardResidual already holds a body-accepted finding recorded as security, so what the CLI weighs and the hook does not is the rest: a fix_now finding of medium or higher that a residual line accepted, and a low one the body no longer names',
  },
  'check-lists-equal': {
    side: 'hook', closedBy: 'checksProblem', slice: 'S5b',
    why: 'the hook judges the forge\'s rows with the default branch\'s policy and never compares the working copy\'s three check lists against it, so a checkout whose lists were relaxed meets the weaker authority by calling gh pr merge directly',
  },
  'not-a-draft': {
    side: 'cli', closedBy: 'isDraft', slice: 'S5b',
    why: 'the hook refuses a draft inline, before it judges any check row; gateVerdict judges no draft of its own, because `aidrian pr checks` reads the draft state when a check skipped and the row judgement lives in that command, which the CLI route does not run',
  },
  'checks-complete-at-the-head': {
    side: 'cli', closedBy: 'checks.complete', slice: 'S5b',
    why: 'the hook requires the forge to have given every check of the head it names, and refuses a partial answer; the CLI verdict reads no check rows at all, so it has nothing to require completeness of, which is the same difference the checks-rows-judged gap records',
  },
  'host-merge-guard': {
    side: 'hook', closedBy: 'mergeGuard', slice: 'S5b',
    why: 'the hook is the delivery path that capability names, so it cannot ask whether itself was delivered, and the guard receipt does not change that: a guard that read a receipt to decide whether to enforce would be a self-referential off switch, so this row is one the hook can never hold. What the receipt changed is the CLI side, which now asks a host whose guards are conditional for a judged call of this session rather than for a capability alone (pr-auto-merge.mjs writesGuardReceipt, lib/guard-receipt.mjs), so a host that never ran the hook is still caught by the CLI alone. What is left for a slice is the behavioural proof that this row refuses, which is the residual at the head of this file, not a hook-side check',
  },
};

const IGNORED = {
  noneNeededProblems: 'the none_needed route\'s file rules, inside that same judgement',
  startLoadProblem: 'why the start hook\'s knowledge could not be read, a read the hook performs through startDocs',
  stepAcceptedHeld: 'a finding\'s acceptance on its reviewer\'s own axes, part of the body-acceptance row\'s judgement',
  trailAccepts: 'the body matcher the CLI passes into its record judgement, which the hook builds inline',
  filedStands: 'the round-cap stand-in, which lifts a refusal rather than adding one',
  standProblem: 'a residual stand-in\'s own refusal, inside the lift the CLI alone offers',
  standInProblem: 'the same lift, for the stand-ins the CLI offers at the round cap',
  waivedReview: 'the unattended waiver, which lifts the review refusal rather than adding one',
  recourse: 'what the hook tells the session to run next: words, not a condition',
  guardFiled: 'the hook\'s wording for a filed round-cap finding',
  guardResidual: 'the hook\'s wording for a filed residual',
  guardWaiver: 'the hook\'s wording for a judge\'s waiver',
  owedElsewhere: 'the hook\'s wording for a sign-off owed in another checkout, beside the human-signoff row',
  pendingOf: 'which review the hook names as pending, after the record refused',
  delegationFor: 'who a finding was delegated to, in the hook\'s wording',
  gateVerdict: 'the CLI authority\'s own entry point: the decision, not a condition inside it',
  unattendedProblem: 'the hook authority\'s entry point for a session no Human attends',
  policyProblem: 'the hook\'s policy stage, whose conditions the rows name call by call',
  checksProblems: 'the generator behind checksProblem, which the check-lists row pins by its deciding call',
  bodyProblem: 'one sentence of bodyProblems, which the body-acceptance row names',
  stepProblems: 'the step acceptances inside the CLI\'s review-record judgement',
  waiverProblems: 'the waivers inside that same judgement',
  outcomeProblems: 'the outcome sentences inside that same judgement',
  headProblem: 'the head comparison outcomeProblems starts from, inside that same judgement',
  owedProblem: 'what the record says is owed, inside that same judgement',
  settingsProblem: 'the comparison inside plannedProblem, which the review-settings row names',
  headEntryProblem: 'why the head\'s own config could not be read, inside the head-policy row\'s judgement',
  closingProblems: 'the CLI\'s wrapper over closingTextsProblems and forgeClosingProblems, which the closing-words row names',
  mergeClosesProblem: 'the hook\'s wrapper over the same two, which that row names',
  noVerdict: 'the CLI\'s wording when a judge left no verdict',
  printVerdict: 'what the command prints',
  bodyAccepts: 'the body matcher each side builds for its own record judgement, named by the body-acceptance row through the predicates that read it',
  driverHold: 'why a project run\'s driver holds, read by both before any precondition of a merge is asked',
  reviewProblem: 'the CLI\'s record judgement, which the hook reaches through routeReviewProblem, the name the review-record rows give on that side',
  botProblem: 'the bot sentence the CLI reports; the bot check that decides sits inside trustVerdict, which the merge-trust row names',
  signoffVerdict: 'the sign-off sentences the CLI reports; the owed sign-off that decides is the owedLines the human-signoff row pins',
  baseMovedProblem: 'named by the merge-trust row through its deciding call shape, and reported separately in the advisory list',
  trustVerdict: 'named by the merge-trust row through its deciding call shape',
};

// Preconditions written as a comparison rather than a call, each of which must be placed in a row.
const INLINE = [/capabilities\?\.mergeGuard/u, /requiredChecks\.length/u, /author\.toLowerCase\(\)/u, /reviewComments/u];
const GATE_SHAPE = /(?:Problems?|Hold|Owed|Verdict|Held|Stands|Accepts)$/u;

// The routes no row covers, and the test that holds each instead: a branch of the CLI command, and the MCP rule, which
// refuses earlier than the policy stage the rows name (finding R3-12).
const ROUTE_TESTS = {
  'cli:runAutoMerge': 'each branch of the CLI command consults the gate',
  'cli:runAutoMergeCommand': 'each branch of the CLI command consults the gate',
  'hook:checkMcp': 'the MCP rule refuses a merge that does not name its host, before the shared policy',
};

const routesOf = (entry, side) => entry.routes?.[side] ?? ROUTES[side].entries;
// What each route holds that no row and no ignore line accounts for, read per side: a name the other authority also calls
// is still unaccounted for here, because the same name can carry an unrelated condition in the other module (R3-13).
function unregistered(side, named) {
  return [...side.calls].filter((name) => GATE_SHAPE.test(name) && !named.has(name) && !Object.hasOwn(IGNORED, name)).sort();
}
// Every predicate the table names on `side`: a bare name, the call of a route-aware satisfier, and the identifiers inside
// a pinned call shape, so pinning a call site still counts as placing its predicate.
function wantNames(side = null) {
  const names = new Set();
  for (const want of PRECONDITIONS.flatMap((row) => (side ? row[side] : [...row.cli, ...row.hook]))) {
    if (typeof want === 'string') names.add(want);
    else if (want instanceof RegExp) {
      // A pinned shape names its predicate with or without the escaped parenthesis: `mergeQueueProblem` at the end of a
      // chain counts as placed too.
      for (const [, name] of want.source.matchAll(/([A-Za-z_$][\w$]*)\\\(/gu)) names.add(name);
      for (const [name] of want.source.matchAll(/[A-Za-z_$][\w$]*/gu)) if (GATE_SHAPE.test(name)) names.add(name);
    }
    else if (want?.call) names.add(want.call);
  }
  return names;
}

// Which rows are asymmetric, given both authorities: each { id, missing } or a row neither side holds.
function asymmetries(rows, sides) {
  const found = [];
  for (const entry of rows) {
    const cli = satisfies(sides.cli, entry.cli, routesOf(entry, 'cli'));
    const hook = satisfies(sides.hook, entry.hook, routesOf(entry, 'hook'));
    if (cli && hook) continue;
    found.push({ id: entry.id, missing: !cli && !hook ? 'both' : (cli ? 'hook' : 'cli'), what: entry.what });
  }
  return found;
}

const sides = () => ({ cli: authority(ROUTES.cli), hook: authority(ROUTES.hook) });

test('every precondition is present on both authorities and on every route, or the asymmetry is recorded with its owner', () => {
  const unrecorded = asymmetries(PRECONDITIONS, sides()).filter(({ id, missing }) => missing === 'both' || GAPS[id]?.side !== missing)
    .map(({ id, missing, what }) => `${id}: ${what} — ${missing === 'both' ? 'held by neither authority now' : `held by the ${missing === 'hook' ? 'CLI' : 'hook'} alone`}`);
  assert.deepEqual(unrecorded, [], 'state the precondition once and have both authorities read it (docs/hooks.md#merge-guard), or record the gap in GAPS with its reason and owning slice');
});

test('the gap list only shrinks: an asymmetry that no longer holds comes off it', () => {
  const found = sides();
  const stale = [];
  for (const [id, gap] of Object.entries(GAPS)) {
    const entry = PRECONDITIONS.find((each) => each.id === id);
    assert.ok(entry, `GAPS names ${id}, which is no precondition in the table`);
    assert.ok(typeof gap.why === 'string' && gap.why.length > 40, `${id}: a gap carries why it stands`);
    assert.match(gap.slice, /^S\d+[a-z]?$/u, `${id}: a gap names the slice that owns closing it`);
    const side = found[gap.side];
    const listed = gap.side === 'hook' ? entry.hook : entry.cli;
    const closed = listed.length > 0
      ? satisfies(side, listed, routesOf(entry, gap.side))
      : routesOf(entry, gap.side).some((route) => holds(side.routes[route], gap.closedBy) || new RegExp(gap.closedBy, 'u').test(side.routes[route].text));
    if (closed) stale.push(id);
  }
  assert.deepEqual(stale, [], 'both authorities hold this precondition now: take its entry out of GAPS');
});

test('every gate-shaped predicate each decision calls is placed in a row or in IGNORED, each side read on its own', () => {
  const { cli, hook } = sides();
  // Read per side: an earlier version excused a predicate as soon as its name appeared on both sides, so adding an
  // unregistered call to both sources bypassed the registry entirely (finding R3-13).
  assert.deepEqual(unregistered(cli, wantNames('cli')), [], 'the CLI decision calls this and no row or ignore line accounts for it');
  assert.deepEqual(unregistered(hook, wantNames('hook')), [], 'the hook decision calls this and no row or ignore line accounts for it');
  const stale = Object.keys(IGNORED).filter((name) => !cli.calls.has(name) && !hook.calls.has(name));
  assert.deepEqual(stale, [], 'neither decision calls this any more: take it off IGNORED');
  for (const why of Object.values(IGNORED)) assert.ok(why.length > 20, why);
});

test('an unregistered predicate added to both authorities at once is still caught (finding edb4b85b)', () => {
  const both = 'export function entry(a) { return extraProblem(a); }';
  const side = { calls: decisionOf(both, 'entry').calls, routes: { entry: decisionOf(both, 'entry') } };
  assert.deepEqual(unregistered(side, wantNames('cli')), ['extraProblem'], 'a shared name is no excuse: each side is read on its own');
});

test('every inline precondition is placed in a row, and every route of both authorities is covered by one', () => {
  const found = sides();
  const shapes = PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook]).filter((want) => want instanceof RegExp);
  assert.deepEqual(INLINE.filter((inline) => !shapes.some((shape) => shape.source.includes(inline.source))).map((shape) => shape.source), [], 'place this inline condition in a PRECONDITIONS row');
  for (const inline of INLINE) {
    const anywhere = Object.values(found).some((side) => Object.values(side.routes).some((route) => inline.test(route.text)));
    assert.ok(anywhere, `${inline.source} matches neither authority any more`);
  }
  // Every route is held by a row or by one of the two tests below, so a route cannot lose its decision while another
  // conceals it. ROUTE_TESTS names which test holds the routes no row covers.
  for (const side of ['cli', 'hook']) {
    for (const entry of ROUTES[side].entries) {
      const held = PRECONDITIONS.some((row) => routesOf(row, side).includes(entry)) || Object.hasOwn(ROUTE_TESTS, `${side}:${entry}`);
      assert.ok(held, `no row and no test holds ${side} route ${entry} to anything`);
      assert.ok(found[side].routes[entry].calls.size > 0, `${side} route ${entry} calls nothing`);
    }
  }
});

test('the hook reaches the state.dir comparison one module away, through baseProblem', () => {
  // R2-7: the hook does hold this precondition, in lib/review/in-force.mjs rather than in its own file, so the row says
  // baseProblem on that side and this says what baseProblem reaches.
  const inForce = decisionOf(read('lib/review/in-force.mjs'), 'baseProblem');
  assert.ok(inForce.calls.has('stateDirProblem'), 'baseProblem reaches the state.dir comparison');
  assert.ok(sides().hook.calls.has('baseProblem'), 'and the hook decision calls baseProblem');
});

// The two mutations the review bot ran, as standing cases over synthetic sources: both must fail the judgement, whatever
// the real modules look like later.
test('a route that lost its decision fails, even while another route still holds everything (bot 5048963942)', () => {
  const source = [
    'export function check(command) { return withRecordMemo(() => checkCommand(command)); }',
    'export function checkMcp(tool) { return withRecordMemo(() => checkCommand(tool)); }',
    'function checkCommand(what) { return pathsProblem(what) ?? computeVerdict(what); }',
  ].join('\n');
  const whole = { routes: { check: decisionOf(source, 'check'), checkMcp: decisionOf(source, 'checkMcp') } };
  assert.equal(satisfies(whole, ['pathsProblem'], ['check', 'checkMcp']), true, 'both routes hold it while both decide');
  // The Bash route now returns null: it would allow every command, while the MCP route still holds the predicate.
  const lost = source.replace('export function check(command) { return withRecordMemo(() => checkCommand(command)); }', 'export function check() { return null; }');
  const broken = { routes: { check: decisionOf(lost, 'check'), checkMcp: decisionOf(lost, 'checkMcp') } };
  assert.equal(satisfies(broken, ['pathsProblem'], ['check', 'checkMcp']), false, 'the route that lost its decision fails');
  assert.equal(satisfies(broken, ['pathsProblem'], ['checkMcp']), true, 'and the intact route alone would have concealed it, which is why evidence is per route');
});

test('a predicate left only in a reported position fails a row that pins its deciding call (bot 5048963938)', () => {
  const deciding = [
    'export function gate(listed, prefix) {',
    '  const paths = pathsProblem(listed, prefix, { includeGuardedPaths: true });',
    '  if (paths) return [false, paths];',
    '  const refused = listed.files.map((file) => pathsProblem({ files: [file] }, prefix));',
    '  return [true, refused];',
    '}',
  ].join('\n');
  const reported = deciding.replace('const paths = pathsProblem(listed, prefix, { includeGuardedPaths: true });', 'const paths = null;');
  const side = (text) => ({ routes: { gate: decisionOf(text, 'gate') } });
  const pinned = /pathsProblem\(listed, prefix,/u;
  assert.equal(satisfies(side(deciding), [pinned], ['gate']), true, 'the deciding call site is there');
  assert.equal(satisfies(side(reported), [pinned], ['gate']), false, 'and goes with it when only the reported call remains');
  // A bare name would not have noticed, which is why rows whose predicate is also reported pin the call site.
  assert.equal(satisfies(side(reported), ['pathsProblem'], ['gate']), true, 'the bare name still matches the reported call');
});

test('a gap reads as stale the moment the missing side gains the call it names (residual R2-9)', () => {
  const guarded = 'export function check(from) { return from ? routeReviewProblem(from) : null; }';
  const unguarded = 'export function check(from) { return routeReviewProblem(from); }';
  const row = PRECONDITIONS.find((each) => each.id === 'review-record-same-project');
  const side = (text) => ({ routes: { check: decisionOf(text, 'check'), checkMcp: decisionOf(text.replace('check(', 'checkMcp('), 'checkMcp') } });
  assert.equal(satisfies(side(guarded), row.hook, ['check', 'checkMcp']), false, 'the cross-project route alone does not satisfy it');
  assert.equal(satisfies(side(unguarded), row.hook, ['check', 'checkMcp']), true, 'an unguarded call does, so the gap entry becomes stale and must come off');
});

test('each branch of the CLI command consults the gate (finding cab06d6e)', () => {
  // Read as code: the shapes below cannot be satisfied by a statement someone moved into a comment.
  const command = codeIn(CLI);
  // `--check` delegates to runAutoMerge, and the merge branch calls the gate itself. Either branch losing its decision is
  // a route that merges, or answers ready, without asking: the reviewer replaced the `--check` branch with `return 0`
  // and every row stayed green, because the other branch still reached the gate.
  assert.match(command, /if \(check\) return runAutoMerge\(argv, project, options\);/u, 'the --check branch delegates to the gate');
  assert.match(command, /const verdict = gateVerdict\(argv, project, \{ \.\.\.options, forge \}\);/u, 'the merge branch consults the gate itself');
  assert.match(command, /const verdict = gateVerdict\(argv, project, options\);/u, 'and runAutoMerge consults it for the --check branch');
  // The same mutation over synthetic sources, so it stays caught however the real command is written later.
  const source = [
    'export function command(argv, project) {',
    '  const { check } = parseArgs(argv);',
    '  if (check) return runAutoMerge(argv, project);',
    '  const verdict = gateVerdict(argv, project);',
    '  return verdict.code;',
    '}',
    'export function runAutoMerge(argv, project) { return gateVerdict(argv, project).code; }',
  ].join('\n');
  const branches = (text) => ({
    checkFlag: /if \(check\) return runAutoMerge\(/u.test(codeOf(text)),
    merge: /const verdict = gateVerdict\(/u.test(codeOf(text)),
  });
  assert.deepEqual(branches(source), { checkFlag: true, merge: true });
  const lost = source.replace('  if (check) return runAutoMerge(argv, project);', '  if (check) return 0;');
  assert.deepEqual(branches(lost), { checkFlag: false, merge: true }, 'the --check branch is judged on its own, so the merge branch cannot cover for it');
  // The reviewer's own mutation: the delegation replaced, the statement it replaced left behind in a trailing comment.
  const hidden = source.replace('  if (check) return runAutoMerge(argv, project);', '  if (check) return 0; // if (check) return runAutoMerge(argv, project);');
  assert.deepEqual(branches(hidden), { checkFlag: false, merge: true }, 'a statement moved into a comment is prose, not a branch that consults the gate');
  const blocked = source.replace('  if (check) return runAutoMerge(argv, project);', '  if (check) return 0; /* if (check) return runAutoMerge(argv, project); */');
  assert.deepEqual(branches(blocked), { checkFlag: false, merge: true }, 'and neither is a block comment');
});

test('the MCP rule refuses a merge that does not name its host, before the shared policy (finding cab06d6e)', () => {
  const hook = codeIn(HOOK);
  // checkMcp passes no hostGiven, so an unattended MCP call stops here, before the policy stage the rows credit to the
  // Bash route. The rows are routed to `check` for that reason, and this holds the earlier refusal instead.
  assert.match(hook, /if \(merge\.hostGiven !== true\) \{/u, 'the host refusal is there');
  assert.doesNotMatch(codeOf('// if (merge.hostGiven !== true) {'), /hostGiven/u, 'and a commented one would not count');
  const { routes } = authority(ROUTES.hook);
  assert.ok(/merge\.hostGiven !== true/u.test(routes.checkMcp.text), 'and the MCP route reaches it');
  assert.ok(!/hostGiven: true/u.test(routes.checkMcp.text), 'while nothing on that route supplies hostGiven');
  // Over synthetic sources: dropping the refusal leaves the route with nothing of its own.
  const source = [
    'export function checkMcp(tool) { return judge({ merge: readTool(tool) }); }',
    'function judge({ merge }) { if (merge.hostGiven !== true) return deny(1); return policy(merge); }',
  ].join('\n');
  assert.ok(/merge\.hostGiven !== true/u.test(decisionOf(source, 'checkMcp').text));
  const lost = source.replace('if (merge.hostGiven !== true) return deny(1); ', '');
  assert.ok(!/merge\.hostGiven !== true/u.test(decisionOf(lost, 'checkMcp').text), 'and the refusal going missing is visible');
});

test('the evidence is a call the decision makes, not a declaration, not code it never reaches, and not a comment or a string', () => {
  const synthetic = [
    'export function entry(a) { return helper(a); }',
    'export function helper(b) { return other(b); }',
    'const other = (c) => c + 1;',
    'export function unreached() { return pathsProblem(1); }',
    'export function* generated() { yield stateDirProblem(1); }',
  ].join('\n');
  const walked = decisionOf(synthetic, 'entry');
  assert.deepEqual([...walked.calls].sort(), ['helper', 'other']);
  assert.equal(walked.calls.has('pathsProblem'), false, 'a call in a function no decision reaches is no evidence');
  assert.equal(walked.calls.has('entry'), false, 'a declaration is no call of itself');
  assert.ok(decisionOf(synthetic, 'generated').calls.has('stateDirProblem'), 'a generator body is read');
  // Residual R2-10: prose and message text are not evidence.
  const prose = [
    'export function entry() {',
    '  // capabilities?.mergeGuard is named here in a comment',
    '  const why = `the host does not deliver capabilities?.mergeGuard`;',
    '  return why; // requiredChecks.length',
    '}',
  ].join('\n');
  const text = decisionOf(prose, 'entry').text;
  assert.doesNotMatch(text, /capabilities\?\.mergeGuard/u, 'a comment and a template are not code');
  assert.doesNotMatch(text, /requiredChecks\.length/u, 'nor is a trailing comment');
  // The table is well formed, and every route a row names exists.
  assert.equal(new Set(PRECONDITIONS.map((entry) => entry.id)).size, PRECONDITIONS.length);
  for (const entry of PRECONDITIONS) {
    assert.match(entry.id, /^[a-z][a-z-]*$/u);
    assert.ok(entry.what.length > 10, entry.id);
    assert.ok(entry.cli.length + entry.hook.length > 0, entry.id);
    for (const side of ['cli', 'hook']) for (const route of routesOf(entry, side)) assert.ok(ROUTES[side].entries.includes(route), `${entry.id}: ${side} route ${route}`);
  }
});
