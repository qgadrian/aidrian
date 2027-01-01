// The check-run record and the two rules built on it (docs/hooks.md#check-runs, docs/hooks.md#push-first): the PostToolUse
// hook records only a test run a shell call finished; the pull request body rule and the subagent stop hook refuse a pass
// no finished run supports; push-first refuses a full suite while the branch holds a commit its remote lacks; and
// `aidrian test changed` finds the test files a change touches.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import {
  appendCheckRuns, checkRows, claimFacts, claimProblem, commandKey, fileTail, isFullSuite, mayRunTests, outputText, passClaims, readCheckRuns, runCounts, runStatus, testRuns, unsupportedClaims,
  workingTree, testFolders, contributorContext,
} from '../plugins/aidrian/lib/check-runs.mjs';
import { DEFAULTS, loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { configDir } from '../plugins/aidrian/lib/hosts/claude-code-config.mjs';
import { detectHost, HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { check as prBody } from '../plugins/aidrian/lib/rules/github/pr-body.mjs';
import { check as pushFirst, remoteCopy, unpushed } from '../plugins/aidrian/lib/rules/push-first.mjs';
import { lexPipeline, lexSteps, readInvocation, SUBSTITUTION_DEPTH_LIMIT } from '../plugins/aidrian/lib/shell-lex.mjs';
import { changeBase, literalPattern, needlesOf, testCommand, testRunner, touchedTests } from '../plugins/aidrian/lib/test-changed.mjs';
import { hookCall } from './hook-call.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const SCRIPTS = path.join(ROOT_DIR, 'plugins/aidrian/scripts');
const CLI = path.join(ROOT_DIR, 'plugins/aidrian/lib/cli.mjs');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-runs-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const STATE = path.join(ROOT, 'state');
// This repository's own testing config: `npm run check` is its full suite, and push first is on.
const TESTING = { ...DEFAULTS.testing, fullSuite: ['npm run check'], pushFirstMinutes: 5 };
const CONFIG = { version: 1, testing: { fullSuite: ['npm run check'], pushFirstMinutes: 5 } };

// Git sees no config of the machine that runs the suite, in this process and in every one it starts.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_STATE_HOME: STATE });
const ENV = { PATH: process.env.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, TMPDIR: process.env.TMPDIR, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', CLAUDECODE: '1' };

let made = 0;
// A project in a git repository with one commit, on branch `feat/x`, and a bare remote named origin.
function repo({ config = CONFIG, files = {} } = {}) {
  made += 1;
  const dir = path.join(ROOT, `repo-${made}`);
  const remote = path.join(ROOT, `remote-${made}.git`);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  for (const [file, text] of Object.entries({ 'README.md': 'x\n', ...files })) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  const git = gitIn(dir);
  git('init', '-q', '-b', 'feat/x');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  assert.equal(spawnSync('git', ['init', '-q', '--bare', remote], { env: ENV }).status, 0);
  git('remote', 'add', 'origin', remote);
  return { dir, git };
}

const gitIn = (dir) => (...args) => {
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, env: { ...ENV, ...gitDates }, encoding: 'utf8' });
  assert.equal(ran.status, 0, `${args.join(' ')}: ${ran.stderr}`);
  return ran.stdout.trim();
};
let gitDates = {};

const invocation = (text) => readInvocation(lexPipeline(text).segments[0]);

async function supportedOwnershipEvidence(t, dir, testing, now) {
  const script = 'bash scripts/test.sh';
  const wrapper = "bash -c 'npm test'";
  const call = (name, payload) => hookCall(path.join(SCRIPTS, name), { input: JSON.stringify(payload), env: ENV });
  for (const [index, command] of [script, wrapper, 'bash scripts/changed.sh'].entries()) {
    const key = commandKey(invocation(command));
    const session = `ownership-supported-${index}`;
    await t.test(`discovery ${command}`, () => assert.deepEqual(testRuns(command, dir, testing).map(r => r.key), [key]));
    await t.test(`record ${command}`, async () => {
      const result = await call('hook-bash-post.mjs', postPayload(command, { cwd: dir, session, agent: 'a1', stdout: JEST_PASS }));
      assert.equal(result.status, 0);
    });
    await t.test(`row ${command}`, () => assert.deepEqual(recorded(session).map(r => [r.command, r.status, r.pass, r.fail]), [[key, 'passed', 5, 0]]));
    if (command !== 'bash scripts/changed.sh') {
      await t.test(`push-first ${command}`, () => assert.match(pushFirst(command, { cwd: dir, env: {}, now }) ?? '', /runs the full suite/u));
    }
    // Bare script claims are required; inline wrappers use the existing complete code-span claim grammar.
    const claims = [`\`${command}\` passed, 5 tests passed.`];
    if (command !== wrapper) claims.push(`${command} passed.`);
    for (const text of claims) {
      await t.test(`claim presence ${text}`, () => assert.deepEqual(passClaims(text, { section: null, testing }).map(r => r.key), [key]));
      for (const [ledger, allowed] of [[session, true], ['ownership-empty', false], ['disconnected-wrong', false]]) {
        await t.test(`PR ${ledger} ${text}`, () => {
          const rows = recorded(ledger);
          const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
            cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => rows,
          });
          if (allowed) assert.equal(answer, null);
          else assert.ok(answer, 'independent ledger refusal');
        });
        await t.test(`subagent ${ledger} ${text}`, async () => {
          const answer = await call('hook-subagent-stop.mjs', { session_id: ledger, cwd: dir, agent_id: 'a1',
            agent_type: 'aidrian:backend-developer', last_assistant_message: text, stop_hook_active: false });
          assert.equal(answer.status, allowed ? 0 : 2);
        });
      }
    }
  }
  await t.test('ordinary full-suite push-first control', () =>
    assert.match(pushFirst('npm test', { cwd: dir, env: {}, now }) ?? '', /runs the full suite/u));
  for (const [index, shell] of ['sh', 'bash', 'flock /tmp/ownership-lock'].entries()) {
    for (const escaped of [true, false]) {
      const body = escaped ? 'printf \'%s\' \\$HOME' : '$BODY';
      const command = `npm test && ${shell} -c "${body}"`;
      const session = `ownership-escape-${index}-${escaped}`;
      await t.test(`escaped operand recorder ${command}`, async () =>
        assert.equal((await call('hook-bash-post.mjs', postPayload(command, {
          cwd: dir, session, agent: 'a1', stdout: JEST_PASS,
        }))).status, 0));
      await t.test(`escaped operand row ${command}`, () =>
        assert.deepEqual(recorded(session).map(r => [r.command, r.status, r.pass, r.fail]),
          [['npm test', escaped ? 'passed' : 'unjudged', escaped ? 5 : null, escaped ? 0 : null]]));
      for (const text of ['`npm test` passed, 5 tests passed.', `\`${command}\` passed, 5 tests passed.`]) {
        await t.test(`escaped PR ${command}: ${text}`, () => {
          const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
            cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
          });
          if (escaped) assert.equal(answer, null);
          else assert.ok(answer);
        });
        await t.test(`escaped subagent ${command}: ${text}`, async () => {
          const answer = await call('hook-subagent-stop.mjs', { session_id: session, cwd: dir, agent_id: 'a1',
            agent_type: 'aidrian:backend-developer', last_assistant_message: text, stop_hook_active: false });
          assert.equal(answer.status, escaped ? 0 : 2);
        });
      }
    }
  }
}

test('ownership correction distinguishes candidate-local delegation from competing contributors', async (t) => {
  const wrapper = "bash -c 'npm test'";
  const testing = { fullSuite: [wrapper, "bash -c 'cd /w && npm test'", "bash -c 'npm test; npm test'", 'bash scripts/test.sh'] };
  for (const [command, exitZero, expected] of [
    [wrapper, true, [['bash -c npm test', 'passed', 5, 0]]],
    [wrapper, false, [['bash -c npm test', 'passed', 5, 0]]],
    ["bash -c 'cd /w && npm test'", true, [['bash -c cd /w && npm test', 'passed', 5, 0]]],
    [`npm test || ${wrapper}`, true, [['npm test', 'unjudged', null, null], ['bash -c npm test', 'unjudged', null, null]]],
    [`npm test && ${wrapper}`, true, [['npm test', 'passed', null, null], ['bash -c npm test', 'passed', null, null]]],
    ["bash -c 'npm test; npm test'", true, [['bash -c npm test; npm test', 'passed', null, null]]],
    ['npm test && bash scripts/cleanup.sh', true, [['npm test', 'passed', 5, 0]]],
    ['npm test || bash "$MODE"', true, [['npm test', 'unjudged', null, null]]],
    ['npm test || bash -c "$BODY"', true, [['npm test', 'unjudged', null, null]]],
    ['npm test || echo "$(npm test)"', true, [['npm test', 'unjudged', null, null]]],
  ]) {
    await t.test(`${command}, exitZero=${exitZero}`, () => {
      const rows = checkRows({ command, cwd: '/w', testing, output: JEST_PASS, exitZero, tree: () => ({}) });
      assert.deepEqual(rows.map(r => [r.command, r.status, r.pass, r.fail]), expected, command);
    });
  }
});

test('ownership correction keeps recognition origins negative and occurrence-local', async t => {
  const project = (id, folder) => ({ kind: 'project', id, root: `/projects/${id}`, folder });
  const a = { origin: project('a', '/projects/a/.aidrian'), testing: { fullSuite: ['make smoke'] } };
  const b = { origin: project('b', '/projects/b/.aidrian'), testing: { fullSuite: ['make smoke'] } };
  const alternate = { origin: project('a', '/projects/a/alternate'), testing: { changedCommand: 'make smoke' } };
  const defaults = { origin: { kind: 'defaults', id: 'defaults', root: null, folder: null }, testing: { fullSuite: ["bash -c 'make smoke'"] } };
  const local = { origin: { kind: 'local', id: 'local', root: null, folder: null }, testing: { fullSuite: ['make smoke'] } };
  const sources = [a, b, alternate, defaults, local];
  await t.test('equal keys retain all distinct origins and deduplicate repeats', () =>
    assert.deepEqual(contributorContext([...sources, a, b]).keys.get('make smoke'), [a.origin, b.origin, alternate.origin, local.origin]));
  await t.test('default provenance is explicit and has no invented folder', () =>
    assert.deepEqual(contributorContext(sources).keys.get('bash -c make smoke'), [defaults.origin]));
  for (const ordered of [sources, [...sources].reverse(), [...sources, ...sources]]) {
    const contributors = contributorContext(ordered);
    for (const [command, testing, expected] of [
      ['make smoke', { fullSuite: ['make smoke'] }, [['make smoke', 'passed', 5, 0]]],
      ['make smoke', {}, []],
      ["bash -c 'make smoke'", {}, []],
      ["npm test || bash -c 'make smoke'", {}, [['npm test', 'unjudged', null, null]]],
      ["npm test && bash -c 'make smoke'", {}, [['npm test', 'passed', null, null]]],
      ["bash -c 'make smoke'", { fullSuite: ["bash -c 'make smoke'"] }, [['bash -c make smoke', 'passed', null, null]]],
      ["bash -c 'make smoke'", { fullSuite: ["bash -c 'make smoke'", 'make smoke'] }, [['bash -c make smoke', 'passed', 5, 0]]],
      ['npm test || echo "$(make smoke)" "$(make smoke)"', {}, [['npm test', 'unjudged', null, null]]],
    ]) await t.test(`context order ${ordered.map(s => s.origin.id).join(',')}: ${command}, local=${JSON.stringify(testing)}`, () => {
      const rows = checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, testing, contributors, tree: () => ({}) });
      assert.deepEqual(rows.map(r => [r.command, r.status, r.pass, r.fail]), expected);
    });
  }
  await t.test('unknown folder is not supplied by a recognition origin', () => {
    const rows = checkRows({ command: 'env -C "$WHERE" make smoke', cwd: '/w', output: JEST_PASS, exitZero: true,
      testing: { fullSuite: ['make smoke'] }, contributors: contributorContext(sources),
      tree: () => { throw new Error('an unknown execution folder must not read a tree'); } });
    assert.equal(rows[0].folder, 'unknown');
    assert.equal(rows[0].tree, null);
  });
});

test('ownership correction delegates only recursively transparent local bodies', async t => {
  for (const [command, pass] of [
    ["bash -c 'cd /w && npm test'", 5],
    [`bash -c 'sh -c "npm test"'`, 5],
    ["bash -c 'npm test && echo ok'", null],
    ["bash -c 'npm test && npm test'", null],
    ['bash -c \'npm test "$(npm test)"\'', null],
  ]) await t.test(command, () => {
    const testing = { fullSuite: [command, 'sh -c "npm test"'] };
    const rows = checkRows({ command, cwd: '/w', testing, output: JEST_PASS, exitZero: true, tree: () => ({}) });
    assert.equal(rows.length, 1, 'nested executions never become rows');
    assert.equal(rows[0].pass, pass);
    assert.equal(rows[0].fail, pass === null ? null : 0);
  });
});

test('ownership correction cross-project recorder withholds foreign nested summaries', async (t) => {
  // process-proof: the recorder must discover distinct existing project configurations and persist real rows.
  const { dir: home } = repo({ config: { version: 1, testing: { fullSuite: ['npm test'] } } });
  // process-proof: only the foreign project's existing configuration recognizes its nested make smoke producer.
  const { dir: foreign } = repo({ config: { version: 1, testing: { fullSuite: ['make smoke'] } } });
  // The trace shows ten identical home branch reads. Reuse only the existing guarded
  // branch/index-location helper; foreign discovery, configuration, trees and ledgers remain live.
  immutableBranchFact(t, home);
  const session = 'ownership-cross-project';
  const command = `npm test || env -C '${foreign}' bash -c 'make smoke'`;
  const call = (name, payload) => hookCall(path.join(SCRIPTS, name), { input: JSON.stringify(payload), env: ENV });
  await t.test('recorder completes', async () => assert.equal((await call('hook-bash-post.mjs',
    postPayload(command, { cwd: home, session, agent: 'a1', stdout: JEST_PASS }))).status, 0));
  await t.test('outer row is unjudged and uncounted', () =>
    assert.deepEqual(recorded(session).filter(r => r.command === 'npm test').map(r => [r.status, r.pass, r.fail]), [['unjudged', null, null]]));
  await t.test('no nested positive rows', () => assert.ok(recorded(session).every(r => r.command === 'npm test')));
  for (const text of ['`npm test` passed.', '`npm test` passed, 5 tests passed.',
    `\`${command}\` passed.`, `\`${command}\` passed, 5 tests passed.`]) {
    await t.test(`PR refuses foreign counts ${text}`, () => assert.ok(prBody(
      `gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
        cwd: home, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
      })));
    await t.test(`subagent refuses foreign counts ${text}`, async () => assert.equal((await call('hook-subagent-stop.mjs', {
      session_id: session, cwd: home, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
      last_assistant_message: text, stop_hook_active: false,
    })).status, 2));
  }
  await t.test('independent standalone seed records normally', async () => assert.equal((await call('hook-bash-post.mjs',
    postPayload('npm test', { cwd: home, session, agent: 'a1', stdout: JEST_PASS }))).status, 0));
  await t.test('standalone seed is a distinct counted row after the unjudged composite', () =>
    assert.deepEqual(recorded(session).map(r => [r.command, r.status, r.pass, r.fail]),
      [['npm test', 'unjudged', null, null], ['npm test', 'passed', 5, 0]]));
  for (const [text, allowed] of [
    ['`npm test` passed.', true],
    ['`npm test` passed, 5 tests passed.', true],
    [`\`${command}\` passed.`, false],
    [`\`${command}\` passed, 5 tests passed.`, false],
  ]) {
    await t.test(`PR standalone seed cannot rescue composite: ${text}`, () => {
      const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
        cwd: home, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
      });
      if (allowed) assert.equal(answer, null);
      else assert.ok(answer);
    });
    await t.test(`subagent standalone seed cannot rescue composite: ${text}`, async () => {
      const answer = await call('hook-subagent-stop.mjs', { session_id: session, cwd: home, agent_id: 'a1',
        agent_type: 'aidrian:backend-developer', last_assistant_message: text, stop_hook_active: false });
      assert.equal(answer.status, allowed ? 0 : 2);
    });
  }
  const carried = `npm test && env -C '${foreign}' bash -c 'make smoke'`;
  const carriedSession = 'ownership-cross-carried';
  await t.test('successful chain records independently', async () => assert.equal((await call('hook-bash-post.mjs',
    postPayload(carried, { cwd: home, session: carriedSession, agent: 'a1', stdout: JEST_PASS }))).status, 0));
  await t.test('successful chain carries no aggregate', () =>
    assert.deepEqual(recorded(carriedSession).map(r => [r.command, r.status, r.pass, r.fail]), [['npm test', 'passed', null, null]]));
  for (const [text, allowed] of [[`\`${carried}\` passed.`, true], [`\`${carried}\` passed, 5 tests passed.`, false]]) {
    await t.test(`PR carried uncounted only: ${text}`, () => {
      const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
        cwd: home, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(carriedSession),
      });
      if (allowed) assert.equal(answer, null);
      else assert.ok(answer);
    });
    await t.test(`subagent carried uncounted only: ${text}`, async () =>
      assert.equal((await call('hook-subagent-stop.mjs', { session_id: carriedSession, cwd: home, agent_id: 'a1',
        agent_type: 'aidrian:backend-developer', last_assistant_message: text, stop_hook_active: false })).status, allowed ? 0 : 2));
  }
});

test('external inline claim completeness depends on occurrence ancestry, not local recognition', async t => {
  const testing = { fullSuite: ['npm test', "bash -c 'npm test'"] };
  const seed = [{ command: 'npm test', status: 'passed', pass: 5, fail: 0, tree: 't' }];
  const wrapperSeed = [{ ...seed[0], command: 'bash -c npm test' }];
  for (const [command, unresolved] of [
    ["npm test || bash -c 'make opaque'", true],
    ["npm test; sh -c 'echo ok'", true],
    ['npm test || flock /lock -c "make opaque"', true],
    ['npm test && sh -c "$BODY"', true],
    ['npm test && bash "$MODE"', true],
    ["npm test || echo 'bash -c make opaque'", false],
    ['npm test && bash scripts/cleanup.sh', false],
    ["npm test && bash -c 'make opaque'", false],
  ]) {
    await t.test(`uncounted ${command}`, () => {
      const claims = passClaims(`\`${command}\` passed.`, { section: null, testing });
      assert.equal(claims.length, 1);
      assert.equal(Boolean(claims[0].unresolved), unresolved);
      assert.equal(unsupportedClaims(claims, seed, { tree: 't' }).length, unresolved ? 1 : 0);
    });
  }
  for (const text of [
    '`npm test && bash -c "npm test"` passed, 5 tests passed.',
    'npm test || bash -c "make opaque" passed.',
    'bash -c "make opaque" || npm test passed.',
    'echo "$(npm test)" and `npm test` passed.',
    '`bash -c "npm test" || bash -c "npm test"` passed, 5 tests passed.',
    '`echo ok || npm test` passed.',
  ]) await t.test(`no later or surrounding rescue: ${text}`, () => {
    const claims = passClaims(text, { section: null, testing });
    if (text.startsWith('`echo')) assert.deepEqual(claims, [], 'first selected command never promotes a later test');
    else {
      assert.ok(claims.length);
      assert.equal(unsupportedClaims(claims, [...seed, ...wrapperSeed], { tree: 't' }).length, claims.length);
    }
  });
  await t.test('transparent configured wrapper owns its own inline occurrence', () => {
    const claims = passClaims('`bash -c "npm test"` passed, 5 tests passed.', { section: null, testing });
    assert.deepEqual(unsupportedClaims(claims, wrapperSeed, { tree: 't' }), []);
    assert.ok(unsupportedClaims(claims, seed, { tree: 't' }).length);
  });
  await t.test('delegation does not absorb an inline occurrence on a substitution edge', () => {
    const wrapper = 'bash -c \'npm test "$(sh -c echo)"\'';
    const local = { fullSuite: [wrapper] };
    const rows = checkRows({ command: wrapper, cwd: '/w', testing: local, output: JEST_PASS,
      exitZero: true, tree: () => ({ tree: 't' }) });
    const claims = passClaims(`\`${wrapper} || true\` passed.`, { section: null, testing: local });
    assert.equal(rows.length, 1);
    assert.equal(claims.length, 1);
    assert.ok(claims[0].unresolved, 'the substitution is outside the wrapper delegation');
    assert.equal(unsupportedClaims(claims, rows, { tree: 't' }).length, 1);
  });
});

test('configuration completeness assigns only matching distinct origins', async t => {
  const origin = { kind: 'project', id: 'one', root: '/one', folder: '/one/.aidrian' };
  const other = { ...origin, folder: '/one/another' };
  const source = { origin, testing: { fullSuite: ['make smoke', 'npm test', 'npm test -- unit'] } };
  const context = contributorContext([source, source, { origin: other, testing: { fullSuite: ['npm test'] } }]);
  for (const [command, association, expected] of [
    ['npm test -- unit', 'none', [origin, other]], ['node --test unit.mjs', 'none', []],
    ['make smoke', 'none', [origin]], ['make smoke', 'potential', []], ['xargs npm test', 'actual', []],
    ['npm "$WHICH"', 'none', []],
  ]) await t.test(`${command} ${association}`, () =>
    assert.deepEqual(context.originsFor(invocation(command), association), expected));
  await t.test('built-in recognition alone assigns no unrelated origin', () =>
    assert.deepEqual(contributorContext([{ origin, testing: { fullSuite: ['make smoke'] } }])
      .originsFor(invocation('npm test'), 'none'), []));
  await t.test('built-in aidrian identity still needs an exact matching configured prefix for origins', () => {
    const own = contributorContext([{ origin, testing: { fullSuite: ['aidrian test changed'] } }]);
    assert.deepEqual(own.originsFor(invocation('aidrian test changed'), 'none'), [origin]);
    assert.deepEqual(own.originsFor(invocation('aidrian report'), 'none'), []);
  });
  await t.test('current false without errors is incomplete and contributes no keys', () => {
    const read = { file: '/one/config.json', current: false, errors: [] };
    const incomplete = contributorContext([{ ...source, read }]);
    assert.equal(incomplete.complete, false);
    assert.deepEqual(incomplete.failures, [{ origin, ...read }]);
    assert.equal(incomplete.keys.size, 0);
    const rows = checkRows({ command: 'npm test', cwd: '/one', output: JEST_PASS, exitZero: true,
      contributors: incomplete, tree: () => ({}) });
    assert.deepEqual(rows.map(r => [r.status, r.pass, r.fail]), [['passed', null, null]]);
  });
});

