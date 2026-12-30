// `aidrian session snapshot` across a handoff (lib/session-links.mjs): the pull requests and the tickets of the sessions a
// chain floor's `parent` leads back to, each file read once, and no row value in any process.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GATE_CONFIG } from '../plugins/aidrian/lib/git.mjs';
import { noteFrom, openStore, storeNames } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { findProject, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { originRepository } from '../plugins/aidrian/lib/session-links-writer.mjs';
import { PLANS } from '../plugins/aidrian/lib/session-plan-marks.mjs';
import { readRows } from '../plugins/aidrian/lib/session-rows.mjs';
import { snapshot } from '../plugins/aidrian/lib/session-snapshot.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

import { commandCall } from './command-call.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'plugins/aidrian/lib/cli.mjs');
const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX file modes`;
const ID = 'kid-1';
const PARENT = 'mom-1';
const GIT_CONFIG_NONE = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const REAL_GIT = POSIX ? spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim() : 'git';

const git = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_CONFIG_NONE, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

// A project on `branch` whose `upstream` remote names acme/notes on github.com (origin stays unset unless `remotes`
// names it, so the merged-heads read starts no forge call), with its own state root, a fake gh that logs each call,
// answers a list of merged pull requests with none, and anything else with what `answer` last set. Only tests that
// inspect git calls or inject failures wrap the real git, recording each call before it runs or fails.
function setup({ branch = 'main', remotes = { upstream: 'https://github.com/acme/notes.git' }, recordGit = false, failRemotes = false, failList = false } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-snapshot-links-')));
  const dir = path.join(base, 'project');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  git(dir, 'init', '-q', '-b', branch);
  for (const [name, url] of Object.entries(remotes)) git(dir, 'remote', 'add', name, url);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  const state = path.join(base, 'state');
  mkdirSync(state, { mode: 0o700 });
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  const ghLog = path.join(base, 'gh.log');
  const gitLog = path.join(base, 'git.log');
  const answerFile = path.join(base, 'answer.json');
  const record = (log) => `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env, input }) + '\\n');\n`;
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nconst fs = require('node:fs');\nconst input = process.argv.includes('--input') ? fs.readFileSync(0, 'utf8') : null;\n${record(ghLog)}` +
    `const { text } = process.argv.includes('list') ? { text: '[]' } : JSON.parse(fs.readFileSync(${JSON.stringify(answerFile)}, 'utf8'));\nprocess.stdout.write(text);\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  if (recordGit || failRemotes || failList) {
    const fail = (failRemotes ? `if (process.argv.includes('--get-regexp')) { process.exitCode = 128; return; }\n` : '')
      + (failList ? `if (process.argv.includes('--porcelain')) { process.exitCode = 128; return; }\n` : '');
    writeFileSync(path.join(bin, 'git'), `#!${process.execPath}\nconst input = null;\n${record(gitLog)}(() => {\n${fail}` +
      `const r = require('node:child_process').spawnSync(${JSON.stringify(REAL_GIT)}, process.argv.slice(2), { stdio: 'inherit' });\nprocess.exitCode = r.status ?? 1;\n})();\n`);
    chmodSync(path.join(bin, 'git'), 0o755);
  }
  const answer = (value) => writeFileSync(answerFile, JSON.stringify({ text: JSON.stringify(value) }));
  answer({ data: {} });
  // The command, and the doubles that log their environment, see only what the snapshot needs, never the runner's
  // own variables, such as a forge token.
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: base, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), ...GIT_CONFIG_NONE, XDG_STATE_HOME: state };
  const run = (args = []) => {
    const result = commandCall(['session', 'snapshot', ...args], { cwd: dir, env });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const projectState = commandCall(['state'], { cwd: dir, env }).stdout.trim();
  const store = openStore(projectState, { checkouts: [], maxChain: 3 });
  const folder = (id) => {
    const made = path.join(projectState, 'sessions', id);
    mkdirSync(made, { recursive: true, mode: 0o700 });
    return made;
  };
  const ledger = (id, rows) => writeFileSync(path.join(folder(id), 'prs.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''), { mode: 0o600 });
  const hop = (child, parent, at = Date.now()) => noteFrom(store, child, { slug: 'task', chain: 1, brief: path.join(store.handoffs, '2026-11-17-task.md'), route: 'clear', parent }, { now: at });
  const lines = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const ghCalls = () => lines(ghLog);
  // Each git call's own arguments: the plugin runs every one with the hardened settings first (lib/git.mjs GATE_CONFIG).
  const plain = (args) => (GATE_CONFIG.every((each, i) => args[i] === each) ? args.slice(GATE_CONFIG.length) : args);
  const gitCalls = () => {
    const calls = lines(gitLog);
    assert.ok(calls.length > 0, 'expected recorded git calls');
    return calls.map((call) => ({ ...call, args: plain(call.args) }));
  };
  const variables = () => ghCalls().filter((call) => call.input).map((call) => JSON.parse(call.input).variables);
  return { base, dir, state, env, run, answer, ledger, hop, folder, projectState, store, ghCalls, gitCalls, variables };
}
// The remotes of a project whose origin is the repository the rows record, so a branch's `#N` names its issue.
const ORIGIN = { origin: 'https://github.com/acme/notes.git' };

// One ledger row, `minute` minutes past an hour that is past.
const row = (fields, minute = 0) => ({
  at: new Date(Date.UTC(2026, 10, 18, 8, minute)).toISOString(), agentId: null, kind: 'created', forge: 'github', host: 'github.com',
  path: 'acme/notes', number: null, branch: null, cwd: ROOT, ...fields,
});
const node = (number, fields = {}) => ({
  number, title: `Change ${number}`, url: `https://github.com/acme/notes/pull/${number}`, isDraft: false, state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: null,
  createdAt: '2026-11-18T07:00:00Z', headRefName: 'feat/x', headRepository: { name: 'notes', owner: { login: 'acme' } }, repository: { name: 'notes', owner: { login: 'acme' } },
  reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, ...fields,
});
// The forge's answer, one alias a ref, in the order the refs are sent: a number gives its node, a branch none.
const answerFor = (numbers, states = {}) => ({ data: Object.fromEntries(numbers.map((number, index) => [`r${index}`, { pullRequest: node(number, { state: states[number] ?? 'OPEN' }) }])) });
const sentNumbers = (vars) => Object.keys(vars).filter((key) => /^p\d+$/u.test(key)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((key) => vars[key]);

test('the parent`s created and pushed refs follow the session`s own, open ones shown with inherited true', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  env.ledger(ID, [1, 2, 3].map((number) => row({ number }, 30 + number)));
  env.ledger(PARENT, [
    row({ number: 4 }, 1), row({ number: 5 }, 2), row({ kind: 'pushed', number: 6 }, 3), row({ number: 7 }, 4),
    row({ number: 3 }, 5),
  ]);
  env.hop(ID, PARENT);
  env.answer(answerFor([3, 2, 1, 7, 6, 5, 4], { 2: 'MERGED', 5: 'MERGED', 4: 'CLOSED' }));
  const json = env.run(['--session', ID]);
  assert.deepEqual(sentNumbers(env.variables()[0]), [3, 2, 1, 7, 6, 5, 4], 'own first, newest first, then the parent`s; #3 once');
  assert.equal(env.variables().length, 1, 'one forge call');
  assert.deepEqual(json.prs.map(({ number, inherited, state }) => [number, inherited, state]), [[3, false, 'open'], [2, false, 'merged'], [1, false, 'open'], [7, true, 'open'], [6, true, 'open']],
    'an own merged one shows; an inherited merged or closed one does not, though it was sent');
  assert.deepEqual(json.errors, []);
  // process-proof: the other tests here call the command in process, so this one covers the command's own entry
  const program = spawnSync(process.execPath, [CLI, 'session', 'snapshot', '--session', ID], { cwd: env.dir, env: env.env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(program.status, 0, program.stderr);
  assert.deepEqual(JSON.parse(program.stdout).prs, json.prs);
});

test('a parent`s touched rows, and its rows on a repository the remotes do not name, are neither sent nor shown', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  env.ledger(ID, [row({ kind: 'touched', number: 1, path: 'outsider/x' }, 40)]);
  env.ledger(PARENT, [
    row({ kind: 'touched', number: 2 }, 1), row({ kind: 'touched', branch: 'fix/9-touched' }, 2),
    row({ number: 3, path: 'other/repo' }, 3), row({ kind: 'pushed', branch: 'feat/other', path: 'other/repo' }, 4),
  ]);
  env.hop(ID, PARENT);
  env.answer({ data: { r0: { pullRequest: node(1, { repository: { name: 'x', owner: { login: 'outsider' } }, url: 'https://github.com/outsider/x/pull/1' }) } } });
  const json = env.run(['--session', ID]);
  assert.deepEqual(env.variables().map((vars) => sentNumbers(vars)), [[1]], 'the session`s own touched ref on another repository alone');
  assert.deepEqual(json.prs.map(({ number, inherited }) => [number, inherited]), [[1, false]]);
  assert.deepEqual(json.tickets, [], 'a parent`s touched branch gives no ticket');
});

test('25 own refs leave the parent`s file unread; 20 own and 10 of the parent send the 20 and its 5 newest', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  env.ledger(ID, Array.from({ length: 25 }, (_, index) => row({ number: index + 1 }, index)));
  env.folder(PARENT);
  spawnSync('mkfifo', [path.join(env.projectState, 'sessions', PARENT, 'prs.jsonl')]);
  env.hop(ID, PARENT);
  env.answer(answerFor(Array.from({ length: 25 }, (_, index) => 25 - index)));
  const full = env.run(['--session', ID, '--ticket-prefixes', 'ABC']);
  assert.deepEqual([full.prs.length, full.errors], [25, []], 'a named pipe at the parent`s ledger fails nothing');
  const env2 = setup();
  env2.ledger(ID, Array.from({ length: 20 }, (_, index) => row({ number: index + 1 }, 30 + index)));
  env2.ledger(PARENT, Array.from({ length: 10 }, (_, index) => row({ number: 101 + index }, index)));
  env2.hop(ID, PARENT);
  env2.answer({ data: {} });
  env2.run(['--session', ID]);
  const sent = sentNumbers(env2.variables()[0]);
  assert.deepEqual(sent, [...Array.from({ length: 20 }, (_, index) => 20 - index), 110, 109, 108, 107, 106]);
});

test('a parent`s pushed row on gitlab.com, in a project whose remote names it, counts and shows unsupported and inherited', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: { upstream: 'https://gitlab.com/acme/notes.git' } });
  assert.equal(existsSync(path.join(env.base, 'bin', 'git')), false);
  env.ledger(ID, []);
  env.ledger(PARENT, [row({ kind: 'pushed', host: 'gitlab.com', branch: 'feat/x' }, 1)]);
  env.hop(ID, PARENT);
  const json = env.run(['--session', ID]);
  assert.equal(existsSync(path.join(env.base, 'git.log')), false);
  assert.deepEqual(json.prs.map(({ host, unsupported, inherited }) => [host, unsupported, inherited]), [['gitlab.com', true, true]]);
  assert.deepEqual(env.ghCalls(), []);
});

