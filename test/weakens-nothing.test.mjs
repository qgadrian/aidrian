import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's substitute for the Human's harness-config sign-off (lib/review/weakens-nothing.mjs): a config change
// that only appends review.visual targets or adds review.flows entries, with allow-listed fields, weakens nothing, so
// the flow's reviewer signs it where a command of the project's review kept it the Human's.

import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { flowsFloor } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { harnessSignoff } from '../plugins/aidrian/lib/review/step.mjs';
import { FLOW_FIELDS, policySubstitute, POLICY_SUBSTITUTE, stepSubstitute, TARGET_FIELDS, weakensNothing } from '../plugins/aidrian/lib/review/weakens-nothing.mjs';
import { check } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { CHECKS, cliForge, configOf, forged, HEAD, repo, TEAM, trailOf, treeOf } from './merge-trust-fixture.mjs';

const LIFTED = { ...TEAM, includeGuardedPaths: true, includePolicyFiles: true };
const TARGET = { files: ['src/home/**'], routes: ['/'] };
const VISUAL = { platform: 'web', targets: [TARGET], viewports: [390], login: 'node scripts/login.mjs' };
const FLOW = { files: ['src/pay/**'], signoff: 'reviewer', invariants: [{ id: 'p1', text: 'a payment is never charged twice' }] };
// The team's config: the policy-file lift, full autonomy allowed, and a visual login, a command of the project's review.
const team = (extra = {}) => configOf({ github: { ...CHECKS, autoMerge: LIFTED, reviewer: 'chatgpt-codex-connector[bot]' }, autonomy: { full: { allow: true } }, review: { visual: VISUAL, flows: { pay: FLOW } }, ...extra });
const withTargets = (config, ...targets) => ({ ...config, review: { ...config.review, visual: { ...config.review.visual, targets: [...config.review.visual.targets, ...targets] } } });
const withFlows = (config, flows) => ({ ...config, review: { ...config.review, flows: { ...config.review.flows, ...flows } } });
const ON = { on: true, why: 'on' };
const BASE = 'b'.repeat(40);
const decide = (change, { autonomy = ON, configs = [team(), team()], files = [{ path: '.aidrian/config.json' }] } = {}) =>
  policySubstitute({ autonomy, configs, change: { base: team(), head: change }, files, head: HEAD, base: BASE });

test('the allow-lists name only fields that run no command and point no login', () => {
  assert.deepEqual(TARGET_FIELDS, ['files', 'routes', 'routeFrom', 'locales']);
  assert.deepEqual(FLOW_FIELDS, ['files', 'added', 'tests', 'checks', 'invariants', 'require', 'signoff', 'content']);
});