test('configuration completeness real recorder and consumers withhold failed-source counts without disclosure', async t => {
  const healthy = { version: 1, testing: { fullSuite: ['npm test', 'bash scripts/check.sh', "bash -c 'npm test'"] } };
  // process-proof: home config and persisted evidence must come from a genuine independent checkout.
  const { dir: home } = repo({ config: healthy, files: { '.aidrian.json': '{}' } });
  // process-proof: a separate discoverable root remains visible even when its configuration file cannot be read.
  const { dir: foreign } = repo({ config: { version: 1, testing: { fullSuite: ['make smoke'] } }, files: { '.aidrian.json': '{}' } });
  const foreignHealthy = JSON.stringify({ version: 1, testing: { fullSuite: ['make smoke'] } });
  const call = (name, payload) => hookCall(path.join(SCRIPTS, name), { input: JSON.stringify(payload), env: ENV });
  const post = (command, session) => call('hook-bash-post.mjs',
    postPayload(command, { cwd: home, session, agent: 'a1', stdout: JEST_PASS }));
  await t.test('each discovered configuration is opened once for the real hook snapshot', async child => {
    const opens = new Map([[path.join(home, '.aidrian/config.json'), 0], [path.join(foreign, '.aidrian/config.json'), 0]]);
    const open = fs.openSync;
    child.mock.method(fs, 'openSync', (file, ...args) => {
      if (opens.has(file)) opens.set(file, opens.get(file) + 1);
      return open(file, ...args);
    });
    syncBuiltinESMExports();
    try {
      assert.equal((await post(`npm test || env -C '${foreign}' bash -c 'make smoke'`, 'completeness-snapshot')).status, 0);
      assert.deepEqual([...opens.values()], [1, 1], 'observe actual opens; replace no read result');
    } finally {
      child.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
  const claims = async (label, text, session, allowed) => {
    await t.test(`PR ${label}`, () => {
      const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
        cwd: home, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
      });
      if (allowed) assert.equal(answer, null);
      else assert.ok(answer);
    });
    await t.test(`subagent ${label}`, async () => assert.equal((await call('hook-subagent-stop.mjs', {
      session_id: session, cwd: home, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
      last_assistant_message: text, stop_hook_active: false,
    })).status, allowed ? 0 : 2));
  };
  const variants = [
    ['malformed', 'FOREIGN_PARSE_SECRET', 'FOREIGN_PARSE_SECRET', false],
    ['version', 'FOREIGN_VERSION_SECRET', JSON.stringify({ version: 'FOREIGN_VERSION_SECRET' }), false],
    ['validation', 'FOREIGN_VALIDATION_SECRET', JSON.stringify({ version: 1, FOREIGN_VALIDATION_SECRET: true }), true],
    ['directory', '', null, false],
    ['missing', '', undefined, false],
  ];
  await post('npm test', 'completeness-untouched-home');
  await call('hook-bash-post.mjs', postPayload('make smoke', {
    cwd: foreign, session: 'completeness-untouched-foreign', agent: 'a1', stdout: JEST_PASS,
  }));
  const ledgerBytes = session => readdirSync(path.join(STATE, 'aidrian/projects'))
    .map(id => path.join(STATE, 'aidrian/projects', id, 'sessions', session, 'checks.jsonl'))
    .filter(file => fs.existsSync(file)).map(file => [file, readFileSync(file)]);
  const untouched = ['completeness-untouched-home', 'completeness-untouched-foreign'].map(ledgerBytes);
  await t.test('both untouched evidence ledgers exist independently', () => {
    assert.deepEqual(untouched.map(files => files.length), [1, 1]);
    assert.notEqual(untouched[0][0][0], untouched[1][0][0]);
  });
  for (const [name, sentinel, bytes, current] of variants) {
    const file = path.join(foreign, '.aidrian/config.json');
    rmSync(file, { recursive: true, force: true });
    if (bytes === null) mkdirSync(file);
    else if (bytes !== undefined) writeFileSync(file, bytes);
    await t.test(`${name} actual discovered read`, () => {
      const project = findProject(foreign);
      assert.equal(project?.root, foreign);
      const loaded = loadConfig(project);
      assert.equal(loaded.current, current);
      assert.ok(loaded.errors.length);
      if (sentinel) assert.ok(loaded.errors.join('\n').includes(sentinel));
    });
    const session = `completeness-${name}`;
    const command = `npm test || env -C '${foreign}' bash -c 'make smoke'`;
    const result = await post(command, session);
    await t.test(`${name} nonblocking content-safe diagnostic`, () => {
      assert.equal(result.status, 0);
      const output = JSON.parse(result.stdout);
      assert.equal(output.hookSpecificOutput.hookEventName, 'PostToolUse');
      const message = output.hookSpecificOutput.additionalContext;
      assert.ok(message.includes(file));
      assert.ok(message.includes(current ? 'configuration validation failed' : 'configuration unavailable or invalid'));
      assert.ok(message.length <= 8192);
      assert.equal(result.stderr, '');
    });
    await t.test(`${name} secret absent from all output`, () => {
      if (sentinel) assert.ok(!`${result.stdout}${result.stderr}`.includes(sentinel));
    });
    await t.test(`${name} actual recorder no aggregate or nested row`, () =>
      assert.deepEqual(recorded(session).map(r => [r.command, r.status, r.pass, r.fail]),
        [['npm test', 'unjudged', null, null]]));
    await claims(`${name} direct count before seed`, '`npm test` passed, 5 tests passed.', session, false);
    await claims(`${name} composite before seed`, `\`${command}\` passed, 5 tests passed.`, session, false);
    await claims(`${name} uncounted composite before seed`, `\`${command}\` passed.`, session, false);
    if (name === 'validation') {
      const carried = `${session}-carried`;
      const result = await post(`npm test && env -C '${foreign}' bash -c 'make smoke'`, carried);
      await t.test('foreign partial validation preserves only independently carried status', () => {
        assert.equal(result.status, 0);
        assert.deepEqual(recorded(carried).map(r => [r.status, r.pass, r.fail]), [['passed', null, null]]);
      });
      await claims('foreign partial validation counted', '`npm test` passed, 5 tests passed.', carried, false);
      await claims('foreign partial validation uncounted', '`npm test` passed.', carried, true);
    }
    const before = JSON.stringify(recorded(session));
    rmSync(file, { recursive: true, force: true });
    writeFileSync(file, foreignHealthy);
    const recovery = `${session}-recovery`;
    const recovered = await post('npm test', recovery);
    await t.test(`${name} recovery silent and independently counted`, () => {
      assert.deepEqual([recovered.status, recovered.stdout, recovered.stderr], [0, '', '']);
      assert.deepEqual(recorded(recovery).map(r => [r.command, r.pass, r.fail]), [['npm test', 5, 0]]);
      assert.equal(JSON.stringify(recorded(session)), before);
    });
    await claims(`${name} recovery direct`, '`npm test` passed, 5 tests passed.', recovery, true);
    await claims(`${name} recovery cannot rescue composite`, `\`${command}\` passed, 5 tests passed.`, recovery, false);
    await claims(`${name} recovery cannot rescue uncounted composite`, `\`${command}\` passed.`, recovery, false);
    const foreignRecovery = await post(command, `${recovery}-foreign`);
    await t.test(`${name} valid foreign recovery remains negative`, () => {
      assert.deepEqual([foreignRecovery.status, foreignRecovery.stdout, foreignRecovery.stderr], [0, '', '']);
      assert.deepEqual(recorded(`${recovery}-foreign`).map(r => [r.status, r.pass, r.fail]), [['unjudged', null, null]]);
      assert.deepEqual(['completeness-untouched-home', 'completeness-untouched-foreign'].map(ledgerBytes), untouched);
    });
  }
  const file = path.join(home, '.aidrian/config.json');
  writeFileSync(file, JSON.stringify({ ...healthy, HOME_VALIDATION_SECRET: true }));
  for (const [index, command, expected] of [
    [0, 'npm test && echo ok', [['npm test', 'passed', null, null]]],
    [1, 'bash scripts/check.sh', []], [2, "bash -c 'npm test'", []],
  ]) {
    const session = `completeness-local-${index}`;
    const result = await post(command, session);
    await t.test(`failed local eligibility ${command}`, () => {
      assert.equal(result.status, 0);
      assert.ok(!`${result.stdout}${result.stderr}`.includes('HOME_VALIDATION_SECRET'));
      assert.ok(JSON.parse(result.stdout).hookSpecificOutput.additionalContext.includes('configuration validation failed'));
      assert.deepEqual(recorded(session).map(r => [r.command, r.status, r.pass, r.fail]), expected);
    });
  }
  const localTree = recorded('completeness-local-0')[0].tree;
  await claims('failed local built-in count', `\`npm test\` passed, 5 tests passed at ${localTree}.`, 'completeness-local-0', false);
  await claims('failed local built-in uncounted', `\`npm test\` passed at ${localTree}.`, 'completeness-local-0', true);
  // Restore the actual local configuration before asserting fresh custom-key recovery.
  writeFileSync(file, JSON.stringify(healthy));
  for (const [index, command] of ['bash scripts/check.sh', "bash -c 'npm test'"].entries()) {
    const session = `completeness-local-recovered-${index}`;
    const result = await post(command, session);
    await t.test(`local recovery ${command}`, () => {
      assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', '']);
      assert.equal(recorded(session)[0].pass, 5);
    });
    await claims(`local recovery ${command}`, `\`${command}\` passed, 5 tests passed.`, session, true);
  }
});

test('configuration completeness bounds and escapes actual diagnostic source paths', async t => {
  // process-proof: real nested project discovery and recording must survive long source paths without mocking config reads.
  const { dir: home } = repo({ config: { version: 1, testing: { fullSuite: ['npm test'] } } });
  const roots = [];
  for (let index = 0; index < 12; index += 1) {
    const root = path.join(home, `source-${index}\nline`, 'g'.repeat(180), 'h'.repeat(180), 'j'.repeat(180));
    mkdirSync(path.join(root, '.aidrian'), { recursive: true });
    writeFileSync(path.join(root, '.aidrian/config.json'), 'PATH_DIAGNOSTIC_SECRET');
    roots.push(root);
  }
  const command = ['npm test', ...roots.map(root => `env -C '${root}' bash -c 'make smoke'`)].join(' || ');
  const result = await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), {
    input: JSON.stringify(postPayload(command, { cwd: home, session: 'completeness-paths', stdout: JEST_PASS })), env: ENV,
  });
  await t.test('bounded valid content-free envelope', () => {
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes('PATH_DIAGNOSTIC_SECRET'));
    const message = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    assert.ok(message.length <= 8192);
    assert.ok(message.includes('\\nline'));
    assert.ok(!message.includes('\nline'));
    assert.ok(message.includes('[truncated]'));
    assert.match(message, /Additional incomplete sources omitted: [1-9]\d*\./u);
    for (const line of message.split('\n').filter(line => line.startsWith('Source '))) {
      const [root, config] = line.slice('Source '.length).split('; config ');
      assert.ok(root.length <= 512);
      assert.ok(config.slice(0, config.indexOf(': configuration')).length <= 512);
    }
  });
  await t.test('diagnostic limits never grant a count', () =>
    assert.deepEqual(recorded('completeness-paths').map(r => [r.command, r.status, r.pass, r.fail]),
      [['npm test', 'unjudged', null, null]]));
});

test('a test run is read through wrappers and redirects, and keyed the same way a claim names it', () => {
  assert.equal(commandKey(invocation('rtk npm run check 2>&1')), 'npm run check');
  assert.equal(commandKey(invocation('npx vitest run a.test.ts')), 'vitest run a.test.ts');
  assert.equal(commandKey(invocation('node plugins/aidrian/lib/cli.mjs test changed')), 'aidrian test changed');
  assert.deepEqual(testRuns('cd /x && npm run check 2>&1 | tail -5', '/w', TESTING), [{ key: 'npm run check', folder: '/x', carries: false }]);
  assert.deepEqual(testRuns('env -C /x npm run check', '/w', TESTING), [{ key: 'npm run check', folder: '/x', carries: true }], 'env -C, the form the worktree skills give, credits its folder');
  assert.deepEqual(testRuns('(cd /x && npm run check)', '/w', TESTING).map((run) => run.folder), [null], 'a subshell cd credits no folder');
  assert.deepEqual(testRuns('npm run check && git push', '/w', TESTING), [{ key: 'npm run check', folder: '/w', carries: true }]);
  assert.deepEqual(testRuns('git status; node --test test/a.test.mjs', '/w'), [{ key: 'node --test test/a.test.mjs', folder: '/w', carries: false }], 'after ; the line\'s status may be another\'s');
  assert.deepEqual(testRuns('true || npm test', '/w').map((run) => run.carries), [false], 'after || the run may not have run');
  assert.deepEqual(testRuns('npm test || true', '/w').map((run) => run.carries), [false], 'an || masks the run\'s status');
  assert.deepEqual(testRuns('git status && echo test', '/w'), [], 'a word is not a test run');
  assert.deepEqual(testRuns('npm run check', '/w'), [], 'the plugin names no project\'s check script');
  assert.ok(isFullSuite(invocation('npm run check'), TESTING));
  assert.ok(!isFullSuite(invocation('npm run check'), DEFAULTS.testing), 'not by default');
  assert.ok(!isFullSuite(invocation('npm test -- test/a.test.mjs'), TESTING), 'one file is no full suite');
});

// Configured commands cannot turn xargs into evidence: its input, not these words, decides what it runs.
const XARGS_COMMANDS = ['xargs npx jest && node --version', 'xargs npx jest', 'env CI=1 /usr/bin/xargs npx jest'];
const XARGS_TESTING = { ...TESTING, fullSuite: ['xargs npx jest', 'make smoke', 'fd -e test.js | xargs node --test'] };

test('configured xargs records no test rows, without excluding a later ordinary runner', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const command of XARGS_COMMANDS) {
    assert.deepEqual(testRuns(command, '/w', XARGS_TESTING), [], command);
    assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, testing: XARGS_TESTING, tree }), [], command);
  }
  assert.deepEqual(testRuns('xargs npx jest', '/w', { changedCommand: 'xargs npx jest' }), []);
  const rows = checkRows({ command: 'xargs npx jest && make smoke', cwd: '/w', output: JEST_PASS, exitZero: true, testing: XARGS_TESTING, tree });
  assert.deepEqual(rows.map(({ command, status, pass, fail }) => [command, status, pass, fail]), [['make smoke', 'passed', null, null]]);
  assert.equal(unsupportedClaims(passClaims(BODY(['- `make smoke`: 5 passed.']), { testing: XARGS_TESTING }), rows).length, 1);
});

test('xargs pipeline configuration grants no feeder identity in either field', () => {
  for (const pipe of ['|', '|&']) {
    for (const field of ['fullSuite', 'changedCommand']) {
      const command = `fd -e test.js ${pipe} env CI=1 /usr/bin/xargs node --test`;
      const testing = { [field]: field === 'fullSuite' ? [command] : command };
      for (const text of [command, 'fd -e test.js']) {
        assert.deepEqual(testRuns(text, '/w', testing), [], `${field}: ${text}`);
        assert.equal(isFullSuite(invocation(text), testing), false);
        assert.deepEqual(passClaims(BODY([`- \`${text}\` passed.`]), { testing }), []);
        assert.deepEqual(passClaims(BODY([`- ${text} passed.`]), { testing }), []);
      }
      assert.deepEqual(testRuns(`${command} && make smoke`, '/w', { ...testing, fullSuite: [...(testing.fullSuite ?? []), 'make smoke'] }).map(r => r.key), ['make smoke']);
    }
  }
  assert.equal(isFullSuite(invocation('make smoke'), { fullSuite: ['make smoke && xargs npm test'] }), true,
    'a separate component does not revoke the ordinary configured key');
});

test('xargs shared counts are withheld independently of eligibility and supplied lineRuns', () => {
  for (const configured of [true, false]) {
    for (const separator of ['&&', '||', ';', '|', '|&']) {
      for (const [exitZero, exitNonzero] of [[true, false], [false, false], [false, true], [true, true]]) {
        for (const lineRuns of [null, 1]) {
          const rows = checkRows({ command: `xargs npx jest ${separator} make smoke`, cwd: '/w', output: JEST_PASS,
            exitZero, exitNonzero, lineRuns, testing: { fullSuite: ['make smoke', ...(configured ? ['xargs npx jest'] : [])] }, tree: () => ({}) });
          assert.deepEqual(rows.map(({ command, status, pass, fail }) => [command, status, pass, fail]),
            [['make smoke', separator === '&&' && exitZero && !exitNonzero ? 'passed' : 'unjudged', null, null]]);
        }
      }
    }
  }
  const [direct] = checkRows({ command: 'make smoke', cwd: '/w', output: JEST_PASS, exitZero: true,
    testing: XARGS_TESTING, tree: () => ({}) });
  assert.deepEqual([direct.status, direct.pass, direct.fail], ['passed', 5, 0]);
});

test('bare xargs candidates retain raw ownership and unresolved occurrences through preprocessing', () => {
  const testing = { fullSuite: ['npm test'] };
  const ledger = [{ command: 'npm test', status: 'passed', pass: 5 }];
  const cases = [
    ['- xargs npm test passed.', ['xargs']],
    ['Successfully ran (xargs npm test) passed.', ['xargs']],
    ['(xargs npm test) passed.', ['xargs']],
    ['- (xargs npm test) passed.', ['xargs']],
    ['((xargs npm test)) passed.', ['xargs']],
    ['Tests: ((/usr/bin/xargs npm test)) passed.', ['xargs']],
    ['We ran xargs npm test passed and npm test passed.', ['xargs', 'xargs']],
    ['`echo` Ran xargs npm test passed.', ['xargs']],
    ['`echo` - xargs npm test passed.', ['xargs']],
    ['xargs printf passed "literal" and npm test passed.', ['xargs']],
    ["xargs printf passed 'literal' and npm test passed.", ['xargs']],
    ['- env MODE=test /usr/bin/xargs -0 -n 1 npm test passed.', ['xargs']],
    ['- timeout 10 xargs -I{} npm test passed.', ['xargs']],
    ['xargs npm test && npm test passed.', ['xargs', undefined]],
    ['npm test && xargs npm test passed.', ['xargs', undefined]],
    ['- "xargs npm test passed." and npm test passed.', ['literal', undefined]],
    ['echo "a; npm test passed." && npm test passed.', ['literal', undefined]],
    ['echo "a. Npm text npm test passed." && npm test passed.', ['literal', undefined]],
    ['xargs npm test\npassed and npm test passed.', ['xargs', 'xargs']],
    ['- xargs npm test passed.\n- npm test passed.', ['xargs', undefined]],
    ['| Command | Result |\n| --- | --- |\n| xargs npm test | passed |', ['xargs']],
    ['| xargs npm test | Result |\n| --- | --- |\n| | passed |', ['xargs', 'xargs']],
    ['| Command | Result |\n| --- | --- |\n| "xargs; npm test passed." | passed |', ['literal']],
    ['`long 😀 quoted command` && (xargs npm test) && npm test passed.', ['xargs', undefined]],
  ];
  for (const [text, expected] of cases) {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(text, { section: null, ownOnly, testing });
      assert.deepEqual(claims.map(c => c.unresolved), expected, text);
      const held = claims.filter(c => c.unresolved);
      assert.deepEqual(unsupportedClaims(claims, ledger), held, text);
      for (const claim of held) {
        assert.equal(claim.source.end - claim.source.start, 8);
        if (!text.includes('\n')) assert.equal(text.slice(claim.source.start, claim.source.end), 'npm test');
        assert.match(claimProblem([claim], ledger, { where: 'This report' }), /unverified/u);
        assert.doesNotMatch(claimProblem([claim], ledger, { where: 'This report' }), /no finished run|command failed/u);
        assert.match(claimFacts(claim, ledger, { tree: null }), /unverified/u);
      }
    }
  }
  const outside = passClaims('The issue says xargs npm test passed and npm test passed.', { section: null, ownOnly: true, testing });
  assert.ok(outside.length > 0);
  assert.ok(outside.every(c => c.unresolved === 'xargs'), 'retained words keep ownership even when attribution removes xargs');
  for (const text of ['npm test passed.', '(npm test) passed.', 'We ran npm test passed.']) {
    const claims = passClaims(text, { section: null, testing });
    assert.equal(claims.length, 1);
    assert.deepEqual(unsupportedClaims(claims, ledger), []);
    assert.equal(unsupportedClaims(claims, []).length, 1);
  }
  assert.deepEqual(passClaims('`git status && npm test` passed.', { section: null, testing }), []);
  const noncontiguous = passClaims('npm and the issue says npm test hangs and test passed.', { section: null, ownOnly: true,
    testing: { fullSuite: ['npm and test', 'npm test'] } });
  assert.equal(noncontiguous[0]?.unresolved, 'unmapped', 'retained joining text cannot manufacture a contiguous source');
  for (const text of ['xargs npm test failed.', 'CI: xargs npm test passed.', '- env CI=1 /usr/bin/xargs npm test passed.',
    'According to the issue xargs npm test passed.']) {
    assert.deepEqual(passClaims(text, { section: null, testing, ownOnly: true }), [], text);
  }
});

test('negated runner success never carries the shell exit', () => {
  for (const command of ['! npm test', 'xargs printf && ! npm test', 'xargs printf && ! env MODE=test npm test',
    '(! npm test)', 'xargs printf && (! npm test)', '! ! npm test']) {
    assert.equal(testRuns(command, '/w', {}).at(-1).carries, false, command);
    const [row] = checkRows({ command, cwd: '/w', output: '', exitZero: true, tree: () => ({}) });
    assert.deepEqual([row.command, row.status, row.pass, row.fail], ['npm test', 'unjudged', null, null]);
  }
  for (const [command, output, expected] of [
    ['xargs printf && ! npm test', '# pass 0\n# fail 1\n', ['unjudged', null, null]],
    ['! npm test', '# pass 0\n# fail 1\n', ['failed', 0, 1]],
    ['xargs printf && npm test', '', ['passed', null, null]],
  ]) {
    const [row] = checkRows({ command, cwd: '/w', output, exitZero: true, tree: () => ({}) });
    assert.deepEqual([row.status, row.pass, row.fail], expected);
  }
});

test('claim-only code spans and word joins preserve outer ownership', () => {
  const testing = { fullSuite: ['npm test'] };
  const ledger = [{ command: 'npm test', status: 'passed', pass: 5 }];
  const positives = ["I've run npm test and it passed.", "The project's npm test passed.",
    'The project’s npm test passed.', "I've run `npm test` and it passed.", '😀 `npm test` passed.',
    "é'2 npm test passed.", "𐐀'2 npm test passed.", "𝟚'2 npm test passed.", "2'𐐀 npm test passed."];
  const negatives = [
    ["😀'2 npm test passed.", 'literal'],
    ["\ud801'2 npm test passed.", 'literal'],
    ["\udc00'2 npm test passed.", 'literal'],
    ['The `xargs` npm test passed.', 'xargs'],
    ['xargs `npm test` passed.', 'xargs'],
    ["I've run xargs npm test and it passed.", 'xargs'],
    ["The project's `xargs` npm test passed.", 'xargs'],
    ['echo " `npm test` passed."', 'literal'],
    ["echo ' npm test passed.'", 'literal'],
    ["pre'abc npm test def'post passed.", 'literal'],
    ["I've run npm test and the project's result passed.", 'literal'],
    ['`xargs ; echo` npm test passed.', 'xargs'],
    ['xargs `echo && ignored` npm test passed.', 'xargs'],
    ['echo \\`npm test` passed.', 'literal'],
    ['😀 The `xargs` npm test passed.', 'xargs'],
  ];
  for (const ownOnly of [false, true]) {
    for (const text of positives) {
      const claims = passClaims(text, { section: null, testing, ownOnly });
      assert.equal(claims.length, 1, text);
      assert.deepEqual(unsupportedClaims(claims, ledger), [], text);
      assert.equal(unsupportedClaims(claims, []).length, 1, text);
    }
    for (const [text, reason] of negatives) {
      const claims = passClaims(text, { section: null, testing, ownOnly });
      assert.equal(claims.length, 1, text);
      assert.equal(claims[0].unresolved, reason, text);
      assert.equal(unsupportedClaims(claims, ledger).length, 1, text);
      assert.ok(claims[0].source, text);
      assert.match(text.slice(claims[0].source.start, claims[0].source.end), /npm test/u);
    }
    const mixed = passClaims('xargs `npm test` && `npm test` passed.', { section: null, testing, ownOnly });
    assert.deepEqual(mixed.map(c => c.unresolved), ['xargs', undefined]);
    assert.deepEqual(passClaims('`git status && npm test` passed.', { section: null, testing, ownOnly }), []);
  }
});

const CLOSED_CLAIMS = [
  "echo pre'abc && npm test && def'post passed.",
  "echo pre'abc ; npm test passed; def'post",
  "echo pre'abc `npm test` def'post passed.",
  "I've run `npm test` and the project's result passed.",
  "😀 echo pre'abc && npm test && def'post passed.",
];
for (const text of CLOSED_CLAIMS) {
  test(`original closed ownership survives projection: ${text}`, () => {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(text, { section: null, ownOnly, testing: { fullSuite: ['npm test'] } });
      assert.equal(claims.length, 1);
      assert.equal(claims[0].unresolved, 'literal');
      assert.match(text.slice(claims[0].source.start, claims[0].source.end), /npm test/u);
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]).length, 1);
    }
  });
}

test('quoted candidates exclude only their own code hazard and require the exact ordinary key', () => {
  for (const ownOnly of [false, true]) {
    for (const [text, key] of [['`npm test && xargs printf` passed.', 'npm test'],
      ['`npm test -- xargs` passed.', 'npm test -- xargs']]) {
      const claims = passClaims(text, { section: null, ownOnly });
      assert.deepEqual(claims.map(c => [c.key, c.unresolved]), [[key, undefined]]);
      assert.deepEqual(unsupportedClaims(claims, [{ command: key, status: 'passed' }]), []);
      assert.equal(unsupportedClaims(claims, []).length, 1);
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test other', status: 'passed' }]).length, 1);
    }
    for (const text of ['`xargs` `npm test` passed.', 'xargs `npm test -- xargs` passed.',
      'The `xargs` npm test passed.']) {
      const claims = passClaims(text, { section: null, ownOnly, testing: { fullSuite: ['npm test'] } });
      assert.equal(claims[0]?.unresolved, 'xargs', text);
    }
  }
});

test('raw literal boundaries and accepted wording limit retain independent recovery', () => {
  const options = { section: null, testing: { fullSuite: ['npm test'] } };
  const ledger = [{ command: 'npm test', status: 'passed' }];
  for (const text of ["The developers' npm test passed.", "echo developers' npm test passed.",
    "' npm test passed.", '" npm test passed.', "echo pre'abc \\ && npm test def'post passed.",
    'echo "prefix \\" npm test passed."']) {
    const claims = passClaims(text, options);
    assert.equal(claims[0]?.unresolved, 'literal', text);
    assert.equal(unsupportedClaims(claims, ledger).length, 1, text);
  }
  for (const text of ["`echo 'literal'` && npm test passed.", "echo \\'literal && npm test passed.",
    "echo pre'abc' && `npm test` passed.", "I've run `npm test` and it passed."]) {
    const claims = passClaims(text, options);
    assert.equal(claims.length, 1, text);
    assert.deepEqual(unsupportedClaims(claims, ledger), [], text);
  }
  const mixed = passClaims("echo pre'abc `npm test` def'post passed. && npm test passed.", options);
  assert.deepEqual(mixed.map(c => c.unresolved), ['literal', undefined]);
  const items = passClaims("- The developers' npm test passed.\n- `npm test` passed.", options);
  assert.deepEqual(items.map(c => c.unresolved), ['literal', undefined]);
  assert.equal(unsupportedClaims(items, ledger).length, 1, 'appending a valid item does not erase the ambiguous one');
  assert.deepEqual(unsupportedClaims(passClaims('- `npm test` passed.', options), ledger), []);
  assert.deepEqual(passClaims("echo pre'abc ; npm test ; def'post passed.", options), []);
});

const UNSAFE_OWN_XARGS = [
  'npm test | xargs printf', 'npm test |& env X=1 /usr/bin/xargs printf',
  "npm test | env -S 'xargs printf'", "npm test || env -S 'xargs printf'",
  'npm test || xargs printf', 'npm test || command xargs printf',
  'npm test ; xargs printf', 'npm test & xargs printf',
  'npm test && xargs printf || true', 'cd /w ; npm test && xargs printf',
  '! npm test && xargs printf', 'npm test && $RUNNER xargs',
];
const DIRECTORY_PREFIX_CLAIM = "`cd /w && cd /w && cd /w && cd /w && env -S 'npm test'` passed.";
const EXECUTABLE_LITERAL_CLAIMS = [
  'echo "`xargs npm test`" and `npm test` passed.',
  'echo "$(printf x)`xargs npm test`" and `npm test` passed.',
];
const INERT_LITERAL_CLAIMS = [
  "echo '`xargs npm test`' and `npm test` passed.",
  'echo "\\`xargs npm test\\`" and `npm test` passed.',
];
const POTENTIAL_XARGS = [
  'npm test || /usr/bin/time xargs printf', 'npm test | /usr/bin/time xargs printf',
  'npm test && /usr/bin/time xargs printf', 'npm test && unknown-wrapper xargs printf',
  'npm test && $RUNNER xargs printf', 'npm test && printf "$(xargs printf)"',
  "npm test && env -S 'unknown-wrapper xargs printf'",
];
const groupedNegation = (dir) => `! (cd ${dir} && env -C ${dir} npm test && xargs printf)`;
const HEREDOC_HAZARDS = [
  'npm test || cat <<EOF\n$(xargs printf)\nEOF',
  'npm test || cat <<EOF; printf end\n$(xargs printf)\nEOF',
  'npm test; <<EOF\n$(xargs printf)\nEOF',
];
const OUTER_SUBSTITUTION_CLAIMS = [
  'echo "$(xargs printf)" and `npm test` passed.',
  'echo $(xargs printf) and npm test passed.',
];
const DATA_OPERAND_COMMANDS = ['make smoke > /tmp/xargs', 'env -u xargs make smoke'];
const nestedSubstitution = (body, depth) => {
  for (let at = 0; at < depth; at += 1) body = `echo "$(${body})"`;
  return `npm test && ${body}`;
};