test('remotes that git cannot read hand nothing down, and fail no section', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ failRemotes: true });
  env.ledger(ID, [row({ number: 1 }, 40)]);
  env.ledger(PARENT, [row({ number: 2 }, 1), row({ kind: 'pushed', branch: 'fix/5-parent' }, 2)]);
  env.hop(ID, PARENT);
  env.answer(answerFor([1]));
  const json = env.run(['--session', ID]);
  assert.ok(env.gitCalls().some(({ args }) => args.includes('--get-regexp')));
  assert.deepEqual(sentNumbers(env.variables()[0]), [1]);
  assert.deepEqual([json.prs.map(({ number }) => number), json.tickets, json.errors], [[1], [], []]);
});

test('a row dated next year is dropped, own or inherited: not sent, not shown, and no ticket; 30 seconds ahead is kept', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString();
  env.ledger(ID, [row({ kind: 'pushed', branch: 'fix/1-future', at: nextYear })]);
  assert.deepEqual([env.run(['--session', ID]).prs, env.run(['--session', ID]).errors, env.run(['--session', ID]).tickets], [[], [], []]);
  env.ledger(ID, [row({ number: 2, at: nextYear }), row({ number: 3, at: new Date(Date.now() + 30_000).toISOString() })]);
  env.ledger(PARENT, [row({ number: 4, at: nextYear }), row({ kind: 'pushed', branch: 'fix/5-future', at: nextYear })]);
  env.hop(ID, PARENT, Date.now());
  env.answer(answerFor([3]));
  const json = env.run(['--session', ID]);
  assert.deepEqual(sentNumbers(env.variables().at(-1)), [3]);
  assert.deepEqual([json.prs.map(({ number }) => number), json.tickets], [[3], []]);
});

