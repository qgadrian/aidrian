import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's substitute for the Human's harness-config sign-off (lib/review/weakens-nothing.mjs): a config change
// that only appends review.visual targets or adds review.flows entries, with allow-listed fields, weakens nothing, so
// the flow's reviewer signs it where a command of the project's review kept it the Human's.

import { configFromText } from '../plugins/aidrian/lib/config.mjs';
import { knownPrefix } from '../plugins/aidrian/lib/git.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { fileAt, repoChangedPaths, repoChangedPathsArgs } from '../plugins/aidrian/lib/review/diff.mjs';
import { flowsFloor, recordHumanSignoff, substituteStood } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { harnessSignoff, recordedSubstitute, stepSubstituteOf, SUBSTITUTE_READS } from '../plugins/aidrian/lib/review/step.mjs';
import { commandWords, FLOW_FIELDS, policySubstitute, POLICY_SUBSTITUTE, policySubstituteFor, stepSubstitute, TARGET_FIELDS, weakensNothing, wordPath } from '../plugins/aidrian/lib/review/weakens-nothing.mjs';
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
const CONFIG = '.aidrian/config.json';
const decide = (change, { autonomy = ON, configs = [team(), team()], files = [{ path: CONFIG }], policyFiles = [CONFIG] } = {}) =>
  policySubstitute({ autonomy, configs, change: { base: team(), head: change }, files, configFile: CONFIG, policyFiles, head: HEAD, base: BASE });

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
  assert.match(decide(appended, { files: [{ path: CONFIG }, { path: 'scripts/login.mjs' }] }).problem, /"scripts\/login\.mjs", which a command of the project's review names/u, 'the login script');
  assert.match(decide(withTargets(team(), { ...TARGET, base: 'guest' })).problem, /sets "base"/u);
  assert.match(policySubstitute({ autonomy: ON, configs: [team()], change: 'the config at the head cannot be read', files: [{ path: CONFIG }], configFile: CONFIG }).problem, /cannot be read/u);
});

test('policySubstitute never stands for a config the pull request leaves as it is, or beside another policy file it changes', () => {
  // The same config on both sides: an ordinary pull request keeps the Human's sign-off.
  assert.match(decide(team()).problem, /adds no review\.visual\.targets entry and no review\.flows entry to \.aidrian\/config\.json/u, 'an unchanged config');
  const reordered = JSON.parse(JSON.stringify({ review: team().review, version: 1, state: team().state, github: team().github, autonomy: team().autonomy }));
  assert.match(decide(reordered).problem, /adds no review\.visual\.targets entry/u, 'a config whose keys only moved');
  const appended = withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] });
  assert.match(decide(appended, { files: [{ path: 'src/app.js' }] }).problem, /does not change "\.aidrian\/config\.json"/u, 'the config not among the changed files');
  // Any other policy file, at any depth, or one the gate read its policy from.
  for (const other of ['packages/web/.aidrian/config.json', '.aidrian.local.json', 'sub/.aidrian.json', '.aidrian', 'packages/web/.AIDRIAN/Config.json']) {
    assert.match(decide(appended, { files: [{ path: CONFIG }, { path: other }] }).problem ?? '', /a policy file the check does not compare/u, other);
  }
  assert.match(decide(appended, { files: [{ path: CONFIG }, { path: 'custom/config.json' }], policyFiles: [CONFIG, 'custom/config.json'] }).problem, /"custom\/config\.json", a policy file the check does not compare/u, 'a config the gate read');
  // The config itself, by its fold, is the one compared.
  assert.ok(decide(appended, { files: [{ path: '.AIDRIAN/config.json' }] }).substitute, 'the compared config by another case');
});

test('policySubstituteFor and stepSubstitute read nothing for a pull request that leaves the config alone', () => {
  const policies = { policy: team(), basePolicy: team(), policyFiles: [CONFIG], configFile: CONFIG, main: 'main' };
  const forge = new Proxy({}, { get: () => () => assert.fail('the forge is read') });
  assert.equal(policySubstituteFor({ forge, pr: { repo: 'acme/notes', host: 'github.com', head: HEAD, base: 'main', baseOid: BASE }, policies, project: null, files: [{ path: 'src/app.js' }] }), null);
  let asked = false;
  assert.equal(stepSubstitute({ autonomy: () => (asked = true), committed: team(), wholeChange: () => ({ prefix: '', files: [{ path: 'src/app.js' }] }), readAt: () => assert.fail('git is read'), base: BASE, head: HEAD, file: CONFIG }), null);
  assert.equal(asked, false);
});