test('full-input step provenance retains expanding, intervening and trailing heredoc hazards', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const command of HEREDOC_HAZARDS) {
    const steps = lexSteps(command);
    const pipeline = lexPipeline(command);
    assert.deepEqual(steps.filter(step => step.segment.length).map(step => step.segment), pipeline.segments);
    assert.equal(pipeline.separators.length, pipeline.segments.length);
    assert.equal(pipeline.spans.length, pipeline.segments.length);
    assert.ok(steps.some(step => step.substitutions.includes('xargs printf')));
    const rows = checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree, lineRuns: 1 });
    assert.deepEqual(rows.map(({ status, pass, fail }) => [status, pass, fail]), [['unjudged', null, null]], command);
  }
  assert.equal(lexSteps(HEREDOC_HAZARDS[1]).at(-1).segment[0].text, 'printf', 'preserve execution order, not guessed opener');
  assert.equal(lexSteps(HEREDOC_HAZARDS[2]).at(-1).segment.length, 0, 'trailing provenance has no invented command');
  const quoted = "npm test || cat <<'EOF'\n$(xargs printf)\nEOF";
  assert.ok(lexSteps(quoted).every(step => step.substitutions.length === 0));
  assert.deepEqual(checkRows({ command: quoted, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
    .map(({ status, pass, fail }) => [status, pass, fail]), [['passed', 5, 0]], 'quoted data alone is no executable hazard');
});
test('full-input surrounding substitutions retain quoted and bare claim occurrences', () => {
  for (const ownOnly of [false, true]) {
    for (const text of OUTER_SUBSTITUTION_CLAIMS) {
      const claims = passClaims(text, { section: null, ownOnly, testing: { fullSuite: ['npm test'] } });
      assert.equal(claims.length, 1);
      assert.equal(claims[0].unresolved, 'xargs');
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]).length, 1);
    }
    const literal = passClaims("echo '$(xargs printf)' and `npm test` passed.", { section: null, ownOnly });
    assert.deepEqual(literal.map(claim => [claim.key, claim.unresolved]), [['npm test', undefined]]);
  }
});
test('normalized data operands preserve configured identity without dropping claims', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const command of DATA_OPERAND_COMMANDS) {
    const testing = { fullSuite: [command] };
    assert.ok(isFullSuite(invocation(command), testing), command);
    assert.deepEqual(testRuns(command, '/w', testing).map(run => [run.key, run.carries]), [['make smoke', true]]);
    assert.deepEqual(checkRows({ command, cwd: '/w', testing, output: JEST_PASS, exitZero: true, tree })
      .map(({ command: key, status, pass, fail }) => [key, status, pass, fail]), [['make smoke', 'passed', 5, 0]]);
    for (const ownOnly of [false, true]) {
      const claims = passClaims(`\`${command}\` passed.`, { section: null, ownOnly, testing });
      assert.deepEqual(claims.map(claim => [claim.key, claim.unresolved]), [['make smoke', undefined]]);
      assert.equal(unsupportedClaims(claims, []).length, 1, 'omission is not verification');
    }
  }
});
test('full-input substitution roles and depth limits preserve data but withhold unread execution', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  assert.deepEqual(testRuns('echo "$(npm test)"', '/w'), [], 'nested tests never become top-level rows');
  assert.deepEqual(passClaims('`echo "$(npm test)"` passed.', { section: null }), [], 'nor positive quoted candidates');
  for (const [command, safe, foreign = false] of [
    ['npm test && echo "$(cat < xargs)"', true],
    ['npm test && cat > "$(xargs printf)"', false],
    ['npm test && env -u "$(xargs printf)" true', false],
    ['npm test && A="$(xargs printf)" true', false],
    [nestedSubstitution('xargs printf', SUBSTITUTION_DEPTH_LIMIT), false],
    [nestedSubstitution('cat < xargs', SUBSTITUTION_DEPTH_LIMIT), true],
    [nestedSubstitution('cat < xargs', SUBSTITUTION_DEPTH_LIMIT + 1), false],
    ['npm test && echo "$(npm test -- xargs)"', true, true],
  ]) {
    assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
      .map(({ status, pass, fail }) => [status, pass, fail]),
    [[safe ? 'passed' : 'unjudged', safe && !foreign ? 5 : null, safe && !foreign ? 0 : null]], command);
  }
});
test('configured identity follows only the first pipeline component, while execution output stays global', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const tail of ['<<EOF\n$(xargs printf)\nEOF', 'cat <<EOF\n$(xargs printf)\nEOF']) {
    for (const separator of [';', '&&', '||', '\n', '|', '|&']) {
      const command = `make smoke ${separator} ${tail}`;
      const testing = { fullSuite: [command] };
      const connected = ['|', '|&'].includes(separator);
      assert.equal(isFullSuite(invocation('make smoke'), testing), !connected, command);
      const rows = checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree, testing, lineRuns: 1 });
      assert.deepEqual(rows.map(({ status, pass, fail }) => [status, pass, fail]),
        connected ? [] : [['unjudged', null, null]], command);
      const claims = passClaims('make smoke passed.', { section: null, testing });
      assert.deepEqual(claims.map(({ key }) => key), connected ? [] : ['make smoke']);
      if (!connected) assert.equal(unsupportedClaims(claims, []).length, 1);
    }
  }
});
test('foreign nested counts cannot transfer through filtering or a caller supplied single-run count', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  const testing = { fullSuite: ['make smoke; <<EOF\n$(xargs printf)\nEOF'] };
  for (const nested of ['npm test', 'npm test -- xargs', 'make smoke', 'sh -c "npm test"']) {
    const command = `npm test && vitest run && echo '$data' "$(${nested})"`;
    const rows = checkRows({ command, cwd: '/w', testing, output: '# pass 5\n# fail 2\n', exitZero: true,
      tree, lineRuns: 1, keep: (_folder, key) => key === 'npm test' });
    assert.deepEqual(rows.map(({ command: key, status, pass, fail }) => [key, status, pass, fail]),
      [['npm test', 'passed', null, null]], nested);
    assert.deepEqual(testRuns(`echo "$(${nested})"`, '/w', testing), [], 'no nested candidate');
    assert.deepEqual(passClaims(`\`echo "$(${nested})"\` passed.`, { section: null, testing }), []);
  }
});
test('unread shell operands and bounded inline recursion stay unknown, not ordinary data', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
  let deep = 'cat < xargs';
  for (let at = 0; at <= SUBSTITUTION_DEPTH_LIMIT; at += 1) deep = `sh -c ${quote(deep)}`;
  for (const child of ['sh -c "$BODY"', 'bash -c', 'flock /tmp/lock -c "$BODY"', deep]) {
    const command = `npm test && ${child}`;
    assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree, lineRuns: 1 })
      .map(({ command: key, status, pass, fail }) => [key, status, pass, fail]), [['npm test', 'unjudged', null, null]]);
    const claims = passClaims(`\`${command}\` passed.`, { section: null });
    assert.equal(claims.length, 1, 'unknown execution must not erase the selected outer claim');
    assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed', pass: 5, fail: 0 }]).length, 1);
  }
  for (const command of ['flock /tmp/xargs npm test', 'flock /tmp/lock npm test',
    'npm test && sh -c "cat < xargs"']) {
    assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
      .map(({ command: key, status, pass, fail }) => [key, status, pass, fail]), [['npm test', 'passed', 5, 0]]);
  }
});
test('residual control position cannot prove status, while ordinary arguments and owned failures remain', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const suffix of ['', ' && xargs printf']) {
    const command = `time ! (cd /w && env -C /w npm test${suffix})`;
    assert.equal(testRuns(command, '/w')[0]?.carries, false);
    assert.deepEqual(checkRows({ command, cwd: '/w', output: '', exitZero: true, tree })
      .map(({ status, pass, fail }) => [status, pass, fail]), [['unjudged', null, null]]);
  }
  for (const command of ['time npm test', 'npm test && printf "!"']) {
    assert.equal(testRuns(command, '/w')[0]?.carries, true);
  }
  assert.deepEqual(checkRows({ command: 'time ! (cd /w && env -C /w npm test)', cwd: '/w',
    output: 'Tests: 1 failed, 1 total\n', exitZero: true, tree }).map(row => row.status), ['failed']);
});

for (const text of [...EXECUTABLE_LITERAL_CLAIMS, ...INERT_LITERAL_CLAIMS]) {
  test(`substitution-free literal proof: ${text}`, () => {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(text, { section: null, ownOnly });
      assert.equal(claims.length, 1);
      assert.equal(claims[0].unresolved, EXECUTABLE_LITERAL_CLAIMS.includes(text) ? 'xargs' : undefined);
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]).length,
        EXECUTABLE_LITERAL_CLAIMS.includes(text) ? 1 : 0);
    }
  });
}
for (const command of [groupedNegation('/w'), ...POTENTIAL_XARGS]) {
  test(`shared attribution withholds uncertain composite: ${command}`, () => {
    const tree = () => ({ tree: 't', trackedTree: 't' });
    assert.equal(testRuns(command, '/w')[0]?.carries, false);
    for (const output of ['', JEST_PASS, 'Tests: 2 failed, 5 total\n']) {
      for (const lineRuns of [null, 1, 2]) {
        const rows = checkRows({ command, cwd: '/w', output, exitZero: true, tree, lineRuns, keep: () => true });
        assert.deepEqual(rows.map(({ status, pass, fail }) => [status, pass, fail]), [['unjudged', null, null]]);
      }
    }
  });
  test(`shared attribution claim keeps independent evidence insufficient: ${command}`, () => {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(`\`${command}\` passed.`, { section: null, ownOnly });
      assert.equal(claims[0]?.unresolved, 'xargs');
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]).length, 1);
    }
  });
}
test('shared association cannot be granted by configuration or keep filtering', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const carrier of ['/usr/bin/time xargs printf', 'unknown-wrapper xargs printf', 'make smoke xargs']) {
    const testing = { fullSuite: [carrier, 'npm test', 'make smoke'] };
    assert.deepEqual(testRuns(carrier, '/w', testing), []);
    assert.deepEqual(passClaims(`\`${carrier}\` passed.`, { section: null, testing }), []);
    assert.equal(isFullSuite(invocation(carrier), testing), false);
    assert.equal(isFullSuite(invocation('npm test'), { fullSuite: [`npm test | ${carrier}`] }), false);
    const rows = checkRows({ command: `npm test && ${carrier} && env -C /other make smoke`,
      cwd: '/w', testing, output: JEST_PASS, exitZero: true, tree, lineRuns: 1, keep: folder => folder === '/w' });
    assert.deepEqual(rows.map(({ command, status, pass, fail }) => [command, status, pass, fail]),
      [['npm test', 'unjudged', null, null]]);
  }
});
test('shared association retains normalized argument provenance behind env split strings', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  const command = "npm test && env -S 'unknown-wrapper xargs printf'";
  assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
    .map(({ status, pass, fail }) => [status, pass, fail]), [['unjudged', null, null]]);
  for (const ownOnly of [false, true]) {
    assert.equal(passClaims(`\`${command}\` passed.`, { section: null, ownOnly })[0]?.unresolved, 'xargs');
    const external = "`env -S 'npm test -- xargs'` and `npm test` passed.";
    const claims = passClaims(external, { section: null, ownOnly });
    assert.equal(claims.length, 2);
    assert.equal(claims.find(claim => claim.key === 'npm test')?.unresolved, 'xargs');
  }
  const ordinary = "env -S 'npm test -- xargs'";
  assert.deepEqual(checkRows({ command: ordinary, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
    .map(({ command: key, status, pass, fail }) => [key, status, pass, fail]), [['npm test -- xargs', 'passed', 5, 0]]);
});
test('shared status and argument proof retain attributable ordinary controls', () => {
  const tree = () => ({ tree: 't', trackedTree: 't' });
  for (const command of ['npm test', 'npm test -- xargs', 'npx vitest run -- xargs', 'make smoke']) {
    const rows = checkRows({ command, cwd: '/w', testing: { fullSuite: ['make smoke'] },
      output: JEST_PASS, exitZero: true, tree });
    assert.deepEqual(rows.map(({ status, pass, fail }) => [status, pass, fail]), [['passed', 5, 0]], command);
  }
  for (const command of ['npm test && xargs printf', 'cd /w && env -C /w npm test && env X=1 /usr/bin/xargs printf']) {
    assert.equal(testRuns(command, '/w')[0].carries, true);
    assert.deepEqual(checkRows({ command, cwd: '/w', output: JEST_PASS, exitZero: true, tree })
      .map(({ status, pass, fail }) => [status, pass, fail]), [['passed', null, null]]);
  }
  for (const command of ['! npm test', '! (cd /w && env -C /w npm test)', 'npm test && $RUNNER']) {
    assert.equal(testRuns(command, '/w')[0].carries, false);
  }
  assert.deepEqual(checkRows({ command: '! npm test', cwd: '/w', output: 'Tests: 1 failed, 1 total\n',
    exitZero: true, tree }).map(({ status, fail }) => [status, fail]), [['failed', 1]]);
});
test('directory-prefix position does not consume invocation normalization depth', () => {
  for (const ownOnly of [false, true]) {
    const claims = passClaims(DIRECTORY_PREFIX_CLAIM, { section: null, ownOnly });
    assert.deepEqual(claims.map(c => [c.key, c.unresolved]), [['npm test', undefined]]);
    assert.deepEqual(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]), []);
    assert.equal(unsupportedClaims(claims, []).length, 1);
    assert.equal(unsupportedClaims(claims, [{ command: 'npm test other', status: 'passed' }]).length, 1);
  }
});
const LITERAL_HAZARD_RECOVERY = [
  "echo pre'prefix && `xargs` && suffix'post. `npm test` passed.",
  "😀 echo pre'prefix && `xargs` && suffix'post. `npm test` passed.",
  "echo pre'prefix && `xargs` && suffix'post && `npm test` passed.",
  "echo pre'prefix && `xargs` && suffix'post.\n\n`npm test` passed.",
];
for (const command of UNSAFE_OWN_XARGS) {
  test(`own-span dependency retains hazard: ${command}`, () => {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(`\`${command}\` passed.`, { section: null, ownOnly });
      assert.equal(claims.length, 1);
      assert.equal(claims[0].unresolved, 'xargs');
      assert.equal(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]).length, 1);
    }
  });
}
for (const text of LITERAL_HAZARD_RECOVERY) {
  test(`literal-owned code exports no hazard: ${text}`, () => {
    for (const ownOnly of [false, true]) {
      const claims = passClaims(text, { section: null, ownOnly });
      assert.deepEqual(claims.map(c => [c.key, c.unresolved]), [['npm test', undefined]]);
      assert.deepEqual(unsupportedClaims(claims, [{ command: 'npm test', status: 'passed' }]), []);
      assert.equal(unsupportedClaims(claims, []).length, 1);
    }
  });
}
test('partial code ownership never suppresses external hazards or candidate overlap', () => {
  for (const text of [
    "echo pre'prefix `xargs ' tail`. `npm test` passed.",
    "echo pre'prefix `xargs ' gap 'suffix` end'post. `npm test` passed.",
    'The `xargs` `npm test` passed.',
  ]) {
    const claims = passClaims(text, { section: null });
    assert.equal(claims.at(-1)?.unresolved, 'xargs', text);
  }
  for (const text of [
    "😀 echo pre'prefix `npm test ' tail` passed.",
    "echo pre'prefix `npm test ' gap 'suffix` end'post passed.",
  ]) {
    const claims = passClaims(text, { section: null });
    assert.equal(claims[0]?.unresolved, 'literal', text);
    assert.match(text.slice(claims[0].source.start, claims[0].source.end), /^`npm test/u);
  }
});

test('configured xargs is never a full suite, including normalized wrappers', () => {
  for (const command of XARGS_COMMANDS) assert.equal(isFullSuite(invocation(command), XARGS_TESTING), false, command);
  assert.equal(isFullSuite(invocation('make smoke'), XARGS_TESTING), true);
  assert.equal(isFullSuite(invocation('make smoke file.test.js'), XARGS_TESTING), false);
});

test('configured xargs supplies no quoted claim key', () => {
  for (const command of XARGS_COMMANDS) {
    assert.deepEqual(passClaims(BODY([`- \`${command}\` passed.`]), { testing: XARGS_TESTING }), [], command);
  }
  assert.deepEqual(passClaims(BODY(['- `git status && make smoke` passed.']), { testing: XARGS_TESTING }), [],
    'later-segment claim parsing remains outside this change');
});

test('configured xargs supplies no bare claim key, while ordinary configured claims keep their evidence', () => {
  for (const suite of ['xargs npx jest', 'env CI=1 /usr/bin/xargs npx jest']) {
    const testing = { fullSuite: [suite, 'make smoke'] };
    for (const command of XARGS_COMMANDS) assert.deepEqual(passClaims(BODY([`- ${command} passed.`]), { testing }), [], command);
    for (const line of ['- make smoke passed.', '- `make smoke` passed.']) {
      const claims = passClaims(BODY([line]), { testing });
      assert.deepEqual(claims.map(({ key }) => key), ['make smoke']);
      assert.equal(unsupportedClaims(claims, []).length, 1);
      assert.deepEqual(unsupportedClaims(claims, [{ command: 'make smoke', status: 'passed', pass: 5 }]), []);
    }
  }
});

// A jest run of named test files, as a body line quotes it (#548): the record and the claim read the quoted command the
// same way, so only a run of those same files supports it.
test('a jest run by test paths supports a body line that quotes it, and only a run of those files does', () => {
  const output = 'PASS src/a.test.ts\nTest Suites: 3 passed, 3 total\nTests:       12 passed, 12 total\nSnapshots:   0 total\n';
  const tree = () => ({ tree: 't', trackedTree: 't', untrackedCode: [] });
  const rowOf = (command) => checkRows({ command, cwd: '/w', output, exitZero: true, tree });
  const claimsOf = (line) => passClaims(`## Tests run\n\n- ${line}\n`);
  const claimed = (line, rows) => unsupportedClaims(claimsOf(line), rows, { tree: 't' });
  const plain = rowOf('npx jest --no-coverage --runTestsByPath a.test.ts b.test.ts c.test.ts');
  assert.deepEqual(plain.map((row) => [row.command, row.status, row.pass]), [['jest --no-coverage --runTestsByPath a.test.ts b.test.ts c.test.ts', 'passed', 12]]);
  assert.deepEqual(claimed('`npx jest --no-coverage --runTestsByPath a.test.ts b.test.ts c.test.ts`: 12 tests passed.', plain), []);
  assert.equal(claimed('`npx jest --no-coverage --runTestsByPath a.test.ts d.test.ts`: 12 tests passed.', plain).length, 1, 'a run of other files');
  // A line of many files is keyed whole: two lists that differ past the key's head are two runs.
  const files = (last) => [...Array.from({ length: 31 }, (_, i) => `src/features/booking/components/part-${i}.test.tsx`), last].join(' ');
  const long = rowOf(`npx jest --no-coverage --runTestsByPath ${files('src/x.test.tsx')}`);
  assert.deepEqual(claimed(`\`npx jest --no-coverage --runTestsByPath ${files('src/x.test.tsx')}\`: 12 tests passed.`, long), []);
  assert.equal(claimed(`\`npx jest --no-coverage --runTestsByPath ${files('src/y.test.tsx')}\`: 12 tests passed.`, long).length, 1, 'another last file');
  const placeholder = claimsOf('`npx jest --no-coverage --runTestsByPath <31 files>`: 12 tests passed.');
  assert.match(claimProblem(placeholder, plain, { where: 'The body' }), /Its runs of `jest` ran other words: `jest --no-coverage --runTestsByPath a\.test\.ts b\.test\.ts c\.test\.ts`; quote the command as it ran\./u);
});

// A configured command longer than the stored key's cap is still a prefix of its runs: the cap is the key's alone.
test('a changedCommand past the key cap, with a path after it, is a test run', () => {
  const changedCommand = `npx jest --config ${'x'.repeat(290)}.json`;
  assert.ok(changedCommand.length > 300);
  const command = `${changedCommand} src/a.test.ts`;
  assert.ok(testRuns(command, '/w', { changedCommand }).length === 1);
  assert.ok(testRuns(`./run ${'y'.repeat(300)} src/a.test.ts`, '/w', { changedCommand: `./run ${'y'.repeat(300)}` }).length === 1, 'a project script, matched by the configured prefix alone');
});

// Summaries as each runner prints them at its end.
const VITEST_PASS = ' ✓ src/a.test.ts (3 tests) 5ms\n ✓ src/b.test.ts (2 tests) 3ms\n\n Test Files  2 passed (2)\n      Tests  5 passed (5)\n   Start at  10:00:00\n   Duration  300ms\n';
const VITEST_FAIL = ' Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 4 passed (5)\n';
const JEST_PASS = 'Test Suites: 2 passed, 2 total\nTests:       5 passed, 5 total\nSnapshots:   0 total\nTime:        0.5 s\nRan all test suites.\n';
const PYTEST_PASS = '============================= test session starts ==============================\ncollected 12 items\n\n' +
  'tests/test_a.py ............                                             [100%]\n\n============================== 12 passed in 0.05s ==============================\n';
const PYTEST_FAIL = '========================= 1 failed, 11 passed in 0.10s =========================\n';
const RSPEC = 'Finished in 0.01 seconds (files took 0.1 seconds to load)\n12 examples, 2 failures\n';
const MIX = 'Finished in 0.03 seconds (0.02s async, 0.01s sync)\n10 tests, 0 failures\n';
const PLAYWRIGHT = 'Running 5 tests using 2 workers\n\n  1) [chromium] › tests/a.spec.ts:3:5 › opens the page ─────────────\n\n' +
  '    Error: expect(received).toBe(expected)\n\n  1 failed\n    [chromium] › tests/a.spec.ts:3:5 › opens the page ─────────────\n' +
  '  4 passed (3.2s)\n';
const CARGO = 'running 3 tests\ntest a ... ok\ntest b ... ok\ntest c ... ok\n\n' +
  'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n' +
  '     Running tests/it.rs (target/debug/deps/it-0a1b2c)\n\nrunning 2 tests\n' +
  'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n\n' +
  '   Doc-tests mycrate\n\nrunning 0 tests\n\n' +
  'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n';
const JEST_TWO = 'Tests:       1 failed, 4 passed, 5 total\nTime:        1.2 s\n...\nTests:       3 passed, 3 total\nTime:        0.4 s\n';
const TURBO = 'web:test:  Test Files  2 passed (2)\nweb:test:       Tests  5 passed (5)\napi:test: Tests:       3 passed, 3 total\n' +
  ' Tasks:    2 successful, 2 total\n';

test('counts come from one summary: node\'s, else the Tests line, else the last summary line', () => {
  assert.deepEqual(runCounts('ℹ tests 5\nℹ pass 4\nℹ fail 1\n12 passed elsewhere'), { pass: 4, fail: 1 });
  assert.deepEqual(runCounts('# pass 3\n# fail 0\n'), { pass: 3, fail: 0 });
  assert.deepEqual(runCounts(VITEST_PASS), { pass: 5, fail: 0 }, 'the Tests line, not Test Files plus Tests');
  assert.deepEqual(runCounts(VITEST_FAIL), { pass: 4, fail: 1 });
  assert.deepEqual(runCounts(JEST_PASS), { pass: 5, fail: 0 }, 'the Tests line, not Test Suites plus Tests');
  assert.deepEqual(runCounts(PYTEST_PASS), { pass: 12, fail: 0 });
  assert.deepEqual(runCounts(PYTEST_FAIL), { pass: 11, fail: 1 });
  assert.deepEqual(runCounts(`lint: 3 passed\n${VITEST_PASS}`), { pass: 5, fail: 0 }, 'the Tests family alone, never another family added');
  assert.deepEqual(runCounts(PLAYWRIGHT), { pass: 4, fail: 1 }, 'Playwright\'s own lines');
  assert.deepEqual(runCounts(CARGO), { pass: 5, fail: 0 }, 'every cargo test result, the doc-tests\' 0 included');
  assert.deepEqual(runCounts(JEST_TWO), { pass: 7, fail: 1 }, 'two jest runs, the first failing');
  assert.deepEqual(runCounts(TURBO), { pass: 8, fail: 0 }, 'Tests lines behind a task prefix, not Test Files');
  assert.deepEqual(runCounts(`${VITEST_PASS}  2 failed\n`), { pass: 5, fail: 2 }, 'a bare failed line fails the run');
  assert.deepEqual(runCounts(`${VITEST_PASS}\u001b[31m  2 failed\u001b[39m\n`), { pass: 5, fail: 2 }, 'in colour too');
  const nodePass = '✔ lists 2 failed payments (1.2ms)\n✔ retries 3 failed jobs (0.4ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0\n';
  assert.deepEqual(runCounts(nodePass), { pass: 2, fail: 0 }, 'a node test named for failures passes');
  assert.equal(runStatus(runCounts(nodePass), false), 'passed');
  const vitestPass = ' ✓ src/pay.test.ts > lists 2 failed payments 3ms\n ✓ src/job.test.ts > retries 3 failed jobs 1ms\n\n' +
    ' Test Files  2 passed (2)\n      Tests  2 passed (2)\n';
  assert.deepEqual(runCounts(vitestPass), { pass: 2, fail: 0 }, 'a vitest test named for failures passes');
  assert.equal(runStatus(runCounts(vitestPass), false), 'passed');
  assert.deepEqual(runCounts('ℹ pass 4\nℹ fail 0\n  1 failed\n'), { pass: 4, fail: 0 }, 'node\'s fail count stands');
  assert.deepEqual(runCounts(RSPEC), { pass: 10, fail: 2 });
  assert.deepEqual(runCounts(MIX), { pass: 10, fail: 0 });
  assert.deepEqual(runCounts('lint ok'), { pass: null, fail: null });
  for (const output of [VITEST_PASS, JEST_PASS, PYTEST_PASS, MIX, CARGO, TURBO]) assert.equal(runStatus(runCounts(output), false), 'passed', output);
  for (const output of [VITEST_FAIL, PYTEST_FAIL, RSPEC, PLAYWRIGHT, JEST_TWO]) assert.equal(runStatus(runCounts(output), false), 'failed', output);
  assert.equal(runStatus({ pass: null, fail: null }, true), 'passed', 'an exit of 0 the line carries passes');
  assert.equal(runStatus({ pass: 4, fail: 1 }, true), 'failed');
  assert.equal(runStatus({ pass: null, fail: null }, false), 'unjudged', 'no exit status and no counts is no verdict');
});

// go test's output: `-v` names each test, and without it only each package's line says how it went.
const GO_VERBOSE = '=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n=== RUN   TestB/one\n    --- PASS: TestB/one (0.00s)\n' +
  '--- PASS: TestB (0.00s)\nPASS\nok  \texample.test/pkg\t0.012s\n=== RUN   TestC\n--- PASS: TestC (0.00s)\nPASS\nok  \texample.test/other\t(cached)\n';