test('the tickets come from the current branch, then the session`s pushed rows, then the parent`s as cut', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN });
  env.ledger(ID, [row({ kind: 'pushed', branch: 'fix/42-login' }, 1)]);
  assert.deepEqual(env.run(['--session', ID]).tickets, [{ key: '#42', source: 'ledger' }]);
  env.ledger(ID, [row({ kind: 'pushed', branch: 'feat/abc-7-x' }, 1)]);
  assert.deepEqual(env.run(['--session', ID, '--ticket-prefixes', 'ABC']).tickets, [{ key: 'ABC-7', source: 'ledger' }]);
  assert.deepEqual(env.run([]).tickets, [], 'without --session no ledger is read');
  assert.equal(env.run([]).errors.includes('tickets'), false);
  env.ledger(ID, []);
  env.ledger(PARENT, [row({ kind: 'pushed', branch: 'fix/5-parent' }, 1)]);
  env.hop(ID, PARENT);
  assert.deepEqual(env.run(['--session', ID]).tickets, [{ key: '#5', source: 'ledger' }]);
  const keyed = setup({ branch: 'fix/9-here', remotes: ORIGIN });
  keyed.ledger(ID, [row({ kind: 'pushed', branch: 'fix/42-login' }, 1)]);
  assert.deepEqual(keyed.run(['--session', ID]).tickets, [{ key: '#9', source: 'branch' }, { key: '#42', source: 'ledger' }]);
});

test('an own key and a parent`s key both show, the own first; the tickets read origin from the remotes` one config read', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN, recordGit: true });
  env.ledger(ID, [row({ kind: 'pushed', branch: 'fix/42-own' }, 1), row({ kind: 'touched', branch: 'fix/43-own', path: 'other/repo' }, 3)]);
  env.ledger(PARENT, [row({ kind: 'pushed', branch: 'fix/5-parent' }, 2)]);
  env.hop(ID, PARENT);
  const json = env.run(['--session', ID]);
  assert.deepEqual([json.tickets, json.errors], [[{ key: '#42', source: 'ledger' }, { key: '#5', source: 'ledger' }], []], 'a branch of another repository gives no #N');
  const own = env.gitCalls().filter(({ cwd }) => cwd === env.dir).map(({ args }) => args.join(' '));
  assert.equal(own.filter((args) => args === 'remote get-url origin').length, 1, 'the worktrees section`s read, once');
  assert.equal(own.filter((args) => args.startsWith('config --get-regexp')).length, 1, 'the remotes and the tickets` origin, one read');
});

test('a rewritten origin: the tickets compare with origin as the links writer recorded it, so a worktree row`s #12 shows', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: { origin: 'gh:acme/notes' } });
  git(env.dir, 'config', 'url.https://github.com/.insteadOf', 'gh:');
  const listed = withWorktree(env, 'feat/12-x');
  const origin = originRepository(env.dir);
  links(env, ID, [linkRow({ branch: 'feat/12-x', cwd: listed, host: origin.host, path: origin.path }, 1)]);
  env.ledger(ID, []);
  const json = env.run(['--session', ID]);
  assert.deepEqual([json.tickets, json.errors], [[{ key: '#12', source: 'ledger' }], []]);
});

test('a fetch mirror rewriting origin keeps a pushed row`s #7 and a same-repository pull request`s closing #5', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN });
  git(env.dir, 'config', 'url.https://mirror.example.com/github/.insteadOf', 'https://github.com/');
  env.ledger(ID, [row({ kind: 'pushed', number: 3, branch: 'fix/7-y' }, 1)]);
  env.answer({ data: { r0: { pullRequest: node(3, { closingIssuesReferences: { nodes: [{ number: 5, repository: { name: 'notes', owner: { login: 'acme' } } }] } }) } } });
  const json = env.run(['--session', ID]);
  assert.deepEqual(json.prs.map(({ number }) => number), [3]);
  assert.deepEqual([json.tickets, json.errors], [[{ key: '#7', source: 'ledger' }, { key: '#5', source: 'pr' }], []]);
});

test('no row value reaches a process`s argv, environment, or folder; the forge gets the selected refs on stdin, as GraphQL variables', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ recordGit: true });
  const madeUp = path.join(env.base, 'made', 'up');
  const branch = 'fix/7--upload-pack=evil';
  env.ledger(ID, [row({ kind: 'pushed', branch, cwd: madeUp }, 1)]);
  env.ledger(PARENT, [row({ kind: 'pushed', branch: 'feat/parent-branch', cwd: madeUp }, 2)]);
  env.hop(ID, PARENT);
  env.run(['--session', ID]);
  const calls = [...env.gitCalls(), ...env.ghCalls()];
  assert.ok(calls.length > 0);
  for (const call of calls) {
    const seen = JSON.stringify([call.args, call.env]);
    for (const value of [branch, 'feat/parent-branch', madeUp, PARENT]) assert.ok(!seen.includes(value), `${value} in ${call.args.join(' ')}`);
    assert.ok(!call.cwd.startsWith(madeUp));
  }
  assert.equal(existsSync(madeUp), false);
  assert.ok(env.ghCalls().every(({ input }) => input === null || Object.keys(JSON.parse(input)).sort().join() === 'query,variables'), 'stdin holds the query and its variables alone');
  assert.ok(env.variables().some((vars) => Object.values(vars).includes(branch)), 'the selected branch reaches the forge as a variable');
  const own = env.gitCalls().filter(({ args }) => ['--get-regexp', 'symbolic-ref'].some((word) => args.includes(word)));
  for (const { cwd } of own) assert.equal(cwd, env.dir, 'in the process`s own folder');
  assert.deepEqual(own.filter(({ args }) => args.includes('--get-regexp')).map(({ args }) => args), [['config', '--get-regexp', '^(remote\\..*\\.(url|pushurl)|branch\\..*\\.merge)$']], 'the remotes, once, with constant arguments');
  assert.ok(own.some(({ args }) => args.join(' ') === 'symbolic-ref --quiet --short HEAD'));
  assert.ok(own.some(({ args }) => args[0] === 'config' && args[1] === '--get-regexp'));
  const alone = setup({ recordGit: true });
  alone.ledger(ID, [row({ number: 1 }, 1)]);
  alone.answer(answerFor([1]));
  alone.run(['--session', ID]);
  assert.equal(alone.gitCalls().some(({ args }) => args.includes('--get-regexp')), false, 'a session with no floor reads no remotes');
});