test('weakensNothing passes only appended visual targets and added flows, each with allow-listed fields', () => {
  const base = team();
  assert.deepEqual(weakensNothing(base, base), { targets: [], flows: [] }, 'no change');
  assert.deepEqual(weakensNothing(base, withTargets(base, { files: ['src/cart/**'], routes: ['/cart'] })), { targets: [1], flows: [] });
  assert.deepEqual(weakensNothing(base, withFlows(base, { refunds: { ...FLOW, files: ['src/refund/**'], signoff: 'human' } })), { targets: [], flows: ['refunds'] }, 'a flow the Human signs, stricter');
  // Key order is no difference.
  const reordered = JSON.parse(JSON.stringify({ review: base.review, github: base.github, state: base.state, autonomy: base.autonomy, version: 1 }));
  assert.deepEqual(weakensNothing(base, reordered), { targets: [], flows: [] });
  const fails = (head, pattern, message) => assert.match(weakensNothing(base, head).problem ?? '', pattern, message);
  fails(withTargets(base, { ...TARGET, base: 'guest' }), /review\.visual\.targets\[1\] sets "base"/u, 'a target that picks the login\'s base');
  fails(withTargets(base, { ...TARGET, variants: ['admin'] }), /sets "variants"/u, 'a target that picks a signed-in variant');
  fails(withTargets(base, { ...TARGET, preview: 'npm run evil' }), /sets "preview"/u, 'a field no target has');
  fails({ ...base, review: { ...base.review, visual: { ...VISUAL, targets: [{ ...TARGET, routes: ['/x'] }, TARGET] } } }, /changes review\.visual\.targets\[0\]\.routes\[0\]/u, 'an existing target changed');
  fails({ ...base, review: { ...base.review, visual: { ...VISUAL, targets: [] } } }, /removes an entry of review\.visual\.targets/u, 'a target removed');
  fails({ ...base, review: { ...base.review, visual: { ...VISUAL, targets: [{ files: ['src/x/**'], routes: ['/x'] }, TARGET] } } }, /changes review\.visual\.targets\[0\]/u, 'an entry put before the existing ones');
  fails({ ...base, review: { ...base.review, flows: {} } }, /removes review\.flows\.pay/u, 'a flow removed');
  fails(withFlows(base, { pay: { ...FLOW, files: ['src/pay/charge.js'] } }), /changes review\.flows\.pay\.files\[0\]/u, 'an existing flow narrowed');
  fails(withFlows(base, { lint: { files: ['src/**'], command: ['node', 'lint.mjs'] } }), /review\.flows\.lint sets "command"/u, 'a new flow with a command');
  fails({ ...base, review: { ...base.review, visual: { ...VISUAL, login: 'node other.mjs' } } }, /changes review\.visual\.login/u, 'the login command');
  fails({ ...base, review: { ...base.review, planCommand: 'node plan.mjs' } }, /changes review\.planCommand/u, 'another review key');
  fails({ ...base, github: { ...base.github, requiredChecks: [] } }, /changes github\.requiredChecks/u, 'a required check');
  fails({ ...base, solo: true }, /changes solo/u, 'a ceiling key');
  fails({ ...base, autonomy: { full: { allow: false } } }, /changes autonomy\.full\.allow/u, 'another ceiling key');
});

test('policySubstitute stands only with full autonomy on, the review bot set, the lift on both branches, and a change that weakens nothing', () => {
  const appended = withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] });
  assert.deepEqual(decide(appended), { substitute: { kind: POLICY_SUBSTITUTE, head: HEAD, base: BASE, targets: [1], flows: [] } });
  assert.match(decide(appended, { autonomy: { on: false, why: 'this machine has not opted in' } }).problem, /full autonomy is off \(this machine has not opted in\)/u);
  const unbotted = team({ github: { ...CHECKS, autoMerge: LIFTED, reviewer: null } });
  assert.match(decide(appended, { configs: [unbotted, team()] }).problem, /no review bot is set/u, 'reviewer null on the default branch');
  assert.match(decide(appended, { configs: [team(), { ...unbotted, github: { ...unbotted.github, reviewer: '' } }] }).problem, /no review bot is set/u, 'none on the base');
  const unlifted = team({ github: { ...team().github, autoMerge: { ...TEAM, includeGuardedPaths: true } } });
  assert.match(decide(appended, { configs: [team(), unlifted] }).problem, /includePolicyFiles/u);
  assert.match(decide(appended, { files: [{ path: '.aidrian.json' }] }).problem, /the pointer file/u);
  assert.match(decide(appended, { files: [{ path: 'scripts/login.mjs' }] }).problem, /"scripts\/login\.mjs", which a command of the project's review names/u, 'the login script');
  assert.match(decide(withTargets(team(), { ...TARGET, base: 'guest' })).problem, /sets "base"/u);
  assert.match(policySubstitute({ autonomy: ON, configs: [team()], change: 'the config at the head cannot be read', files: [] }).problem, /cannot be read/u);
});