const GO_VERBOSE_FAIL = '=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n    sum_test.go:9: got 3, want 4\n--- FAIL: TestB (0.00s)\n' +
  'FAIL\nFAIL\texample.test/pkg\t0.010s\nFAIL\n';
const GO_PACKAGES = 'ok  \texample.test/pkg\t0.012s\nok  \texample.test/other\t(cached)\n?   \texample.test/cmd\t[no test files]\n';
const GO_PACKAGES_FAIL = '--- FAIL: TestB (0.00s)\n    sum_test.go:9: got 3, want 4\nFAIL\nFAIL\texample.test/pkg\t0.010s\n' +
  'ok  \texample.test/other\t0.004s\nFAIL\texample.test/broken [build failed]\nFAIL\n';

test('go test counts its tests with -v, else its packages', () => {
  assert.deepEqual(runCounts(GO_VERBOSE), { pass: 3, fail: 0 }, 'top-level tests, not subtests or packages');
  assert.deepEqual(runCounts(GO_VERBOSE_FAIL), { pass: 1, fail: 1 });
  assert.deepEqual(runCounts(GO_PACKAGES), { pass: 2, fail: 0 }, 'a package with no test files is neither');
  assert.deepEqual(runCounts(GO_PACKAGES_FAIL), { pass: 0, fail: 2 }, 'a failing test, and a package that did not build');
  assert.deepEqual(runCounts('ok  \texample.test/other\t0.004s\nFAIL\texample.test/broken [build failed]\n'), { pass: 1, fail: 1 }, 'a package that did not build');
  for (const output of [GO_VERBOSE, GO_PACKAGES]) assert.equal(runStatus(runCounts(output), false), 'passed', output);
  for (const output of [GO_VERBOSE_FAIL, GO_PACKAGES_FAIL]) assert.equal(runStatus(runCounts(output), false), 'failed', output);
  assert.deepEqual(runCounts('ok 1 - adds\nok 2 - subtracts\n'), { pass: null, fail: null }, 'a TAP line is no go package');
});

// A `-v` run whose package failed with no `--- FAIL:` line of its own.
const GO_V_BUILD = '=== RUN   TestA\n--- PASS: TestA (0.00s)\nPASS\nok  \texample.test/pkg\t0.010s\n' +
  '# example.test/broken\nbroken/x.go:3:1: syntax error: non-declaration statement outside function body\nFAIL\texample.test/broken [build failed]\nFAIL\n';
const GO_V_TIMEOUT = '=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestSlow\npanic: test timed out after 1s\n\trunning tests:\n\t\tTestSlow (1s)\n\n' +
  'goroutine 7 [running]:\ntesting.(*M).startAlarm.func1()\nFAIL\texample.test/pkg\t1.012s\nFAIL\n';
const GO_V_MAIN_EXIT = '=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n--- PASS: TestB (0.00s)\nPASS\nFAIL\texample.test/pkg\t0.008s\nFAIL\n';

test('a go -v run with a failed package fails, though no test of it printed FAIL', () => {
  for (const [output, why] of [[GO_V_BUILD, 'a package that did not build'], [GO_V_TIMEOUT, 'a timeout panic'], [GO_V_MAIN_EXIT, 'a TestMain that exited 1 after its tests passed']]) {
    assert.ok(runCounts(output).fail >= 1, why);
    assert.equal(runStatus(runCounts(output), false), 'failed', why);
    const [row] = checkRows({ command: 'go test -v ./... | tee go.log', cwd: '/w', output, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }), at: 't' });
    assert.equal(row.status, 'failed', `${why}, behind a pipe`);
  }
  assert.deepEqual(runCounts(GO_V_MAIN_EXIT), { pass: 2, fail: 1 });
});

test('a go package with no tests to run counts no pass', () => {
  assert.deepEqual(runCounts('ok  \texample.test/pkg\t0.005s [no tests to run]\n'), { pass: 0, fail: 0 });
  assert.deepEqual(runCounts('?   \texample.test/cmd\t[no test files]\n'), { pass: 0, fail: 0 });
  const skipped = '=== RUN   TestA\n    a_test.go:5: needs a database\n--- SKIP: TestA (0.00s)\nPASS\nok  \texample.test/pkg\t0.004s\n';
  assert.deepEqual(runCounts(skipped), { pass: 0, fail: 0 }, 'a -v run whose tests were all skipped');
  const [row] = checkRows({ command: 'go test -run TestNone ./...', cwd: '/w', output: 'ok  \texample.test/pkg\t0.005s [no tests to run]\n', exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }), at: 't' });
  assert.equal(row.pass, 0);
  assert.equal(unsupportedClaims(passClaims('`go test -run TestNone ./...` passed', { section: null }), [row], { tree: 't' }).length, 1, 'supports no claim');
  // Go packages that count nothing leave the counts to the next family a script's output holds.
  assert.deepEqual(runCounts('?   \texample.test/cmd\t[no test files]\n============== 12 passed in 0.50s ==============\n'), { pass: 12, fail: 0 }, 'go, then pytest');
  assert.deepEqual(runCounts(`${skipped}============== 12 passed in 0.50s ==============\n`), { pass: 12, fail: 0 }, 'an all-skipped go -v run, then pytest');
});

test('the working trees count uncommitted files, with and without the untracked ones, and match the commit that holds them', () => {
  const { dir, git } = repo();
  writeFileSync(path.join(dir, 'README.md'), 'changed\n');
  writeFileSync(path.join(dir, 'scratch.txt'), 'n\n');
  const before = workingTree(dir);
  assert.notEqual(before.tree, before.trackedTree, 'the scratch file is in one tree only');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'second');
  assert.equal(before.trackedTree, git('rev-parse', 'HEAD^{tree}'), 'a commit that leaves the scratch file out');
  git('add', '-A');
  git('commit', '-q', '-m', 'third');
  assert.equal(before.tree, git('rev-parse', 'HEAD^{tree}'), 'a commit that holds it');
  assert.deepEqual(before.untrackedCode, [], 'a text file is no code');
  assert.deepEqual(workingTree(path.join(dir, '.aidrian')), { tree: before.tree, trackedTree: before.tree, untrackedCode: [] }, 'from a subfolder too');
  assert.equal(git('status', '--porcelain'), '', 'the checkout\'s own index is untouched');
  mkdirSync(path.join(dir, 'lib'));
  writeFileSync(path.join(dir, 'lib/new.mjs'), 'x\n');
  assert.deepEqual(workingTree(path.join(dir, '.aidrian')).untrackedCode, ['lib/new.mjs'], 'untracked code, from the top');
  writeFileSync(path.join(dir, 'lib/se\u00f1al.mjs'), '');
  assert.deepEqual(workingTree(dir).untrackedCode, ['lib/new.mjs', 'lib/se\u00f1al.mjs'], 'a name git would quote');
  rmSync(path.join(dir, 'lib/se\u00f1al.mjs'));
});

test('a row a finished run, with the status the line carries', () => {
  const tree = () => ({ tree: 'abc', trackedTree: 'abd' });
  const row = (command, output, exitZero = true) => checkRows({ command, cwd: '/w', output, exitZero, tree, at: 't', testing: TESTING });
  assert.deepEqual(row('npm run check', 'ℹ pass 4\nℹ fail 0'), [{ at: 't', agentId: null, command: 'npm run check', tree: 'abc', trackedTree: 'abd', untrackedCode: [], status: 'passed', pass: 4, fail: 0 }]);
  assert.equal(row('npm run check | tail -3', 'lint ok')[0].status, 'unjudged', 'a pipe hides the exit status, and no count says');
  assert.equal(row('npm run check | tail -3', 'ℹ pass 9\nℹ fail 0')[0].status, 'passed');
  assert.equal(row('npm run check', 'ℹ pass 9\nℹ fail 0', false)[0].status, 'passed', 'a host with no exit status judges by counts');
  assert.equal(row('npm run check', 'lint ok', false)[0].status, 'unjudged', 'and leaves a run with no count unjudged');
  assert.deepEqual(row('git status', ''), []);
  assert.deepEqual(checkRows({ command: 'npm test', cwd: '/w', output: '', exitZero: true, tree: () => ({ tree: null, trackedTree: null }), at: 't' }),
    [{ at: 't', agentId: null, command: 'npm test', tree: null, trackedTree: null, untrackedCode: [], status: 'passed', pass: null, fail: null }], 'no tree: the row says so');
  // A run behind a word the shell may not run, as a zero count, may never have run: it records no row.
  for (const command of ['repeat 0 npm test', 'noglob npm test', 'case $x in a ) npm test ;; esac', 'command -v npm test', 'env command -V npm test', 'flock -n -E 0 /l npm test']) assert.deepEqual(row(command, ''), [], command);
  assert.equal(row('command npm test', '').length, 1, 'command runs an external program in every shell: the run keeps its row');
  assert.equal(row('repeat 0 npm test && npm run check', 'ℹ pass 4\nℹ fail 0').map((each) => each.command).join(), 'npm run check', 'the run that certainly ran keeps its row');
});

// The trees of the folder a run is read at, so a row names the folder it was read in.
const treeOf = (folder) => ({ tree: `tree of ${folder}`, trackedTree: `tracked of ${folder}`, untrackedCode: ['lib/other.mjs'] });
const runsOf = (command, { cwd = '/w', ...rest } = {}) => checkRows({ command, cwd, output: 'ℹ pass 12\nℹ fail 0\n', exitZero: true, tree: treeOf, at: 't', ...rest });

test('a run whose folder the command does not tell records no tree, and any other is read where it ran', () => {
  const unknown = { at: 't', agentId: null, command: 'node --test', tree: null, trackedTree: null, untrackedCode: [], status: 'passed', pass: 12, fail: 0, folder: 'unknown' };
  for (const command of [
    'env -C $W node --test',
    'env -C "$W" node --test',
    'env --chdir="$W" node --test',
    'env -C "$(pwd)" node --test',
    'W=/x; env -C $W node --test',
    'W=/x && env -C "$W" node --test',
    'cd $W && node --test',
    'cd "$W" && node --test',
    'cd ~/x && node --test',
    'cd /x; node --test',
    'true && cd /x && node --test',
    '(cd /x && node --test)',
    'popd && node --test',
    'cd /x && cd "$W" && node --test',
    // The run may outlive a `cd` that failed, and then it runs where the shell was.
    'cd /other < /missing && true; node --test',
    'cd /other || node --test',
    '! cd /other < /missing && node --test',
    'cd /x && true; node --test',
    'cd /x && true | node --test',
    'cd /x && (node --test)',
    'cd /other < /missing && true; env -C sub node --test',
    'command cd /b && node --test',
  ]) assert.deepEqual(runsOf(command), [unknown], command);
  // With no folder for the call itself, a run is in no known folder unless its own is written out.
  assert.deepEqual(runsOf('node --test', { cwd: null }), [unknown]);
  assert.equal(runsOf('env -C /x node --test', { cwd: null })[0].tree, 'tree of /x');
  for (const [command, folder] of [
    ['node --test', '/w'],
    ['FOO=1 node --test', '/w'],
    ['node --test && cd "$W"', '/w'],
    ['env -C /x node --test', '/x'],
    ['env -C "/x" node --test', '/x'],
    ['cd /x && node --test', '/x'],
    ['cd sub && node --test', '/w/sub'],
    ['pushd /x && node --test', '/x'],
    ['cd "$W"; env -C /x node --test', '/x'],
    ['cd /other < /missing && true; env -C /x node --test', '/x'],
    ['cd /other || env --chdir=/x node --test', '/x'],
    ['cd /x && true && node --test', '/x'],
    ['cd /x && env -C sub node --test', '/x/sub'],
    ['env -C sub node --test', '/w/sub'],
    ['true; node --test', '/w'],
    ['node --test; cd /x', '/w'],
    ['source x && node --test', '/w'],
    ['eval "$(x)" && node --test', '/w'],
  ]) {
    const [row] = runsOf(command);
    assert.deepEqual([row.tree, row.trackedTree, row.untrackedCode], [`tree of ${folder}`, `tracked of ${folder}`, ['lib/other.mjs']], command);
    assert.ok(!('folder' in row), `${command}: a row of a known folder has no such field`);
  }
  // The count rule is the line's, whatever the folders: two runs take no count, and the agent is the call's own.
  const two = runsOf('node --test && env -C "$W" node --test', { agentId: 'a1' });
  assert.deepEqual(two.map(({ agentId, folder, pass, tree }) => [agentId, folder, pass, tree]), [['a1', undefined, null, 'tree of /w'], ['a1', 'unknown', null, null]]);
  assert.deepEqual(runsOf('env -C "$W" node --test && env -C /x npm test', { keep: (folder) => folder !== null }).map(({ command }) => command), ['npm test'], '`keep` is told the folder is unknown');
});

test('a run in an unknown folder supports no claim held to a tree, whose refusal asks for a literal absolute path, and still a report', () => {
  const claim = { clause: 'c', key: 'node --test', counts: [12], commits: [] };
  const [unknown] = runsOf('env -C "$W" node --test');
  const [placed] = runsOf('env -C /x node --test');
  assert.equal(unsupportedClaims([claim], [unknown], { tree: 'tree of /w' }).length, 1, 'at no tree');
  assert.deepEqual(unsupportedClaims([claim], [unknown]), [], 'a report, which is read at any tree, keeps it');
  assert.equal(unsupportedClaims([{ ...claim, counts: [13] }], [unknown]).length, 1, 'with the count it states');
  assert.deepEqual(unsupportedClaims([claim], [unknown, placed], { tree: 'tree of /x' }), [], 'and takes nothing from another run');
  // A row from before the field: its trees say what it supports, as they did.
  const older = { ...unknown, tree: 't1', trackedTree: 't1' };
  delete older.folder;
  assert.deepEqual(unsupportedClaims([claim], [older], { tree: 't1' }), []);
  assert.deepEqual(unsupportedClaims([claim], [{ ...older, tree: null, trackedTree: null }]), [], 'a tree git could not read, for a report');

  const said = claimProblem([claim], [unknown], { where: 'the body', byTree: true });
  assert.match(said, /The record holds passed \(pass 12, fail 0\) in a folder its command does not tell\. A run's folder could not be told from its command, as with one a variable holds, so that run supports no claim here\. Run it again with a literal absolute path, `env -C <path> \.\.\.`\. Quote only/u);
  assert.doesNotMatch(said, /Untracked code|git could not read/u);
  const report = claimProblem([{ ...claim, counts: [13] }], [unknown], { where: 'the report' });
  assert.match(report, /The record holds passed \(pass 12, fail 0\) in a folder its command does not tell\. Quote only/u, 'a report is not told to run it again for its folder');
  const other = claimProblem([claim], [older, { ...older, tree: null }], { where: 'the body', byTree: true });
  assert.match(other, /at tree t1; passed \(pass 12, fail 0\) at a tree git could not read\./u);
  assert.doesNotMatch(other, /could not be told/u, 'an older row reads as before');
  assert.match(claimProblem([claim], [{ ...placed, command: 'npm test' }], { where: 'the body' }), /holds no finished run of it/u);

  const facts = (runs) => claimFacts(claim, runs, { tree: 't9', commitOf: (tree) => (tree === 'tree of /x' ? 'abc' : null), named: () => 'named' });
  const nonzero = facts([{ ...placed, status: 'unjudged', pass: 7, fail: 0 }]);
  assert.match(nonzero, /unjudged, 7 pass, 0 fail; .*command exited nonzero despite passing counts/u);
  assert.doesNotMatch(nonzero, /no count|exit status is unknown|Cite one finished run/u);
  assert.equal(facts([unknown]), 'the nearest recorded run is of `node --test`: passed, 12 pass, 0 fail; its folder could not be told from its command. Run it again with a literal absolute path, `env -C <path> ...`.');
  assert.match(facts([placed, unknown]), /at commit abc\. Cite one finished run/u, 'a pass in a known folder is the one to cite');
  assert.match(facts([{ ...unknown, status: 'failed', pass: 11, fail: 1 }]), /its folder could not be told from its command\. Report that outcome, or get a passing run\.$/u);

  // A run whose call came back with no counts and no exit 0 may still be going: the advice is to wait for a run that
  // records its own end, and which one depends on whether the key is of such a run.
  const going = { ...placed, status: 'unjudged', pass: null, fail: null };
  const NO_RESULT = "its call returned with no counts and no exit 0, as a call does when the host moves its run to the background at the call's time limit, so that run may still be going";
  assert.equal(facts([going]), `the nearest recorded run is of \`node --test\`: unjudged, no counts; at commit abc; ${NO_RESULT}. ` +
    'Such a run records nothing when it ends: run it as `aidrian test run -- <the command as written>`, wait until its last line reads `aidrian test run: exit 0, recorded as passed …`, then run this gh command again.');
  const changed = { ...claim, key: 'aidrian test changed --base origin/main' };
  assert.equal(claimFacts(changed, [{ ...going, command: changed.key }], { tree: 't9', commitOf: () => 'abc' }),
    `the nearest recorded run is of \`aidrian test changed --base origin/main\`: unjudged, no counts; at commit abc; ${NO_RESULT}. ` +
    'Wait until the host says that run ended and its last line reads `aidrian test changed: exit 0, recorded as passed …`, then run this gh command again; a second run started meanwhile only slows the first.');
  // A foreground `aidrian test run --` the host moved to the background is keyed by the command it wraps, yet records
  // its own end: its row says so, and the wait is for that command's end line.
  const wrapped = checkRows({ command: 'aidrian test run -- node --test', cwd: '/x', output: 'still going\n', exitZero: false,
    tree: () => ({ tree: 'tree of /x', trackedTree: 'tree of /x', untrackedCode: [] }) });
  assert.deepEqual(wrapped.map(({ command, status, pass, records }) => [command, status, pass, records]), [['node --test', 'unjudged', null, true]]);
  assert.equal(facts(wrapped), `the nearest recorded run is of \`node --test\`: unjudged, no counts; at commit abc; ${NO_RESULT}. ` +
    'Wait until the host says that run ended and its last line reads `aidrian test run: exit 0, recorded as passed …`, then run this gh command again; a second run started meanwhile only slows the first.');
  // A call that ended with a nonzero exit is of no run still going: its row says so, and its fact is the one it had.
  const ended = checkRows({ command: 'node --test', cwd: '/x', output: 'not in a git checkout\n', exitZero: false, exitNonzero: true,
    tree: () => ({ tree: 'tree of /x', trackedTree: 'tree of /x', untrackedCode: [] }) });
  assert.deepEqual(ended.map(({ status, pass, exitNonzero }) => [status, pass, exitNonzero]), [['unjudged', null, true]]);
  assert.equal(facts(ended), 'the nearest recorded run is of `node --test`: unjudged, no counts; at commit abc; no counts or confirmed successful exit establish a pass. Report that outcome, or get a passing run.');
  // A run at no commit whatever git holds keeps its own fact, and no instruction to wait for it.
  for (const [row, fact] of [[{ ...unknown, status: 'unjudged', pass: null, fail: null }, 'its folder could not be told from its command'],
    [{ ...going, filesChanged: true }, 'at commit abc']]) {
    assert.equal(facts([row]), `the nearest recorded run is of \`node --test\`: unjudged, no counts; ${fact}; no counts or confirmed successful exit establish a pass. Report that outcome, or get a passing run.`);
  }
});

const BODY = (lines) => `## Summary\n\n- x\n\n## Tests run\n\n${lines.join('\n')}\n`;

test('a pass claim names a test command and a pass, and never a failure, an unfinished run, or CI', () => {
  const claims = passClaims(BODY([
    '- `npm run check`: 4071/4071 pass',
    '- `node --test test/a.test.mjs`: 40 failures under load; rerun alone: pass',
    '- CI `npm run check`: green',
    '- `npm run check`: not finished',
    '- npm run check passed, 12 pass',
    '- `npm test`: all',
    '  12 passed, wrapped onto the next line',
    '```',
    'ℹ pass 3 `npm test` passed',
    '```',
  ]), { testing: TESTING });
  assert.deepEqual(claims, [
    { clause: '- `npm run check`: 4071/4071 pass', key: 'npm run check', counts: [4071], commits: [] },
    { clause: '- npm run check passed, 12 pass', key: 'npm run check', counts: [12], commits: [] },
    { clause: '- `npm test`: all 12 passed, wrapped onto the next line', key: 'npm test', counts: [12], commits: [] },
  ]);
  assert.deepEqual(passClaims('## Summary\n\n`npm test` passed\n'), [], 'only the Tests run section');
  assert.equal(passClaims('`npm test` passed', { section: null }).length, 1, 'a whole report with no section');
  assert.deepEqual(passClaims('`npm test` at 056c3c2 passed, 1234567 of them', { section: null })[0].commits, ['056c3c2'], 'a count is no commit id');
  // About one abbreviated id in 27 is all digits: after "at" or "commit" it is still one.
  assert.deepEqual(passClaims('`npm test` at 3854814: 4071/4071 pass', { section: null })[0].commits, ['3854814'], 'an id of only digits');
  assert.deepEqual(passClaims('`npm test` passed at commit 3854814, 1234567 of them', { section: null })[0].commits, ['3854814']);
  assert.deepEqual(passClaims('`npm test` at `3854814`: 12 pass', { section: null })[0].commits, ['3854814'], 'an id in backticks');
  assert.deepEqual(passClaims('Commit 3854814: `npm test` 12 pass', { section: null })[0].commits, ['3854814'], 'a capital');
  assert.deepEqual(passClaims('At 3854814, `npm test`: 12 pass', { section: null })[0].commits, ['3854814']);
  assert.equal(passClaims('`git status` is clean and `npm run lint` passed', { section: null }).length, 0, 'no test command');
  assert.deepEqual(passClaims('`npm test` on Node 22 pass', { section: null })[0].counts, [], 'a number after a word is a name');
});

// The claims of `lines` as a pull request body and as a subagent's report, which read the same here, as [key, counts] pairs.
const claimPairs = (lines) => {
  const body = passClaims(BODY(lines), { testing: TESTING });
  const report = passClaims(lines.join('\n'), { section: null, ownOnly: true, testing: TESTING });
  assert.deepEqual(report, body, 'a body and a report read it the same');
  return body.map(({ key, counts }) => [key, counts]);
};
const TABLE_RUNS = [
  { command: 'npm test', status: 'passed', pass: 35, fail: 0, tree: 't', trackedTree: 't' },
  { command: 'vitest run', status: 'passed', pass: 34, fail: 0, tree: 't', trackedTree: 't' },
];

test('each row of a Markdown table is its own claim, held to its own counts', () => {
  const table = (second) => ['| Command | Result |', '| --- | :-: |', '| `npm test` | 35 passed |', `| \`vitest run\` | ${second} passed |`];
  assert.deepEqual(claimPairs(table(34)), [['npm test', [35]], ['vitest run', [34]]]);
  for (const read of [(lines) => passClaims(BODY(lines)), (lines) => passClaims(lines.join('\n'), { section: null, ownOnly: true })]) {
    assert.deepEqual(unsupportedClaims(read(table(34)), TABLE_RUNS, { tree: 't' }), [], 'two true rows');
    assert.deepEqual(unsupportedClaims(read(table(99)), TABLE_RUNS, { tree: 't' }).map(({ key, counts }) => [key, counts]),
      [['vitest run', [99]]], 'only the row whose count the record does not hold');
  }
  assert.deepEqual(claimPairs(['| Command | Result |', '|---|---|', '| `npm test` | 1 failed |', '| `vitest run` | 34 passed |', '', '`pytest` passed']),
    [['vitest run', [34]], ['pytest', []]], 'a failure is its row\'s own, and a blank line ends the table');
});

test('a table row reads with its header cells, so a pass word in the header is a claim of each row', () => {
  assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '| `npm test` | 35 |', '| `vitest run` | 34 |']), [['npm test', [35]], ['vitest run', [34]]]);
  assert.deepEqual(claimPairs(['Command | Tests passed', '--- | ---', '`npm test` | 35']), [['npm test', [35]]], 'no outer pipes');
  assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '| `npm test` |']), [['npm test', []]], 'a row short of a cell');
  assert.deepEqual(claimPairs(['| Command | Pass/fail |', '| --- | --- |', '| `npm test` | 35/0 |']), [['npm test', [35]]], 'no failure is read of it');
  assert.deepEqual(claimPairs(['| Command | Notes | Passed |', '| --- | --- | --- |', '| `npm test` | Run once. | 35 |']), [['npm test', [35]]],
    'a cell\'s closing period ends no clause');
  assert.deepEqual(claimPairs(['| Suite | `npm test` |', '| --- | --- |', '| Result | 35 passed |']), [['npm test', [35]]], 'a command in the header');
  assert.deepEqual(claimPairs(['| `npm test` passed |', '| --- |']), [['npm test', []]], 'a claim in the header of a table of no rows');
  assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '| `npm test \\| tail -5` | 35 |', '| `vitest run | cat` | 34 |']),
    [['npm test', [35]], ['vitest run', [34]]], 'an escaped pipe and one inside backticks split no cell');
});

test('a table under a list item or a paragraph line reads with it, and a row with no delimiter row is a paragraph', () => {
  const rows = ['| Command | Result |', '| --- | --- |', '| `npm test` | 35 passed |', '| `vitest run` | 34 passed |'];
  const two = [['npm test', [35]], ['vitest run', [34]]];
  assert.deepEqual(claimPairs(['The suites ran:', ...rows]), two);
  assert.deepEqual(claimPairs(['- The suites ran:', ...rows.map((row) => `  ${row}`), '- `pytest` passed']), [...two, ['pytest', []]], 'a list marker ends it');
  assert.deepEqual(claimPairs([`- ${rows[0]}`, ...rows.slice(1).map((row) => `  ${row}`)]), two, 'the header behind a list marker');
  assert.deepEqual(claimPairs(['- `npm test`:', '  | Passed | Skipped |', '  | --- | --- |', '  | 35 | 0 |']), [['npm test', []], ['npm test', [35]]],
    'the command above its table, whose header says a pass, and its row');
  assert.deepEqual(claimPairs(['All passed:', '| Command | Tests |', '| --- | --- |', '| `npm test` | 35 |']), [['npm test', []]], 'the pass word above its table');
  assert.deepEqual(claimPairs([rows[0], ...rows.slice(2)]), [['npm test', [35, 34]], ['vitest run', [35, 34]]], 'no delimiter row');
});

test('a `;` or a sentence end in a table header cuts no row', () => {
  for (const label of ['Result; notes', 'Result. Notes']) {
    assert.deepEqual(claimPairs([`| ${label} | Command |`, '| --- | --- |', '| 35 passed | `npm test` |']), [['npm test', [35]]], label);
  }
});