// The snapshot run in this process, with the state root of `env`, and counters on the readers it shares.
function inProcess(env, options) {
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = env.state;
  try {
    assert.equal(stateDir(findProject(env.dir)), env.projectState);
    return snapshot({ cwd: env.dir, session: ID, ...options });
  } finally {
    process.env.XDG_STATE_HOME = saved;
  }
}

test('one snapshot lists the store once, reads each ledger once, and lists the sessions folder only for a short floor', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const transcript = path.join(env.base, 'session.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: 'hi' } })}\n`);
  env.ledger(ID, [row({ number: 1 }, 40)]);
  for (const [child, parent] of [[ID, 'a-1'], ['a-1', 'b-1'], ['b-1', 'c-1']]) {
    env.hop(child, parent);
    env.ledger(parent, [row({ number: parent.charCodeAt(0) }, 1)]);
  }
  const counts = { store: 0, names: 0, reads: new Map() };
  const io = {
    storeNames: (store) => (counts.store += 1, storeNames(store)),
    sessionNames: () => (counts.names += 1, []),
    readRows: (folder, name, options) => {
      const key = `${path.basename(folder)}/${name}`;
      counts.reads.set(key, (counts.reads.get(key) ?? 0) + 1);
      return readRows(folder, name, options);
    },
  };
  const snap = inProcess(env, { transcript, io, ticketPrefixes: '' });
  assert.equal(snap.handoff.chain, 1, 'the handoff section read the floor');
  assert.equal(counts.store, 1, 'the store is listed once, its handoff section included');
  assert.equal(counts.names, 0, 'every floor under a full id: the sessions folder is not listed');
  assert.deepEqual([...counts.reads.values()].every((count) => count === 1), true, JSON.stringify([...counts.reads]));
  assert.deepEqual([...counts.reads.keys()].sort(), ['a-1', 'b-1', 'c-1', ID].flatMap((id) => [`${id}/links.jsonl`, `${id}/prs.jsonl`]).sort(), 'each ledger and each links file, once');
  const short = setup();
  short.ledger(ID, []);
  noteFrom(short.store, 'kid-', { slug: 'task', chain: 1, brief: path.join(short.store.handoffs, '2026-11-17-task.md'), route: 'clear', parent: PARENT });
  short.ledger(PARENT, [row({ number: 8 }, 1)]);
  const listed = { names: 0 };
  inProcess(short, { io: { sessionNames: () => (listed.names += 1, []) } });
  assert.equal(listed.names, 1, 'a floor under a short id: listed once');
});

// The links section. A worktree of `branch` made with the real git, and its path as git lists it.
function withWorktree(env, branch) {
  const tree = path.join(env.base, branch.replace(/\W/gu, '-'));
  git(env.dir, 'worktree', 'add', '-q', '-b', branch, tree);
  return git(env.dir, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9)).find((each) => each.endsWith(path.basename(tree)));
}
const linkRow = (fields, minute = 0) => ({ at: new Date(Date.UTC(2026, 10, 18, 8, minute)).toISOString(), kind: 'worktree', host: 'github.com', path: 'acme/notes', branch: 'feat/x', cwd: ROOT, ...fields });
const links = (env, id, rows) => writeFileSync(path.join(env.folder(id), 'links.jsonl'), rows.map((each) => `${JSON.stringify(each)}\n`).join(''), { mode: 0o600 });

test('links shows the session`s worktree as git lists it, own, then the parent`s inherited; the list is read once', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ recordGit: true });
  const listed = withWorktree(env, 'feat/own');
  links(env, ID, [linkRow({ branch: 'feat/own', cwd: listed }, 1)]);
  const lists = (args) => {
    const from = env.gitCalls().length;
    const out = env.run(args);
    // The sections' list, as listWorktrees runs it in the main checkout; project discovery's own runs without `-C`.
    return { out, count: env.gitCalls().slice(from).filter(({ args }) => args[0] === '-C' && args.slice(2).join(' ') === 'worktree list --porcelain').length };
  };
  assert.equal(lists(['--session', 'fresh-0']).count, 1, 'the worktrees section lists once');
  const { out: json, count } = lists(['--session', ID]);
  assert.deepEqual([json.links, json.errors], [{ branch: 'feat/own', worktree: listed, source: 'own' }, []]);
  assert.equal(count, 1, 'the links section reads no worktree list of its own: it shares the worktrees section`s');
  assert.deepEqual(json.worktrees.owned, 1);
  const child = 'kid-2';
  links(env, child, [linkRow({ branch: 'feat/gone', cwd: path.join(env.base, 'gone') }, 2)]);
  env.hop(child, ID);
  assert.deepEqual(env.run(['--session', child]).links, { branch: 'feat/own', worktree: listed, source: 'inherited' });
  assert.deepEqual(env.run(['--session', 'fresh-1']).links, null, 'no links.jsonl: null, and no error');
  assert.equal(env.run(['--session', 'fresh-1']).errors.includes('links'), false);
});

test('links is null with links in errors when the session`s links cannot be read, or the worktree list fails', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const started = Date.now();
  env.folder(ID);
  spawnSync('mkfifo', [path.join(env.projectState, 'sessions', ID, 'links.jsonl')]);
  const piped = env.run(['--session', ID]);
  assert.deepEqual([piped.links, piped.errors.includes('links')], [null, true]);
  writeFileSync(path.join(env.base, 'elsewhere.jsonl'), `${JSON.stringify(linkRow({}))}\n`, { mode: 0o600 });
  env.folder('linked-1');
  symlinkSync(path.join(env.base, 'elsewhere.jsonl'), path.join(env.projectState, 'sessions', 'linked-1', 'links.jsonl'));
  const linked = env.run(['--session', 'linked-1']);
  assert.deepEqual([linked.links, linked.errors.includes('links')], [null, true]);
  assert.ok(Date.now() - started < 20_000);
  assert.deepEqual([env.run([]).links, env.run([]).errors], [null, []], 'no --session: no links to read, and no error');
  assert.ok(env.run(['--session', '../x']).errors.includes('links'), 'an id that fails SESSION_ID');
  const failing = setup({ failList: true });
  links(failing, ID, [linkRow({}, 1)]);
  const json = failing.run(['--session', ID]);
  assert.ok(failing.gitCalls().some(({ args }) => args.includes('--porcelain')));
  assert.deepEqual([json.links, json.errors.includes('links')], [null, true]);
});