test('merge trust`s floor lifts the harness-config sign-off a command asks for only on a substitute; a cited doc and a human flow still ask', () => {
  const files = [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }];
  const floor = (substitute, more = []) => flowsFloor({ files: [...files, ...more], configs: [team(), team()], substitute });
  assert.deepEqual([...floor(null).flows], ['harness-config'], 'today: the command keeps it the Human\'s');
  const stood = floor({ substitute: { kind: POLICY_SUBSTITUTE } });
  assert.deepEqual([[...stood.flows], stood.substituted], [[], true]);
  assert.match(floor({ problem: 'it changes solo', autonomy: true }).reasons.get('harness-config'), /full autonomy's policy check did not stand in for the Human: it changes solo/u);
  const cited = { ...team(), review: { ...team().review, flows: { pay: { ...FLOW, signoff: 'human', invariants: [{ id: 'p1', text: 'once', cite: 'docs/pay.md#once' }] } } } };
  assert.deepEqual([...flowsFloor({ files: [...files, { path: 'docs/pay.md', changeType: 'MODIFIED' }], configs: [cited], substitute: { substitute: {} } }).flows].sort(), ['harness-config', 'pay'], 'a cited doc, and the human flow a command may select');
});

test('the review step lets the reviewer sign harness-config on a substitute, and keeps the Human without one', () => {
  const changes = [{ file: '.aidrian/config.json', status: 'M' }];
  const ask = (substitute) => harnessSignoff({ changes, committed: team(), config: '.aidrian/config.json', substitute });
  assert.equal(ask(null), 'human');
  assert.equal(ask({ problem: 'full autonomy is off' }), 'human');
  assert.equal(ask({ substitute: { kind: POLICY_SUBSTITUTE } }), 'reviewer');
});

test('the review step decides the substitute from the merge base and the head as git holds them, and the record keeps it', () => {
  const texts = { [BASE]: JSON.stringify(team()), [HEAD]: JSON.stringify(withFlows(team(), { refunds: { files: ['src/refund/**'] } })) };
  const decided = (autonomy, extra = {}) => stepSubstitute({
    autonomy: () => autonomy, committed: team(), changes: [{ file: '.aidrian/config.json', status: 'M' }], readAt: (commit) => texts[commit] ?? null, base: BASE, head: HEAD, file: '.aidrian/config.json', ...extra,
  });
  const stood = decided(ON);
  assert.deepEqual(stood, { substitute: { kind: POLICY_SUBSTITUTE, head: HEAD, base: BASE, targets: [], flows: ['refunds'] } });
  let asked = false;
  assert.equal(stepSubstitute({ autonomy: () => (asked = true), committed: configOf(), changes: [], readAt: () => null, base: BASE, head: HEAD, file: '.aidrian/config.json' }), null, 'no command, nothing to stand in for');
  assert.equal(asked, false, 'and full autonomy is not read');
  assert.match(decided({ on: false, why: 'off' }).problem, /full autonomy is off/u);
  assert.match(decided(ON, { readAt: (commit) => (commit === HEAD ? '{ broken' : texts[BASE]) }).problem, /does not parse|has an error/u, 'a head config that does not parse');
  // A new target the schema refuses drops the whole visual group, so a config with an error never passes.
  texts[HEAD] = JSON.stringify(withTargets(team(), { files: ['src/cart/**'] }));
  assert.match(decided(ON).problem, /has an error/u);
  // The posted record keeps the entry.
  const state = { ...emptyState(7, 'o/r'), substitutes: [stood.substitute] };
  assert.deepEqual(postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, names: [] }).copy.substitutes, [stood.substitute]);
});

