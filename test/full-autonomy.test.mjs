// Full autonomy's switch (lib/full-autonomy.mjs): the team's `autonomy.full.allow`, read from the forge on the default
// branch and the base, and this machine's `autonomy.full` in the main checkout's local file, which, unset, follows the
// team's `solo`. This release only reads it. No test starts a session or reads a real forge: each forge is a stand-in.
// checks-removed: the replayed patch cases went with the replay; any file-edit call aimed at the local file is refused,
// and test/config-guard.test.mjs holds that table.
// Temporary repositories are made with `git init` under mkdtemp and driven with `git -C`; no test sets GIT_DIR.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { commands } from '../plugins/aidrian/lib/check.mjs';
import { configFromText, DEFAULTS } from '../plugins/aidrian/lib/config.mjs';
import { machineSwitchWriteDenial } from '../plugins/aidrian/lib/config-guard.mjs';
import { fullAutonomyLines, residualConsent, resolveFullAutonomy } from '../plugins/aidrian/lib/full-autonomy.mjs';
import { branchPolicies } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { waiverGate } from '../plugins/aidrian/lib/review/waiver.mjs';
import { policyProblem } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { findProject, projectAt } from '../plugins/aidrian/lib/project.mjs';

const REPO = 'acme/notes';
const LOCAL = '.aidrian.local.json';
const ALLOW = { autonomy: { full: { allow: true } } };
// What the base branch commits: the team allows full autonomy and runs the project solo, so the local ref never refuses
// solo, and the forge alone decides each case below.
const COMMITTED = { version: 1, solo: true, ...ALLOW };
const ON = { autonomy: { full: { enabled: true } } };
const OFF = { autonomy: { full: { enabled: false } } };

// A repository of its own with an origin on GitHub, whose default branch, as origin's ref holds it, commits `committed`.
// `working` is written over it in the working copy, `local` is this machine's file, and `tracked` adds it to git.
function repo(t, { committed = COMMITTED, working = null, local = null, tracked = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-autonomy-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  const state = { state: { dir: path.join(root, 'state') } };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:Acme/Notes.git');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ ...committed, ...state }));
  git('add', '.aidrian/config.json');
  git('commit', '-q', '-m', 'config');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (working) writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ ...working, ...state }));
  if (local !== null) writeFileSync(path.join(dir, LOCAL), typeof local === 'string' ? local : JSON.stringify(local));
  if (tracked) git('add', '-f', LOCAL);
  return { dir, project: () => projectAt(dir) };
}

const encode = (value) => ({ type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(value)).toString('base64') });
const notFound = () => {
  throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
};