test('command words keep each exec argument whole, resolve dots, and refuse a shell line they cannot read', () => {
  assert.deepEqual(commandWords({ reviewers: { lint: { command: ['node', 'scripts/my review.mjs', '--config=./lint/rules.json'] } } }).words,
    ['node', 'scripts/my review.mjs', '--config=./lint/rules.json', './lint/rules.json']);
  assert.deepEqual(commandWords({ visual: { login: 'node  scripts/login.mjs\tBASE=guest' } }).words, ['node', 'scripts/login.mjs', 'BASE=guest', 'guest']);
  for (const line of ['node "scripts/my login.mjs"', 'node scripts/my\\ login.mjs', 'node $LOGIN', 'node scripts/*.mjs', 'node $(cat x)', 'node `x`', 'node x > out', 'a; b', 'a && b', 'node x\nnode y', 'node ~/x', 'node {a,b}.mjs']) {
    assert.equal(typeof commandWords({ planCommand: line }).unreadable, 'string', line);
  }
  assert.equal(wordPath('./scripts//login.mjs'), 'scripts/login.mjs');
  assert.equal(wordPath('scripts/../.aidrian/config.json'), '.aidrian/config.json');
  assert.equal(wordPath('Scripts/'), 'scripts');
  assert.equal(wordPath('.'), '', 'the project folder holds every file');
  assert.equal(wordPath('../x.mjs'), null);
  assert.equal(wordPath('a/../../x'), null);
  assert.equal(wordPath('/abs/x.mjs'), null);
});

test('policySubstitute keeps the Human for a review command that runs a shell, a launcher, or inline code', () => {
  const appended = withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] });
  const withReview = (review) => ({ ...team(), review: { ...team().review, ...review } });
  const files = [{ path: CONFIG }, { path: 'scripts/review.mjs' }];
  const exec = (command) => withReview({ reviewers: { lint: { command } } });
  const refused = (config, pattern, message) => assert.match(decide(appended, { configs: [config, config], files }).problem ?? '', pattern, message);
  // A shell's command line is one argument the words cannot read: `scripts/review.mjs` changes inside it.
  for (const command of [
    ['sh', '-c', 'node scripts/review.mjs'], ['/bin/bash', '-c', 'node scripts/review.mjs'], ['/usr/local/bin/zsh', '-lc', 'x'], ['dash', 'x'], ['fish', '-c', 'x'], ['bash5', '-c', 'x'], ['C:\\Windows\\cmd.exe', '/c', 'x'],
    ['timeout', '60', 'ksh', '-c', 'x'], ['env', '-S', 'node scripts/review.mjs'], ['env', 'node', 'x.mjs'], ['xargs', 'node'],
    ['npm', 'run', 'review'], ['npx', 'review'], ['pnpm', 'review'], ['yarn', 'review'], ['bunx', 'review'], ['make', 'review'], ['awk', '{ system("x") }'],
  ]) refused(exec(command), /runs "[^"]+", which takes a command line or a script the words do not show, so the files it reads cannot be told/u, JSON.stringify(command));
  for (const command of [
    ['node', '-e', 'require("./scripts/review.mjs")'], ['node', '--eval=import("./scripts/review.mjs")'], ['/usr/bin/node22', '-pe', 'x'], ['node', '--print', 'x'], ['deno', 'eval', 'x'],
    ['python3.12', '-c', 'import x'], ['python', '-Bc', 'x'], ['ruby', '-e', 'load "x"'], ['perl', '-ne', 'x'], ['php', '-r', 'x'], ['osascript', '-e', 'x'],
    // Code attached to its flag, in the same word: with punctuation, with whitespace, letters alone, and a long flag's.
    ['python', '-c\'print(open("scripts/review.mjs").read())\''], ['python3', '-cimport scripts.review'], ['python', '-Bcimport scripts.review'],
    ['python', '-cprint'], ['ruby', '-eload'], ['node', '-pprocess'], ['node', '--eval=x'], ['node', '--print=x'], ['perl', '-Eexit'],
  ]) refused(exec(command), /runs ".+" with ".+", which takes code the words do not show, so the files it reads cannot be told/u, JSON.stringify(command));
  // An exec word with a character a shell gives a meaning may be code, whatever its program: the check cannot read it.
  for (const command of [['tsx', '-e', 'import("./scripts/review.mjs")'], ['tool', '--input=$(cat scripts/review.mjs)'], ['tool', 'scripts/*.mjs'], ['tool', 'a;b'], ['tool', 'line\nnext'], ['tool', 'C:\\x']]) {
    refused(exec(command), /holds the word ".+", with a character a shell gives a meaning, which may be code, so the files it names cannot be told/u, JSON.stringify(command));
  }
  // A shell line gets the same refusal, as a launcher in the plan command or inline code in the login.
  refused(withReview({ planCommand: 'npm run plan' }), /"npm run plan", runs "npm"/u, 'a launcher on a shell line');
  refused(withReview({ visual: { ...VISUAL, login: 'node -e x' } }), /"node -e x", runs "node" with "-e"/u, 'inline code on a shell line');
  // A program that runs the file its words name is read as before, a flag another letter starts included.
  for (const command of [['node', 'scripts/other.mjs'], ['python3', 'tools/review.py', '-e', 'x'], ['node', '--require', './tools/hook.mjs', 'tools/review.mjs'], ['python', '-Wignore', 'tools/review.py'], ['node', '--experimental-vm-modules', 'tools/review.mjs']]) {
    assert.ok(decide(appended, { configs: [exec(command), exec(command)], files }).substitute, JSON.stringify(command));
  }
});

