// An unattended merge has two authorities, and they are independent on purpose: the CLI verdict
// (lib/pr-auto-merge.mjs gateVerdict, `aidrian pr auto-merge --check`) says whether a session may merge, and the hook
// rule (lib/rules/github/merge-review.mjs) decides whether the `gh pr merge` call executes at all, so the hook can deny
// without trusting the CLI. A session that skips the CLI meets the hook alone, so the hook is the last authority in the
// fail-closed path: a precondition the CLI holds and the hook does not is a precondition a model can walk around by not
// asking.
//
// This test enumerates the preconditions and fails when one is present in one path and absent in the other. It is a
// source ratchet, like test/forge-coupling.test.mjs and test/host-coupling.test.mjs: each precondition names the calls
// or the source shapes that satisfy it on each side, and an asymmetry must be recorded in GAPS with its reason and the
// slice that owns the fix. GAPS can only shrink — an entry that is satisfied on both sides is stale and fails here.
//
// The durable half is VOCABULARY: every precondition predicate the CLI authority exports, and every shared predicate
// either side reaches for, must be placed in the table. So the next precondition — the OpenCode guard receipt is the one
// coming — cannot be wired into one authority and left out of the other without failing this test.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const CLI = 'lib/pr-auto-merge.mjs';
const HOOK = 'lib/rules/github/merge-review.mjs';

// A file's code, without its comment lines and the text after ` // `: a comment may name a predicate it does not call.
const code = (text) => text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*|#)/u.test(line)).map((line) => line.replace(/\s\/\/ .*$/u, '')).join('\n');
const source = (file) => code(readFileSync(path.join(PLUGIN, file), 'utf8'));

// Whether `where` satisfies `want`: a bare name is a call of it, and a regular expression is a source shape, for a
// precondition the two authorities spell differently.
const holds = (where, want) => (want instanceof RegExp ? want.test(where) : new RegExp(String.raw`\b${want}\s*\(`, 'u').test(where));

// The preconditions of an unattended merge. `cli` and `hook` name what satisfies each on that side; an empty side is an
// asymmetry and must be in GAPS.
const PRECONDITIONS = [
  { id: 'team-allows', what: 'both branches allow auto-merge', cli: ['refusingBranches'], hook: ['refusingBranches'] },
  { id: 'machine-opted-in', what: 'this machine opted in, and a committed team default is not the machine\'s consent', cli: ['resolveAutoMerge', 'mergeSwitch'], hook: ['resolveAutoMerge', 'mergeSwitch'] },
  { id: 'required-checks-named', what: 'the default branch names github.requiredChecks', cli: [/policy\.requiredChecks\.length/u], hook: [/requiredChecks\.length/u] },
  { id: 'check-lists-equal', what: 'the working copy\'s three check lists are the default branch\'s, since aidrian pr checks reads the working copy', cli: ['checksProblem'], hook: [] },
  { id: 'state-dir-equal', what: 'the working copy\'s state.dir is the default branch\'s, since the review record is read from it', cli: ['stateDirProblem'], hook: [] },
  { id: 'guarded-paths', what: 'no changed file instructs an AI session or runs in CI, past the lifts', cli: ['pathsProblem', 'includesGuardedPaths', 'includesPolicyFiles'], hook: ['pathsProblem', 'includesGuardedPaths', 'includesPolicyFiles'] },
  { id: 'head-policy', what: 'the head commits no ceiling key of its own and is not behind its base', cli: ['headPolicyProblem'], hook: ['headPolicyProblem'] },
  { id: 'author-is-viewer', what: 'the pull request is the gh user\'s own', cli: [/author\.toLowerCase\(\) !== user\.toLowerCase\(\)/u], hook: [/author\.toLowerCase\(\) !== trail\.viewer\.toLowerCase\(\)/u] },
  { id: 'no-outsider', what: 'every commenter is a member of the repository or the configured reviewer bot', cli: ['isTrustedCommenter'], hook: ['isTrustedCommenter'] },
  { id: 'no-changes-requested', what: 'nobody\'s latest review requests changes', cli: ['changesRequested'], hook: ['changesRequested'] },
  { id: 'checks-ready', what: 'every check of the pinned head is finished and passing', cli: ['checksProblem'], hook: ['computeVerdict'] },
  { id: 'review-record', what: 'this machine\'s review record holds the outcome on exactly this head, with nothing owed', cli: ['reviewProblem'], hook: ['reviewProblem'] },
  { id: 'unattended-mark', what: 'whether a Human attends is read from the mark, not inferred', cli: ['readUnattendedMark'], hook: ['readUnattendedMark'] },
  { id: 'merge-trust', what: 'merge trust: the base has not moved, no merge queue entry, and the review bot passed this head', cli: ['baseMovedProblem', 'mergeQueueProblem', 'botProblem', 'trustVerdict'], hook: ['baseProblem', 'mergeQueueProblem', 'trustProblem'] },
  { id: 'human-signoff', what: 'no sign-off the Human owes on this head', cli: ['signoffVerdict', 'readHumanSignoffs'], hook: ['readHumanSignoffs'] },
  { id: 'closing-words', what: 'the merge closes no issue other than the run\'s own', cli: ['closingProblems'], hook: ['closingTextsProblem', 'forgeClosingProblem'] },
  { id: 'body-acceptance', what: 'no finding a residual line of the body accepted still holds the merge for the Human', cli: ['bodyProblem', 'acceptanceProblem', 'stepProblems'], hook: [] },
  { id: 'from-projects', what: 'a merge from another project is listed by both branches', cli: ['fromProjectsProblems'], hook: ['fromProjectsProblem'] },
  { id: 'policy-link', what: 'the pinned policy link of a cross-project merge', cli: ['policyLinkProblem'], hook: ['policyLinkProblem'] },
];

