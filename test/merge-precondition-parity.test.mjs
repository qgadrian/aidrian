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

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { decisionOf, importsOf } from './merge-precondition-reach.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const CLI = 'lib/pr-auto-merge.mjs';
const HOOK = 'lib/rules/github/merge-review.mjs';
// Every route each authority answers on. The CLI's command wrapper is part of its decision, since it is what merges; the
// hook answers on the Bash rule and on the MCP tool rule, and each must hold what it is the route for.
const ROUTES = {
  cli: { file: CLI, entries: ['gateVerdict', 'runAutoMergeCommand'] },
  hook: { file: HOOK, entries: ['check', 'checkMcp'] },
};

const read = (file) => readFileSync(path.join(PLUGIN, file), 'utf8');

// Each authority's routes, as route name → { calls, text }, plus what its module imports.
function authority({ file, entries }) {
  const source = read(file);
  const imports = importsOf(source);
  const routes = Object.fromEntries(entries.map((entry) => [entry, decisionOf(source, entry)]));
  const calls = new Set(Object.values(routes).flatMap((route) => [...route.calls]));
  return { routes, calls, imports };
}

// Whether one route satisfies `want`: a bare name is a call it makes, a regular expression is a shape in the code it
// reaches, and `{ call, unguarded }` is a call on a line the named guard does not gate, which tells one route of a
// decision from another.
function holds(route, want) {
  if (typeof want === 'string') return route.calls.has(want);
  if (want instanceof RegExp) return want.test(route.text);
  const declares = new RegExp(String.raw`(?:function\*?|const|let|var)\s+${want.call}\b`, 'u');
  const lines = route.text.split('\n').filter((line) => new RegExp(String.raw`\b${want.call}\s*\(`, 'u').test(line) && !declares.test(line));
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
  { id: 'team-allows', what: 'both branches allow auto-merge', cli: ['refusingBranches'], hook: ['refusingBranches'] },
  { id: 'machine-opted-in', what: 'this machine opted in, and a committed team default is not its consent', cli: ['resolveAutoMerge', 'mergeSwitch'], hook: ['resolveAutoMerge', 'mergeSwitch'] },
  { id: 'required-checks-named', what: 'the default branch names github.requiredChecks', cli: [/requiredChecks\.length/u], hook: [/requiredChecks\.length/u], routes: { cli: ['gateVerdict'] } },
  { id: 'check-lists-equal', what: 'the working copy\'s three check lists are the default branch\'s, since aidrian pr checks reads the working copy', cli: [/const problem = checksProblem\(policy, loadConfig\(project\)/u], hook: [], routes: { cli: ['gateVerdict'] } },
  { id: 'state-dir-equal', what: 'the working copy\'s state.dir is the default branch\'s, since the review record is read from it', cli: ['stateDirProblem'], hook: ['baseProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'checks-rows-judged', what: 'the check rows of the pinned head are read and judged inside the decision', cli: [], hook: ['computeVerdict'] },
  // The deciding call is pinned by its arguments: `pathsProblem` is also called for the advisory list and for the
  // guarded-paths report, and removing only the deciding one left an earlier version of this test green.
  { id: 'guarded-paths', what: 'no changed file instructs an AI session or runs in CI, past the lifts', cli: [/pathsProblem\(listed, prefix,/u], hook: [/pathsProblem\(\{ files: listed\.files/u], routes: { cli: ['gateVerdict'] } },
  { id: 'head-policy', what: 'the head commits no ceiling key of its own and is not behind its base', cli: ['headPolicyProblem'], hook: ['headPolicyProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'author-is-viewer', what: 'the pull request is the gh user\'s own', cli: [/author\.toLowerCase\(\) !== user\.toLowerCase\(\)/u], hook: [/author\.toLowerCase\(\) !== trail\.viewer\.toLowerCase\(\)/u], routes: { cli: ['gateVerdict'] } },
  { id: 'outsider-conversation', what: 'every issue comment and review author is a member of the repository or the reviewer bot', cli: [/outsiders = outsidersOn\(forge, pr,/u], hook: [/const outsider = \[\.\.\.\(trail\.comments/u], routes: { cli: ['gateVerdict'] } },
  { id: 'outsider-inline', what: 'every inline review comment is by a member too, so a reply in an existing thread is seen', cli: [/reviewComments/u], hook: [], routes: { cli: ['gateVerdict'] } },
  { id: 'no-changes-requested', what: 'nobody\'s latest review requests changes', cli: ['changesRequested'], hook: ['changesRequested'], routes: { cli: ['gateVerdict'] } },
  { id: 'review-record-cross-project', what: 'a merge from another project rests on this machine\'s review record', cli: ['reviewProblem'], hook: ['routeReviewProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'review-record-same-project', what: 'a merge in this project rests on this machine\'s review record too', cli: [{ call: 'reviewProblem', unguarded: 'from' }], hook: [{ call: 'routeReviewProblem', unguarded: 'from' }], routes: { cli: ['gateVerdict'] } },
  { id: 'body-acceptance', what: 'no finding a residual line of the body accepted still holds the merge for the Human', cli: ['bodyProblems', 'acceptanceProblem'], hook: [], routes: { cli: ['gateVerdict'] } },
  { id: 'unattended-mark', what: 'whether a Human attends is read from the mark, never inferred', cli: ['holdOf'], hook: ['heldMark'], routes: { cli: ['runAutoMergeCommand'] } },
  { id: 'merge-trust', what: 'the base has not moved, no merge queue entry, and the review bot passed this head', cli: [/const queued = baseMovedProblem\(trail, pr\.base\) \?\? mergeQueueProblem/u, /trustVerdict\(\{ trail, reviewer:/u], hook: ['trustProblem', 'mergeQueueProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'human-signoff', what: 'no sign-off the Human owes on this head', cli: [/owedLines = verdict\.whys/u], hook: [/signoffs: readHumanSignoffs/u], routes: { cli: ['gateVerdict'] } },
  { id: 'closing-words', what: 'the merge closes no issue other than the run\'s own', cli: ['closingTextsProblems', 'forgeClosingProblems'], hook: ['closingTextsProblem', 'forgeClosingProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'product-feedback', what: 'no product feedback is owed on the head', cli: ['feedbackOwed'], hook: ['feedbackHold'], routes: { cli: ['gateVerdict'] } },
  { id: 'from-projects', what: 'a merge from another project is listed by both branches', cli: ['fromProjectsProblems'], hook: ['fromProjectsProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'policy-link', what: 'the pinned policy link of a cross-project merge', cli: ['policyLinkProblem'], hook: ['policyLinkProblem'], routes: { cli: ['gateVerdict'] } },
  { id: 'host-merge-guard', what: 'the session\'s host delivers the merge guard at all', cli: [/capabilities\?\.mergeGuard/u], hook: [], routes: { cli: ['gateVerdict'] } },
  { id: 'record-readable', what: 'a review record the process cannot read denies rather than reading as none', cli: ['scopedReview'], hook: ['recordProblem'] },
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
    why: 'the hook\'s only review-record call sits behind `from ?`, the cross-project route, so for a merge in this project an absent or unfinished local review record passes the hook and is refused by the CLI alone',
  },
  'body-acceptance': {
    side: 'hook', closedBy: 'bodyProblems', slice: 'S5b',
    why: 'the hook weighs the body\'s residual lines only inside the cross-project route, so for a same-project merge an accepted finding that holds the merge for the Human is weighed by the CLI alone',
  },
  'check-lists-equal': {
    side: 'hook', closedBy: 'checksProblem', slice: 'S5b',
    why: 'the hook judges the forge\'s rows with the default branch\'s policy and never compares the working copy\'s three check lists against it, so a checkout whose lists were relaxed meets the weaker authority by calling gh pr merge directly',
  },
  'host-merge-guard': {
    side: 'hook', closedBy: 'mergeGuard', slice: 'S14',
    why: 'the hook is the delivery path that capability names, so it cannot ask whether itself was delivered; the guard receipt is what makes that answerable, and until it lands a host that never ran the hook is caught by the CLI alone',
  },
};

const IGNORED = {
  planProblem: 'the review plan\'s own shape, inside the CLI\'s review-record judgement',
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
  owedProblem: 'what the record says is owed, inside that same judgement',
  headEntryProblem: 'why the head\'s own config could not be read, inside the head-policy row\'s judgement',
  closingProblems: 'the CLI\'s wrapper over closingTextsProblems and forgeClosingProblems, which the closing-words row names',
  mergeClosesProblem: 'the hook\'s wrapper over the same two, which that row names',
  noVerdict: 'the CLI\'s wording when a judge left no verdict',
  printVerdict: 'what the command prints',
  botProblem: 'the bot sentence the CLI reports; the bot check that decides sits inside trustVerdict, which the merge-trust row names',
  signoffVerdict: 'the sign-off sentences the CLI reports; the owed sign-off that decides is the owedLines the human-signoff row pins',
  baseMovedProblem: 'named by the merge-trust row through its deciding call shape, and reported separately in the advisory list',
  trustVerdict: 'named by the merge-trust row through its deciding call shape',
};

// Preconditions written as a comparison rather than a call, each of which must be placed in a row.
const INLINE = [/capabilities\?\.mergeGuard/u, /requiredChecks\.length/u, /author\.toLowerCase\(\)/u, /reviewComments/u];
const GATE_SHAPE = /(?:Problems?|Hold|Owed|Verdict|Held|Stands|Accepts)$/u;

const routesOf = (entry, side) => entry.routes?.[side] ?? ROUTES[side].entries;
// Every predicate the table names: a bare name, the call of a route-aware satisfier, and the identifiers inside a
// pinned call shape, so pinning a call site still counts as placing its predicate.
function wantNames() {
  const names = new Set();
  for (const want of PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook])) {
    if (typeof want === 'string') names.add(want);
    else if (want instanceof RegExp) for (const [, name] of want.source.matchAll(/([A-Za-z_$][\w$]*)\\\(/gu)) names.add(name);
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

test('every gate-shaped predicate one decision calls and the other does not is placed in a row or in IGNORED', () => {
  const { cli, hook } = sides();
  const named = wantNames();
  const oneSided = (side, other) => [...side.calls]
    .filter((name) => GATE_SHAPE.test(name) && !other.calls.has(name))
    .filter((name) => !named.has(name) && !Object.hasOwn(IGNORED, name));
  assert.deepEqual([...oneSided(cli, hook), ...oneSided(hook, cli)].sort(), [], 'add a PRECONDITIONS row naming what satisfies it on each authority, and wire the other authority too; or record in IGNORED why it is no precondition');
  const stale = Object.keys(IGNORED).filter((name) => (cli.calls.has(name) && hook.calls.has(name)) || (!cli.calls.has(name) && !hook.calls.has(name)));
  assert.deepEqual(stale, [], 'this name is no longer a one-sided gate-shaped call: take it off IGNORED');
  for (const why of Object.values(IGNORED)) assert.ok(why.length > 20, why);
});

test('every inline precondition is placed in a row, and every route of both authorities is covered by one', () => {
  const found = sides();
  const shapes = PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook]).filter((want) => want instanceof RegExp);
  assert.deepEqual(INLINE.filter((inline) => !shapes.some((shape) => shape.source.includes(inline.source))).map((shape) => shape.source), [], 'place this inline condition in a PRECONDITIONS row');
  for (const inline of INLINE) {
    const anywhere = Object.values(found).some((side) => Object.values(side.routes).some((route) => inline.test(route.text)));
    assert.ok(anywhere, `${inline.source} matches neither authority any more`);
  }
  // Every route is named by a row, so a route cannot lose its decision while another conceals it.
  for (const side of ['cli', 'hook']) {
    for (const entry of ROUTES[side].entries) {
      assert.ok(PRECONDITIONS.some((row) => routesOf(row, side).includes(entry)), `no row holds ${side} route ${entry} to anything`);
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