// The forge as GitHub answers for REPO alone: `branches` maps a branch to the config.json it commits, and the default
// branch is `main`. `files` maps a branch to more files it commits, each path to its text, such as a pointer file.
// `down` makes every call fail, as an unreachable forge does. Every call is counted.
function fakeForge(branches, { down = false, files = {} } = {}) {
  const calls = [];
  const fail = () => {
    throw Object.assign(new Error('gh: could not connect'), { stderr: 'error connecting to api.github.com' });
  };
  return {
    calls,
    repository: (name, given) => {
      calls.push(['repository', name, given?.host]);
      if (down) fail();
      if (name !== REPO) notFound();
      return { default_branch: 'main' };
    },
    contents: (name, file, ref) => {
      calls.push(['contents', name, file, ref]);
      if (down) fail();
      if (name !== REPO) notFound();
      const branch = ref.replace(/^refs\/heads\//u, '');
      if (Object.hasOwn(files[branch] ?? {}, file)) return { type: 'file', encoding: 'base64', content: Buffer.from(files[branch][file]).toString('base64') };
      if (file === '.aidrian/config.json' && Object.hasOwn(branches, branch)) return encode(branches[branch]);
      return notFound();
    },
  };
}

// The team's config on the forge's default branch, by whether it allows full autonomy and runs the project solo.
const team = ({ allow, solo }) => ({ main: { version: 1, ...(solo ? { solo: true } : {}), ...(allow ? ALLOW : {}) } });
const resolve = (project, forge, more = {}) => resolveFullAutonomy({ project, forge, repo: REPO, host: 'github.com', prefix: '', ...more });

test('autonomy.full.allow is a team boolean, false by default, that only config.json sets', (t) => {
  assert.deepEqual(DEFAULTS.autonomy, { full: { allow: false } });
  const errors = [];
  assert.equal(configFromText(JSON.stringify({ version: 1, autonomy: { full: { allow: 'yes' } } }), 'config.json', errors).autonomy.full.allow, false);
  assert.deepEqual(errors, ['config.json: "autonomy.full.allow" must be true or false']);
  // The machine's file reads its own shape: `allow` there is the team's key, unknown and ignored.
  const project = repo(t, { local: { autonomy: { full: { allow: true } } } }).project();
  assert.equal(project.localFullAutonomy, 'off');
  assert.ok(project.warnings.includes(`${LOCAL}: unknown key "autonomy.full.allow"`), project.warnings.join('\n'));
  assert.ok(project.errors.includes(`${LOCAL}: "autonomy.full" must be { "enabled": true } or { "enabled": false }`), project.errors.join('\n'));
});

test('the resolver\'s truth table: team off or on, by machine unset, on, or off, with and without solo', (t) => {
  const projects = { unset: repo(t).project(), on: repo(t, { local: ON }).project(), off: repo(t, { local: OFF }).project() };
  assert.deepEqual(Object.values(projects).map((each) => each.localFullAutonomy), ['unset', 'on', 'off']);
  const rows = [
    // [team allows, team solo, machine, on, reason]
    [false, false, 'unset', false, 'team'],
    [false, true, 'unset', false, 'team'],
    [false, false, 'on', false, 'team'],
    [false, true, 'on', false, 'team'],
    [false, false, 'off', false, 'local'],
    [false, true, 'off', false, 'local'],
    [true, false, 'unset', false, 'local'],
    [true, true, 'unset', true, null],
    [true, false, 'on', true, null],
    [true, true, 'on', true, null],
    [true, false, 'off', false, 'local'],
    [true, true, 'off', false, 'local'],
  ];
  for (const [allow, solo, machine, on, reason] of rows) {
    const forge = fakeForge(team({ allow, solo }));
    const got = resolve(projects[machine], forge);
    const name = `allow ${allow}, solo ${solo}, machine ${machine}`;
    assert.deepEqual([got.on, got.reason], [on, reason], `${name}: ${got.why}`);
    if (machine === 'off') assert.deepEqual(forge.calls, [], `${name}: a machine that turned it off reads no forge`);
  }
  assert.match(resolve(projects.on, fakeForge(team({ allow: true }))).why, /^the team allows it \(autonomy\.full\.allow on main\), and this machine's autonomy\.full is on in \.aidrian\.local\.json$/u);
  assert.match(resolve(projects.unset, fakeForge(team({ allow: true, solo: true }))).why, /leaves autonomy\.full unset, and the team runs the project solo$/u);
  assert.match(resolve(projects.on, fakeForge(team({}))).why, /^the team does not allow it \(autonomy\.full\.allow on main\)$/u);
  assert.match(resolve(projects.off, fakeForge(team({ allow: true }))).why, /^this machine has not opted in \(autonomy\.full in \.aidrian\.local\.json\)$/u);
});

test('a pull request\'s base must allow it too, besides the default branch', (t) => {
  const project = repo(t, { local: ON }).project();
  const both = { main: { version: 1, ...ALLOW }, release: { version: 1, ...ALLOW } };
  assert.equal(resolve(project, fakeForge(both), { base: 'release' }).on, true);
  const refused = resolve(project, fakeForge({ ...both, release: { version: 1 } }), { base: 'release' });
  assert.deepEqual([refused.on, refused.reason, refused.why], [false, 'team', 'the team does not allow it (autonomy.full.allow on release)']);
  assert.equal(resolve(project, fakeForge({ ...both, main: { version: 1 } }), { base: 'release' }).reason, 'team', 'the default branch must allow it');
  // Review round 4 (R1-3): a config.json that does not parse reads as the defaults, whose autonomy.full.allow is unset.
  // That is a failed read, never the team's refusal, and it still keeps full autonomy off.
  for (const branch of ['main', 'release']) {
    const got = resolve(project, fakeForge(both, { files: { [branch]: { '.aidrian/config.json': '{ not json' } } }), { base: 'release' });
    assert.deepEqual([got.on, got.reason], [false, 'unread'], `${branch}: ${got.why}`);
    assert.match(got.why, new RegExp(`^the team's autonomy\\.full could not be read \\(".aidrian/config\\.json" on acme/notes ${branch} does not parse`, 'u'), branch);
    assert.doesNotMatch(got.why, /does not allow/u, branch);
  }
});

// Review round 4 (R1-3): a config.json that does not parse says nothing the team allows or refuses.
test('aidrian check names a config.json that does not parse, and never says the team does not allow the switch on', (t) => {
  // process-proof: aidrian check reads the checkout's git state and its config.json from disk, so the broken file needs a real checkout.
  const r = repo(t, { local: ON });
  writeFileSync(path.join(r.dir, '.gitignore'), `${LOCAL}\n.worktrees/\n`);
  writeFileSync(path.join(r.dir, '.aidrian/config.json'), '{ not json');
  const printed = [];
  t.mock.method(console, 'error', (text) => printed.push(String(text)));
  t.mock.method(console, 'log', () => {});
  let code;
  try {
    code = commands.check.run(['--project', r.dir]);
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(code, 1, printed.join('\n'));
  assert.doesNotMatch(printed.join('\n'), /the team does not allow it/u);
});

test('a tracked or broken local file reads the switch off, whatever it says, and solo does not turn it on', (t) => {
  const forge = () => fakeForge(team({ allow: true, solo: true }));
  for (const [name, options] of [
    ['a tracked file that turns it on', { local: ON, tracked: true }],
    ['a tracked file that sets nothing', { local: {}, tracked: true }],
    ['a file with a bad value elsewhere', { local: { ...ON, reviewApprovals: 'maybe' } }],
    ['a bad autonomy value', { local: { autonomy: { full: 'on' } } }],
    ['a file that is no JSON', { local: '{ not json' }],
  ]) {
    const got = resolve(repo(t, options).project(), forge());
    assert.deepEqual([got.on, got.reason], [false, 'local'], name);
  }
});

test('a failed forge read turns it off as unread, and a working copy that alone allows it turns nothing on', (t) => {
  const r = repo(t, { local: ON });
  for (const [name, forge] of [['the forge is unreachable', fakeForge({}, { down: true })], ['another repository', fakeForge(team({ allow: true }))]]) {
    const got = name === 'another repository' ? resolveFullAutonomy({ project: r.project(), forge, repo: 'other/repo', host: 'github.com', prefix: '' }) : resolve(r.project(), forge);
    assert.deepEqual([got.on, got.reason], [false, 'unread'], name);
    assert.match(got.why, /^the team's autonomy\.full could not be read \(/u, name);
  }
  assert.deepEqual(resolve(r.project(), fakeForge(team({ allow: true })), { prefix: null }).reason, 'unread', 'no project folder');
  // The working copy and the local ref allow it, the forge does not: the forge decides.
  const working = repo(t, { committed: { version: 1 }, working: COMMITTED, local: ON });
  assert.equal(resolve(working.project(), fakeForge(team({}))).reason, 'team');
  // With no repository given, it reads origin's, and a checkout whose origin names no forge repository is unread.
  assert.equal(resolveFullAutonomy({ project: r.project(), forge: fakeForge(team({ allow: true })) }).on, true);
  execFileSync('git', ['-C', r.dir, 'remote', 'set-url', 'origin', '/srv/git/notes']);
  assert.equal(resolveFullAutonomy({ project: r.project(), forge: fakeForge(team({ allow: true })) }).reason, 'unread');
});

test('a pointer file that does not parse or names no usable folder, on either branch, turns it off as unread', (t) => {
  const project = repo(t, { local: ON }).project();
  // The default folder's config.json allows it on both branches: only the pointer beside it differs.
  const both = { main: { version: 1, ...ALLOW }, release: { version: 1, ...ALLOW } };
  assert.equal(resolve(project, fakeForge(both), { base: 'release' }).on, true, 'no pointer reads the default folder');
  for (const [name, text, why] of [
    ['invalid JSON', '{ "dir": ', /^\.aidrian\.json: invalid JSON \(/u],
    ['a folder outside the project', JSON.stringify({ dir: '../elsewhere' }), /^\.aidrian\.json: "dir" must be a relative folder inside the project/u],
    ['no folder', JSON.stringify({}), /^\.aidrian\.json: "dir" must be a relative folder inside the project/u],
    ['a folder with no config.json', JSON.stringify({ dir: 'team' }), /^\.aidrian\.json: it names team, which holds no config\.json/u],
    ['an unknown key', JSON.stringify({ dir: '.aidrian', dri: 'team' }), /^\.aidrian\.json: unknown key "dri"$/u],
  ]) {
    for (const branch of ['main', 'release']) {
      const forge = fakeForge(both, { files: { [branch]: { '.aidrian.json': text } } });
      const got = resolve(project, forge, { base: 'release' });
      assert.deepEqual([got.on, got.reason], [false, 'unread'], `${name} on ${branch}: ${got.why}`);
      const said = got.why.match(/^the team's autonomy\.full could not be read \((.*), on (\w+)\)$/u);
      assert.ok(said, got.why);
      assert.match(said[1], why, `${name} on ${branch}`);
      assert.equal(said[2], branch, `${name}: it names the branch`);
    }
  }
  // A pointer that names a folder holding a config.json is read as it says.
  const named = { main: { 'team/config.json': JSON.stringify({ version: 1, ...ALLOW }), '.aidrian.json': JSON.stringify({ dir: 'team' }) } };
  assert.equal(resolve(project, fakeForge({}, { files: named })).on, true, 'a valid pointer');
  assert.equal(resolve(project, fakeForge({ main: { version: 1 } }, { files: named })).on, true, 'the folder it names, never the default one');
});

test('a caller\'s read serves it with no forge read, and a read with no kept texts is unread', (t) => {
  const project = repo(t, { local: ON }).project();
  const forge = fakeForge(team({ allow: true }));
  const policies = branchPolicies(forge, { repo: REPO, host: 'github.com', base: null }, '');
  const before = forge.calls.length;
  const lines = fullAutonomyLines({ project, policies, forge: fakeForge({}, { down: true }) });
  assert.match(lines[0] ?? '', /^note full-autonomy: full autonomy is on: /u);
  assert.equal(forge.calls.length, before, 'no read more');
  assert.equal(resolveFullAutonomy({ project, policies: { ...policies, texts: undefined } }).reason, 'unread');
  // The pointer is held to the strict rules on the caller's read too.
  const broken = branchPolicies(fakeForge(team({ allow: true }), { files: { main: { '.aidrian.json': '{' } } }), { repo: REPO, host: 'github.com', base: null }, '');
  assert.equal(broken.policy.autonomy.full.allow, true, 'the permissive read falls back to the default folder');
  assert.equal(resolveFullAutonomy({ project, policies: broken }).reason, 'unread');
});

test('an unset machine follows solo only when the default branch\'s local ref commits it too', (t) => {
  const project = repo(t, { committed: { version: 1, ...ALLOW } }).project();
  const got = resolve(project, fakeForge(team({ allow: true, solo: true })));
  assert.deepEqual([got.on, got.reason], [false, 'local']);
});

test('the preflight line says full autonomy is on and which floor reads it, and is absent while off', (t) => {
  const project = repo(t, { local: ON }).project();
  const lines = fullAutonomyLines({ project, forge: fakeForge(team({ allow: true })), repo: REPO, host: 'github.com', prefix: '' });
  assert.deepEqual(lines, ['note full-autonomy: full autonomy is on: the team allows it (autonomy.full.allow on main), and this machine\'s autonomy.full is on in .aidrian.local.json; a recorded check can stand in for the Human on open findings at the round cap (aidrian pr file-findings), and on accepted residuals and security findings once a fresh judge accepts them too (aidrian pr file-residuals), each medium or lower and within the limits docs/config.md#full-autonomy sets, and a decision domain\'s pause stops no decision, and with session.handoff.mode "auto" a background continuation may start a project run; every other floor that waits on the Human still does']);
  assert.deepEqual(fullAutonomyLines({ project, forge: fakeForge(team({})), repo: REPO, host: 'github.com', prefix: '' }), []);
});

test('a subagent may not set the full autonomy switch in the local file, nor write it at all; the main session may', (t) => {
  const r = repo(t, { local: { names: { human: 'x' }, ...OFF } });
  const project = findProject(r.dir);
  const config = { names: { human: 'the owner' } };
  const subagent = (tool, toolInput) => ({ tool_name: tool, tool_input: toolInput, agent_type: 'aidrian:explorer', agent_id: 'a5f0c1', cwd: r.dir });
  const on = JSON.stringify(ON);
  const patch = (...lines) => `*** Begin Patch\n*** Update File: ${LOCAL}\n@@\n${lines.join('\n')}\n*** End Patch\n`;
  for (const [tool, toolInput] of [
    ['Write', { file_path: LOCAL, content: on }],
    ['Edit', { file_path: LOCAL, old_string: '"enabled":false', new_string: '"enabled":true' }],
    ['Bash', { command: `echo '${on}' > ${LOCAL}` }],
  ]) {
    const denied = machineSwitchWriteDenial(subagent(tool, toolInput), project, config);
    assert.ok(denied, `${tool}: ${JSON.stringify(toolInput)}`);
    if (tool !== 'Bash') assert.match(denied.reason, /removes \.aidrian\.local\.json, or may, which holds the machine's switches, and only the main session may change the machine's switches/u);
    else assert.match(denied.reason, /sets autonomy\.full in \.aidrian\.local\.json, and only the main session may let a recorded agent verdict or a filed issue stand in for the Human/u);
  }
  assert.match(machineSwitchWriteDenial(subagent('apply_patch', { command: patch('-  "autonomy": { "full": { "enabled": false } }', '+  "autonomy": { "full": { "enabled": true } }') }), project, config)?.reason ?? '', /removes \.aidrian\.local\.json, or may, which holds the machine's switches, and only the main session may change the machine's switches/u, 'a patch');
  assert.equal(machineSwitchWriteDenial(subagent('Edit', { file_path: LOCAL, old_string: '"human":"x"', new_string: '"human":"y"' }), project, config)?.match, `changes ${LOCAL}`, 'another key is refused too');
  const { agent_id: _id, agent_type: _type, ...main } = subagent('Write', { file_path: LOCAL, content: on });
  assert.equal(machineSwitchWriteDenial(main, project, config), null, 'the main session may');
});

test('aidrian check warns, and still passes, when the machine switch is on and the team does not allow it', (t) => {
  const check = (r) => {
    writeFileSync(path.join(r.dir, '.gitignore'), `${LOCAL}\n.worktrees/\n`);
    const printed = [];
    t.mock.method(console, 'error', (text) => printed.push(String(text)));
    t.mock.method(console, 'log', () => {});
    try {
      return { code: commands.check.run(['--project', r.dir]), printed: printed.join('\n') };
    } finally {
      t.mock.restoreAll();
    }
  };
  const warning = /^warning: full autonomy is on locally but the team does not allow it$/mu;
  const off = check(repo(t, { committed: { version: 1 }, local: ON }));
  assert.equal(off.code, 0, off.printed);
  assert.match(off.printed, warning);
  const allowed = check(repo(t, { committed: { version: 1, ...ALLOW }, local: ON }));
  assert.doesNotMatch(allowed.printed, warning);
});

// The consent the residual and security stand-ins rest on (residualConsent, docs/config.md#the-consent-of-the-residual-and-security-floors):
// with full autonomy off, the team's github.autoMerge.allow committed true on the default branch and the base. Each way
// it closes has its own row, so an edit that drops one check fails here (security review of PR 1522).
test('the residual consent holds only on auto-merge allowed on both branches, read strictly, and closes on every other read', () => {
  const MERGE = { version: 1, github: { autoMerge: { allow: true } } };
  const off = { on: false, reason: 'local', why: 'this machine has not opted in' };
  const read = (branches, files = {}) => branchPolicies(fakeForge(branches, { files }), { repo: REPO, host: 'github.com', base: 'release' }, '');
  const consent = (policies, autonomy = off) => residualConsent({ autonomy, policies, base: 'release' });
  const both = { main: MERGE, release: MERGE };
  assert.deepEqual(consent(read(both)), { on: true, by: 'auto-merge', why: 'the team allows auto-merge (github.autoMerge.allow on main and release), which stands in for full autonomy on this route' });
  assert.deepEqual(consent(read(both), { on: true, why: 'on' }), { on: true, by: 'autonomy', why: 'on' });
  const closed = (got, pattern, name) => {
    assert.deepEqual([got.on, got.by], [false, null], `${name}: ${got.why}`);
    assert.match(got.why, /^full autonomy is off \(this machine has not opted in\), and /u, name);
    assert.match(got.why, pattern, name);
  };
  // The base refusing while the default branch allows, and the other way round: each names the branch.
  closed(consent(read({ ...both, release: { version: 1 } })), /the team does not allow auto-merge \(github\.autoMerge\.allow on release\)$/u, 'the base refuses');
  closed(consent(read({ ...both, main: { version: 1 } })), /the team does not allow auto-merge \(github\.autoMerge\.allow on main\)$/u, 'the default branch refuses');
  // A pointer file that does not parse strictly, on either branch: a failed read, never the team's answer.
  for (const branch of ['main', 'release']) {
    closed(consent(read(both, { [branch]: { '.aidrian.json': '{ "dir": ' } })), new RegExp(`could not be read \\(\\.aidrian\\.json: invalid JSON .*, on ${branch}\\)$`, 'u'), `a broken pointer on ${branch}`);
    closed(consent(read(both, { [branch]: { '.aidrian.json': JSON.stringify({ dir: '.aidrian', dri: 'team' }) } })), /could not be read \(\.aidrian\.json: unknown key "dri"/u, `an unknown pointer key on ${branch}`);
    // A config.json that does not parse reads as the defaults: it names that read, never a team opt-out (review round 1).
    const broken = consent(read(both, { [branch]: { '.aidrian/config.json': '{ "version": 1, ' } }));
    closed(broken, new RegExp(`could not be read \\("\\.aidrian/config\\.json" on acme/notes ${branch} does not parse`, 'u'), `a malformed config.json on ${branch}`);
    assert.doesNotMatch(broken.why, /does not allow auto-merge/u, `a malformed config.json on ${branch}`);
  }
  // Policies never read, whole or in half, and reads whose texts were not kept.
  for (const [name, policies] of [['no policies', null], ['no base policy', { ...read(both), basePolicy: undefined }], ['no default policy', { ...read(both), policy: undefined }]]) {
    closed(consent(policies), /the team's github\.autoMerge\.allow was not read$/u, name);
  }
  closed(consent({ ...read(both), texts: undefined }), /could not be read \(the reads of the team's config were not kept\)$/u, 'no kept texts');
  // `allow` set to a truthy value other than true: the parser refuses it, and the consent refuses it even when a caller passes it on.
  closed(consent(read({ ...both, release: { version: 1, github: { autoMerge: { allow: 'yes' } } } })), /does not allow auto-merge \(github\.autoMerge\.allow on release\)$/u, 'allow "yes" on the base');
  for (const truthy of [1, 'true', {}, [true]]) {
    const policies = read(both);
    const given = { ...policies, basePolicy: { ...policies.basePolicy, github: { ...policies.basePolicy.github, autoMerge: { ...policies.basePolicy.github.autoMerge, allow: truthy } } } };
    closed(consent(given), /does not allow auto-merge \(github\.autoMerge\.allow on release\)$/u, `allow ${JSON.stringify(truthy)}`);
  }
});

// Review round 3 (R1-3), every copy of the failed-read line: a config.json that does not parse reads as the defaults, so
// the merge guard's policy check and the unattended waiver's gate name that read, never the team's refusal, and both refuse.
test('a config.json that does not parse is a failed read in the merge guard`s policy check and the waiver`s gate, and still refuses', () => {
  const MERGE = { version: 1, github: { autoMerge: { allow: true }, unattendedWaiver: { allow: true } } };
  const read = (files) => branchPolicies(fakeForge({ main: MERGE, release: MERGE }, { files }), { repo: REPO, host: 'github.com', base: 'release' }, '');
  const broken = read({ release: { '.aidrian/config.json': '{ "version": 1, ' } });
  const parse = /could not be read \("\.aidrian\/config\.json" on acme\/notes release does not parse/u;
  const guarded = policyProblem({ policies: broken, base: 'release' });
  assert.match(guarded, parse);
  assert.doesNotMatch(guarded, /does not allow/u);
  const project = { localUnattendedWaiver: 'on', switchFile: 'local.json', paths: { local: 'local.json' } };
  const gate = waiverGate({ project, repo: REPO, host: 'github.com', base: 'release', prefix: '', policies: broken });
  assert.deepEqual([gate.on, gate.reason], [false, 'unread']);
  assert.match(gate.why, /^the team's github\.unattendedWaiver could not be read \("\.aidrian\/config\.json" on acme\/notes release does not parse/u);
  // Parsed, the same keys still refuse as the team's answer.
  const refused = read({ release: { '.aidrian/config.json': JSON.stringify({ version: 1 }) } });
  assert.match(policyProblem({ policies: refused, base: 'release' }), /^the team does not allow auto-merge \(github\.autoMerge\.allow on release\)/u);
  assert.equal(waiverGate({ project, repo: REPO, host: 'github.com', base: 'release', prefix: '', policies: refused }).reason, 'team');
});