// The asymmetries this repository holds today, each with why it stands and the slice of
// 587-full-auto-mode-implementation.md that owns closing it. A line goes when its reason does: an entry satisfied on
// both sides fails as stale, so this list can only shrink.
const GAPS = {
  'check-lists-equal': {
    side: 'hook',
    closedBy: 'checksProblem',
    why: 'the hook reads the forge\'s rows through computeVerdict with the default branch\'s policy, and never compares the working copy\'s three check lists against it, so a checkout whose lists were relaxed meets the weaker authority by calling gh pr merge directly',
    slice: 'S5b',
  },
  'state-dir-equal': {
    side: 'hook',
    closedBy: 'stateDirProblem',
    why: 'the hook reaches the review record through its own reads and does not compare the working copy\'s state.dir with the default branch\'s, so a branch that points the record elsewhere is refused by the CLI alone',
    slice: 'S5b',
  },
  'body-acceptance': {
    side: 'hook',
    closedBy: 'bodyProblem',
    why: 'the hook holds the review record through reviewProblem and recordProblem and does not read the body\'s residual lines, so an accepted finding that holds the merge for the Human is weighed by the CLI alone',
    slice: 'S5b',
  },
};

// Every precondition predicate the CLI authority exports, plus the shared predicates either authority reaches for. A
// name here that the table does not place is a precondition nobody held the two authorities to.
function vocabulary(cli) {
  const exported = [...cli.matchAll(/^export (?:const|function\*?) ([a-zA-Z]+Problems?)\b/gmu)].map((match) => match[1]);
  const shared = ['resolveAutoMerge', 'computeVerdict', 'changesRequested', 'refusingBranches', 'isTrustedCommenter', 'mergeSwitch', 'readUnattendedMark', 'readHumanSignoffs'];
  return [...new Set([...exported, ...shared])];
}

// What each side of the table names, as bare predicate names.
const placed = () => new Set(PRECONDITIONS.flatMap(({ cli, hook }) => [...cli, ...hook]).filter((want) => typeof want === 'string'));

// Which side of `entry` the sources satisfy: every name a side lists is part of how that side enforces the
// precondition, so one of them going missing is an asymmetry, not a spelling difference covered by its siblings.
const satisfiedBy = (entry, cli, hook) => ({
  cli: entry.cli.length > 0 && entry.cli.every((want) => holds(cli, want)),
  hook: entry.hook.length > 0 && entry.hook.every((want) => holds(hook, want)),
});