test('a links row names no process folder or argument, and a cwd that is a named pipe or an unreadable folder changes nothing', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ recordGit: true });
  const pipe = path.join(env.base, 'pipe');
  spawnSync('mkfifo', [pipe]);
  const locked = path.join(env.base, 'locked');
  mkdirSync(path.join(locked, 'inner'), { recursive: true });
  chmodSync(locked, 0o000);
  try {
    const madeUp = path.join(env.base, 'made', 'up');
    links(env, ID, [linkRow({ branch: 'feat/secret-branch', cwd: madeUp }, 1), linkRow({ branch: 'feat/pipe', cwd: pipe }, 2), linkRow({ branch: 'feat/locked', cwd: path.join(locked, 'inner') }, 3)]);
    const started = Date.now();
    const json = env.run(['--session', ID]);
    assert.ok(Date.now() - started < 10_000);
    assert.deepEqual([json.links, json.errors], [null, []]);
    for (const call of [...env.gitCalls(), ...env.ghCalls()]) {
      const seen = JSON.stringify([call.args, call.env]);
      for (const value of ['feat/secret-branch', madeUp, pipe, locked]) assert.ok(!seen.includes(value), `${value} in ${call.args.join(' ')}`);
      assert.ok(![madeUp, pipe, locked].some((folder) => call.cwd.startsWith(folder)));
    }
  } finally {
    chmodSync(locked, 0o700);
  }
});

test('a links branch and path holding ESC, U+202E, and U+200B come out without them, cut at 100 and 1024 code points', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const listed = withWorktree(env, 'feat/plain');
  // A row edited by hand to name the listed path is the reader's only way to a hostile path; the branch keeps its own checks.
  links(env, ID, [linkRow({ branch: `feat/${'b'.repeat(120)}`, cwd: listed }, 1)]);
  const json = env.run(['--session', ID]);
  assert.equal([...json.links.branch].length, 100);
  assert.equal(json.links.worktree, listed);
  for (const hidden of ['\u001b', '‮', '​']) assert.ok(!JSON.stringify(json.links).includes(hidden));
});

test('the git and gh doubles never see the runner`s own variables, such as a forge token', { skip: WITHOUT_POSIX }, (t) => {
  const sentinel = 'runner-secret-6f1d2c';
  const saved = process.env.GH_TOKEN;
  process.env.GH_TOKEN = sentinel;
  t.after(() => {
    if (saved === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = saved;
  });
  const env = setup({ recordGit: true });
  env.ledger(ID, [row({ number: 1 }, 1)]);
  env.answer(answerFor([1]));
  env.run(['--session', ID]);
  const calls = [...env.gitCalls(), ...env.ghCalls()];
  assert.ok(calls.length > 0 && env.ghCalls().length > 0);
  assert.ok(calls.every((call) => !JSON.stringify(call).includes(sentinel)), 'no logged call holds the runner`s token');
});

test('a malformed ledger row gives no ticket, the session`s own or an earlier session`s', { skip: WITHOUT_POSIX }, () => {
  // Each bad row names a key no good row does, so a key of one would show.
  const env = setup({ remotes: ORIGIN });
  const bad = [
    row({ kind: 'unknown', branch: 'fix/42-x' }, 5), row({ kind: 'pushed', branch: 'fix/43..bad' }, 6), row({ kind: 'pushed', branch: 'fix/44-x', cwd: 'relative' }, 7),
    row({ kind: 'pushed', branch: 'fix/45-x', host: 'Not A Host' }, 8), row({ kind: 'pushed', branch: 'fix/46-x', number: -1 }, 9),
    // Rows on github.com that its adapter's ref check refuses: a one-part repository path, and a number past GraphQL's Int.
    row({ kind: 'pushed', branch: 'fix/47-x', path: 'notes' }, 10), row({ kind: 'pushed', branch: 'fix/48-x', number: 2 ** 31 }, 11),
  ];
  env.ledger(ID, [row({ kind: 'pushed', branch: 'fix/1-good' }, 1), ...bad]);
  assert.deepEqual(env.run(['--session', ID]).tickets, [{ key: '#1', source: 'ledger' }], 'the well-formed row alone');
  env.ledger(ID, bad);
  env.ledger(PARENT, [row({ kind: 'pushed', branch: 'fix/2-parent' }, 1), ...bad]);
  env.hop(ID, PARENT);
  assert.deepEqual(env.run(['--session', ID]).tickets, [{ key: '#2', source: 'ledger' }], 'the parent`s well-formed row alone');
});

test('a branch pushed again more than a minute later is the newest for the tickets', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN });
  env.ledger(ID, [row({ kind: 'pushed', branch: 'fix/1-first' }, 1), row({ kind: 'pushed', branch: 'fix/2-second' }, 5), row({ kind: 'pushed', branch: 'fix/1-first' }, 10)]);
  assert.deepEqual(env.run(['--session', ID]).tickets, [{ key: '#1', source: 'ledger' }, { key: '#2', source: 'ledger' }]);
});

// The head commit a pull request node answers for, and the time a review record's round carries.
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const AT = '2026-11-18T10:05:00Z';

// A local plan of the worktree `worktree` on the branch `branch`, with one slice marked complete and one pending.
const planOf = (worktree, branch) => `---\nstatus: "ready"\nworkspace_decision:\n  mode: "worktree"\n  branch_name: ${JSON.stringify(branch)}\n`
  + `  worktree_path: ${JSON.stringify(worktree)}\n  rationale: "short"\n---\n\n# A plan\n\n`
  + ['complete', 'pending'].map((status, index) => `### Slice S${index + 1}\n\n\`\`\`yaml\nslice_id: "S${index + 1}"\nstatus: ${JSON.stringify(status)}\n\`\`\`\n`).join('\n');