test('a table row reads only as many cells as its header has', () => {
  assert.deepEqual(claimPairs(['| Command | Result |', '| --- | --- |', '| `npm test` | 35 passed | 99 passed |']), [['npm test', [35]]]);
});

test('a line with no pipe is a table row of one cell', () => {
  assert.deepEqual(claimPairs(['| `npm test` |', '| --- |', '35 passed']), [['npm test', [35]]], 'held with the command in the header');
  assert.deepEqual(claimPairs(['| Passed | Command |', '| --- | --- |', '35', '| 12 | `npm test` |']), [['npm test', [12]]], 'the next row is still a row');
});

test('a thematic break ends a table, and the text after it is apart from the header', () => {
  assert.deepEqual(claimPairs(['| `npm test` passed |', '| --- |', '---', 'The prior run failed']), [['npm test', []]]);
  for (const rule of ['---', '***', '_ _ _']) {
    assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '| `npm test` | 35 |', rule, '`vitest run` ran here:', '34 passed']),
      [['npm test', [35]], ['vitest run', [34]]], rule);
  }
});

test('a block quote ends a table', () => {
  assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '| `npm test` | 35 |', '> `vitest run` | was not run']), [['npm test', [35]]]);
});

test('an empty list marker ends a table', () => {
  for (const marker of ['-', '*', '+', '1.', '1)']) {
    assert.deepEqual(claimPairs(['| `npm test` |', '| --- |', marker, '  `vitest run` 34 passed']), [['vitest run', [34]]], marker);
  }
});

test('the next item of a numbered list ends the table in the item above it', () => {
  assert.deepEqual(claimPairs(['1. The earlier run failed:', '   | Case | Count |', '   | --- | --- |', '   | a | 1 |', '2. ran `vitest run`: 34 passed']),
    [['vitest run', [34]]]);
});

test('the next item of a numbered list ends a table a blank line sets apart from the item above it', () => {
  assert.deepEqual(claimPairs(['1. The suites:', '', '   | Case | Failed |', '   | --- | --- |', '   | a | 1 |', '2. ran `vitest run`: 34 passed']),
    [['vitest run', [34]]]);
});

test('a number other than 1 is a row of a table in no list item', () => {
  assert.deepEqual(claimPairs(['| Command | Passed |', '| --- | --- |', '2. notes | 2', '| `npm test` | 35 |']), [['npm test', [35]]]);
});

test('an id of only digits under a Commit header is a commit id', () => {
  for (const [label, id] of [['Commit', '3854814'], ['commit', '`3854814`']]) {
    const [claim] = passClaims(BODY([`| Command | ${label} | Passed |`, '| --- | --- | --- |', `| \`npm test\` | ${id} | 35 |`]));
    assert.deepEqual([claim.counts, claim.commits], [[35], ['3854814']], label);
  }
});

test('a report\'s own claims leave out what it quotes from another source', () => {
  const report = [
    'Read the pull request.',
    '',
    '> `npm run check`: 4071/4071 pass',
    '',
    'The pull request body says `npm test` passed, which the record does not show.',
    'According to the reviewer, `npm test` passed.',
    'PR #383 claimed `node --test test/a.test.mjs` passed; the backend-developer handoff reported `vitest run` passed.',
    'The reviewer wrote "`npm test` passed" in a comment.',
    'The output says `pytest` passed, 12 passed.',
  ].join('\n');
  const own = passClaims(report, { section: null, ownOnly: true });
  assert.deepEqual(own.map(({ key, counts }) => ({ key, counts })), [{ key: 'pytest', counts: [12] }], 'the writer\'s own run alone');
  const all = passClaims(report, { section: null }).map(({ key }) => key);
  assert.deepEqual(all, ['npm test', 'npm test', 'node --test test/a.test.mjs', 'vitest run', 'npm test', 'pytest'], 'a pull request body reads every line');
  assert.equal(passClaims('> `npm test` passed\n`npm test` passed', { section: null, ownOnly: true }).length, 1, 'a line after a block quote is the writer\'s');
  assert.deepEqual(passClaims('The reviewer says `npm test` passed, and `vitest run` passed 3/3.', { section: null, ownOnly: true }).map(({ key }) => key),
    ['vitest run'], 'the part after a coordinating "and" is the writer\'s');
  assert.deepEqual(passClaims('The PR body says `npm test` and `vitest run` passed.', { section: null, ownOnly: true }), [],
    'a source\'s part that ends at its commands carries into the next part');
});

test('a source\'s part carries into the next only when it ends at its commands', () => {
  const own = (text) => passClaims(text, { section: null, ownOnly: true, testing: TESTING }).map(({ key, counts }) => ({ key, counts }));
  assert.deepEqual(own('The reviewer reported `npm test` failed on Node 22, and `npm test` now passes: 12/12.'), [{ key: 'npm test', counts: [12] }]);
  assert.deepEqual(own('The issue says `npm test` hangs, and `vitest run` passed 3/3.'), [{ key: 'vitest run', counts: [3] }]);
  assert.deepEqual(own('The reviewer said `npm run lint` needs a fix and `npm test` passed 40/40'), [{ key: 'npm test', counts: [40] }]);
  assert.deepEqual(own('The PR body says npm run check and `vitest run` passed.'), [], 'a full suite as plain words ends the list too');
});

test('words in double quotes are the writer\'s own; an outside source is what drops a claim', () => {
  const own = (text) => passClaims(text, { section: null, ownOnly: true, testing: TESTING }).map(({ key, counts }) => ({ key, counts }));
  assert.deepEqual(own('`npm run check` reported "4071/4071 pass".'), [{ key: 'npm run check', counts: [4071] }]);
  assert.deepEqual(own('Ran `npm test`, which reported "126/126 pass".'), [{ key: 'npm test', counts: [126] }]);
  assert.deepEqual(own('The output reads: "`npm test` 40/40 pass".'), [{ key: 'npm test', counts: [40] }]);
  assert.deepEqual(own('The reviewer wrote "`npm test` passed"'), [], 'a source and a verb of saying');
});

test('a report that is or opens with a JSON object is read a string value at a time', () => {
  const own = (text) => passClaims(text, { section: null, ownOnly: true, testing: TESTING }).map(({ key, counts }) => ({ key, counts }));
  const handoff = { status: 'done', role: 'backend-developer', evidence: ['`npm run check` at f9d8ace: 3817/3817 pass', 'lib/a.mjs: the fix'], risks: [] };
  assert.deepEqual(own(JSON.stringify(handoff)), [{ key: 'npm run check', counts: [3817] }], 'a bare JSON handoff');
  assert.deepEqual(own(JSON.stringify(handoff, null, 2)), [{ key: 'npm run check', counts: [3817] }], 'pretty-printed');
  const quoting = { status: 'done', evidence: ['The PR body says `npm test` passed'] };
  assert.deepEqual(own(`${JSON.stringify(quoting)}\n\nDone. \`npm run check\`: 12/12 pass.`), [{ key: 'npm run check', counts: [12] }],
    'a JSON object then prose: the source\'s value is dropped, the prose kept');
  assert.deepEqual(own('{"status": "done", unparsed `npm test` passed 3/3'), [{ key: 'npm test', counts: [3] }], 'an object that does not parse is plain text');
  const later = { evidence: ['The PR body says `npm test` passed', '`npm run check`: 12/12 pass'] };
  assert.deepEqual(own(`Done.\n\n${JSON.stringify(later)}`), [{ key: 'npm run check', counts: [12] }], 'prose, then the JSON object on a line of its own');
  assert.deepEqual(own(`Done.\n\n\`\`\`json\n${JSON.stringify(later, null, 2)}\n\`\`\`\n\nAll good.`), [{ key: 'npm run check', counts: [12] }],
    'a JSON object in a json fence');
});

test('a `{` line inside fenced code is no handoff, and a claim after the fence still counts', () => {
  const own = (text) => passClaims(text, { section: null, ownOnly: true, testing: TESTING }).map(({ key, counts }) => ({ key, counts }));
  const config = '{"testing": {"fullSuite": ["npm run check"]}}';
  for (const [fence, why] of [['```', 'a plain fence'], ['```jsonc', 'a jsonc fence']]) {
    assert.deepEqual(own(`The config now reads:\n\n${fence}\n${config}\n\`\`\`\n\n\`npm run check\`: 12/12 pass.`), [{ key: 'npm run check', counts: [12] }], why);
  }
  assert.deepEqual(own(`The config now reads:\n\n\`\`\`json\n${config}\n{"broken":\n\`\`\`\n\n\`npm run check\`: 12/12 pass.`), [{ key: 'npm run check', counts: [12] }],
    'a json fence that does not parse, with a whole object on a line of it');
  const many = '```json\n{"a": "x"}\n```\n'.repeat(10_000);
  assert.deepEqual(own(`${many}\n\`npm run check\`: 12/12 pass.`), [{ key: 'npm run check', counts: [12] }], '10,000 json fences, then an own claim');
  const deep = `${'['.repeat(5000)}"\`npm test\` passed 1/1"${']'.repeat(5000)}`;
  assert.deepEqual(own(`\`\`\`json\n${deep}\n\`\`\``), [{ key: 'npm test', counts: [1] }], 'deep nesting reads with no recursion');
  const wide = JSON.stringify(Array.from({ length: 300_000 }, () => 0));
  assert.deepEqual(own(`\`\`\`json\n${wide}\n\`\`\`\n\n\`npm run check\`: 12/12 pass.`), [{ key: 'npm run check', counts: [12] }], 'a 300,000-element array, then an own claim');
});

test('a report\'s own claim stays one when it names a source that does not say the command', () => {
  const own = (text) => passClaims(text, { section: null, ownOnly: true, testing: TESTING }).map(({ key, counts }) => ({ key, counts }));
  for (const [text, counts] of [
    ['According to the test output, `npm test` passed, 120/120.', [120]],
    ['`npm test` passed 120/120, according to my run.', [120]],
    ['Fixed the issue reported in the ticket and `npm test` passed 40/40.', [40]],
    ['Fixed the two findings the reviewer reported, and `npm test` now passes: 12 passed.', [12]],
    ['Updated the fixture according to the spec and `npm test` passed.', []],
    ['This report states `npm test` passed 40/40.', [40]],
    ['My final report lists `npm test` passed 40/40.', [40]],
    ['This final report states `npm test` passed 40/40.', [40]],
    ['My handoff lists `npm test` passed 40/40.', [40]],
    ['According to my review, `npm test` passed 40/40.', [40]],
    ['This agent reports `npm test` passed 40/40.', [40]],
    ['This subagent reports `npm test` passed 40/40.', [40]],
  ]) assert.deepEqual(own(text), [{ key: 'npm test', counts }], text);
  assert.deepEqual(own('The final report states `npm test` passed 40/40.'), [], 'a report not the writer\'s');
  assert.deepEqual(own('My subagent reports `npm test` passed 40/40.'), [], 'a subagent is another agent');
  assert.deepEqual(own('The PR body says npm run check passed.'), [], 'a full suite named as plain words, said by a source');
});

test('quotes inside a code span are the command\'s, and its claim is checked', () => {
  const [claim] = passClaims('`pytest -k "adds"` passed, 12 passed.', { section: null, ownOnly: true });
  assert.equal(claim?.key, 'pytest -k adds');
  const rows = checkRows({ command: 'pytest -k "adds"', cwd: '/w', output: PYTEST_PASS, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }), at: 't' });
  assert.deepEqual(unsupportedClaims([claim], rows, { tree: 't' }), [], 'its own run supports it');
});

test('a claim needs a run of its command that passed, at the tree, with the count it states', () => {
  const claims = [{ clause: 'c', key: 'npm run check', counts: [4071] }];
  const run = { command: 'npm run check', status: 'passed', pass: 4071, fail: 0, tree: 't1', trackedTree: 't3' };
  assert.deepEqual(unsupportedClaims(claims, [run], { tree: 't1' }), []);
  assert.deepEqual(unsupportedClaims(claims, [run], { tree: 't3' }), [], 'the tracked files\' tree');
  assert.equal(unsupportedClaims(claims, [{ ...run, untrackedCode: ['lib/new.mjs'] }], { tree: 't3' }).length, 1, 'not beside untracked code');
  assert.deepEqual(unsupportedClaims(claims, [{ ...run, untrackedCode: ['lib/new.mjs'] }], { tree: 't1' }), [], 'whose full tree still counts');
  assert.equal(unsupportedClaims(claims, [run], { tree: 't2' }).length, 1, 'another tree');
  assert.equal(unsupportedClaims(claims, [{ ...run, pass: 4031, fail: 40, status: 'failed' }], { tree: 't1' }).length, 1, 'a failed run');
  assert.equal(unsupportedClaims(claims, [{ ...run, status: 'unjudged', pass: null, fail: null }], { tree: 't1' }).length, 1, 'an unjudged run');
  assert.equal(unsupportedClaims(claims, [{ ...run, pass: 12 }], { tree: 't1' }).length, 1, 'another count');
  assert.equal(unsupportedClaims(claims, [{ ...run, pass: null, fail: null }], { tree: 't1' }).length, 1, 'a run that printed no count');
  assert.deepEqual(unsupportedClaims([{ ...claims[0], counts: [] }], [{ ...run, pass: null, fail: null }], { tree: 't1' }), [], 'which supports a claim that states none');
  assert.equal(unsupportedClaims([{ ...claims[0], counts: [] }], [{ ...run, pass: 0 }], { tree: 't1' }).length, 1, 'a run of no tests');
  assert.equal(unsupportedClaims(claims, []).length, 1, 'no run at all');
});

// A run that passed with no count on the record: its output went to a file, two runs shared the call, or its runner's
// summary is of no family runCounts reads. A claim written as the refusal says then clears it.
test('a stated count needs a run that showed one, and the refusal names the ways on', () => {
  const rowsOf = (command, output) => checkRows({ command, cwd: '/w', output, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }), at: 't' });
  const missing = (line, rows) => unsupportedClaims(passClaims(line, { section: null }), rows, { tree: 't' });
  const summary = 'ℹ pass 12\nℹ fail 0\n';
  for (const [command, output, why] of [
    ['npm test > test.log 2>&1', '', 'output in a file'],
    ['npm test && node --test a.test.mjs', summary, 'two runs in one call'],
    ['npm test', '  12 passing (30ms)\n', 'a mocha summary'],
    ['npm test', 'Ran 12 tests in 0.001s\n\nOK\n', 'a unittest summary'],
  ]) {
    const rows = rowsOf(command, output);
    assert.deepEqual([rows[0].status, rows[0].pass], ['passed', null], why);
    const refused = missing('`npm test` passed, 12/12.', rows);
    assert.equal(refused.length, 1, why);
    const said = claimProblem(refused, rows, { where: 'Your report' });
    assert.match(said, /Run it again as the only test run of its call, with the runner's summary visible in the call's output\./u, why);
    assert.match(said, /say it passed and leave the count out\./u, why);
    assert.deepEqual(missing('`npm test` passed.', rows), [], `${why}: the same claim without the count`);
  }
  assert.deepEqual(missing('`npm test` passed, 12/12.', rowsOf('npm test', summary)), [], 'run again with the summary visible');
  assert.deepEqual(missing('`npm test` passed, 12/12.', rowsOf('npm test > test.log 2>&1 && tail -n 8 test.log', summary)), [], 'or with the log\'s end shown by the same call');
  // A refusal for another cause does not blame the count.
  const other = rowsOf('npm test', summary);
  assert.doesNotMatch(claimProblem(missing('`npm test` passed, 13/13.', other), other, { where: 'Your report' }), /showed no count/u);
});

test('the record appends, reads back, and keeps its newest rows past its cap', () => {
  const state = path.join(ROOT, 'record-state');
  mkdirSync(path.join(state, 'sessions/s1'), { recursive: true, mode: 0o700 });
  const folder = realpathSync(path.join(state, 'sessions/s1'));
  const row = (index) => ({ at: 't', agentId: null, command: `node --test t${index}.test.mjs`, tree: 'x'.repeat(40), status: 'passed', pass: index, fail: 0 });
  for (let index = 0; index < 600; index += 1) assert.ok(appendCheckRuns(folder, [row(index)]), `row ${index}`);
  const rows = readCheckRuns(folder);
  assert.equal(rows.at(-1).pass, 599);
  assert.ok(rows.length < 600 && rows.length > 100, `kept ${rows.length}`);
});

// The PostToolUse payload Claude Code sends for a Bash call.
const postPayload = (command, { cwd, session, stdout = '', response, agent } = {}) => ({
  session_id: session, transcript_path: path.join(ROOT, 'none.jsonl'), cwd, hook_event_name: 'PostToolUse', tool_name: 'Bash',
  ...(agent ? { agent_id: agent, agent_type: 'aidrian:backend-developer' } : {}),
  tool_input: { command, description: 'x' },
  tool_response: response ?? { stdout, stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
});
const runScript = (script, input) => spawnSync(process.execPath, [path.join(SCRIPTS, script)], { input: JSON.stringify(input), encoding: 'utf8', env: ENV });

// The rows the session's record holds, under every project's state folder.
function recorded(session) {
  const projects = path.join(STATE, 'aidrian/projects');
  let rows = [];
  let ids = [];
  try {
    ids = readdirSync(projects);
  } catch {
    // No project has a state folder yet.
  }
  for (const id of ids) {
    try {
      rows = rows.concat(readFileSync(path.join(projects, id, 'sessions', session, 'checks.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
    } catch {
      // No record in this project.
    }
  }
  return rows;
}

test('OpenCode records completed checks and never certifies a pass after a nonzero exit', async () => {
  const { dir } = repo();
  const session = 'ses_testchecks';
  for (const [status, exitCode, fail] of [['running', 0, 0], ['completed', 0, 0], ['completed', 1, 1], ['completed', 1, 0]]) {
    const response = { output: { output: `ℹ pass 7\nℹ fail ${fail}\n`, exitCode }, metadata: { status } };
    const input = { ...postPayload('npm run check', { cwd: dir, session, response }), opencode: {}, tool_name: 'shell' };
    await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(input), env: ENV });
  }
  assert.deepEqual(recorded(session).map(row => row.status), ['passed', 'failed', 'unjudged']);
});

test('a child shell exit without output supports only an uncounted pass in the original turn', async () => {
  const { dir } = repo();
  const session = 'ses_exitonly';
  const call = (script, payload) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(payload), env: ENV });
  const post = (status, exitCode, turn) => call('hook-bash-post.mjs', {
    ...postPayload('npm run check', { cwd: dir, session, agent: 'a1',
      response: { output: { output: '', exitCode }, metadata: { status } } }),
    opencode: {}, tool_name: 'shell', evidence_turn_id: turn,
  });
  await post('running', null, 'first');
  await post('timeout', null, 'first');
  await post('completed', 7, 'first');
  await post('completed', 0, 'next');
  assert.deepEqual(recorded(session).map(row => [row.turnId, row.status, row.pass, row.fail]),
    [['first', 'unjudged', null, null], ['next', 'passed', null, null]]);
  const stop = async (turn, claim) => (await call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
    last_assistant_message: claim, stop_hook_active: false, evidence_turn_id: turn,
  })).status;
  assert.equal(await stop('first', '`npm run check` passed.'), 2);
  assert.equal(await stop('next', '`npm run check` passed.'), 0);
  assert.equal(await stop('next', '`npm run check`: 7/7 pass.'), 2);
});

test('the PostToolUse hook records a finished run, and nothing for one stopped or in the background', async () => {
  const { dir, git } = repo();
  const tree = git('rev-parse', 'HEAD^{tree}');
  const ran = runScript('hook-bash-post.mjs', postPayload('npm run check 2>&1', { cwd: dir, session: 'rec-1', stdout: 'ℹ pass 7\nℹ fail 0\n' }));
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
  assert.deepEqual(recorded('rec-1').map(({ command, status, pass, fail, tree: at, trackedTree }) => ({ command, status, pass, fail, at, trackedTree })),
    [{ command: 'npm run check', status: 'passed', pass: 7, fail: 0, at: tree, trackedTree: tree }]);
  const call = (input) => hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(input), env: ENV });
  await call(postPayload('npm run check', { cwd: dir, session: 'rec-2', response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' } }));
  await call(postPayload('npm run check', { cwd: dir, session: 'rec-2', response: { stdout: 'ℹ pass 1', stderr: '', interrupted: true } }));
  assert.deepEqual(recorded('rec-2'), [], 'a run in the background or stopped records nothing');
  // A run in a folder the command does not tell is filed with the session's own project, with no tree of its checkout.
  await call(postPayload('W=/x; env -C "$W" npm run check', { cwd: dir, session: 'rec-3', stdout: 'ℹ pass 7\nℹ fail 0\n' }));
  assert.deepEqual(recorded('rec-3').map(({ command, status, pass, tree: at, trackedTree, folder }) => ({ command, status, pass, at, trackedTree, folder })),
    [{ command: 'npm run check', status: 'passed', pass: 7, at: null, trackedTree: null, folder: 'unknown' }]);
});

test('configured xargs gets no PostToolUse row, push-first classification, or claim-consumer credit', async (t) => {
  const disconnected = 'make smoke; <<EOF\n$(xargs printf)\nEOF';
  const testing = { ...XARGS_TESTING,
    fullSuite: [...XARGS_TESTING.fullSuite.map(command => command === 'make smoke' ? disconnected : command),
      'bash scripts/test.sh', "bash -c 'npm test'", 'npm test'],
    changedCommand: 'bash scripts/changed.sh' };
  // process-proof: the hook and both consumers read a real project's config and an unpushed commit.
  const { dir, git } = repo({ config: { version: 1, testing } });
  // process-proof: push-first needs a remote copy that lacks the next commit.
  git('push', '-q', 'origin', 'feat/x');
  writeFileSync(path.join(dir, 'fix.txt'), 'fix\n');
  // process-proof: stage the only change so the next commit is genuinely ahead of the remote.
  git('add', 'fix.txt');
  // process-proof: a second real commit makes the ordinary full-suite control refuse.
  git('commit', '-qm', 'fix');
  immutableBranchFact(t, dir);
  const now = Date.now() + 3_600_000;
  const session = 'configured-xargs';
  let recordReads = 0;
  const claim = (line) => prBody(`gh pr create --draft --title x --body-file - <<'EOF'\n${BODY([line])}EOF`, {
    cwd: dir, env: ENV, input: { session_id: session }, listOpenPrs: () => [],
    readRuns: () => { recordReads += 1; return recorded(session); },
  });
  for (const command of XARGS_COMMANDS.slice(0, 2)) {
    await t.test(`configured xargs entry and absence: ${command}`, () => {
      // process-proof: real PostToolUse stdin and script entry must leave no persisted row for either xargs form.
      const ran = runScript('hook-bash-post.mjs', postPayload(command, { cwd: dir, session, stdout: JEST_PASS }));
      assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
      assert.deepEqual(recorded(session), [], command);
    });
    await t.test(`configured xargs push-first classification: ${command}`, () =>
      assert.equal(pushFirst(command, { cwd: dir, env: {}, now }), null, command));
    await t.test(`configured xargs claims consult no evidence: ${command}`, () => {
      assert.equal(claim(`- \`${command}\` passed.`), null);
      assert.equal(claim(`- ${command} passed.`), null);
      assert.equal(recordReads, 0, 'unrecognized xargs text consults no evidence and certifies no pass');
    });
  }
  for (const command of ['fd -e test.js | xargs node --test', 'fd -e test.js']) {
    await t.test(`configured feeder recording: ${command}`, async () => {
      const ran = await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), {
        input: JSON.stringify(postPayload(command, { cwd: dir, session, stdout: JEST_PASS })), env: ENV,
      });
      assert.equal(ran.status, 0);
      assert.deepEqual(recorded(session), []);
    });
    await t.test(`configured feeder push-first classification: ${command}`, () =>
      assert.equal(pushFirst(command, { cwd: dir, env: {}, now }), null));
    await t.test(`configured feeder claims consult no evidence: ${command}`, () => {
      assert.equal(claim(`- \`${command}\` passed.`), null);
      assert.equal(claim(`- ${command} passed.`), null);
      assert.equal(recordReads, 0, 'a feeder config grants no evidence identity');
    });
  }
  await t.test('configured later ordinary suite retains composite push-first refusal', () =>
    assert.match(pushFirst('xargs npx jest && make smoke', { cwd: dir, env: {}, now }), /^Blocked: `make smoke` runs the full suite/u));
  await t.test('configured ordinary claim requires evidence before recording', () =>
    assert.match(claim('- `make smoke` passed.') ?? '', /^Blocked: the `## Tests run` section says `make smoke` passed/u));
  await t.test('configured ordinary claim reaches the ledger', () =>
    assert.ok(recordReads > 0, 'the ordinary claim reaches the evidence consumer'));
  await t.test('configured composite recorder completes normally', async () => {
    const ran = await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), {
      input: JSON.stringify(postPayload('xargs npx jest && make smoke', { cwd: dir, session, stdout: JEST_PASS })), env: ENV,
    });
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
  });
  await t.test('configured composite recorder retains only uncounted status', () =>
    assert.deepEqual(recorded(session).map(({ command, status, pass, fail }) => [command, status, pass, fail]), [['make smoke', 'passed', null, null]]));
  await t.test('configured composite supports a quoted uncounted direct claim', () =>
    assert.equal(claim('- `make smoke` passed.'), null));
  await t.test('configured composite supports a bare uncounted direct claim', () =>
    assert.equal(claim('- make smoke passed.'), null));
  await t.test('configured composite does not support a counted direct claim', () =>
    assert.match(claim('- `make smoke`: 5 passed.') ?? '', /showed no count/u));
  const plainSession = 'disconnected-plain';
  const wrongSession = 'disconnected-wrong';
  const call = (script, input) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(input), env: ENV });
  for (const [id, command] of [[plainSession, 'make smoke'], [wrongSession, 'npm test']]) {
    await t.test(`disconnected configuration recording completes: ${id}`, async () =>
      assert.equal((await call('hook-bash-post.mjs', postPayload(command, {
        cwd: dir, session: id, agent: 'a1', stdout: JEST_PASS,
      }))).status, 0));
  }
  await t.test('disconnected configured suite still refuses live push-first', () =>
    assert.match(pushFirst('make smoke', { cwd: dir, env: {}, now }) ?? '', /^Blocked: `make smoke` runs the full suite/u));
  await t.test('disconnected configured suite records a later plain run', () =>
    assert.deepEqual(recorded(plainSession).map(({ command, status, pass, fail }) => [command, status, pass, fail]),
      [['make smoke', 'passed', 5, 0]]));
  for (const text of ['make smoke passed.', '`make smoke` passed, 5 tests passed.']) {
    await t.test(`disconnected configured claim remains discoverable: ${text}`, () =>
      assert.deepEqual(passClaims(text, { section: null, testing }).map(({ key, unresolved }) => [key, unresolved]),
        [['make smoke', undefined]]));
    for (const [id, allowed] of [[plainSession, true], ['disconnected-empty', false], [wrongSession, false]]) {
      await t.test(`PR disconnected configuration evidence ${id}: ${text}`, () => {
        const answer = prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
          cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(id),
        });
        if (allowed) assert.equal(answer, null);
        else assert.match(answer ?? '', /no run/u);
      });
      await t.test(`subagent disconnected configuration evidence ${id}: ${text}`, async () => {
        const sent = await call('hook-subagent-stop.mjs', {
          session_id: id, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
          last_assistant_message: text, stop_hook_active: false,
        });
        assert.equal(sent.status, allowed ? 0 : 2);
        if (!allowed) assert.match(sent.stderr, /no run/u);
      });
    }
  }
  await t.test('ownership wrong-key ledger is real and separate', () =>
    assert.deepEqual(recorded(wrongSession).map(row => row.command), ['npm test']));
  await t.test('ownership correction preserves configured script and sole wrapper evidence independently', async child =>
    supportedOwnershipEvidence(child, dir, testing, now));
});