test('policySubstitute keeps the Human when a review command names a changed file, however it spells it', () => {
  const appended = withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] });
  const withReview = (review) => ({ ...team(), review: { ...team().review, ...review } });
  const refused = (review, changed, pattern, message) => {
    const config = withReview(review);
    assert.match(decide(appended, { configs: [config, config], files: [{ path: CONFIG }, ...changed.map((each) => ({ path: each }))] }).problem ?? '', pattern, message);
  };
  refused({ reviewers: { lint: { command: ['node', 'scripts/my review.mjs'] } } }, ['scripts/my review.mjs'], /"scripts\/my review\.mjs", which a command of the project's review names/u, 'an exec argument with a space');
  refused({ visual: { ...VISUAL, login: 'node scripts/../scripts/login.mjs' } }, ['scripts/login.mjs'], /"scripts\/login\.mjs", which a command/u, 'a path through ..');
  refused({ visual: { ...VISUAL, login: 'node ./tools//' } }, ['tools/login.mjs'], /"tools\/login\.mjs", which a command/u, 'a folder');
  refused({ planCommand: 'node plan.mjs --rules=rules/review.json' }, ['rules/review.json'], /"rules\/review\.json", which a command/u, 'a flag value');
  refused({ visual: { ...VISUAL, login: 'node .' } }, [], /"\.aidrian\/config\.json", which a command of the project's review names as "\."/u, 'the project folder');
  refused({ visual: { ...VISUAL, login: 'node ../login.mjs' } }, [], /names "\.\.\/login\.mjs", a path outside the project's folder/u, 'outside the folder');
  refused({ visual: { ...VISUAL, login: 'node "scripts/my login.mjs"' } }, [], /holds a character a shell gives a meaning/u, 'a quoted path');
  refused({ visual: { ...VISUAL, preview: 'npm run dev -- --config $CONFIG' } }, [], /holds a character a shell gives a meaning/u, 'a variable');
  // A command that names no changed file still lets the substitute stand.
  const plain = withReview({ reviewers: { lint: { command: ['node', 'scripts/my review.mjs'] } } });
  assert.ok(decide(appended, { configs: [plain, plain] }).substitute);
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
    autonomy: () => autonomy, committed: team(), wholeChange: () => ({ prefix: '', files: [{ path: '.aidrian/config.json' }] }), readAt: (commit) => texts[commit] ?? null, base: BASE, head: HEAD, file: '.aidrian/config.json', ...extra,
  });
  const stood = decided(ON);
  assert.deepEqual(stood, { substitute: { kind: POLICY_SUBSTITUTE, head: HEAD, base: BASE, targets: [], flows: ['refunds'] } });
  let asked = false;
  assert.equal(stepSubstitute({ autonomy: () => (asked = true), committed: configOf(), wholeChange: () => assert.fail('git is read'), readAt: () => null, base: BASE, head: HEAD, file: '.aidrian/config.json' }), null, 'no command, nothing to stand in for');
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

test('the review step weighs the pull request`s whole change in the whole repository, never its own scoped list', () => {
  const texts = { [BASE]: JSON.stringify(team()), [HEAD]: JSON.stringify(withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] })) };
  // `changes` is the step's own list, which holds the config alone: the check must not trust it.
  const decided = (wholeChange) => stepSubstitute({
    autonomy: () => ON, committed: team(), changes: [{ file: CONFIG, status: 'M' }], wholeChange, readAt: (commit) => texts[commit] ?? null, base: BASE, head: HEAD, file: CONFIG,
  });
  const whole = (prefix, ...paths) => () => ({ prefix, files: paths.map((each) => ({ path: each })) });
  assert.deepEqual(decided(whole('app/', 'app/.aidrian/config.json')).substitute?.targets, [1], 'a project below the top stands on its own config');
  // A project in app/, whose step lists only its own folder: a sibling project's policy file still counts.
  assert.match(decided(whole('app/', 'app/.aidrian/config.json', 'web/.aidrian/config.json')).problem ?? '', /"web\/\.aidrian\/config\.json", a policy file the check does not compare/u, 'a sibling project');
  assert.match(decided(whole('app/', 'app/.aidrian/config.json', 'app/scripts/login.mjs')).problem ?? '', /"app\/scripts\/login\.mjs", which a command of the project's review names as "scripts\/login\.mjs"/u, 'a command script, from the top');
  // A merge from the base the step reviews by its own changes: a script an earlier commit changed still counts.
  assert.match(decided(whole('', CONFIG, 'scripts/login.mjs')).problem ?? '', /"scripts\/login\.mjs", which a command/u, 'a merge from the base');
  // A whole list git cannot give grants no substitute.
  assert.match(decided(() => { throw new Error('git diff failed'); }).problem ?? '', /whole change could not be read from git \(git diff failed\), so no substitute stands/u);
  assert.match(decided(() => ({ prefix: null, files: [{ path: CONFIG }] })).problem ?? '', /whole change could not be read/u, 'no project folder');
});