test('the progress section resolves through the session`s own worktree rows without reading links.jsonl a second time', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const listed = withWorktree(env, 'feat/task');
  links(env, ID, [linkRow({ branch: 'feat/task', cwd: listed }, 1)]);
  env.ledger(ID, []);
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  // Both snapshots read the same rows: one resolves its plan through them, the other through the checkout it runs in.
  const reads = (file, text) => {
    writeFileSync(path.join(plans, 'task-plan.md'), text);
    const counted = new Map();
    const snap = inProcess(env, {
      io: {
        readRows: (folder, name, options) => {
          const key = `${path.basename(folder)}/${name}`;
          counted.set(key, (counted.get(key) ?? 0) + 1);
          return readRows(folder, name, options);
        },
      },
    });
    return { progress: snap.progress, links: snap.links, reads: counted.get(`${ID}/${file}`) ?? 0 };
  };
  const slices = { total: 2, complete: 1, inProgress: 0, blocked: 0, pending: 0, other: 0 };
  const through = reads('links.jsonl', planOf(listed, 'feat/task'));
  assert.deepEqual(through.progress, { plan: 'task-plan.md', phase: 'implementing', slices: { ...slices, pending: 1 } }, 'resolved through the worktree the rows name');
  assert.deepEqual(through.links, { branch: 'feat/task', worktree: listed, source: 'own' });
  const here = reads('links.jsonl', planOf(env.dir, 'main'));
  assert.deepEqual(here.progress, { plan: 'task-plan.md', phase: 'implementing', slices: { ...slices, pending: 1 } }, 'and resolved through the checkout the session runs in');
  assert.deepEqual([through.reads, here.reads], [1, 1], 'one read of the session`s links.jsonl either way: the sections share the one memoized reader');
});

// The marks come through the same memoized reader as links.jsonl: one read of each plans.jsonl a snapshot, the
// session's own and its parent's, however many sections or groups ask.
test('plans.jsonl is read once a snapshot through the shared reader, the session`s own and the parent`s it hands down', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  env.ledger(ID, []);
  env.hop(ID, PARENT);
  env.ledger(PARENT, []);
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(path.join(env.base, 'unlisted'), 'feat/task'));
  const marks = (id, plan, at) => writeFileSync(path.join(env.folder(id), PLANS), `${JSON.stringify({ at, kind: 'plan', plan })}\n`, { mode: 0o600 });
  marks(ID, 'other-plan.md', new Date().toISOString());
  marks(PARENT, 'task-plan.md', new Date(Date.now() - 60 * 60_000).toISOString());
  const counted = new Map();
  const snap = inProcess(env, {
    io: {
      readRows: (folder, name, options) => {
        const key = `${path.basename(folder)}/${name}`;
        counted.set(key, (counted.get(key) ?? 0) + 1);
        return readRows(folder, name, options);
      },
    },
  });
  assert.deepEqual(snap.progress, { plan: 'task-plan.md', phase: 'implementing', slices: { total: 2, complete: 1, inProgress: 0, blocked: 0, pending: 1, other: 0 } },
    'the parent`s mark, handed down');
  assert.deepEqual([counted.get(`${ID}/${PLANS}`), counted.get(`${PARENT}/${PLANS}`)], [1, 1], JSON.stringify([...counted]));
});

// A plan row names no repository, so a parent hands its marks down where git cannot read the remotes, which hand
// nothing else down (the case 'remotes that git cannot read hand nothing down').
test('remotes that git cannot read still hand a parent`s marks down, before its hop and not after', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ failRemotes: true });
  env.ledger(ID, []);
  const hopAt = Date.now() - 10 * 60_000;
  env.hop(ID, PARENT, hopAt);
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(path.join(env.base, 'unlisted'), 'feat/task'));
  const marks = (at) => writeFileSync(path.join(env.folder(PARENT), PLANS), `${JSON.stringify({ at: new Date(at).toISOString(), kind: 'plan', plan: 'task-plan.md' })}\n`, { mode: 0o600 });
  marks(hopAt - 60_000);
  const before = env.run(['--session', ID]);
  assert.deepEqual([before.progress?.plan, before.errors.includes('progress')], ['task-plan.md', false], 'marked before the hop');
  marks(hopAt + 60_000);
  assert.equal(env.run(['--session', ID]).progress, null, 'marked after the hop');
});

// What a person sees through the command: the review tie of a marked plan, and a plans.jsonl that is a named pipe.
test('review: a marked plan ties its review to the worktree its own path names; one naming no listed worktree ties none', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ branch: 'feat/x', remotes: ORIGIN });
  env.ledger(ID, [row({ kind: 'created', number: 7, cwd: env.dir }, 1)]);
  env.answer(answerFor([7]));
  const reviews = path.join(env.projectState, 'reviews');
  mkdirSync(reviews, { recursive: true, mode: 0o700 });
  const record = { version: 1, revision: 0, pr: 7, repo: 'acme/notes', rounds: [{ head: HEAD, at: AT, open: 3 }], passes: {}, signoffs: {}, overrides: [], failures: {},
    outcome: { status: 'fix_required', head: HEAD, at: AT }, pending: [] };
  writeFileSync(path.join(reviews, 'pr-7-review-acme--notes.json'), JSON.stringify(record), { mode: 0o600 });
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  const plan = path.join(plans, 'task-plan.md');
  // The branch_name lacks the `feat/` prefix, so group 1 refuses the plan; the mark resolves it.
  writeFileSync(plan, planOf(env.dir, 'x'));
  const read = () => {
    const json = env.run(['--session', ID]);
    return { plan: json.progress?.plan ?? null, tied: json.review?.tied ?? null, errors: json.errors };
  };
  assert.deepEqual(read(), { plan: null, tied: false, errors: [] }, 'unmarked: no plan, and no tie');
  const marks = path.join(env.folder(ID), PLANS);
  writeFileSync(marks, `${JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString(), kind: 'plan', plan: 'task-plan.md' })}\n`, { mode: 0o600 });
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: false, errors: [] }, 'marked, with a branch_name that is only a suffix of feat/x: the marked plan, and no tie');
  writeFileSync(plan, planOf(env.dir, 'feat/x'));
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: true, errors: [] }, 'marked: tied through the entry its own path names, on the very branch git lists');
  // The plan was written for feat/a, and its worktree has since switched to feat/x, the branch of pull request 7.
  writeFileSync(plan, planOf(env.dir, 'feat/a'));
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: false, errors: [] }, 'a worktree switched to another task`s branch: still the marked plan, and that task`s pull request ties none');
  writeFileSync(plan, planOf(path.join(env.base, 'unlisted'), 'feat/x'));
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: false, errors: [] }, 'a path no listed worktree spells: resolved, and tied to nothing');
  rmSync(marks);
  // process-proof: only a real named pipe shows the read refuses it without waiting
  spawnSync('mkfifo', [marks]);
  const piped = env.run(['--session', ID]);
  assert.deepEqual([piped.progress, piped.errors.includes('progress')], [null, true], 'an own plans.jsonl that cannot be read names progress');
});