// The gate and the merge guard, for a session no Human attends, on a pull request that appends a visual target.
function gate(t, r, project, options) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const { forge } = cliForge(r.text, options);
  const code = runAutoMerge(['7', '--json'], project, { forge, unattended: () => true });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')) };
}
const guardForge = (base, head) => () => ({
  repository: () => ({ default_branch: 'main' }),
  compare: () => ({ behind_by: 0 }),
  tree: (repoName, sha) => treeOf(sha),
  contents: (repoName, file, ref) => {
    if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
    return { type: 'file', encoding: 'base64', content: Buffer.from(ref === HEAD ? head : base).toString('base64') };
  },
  reviewTrail: () => trailOf(base, { files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }] }),
});
const guard = (r, head) => {
  const at = Date.now();
  return check(`gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}`, {
    cwd: r.dir, env: {}, input: { session_id: 'unattended-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD }), unattendedMark: () => ({ root: r.dir }),
    trustForge: guardForge(r.text, head), startedAt: at, now: () => at,
  });
};
const optIn = (r, enabled) => {
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' }, autonomy: { full: { enabled } } }));
  return projectAt(r.dir);
};

test('a pull request that only appends a visual target merges unattended under full autonomy, and waits for the Human without it', (t) => {
  const r = repo(t, team());
  r.record(forged());
  const file = '.aidrian/config.json';
  const trail = trailOf(r.text, { files: [{ path: file, changeType: 'MODIFIED' }] });
  const head = JSON.stringify(withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] }));
  const on = optIn(r, true);
  const passed = gate(t, r, on, { files: [file], trail, head });
  assert.equal(passed.code, 0, passed.result.why);
  assert.deepEqual(passed.result.substitutes, [{ kind: POLICY_SUBSTITUTE, head: HEAD, base: 'b'.repeat(40), targets: [1], flows: [] }]);
  assert.equal(guard(r, head), null, 'the guard');
  // The line names it.
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  runAutoMerge(['7', '--check'], on, { forge: cliForge(r.text, { files: [file], trail, head }).forge, unattended: () => true });
  t.mock.restoreAll();
  assert.match(lines[0], /^auto-merge allowed for #7 at abcdef1 with policy-weakens-nothing in place of the Human's harness-config sign-off \(from base bbbbbbb, 1 visual target and no flow added\)/u);
  // A new target that picks the login's base, still the Human's in the gate and the guard.
  const based = JSON.stringify(withTargets(team(), { ...TARGET, base: 'guest' }));
  const waits = gate(t, r, on, { files: [file], trail, head: based });
  assert.deepEqual([waits.code, waits.result.reason, waits.result.trust, waits.result.flow], [1, 'trust', 'signoff', 'harness-config']);
  assert.match(waits.result.why, /full autonomy's policy check did not stand in for the Human: the new review\.visual\.targets\[1\] sets "base"/u);
  assert.match(guard(r, based) ?? '', /flow harness-config needs the Human's sign-off/u, 'the guard');
  // A ceiling key is still refused by the paths check, whatever the substitute.
  const ceiling = JSON.stringify({ ...withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] }), solo: true });
  assert.deepEqual([gate(t, r, on, { files: [file], trail, head: ceiling }).result.reason], ['paths']);
  // Full autonomy off on this machine: the same append waits for the Human, as before.
  const off = optIn(r, false);
  const held = gate(t, r, off, { files: [file], trail, head });
  assert.deepEqual([held.code, held.result.reason, held.result.flow], [1, 'trust', 'harness-config']);
  assert.equal(held.result.substitutes, undefined);
  assert.match(guard(r, head) ?? '', /flow harness-config needs the Human's sign-off/u, 'the guard');
});

test('with no review bot set, the substitute never stands', (t) => {
  const config = team({ github: { ...CHECKS, autoMerge: LIFTED, reviewer: null } });
  const r = repo(t, config);
  r.record(forged());
  const file = '.aidrian/config.json';
  const head = JSON.stringify(withTargets(config, { files: ['src/cart/**'], routes: ['/cart'] }));
  const held = gate(t, r, optIn(r, true), { files: [file], trail: trailOf(r.text, { files: [{ path: file, changeType: 'MODIFIED' }] }), head });
  assert.deepEqual([held.code, held.result.reason, held.result.trust], [1, 'trust', 'bot']);
  assert.equal(held.result.substitutes, undefined);
});