test('both real claim consumers keep ambiguous same-key occurrences unverified beside a supported run', async (t) => {
  // process-proof: both real consumers require a project, branch and persisted child evidence.
  const { dir } = repo({ config: { version: 1, testing: { fullSuite: ['npm test', 'make smoke', '/usr/bin/time xargs printf'] } } });
  immutableBranchFact(t, dir);
  const session = 'xargs-unresolved';
  const call = (script, input) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(input), env: ENV });
  await call('hook-bash-post.mjs', postPayload('xargs printf && ! npm test', {
    cwd: dir, session: 'negated-xargs', agent: 'a1', stdout: '# pass 0\n# fail 1\n',
  }));
  assert.deepEqual(recorded('negated-xargs').map(({ command, status, pass, fail }) => [command, status, pass, fail]),
    [['npm test', 'unjudged', null, null]]);
  await call('hook-bash-post.mjs', postPayload('npm test', { cwd: dir, session, agent: 'a1', stdout: JEST_PASS }));
  const judge = (line, runs = recorded(session), extra = {}, operation = 'create --draft --title x') => prBody(`gh pr ${operation} --body-file - <<'EOF'\n${BODY([line])}EOF`, {
    cwd: dir, env: ENV, input: { session_id: session }, listOpenPrs: () => [], readRuns: () => runs, ...extra,
  });
  const stop = (line, active = false, agent = 'a1') => call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: agent, agent_type: 'aidrian:backend-developer',
    last_assistant_message: line, stop_hook_active: active,
  });
  await t.test('PR normalizes directory-prefixed command with exact evidence', () => {
    assert.equal(judge(DIRECTORY_PREFIX_CLAIM), null);
  });
  await t.test('PR requires evidence for directory-prefixed command', () => {
    assert.match(judge(DIRECTORY_PREFIX_CLAIM, []) ?? '', /no run/u);
  });
  await t.test('subagent normalizes directory-prefixed command with exact evidence', async () => {
    assert.equal((await stop(DIRECTORY_PREFIX_CLAIM)).status, 0);
  });
  await t.test('subagent requires evidence for directory-prefixed command', async () => {
    assert.equal((await stop(DIRECTORY_PREFIX_CLAIM, false, 'no-runs')).status, 2);
  });
  for (const command of UNSAFE_OWN_XARGS) {
    const text = `\`${command}\` passed.`;
    await t.test(`PR retains own-span dependency: ${command}`, () => assert.match(judge(text) ?? '', /unverified.*xargs/u));
    await t.test(`subagent retains own-span dependency: ${command}`, async () => {
      const sent = await stop(text);
      assert.equal(sent.status, 2, sent.stderr);
      assert.match(sent.stderr, /unverified.*xargs/u);
    });
  }
  for (const text of LITERAL_HAZARD_RECOVERY) {
    await t.test(`PR excludes literal-owned contributor: ${text}`, () => {
      assert.equal(judge(text), null);
      assert.match(judge(text, []) ?? '', /no run/u);
    });
    await t.test(`subagent excludes literal-owned contributor: ${text}`, async () => {
      assert.equal((await stop(text)).status, 0);
      assert.equal((await stop(text, false, 'no-runs')).status, 2);
    });
  }
  for (const [index, command] of [
    'npm test | xargs printf', 'npm test |& env X=1 /usr/bin/xargs printf',
    'npm test || xargs printf', 'npm test || command xargs printf',
    'npm test && xargs printf', 'npm test -- xargs',
  ].entries()) {
    const compositeSession = `own-span-record-${index}`;
    await call('hook-bash-post.mjs', postPayload(command, { cwd: dir, session: compositeSession, agent: 'a1', stdout: JEST_PASS }));
    await t.test(`actual recording preserves dependency: ${command}`, () => {
      const safe = index >= 4;
      assert.equal(testRuns(command, dir)[0].carries, safe);
      assert.deepEqual(recorded(compositeSession).map(({ command: key, status, pass, fail }) => [key, status, pass, fail]),
        [[index === 5 ? command : 'npm test', safe ? 'passed' : 'unjudged', index === 5 ? 5 : null, index === 5 ? 0 : null]]);
    });
    if (index < 4) {
      await t.test(`PR cannot borrow unjudged composite: ${command}`, () =>
        assert.match(judge(`\`${command}\` passed.`, recorded(compositeSession)) ?? '', /unverified.*xargs/u));
      await t.test(`subagent cannot borrow unjudged composite: ${command}`, async () => {
        const sent = await call('hook-subagent-stop.mjs', {
          session_id: compositeSession, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
          last_assistant_message: `\`${command}\` passed.`, stop_hook_active: false,
        });
        assert.equal(sent.status, 2);
        assert.match(sent.stderr, /unverified.*xargs/u);
      });
    }
  }
  await t.test('shared attribution reaches independent real consumers and the production recorder', (t) => sharedAttributionConsumers(t, dir));
  await t.test('full-input provenance reaches actual recorder and independent consumers', (t) => fullInputConsumers(t, dir));
  await t.test('nested output reaches independent recorder and both consumers', (t) => nestedOutputConsumers(t, dir));
  for (const text of CLOSED_CLAIMS) {
    await t.test(`PR preserves original literal: ${text}`, () => assert.match(judge(text) ?? '', /unverified/u));
    await t.test(`subagent preserves original literal: ${text}`, async () => {
      const sent = await stop(text);
      assert.equal(sent.status, 2, sent.stderr);
      assert.match(sent.stderr, /literal/u);
    });
  }
  await t.test('subagent does not borrow the ordinary key for an argument-bearing own-span claim', async () => {
    assert.equal((await stop('`npm test -- xargs` passed.')).status, 2);
  });
  await call('hook-bash-post.mjs', postPayload('npm test -- xargs', { cwd: dir, session, agent: 'a1', stdout: JEST_PASS }));
  for (const [text, key] of [['`npm test && xargs printf` passed.', 'npm test'],
    ['`npm test -- xargs` passed.', 'npm test -- xargs']]) {
    await t.test(`PR accepts only exact own-span evidence: ${key}`, () => {
      assert.equal(judge(text), null);
      assert.match(judge(text, []) ?? '', /no run/u);
      assert.match(judge(text, recorded(session).filter(row => row.command !== key)) ?? '', /no run/u);
    });
    await t.test(`subagent accepts own-span evidence: ${key}`, async () => assert.equal((await stop(text)).status, 0));
    await t.test(`subagent requires own-span evidence: ${key}`, async () => assert.equal((await stop(text, false, 'no-runs')).status, 2));
  }
  for (const line of ['- xargs npm test && npm test passed.', '- echo "a; npm test passed." && npm test passed.',
    '- ((xargs npm test)) passed at deadbeef.', 'The `xargs` npm test passed.', 'xargs `npm test` passed.',
    "The project's `xargs` npm test passed.", "pre'abc npm test def'post passed.",
    '`xargs` `npm test` passed.', 'xargs `npm test -- xargs` passed.', "The developers' npm test passed."]) {
    assert.match(judge(line) ?? '', /unverified/u, line);
    assert.match(judge(line, []) ?? '', /unverified/u, 'readable empty ledger');
    assert.equal(judge(line, null), null, 'unreadable record retains fail-open no-judgment');
    const sent = await stop(line);
    assert.equal(sent.status, 2, sent.stderr);
    assert.match(sent.stderr, /unverified/u);
    assert.equal((await stop(line, true)).status, 0, 'existing once-per-turn scope');
  }
  assert.equal(judge('- npm test passed.'), null);
  assert.equal((await stop('npm test passed.')).status, 0);
  for (const line of ["I've run npm test and it passed.", "The project's npm test passed.", "I've run `npm test` and it passed."]) {
    assert.equal(judge(line), null, line);
    assert.equal((await stop(line)).status, 0, line);
    assert.match(judge(line, []) ?? '', /no run/u);
  }
  assert.match(judge('- npm test passed.', []) ?? '', /no run/u);
  const old = [{ number: 7, headRefName: 'feat/x', body: BODY(['- xargs npm test passed.']) }];
  assert.equal(judge('- xargs npm test passed.', [], { listOpenPrs: () => old }, 'edit 7'), null,
    'unchanged old unresolved lines retain their exemption');
  for (const line of ['- xargs npm test passed.', '- npm test passed.']) {
    for (const [before, after] of [[0, 0], [0, 1], [1, 1], [1, 2], [2, 1]]) {
      const previous = [{ number: 7, headRefName: 'feat/x', body: BODY(Array(before).fill(line)) }];
      const answer = judge(Array(after).fill(line).join('\n'), line.includes('xargs') ? recorded(session) : [],
        { listOpenPrs: () => previous }, 'edit 7');
      if (after > before) assert.match(answer ?? '', /unverified|no run/u, `${line}: ${before}/${after}`);
      else assert.equal(answer, null);
    }
  }
  const formerlyEligible = [{ number: 7, headRefName: 'feat/x', body: BODY(['- npm test passed.']) }];
  assert.match(judge('echo "prefix; - npm test passed.', recorded(session), { listOpenPrs: () => formerlyEligible }, 'edit 7') ?? '',
    /unverified/u, 'same display clause/key with changed raw ownership is not exempt');
  assert.equal(judge('- xargs npm test passed.', [], {}, 'create --draft --title x --head other'), null, 'out-of-scope branch');
  const projectIds = readdirSync(path.join(STATE, 'aidrian/projects'));
  const checks = projectIds.map(id => path.join(STATE, 'aidrian/projects', id, 'sessions', session, 'checks.jsonl'))
    .find(file => { try { return readFileSync(file, 'utf8').includes('"npm test"'); } catch { return false; } });
  assert.ok(checks);
  rmSync(checks);
  mkdirSync(checks);
  assert.equal((await stop('xargs npm test passed.')).status, 0, 'unreadable ledger remains no judgment, not verified');
});

// Only this fixture's branch identity and index location are immutable, not the index bytes or any tree/history.
// Read each real answer once per exact call context; changed repository location, HEAD, refs or config fails reuse.
function immutableBranchFact(t, dir) {
  const gitDir = path.join(dir, '.git');
  const fingerprint = () => {
    const files = ['HEAD', 'config', ...readdirSync(path.join(gitDir, 'refs'), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => path.relative(gitDir, path.join(entry.parentPath, entry.name)))];
    const packed = path.join(gitDir, 'packed-refs');
    const packedRefs = readdirSync(gitDir).includes('packed-refs') ? readFileSync(packed, 'utf8') : null;
    return [realpathSync(gitDir), packedRefs, files.sort().map(file => [file, readFileSync(path.join(gitDir, file), 'utf8')])];
  };
  const before = fingerprint();
  const answers = new Map();
  const reused = { branch: 0, indexLocation: 0 };
  stubGitSpawn((program, args, options) => {
    const tail = args.slice(-4).join(' ');
    const fact = {
      'symbolic-ref --quiet --short HEAD': 'branch',
      'rev-parse --path-format=absolute --git-path index': 'indexLocation',
    }[tail] ?? null;
    if (program !== 'git' || options.cwd !== dir || fact === null)
      // process-proof: retain each uncached recorder tree/history read through counted Git; reuse no such answer within the unchanged 750-process file cap.
      return spawnSync(program, args, options);
    assert.deepEqual(fingerprint(), before, 'branch facts cannot change inside this fixture');
    const key = JSON.stringify([args, options]);
    if (answers.has(key)) {
      reused[fact] += 1;
      return answers.get(key);
    }
    // process-proof: seed branch or index location from real Git in this exact context; never reuse index contents, tree hashes, history or ledger results.
    const result = spawnSync(program, args, options);
    assert.equal(result.status, 0, 'immutable location/branch fact comes from successful real git');
    assert.equal(result.stdout, fact === 'branch' ? 'feat/x\n' : `${path.join(gitDir, 'index')}\n`);
    answers.set(key, result);
    return result;
  });
  t.after(() => {
    stubGitSpawn();
    assert.deepEqual(fingerprint(), before);
    t.diagnostic(`Immutable facts reused: branch ${reused.branch}, index location ${reused.indexLocation}; tree/history and ledger work not cached.`);
  });
}

async function sharedAttributionConsumers(t, dir) {
  // process-proof: persisted PostToolUse rows, real branch/tree and both actual consumer handlers, no decision mocks.
  const call = (script, input) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(input), env: ENV });
  // Reuse the exact standalone row already produced above, not a second invocation of the same recording.
  const standalone = 'xargs-unresolved';
  assert.deepEqual(recorded(standalone).map(({ status, pass }) => [status, pass]), [['passed', 5]]);
  const knownTree = recorded(standalone)[0].tree;
  assert.match(knownTree, /^[0-9a-f]{40}$/u);
  const judge = (text, session) => prBody(`gh pr create --draft --title x --body-file - <<'EOF'\n${BODY([text])}EOF`, {
    cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
  });
  const stop = (text, session) => call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
    last_assistant_message: text, stop_hook_active: false,
  });
  for (const text of [...EXECUTABLE_LITERAL_CLAIMS, ...INERT_LITERAL_CLAIMS]) {
    const unsafe = EXECUTABLE_LITERAL_CLAIMS.includes(text);
    await t.test(`PR substitution proof with standalone evidence: ${text}`, () => {
      if (unsafe) assert.match(judge(text, standalone) ?? '', /unverified.*xargs/u);
      else {
        assert.equal(judge(text, standalone), null);
        assert.match(judge(text, 'shared-empty') ?? '', /no run/u);
      }
    });
    await t.test(`subagent substitution proof with standalone evidence: ${text}`, async () => {
      const sent = await stop(text, standalone);
      assert.equal(sent.status, unsafe ? 2 : 0, sent.stderr);
      if (unsafe) assert.match(sent.stderr, /unverified.*xargs/u);
      else assert.equal((await stop(text, 'shared-empty')).status, 2);
    });
  }
  for (const [index, command] of [groupedNegation(dir), ...POTENTIAL_XARGS].entries()) {
    const text = `\`${command}\` passed.`;
    await t.test(`PR independent shared-attribution refusal: ${command}`, () =>
      assert.match(judge(text, standalone) ?? '', /unverified.*xargs/u));
    await t.test(`subagent independent shared-attribution refusal: ${command}`, async () => {
      const sent = await stop(text, standalone);
      assert.equal(sent.status, 2, sent.stderr);
      assert.match(sent.stderr, /unverified.*xargs/u);
    });
    for (const [outputIndex, stdout] of ['', JEST_PASS].entries()) {
      const session = `shared-composite-${index}-${outputIndex}`;
      const sent = await call('hook-bash-post.mjs', postPayload(command, { cwd: dir, session, agent: 'a1', stdout }));
      assert.equal(sent.status, 0);
      await t.test(`production shared-attribution row: ${index}/${outputIndex}`, () => {
        assert.deepEqual(recorded(session).map(({ command: key, status, pass, fail }) => [key, status, pass, fail]),
          [['npm test', 'unjudged', null, null]]);
        assert.equal(recorded(session)[0].tree, knownTree, 'same known source tree, independently recorded');
      });
      await t.test(`PR composite-only shared evidence: ${index}/${outputIndex}`, () => {
        assert.match(judge(text, session) ?? '', /unverified.*xargs/u);
        assert.match(judge('`npm test` passed.', session) ?? '', /no run/u, 'recorder cannot manufacture an ordinary pass');
      });
      await t.test(`subagent composite-only shared evidence: ${index}/${outputIndex}`, async () => {
        assert.equal((await stop(text, session)).status, 2);
        assert.equal((await stop('`npm test` passed.', session)).status, 2, 'recorder cannot manufacture an ordinary pass');
      });
    }
  }
  for (const [index, command] of ['npm test && xargs printf',
    `cd ${dir} && env -C ${dir} npm test && env X=1 /usr/bin/xargs printf`, 'npm test -- xargs'].entries()) {
    // The safe unprefixed and argument rows were independently recorded and asserted by the enclosing fixture.
    const session = ['own-span-record-4', 'shared-positive-directory', 'own-span-record-5'][index];
    if (index === 1) await call('hook-bash-post.mjs', postPayload(command, { cwd: dir, session, agent: 'a1', stdout: JEST_PASS }));
    await t.test(`production shared-attribution positive: ${command}`, () => {
      assert.deepEqual(recorded(session).map(({ status, pass, fail }) => [status, pass, fail]),
        [['passed', index === 2 ? 5 : null, index === 2 ? 0 : null]]);
    });
    await t.test(`PR shared-attribution positive: ${command}`, () => {
      assert.equal(judge(`\`${command}\` passed.`, session), null);
      assert.match(judge(`\`${command}\` passed.`, 'shared-empty') ?? '', /no run/u);
      if (index === 2) assert.match(judge(`\`${command}\` passed.`, standalone) ?? '', /no run/u);
    });
    await t.test(`subagent shared-attribution positive: ${command}`, async () => {
      assert.equal((await stop(`\`${command}\` passed.`, session)).status, 0);
      assert.equal((await stop(`\`${command}\` passed.`, 'shared-empty')).status, 2);
      if (index === 2) assert.equal((await stop(`\`${command}\` passed.`, standalone)).status, 2);
    });
  }
}

async function nestedOutputConsumers(t, dir) {
  const call = (script, input) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(input), env: ENV });
  const judge = (text, session) => prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
    cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
  });
  const stop = (text, session) => call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
    last_assistant_message: text, stop_hook_active: false,
  });
  const standalone = 'xargs-unresolved';
  assert.deepEqual(recorded(standalone).map(({ command, status, pass, fail }) => [command, status, pass, fail]),
    [['npm test', 'passed', 5, 0]], 'genuine standalone seed precedes all ownership refusals');
  await t.test('PR independently accepts genuine standalone seed', () => assert.equal(judge('`npm test` passed, 5 tests passed.', standalone), null));
  await t.test('subagent independently accepts genuine standalone seed', async () =>
    assert.equal((await stop('`npm test` passed, 5 tests passed.', standalone)).status, 0));
  const cases = [
    ['npm test || printf "%s" "$(npm test -- xargs)"', false],
    ['npm test || printf "%s" "$(npm test)"', false],
    ['npm test || printf "%s" "$(make smoke)"', false],
    ['npm test || flock /tmp/xargs -c "xargs printf"', false],
    ['npm test || flock /tmp/lock -c "xargs printf"', false],
    ['npm test || sh -c "xargs printf"', false],
    ['npm test && echo "$(npm test -- xargs)"', true],
    ['npm test && echo "$(npm test -- xargs)"', false, true],
  ];
  for (const [index, [command, passed, noExit]] of cases.entries()) {
    const session = `nested-output-${index}`;
    const input = postPayload(command, { cwd: dir, session, agent: 'a1', stdout: JEST_PASS });
    const env = noExit ? { ...ENV, CLAUDECODE: '' } : ENV;
    if (noExit) input.tool_response = JEST_PASS;
    assert.equal((await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(input), env })).status, 0);
    await t.test(`actual nested-output recorder ${index}`, () => {
      assert.deepEqual(recorded(session).map(({ command: key, status, pass, fail }) => [key, status, pass, fail]),
        [['npm test', passed ? 'passed' : 'unjudged', null, null]]);
      assert.equal(recorded(session)[0]?.tree, recorded(standalone)[0].tree);
    });
    for (const counted of [false, true]) {
      const text = counted ? '`npm test` passed, 5 tests passed.' : '`npm test` passed.';
      const allowed = passed && !counted;
      await t.test(`PR composite-only nested output ${index}/${counted}`, () => {
        const answer = judge(text, session);
        if (allowed) assert.equal(answer, null);
        else assert.match(answer ?? '', /no run|showed no count/u);
      });
      await t.test(`subagent composite-only nested output ${index}/${counted}`, async () => {
        const sent = await stop(text, session);
        assert.equal(sent.status, allowed ? 0 : 2);
        if (!allowed) assert.match(sent.stderr, /no run|showed no count/u);
      });
    }
    if (index < 6) {
      const text = `\`${command}\` passed.`;
      await t.test(`PR unsafe nested composite cannot borrow standalone ${index}`, () =>
        assert.match(judge(text, standalone) ?? '', /unverified/u));
      await t.test(`subagent unsafe nested composite cannot borrow standalone ${index}`, async () => {
        const sent = await stop(text, standalone);
        assert.equal(sent.status, 2);
        assert.match(sent.stderr, /unverified/u);
      });
    } else if (passed) {
      await t.test('PR nested successful chain retains only uncounted own-span proof', () => {
        assert.equal(judge(`\`${command}\` passed.`, session), null);
        assert.match(judge(`\`${command}\` passed, 5 tests passed.`, session) ?? '', /showed no count/u);
      });
      await t.test('subagent nested successful chain retains only uncounted own-span proof', async () => {
        assert.equal((await stop(`\`${command}\` passed.`, session)).status, 0);
        assert.equal((await stop(`\`${command}\` passed, 5 tests passed.`, session)).status, 2);
      });
    }
  }
  for (const text of ['echo "$(npm test)" and `npm test` passed.', '`sh -c "xargs printf"` and `npm test` passed.']) {
    await t.test(`PR foreign surrounding output: ${text}`, () => assert.match(judge(text, standalone) ?? '', /unverified/u));
    await t.test(`subagent foreign surrounding output: ${text}`, async () => {
      const sent = await stop(text, standalone);
      assert.equal(sent.status, 2);
      assert.match(sent.stderr, /unverified/u);
    });
  }
  for (const [index, carrier] of ['sh', 'flock /tmp/lock'].entries()) {
    const child = `${carrier} -c "echo $BODY"`;
    const session = `dynamic-output-${index}`;
    await t.test(`dynamic operand actual recording completes: ${carrier}`, async () => {
      const sent = await call('hook-bash-post.mjs', postPayload(`npm test || ${child}`, {
        cwd: dir, session, agent: 'a1', stdout: JEST_PASS,
      }));
      assert.equal(sent.status, 0);
    });
    await t.test(`dynamic operand actual recorder withholds summary: ${carrier}`, () => {
      assert.deepEqual(recorded(session).map(({ command, status, pass, fail }) => [command, status, pass, fail]),
        [['npm test', 'unjudged', null, null]]);
      assert.equal(recorded(session)[0]?.tree, recorded(standalone)[0].tree);
    });
    for (const text of ['`npm test` passed.', '`npm test` passed, 5 tests passed.']) {
      await t.test(`PR dynamic composite-only ledger: ${carrier}/${text}`, () =>
        assert.match(judge(text, session) ?? '', /no run/u));
      await t.test(`subagent dynamic composite-only ledger: ${carrier}/${text}`, async () => {
        const sent = await stop(text, session);
        assert.equal(sent.status, 2);
        assert.match(sent.stderr, /no run/u);
      });
    }
    for (const text of [`\`npm test || ${child}\` passed.`, `\`npm test && ${child}\` passed.`,
      `\`${child}\` and \`npm test\` passed.`]) {
      await t.test(`PR dynamic operand cannot borrow genuine seed: ${text}`, () =>
        assert.match(judge(text, standalone) ?? '', /unverified/u));
      await t.test(`subagent dynamic operand cannot borrow genuine seed: ${text}`, async () => {
        const sent = await stop(text, standalone);
        assert.equal(sent.status, 2);
        assert.match(sent.stderr, /unverified/u);
      });
    }
    const literal = `npm test && ${carrier} -c 'echo $BODY' "$ARG"`;
    await t.test(`static literal operand retains independent counts/status: ${carrier}`, () => {
      assert.deepEqual(checkRows({ command: literal, cwd: dir, output: JEST_PASS, exitZero: true,
        tree: () => ({ tree: 't', trackedTree: 't' }) }).map(({ status, pass, fail }) => [status, pass, fail]), [['passed', 5, 0]]);
      assert.deepEqual(checkRows({ command: `npm test && ${child}`, cwd: dir, output: JEST_PASS, exitZero: true,
        tree: () => ({ tree: 't', trackedTree: 't' }) }).map(({ status, pass, fail }) => [status, pass, fail]), [['unjudged', null, null]]);
    });
    await t.test(`PR static literal operand keeps genuine independent evidence: ${carrier}`, () => {
      assert.equal(judge(`\`${literal}\` passed.`, standalone), null);
      assert.match(judge(`\`${literal}\` passed.`, 'dynamic-empty') ?? '', /no run/u);
    });
    await t.test(`subagent static literal operand keeps genuine independent evidence: ${carrier}`, async () => {
      assert.equal((await stop(`\`${literal}\` passed.`, standalone)).status, 0);
      assert.equal((await stop(`\`${literal}\` passed.`, 'dynamic-empty')).status, 2);
    });
  }
}