test('the review step wires its policy check to git`s whole-repository list by base and head, never its scoped list', () => {
  // The git read: from the top of the repository whatever the project's folder or the user's diff.relative, by the two commits.
  const args = repoChangedPathsArgs(BASE, HEAD);
  assert.ok(args.includes('--no-relative') && !args.includes('--relative'), JSON.stringify(args));
  assert.deepEqual(args.slice(0, 1).concat(args.slice(-2)), ['diff', BASE, HEAD]);
  // prepareStep's reads are git's: the whole-repository list and the project's folder from the top.
  assert.equal(SUBSTITUTE_READS.paths, repoChangedPaths);
  assert.equal(SUBSTITUTE_READS.prefix, knownPrefix);
  assert.equal(SUBSTITUTE_READS.fileAt, fileAt);
  // The wiring asks the whole-repository read for the merge base and the head, and decides on what it gives.
  const texts = { [BASE]: JSON.stringify(team()), [HEAD]: JSON.stringify(withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] })) };
  const calls = [];
  const reads = (files) => ({
    prefix: (root) => (calls.push(['prefix', root]), 'app/'),
    paths: (root, from, to) => (calls.push(['paths', root, from, to]), files.map((each) => ({ path: each }))),
    fileAt: (root, commit, file) => (calls.push(['fileAt', root, commit, file]), texts[commit] ?? null),
  });
  const project = { paths: { config: CONFIG } };
  const decided = (files) => stepSubstituteOf({ root: '/repo/app', base: BASE, head: HEAD, project, committed: team(), autonomy: () => ON }, reads(files));
  assert.deepEqual(decided(['app/.aidrian/config.json']).substitute?.targets, [1]);
  assert.deepEqual(calls.slice(0, 2), [['prefix', '/repo/app'], ['paths', '/repo/app', BASE, HEAD]]);
  assert.match(decided(['app/.aidrian/config.json', 'web/.aidrian/config.json']).problem ?? '', /"web\/\.aidrian\/config\.json", a policy file the check does not compare/u, 'a sibling project keeps the Human');
  // prepareStep reaches the check only through stepSubstituteOf, which takes no list of changes.
  const source = readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/lib/review/step.mjs'), 'utf8');
  assert.equal(source.match(/\bstepSubstitute\(/gu)?.length, 1, 'stepSubstitute is called once, inside stepSubstituteOf');
  assert.match(stepSubstituteOf.toString(), /\bstepSubstitute\(/u);
  assert.match(source, /const substitute = stepSubstituteOf\(\{\n\s+root, base, head, project, committed,\n/u, 'prepareStep wires stepSubstituteOf with its default reads');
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
const guardForge = (base, head, files = [CONFIG]) => () => ({
  repository: () => ({ default_branch: 'main' }),
  compare: () => ({ behind_by: 0 }),
  tree: (repoName, sha) => treeOf(sha),
  contents: (repoName, file, ref) => {
    if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
    return { type: 'file', encoding: 'base64', content: Buffer.from(ref === HEAD ? head : base).toString('base64') };
  },
  reviewTrail: () => trailOf(base, { files: files.map((each) => ({ path: each, changeType: 'MODIFIED' })), filesTotal: files.length }),
});
const guard = (r, head, files) => {
  const at = Date.now();
  return check(`gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}`, {
    cwd: r.dir, env: {}, input: { session_id: 'unattended-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD }), unattendedMark: () => ({ root: r.dir }),
    trustForge: guardForge(r.text, head, files), startedAt: at, now: () => at,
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

test('the gate names the substitute from the record its trust verdict read, not a later one', (t) => {
  const r = repo(t, team());
  r.record(forged());
  const file = '.aidrian/config.json';
  const head = JSON.stringify(withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] }));
  // While the gate reads the review trail, after it read the record, a concurrent review rewrites the record to name
  // harness-config for the Human's sign-off on this head.
  const trail = () => {
    r.record((state) => {
      forged()(state);
      state.signoffable = { head: HEAD, flows: ['harness-config'] };
    });
    return trailOf(r.text, { files: [{ path: file, changeType: 'MODIFIED' }] });
  };
  const passed = gate(t, r, optIn(r, true), { files: [file], trail, head });
  assert.equal(passed.code, 0, passed.result.why);
  assert.deepEqual(passed.result.substitutes, [{ kind: POLICY_SUBSTITUTE, head: HEAD, base: 'b'.repeat(40), targets: [1], flows: [] }], 'the verdict used the substitute, so the audit names it');
});

// A team whose existing flow cites a doc: a change to that doc keeps harness-config the Human's, substitute or not.
const citedTeam = () => withFlows(team(), { pay: { ...FLOW, invariants: [{ id: 'p1', text: 'once', cite: 'docs/pay.md#once' }] } });
const STOOD = { substitute: { kind: POLICY_SUBSTITUTE, head: HEAD, base: BASE, targets: [1], flows: [] } };

test('the record and the gate name the substitute only where it changed who signs harness-config', () => {
  const changes = [{ file: CONFIG, status: 'M' }];
  const harness = [{ id: 'harness-config' }];
  const recorded = (extra) => recordedSubstitute({ flows: harness, changes, committed: team(), config: CONFIG, substitute: STOOD, ...extra });
  assert.deepEqual(recorded(), STOOD.substitute);
  assert.equal(recorded({ flows: [{ id: 'pay' }] }), null, 'no harness-config flow in the plan');
  assert.equal(recorded({ substitute: { problem: 'it changes solo', autonomy: true } }), null, 'no substitute');
  assert.equal(recorded({ committed: citedTeam(), changes: [...changes, { file: 'docs/pay.md', status: 'M' }] }), null, 'a cited doc keeps the Human');
  const args = { head: HEAD, files: [{ path: CONFIG, changeType: 'MODIFIED' }], complete: true, configs: [team(), team()], prefix: '', policyFiles: [CONFIG], state: emptyState(7, 'acme/notes'), substitute: STOOD };
  assert.equal(substituteStood(args), true);
  assert.equal(substituteStood({ ...args, files: [...args.files, { path: 'docs/pay.md', changeType: 'MODIFIED' }], configs: [citedTeam(), citedTeam()] }), false, 'a cited doc keeps the Human');
  assert.equal(substituteStood({ ...args, state: { ...args.state, signoffable: { head: HEAD, flows: ['harness-config'] } } }), false, 'the record names the flow for the Human');
  assert.equal(substituteStood({ ...args, substitute: { problem: 'it changes solo', autonomy: true } }), false);
});

test('the gate names no substitute when the Human signed harness-config for a cited doc anyway', (t) => {
  const config = citedTeam();
  const r = repo(t, config);
  r.record(forged());
  const files = [CONFIG, 'docs/pay.md'];
  const trail = trailOf(r.text, { files: files.map((each) => ({ path: each, changeType: 'MODIFIED' })) });
  const head = JSON.stringify(withTargets(config, { files: ['src/cart/**'], routes: ['/cart'] }));
  const on = optIn(r, true);
  const waits = gate(t, r, on, { files, trail, head });
  assert.deepEqual([waits.code, waits.result.reason, waits.result.flow], [1, 'trust', 'harness-config']);
  assert.match(waits.result.why, /a doc a flow's invariants cite/u);
  recordHumanSignoff({ repo: 'acme/notes', pr: 7, flow: 'harness-config', head: HEAD, by: 'the Human' });
  const passed = gate(t, r, on, { files, trail, head });
  assert.equal(passed.code, 0, passed.result.why);
  assert.equal(passed.result.substitutes, undefined);
});

test('an ordinary pull request under full autonomy still waits for the Human`s harness-config sign-off', (t) => {
  const r = repo(t, team());
  r.record(forged());
  const on = optIn(r, true);
  const held = gate(t, r, on, { files: ['src/app.js'], trail: trailOf(r.text) });
  assert.deepEqual([held.code, held.result.reason, held.result.trust, held.result.flow], [1, 'trust', 'signoff', 'harness-config']);
  assert.equal(held.result.substitutes, undefined);
  assert.doesNotMatch(held.result.why, /full autonomy/u, 'the reason reads as before');
  assert.match(guard(r, r.text, ['src/app.js']) ?? '', /flow harness-config needs the Human's sign-off/u, 'the guard');
  // An append beside another project's config keeps the Human too.
  const nested = [CONFIG, 'packages/web/.aidrian/config.json'];
  const head = JSON.stringify(withTargets(team(), { files: ['src/cart/**'], routes: ['/cart'] }));
  const beside = gate(t, r, on, { files: nested, trail: trailOf(r.text, { files: nested.map((each) => ({ path: each, changeType: 'MODIFIED' })), filesTotal: 2 }), head });
  assert.equal(beside.code, 1);
  assert.equal(beside.result.substitutes, undefined);
  assert.deepEqual([beside.result.reason, beside.result.flow], ['trust', 'harness-config'], beside.result.why);
  assert.match(beside.result.why, /full autonomy's policy check did not stand in for the Human: it changes "packages\/web\/.aidrian\/config\.json", a policy file the check does not compare/u);
  assert.match(guard(r, head, nested) ?? '', /flow harness-config needs the Human's sign-off/u, 'the guard');
});

test('the posted record keeps a substitute`s flow by any id the review config accepts', () => {
  const long = `${'a'.repeat(80)}-refunds`;
  const errors = [];
  configFromText(JSON.stringify(withFlows(team(), { [long]: { files: ['src/refund/**'] } })), CONFIG, errors);
  assert.deepEqual(errors, [], 'the config accepts the id');
  const entry = { kind: POLICY_SUBSTITUTE, head: HEAD, base: BASE, targets: [], flows: [long] };
  const state = { ...emptyState(7, 'o/r'), substitutes: [entry] };
  assert.deepEqual(postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, names: [] }).copy.substitutes, [entry]);
});