// A suffix is no branch: a plan recorded on feat/task, in a worktree now on release/feat/task, is another task's.
test('review: a marked plan recorded on feat/task ties no review of a worktree on release/feat/task', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ branch: 'release/feat/task', remotes: ORIGIN });
  env.ledger(ID, [row({ kind: 'created', number: 7, cwd: env.dir }, 1)]);
  env.answer({ data: { r0: { pullRequest: node(7, { headRefName: 'release/feat/task' }) } } });
  const reviews = path.join(env.projectState, 'reviews');
  mkdirSync(reviews, { recursive: true, mode: 0o700 });
  const record = { version: 1, revision: 0, pr: 7, repo: 'acme/notes', rounds: [{ head: HEAD, at: AT, open: 3 }], passes: {}, signoffs: {}, overrides: [], failures: {},
    outcome: { status: 'fix_required', head: HEAD, at: AT }, pending: [] };
  writeFileSync(path.join(reviews, 'pr-7-review-acme--notes.json'), JSON.stringify(record), { mode: 0o600 });
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  const plan = path.join(plans, 'task-plan.md');
  writeFileSync(path.join(env.folder(ID), PLANS), `${JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString(), kind: 'plan', plan: 'task-plan.md' })}\n`, { mode: 0o600 });
  const read = () => {
    const json = env.run(['--session', ID]);
    return { plan: json.progress?.plan ?? null, tied: json.review?.tied ?? null, errors: json.errors };
  };
  writeFileSync(plan, planOf(env.dir, 'release/feat/task'));
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: true, errors: [] }, 'the same branch: tied');
  writeFileSync(plan, planOf(env.dir, 'feat/task'));
  assert.deepEqual(read(), { plan: 'task-plan.md', tied: false, errors: [] }, 'feat/task against release/feat/task: the marked plan, and no tie');
});

// A session folder that is refused is a read that failed, not a call with no session: once the checkout decides
// nothing, the marks it may hold could have named a plan, so the section says which read failed.
test('progress: a refused session folder names progress once the checkout decides nothing; no --session names nothing', { skip: WITHOUT_POSIX }, () => {
  const env = setup();
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(path.join(env.base, 'unlisted'), 'feat/task'));
  const elsewhere = path.join(env.base, 'elsewhere');
  mkdirSync(elsewhere, { mode: 0o700 });
  mkdirSync(path.join(env.projectState, 'sessions'), { recursive: true, mode: 0o700 });
  symlinkSync(elsewhere, path.join(env.projectState, 'sessions', ID));
  const refused = env.run(['--session', ID]);
  assert.deepEqual([refused.progress, refused.errors.includes('progress')], [null, true], 'a session folder that is a symlink: its marks could not be read');
  const none = env.run([]);
  assert.deepEqual([none.progress, none.errors.includes('progress')], [null, false], 'no session at all: no read failed');
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(env.dir, 'main'));
  const decided = env.run(['--session', ID]);
  assert.deepEqual([decided.progress?.plan, decided.errors.includes('progress')], ['task-plan.md', false], 'the checkout decided, so no mark could change the answer');
});

// The tie's other half is the repository the plan's checkout fetches from, and **one origin read answers for one
// checkout** (docs/handoff.md#the-tie). Git resolves origin per checkout — a worktree's own config, an `insteadOf`
// rewrite in it — so a main checkout that fetches from acme/notes and a worktree that fetches from acme/fork give one
// branch name two source repositories. An orchestrating session runs in the main checkout while its plan resolves to
// the worktree it created, so the repository the tie reads is that worktree's own, read in it: here it is acme/fork
// while the pull request is acme/notes, so the two share nothing, and the row keeps the plan's own fraction rather
// than another task's review numbers.
test('a plan resolved through a worktree that fetches from another repository ties its review to nothing', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN });
  const listed = withWorktree(env, 'feat/x');
  // process-proof: only the repository's real extension lets a linked worktree carry a config of its own, the layout under test
  git(env.dir, 'config', 'extensions.worktreeConfig', 'true');
  // process-proof: only a real per-worktree config makes git resolve origin differently in the two checkouts, which is this case's premise
  git(listed, 'config', '--worktree', `url.https://github.com/acme/fork.git.insteadOf`, ORIGIN.origin);
  // process-proof: git itself must say the worktree fetches from acme/fork, since no fixture decides what a rewrite resolves to
  assert.equal(git(listed, 'remote', 'get-url', 'origin'), 'https://github.com/acme/fork.git');
  // process-proof: and that the main checkout, the one folder this snapshot reads origin in, still fetches from acme/notes
  assert.equal(git(env.dir, 'remote', 'get-url', 'origin'), ORIGIN.origin);
  links(env, ID, [linkRow({ branch: 'feat/x', cwd: listed }, 1)]);
  env.ledger(ID, [row({ number: 7 }, 2)]);
  env.answer({ data: { r0: { pullRequest: node(7, { headRefOid: HEAD }) } } });
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  // Every slice marked complete, so the plan is at `in review`, the one phase whose row a review measure may replace.
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(listed, 'feat/x').replaceAll('status: "pending"', 'status: "complete"'));
  const reviews = path.join(env.projectState, 'reviews');
  mkdirSync(reviews, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(reviews, 'pr-7-review-acme--notes.json'), JSON.stringify({
    version: 1, revision: 0, pr: 7, repo: 'acme/notes', rounds: [{ head: HEAD, at: AT, open: 3 }], passes: {}, signoffs: {},
    overrides: [], failures: {}, outcome: { status: 'fix_required', head: HEAD, at: AT }, pending: [],
  }), { mode: 0o600 });
  const json = env.run(['--session', ID]);
  assert.deepEqual([json.progress.plan, json.progress.phase], ['task-plan.md', 'in review'], 'the orchestrating session resolves the plan of the worktree its own rows name');
  assert.deepEqual([json.review.pr, json.review.repo, json.review.stage, json.review.open], [7, 'acme/notes', 'open', 3],
    'and this machine`s record is read and reported, named by its own repository and number');
  // acme/fork is established by the one further read, in that checkout itself: the main checkout's own answer would
  // have tied this plan to a pull request of a repository its own checkout fetches nothing from.
  assert.equal(json.review.tied, false, 'a pull request of acme/notes is no proven work of a plan whose checkout fetches from acme/fork');
  assert.deepEqual(json.errors, []);
  // So the compact row keeps the fraction the plan's own slices give, and shows no round or finding count beside it.
  const line = commandCall(['session', 'snapshot', '--session', ID, '--line'], { cwd: env.dir, env: env.env });
  assert.equal(line.status, 0, line.stderr);
  assert.match(line.stdout, /📋 in review · 2\/2 complete\n$/u);
  assert.doesNotMatch(line.stdout, /round|open/u);
});