async function fullInputConsumers(t, dir) {
  const call = (script, input) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(input), env: ENV });
  const judge = (text, session) => prBody(`gh pr create --draft --title x --body-file - <<'PROOF'\n${BODY([text])}PROOF`, {
    cwd: dir, env: ENV, listOpenPrs: () => [], readRuns: () => recorded(session),
  });
  const stop = (text, session) => call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
    last_assistant_message: text, stop_hook_active: false,
  });
  assert.ok(recorded('xargs-unresolved').some(row => row.command === 'npm test' && row.status === 'passed'));
  const knownTree = recorded('xargs-unresolved')[0].tree;
  assert.match(knownTree, /^[0-9a-f]{40}$/u);
  const cases = [
    ...HEREDOC_HAZARDS.map(command => [command, 'npm test', false, JEST_PASS]),
    ["npm test || cat <<'EOF'\n$(xargs printf)\nEOF", 'npm test', true, JEST_PASS],
    ...DATA_OPERAND_COMMANDS.map(command => [command, 'make smoke', true, JEST_PASS]),
    ['npm test && echo "$(cat < xargs)"', 'npm test', true, JEST_PASS],
    ['npm test && cat > "$(xargs printf)"', 'npm test', false, JEST_PASS],
    [`time ! (cd ${dir} && env -C ${dir} npm test && xargs printf)`, 'npm test', false, ''],
    [`time ! (cd ${dir} && env -C ${dir} npm test)`, 'npm test', false, ''],
    ['npm test || cat <<A <<B\nfoo\nA\n# $(xargs printf)\nB', 'npm test', false, JEST_PASS],
    ['npm test || cat <<EOF\n EOF\n# $(xargs printf)\nEOF', 'npm test', false, JEST_PASS],
    ['npm test || cat <<-EOF\n\t EOF\n\t# $(xargs printf)\n\tEOF', 'npm test', false, JEST_PASS],
  ];
  for (const [index, [command, key, safe, stdout]] of cases.entries()) {
    const session = `full-input-${index}`;
    assert.equal((await call('hook-bash-post.mjs', postPayload(command, { cwd: dir, session, agent: 'a1', stdout }))).status, 0);
    await t.test(`known tree before full-input ownership: ${index}`, () => {
      assert.equal(recorded(session)[0]?.tree, knownTree);
      assert.equal(recorded(session)[0]?.agentId, 'a1');
    });
    await t.test(`actual full-input recorder: ${index}`, () => {
      const rows = recorded(session);
      assert.deepEqual(rows.map(({ command: actual, status, pass, fail }) => [actual, status, pass, fail]),
        [[key, safe ? 'passed' : 'unjudged', safe ? 5 : null, safe ? 0 : null]]);
      assert.ok(rows[0].tree, 'not a missing-tree refusal');
      assert.equal(rows[0].tree, knownTree, 'same known source tree, independently recorded');
      assert.equal(rows[0].agentId, 'a1');
    });
    await t.test(`PR direct claim from only full-input record: ${index}`, () => {
      const answer = judge(`\`${key}\` passed.`, session);
      if (safe) assert.equal(answer, null);
      else assert.match(answer ?? '', /no run/u);
    });
    await t.test(`subagent direct claim from only full-input record: ${index}`, async () =>
      assert.equal((await stop(`\`${key}\` passed.`, session)).status, safe ? 0 : 2));
    if (command.includes('<<A <<B') || command.includes('\n EOF\n') || command.includes('\t EOF\n')) {
      await t.test(`PR counted claim from only heredoc record: ${index}`, () =>
        assert.match(judge(`\`${key}\` passed, 5 tests passed.`, session) ?? '', /no run/u));
      await t.test(`subagent counted claim from only heredoc record: ${index}`, async () =>
        assert.equal((await stop(`\`${key}\` passed, 5 tests passed.`, session)).status, 2));
    }
    if (DATA_OPERAND_COMMANDS.includes(command) || index === 6) {
      const text = `\`${command}\` passed.`;
      await t.test(`PR preserves identifiable data-operand claim: ${index}`, () => {
        assert.equal(passClaims(text, { section: null, testing: { fullSuite: ['make smoke'] } }).length, 1);
        assert.equal(judge(text, session), null);
        assert.match(judge(text, 'full-empty') ?? '', /no run/u);
        if (key === 'make smoke') assert.match(judge(text, 'xargs-unresolved') ?? '', /no run/u);
      });
      await t.test(`subagent preserves identifiable data-operand claim: ${index}`, async () => {
        assert.equal((await stop(text, session)).status, 0);
        assert.equal((await stop(text, 'full-empty')).status, 2);
        if (key === 'make smoke') assert.equal((await stop(text, 'xargs-unresolved')).status, 2);
      });
    }
  }
  for (const text of [...OUTER_SUBSTITUTION_CLAIMS, "echo '$(xargs printf)' and `npm test` passed."]) {
    const unsafe = OUTER_SUBSTITUTION_CLAIMS.includes(text);
    await t.test(`PR surrounding provenance with standalone evidence: ${text}`, () => {
      if (unsafe) assert.match(judge(text, 'xargs-unresolved') ?? '', /unverified.*xargs/u);
      else {
        assert.equal(judge(text, 'xargs-unresolved'), null);
        assert.match(judge(text, 'full-empty') ?? '', /no run/u);
      }
    });
    await t.test(`subagent surrounding provenance with standalone evidence: ${text}`, async () => {
      const sent = await stop(text, 'xargs-unresolved');
      assert.equal(sent.status, unsafe ? 2 : 0);
      if (unsafe) assert.match(sent.stderr, /unverified.*xargs/u);
      else assert.equal((await stop(text, 'full-empty')).status, 2);
    });
  }
}

// Another session removed this session's starting worktree: the host sends the home folder as its cwd, and the session
// runs its tests after a `cd` into a worktree that still exists. The run is recorded in that worktree's project.
test('a run after a cd is recorded when the call\'s own folder holds no project', async () => {
  const { dir } = repo();
  const home = path.join(ROOT, `home-${made}`);
  mkdirSync(home);
  const call = (command, session) => hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(postPayload(command, { cwd: home, session, stdout: 'ℹ pass 277\nℹ fail 0\n' })), env: ENV });
  assert.equal((await call(`cd ${dir} && npm run check`, 'moved-1')).status, 0);
  assert.deepEqual(recorded('moved-1').map(({ command, status, pass }) => [command, status, pass]), [['npm run check', 'passed', 277]]);
  // With no `cd` to a project, nothing is recorded.
  await call('npm run check', 'moved-2');
  assert.deepEqual(recorded('moved-2'), []);
  // An earlier command of the line in another project does not take the run: it goes where the run ran.
  const { dir: other } = repo();
  await call(`git -C ${other} status && env -C ${dir} npm run check`, 'moved-3');
  // The projects whose session folder holds a record for `session`.
  const holders = (session) => readdirSync(path.join(STATE, 'aidrian/projects')).filter((id) => {
    try {
      return readdirSync(path.join(STATE, 'aidrian/projects', id, 'sessions', session)).includes('checks.jsonl');
    } catch {
      return false;
    }
  });
  const [first] = holders('moved-1');
  assert.deepEqual(holders('moved-3'), [first], 'the run went to the project of the folder it ran in');
  // Each run is read with the config of the project it runs in: one project's test command is no run in another.
  const { dir: smoke } = repo({ config: { version: 1, testing: { fullSuite: ['make smoke'] } } });
  // One whose folder is unknown is filed nowhere, and takes no other run's row with it.
  await call(`git -C ${smoke} status && env -C ${other} make smoke && env -C ${dir} npm run check && env -C "$W" npm run check`, 'moved-4');
  assert.deepEqual(holders('moved-4'), [first]);
  assert.deepEqual(recorded('moved-4').map(({ command }) => command), ['npm run check']);
  // Two runs on the line, each its own project's: the line's one summary is neither's count.
  await call(`env -C ${smoke} make smoke && env -C ${dir} npm run check`, 'moved-5');
  assert.deepEqual(recorded('moved-5').map(({ command, pass }) => [command, pass]).sort(), [['make smoke', null], ['npm run check', null]]);
  // A run in no project still counts among the line's runs: its summary is not the project's run's count.
  await call(`node --test && env -C ${smoke} make smoke`, 'moved-6');
  assert.deepEqual(recorded('moved-6').map(({ command, pass }) => [command, pass]), [['make smoke', null]]);
  // Nor does a run only another project's config reads, in a folder of none: each config sees one run, the line holds two.
  const { dir: integration } = repo({ config: { version: 1, testing: { fullSuite: ['make integration'] } } });
  await call(`make integration && env -C ${smoke} make smoke && env -C ${integration} true`, 'moved-7');
  assert.deepEqual(recorded('moved-7').map(({ command, pass }) => [command, pass]), [['make smoke', null]]);
  for (const [separator, status] of [['&&', 'passed'], ['||', 'unjudged']]) {
    const session = `xargs-cross-${status}`;
    await call(`xargs npx jest ${separator} env -C ${smoke} make smoke`, session);
    assert.deepEqual(recorded(session).map(({ command, status: actual, pass, fail }) => [command, actual, pass, fail]),
      [['make smoke', status, null, null]], 'excluded xargs cannot donate cross-project output');
  }
  for (const [index, separator] of ['&&', '||', '|'].entries()) {
    const session = `potential-cross-${index}`;
    await call(`env -C ${smoke} make smoke ${separator} /usr/bin/time xargs printf`, session);
    assert.deepEqual(recorded(session).map(({ command, status, pass, fail }) => [command, status, pass, fail]),
      [['make smoke', 'unjudged', null, null]], 'potential executable output stays shared after project selection');
  }
});

// The sessions' folders that hold a record for `session`, by project, as [[project id, rows]].
const holdersOf = (session) => readdirSync(path.join(STATE, 'aidrian/projects')).flatMap((id) => {
  try {
    const text = readFileSync(path.join(STATE, 'aidrian/projects', id, 'sessions', session, 'checks.jsonl'), 'utf8');
    return [[id, text.trim().split('\n').map((line) => JSON.parse(line))]];
  } catch {
    return [];
  }
});

test('a run in another project\'s checkout backs that project\'s pull request body, on each host', async () => {
  const { dir: opened } = repo();
  const { dir: other, git } = repo({ config: { version: 1, testing: { fullSuite: ['make smoke'] } } });
  const post = `gh pr create --draft --title x --body-file - <<'EOF'\n${BODY(['- `make smoke`: 7/7 pass.'])}EOF`;
  for (const host of ['claude-code', 'codex', 'opencode']) {
    const fixture = JSON.parse(readFileSync(path.join(ROOT_DIR, 'test/fixtures/hosts', host, 'bash-post.json'), 'utf8'));
    const env = { ...ENV, ...fixture.env, CLAUDECODE: fixture.env.CLAUDECODE ?? '' };
    const output = 'ℹ pass 7\nℹ fail 0\n';
    const response = { 'claude-code': (sent) => ({ ...sent, stdout: output }), codex: () => output, opencode: (sent) => ({ ...sent, output: { ...sent.output, output } }) }[host](fixture.post.tool_response);
    const session = `foreign-${host}`;
    const call = (command) => hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { env, input: JSON.stringify({ ...fixture.post, session_id: session, cwd: opened, tool_input: { command }, tool_response: response }) });
    const claim = (id) => prBody(post, { cwd: other, env, input: { session_id: id }, listOpenPrs: () => [] });
    await call(`cd ${opened} && git status`);
    assert.match(claim(session) ?? '', /^Blocked/u, `${host}: no run yet`);
    await call(`cd ${other} && make smoke`);
    assert.equal(claim(session), null, `${host}: the run is found`);
    assert.match(claim(`${session}-later`) ?? '', /^Blocked/u, `${host}: another session's run backs nothing`);
    const [[, rows], ...rest] = holdersOf(session);
    assert.deepEqual([rest.length, rows.map(({ command, status, pass }) => [command, status, pass])], [0, [['make smoke', 'passed', 7]]], host);
    // A run both configs read is filed in both: a subagent's report is checked in the project its session opened in.
    await call(`env -C ${other} node --test && env -C "$W" node --test`);
    const filed = holdersOf(session).map(([, each]) => each.filter(({ command }) => command === 'node --test').map(({ folder, pass }) => [folder ?? 'known', pass]));
    assert.deepEqual(filed.sort((a, b) => a.length - b.length), [[['known', null]], [['known', null], ['unknown', null]]], `${host}: the unknown folder's run stays with the session's project`);
  }
  // The tree still counts: the other checkout moved on, so the run is no longer of its files.
  writeFileSync(path.join(other, 'README.md'), 'changed\n');
  // process-proof: the rule reads HEAD's tree from git, so only a second commit makes the recorded run another tree's.
  git('commit', '-qam', 'second');
  assert.match(prBody(post, { cwd: other, env: ENV, input: { session_id: 'foreign-codex' }, listOpenPrs: () => [] }) ?? '', /^Blocked/u);
});

test('of the gh calls on a line, only an extension may be a test run', () => {
  const at = (command) => testFolders(command, '/work');
  assert.deepEqual(at('cd /other && gh pr view 3 && gh -R a/b issue list && gh'), []);
  assert.deepEqual(at('cd /other && gh smoke --all'), ['/other']);
  assert.deepEqual(at('cd /other && gh extension exec smoke'), ['/other']);
});

test('a run in another worktree of the session\'s own repository is filed once', async () => {
  const { dir, git } = repo();
  const tree = path.join(ROOT, `linked-${made}`);
  // process-proof: two checkouts share one state folder only when git itself links the worktree to its repository.
  git('worktree', 'add', '-q', '-b', 'feat/linked', tree);
  await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(postPayload(`cd ${tree} && npm run check`, { cwd: dir, session: 'linked-1', stdout: 'ℹ pass 7\nℹ fail 0\n' })), env: ENV });
  assert.deepEqual(recorded('linked-1').map(({ command, pass }) => [command, pass]), [['npm run check', 7]]);
  // Its branch may name another suite: that run is read with the config of the worktree it ran in.
  writeFileSync(path.join(tree, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { fullSuite: ['make smoke'] } }));
  await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(postPayload(`cd ${tree} && make smoke`, { cwd: dir, session: 'linked-2', stdout: 'ℹ pass 7\nℹ fail 0\n' })), env: ENV });
  assert.deepEqual(recorded('linked-2').map(({ command, pass }) => [command, pass]), [['make smoke', 7]]);
  // Or its branch predates a suite the session's own config names: the run stays on the session's record.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { fullSuite: ['make verify'] } }));
  await hookCall(path.join(SCRIPTS, 'hook-bash-post.mjs'), { input: JSON.stringify(postPayload(`cd ${tree} && make verify`, { cwd: dir, session: 'linked-3', stdout: 'ℹ pass 7\nℹ fail 0\n' })), env: ENV });
  assert.deepEqual(recorded('linked-3').map(({ command, pass }) => [command, pass]), [['make verify', 7]]);
});

test('a call whose output Claude Code kept in a file is counted from that file\'s tail', () => {
  const { dir, git } = repo();
  const tree = git('rev-parse', 'HEAD^{tree}');
  // Claude Code keeps a long stdout whole in a file, and sends only its head in the payload.
  const lines = Array.from({ length: 2000 }, (_, index) => `✔ case ${index} (0.1ms)`).join('\n');
  const whole = `${lines}\nℹ tests 2000\nℹ pass 2000\nℹ fail 0\n`;
  assert.ok(Buffer.byteLength(whole) > 30_000);
  // Where Claude Code keeps it: <config>/projects/<project>/<session>/tool-results/. The hooks run with HOME at ROOT.
  const results = path.join(ROOT, '.claude/projects/-work-app', `s-${made}`, 'tool-results');
  mkdirSync(results, { recursive: true });
  const file = path.join(results, 'b1.txt');
  writeFileSync(file, whole);
  const response = { stdout: whole.slice(0, 30_000), stderr: '', interrupted: false, isImage: false, noOutputExpected: false, persistedOutputPath: file, persistedOutputSize: whole.length };
  const claude = detectHost({ env: { CLAUDECODE: '1' } });
  assert.deepEqual(claude.shellRun(response, { CLAUDE_CONFIG_DIR: path.join(ROOT, '.claude') }).persisted, { file, after: '' });
  // With no CLAUDE_CONFIG_DIR, the config folder is `.claude` under HOME, as the hook's environment gives it.
  assert.deepEqual(claude.shellRun(response, { HOME: ROOT }).persisted, { file, after: '' }, 'the env\'s HOME');
  assert.equal(claude.shellRun({ stdout: 'o', stderr: '' }, { HOME: ROOT }).persisted, null);
  assert.equal(configDir({ HOME: '/h' }), path.join('/h', '.claude'));
  assert.equal(configDir({ HOME: '/h', CLAUDE_CONFIG_DIR: '/c' }), '/c');
  runScript('hook-bash-post.mjs', postPayload('npm run check', { cwd: dir, session: 'persist-1', response }));
  assert.deepEqual(recorded('persist-1').map(({ status, pass, fail, tree: at }) => ({ status, pass, fail, at })), [{ status: 'passed', pass: 2000, fail: 0, at: tree }]);

  // Bounded as the payload's text is: only the last 64 KB is read, so a summary at the end of a larger file still counts.
  const big = path.join(ROOT, `persisted-big-${made}.txt`);
  writeFileSync(big, `ℹ pass 1\n${'x'.repeat(200 * 1024)}\nℹ pass 9\nℹ fail 0\n`);
  assert.deepEqual(runCounts(outputText('head', { file: big, after: '' })), { pass: 9, fail: 0 }, 'the head\'s count is beyond the tail');
  assert.equal(Buffer.byteLength(fileTail(big)), 64 * 1024);
  assert.deepEqual(runCounts(outputText('ℹ pass 3', { file: path.join(ROOT, 'none.txt'), after: '' })), { pass: 3, fail: null }, 'no file: the payload\'s text');
  const link = path.join(ROOT, `persisted-link-${made}.txt`);
  symlinkSync(file, link);
  assert.equal(fileTail(link), null, 'a symlink is never read');
  assert.equal(fileTail('relative.txt'), null);
  assert.equal(outputText('out', { file, after: 'warning\nℹ fail 1' }).endsWith('ℹ fail 0\n\nwarning\nℹ fail 1'), true, 'the stderr after it');
});

test('a persisted output path is read only in a tool-results folder under Claude Code\'s projects folder', () => {
  const claude = detectHost({ env: { CLAUDECODE: '1' } });
  const config = path.join(ROOT, `config-${made}`);
  const results = path.join(config, 'projects/-work-app/s1/tool-results');
  mkdirSync(results, { recursive: true });
  const inside = path.join(results, 'b1.txt');
  writeFileSync(inside, 'ℹ pass 1\n');
  const persisted = (file, env = { CLAUDE_CONFIG_DIR: config }) => claude.shellRun({ stdout: 'head', stderr: '', persistedOutputPath: file }, env).persisted;
  assert.deepEqual(persisted(inside), { file: inside, after: '' });
  // A tool-results folder anywhere else, as one a command made in the project, is no output of a call.
  const elsewhere = path.join(ROOT, `elsewhere-${made}/tool-results`);
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(path.join(elsewhere, 'b1.txt'), 'ℹ pass 1\n');
  assert.equal(persisted(path.join(elsewhere, 'b1.txt')), null, 'a path outside the projects folder');
  assert.equal(persisted(path.join(config, 'projects/-work-app/s1/b1.txt')), null, 'outside a tool-results folder');
  // A tool-results folder under projects that links to one elsewhere resolves outside it.
  symlinkSync(elsewhere, path.join(config, 'projects/-work-app/s2'));
  assert.equal(persisted(path.join(config, 'projects/-work-app/s2/b1.txt')), null, 'a symlinked parent that resolves outside');
  mkdirSync(path.join(config, 'projects/-work-app/s3'));
  symlinkSync(elsewhere, path.join(config, 'projects/-work-app/s3/tool-results'));
  assert.equal(persisted(path.join(config, 'projects/-work-app/s3/tool-results/b1.txt')), null, 'a symlinked tool-results folder that resolves outside');
  // A config folder reached through a symlink still holds the real projects folder.
  const linked = path.join(ROOT, `config-link-${made}`);
  symlinkSync(config, linked);
  const through = path.join(linked, 'projects/-work-app/s1/tool-results/b1.txt');
  assert.deepEqual(persisted(through, { CLAUDE_CONFIG_DIR: linked }), { file: inside, after: '' }, 'a symlinked config folder');
  assert.deepEqual(persisted(inside, { CLAUDE_CONFIG_DIR: linked }), { file: inside, after: '' });
  symlinkSync(path.join(elsewhere, 'b1.txt'), path.join(results, 'link.txt'));
  assert.equal(persisted(path.join(results, 'link.txt')), null, 'a symlinked file');
  if (process.platform !== 'win32') {
    const fifo = path.join(results, 'fifo.txt');
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    assert.equal(persisted(fifo), null, 'a FIFO');
    assert.equal(fileTail(fifo), null, 'and fileTail never blocks on one');
  }
});