test('every precondition of an unattended merge is consulted by both authorities, or recorded as a gap with its owner', () => {
  const cli = source(CLI);
  const hook = source(HOOK);
  const asymmetric = [];
  for (const entry of PRECONDITIONS) {
    const found = satisfiedBy(entry, cli, hook);
    if (found.cli && found.hook) continue;
    const gap = GAPS[entry.id];
    const missing = found.cli ? 'hook' : 'cli';
    if (!gap || gap.side !== missing) asymmetric.push(`${entry.id}: ${entry.what} — held by the ${found.cli ? 'CLI' : 'hook'} alone`);
  }
  assert.deepEqual(asymmetric, [], 'state the precondition once and have both authorities read it (docs/hooks.md#merge-guard), or record the gap in GAPS with its reason and owning slice');
});

test('the gap list only shrinks: an asymmetry that no longer holds comes off it', () => {
  const cli = source(CLI);
  const hook = source(HOOK);
  const stale = [];
  for (const [id, gap] of Object.entries(GAPS)) {
    const entry = PRECONDITIONS.find((each) => each.id === id);
    assert.ok(entry, `GAPS names ${id}, which is no precondition in the table`);
    assert.ok(typeof gap.why === 'string' && gap.why !== '', `${id}: a gap carries why it stands`);
    assert.match(gap.slice, /^S\d+[a-z]?$/u, `${id}: a gap names the slice that owns closing it`);
    // A gap names what closing it looks like on the missing side, because that side lists nothing yet: once that call
    // appears, the asymmetry is gone and the entry is stale. Without this an empty side could never read as closed.
    assert.ok(gap.closedBy, `${id}: a gap says what closing it looks like`);
    const found = satisfiedBy(entry, cli, hook);
    const missing = gap.side === 'hook' ? hook : cli;
    if ((found.cli && found.hook) || holds(missing, gap.closedBy)) stale.push(id);
  }
  assert.deepEqual(stale, [], 'both authorities hold this precondition now: take its entry out of GAPS');
});

test('every shared precondition predicate is placed in the table, so the next one cannot be wired into one authority alone', () => {
  const cli = source(CLI);
  const named = placed();
  // A predicate the table does not place at all: it holds some precondition, and nothing here holds the two sides to it.
  const unplaced = vocabulary(cli).filter((name) => !named.has(name) && holds(cli, name));
  assert.deepEqual(unplaced, [], 'add a PRECONDITIONS entry naming what satisfies it on each authority, and wire the hook too');
  // And the reverse: the hook reaching for a shared predicate the table never names.
  const hook = source(HOOK);
  const hookOnly = ['trustProblem', 'baseProblem', 'fromProjectsProblem', 'forgeClosingProblem', 'closingTextsProblem'].filter((name) => holds(hook, name) && !named.has(name));
  assert.deepEqual(hookOnly, [], 'the hook holds a precondition the table does not name');
});

test('the scan sees a predicate only where it is called, and a regular-expression shape only where it matches', () => {
  const sample = code(`// pathsProblem in a comment is no call\nconst a = 1; // refusingBranches(x)\nif (checksProblem(p, w, where)) return;\nconst why = labelOf(computeVerdict);\n`);
  assert.equal(holds(sample, 'checksProblem'), true, 'a call counts');
  assert.equal(holds(sample, 'pathsProblem'), false, 'a comment does not');
  assert.equal(holds(sample, 'refusingBranches'), false, 'a trailing comment does not');
  assert.equal(holds(sample, 'computeVerdict'), false, 'naming it without calling it does not');
  assert.equal(holds(sample, /labelOf\(computeVerdict\)/u), true, 'a source shape matches where it is written');
  // The table itself is well formed: one entry an id, each side a list, and every entry a sentence.
  assert.equal(new Set(PRECONDITIONS.map((entry) => entry.id)).size, PRECONDITIONS.length, 'every precondition has an id of its own');
  for (const entry of PRECONDITIONS) {
    assert.match(entry.id, /^[a-z][a-z-]*$/u);
    assert.ok(entry.what.length > 10, entry.id);
    assert.ok(Array.isArray(entry.cli) && Array.isArray(entry.hook), entry.id);
    assert.ok(entry.cli.length + entry.hook.length > 0, entry.id);
  }
});