// The ordinary case of the same layout: the orchestrating session runs in the main checkout, its plan resolves through
// the worktree it created, and **both checkouts fetch from the one repository**. One origin read answers for one
// checkout, so the snapshot spends one more `git remote get-url origin` in the checkout the plan resolved through
// (docs/handoff.md#the-tie); without it the tie would never hold for the session the plan row exists for, and the row
// would fall back to the fraction throughout review. It is one read, for that one checkout, never one per candidate:
// the second worktree below is a candidate nothing resolves to, so a read per candidate would show up as a third.
test('a plan resolved through a linked worktree of the same origin ties its review, at one further origin read', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN, recordGit: true });
  const listed = withWorktree(env, 'feat/x');
  const spare = withWorktree(env, 'feat/spare');
  // process-proof: git itself must say the main checkout fetches from acme/notes, since no fixture decides what origin resolves to here
  assert.equal(git(env.dir, 'remote', 'get-url', 'origin'), ORIGIN.origin);
  // process-proof: and that the worktree fetches from the same repository, which is this case's premise against the one below
  assert.equal(git(listed, 'remote', 'get-url', 'origin'), ORIGIN.origin);
  links(env, ID, [linkRow({ branch: 'feat/x', cwd: listed }, 1), linkRow({ branch: 'feat/spare', cwd: spare }, 2)]);
  env.ledger(ID, [row({ number: 7 }, 2)]);
  env.answer({ data: { r0: { pullRequest: node(7, { headRefOid: HEAD }) } } });
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  // Every slice marked complete, so the plan is at `in review`, the one phase whose row a review measure may replace.
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(listed, 'feat/x').replaceAll('status: "pending"', 'status: "complete"'));
  const reviews = path.join(env.projectState, 'reviews');
  mkdirSync(reviews, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(reviews, 'pr-7-review-acme--notes.json'), JSON.stringify({
    version: 1, revision: 0, pr: 7, repo: 'acme/notes', rounds: [{ head: HEAD, at: AT, open: 3 }], passes: {}, signoffs: {},
    overrides: [], failures: {}, outcome: { status: 'fix_required', head: HEAD, at: AT }, pending: [],
  }), { mode: 0o600 });
  const from = env.gitCalls().length;
  const json = env.run(['--session', ID]);
  assert.deepEqual([json.progress.plan, json.progress.phase], ['task-plan.md', 'in review'], 'the orchestrating session resolves the plan of the worktree its own rows name');
  assert.deepEqual([json.review.pr, json.review.repo, json.review.stage, json.review.open], [7, 'acme/notes', 'open', 3]);
  assert.equal(json.review.tied, true, 'the pull request is on the branch of that checkout, in the repository that checkout fetches from');
  assert.deepEqual(json.errors, []);
  // Two reads for the whole snapshot: the worktrees section's own, in the main checkout, and the review section's one
  // further read, in the checkout the plan resolved through. The count is asserted so no later change can quietly make
  // it one read per candidate checkout.
  const origins = env.gitCalls().slice(from).filter(({ args }) => args.join(' ') === 'remote get-url origin');
  assert.deepEqual(origins.map(({ cwd }) => cwd), [env.dir, listed], `the main checkout, then the plan's own, and no third: ${origins.length}`);
  // So the compact row shows the review loop's own numbers in place of the fraction the phase has forced to N/N.
  const line = commandCall(['session', 'snapshot', '--session', ID, '--line'], { cwd: env.dir, env: env.env });
  assert.equal(line.status, 0, line.stderr);
  assert.match(line.stdout, /📋 in review · round 1 · 3 open\n$/u);
});

// The same layout with **nothing to tie**: the plan resolves through the linked worktree exactly as above, and the
// session's ledger names no pull request. The read is the review section's to spend, and it spends it only where the
// tie needs it (docs/handoff.md#the-snapshot), so this snapshot makes the one read the worktrees section always makes
// and none in the plan's own checkout. Read before the record, it would be paid on every refresh of an empty ledger by
// every orchestrating session, and a timeout of it would stop the run's later git reads — the branch read the `tickets`
// section makes among them — for an answer no tie would have used.
// It is its own fixture because a question git answered once in this process is answered again without git
// (lib/git-answers.mjs), so only the first snapshot of a repository shows what its origin reads cost.
test('a plan resolved through a linked worktree spends no origin read where the ledger names no pull request', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: ORIGIN, recordGit: true });
  const listed = withWorktree(env, 'feat/x');
  links(env, ID, [linkRow({ branch: 'feat/x', cwd: listed }, 1)]);
  env.ledger(ID, []);
  const plans = path.join(env.projectState, 'plans');
  mkdirSync(plans, { recursive: true });
  writeFileSync(path.join(plans, 'task-plan.md'), planOf(listed, 'feat/x').replaceAll('status: "pending"', 'status: "complete"'));
  const from = env.gitCalls().length;
  const json = env.run(['--session', ID]);
  assert.deepEqual([json.progress.plan, json.progress.phase], ['task-plan.md', 'in review'], 'the plan resolved through that worktree, as in the case above');
  assert.deepEqual([json.prs, json.review, json.errors], [[], null, []], 'and the ledger named no pull request, so there is no record to read and no tie to establish');
  const origins = env.gitCalls().slice(from).filter(({ args }) => args.join(' ') === 'remote get-url origin');
  assert.deepEqual(origins.map(({ cwd }) => cwd), [env.dir], `the worktrees section's own read alone, and none in the plan's checkout: ${origins.length}`);
});

test('a worktree recorded under a rewritten origin is inherited across a handoff: writer and reader read the raw URL', { skip: WITHOUT_POSIX }, () => {
  const env = setup({ remotes: { origin: 'gh:acme/notes' } });
  git(env.dir, 'config', 'url.https://github.com/.insteadOf', 'gh:');
  const listed = withWorktree(env, 'feat/rewritten');
  const origin = originRepository(env.dir);
  links(env, PARENT, [linkRow({ branch: 'feat/rewritten', cwd: listed, host: origin.host, path: origin.path }, 1)]);
  env.ledger(ID, []);
  env.hop(ID, PARENT);
  assert.deepEqual(env.run(['--session', ID]).links, { branch: 'feat/rewritten', worktree: listed, source: 'inherited' });
});