test('the shell adapters say whether a call finished and whether its exit status is known', () => {
  const claude = detectHost({ env: { CLAUDECODE: '1' } });
  assert.equal(claude.id, 'claude-code');
  assert.deepEqual(claude.shellRun({ stdout: 'o', stderr: 'e', interrupted: false }), { output: 'o\ne', persisted: null, finished: true, exitZero: true });
  assert.equal(claude.shellRun({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b' }).finished, false);
  const codex = HOSTS.find((host) => host.id === 'codex');
  assert.equal(codex.id, 'codex');
  assert.deepEqual(codex.shellRun('out'), { output: 'out', finished: true, exitZero: false });
});

test('the pull request body rule refuses a pass the session record does not support', (t) => {
  // The test's folders are all in the system temp folder, which the rule otherwise refuses a body file in.
  const { dir, git } = repo({ config: { ...CONFIG, github: { pullRequest: { sharedTempBodyFile: false } } } });
  const tree = git('rev-parse', 'HEAD^{tree}');
  const bodyFile = path.join(ROOT, `body-${made}.md`);
  const create = `gh pr create --draft --title "fix: x" --body-file ${bodyFile}`;
  const judge = (lines, runs, { command = create, open = [] } = {}) => {
    writeFileSync(bodyFile, BODY(lines));
    return prBody(command, { cwd: dir, env: {}, listOpenPrs: () => open, readRuns: () => runs });
  };
  const claim = '- `npm run check`: 4071/4071 pass';
  const run = { command: 'npm run check', status: 'passed', pass: 4071, fail: 0, tree, trackedTree: tree };
  assert.match(judge([claim], []), /^Blocked: the `## Tests run` section says `npm run check` passed, but no run of it/u);
  assert.equal(judge([claim], [run]), null);
  assert.match(judge([claim], [{ ...run, pass: 4031, fail: 40, status: 'failed' }]), /The record holds failed \(pass 4031, fail 40\)/u);
  assert.match(judge([claim], [{ ...run, pass: null, fail: null, status: 'unjudged' }]), /The record holds unjudged at tree/u);
  assert.match(judge([claim], [{ ...run, tree: null, trackedTree: null }]), /at a tree git could not read/u);
  const unplaced = judge([claim], [{ ...run, tree: null, trackedTree: null, untrackedCode: [], folder: 'unknown' }]);
  assert.match(unplaced, /^Blocked: the `## Tests run` section says `npm run check` passed.*Run it again with a literal absolute path, `env -C <path> \.\.\.`\./su);
  assert.doesNotMatch(unplaced, /Untracked code/u);
  assert.match(judge([claim], [{ ...run, tree: 'f'.repeat(40), trackedTree: 'e'.repeat(40) }]), /the files of HEAD \(tree [0-9a-f]{12}\), or of the commit the line names/u);
  assert.equal(judge(['- `npm run check`: not finished (stopped under load)', '- CI `Check (Node 22)`: pass'], []), null);
  assert.equal(judge([claim], null), null, 'a session with no readable record is not judged');
  assert.equal(judge([claim], [], { command: `${create} --head other-branch` }), null, 'a body for another branch is not judged');

  // A run made beside an untracked code file, then a commit that leaves the file out: the run may have loaded it.
  writeFileSync(path.join(dir, 'README.md'), 'fixed\n');
  mkdirSync(path.join(dir, 'lib'));
  writeFileSync(path.join(dir, 'lib/new.mjs'), 'export const n = 1;\n');
  const withCode = workingTree(dir);
  git('add', 'README.md');
  git('commit', '-q', '-m', 'fix');
  assert.match(judge([claim], [{ ...run, ...withCode }]) ?? '', /Untracked code beside the run, which the commit lacks: `lib\/new\.mjs`; `git add` it, or remove it, and rerun\./u);
  // The same beside an untracked scratch note: the tracked files' tree matches the commit.
  rmSync(path.join(dir, 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'README.md'), 'fixed again\n');
  writeFileSync(path.join(dir, 'scratch.md'), 's\n');
  const ran = workingTree(dir);
  git('add', 'README.md');
  git('commit', '-q', '-m', 'fix again');
  assert.equal(judge([claim], [{ ...run, ...ran }]), null, 'the tracked files\' tree matches the commit');

  // Reword the commit, keeping its tree, until its abbreviated id is all digits, as one in about 27 is. The ids are
  // computed here and git writes only the one found, so the file starts the same number of processes every run.
  // process-proof: only git gives the commit's own tree, parent and author lines, which its id is made of.
  const [head] = git('cat-file', 'commit', 'HEAD').split('\n\n');
  const reworded = Array.from({ length: 2000 }, (_, tries) => `${head}\n\nfix again ${tries}\n`)
    .find((text) => /^[0-9]{7}/u.test(createHash('sha1').update(`commit ${Buffer.byteLength(text)}\0${text}`).digest('hex')));
  assert.ok(reworded, 'no commit id of only digits');
  const object = path.join(ROOT, 'reworded-commit');
  writeFileSync(object, reworded);
  // process-proof: the rule asks git to read the id a line names, so git must hold that commit.
  const first = git('hash-object', '-t', 'commit', '-w', object);
  assert.match(first, /^[0-9]{7}/u);
  // process-proof: the branch must point at the reworded commit, which the next commit builds on.
  git('reset', '-q', '--soft', first);
  writeFileSync(path.join(dir, 'later.txt'), 'l\n');
  git('add', 'later.txt');
  git('commit', '-q', '-m', 'later');
  // Only after the last ref change: reuse the branch name, never the history/tree answers these assertions judge.
  immutableBranchFact(t, dir);
  assert.match(judge([claim], [{ ...run, ...ran }]) ?? '', /^Blocked/u, 'a run of an earlier commit is not one of HEAD');
  assert.equal(judge([`- \`npm run check\` at ${first.slice(0, 7)}: 4071/4071 pass`], [{ ...run, ...ran }]), null, 'a line that names the commit its run was of');
  // Digits alone that git cannot read are a number, never a commit that leaves the line unjudged.
  assert.match(judge(['- `npm run check` passed at 1234567 ms: 4071/4071 pass'], [{ ...run, ...ran }]) ?? '', /^Blocked/u, 'a time is no commit');
  const named = `- \`npm run check\` at ${first.slice(0, 7)} passed at 20261119: 4071/4071 pass`;
  assert.equal(judge([named], [{ ...run, ...ran }]), null, 'the commit git reads, not the date after it');
  assert.match(judge([named], [{ ...run, tree: 'f'.repeat(40), trackedTree: 'e'.repeat(40) }]) ?? '', /^Blocked/u, 'and a run of another tree');

  // An edit judges only the lines its pull request's body lacks, and only for this branch's pull request.
  const edit = `gh pr edit 7 --body-file ${bodyFile}`;
  const acme = { headRepositoryOwner: { login: 'acme' } };
  const open = [{ number: 7, headRefName: 'feat/x', body: BODY([claim]), ...acme }, { number: 8, headRefName: 'other', body: '', ...acme }];
  assert.equal(judge([claim, '- more text'], [], { command: edit, open }), null, 'a line the body already held');
  assert.match(judge([claim, '- `npm test`: 3 passed'], [], { command: edit, open }) ?? '', /says `npm test` passed/u, 'a new line');
  assert.equal(judge(['- `npm test`: 3 passed'], [], { command: `gh pr edit 8 --body-file ${bodyFile}`, open }), null, 'another branch\'s pull request');
  assert.equal(judge(['- `npm test`: 3 passed'], [], { command: `gh pr edit 9 --body-file ${bodyFile}`, open }), null, 'a pull request the list cannot show');
  assert.match(judge(['- `npm test`: 3 passed'], [], { command: `gh pr edit --body-file ${bodyFile}`, open: null }) ?? '', /^Blocked/u, 'this branch\'s pull request, no list');
  // An edit that names its pull request by branch name reads that pull request's body, matched by its head.
  const byBranch = `gh pr edit feat/x --body-file ${bodyFile}`;
  assert.equal(judge([claim, '- more text'], [], { command: byBranch, open }), null, 'a line the branch\'s body already held');
  assert.match(judge([claim, '- `npm test`: 3 passed'], [], { command: byBranch, open }) ?? '', /says `npm test` passed/u, 'a new line');
  const owned = judge([claim, '- `npm test`: 3 passed'], [], { command: `gh pr edit acme:feat/x --body-file ${bodyFile}`, open }) ?? '';
  assert.match(owned, /says `npm test` passed/u, 'a new line under an owner:branch target');
  assert.doesNotMatch(owned, /`npm run check`/u, 'and only the new line');
  assert.equal(judge(['- `npm test`: 3 passed'], [], { command: `gh pr edit other --body-file ${bodyFile}`, open }), null, 'another branch\'s pull request');
  const slashed = [{ number: 3, headRefName: 'feat/x', body: BODY([claim]) }];
  assert.equal(judge(['- `npm test`: 3 passed'], [], { command: `gh pr edit team/pull/3 --body-file ${bodyFile}`, open: slashed }), null, 'a branch named like a URL path is a branch');
  // Two open pull requests share the head's name, one from a fork: the owner settles which, and nothing else does.
  const twins = [open[0], { number: 9, headRefName: 'feat/x', body: '', headRepositoryOwner: { login: 'fork' } }];
  assert.equal(judge([claim], [], { command: `gh pr edit acme:feat/x --body-file ${bodyFile}`, open: twins }), null, 'the owner\'s pull request, whose body held the line');
  assert.match(judge([claim], [], { command: `gh pr edit fork:feat/x --body-file ${bodyFile}`, open: twins }) ?? '', /^Blocked/u, 'the fork\'s, whose body did not');
  assert.match(judge([claim], [], { command: byBranch, open: twins }) ?? '', /^Blocked/u, 'unsettled: every line is judged');
});

test('only child check rows carry a bounded turn identifier, unchanged', () => {
  const row = (turnId, agentId = 'a1') => runsOf('npm test', { agentId, turnId })[0];
  for (const id of ['a', 'Ab_1-2', 'a'.repeat(128)]) assert.equal(row(id).turnId, id);
  for (const id of [undefined, null, 1, ['a'], {}, '', ' ', 'a ', 'a/b', 'a\n', 'a'.repeat(129)]) {
    assert.ok(!Object.hasOwn(row(id), 'turnId'));
  }
  for (const agent of [null, '', ' ']) assert.ok(!Object.hasOwn(row('valid', agent), 'turnId'));
});

test('a resumed child needs a finished check from the same child and turn', async () => {
  const { dir } = repo();
  const session = 'ev-turn';
  const call = (script, payload) => hookCall(path.join(SCRIPTS, script), { input: JSON.stringify(payload), env: ENV });
  const post = (agent, evidence_turn_id) => call('hook-bash-post.mjs', {
    ...postPayload('npm run check', { cwd: dir, session, agent, stdout: 'ℹ pass 7\nℹ fail 0\n' }), evidence_turn_id,
  });
  const stop = async (evidence_turn_id) => (await call('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer',
    last_assistant_message: '`npm run check`: 7/7 pass.', stop_hook_active: false, evidence_turn_id,
  })).status;
  await call('hook-bash-post.mjs', postPayload('npm run check', { cwd: dir, session, agent: 'a1', stdout: 'ℹ pass 7\nℹ fail 0\n' }));
  assert.equal(await stop(), 0, 'legacy unscoped claim');
  assert.equal(await stop('first'), 2, 'historical row lacks a turn');
  await post('a1', 'first');
  assert.equal(await stop('first'), 0);
  assert.equal(await stop('next'), 2, 'same child, previous turn');
  await post('a2', 'next');
  assert.equal(await stop('next'), 2, 'same turn, sibling child');
  await post('a1', 'bad id');
  for (const invalid of ['bad id', '', null, 1]) assert.equal(await stop(invalid), 2);
  await post('a1', 'next');
  assert.equal(await stop('next'), 0);
  assert.deepEqual(recorded(session).map(row => row.turnId), [undefined, 'first', 'next', undefined, 'next']);
});

test('the subagent stop hook sends back once a report that claims a pass its own finished run does not show', () => {
  const { dir } = repo();
  const transcript = path.join(ROOT, `agent-${made}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { content: 'go' } })}\n`);
  const stop = (session, message, active = false) => runScript('hook-subagent-stop.mjs', {
    session_id: session, cwd: dir, agent_id: 'a1', agent_type: 'aidrian:backend-developer', agent_transcript_path: transcript, last_assistant_message: message, stop_hook_active: active,
  });
  const claim = 'Done. `npm run check`: 4071/4071 pass.';
  const sent = stop('ev-1', claim);
  assert.equal(sent.status, 2, sent.stderr);
  assert.match(sent.stderr, /Your report says `npm run check` passed, but no run of it/u);
  assert.equal(stop('ev-1', claim, true).status, 0, 'the second stop ends');
  assert.equal(stop('ev-1', 'Done. `npm run check`: not finished; I stopped it.').status, 0);
  assert.equal(stop('ev-1', 'Done. The pull request body says `npm run check`: 4071/4071 pass, which no run here shows.').status, 0, 'a claim it quotes from another source');
  assert.equal(stop('ev-1', 'Done. The reviewer wrote:\n\n> `npm run check`: 4071/4071 pass\n').status, 0, 'a block quote');
  const handoff = JSON.stringify({ status: 'done', evidence: ['`npm run check`: 4071/4071 pass'] });
  assert.equal(stop('ev-1', handoff).status, 2, 'a bare JSON handoff\'s claim is the subagent\'s own');
  runScript('hook-bash-post.mjs', postPayload('npm run check', { cwd: dir, session: 'ev-2', stdout: 'ℹ pass 4071\nℹ fail 0\n' }));
  assert.equal(stop('ev-2', claim).status, 2, 'the parent\'s run is not the subagent\'s');
  runScript('hook-bash-post.mjs', postPayload('npm run check', { cwd: dir, session: 'ev-2', stdout: 'ℹ pass 4071\nℹ fail 0\n', agent: 'a1' }));
  assert.equal(stop('ev-2', claim).status, 0, 'its own finished run supports it');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date(Date.now() + 60_000).toISOString(), message: { content: 'go' } })}\n`);
  assert.equal(stop('ev-2', claim).status, 2, 'a run from before this dispatch started is not this dispatch\'s');
});

test('push-first refuses a full suite while the branch holds an old commit its remote lacks', () => {
  const { dir, git } = repo();
  git('push', '-q', 'origin', 'feat/x');
  const run = (command, options = {}) => pushFirst(command, { cwd: dir, env: {}, ...options });
  assert.equal(run('npm run check'), null, 'nothing unpushed');
  writeFileSync(path.join(dir, 'fix.txt'), 'f\n');
  gitDates = { GIT_COMMITTER_DATE: '2026-11-18T10:00:00Z', GIT_AUTHOR_DATE: '2026-11-18T10:00:00Z' };
  git('add', '-A');
  git('commit', '-q', '-m', 'fix');
  gitDates = {};
  const at = Date.parse('2026-11-18T10:30:00Z');
  assert.deepEqual(unpushed(dir), { branch: 'feat/x', remoteRef: 'origin/feat/x', count: 1, oldest: at / 1000 - 1800 });
  const reason = run('rtk npm run check 2>&1 | tail -5', { now: at });
  assert.match(reason, /^Blocked: `npm run check` runs the full suite while branch `feat\/x` holds 1 commit\(s\) that `origin\/feat\/x` lacks, the oldest 30 minutes old\. Push first/u);
  assert.match(reason, /`aidrian test changed`/u);
  assert.equal(run('npm run check', { now: at - 28 * 60_000 }), null, 'a commit younger than the limit');
  assert.equal(run('npm test -- test/a.test.mjs', { now: at }), null, 'test files, no full suite');
  assert.equal(run('npm run check', { now: at, env: { AIDRIAN_ALLOW_FULL_SUITE: '1' } }), null);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { fullSuite: ['npm run check'] } }));
  assert.equal(run('npm run check', { now: at }), null, 'off by default');
  assert.equal(run('npm test', { now: at }), null);
});

test('push-first and the record read no config for a line of only readers, and do for any other program', () => {
  assert.equal(mayRunTests('git status && grep -c x f | wc -l', '/w'), false);
  assert.equal(mayRunTests('aidrian state', '/w'), false);
  assert.equal(mayRunTests('aidrian test changed', '/w'), true);
  assert.equal(mayRunTests('make ci', '/w'), true, 'a project may name any full suite');
  const { dir, git } = repo({ config: { version: 1, testing: { fullSuite: ['make ci'], pushFirstMinutes: 5 } } });
  git('push', '-q', 'origin', 'feat/x');
  writeFileSync(path.join(dir, 'fix.txt'), 'f\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'fix');
  assert.match(pushFirst('make ci', { cwd: dir, env: {}, now: Date.now() + 3_600_000 }), /^Blocked: `make ci` runs the full suite/u);
});

test('push-first judges the rest of a line after a lookup git could not finish in one folder', () => {
  const held = repo();
  const other = repo();
  writeFileSync(path.join(held.dir, 'fix.txt'), 'f\n');
  for (const step of [['push', '-q', 'origin', 'feat/x'], ['add', '-A'], ['commit', '-q', '-m', 'fix']]) {
    // process-proof: the commit this folder is blocked for, and the remote copy that lacks it, are git's own.
    held.git(...step);
  }
  // A folder git cannot answer for at all, through its own reads rather than a stub above them: a config file git
  // refuses stops every read in that folder with the status it gives for a call it could not finish.
  writeFileSync(path.join(other.dir, '.git/config'), '[branch "x"\n  bad =\n');
  // Two suites in two folders. The second `cd` leaves the folder unknown to the walk, so that call is judged in the
  // folder of the shell, which is where it runs.
  const reason = pushFirst(`cd ${other.dir} && npm run check; cd ${held.dir} && npm run check`, { cwd: held.dir, env: {}, now: Date.now() + 3_600_000 });
  assert.match(reason, /^Blocked: `npm run check` runs the full suite while branch `feat\/x` holds 1 commit\(s\)/u,
    'the folder it could not read takes no other folder down with it');
});

test('push-first reads the branch and its remote copy while git traces every call', (t) => {
  const { dir, git } = repo();
  // The branch has no push remote of its own, so the lookup falls back through settings git answers for with the status
  // it gives for a setting that is not there, and tracing puts a line on stderr beside each of those answers.
  // process-proof: only a real push leaves the remote copy whose lookup must still find it under that noise.
  git('push', '-q', 'origin', 'feat/x');
  // Tracing writes a line to stderr for every call git makes, including those answers, and the hook must read them as
  // answers all the same: it is set in the shell of a person looking into git, which is when this rule misfiring costs most.
  process.env.GIT_TRACE = '1';
  t.after(() => delete process.env.GIT_TRACE);
  // The copy it found, not merely that nothing threw: a lookup that read any of those answers as a branch with no copy
  // also gives `unpushed` null, so only naming the copy tells the two apart.
  assert.deepEqual(remoteCopy(dir), { branch: 'feat/x', remote: 'origin', ref: 'refs/remotes/origin/feat/x' }, 'the copy git holds, read through answers tracing wrote beside');
  assert.equal(unpushed(dir), null, 'and it lacks no commit of the branch');
});

test('push-first leaves a branch with no remote copy alone, and a read git could not finish is no such branch', () => {
  const { dir } = repo();
  assert.equal(unpushed(dir), null);
  assert.equal(pushFirst('npm run check', { cwd: dir, env: {}, now: Date.now() + 3_600_000 }), null);
  // Through the seam, so it costs no process: a status git gives a call it could not finish is no answer, and reading it
  // as a branch without a copy would drop the unpushed change's protection where a caller counts on it (recentTests).
  assert.throws(() => remoteCopy('/w', () => ({ status: 128, stdout: '', stderr: '' })), /could not read the branch's remote copy/u);
});

test('aidrian test changed finds the changed test files and the ones that name a changed file', () => {
  const { dir, git } = repo({
    files: {
      'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
      'lib/a.mjs': 'export const a = 1;\n',
      'lib/b.mjs': 'export const b = 1;\n',
      'lib/widget.ts': 'export const w = 1;\n',
      'test/a.test.mjs': "import '../lib/a.mjs';\n",
      'test/b.test.mjs': "import '../lib/b.mjs';\nconst fixture = 'test/fixtures/a.json';\njoin(FIXTURES, 'notes.md');\n",
      'test/widget.test.ts': "import { w } from '../lib/widget';\n",
      'pkg/sum.go': 'package pkg\n',
      'pkg/sum_test.go': 'package pkg\n',
      'other/x_test.go': 'package other\n',
      'mod/package.json': '{}',
      'mod/tests/a.test.tsx': "import '../../lib/a.mjs';\n",
      'test/fixtures/a.json': '{"file": "lib/b.mjs"}\n',
      'test/fixtures/notes.md': 'see lib/b.mjs\n',
      'test/math.mjs': 'export {};\n',
      'test/fixtures/frozen-clock.mjs': 'export {};\n',
      'test/clock.test.mjs': "import './fixtures/frozen-clock.mjs';\nread('fixtures/expected.test.json');\n",
      'test/fixtures/expected.test.json': '{}\n',
      'test/fixtures/sample.test.jsx': 'export default 1;\n',
      'mod/test/fixtures/conf.json': '{}\n',
      'test/reads.test.mjs': "read('test/fixtures/gone.json');\nread('mod/test/fixtures/conf.json');\n",
      'test/jsx.test.mjs': "read('fixtures/sample.test.jsx');\n",
    },
  });
  git('push', '-q', 'origin', 'feat/x');
  assert.deepEqual(needlesOf('lib/check-runs.mjs'), ['check-runs.mjs', 'check-runs']);
  assert.deepEqual(needlesOf('lib/a.mjs'), ['a.mjs'], 'a stem too short to search');
  assert.deepEqual(needlesOf('lib/hosts/index.mjs'), ['hosts/index.mjs', 'hosts/index']);
  assert.deepEqual(needlesOf('docs/hooks.md'), ['docs/hooks.md']);
  assert.deepEqual(needlesOf('test/fixtures/frozen-clock.mjs'), ['frozen-clock.mjs', 'frozen-clock'], 'a helper in a test folder by its name');
  assert.deepEqual(needlesOf('test/fixtures/sample.test.jsx'), ['sample.test.jsx', 'sample.test']);
  writeFileSync(path.join(dir, 'lib/a.mjs'), 'export const a = 2;\n');
  writeFileSync(path.join(dir, 'test/c.test.mjs'), 'new\n');
  assert.deepEqual(touchedTests(dir, ['lib/a.mjs', 'test/c.test.mjs']), ['test/a.test.mjs', 'test/c.test.mjs'], 'a nested package\'s tests are its own runner\'s');
  assert.deepEqual(touchedTests(dir, ['lib/widget.ts']), ['test/widget.test.ts'], 'an import with no extension');
  assert.deepEqual(touchedTests(dir, ['pkg/sum.go']), ['pkg/sum_test.go'], 'Go tests beside the changed file');
  const goTest = readFileSync(path.join(dir, 'pkg/sum_test.go'), 'utf8');
  rmSync(path.join(dir, 'pkg/sum_test.go'));
  assert.deepEqual(touchedTests(dir, ['pkg/sum.go']), [], 'a Go test deleted in the working tree is not handed on');
  writeFileSync(path.join(dir, 'pkg/sum_test.go'), goTest);
  const nodeOnly = (files) => touchedTests(dir, files, undefined, { nodeOnly: true });
  assert.deepEqual(touchedTests(dir, ['lib/b.mjs']), ['test/b.test.mjs', 'test/fixtures/a.json', 'test/fixtures/notes.md'], 'a configured command decides what it runs');
  assert.deepEqual(touchedTests(dir, ['test/fixtures/a.json']), ['test/b.test.mjs', 'test/fixtures/a.json'], 'a configured command gets a changed fixture, and the tests that name it');
  assert.deepEqual(touchedTests(dir, ['test/fixtures/gone.json']), ['test/reads.test.mjs'], 'a removed fixture it cannot get selects the tests that name it');
  rmSync(path.join(dir, 'test/fixtures/a.json'));
  assert.deepEqual(touchedTests(dir, ['test/fixtures/a.json']), ['test/b.test.mjs'], 'a tracked fixture deleted in the working tree selects the tests that name it');
  mkdirSync(path.join(dir, 'test/fixtures/a.json'));
  assert.deepEqual(touchedTests(dir, ['test/fixtures/a.json']), ['test/b.test.mjs'], 'a tracked fixture replaced by a folder reads as removed');
  rmSync(path.join(dir, 'test/fixtures/a.json'), { recursive: true });
  writeFileSync(path.join(dir, 'test/fixtures/a.json'), '{"file": "lib/b.mjs"}\n');
  assert.deepEqual(touchedTests(dir, ['mod/test/fixtures/conf.json']), ['test/reads.test.mjs'], 'a nested package\'s fixture selects the root tests that name it');
  assert.deepEqual(nodeOnly(['test/fixtures/sample.test.jsx']), ['test/jsx.test.mjs'], 'a .jsx fixture named like a test selects the test that names it');
  assert.deepEqual(nodeOnly(['lib/b.mjs']), ['test/b.test.mjs'], 'a fixture or Markdown file is no test module');
  assert.deepEqual(nodeOnly(['test/fixtures/a.json']), ['test/b.test.mjs'], 'a changed fixture selects the tests that name it');
  assert.deepEqual(nodeOnly(['lib/widget.ts']), [], 'a .ts test needs a configured command');
  assert.deepEqual(nodeOnly(['test/math.mjs']), ['test/math.mjs'], 'any module in a test folder is a node test');
  assert.deepEqual(nodeOnly(['test/fixtures/notes.md']), ['test/b.test.mjs'], 'a fixture joined to its folder by name');
  assert.deepEqual(nodeOnly(['lib/a.mjs']), ['test/a.test.mjs'], 'a nested package\'s .tsx test stays out');
  assert.deepEqual(nodeOnly(['test/fixtures/frozen-clock.mjs']), ['test/clock.test.mjs', 'test/fixtures/frozen-clock.mjs'], 'a changed helper selects the tests that import it');
  assert.deepEqual(nodeOnly(['test/fixtures/expected.test.json']), ['test/clock.test.mjs'], 'a fixture named like a test selects the tests that read it');
  assert.deepEqual([nodeOnly(['pkg/sum.go']), nodeOnly(['pkg/sum_test.go'])], [[], []], 'Go tests are a configured command\'s');
  assert.equal(testCommand(dir, {}), 'npm test --');
  assert.equal(testCommand(dir, { changedCommand: 'node --test' }), 'node --test');
  const listed = spawnSync(process.execPath, [CLI, 'test', 'changed', '--list'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.deepEqual([listed.status, listed.stdout], [0, 'test/a.test.mjs\ntest/c.test.mjs\n'], listed.stderr);
});

// A branch pushed to its remote copy holds the whole change there: the merge base with the default branch is the base.
test('aidrian test changed on a branch whose remote copy is at HEAD lists the branch\'s changed tests', () => {
  const { dir, git } = repo({ files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'lib/a.mjs': 'export const a = 1;\n', 'test/a.test.mjs': "import '../lib/a.mjs';\n" } });
  git('push', '-q', 'origin', 'feat/x:main');
  writeFileSync(path.join(dir, 'lib/a.mjs'), 'export const a = 2;\n');
  git('commit', '-q', '-am', 'change a');
  git('push', '-q', 'origin', 'feat/x');
  assert.equal(changeBase(dir), git('rev-parse', 'refs/remotes/origin/main'));
  const listed = spawnSync(process.execPath, [CLI, 'test', 'changed', '--list'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.deepEqual([listed.status, listed.stdout], [0, 'test/a.test.mjs\n'], listed.stderr);
});

// jest reads a file argument as a regular expression and node as a glob: a Next.js segment such as `[org]` or
// `(group)` found no test, and the run exited 1 with nothing to credit.
test('aidrian test changed runs a test file whose path holds pattern characters, and its run is credited', () => {
  const file = 'app/[org]/(group)/[...slug]/page.test.mjs';
  const { dir, git } = repo({ files: { 'package.json': JSON.stringify({ scripts: { test: 'npm run test:unit', 'test:unit': 'node --test' } }) } });
  git('push', '-q', 'origin', 'feat/x');
  mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(dir, file), "import test from 'node:test';\ntest('runs', () => {});\n");
  const ran = spawnSync(process.execPath, [CLI, 'test', 'changed'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.ok(ran.stdout.includes("'app/[[]org[]]/(group)/[[]...slug[]]/page.test.mjs'"), ran.stdout);
  assert.match(ran.stdout, /[ℹ#] tests 1\n[ℹ#] suites 0\n[ℹ#] pass 1\n/u, 'node 22 prints TAP off a terminal, later ones the spec summary');
  const [row] = checkRows({ command: 'aidrian test changed', cwd: dir, output: ran.stdout, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }) });
  assert.deepEqual([row.command, row.status, row.pass], ['aidrian test changed', 'passed', 1]);
  // jest, by its name or at the end of a script chain, takes a backslash before each pattern character.
  const scripts = path.join(ROOT, `scripts-${made}`);
  mkdirSync(scripts);
  writeFileSync(path.join(scripts, 'package.json'), JSON.stringify({ scripts: { test: 'npm run test:unit', 'test:unit': 'node --no-sparkplug node_modules/jest/bin/jest.js', vt: 'vitest run' } }));
  assert.deepEqual(['npm test --', 'npx jest', 'pnpm run vt', 'yarn test', 'bun test', 'npm run missing'].map((command) => testRunner(scripts, command)),
    ['jest', 'jest', null, 'jest', null, null]);
  // The runner is the program the shell runs, not a word among its arguments, and `--runTestsByPath` reads exact paths.
  // A flag the package manager forwards reaches the script's own command.
  writeFileSync(path.join(scripts, 'package.json'), JSON.stringify({ scripts: { test: 'jest', unit: 'npm run inner --', inner: 'jest' } }));
  assert.deepEqual(['npm test -- --runTestsByPath', 'npm test', 'yarn test --runTestsByPath', 'npm run unit -- --runTestsByPath', 'npm test -- -- --runTestsByPath']
    .map((command) => testRunner(scripts, command)), [null, 'jest', null, null, 'jest']);
  writeFileSync(path.join(scripts, 'package.json'), JSON.stringify({ scripts: { test: 'jest --runTestsByPath' } }));
  assert.deepEqual(['vitest --project jest', "node --test --test-name-pattern='a;b'", 'jest --runTestsByPath', 'npm test --', 'npm test -- --runTestsByPath', 'FOO=1 rtk jest']
    .map((command) => testRunner(scripts, command)), [null, 'node', null, null, null, 'jest']);
  // Words are the shell's: an option inside a quoted value, or a node script's own arguments, name no runner mode.
  assert.deepEqual([
    "jest --testNamePattern='use --runTestsByPath here'", 'jest --runTestsByPath=true', 'jest --runTestsByPath=false', `jest ${'--verbose '.repeat(40)}--runTestsByPath`,
    'npx --yes jest', 'pnpm exec jest', 'node --import tsx node_modules/jest/bin/jest.js', 'node --inspect-port 9230 --test', 'node --test-reporter spec --test',
    'node scripts/run.mjs --test', 'node scripts/run.mjs node_modules/jest/bin/jest.js', 'jest -- --runTestsByPath', 'npx --cache /tmp/npm jest',
    'node -- ./node_modules/jest/bin/jest.js --runTestsByPath', 'node -- ./node_modules/jest/bin/jest.js', 'node node_modules/.bin/jest -- --runTestsByPath',
    'node --title ./fixtures/jest/bin/jest.js -- ./node_modules/jest/bin/jest.js --runTestsByPath',
  ].map((command) => testRunner(path.join(ROOT, 'none'), command)), ['jest', null, 'jest', null, 'jest', 'jest', 'jest', 'node', 'node', null, null, 'jest', 'jest', null, 'jest', 'jest', null]);
  const pattern = literalPattern(file, 'jest');
  assert.equal(pattern, 'app/\\[org\\]/\\(group\\)/\\[...slug\\]/page.test.mjs');
  assert.ok(new RegExp(pattern).test(file) && !new RegExp(file).test(file), 'the escaped path matches itself, as the raw one does not');
  assert.equal(literalPattern(file, null), file, 'another runner gets the path as it is');
});

test('aidrian test changed with nothing to run says no test passed, and its row supports no claim', () => {
  const { dir, git } = repo({ files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) } });
  git('push', '-q', 'origin', 'feat/x');
  const ran = spawnSync(process.execPath, [CLI, 'test', 'changed'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /no test file touches[^\n]*\nℹ tests 0\nℹ pass 0\nℹ fail 0\n$/u);
  const [row] = checkRows({ command: 'aidrian test changed', cwd: dir, output: ran.stdout, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }) });
  assert.deepEqual([row.status, row.pass], ['passed', 0]);
  assert.equal(unsupportedClaims(passClaims('`aidrian test changed` passed', { section: null }), [row], { tree: 't' }).length, 1);
});
