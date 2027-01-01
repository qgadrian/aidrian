// The session ledger hook (docs/hooks.md#session-ledger), called in this process as the host runs its script (and run as
// a script where a case reads what only its process shows): a PostToolUse payload of a Bash call, in a project whose
// checkouts have real remotes. Every case reads what the hook appended to the session's prs.jsonl.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, mock } from 'node:test';

import { forgeFor } from '../plugins/aidrian/lib/forges/index.mjs';
import { hardenedArgs, stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import * as githubCalls from '../plugins/aidrian/lib/rules/github/session-calls.mjs';
import { findProject, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { appendLedger, LEDGER_MAX_BYTES, ledgerRows, MAX_FOLDERS, MAX_ROWS, OUTPUT_TAIL, outputTail, remoteRepos } from '../plugins/aidrian/lib/session-prs.mjs';
import { sessionFolder } from '../plugins/aidrian/lib/session-folder.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

import { hookCall } from './hook-call.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(ROOT_DIR, 'plugins/aidrian');
const HOOK = path.join(PLUGIN, 'scripts/hook-bash-post.mjs');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-bash-post-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const STATE = path.join(ROOT, 'state');
const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX file modes`;

// Git and the hook see only this environment: Claude Code's marker, and no git variable of the running checkout.
const ENV = { PATH: process.env.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', CLAUDECODE: '1' };

// A project checkout in its own folder, on branch `branch`, with `remotes` by name.
function checkout(name, remotes, branch = 'feat/ledger') {
  const dir = path.join(ROOT, name);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir, env: ENV }).status, 0, args.join(' '));
  git('init', '-q', '-b', 'main');
  git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  for (const [remote, url] of Object.entries(remotes)) git('remote', 'add', remote, url);
  return dir;
}

const OWN = checkout('own', { origin: 'git@github.com:acme/widgets.git' });
// A fork checkout: origin is the fork, upstream the parent.
const FORK = checkout('fork', { origin: 'https://github.com/me/widgets.git', upstream: 'https://github.com/acme/widgets.git' }, 'fix/fork');
const OTHER = checkout('other', { origin: 'https://github.com/acme/other.git' }, 'main');
const GITLAB = checkout('gitlab', { origin: 'git@gitlab.com:acme/widgets.git', made: 'https://git.example.test/acme/widgets.git' });
const NO_PROJECT = path.join(ROOT, 'no-project');
mkdirSync(NO_PROJECT);

let sessions = 0;
const nextSession = () => `session-${(sessions += 1)}`;

// Claude Code's PostToolUse payload of a Bash call: test/fixtures/hosts/claude-code/bash-post.json holds a real one.
const payload = (command, { cwd = OWN, stdout = '', session = nextSession(), response, extra = {} } = {}) => ({
  session_id: session,
  transcript_path: path.join(ROOT, 'none.jsonl'),
  cwd,
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command, description: 'x' },
  tool_response: response === undefined ? { stdout, stderr: '', interrupted: false, isImage: false, noOutputExpected: false } : response,
  ...extra,
});

async function runHook(input, env = {}) {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const ran = await hookCall(HOOK, { input: text, env: { ...ENV, ...env } });
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', ''], 'the hook always exits 0 and prints nothing');
  return ran;
}

// The script itself, for input only its stdin reads.
function spawnHook(input, env = {}) {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const ran = spawnSync(process.execPath, [HOOK], { input: text, encoding: 'utf8', env: { ...ENV, ...env } });
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', ''], 'the hook always exits 0 and prints nothing');
  return ran;
}

// The ledger files of `session`, under every project's state folder.
function ledgerFiles(session) {
  const projects = path.join(STATE, 'aidrian/projects');
  if (!existsSync(projects)) return [];
  return readdirSync(projects).map((id) => path.join(projects, id, 'sessions', session, 'prs.jsonl')).filter((file) => existsSync(file));
}

// The rows the hook appended for `command`, without their time.
async function rows(command, options = {}, env = {}) {
  const input = payload(command, options);
  await runHook(input, env);
  return ledgerFiles(input.session_id).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)).map((line) => {
    const { at, ...row } = JSON.parse(line);
    assert.match(at, /^\d{4}-\d\d-\d\dT/u);
    return row;
  });
}

const row = (kind, repoPath, { number = null, branch = null, cwd = OWN, host = 'github.com' } = {}) =>
  ({ agentId: null, kind, forge: 'github', host, path: repoPath, number, branch, cwd });
const created = (repoPath, number, cwd = OWN) => row('created', repoPath, { number, cwd });
// A create whose output links none it may record: its head branch, which the snapshot resolves.
const createdHead = (repoPath, branch = 'feat/ledger', cwd = OWN) => row('created', repoPath, { branch, cwd });
const pushed = (repoPath, branch, cwd = OWN) => row('pushed', repoPath, { branch, cwd });
const touched = (repoPath, fields, cwd = OWN) => row('touched', repoPath, { ...fields, cwd });
const URL_OF = (repoPath, n) => `https://github.com/${repoPath}/pull/${n}`;

// A project checkout on `branch`, with one commit, whose origin is `url` and whose pushes land in a bare repository of
// its own through `url.<bare>.insteadOf`, so git records a push as it does one to the forge. Each is new, so no push of
// another case lies within its window.
let pushRepos = 0;
function pushRepo(branch, url = 'https://github.com/acme/notes') {
  pushRepos += 1;
  const bare = path.join(ROOT, `push-${pushRepos}.git`);
  assert.equal(spawnSync('git', ['init', '-q', '--bare', bare], { env: ENV }).status, 0);
  const dir = checkout(`push-${pushRepos}`, { origin: url }, branch);
  sh(dir, `git config url.${bare}.insteadOf ${url} && git -c user.name=t -c user.email=t@t.test commit -q --allow-empty -m one`);
  return dir;
}
// Runs `command` in a shell in `dir`, as the session's call ran it.
const sh = (dir, command) => assert.equal(spawnSync('/bin/sh', ['-c', command], { cwd: dir, env: ENV }).status, 0, command);

test('gh pr create records the pull request its stdout links, with the forge id, host, and path, and no raw URL, command, or output', async () => {
  const recorded = await rows('gh pr create --title "Add x" --body "Why"', { stdout: `${URL_OF('acme/widgets', 12)}\n` });
  assert.deepEqual(recorded, [created('acme/widgets', 12)]);
  assert.deepEqual(Object.keys(recorded[0]), ['agentId', 'kind', 'forge', 'host', 'path', 'number', 'branch', 'cwd']);
});

test('a created row comes only from a line that is exactly a pull request URL of a remote of the call`s folder', async () => {
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n${URL_OF('other/repo', 9)}\n` }), [created('acme/widgets', 12)], 'other/repo is no remote of the folder');
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `see ${URL_OF('acme/widgets', 12)}\n${URL_OF('acme/widgets', 13)}/files\n` }), [createdHead('acme/widgets')], 'no link: the head branch');
  assert.deepEqual(await rows('gh pr create --fill', { stdout: 'https://gitlab.com/acme/widgets/pull/4\nhttps://git.example.test/acme/widgets/pull/5\n' }), [createdHead('acme/widgets')]);
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `${URL_OF('acme/widgets', 12)}\r\n` }), [created('acme/widgets', 12)]);
  assert.deepEqual(await rows(`echo ${URL_OF('acme/widgets', 12)}`, { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [], 'output is read only for gh pr create');
});

test('gh pr create --dry-run creates nothing, so a link in its preview body records no row', async () => {
  const preview = `Would have created a Pull Request with:\ntitle:\tAdd x\nbody:\nFollows\n${URL_OF('acme/widgets', 12)}\n`;
  assert.deepEqual(await rows('gh pr create --dry-run --title "Add x" --body-file body.md', { stdout: preview }), []);
});

test('a created row comes only from a line whose one printing command is gh pr create, after a cd or variable assignments', async () => {
  const link = `${URL_OF('acme/widgets', 9)}\n`;
  // The link is not the create's own: no number. A create that is the line's sole command records its head branch.
  assert.deepEqual(await rows(`gh pr create --fill && echo ${URL_OF('acme/widgets', 9)}`, { stdout: link }), [], 'an echoed link of an allowed repository');
  assert.deepEqual(await rows(`echo ${URL_OF('acme/widgets', 9)}; gh pr create --fill`, { stdout: link }), [], 'a command before it');
  assert.deepEqual(await rows(`git -C ${OWN} status; gh pr create --fill`, { stdout: link }), [], 'a command before it that may print a link');
  assert.deepEqual(await rows('gh pr create --fill | tee log', { stdout: link }), [], 'a pipe');
  assert.deepEqual(await rows(`gh pr create --body "$(echo ${URL_OF('acme/widgets', 9)} >&2)" --fill`, { stdout: link }), [createdHead('acme/widgets')], 'a substitution that prints');
  assert.deepEqual(await rows('X=1; gh pr create --fill', { stdout: link }), [created('acme/widgets', 9)], 'a bare assignment');
  assert.deepEqual(await rows(`cd ${OWN} && GH_REPO=acme/widgets gh pr create --body "$(cat <<'EOF'\nWhy\nEOF\n)" --fill`, { stdout: link }), [created('acme/widgets', 9)], 'a cd and a heredoc body');
});

test('a leading cd that ; or a newline ends counts as one && ends when it cannot fail, and the row names the folder it entered', async () => {
  const link = `${URL_OF('acme/other', 599)}\n`;
  for (const lead of [`cd ${OTHER}; `, `cd ${OTHER}\n`, `cd ${OTHER};\n`, `cd ${OTHER} # the other checkout\n`]) {
    assert.deepEqual(await rows(`${lead}gh pr create --draft --repo acme/other --fill`, { stdout: link }), [created('acme/other', 599, OTHER)], JSON.stringify(lead));
    assert.deepEqual(await rows(`${lead}gh pr create --fill`, { stdout: link }), [created('acme/other', 599, OTHER)], `${JSON.stringify(lead)}, the remotes of the folder it entered`);
  }
  // A cd that fails under `;` leaves the create in the folder the line started in: no row names a folder it never ran in.
  const gone = path.join(ROOT, 'gone');
  assert.deepEqual(await rows(`cd ${gone}; gh pr create --repo acme/widgets --fill`, { stdout: `${URL_OF('acme/widgets', 7)}\n` }), [], 'a folder that is not there');
  const shut = path.join(ROOT, 'shut');
  mkdirSync(shut, { recursive: true });
  chmodSync(shut, 0o600);
  try {
    if (process.getuid?.() !== 0) assert.deepEqual(await rows(`cd ${shut}; gh pr create --repo acme/widgets --fill`, { stdout: `${URL_OF('acme/widgets', 7)}\n` }), [], 'a folder it may not search');
  } finally {
    chmodSync(shut, 0o700);
  }
  assert.deepEqual(await rows(`cd ${OTHER}; echo ${URL_OF('acme/other', 9)}; gh pr create --fill`, { stdout: link }), [], 'a command after the cd that may print');
  // A cd that can fail on a part of its segment other than its folder, or that runs outside this shell.
  for (const lead of [`cd ${OTHER} <${gone}; `, `cd ${gone}/../other; `, `f() { cd ${OTHER}; }; `, `coproc cd ${OTHER}; `,
    `cd ${OTHER} 999999999<<EOF; `, `cd ${OTHER}\r; `, `cd ${OTHER}\u00a0; `]) {
    assert.deepEqual(await rows(`${lead}gh pr create --repo acme/widgets --fill`, { stdout: `${URL_OF('acme/widgets', 7)}\n` }), [], lead);
  }
});

test('in a fork checkout, gh pr create printing the parent`s URL records the parent', async () => {
  assert.deepEqual(await rows('gh pr create --fill', { cwd: FORK, stdout: `${URL_OF('acme/widgets', 31)}\n` }), [created('acme/widgets', 31, FORK)]);
});

test('with -R or GH_REPO, the created URL`s repository must equal it', async () => {
  assert.deepEqual(await rows('gh pr create -R acme/other --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [], 'no number, and no branch: with no --head, gh may take the head from the folder`s own remote');
  assert.deepEqual(await rows('gh pr create -R acme/other --fill', { stdout: `${URL_OF('acme/other', 2)}\n` }), [created('acme/other', 2)]);
  assert.deepEqual(await rows('GH_REPO=acme/other gh pr create --fill', { stdout: `${URL_OF('acme/other', 3)}\n` }), [created('acme/other', 3)]);
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `${URL_OF('acme/other', 4)}\n` }, { GH_REPO: 'acme/other' }), [created('acme/other', 4)]);
  assert.deepEqual(await rows('gh pr create --repo "$R" --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [], 'a repository the shell fills in records nothing');
});

test('the call`s folder is the one a cd before it names, and a folder the shell fills in records nothing', async () => {
  assert.deepEqual(await rows(`cd ${OTHER} && gh pr create --fill`, { stdout: `${URL_OF('acme/other', 5)}\n` }), [created('acme/other', 5, OTHER)]);
  assert.deepEqual(await rows('cd "$X" && gh pr create --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n` }), []);
});

test('only the last 64 KB of the output is read', async () => {
  const filler = `${'x'.repeat(70 * 1024)}\n`;
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n${filler}` }), [createdHead('acme/widgets')], 'the link is cut: the head branch');
  assert.deepEqual(await rows('gh pr create --fill', { stdout: `${filler}${URL_OF('acme/widgets', 12)}\n` }), [created('acme/widgets', 12)]);
});

test('a response the adapter cannot read gives no created row, and a push in the same call still records', async () => {
  const dir = pushRepo('feat/ledger');
  sh(dir, 'git push -q origin HEAD');
  for (const response of [null, 'text', { stdout: 7 }, []]) {
    assert.deepEqual(await rows('gh pr create --fill && git push origin HEAD', { cwd: dir, response }), [pushed('acme/notes', 'feat/ledger', dir)], JSON.stringify(response));
  }
});

test('a push records each branch git recorded it updated, as the remote-tracking ref`s reflog holds it', async () => {
  const cases = [
    ['feat/head', 'git push -q origin HEAD', ['feat/head']],
    ['feat/local', 'git config push.default upstream && git config branch.feat/local.remote origin && git config branch.feat/local.merge refs/heads/main-line && git push -q', ['main-line']],
    ['feat', 'git push -q origin feat:release', ['release']],
    ['feat/tag', 'git tag v1 && git push -q origin tag v1', []],
    ['feat/switch', 'git branch main && git push -q origin HEAD && git switch -q main', ['feat/switch']],
    ['feat/url', 'git push -q ../BARE HEAD', [], 'a push to a URL no remote names updates no remote-tracking ref'],
  ];
  for (const [branch, written, branches, why] of cases) {
    const dir = pushRepo(branch);
    const command = written.replace('BARE', `${path.basename(dir)}.git`);
    sh(dir, command);
    assert.deepEqual(await rows(command, { cwd: dir }), branches.map((each) => pushed('acme/notes', each, dir)), why ?? command);
  }
});

test('a push records the folder it ran in: git -C, then a cd before it on the line, else the payload folder', async () => {
  const dir = pushRepo('feat/folder');
  sh(dir, 'git push -q origin HEAD');
  assert.deepEqual(await rows(`git -C ${dir} push`), [pushed('acme/notes', 'feat/folder', dir)]);
  assert.deepEqual(await rows(`cd ${dir} && npm test && git push`), [pushed('acme/notes', 'feat/folder', dir)]);
  assert.deepEqual(await rows(`cd ${dir}; git push -q -u origin feat/folder`), [pushed('acme/notes', 'feat/folder', dir)], 'a leading cd that ; ends');
  assert.deepEqual(await rows(`cd ${dir}\ngit push`), [pushed('acme/notes', 'feat/folder', dir)], 'a leading cd that a newline ends');
  assert.deepEqual(await rows(`# push it\n\ncd ${dir}; git push`), [pushed('acme/notes', 'feat/folder', dir)], 'after a comment and a blank line');
  assert.deepEqual(await rows('git push', { cwd: dir }), [pushed('acme/notes', 'feat/folder', dir)]);
  assert.deepEqual(await rows('git -C "$W" push', { cwd: dir }), []);
  assert.deepEqual(await rows('cd "$W" && git push', { cwd: dir }), []);
});

test('a push records only what it pushed of its own folder`s HEAD, never a sibling worktree`s push in the window', async () => {
  const base = pushRepo('main');
  const [a, b] = ['wt-a', 'wt-b'].map((name) => path.join(ROOT, `${path.basename(base)}-${name}`));
  sh(base, `git worktree add -q -b feat/wt-a '${a}' && git worktree add -q -b feat/wt-b '${b}'`);
  mkdirSync(path.join(a, '.aidrian'), { recursive: true });
  writeFileSync(path.join(a, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  sh(a, 'git push -q origin HEAD');
  // A's own push, moved out of the window, so only B's falls in it.
  const old = new Date(Date.now() - 2 * 60_000);
  utimesSync(path.join(base, '.git/logs/refs/remotes/origin/feat/wt-a'), old, old);
  const commit = '-c user.name=t -c user.email=t@t.test commit -q --allow-empty -m';
  sh(b, `git ${commit} b && git push -q origin HEAD`);
  sh(a, 'git push -q origin HEAD');
  assert.deepEqual(await rows('git push origin HEAD', { cwd: a }), [], 'A had nothing to push');
  sh(a, `git ${commit} a && git push -q origin HEAD`);
  assert.deepEqual(await rows('git push origin HEAD', { cwd: a }), [pushed('acme/notes', 'feat/wt-a', a)], 'A pushed its own branch');
});

test('a row is recorded only for a host the forge adapter declares', async () => {
  const dir = pushRepo('feat/gitlab', 'https://gitlab.com/acme/notes');
  sh(dir, 'git push -q origin HEAD');
  assert.deepEqual(await rows('git push', { cwd: dir }), [], 'gitlab.com');
  assert.deepEqual(await rows('gh pr view 4', { cwd: GITLAB }), []);
});

test('gh pr ready, edit, merge, checks, view, and comment record a touched row', async () => {
  const cases = [
    ['gh pr view 12 --json number', [touched('acme/widgets', { number: 12 })]],
    ["gh pr checks '#13' --watch", [touched('acme/widgets', { number: 13 })]],
    ['gh pr checks #13 is a shell comment', [touched('acme/widgets', { branch: 'feat/ledger' })]],
    [`gh pr merge ${URL_OF('acme/other', 7)} --squash`, [touched('acme/other', { number: 7 })]],
    ['gh pr ready feat/x', [touched('acme/widgets', { branch: 'feat/x' })]],
    ['gh pr comment --body "done" 14', [touched('acme/widgets', { number: 14 })]],
    ['gh pr edit 15 -t "New title"', [touched('acme/widgets', { number: 15 })]],
    ['gh pr merge', [touched('acme/widgets', { branch: 'feat/ledger' })]],
    ['gh pr view 12 -R acme/other', [touched('acme/other', { number: 12 })]],
    ['gh pr view "$N"', []],
    ['gh pr view 0', []],
    ['gh pr view --help', []],
    ['gh pr list', []],
    ['gh issue view 12', []],
  ];
  for (const [command, expected] of cases) assert.deepEqual(await rows(command), expected, command);
});

test('in a fork checkout, a number with no repository records nothing, and -R names the parent', async () => {
  assert.deepEqual(await rows('gh pr checks 12', { cwd: FORK }), []);
  assert.deepEqual(await rows('gh pr checks 12 -R acme/widgets', { cwd: FORK }), [touched('acme/widgets', { number: 12 }, FORK)]);
  assert.deepEqual(await rows(`gh pr view ${URL_OF('acme/widgets', 12)}`, { cwd: FORK }), [touched('acme/widgets', { number: 12 }, FORK)]);
});

test('a subagent`s call records its agent id under the parent session', async () => {
  const recorded = await rows('gh pr view feat', { extra: { agent_id: 'a1b2c3d4', agent_type: 'aidrian:harness-mechanic' } });
  assert.deepEqual(recorded, [{ ...touched('acme/widgets', { branch: 'feat' }), agentId: 'a1b2c3d4' }]);
  assert.deepEqual(await rows('gh pr view feat', { extra: { agent_id: '../x y' } }), [touched('acme/widgets', { branch: 'feat' })], 'an id of another shape is left out');
});

test('nothing is written for an interrupted call, a bad session id, a folder with no project, or input the hook cannot read', async () => {
  assert.deepEqual(await rows('gh pr view feat', { response: { stdout: '', stderr: '', interrupted: true } }), []);
  for (const session of ['../x', 'a/b', '', 'x'.repeat(129)]) {
    await runHook(payload('gh pr view feat', { session }));
  }
  await runHook({ ...payload('gh pr view feat'), session_id: undefined });
  assert.deepEqual(await rows('gh pr view feat', { cwd: NO_PROJECT }), []);
  for (const input of ['', 'not json', '[]', '{"tool_input":{"command":7}}']) spawnHook(input);
  const projects = path.join(STATE, 'aidrian/projects');
  const files = existsSync(projects) ? readdirSync(projects).flatMap((id) => (existsSync(path.join(projects, id, 'sessions')) ? readdirSync(path.join(projects, id, 'sessions')) : [])) : [];
  assert.deepEqual(files.filter((name) => !/^session-\d+$/u.test(name)), [], 'no folder for a session id that fails SESSION_ID');
});

test('a state folder inside another checkout of the repository, such as a linked worktree, gets no ledger', async () => {
  const dir = checkout('linked-state', { origin: 'git@github.com:acme/widgets.git' });
  const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, env: ENV }).status, 0, args.join(' '));
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const tree = path.join(ROOT, 'linked-state-tree');
  git('worktree', 'add', '-q', '-b', 'feat/other', tree);
  // The project's own checkouts are its folder and the main checkout: the linked worktree is neither.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: path.join(tree, '.state') } }));
  await runHook(payload('gh pr view 3', { cwd: dir }));
  assert.equal(existsSync(path.join(tree, '.state')), false, 'nothing is written in the other worktree');
});

test('the session folder is 0700 and prs.jsonl 0600, appended line by line', { skip: WITHOUT_POSIX }, async () => {
  const session = nextSession();
  await runHook(payload('gh pr view feat/a', { session }));
  await runHook(payload('gh pr view feat/b', { session }));
  const [file] = ledgerFiles(session);
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).branch), ['feat/a', 'feat/b']);
});

// The session folder of `session` under the project of OWN, made by a first call.
async function ownFolder(session) {
  await runHook(payload('gh pr view first', { session }));
  const [file] = ledgerFiles(session);
  return path.dirname(file);
}

// A file outside the session folder that would take a write if a defence were missing: mode 0600, this user's, one link,
// so only the defence under test stands between it and the hook.
function outsideFile(name) {
  const file = path.join(ROOT, name);
  writeFileSync(file, 'kept\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

test('a hard link at prs.jsonl receives no write: one link is required', { skip: WITHOUT_POSIX }, async () => {
  const outside = outsideFile('outside-hard.txt');
  const session = nextSession();
  const folder = await ownFolder(session);
  rmSync(path.join(folder, 'prs.jsonl'));
  linkSync(outside, path.join(folder, 'prs.jsonl'));
  await runHook(payload('gh pr view feat', { session }));
  assert.equal(readFileSync(outside, 'utf8'), 'kept\n');
});

test('a symlink at prs.jsonl receives no write: the ledger opens no-follow', { skip: WITHOUT_POSIX }, async () => {
  const outside = outsideFile('outside-symlink.txt');
  const session = nextSession();
  const folder = await ownFolder(session);
  rmSync(path.join(folder, 'prs.jsonl'));
  symlinkSync(outside, path.join(folder, 'prs.jsonl'));
  await runHook(payload('gh pr view feat', { session }));
  assert.equal(readFileSync(outside, 'utf8'), 'kept\n');
  assert.equal(statSync(outside).nlink, 1);
});

test('a ledger another user may read receives no write: it must be 0600', { skip: WITHOUT_POSIX }, async () => {
  const session = nextSession();
  const folder = await ownFolder(session);
  const file = path.join(folder, 'prs.jsonl');
  const before = readFileSync(file, 'utf8');
  chmodSync(file, 0o644);
  await runHook(payload('gh pr view feat', { session }));
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('a symlinked session folder receives no write', { skip: WITHOUT_POSIX }, async () => {
  const folder = await ownFolder(nextSession());
  const moved = nextSession();
  const target = path.join(ROOT, 'elsewhere');
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, path.join(path.dirname(folder), moved));
  await runHook(payload('gh pr view feat', { session: moved }));
  assert.deepEqual(readdirSync(target), []);
  assert.ok(lstatSync(path.join(path.dirname(folder), moved)).isSymbolicLink());
});

test('a ledger at its cap is compacted, so the newest row shows and the file stays within the cap', { skip: WITHOUT_POSIX }, async () => {
  const session = nextSession();
  const file = path.join(await ownFolder(session), 'prs.jsonl');
  appendFileSync(file, `${' '.repeat(LEDGER_MAX_BYTES - statSync(file).size - 10)}\n`);
  await runHook(payload('gh pr view feat/newest', { session }));
  assert.ok(statSync(file).size <= LEDGER_MAX_BYTES);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).branch), ['first', 'feat/newest']);
});

test('the same call made again within a minute adds no row', { skip: WITHOUT_POSIX }, async () => {
  const session = nextSession();
  const file = path.join(await ownFolder(session), 'prs.jsonl');
  await runHook(payload('gh pr view feat', { session }));
  const size = statSync(file).size;
  for (let at = 0; at < 3; at += 1) await runHook(payload('gh pr view feat', { session }));
  assert.equal(statSync(file).size, size);
});

test('a repeat within a minute is written when another kind of row for its branch came between', { skip: WITHOUT_POSIX }, () => {
  const folder = sessionFolder(path.join(ROOT, 'unit-state'), 'unit-repeat', { checkouts: [] });
  const make = (kind, second) => ({ at: `2026-11-18T10:00:0${second}.000Z`, agentId: null, kind, forge: 'github', host: 'github.com', path: 'acme/widgets', number: null, branch: 'feat', cwd: ROOT });
  assert.deepEqual([make('touched', 0), make('pushed', 1), make('touched', 2), make('touched', 3)].map((each) => appendLedger(folder, [each])), [true, true, true, false]);
  assert.deepEqual(readFileSync(path.join(folder, 'prs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).kind), ['touched', 'pushed', 'touched']);
});

test('creating a session folder sweeps the folders untouched for 30 days', { skip: WITHOUT_POSIX }, async () => {
  const old = nextSession();
  const folder = await ownFolder(old);
  const then = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  utimesSync(path.join(folder, 'prs.jsonl'), then, then);
  utimesSync(folder, then, then);
  await runHook(payload('gh pr view feat', { session: nextSession() }));
  assert.equal(existsSync(folder), false);
});

test('each host`s recorded payload records the created pull request through its adapter', async () => {
  for (const host of ['claude-code', 'codex', 'opencode']) {
    const fixture = JSON.parse(readFileSync(path.join(ROOT_DIR, 'test/fixtures/hosts', host, 'bash-post.json'), 'utf8'));
    assert.equal(typeof fixture.live, 'boolean');
    if (!fixture.live) assert.match(fixture.provenance, /^NOT LIVE/u);
    const session = nextSession();
    const input = { ...fixture.post, session_id: session, cwd: OWN };
    const env = { PATH: ENV.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...fixture.env };
    await runHook(input, { ...env, CLAUDECODE: fixture.env.CLAUDECODE ?? '' });
    const lines = ledgerFiles(session).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n'));
    assert.deepEqual(lines.map((line) => JSON.parse(line).number), [fixture.number], host);
  }
});

// A checkout whose folder name holds a bidi control.
const BIDI = checkout('bidi‮own', { origin: 'https://github.com/acme/widgets.git' });
mkdirSync(path.join(OWN, 'sub'), { recursive: true });

test('the folder of a call comes from an absolute cd, git -C, or env -C, and the payload folder only on a line that changes no directory', async () => {
  assert.deepEqual(await rows('cd sub && gh pr create --fill', { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [], 'a relative cd');
  assert.deepEqual(await rows(`cd ${OTHER} && gh pr view 3`), [touched('acme/other', { number: 3 }, OTHER)]);
  assert.deepEqual(await rows(`gh pr view 3 && cd ${OTHER}`), [], 'the payload folder may be the one the line ended in');
  assert.deepEqual(await rows(`cd ${OTHER}; gh pr view 3`), [touched('acme/other', { number: 3 }, OTHER)], 'a leading cd that ; ends, to a folder it can enter');
  assert.deepEqual(await rows(`cd ${OTHER}\ngh pr view 3`), [touched('acme/other', { number: 3 }, OTHER)], 'a leading cd that a newline ends');
  assert.deepEqual(await rows(`cd ${OTHER} & gh pr view 3`), [], 'a cd run in the background');
  assert.deepEqual(await rows(`cd ${path.join(ROOT, 'gone')}; gh pr view 3`), [], 'a cd that failed, so the call ran in the old folder');
  assert.deepEqual(await rows('gh pr view 3'), [touched('acme/widgets', { number: 3 })]);
  assert.deepEqual(await rows(`env -C ${OTHER} gh pr view 3`), [touched('acme/other', { number: 3 }, OTHER)]);
  const relative = path.relative(OWN, OTHER);
  const stdout = `${URL_OF('acme/other', 12)}\n`;
  assert.deepEqual(await rows(`env -C ${relative} gh pr create --draft 2>/dev/null`, { stdout }),
    [created('acme/other', 12, OTHER)]);
  const nested = path.join(OTHER, 'relative-override-target');
  mkdirSync(nested);
  symlinkSync(nested, path.join(OWN, 'relative-override-link'));
  assert.deepEqual(await rows('env -C relative-override-link/.. gh pr create --draft', { stdout }),
    [created('acme/other', 12, OTHER)]);
  assert.deepEqual(await rows(`cd ${OWN} && env -C relative-override-link/.. gh pr create --draft`, { stdout }),
    [created('acme/other', 12, OTHER)]);
  assert.deepEqual(await rows(`env -C ${OWN}/relative-override-link/.. gh pr create --draft`, { stdout }),
    [created('acme/other', 12, OTHER)]);
  assert.deepEqual(await rows(`env -C ${relative} gh pr create --draft && cd ${OTHER}`, { stdout }), []);
  assert.deepEqual(await rows("bash -c 'cd sub && gh pr view 3'"), [], 'a relative cd in a shell the line runs');
  assert.deepEqual(await rows('echo "$(pwd)" && gh pr view 3'), [touched('acme/widgets', { number: 3 })]);
});

test('a call whose repository or config the line may move records nothing', async () => {
  const cases = [
    'gh pr view 12 --json $FIELDS',
    'export GH_REPO=acme/other; gh pr view 12',
    'GH_REPO=acme/other; gh pr view 12',
    'unset GH_REPO && gh pr view 12',
    'GIT_DIR=/x/.git gh pr view 12',
  ];
  for (const command of cases) assert.deepEqual(await rows(command), [], command);
  // A push git recorded in this folder, which each line below may not be the one that made it.
  const dir = pushRepo('feat/moved');
  sh(dir, 'git push -q origin HEAD');
  const pushes = [
    'git -c remote.origin.url=https://github.com/x/y push',
    'git --git-dir=/x/.git push',
    'git --work-tree=/x push origin feat',
    'git --config-env=remote.origin.url=V push',
    'GIT_DIR=/x/.git git push',
    'export GIT_DIR=/x/.git && git push',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.url GIT_CONFIG_VALUE_0=x git push',
  ];
  for (const command of pushes) assert.deepEqual(await rows(command, { cwd: dir }), [], command);
  assert.deepEqual(await rows('git --no-pager push origin HEAD', { cwd: dir }), [pushed('acme/notes', 'feat/moved', dir)], 'a switch that moves nothing');
  assert.deepEqual(await rows(`gh pr create --body "$(cat <<'EOF'\nWhy\nEOF\n)" --title t`, { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [created('acme/widgets', 12)], 'the canonical heredoc body is quoted');
});

test('a bare owner/name in -R or GH_REPO records nothing while GH_HOST is set', async () => {
  assert.deepEqual(await rows('GH_HOST=ghe.example.test gh pr view 12 -R acme/other'), []);
  assert.deepEqual(await rows('gh pr view 12 -R acme/other', {}, { GH_HOST: 'ghe.example.test' }), []);
  assert.deepEqual(await rows('GH_HOST=ghe.example.test GH_REPO=acme/other gh pr view 12'), []);
  assert.deepEqual(await rows('GH_HOST=ghe.example.test gh pr view 12 -R github.com/acme/other'), [touched('acme/other', { number: 12 })]);
  assert.deepEqual(await rows('env -u GH_HOST gh pr view 12 -R acme/other', {}, { GH_HOST: 'ghe.example.test' }), [touched('acme/other', { number: 12 })]);
});

test('a folder or a branch holding a hidden character writes nothing', async () => {
  assert.deepEqual(await rows(`cd '${BIDI}' && gh pr view 3`), [], 'a bidi control in the folder');
  assert.deepEqual(await rows('gh pr view \'feat‮x\''), [], 'a bidi control in a branch');
  assert.deepEqual(await rows('gh pr view \'feat​x\''), [], 'a zero-width space in a branch');
  assert.deepEqual(await rows(`gh pr view 'feat\u001b[2J'`), [], 'an escape in a branch');
});

// ledgerRows over a fake git: `remotes` by name and URL, the branch every folder is on, more config lines as
// `git config --get-regexp` prints them, and the git common dir every folder has, or none; its HEAD is PUSHED_HEAD.
// `calls` holds the folder of each git read.
function fakeGit(remotes, branch = 'feat', config = [], common = null) {
  const calls = [];
  const read = (args, folder) => {
    calls.push(folder);
    const lines = [...Object.entries(remotes).map(([name, url]) => `remote.${name}.url ${url}`), ...config];
    if (args[0] === 'config') return { status: 0, stdout: lines.join('\n') };
    if (args[0] === 'rev-parse' && common === null) return { status: 128, stdout: '' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: args[1] === 'HEAD' ? `${PUSHED_HEAD}\n` : `${common}\n` };
    // `git symbolic-ref -q HEAD` prints the full ref; `--short` prints the name alone.
    return { status: 0, stdout: args.includes('--short') ? `${branch}\n` : `refs/heads/${branch}\n` };
  };
  return { read, calls };
}
// A git common dir whose remote-tracking refs `refs`, each a path under refs/remotes/, a push updated to PUSHED_HEAD
// just now.
const PUSHED_HEAD = '1'.repeat(40);
let commons = 0;
function pushedCommon(refs) {
  commons += 1;
  const common = path.join(ROOT, `common-${commons}`);
  for (const ref of refs) {
    const file = path.join(common, 'logs/refs/remotes', ref);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${'0'.repeat(40)} ${PUSHED_HEAD} T <t@t.test> ${Math.floor(Date.now() / 1000)} +0000\tupdate by push\n`);
  }
  return common;
}
const unit = (command, cwd, read, output = null, exitZero = false) =>
  ledgerRows({ command, cwd, output, exitZero, forge: forgeFor(cwd), readers: { [githubCalls.FORGE]: githubCalls }, read, at: 'T' }).map(({ at, ...each }) => each);
const ORIGIN = { origin: 'https://github.com/acme/widgets.git' };

test('a row`s cwd is absolute within 1,024 bytes', () => {
  const at = `/${'a'.repeat(1023)}`;
  assert.deepEqual(unit('gh pr view 3', at, fakeGit(ORIGIN).read), [touched('acme/widgets', { number: 3 }, at)]);
  assert.deepEqual(unit('gh pr view 3', `/${'a'.repeat(1024)}`, fakeGit(ORIGIN).read), []);
});

test('one call has git read at most MAX_FOLDERS folders and writes at most MAX_ROWS rows', () => {
  const { read, calls } = fakeGit(ORIGIN, 'feat', [], pushedCommon(['origin/feat']));
  const many = Array.from({ length: 20 }, (_, at) => {
    const directory = path.join(ROOT, `push-budget-${at}`);
    mkdirSync(directory);
    return `git -C "${directory}" push origin feat`;
  }).join(' && ');
  const recorded = unit(many, ROOT, read);
  assert.ok(new Set(calls).size <= MAX_FOLDERS, `${new Set(calls).size} folders`);
  assert.equal(recorded.length, MAX_FOLDERS);
  const common = pushedCommon(Array.from({ length: 40 }, (_, at) => `origin/b${at}`));
  assert.equal(unit('git push', '/w', fakeGit(ORIGIN, 'feat', [], common).read).length, MAX_ROWS);
});

test('the output tail keeps a first line the cut did not split', () => {
  const link = URL_OF('acme/widgets', 12);
  const whole = `${'x'.repeat(100)}\n${link}\n${'z'.repeat(OUTPUT_TAIL - link.length - 2)}\n`;
  assert.ok(outputTail(whole).startsWith(`${link}\n`));
  assert.deepEqual(unit('gh pr create --fill', '/w', fakeGit(ORIGIN).read, whole), [created('acme/widgets', 12, '/w')]);
  const split = `${'x'.repeat(100)}\n${link}${'z'.repeat(OUTPUT_TAIL - 2)}\nnext\n`;
  assert.equal(outputTail(split), 'next\n');
});

test('a remote git reads as a local path names no repository, so its calls and pushes record nothing', () => {
  // As remoteIdentity reads a remote: a `file:` URL with a host, and a drive path, are folders on disk too.
  for (const url of ['archive/widgets', 'file:///srv/acme/widgets', 'file://github.com/acme/widgets', 'C:\\srv\\widgets']) {
    assert.deepEqual(unit('gh pr view 3', '/w', fakeGit({ origin: url }).read), [], url);
    assert.deepEqual(unit('git push', '/w', fakeGit({ origin: url }, 'feat', [], pushedCommon(['origin/feat'])).read), [], url);
  }
  assert.deepEqual(unit('gh pr view 3', '/w', fakeGit({ origin: 'git@github.com:acme/widgets' }).read), [touched('acme/widgets', { number: 3 }, '/w')], 'git`s host:path form');
});

test('a push URL, when set, is the push`s repository alone: one that names none records nothing', () => {
  const push = (pushUrls) => unit('git push', '/w', fakeGit(ORIGIN, 'feat', pushUrls.map(([name, url]) => `remote.${name}.pushurl ${url}`), pushedCommon(['origin/feat'])).read);
  assert.deepEqual(push([['origin', 'git@github.com:me/widgets.git']]), [pushed('me/widgets', 'feat', '/w')], 'a push URL on the fork records the fork');
  assert.deepEqual(push([]), [pushed('acme/widgets', 'feat', '/w')], 'no push URL: the fetch URL');
  for (const url of ['/srv/git/widgets', 'file:///srv/git/widgets', 'DISABLED', `https://github.com/me/${'w'.repeat(1100)}`]) assert.deepEqual(push([['origin', url]]), [], url.slice(0, 40));
  assert.deepEqual(push([['origin', 'DISABLED'], ['origin', 'git@github.com:me/widgets.git']]), [], 'a later push URL never replaces an unreadable first one');
  assert.deepEqual(push([['origin', 'git@github.com:me/widgets.git'], ['origin', 'git@github.com:other/widgets.git']]), [pushed('me/widgets', 'feat', '/w')], 'the first push URL');
  assert.deepEqual(unit('gh pr view 3', '/w', fakeGit(ORIGIN, 'feat', ['remote.origin.pushurl git@github.com:me/widgets.git']).read), [touched('acme/widgets', { number: 3 }, '/w')], 'a gh call still reads the fetch URL');
});

test('a gh pr call with no target records the pull request gh checked out, and an owner:branch target its head`s fork', () => {
  const read = fakeGit(ORIGIN, 'feat', ['branch.feat.merge refs/pull/42/head']).read;
  assert.deepEqual(unit('gh pr view', '/w', read), [touched('acme/widgets', { number: 42 }, '/w')], 'branch.feat.merge refs/pull/42/head, as gh pr checkout sets it');
  assert.deepEqual(unit('gh pr view', '/w', fakeGit(ORIGIN, 'feat', ['branch.feat.merge refs/heads/feat']).read), [touched('acme/widgets', { branch: 'feat' }, '/w')]);
  assert.deepEqual(unit('gh pr view feat', '/w', read), [touched('acme/widgets', { branch: 'feat' }, '/w')], 'a branch named: gh looks the branch up');
  assert.deepEqual(unit('gh pr checks me:fix/x', '/w', fakeGit(ORIGIN).read), [touched('me/widgets', { branch: 'fix/x' }, '/w')], 'owner:branch');
  assert.deepEqual(unit('gh pr checks me:fix/x -R acme/other', '/w', fakeGit(ORIGIN).read), [touched('me/other', { branch: 'fix/x' }, '/w')]);
  for (const word of ['bad--owner:fix', 'me:/fix', 'me:a:b', 'git@github.com:acme/widgets']) assert.deepEqual(unit(`gh pr view '${word}'`, '/w', fakeGit(ORIGIN).read), [], word);
});

test('a gh pr call with no target records nothing when a later command on the line moves HEAD', () => {
  const { read } = fakeGit(ORIGIN);
  for (const after of ['git switch main', 'git checkout main', 'git -C /w worktree add ../x main']) assert.deepEqual(unit(`gh pr view && ${after}`, '/w', read), [], after);
  assert.deepEqual(unit('git switch feat && gh pr view', '/w', read), [touched('acme/widgets', { branch: 'feat' }, '/w')], 'a move before it');
  assert.deepEqual(unit('gh pr view 3 && git switch main', '/w', read), [touched('acme/widgets', { number: 3 }, '/w')], 'a target');
});

test('a create that exited 0 with no link it may record writes a created row of its head branch', () => {
  const { read } = fakeGit(ORIGIN);
  const quiet = 'Creating draft pull request for feat into main in acme/widgets\n';
  const create = (command, exitZero = true) => unit(command, '/w', read, quiet, exitZero);
  assert.deepEqual(create('gh pr create --draft --fill'), [createdHead('acme/widgets', 'feat', '/w')], 'the folder`s current branch');
  assert.deepEqual(create('gh pr create --draft --head fix/x --fill'), [createdHead('acme/widgets', 'fix/x', '/w')], '--head');
  assert.deepEqual(create('gh pr create -H fix/y --head=fix/z --fill'), [createdHead('acme/widgets', 'fix/z', '/w')], 'the last of -H and --head=');
  assert.deepEqual(create('gh pr create --head me:fix/x --fill'), [], 'an owner`s head: its repository is not certain');
  assert.deepEqual(create('gh pr create --head 12 --fill'), [createdHead('acme/widgets', '12', '/w')], 'a head is a branch name as written, a number too');
  assert.deepEqual(create('gh pr create --head= --fill'), [], 'an empty head');
  assert.deepEqual(unit('gh pr create --fill', '/w', read, `${URL_OF('acme/widgets', 12)}\n`, true), [created('acme/widgets', 12, '/w')], 'a link it may record: the number alone');
  assert.deepEqual(create('gh pr create --fill', false), [], 'a create the host saw fail, or reports no exit for');
  assert.deepEqual(unit('gh pr create --fill', '/w', fakeGit({ origin: ORIGIN.origin, upstream: 'https://github.com/acme/parent.git' }).read, quiet, true), [], 'two repositories: none to name');
});

test('the usual pr-write call records its head branch: gh alone on the line', () => {
  const { read } = fakeGit(ORIGIN);
  const create = (command) => unit(command, '/w', read, '', true);
  const usual = 'gh pr create --draft --base main --title "fix: x" --body-file /s/tmp/pr-body-fix-x.md';
  assert.deepEqual(create(usual), [createdHead('acme/widgets', 'feat', '/w')], usual);
  assert.deepEqual(create(`gh pr create -t x --body-file - <<'EOF'\nbody\nEOF`), [createdHead('acme/widgets', 'feat', '/w')], 'a heredoc body');
  assert.deepEqual(create(`cd /w && ${usual}`), [], 'after cd &&');
  assert.deepEqual(create(`cd ${OWN}; ${usual}`), [], 'after a cd;');
  assert.deepEqual(create(`! cd /other <missing && ${usual}`), [], 'after a negated cd');
});

test('a create records its head branch only as the line`s sole command, whose zero exit is its own', () => {
  const { read } = fakeGit(ORIGIN);
  const create = (command) => unit(command, '/w', read, '', true);
  for (const command of ['git push -u origin HEAD && gh pr create --fill', 'true || gh pr create --fill', '! gh pr create --fill', 'gh pr create --fill &',
    '{ gh pr create --fill; } &', '(gh pr create --fill) &', 'true || printf x | gh pr create --fill', '! true | gh pr create --fill',
    '! (true; gh pr create --fill)', 'true || (false; gh pr create --fill)', 'gh pr create --fill; echo done', 'echo x; gh pr create --fill',
    'gh pr create --fill && git checkout main', 'cd /w || gh pr create --fill', 'X=1; gh pr create --fill', '(gh pr create --fill)',
    'coproc gh pr create --fill', 'repeat 0 gh pr create --fill', 'env gh pr create --fill', "sh -c 'gh pr create --fill'", "bash -c 'gh pr create --fill'",
    'echo x | xargs gh pr create --fill', 'command gh pr create --fill', 'X=1 gh pr create --fill', 'nohup gh pr create --fill']) {
    assert.deepEqual(create(command), [], command);
  }
});

test('with no --head, a create records the current branch only where gh takes that branch of the folder`s one repository', () => {
  const create = (command, config = []) => unit(command, '/w', fakeGit(ORIGIN, 'feat', config).read, '', true);
  assert.deepEqual(create('gh pr create --fill', ['branch.feat.merge refs/heads/feat']), [createdHead('acme/widgets', 'feat', '/w')], 'tracks its own name');
  assert.deepEqual(create('gh pr create --fill', ['branch.feat.merge refs/heads/published-feat']), [], 'tracks another name, which gh may take');
  for (const mapping of ['remote.origin.push refs/heads/feat:refs/heads/published-feat', 'branch.feat.pushremote fork', 'remote.pushdefault fork',
    'remote.origin.fetch +refs/heads/feat:refs/remotes/origin/published-feat', 'push.default upstream', 'remote.origin.gh-resolved base',
    'url.https://github.com/me/.insteadof https://github.com/acme/', 'url.git@github.com:me/.pushinsteadof https://github.com/acme/']) {
    assert.deepEqual(create('gh pr create --fill', [mapping]), [], `a key that may give gh another head: ${mapping}`);
    assert.deepEqual(create('gh pr create --head fix/x --fill', [mapping]), [], `and another base for a named head: ${mapping}`);
  }
  for (const kept of ['remote.origin.fetch +refs/heads/*:refs/remotes/origin/*', 'remote.origin.fetch refs/heads/*:refs/remotes/origin/*', 'push.default simple', 'push.default current']) {
    assert.deepEqual(create('gh pr create --fill', [kept]), [createdHead('acme/widgets', 'feat', '/w')], kept);
  }
  assert.deepEqual(create('gh pr create -R acme/widgets --fill'), [], '-R: the head may be in another repository');
  assert.deepEqual(create('gh pr create -R acme/other --head fix/x --fill', ['remote.origin.gh-resolved base']), [createdHead('acme/other', 'fix/x', '/w')], 'a named head of the -R base');
});

test('a create that may end with no pull request, or whose options read otherwise here than in gh, records no head branch', () => {
  const { read } = fakeGit(ORIGIN);
  const create = (command, output = '') => unit(command, '/w', read, output, true);
  for (const flags of ['--web', '-w', '--web=true', '--web=false', '-w=false', '--web=0', '--editor', '-e', '--recover x']) {
    assert.deepEqual(create(`gh pr create ${flags} --fill`), [], flags);
  }
  for (const flags of ['-f=T -w --head feat', '-dw --fill', '-tTitle -b body', '--title "-x y" --body b']) assert.deepEqual(create(`gh pr create ${flags}`), [], flags);
  for (const flags of ['--draft', '--title x', '--body x', '--base main', '--title x --body-file=', '--title x -F ""', '--title x -F first --body-file=',
    '--title x --body-file "$BODY_FILE"', '--fill=false', '--fill-first=0', '--fill-verbose=false', '--fill --fill=0']) {
    assert.deepEqual(create(`gh pr create ${flags}`), [], `${flags}: gh would prompt, or preview in a browser`);
  }
  assert.deepEqual(create('gh pr create --title "" --body ""'), [createdHead('acme/widgets', 'feat', '/w')], 'gh counts a title and a body as given, empty or not');
  const link = `${URL_OF('acme/widgets', 12)}\n`;
  for (const flags of ['--web --fill', '--draft=true --fill', '--attach=./shot.png --fill', '--fill --']) {
    assert.deepEqual(create(`gh pr create ${flags}`, link), [created('acme/widgets', 12, '/w')], `${flags}: a printed link still records its number`);
  }
  for (const flags of ['-f=T --dry-run --body x', '--dry-run=false --fill', '--dry-run', '--title "${opts[@]}" --fill', '--title "$@" --fill', '"${args[*]}"']) {
    assert.deepEqual(create(`gh pr create ${flags}`, link), [], `${flags}: a dry run, or a word that may hide one, records nothing`);
  }
});

test('pr-write`s own create, as its skill issues it, records its head branch through the hook', async () => {
  const body = path.join(STATE, 'aidrian/projects/p/tmp/pr-body-fix-session-prs.md');
  const command = `gh pr create --draft --base main --title "fix(hooks): record a created pull request by its head branch" --body-file ${body}`;
  assert.deepEqual(await rows(command, { stdout: 'Creating draft pull request for feat/ledger into main in acme/widgets\n\n' }), [createdHead('acme/widgets')]);
  assert.deepEqual(await rows(command, { stdout: `${URL_OF('acme/widgets', 12)}\n` }), [created('acme/widgets', 12)], 'with its link: the number');
});

test('a branch that shares its name with a tag is recorded by its own name, as gh reads it', async () => {
  const dir = checkout('tagged', { origin: 'https://github.com/acme/notes.git' }, 'release');
  sh(dir, 'git -c user.name=t -c user.email=t@t.test commit -q --allow-empty -m one && git tag release');
  // process-proof: only real git shows that it shortens this branch to heads/release, the ambiguous ref the case is about.
  assert.equal(spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir, env: ENV, encoding: 'utf8' }).stdout.trim(), 'heads/release', 'git shortens it so');
  assert.deepEqual(await rows('gh pr create --title x --body y', { cwd: dir }), [createdHead('acme/notes', 'release', dir)]);
});

test('a Claude Code create started in the background records no head branch, since its end is not seen', async () => {
  const response = (extra) => ({ stdout: 'Command running in background\n', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, ...extra });
  assert.deepEqual(await rows('gh pr create --draft --fill', { response: response({ backgroundTaskId: 'b1' }) }), []);
  assert.deepEqual(await rows('gh pr create --draft --fill', { response: response({}) }), [createdHead('acme/widgets')], 'one that finished');
});

test('an OpenCode create that printed no link records its head branch, and a failed one records none', async () => {
  const fixture = JSON.parse(readFileSync(path.join(ROOT_DIR, 'test/fixtures/hosts/opencode/bash-post.json'), 'utf8'));
  const env = { PATH: ENV.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...fixture.env, CLAUDECODE: '' };
  const call = async (exitCode) => {
    const session = nextSession();
    const response = { ...fixture.post.tool_response, output: { output: 'Creating draft pull request for feat/ledger into main in acme/widgets\n', exitCode } };
    await runHook({ ...fixture.post, session_id: session, cwd: OWN, tool_response: response }, env);
    return ledgerFiles(session).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n')).map((line) => {
      const { at, ...each } = JSON.parse(line);
      return each;
    });
  };
  assert.deepEqual(await call(0), [createdHead('acme/widgets')]);
  assert.deepEqual(await call(1), [], 'exit 1');
});

test('a line that reads a shell file into the shell, or runs cd through builtin, records nothing', async () => {
  assert.deepEqual(await rows('source ./env.sh && gh pr view 12'), []);
  assert.deepEqual(await rows('. ./env.sh; gh pr view 12'), []);
  assert.deepEqual(await rows('builtin source ./env.sh && gh pr view 12'), []);
  assert.deepEqual(await rows(`builtin cd ${OTHER} && gh pr view 12`), [], 'the payload folder may be the one the line ended in');
  assert.deepEqual(await rows(`gh pr view 12 && builtin pushd ${OTHER}`), []);
});

test('a line of thousands of gh calls is read in linear time', () => {
  // 8,000 calls: about 60 ms read in one pass, about 5 s if each call were checked against every other.
  const line = Array.from({ length: 8000 }, (_, at) => `gh pr view ${at + 1}`).join('; ');
  // Processor time, which a busy machine does not stretch as it stretches the wall clock.
  const before = process.cpuUsage();
  const recorded = unit(line, '/w', fakeGit(ORIGIN).read);
  const { user, system } = process.cpuUsage(before);
  const took = (user + system) / 1000;
  assert.equal(recorded.length, MAX_ROWS);
  assert.ok(took < 2000, `${took} ms of processor time`);
});

test('the ledger takes no row for a folder that is not on disk, and keeps its newest rows past the cap', { skip: WITHOUT_POSIX }, () => {
  const state = path.join(ROOT, 'unit-state');
  const folder = sessionFolder(state, 'unit-ledger', { checkouts: [] });
  const file = path.join(folder, 'prs.jsonl');
  const make = (branch, cwd = ROOT) => ({ at: 'T', agentId: null, kind: 'pushed', forge: 'github', host: 'github.com', path: 'acme/widgets', number: null, branch, cwd });
  assert.equal(appendLedger(folder, [make('gone', path.join(ROOT, 'no-such-folder'))]), false);
  assert.equal(existsSync(file), false);
  const bytes = (row) => Buffer.byteLength(`${JSON.stringify(row)}\n`);
  const size = () => (existsSync(file) ? statSync(file).size : 0);
  let index = 0;
  // Old rows up to the cap, each appended in place; the newest, longer than any of them, then passes it.
  while (size() + bytes(make(`old-${index}`)) <= LEDGER_MAX_BYTES) {
    assert.equal(appendLedger(folder, [make(`old-${index}`)]), true);
    index += 1;
  }
  assert.ok(size() + bytes(make('newest-row-x')) > LEDGER_MAX_BYTES);
  assert.equal(appendLedger(folder, [make('newest-row-x')]), true);
  const branches = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).branch);
  assert.ok(statSync(file).size <= LEDGER_MAX_BYTES, `${statSync(file).size} bytes`);
  assert.equal(branches.at(-1), 'newest-row-x');
  assert.equal(branches.at(-2), `old-${index - 1}`, 'the newest old rows stay');
  assert.ok(!branches.includes('old-0'), 'the oldest go');
  assert.ok(statSync(file).size <= LEDGER_MAX_BYTES / 2 + 1024, 'compacted to about half the cap');
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a ledger two racing appends pushed past the cap is compacted on the next write, not left unwritable', { skip: WITHOUT_POSIX }, () => {
  const folder = sessionFolder(path.join(ROOT, 'unit-state'), 'unit-over-cap', { checkouts: [] });
  const file = path.join(folder, 'prs.jsonl');
  const make = (branch) => ({ at: 'T', agentId: null, kind: 'pushed', forge: 'github', host: 'github.com', path: 'acme/widgets', number: null, branch, cwd: ROOT });
  const line = (branch) => `${JSON.stringify(make(branch))}\n`;
  let text = '';
  for (let index = 0; Buffer.byteLength(text) < LEDGER_MAX_BYTES + 300; index += 1) text += line(`old-${index}`);
  // Cut to exactly 300 bytes past the cap, so the tail read starts inside a line.
  text = text.slice(Buffer.byteLength(text) - LEDGER_MAX_BYTES - 300);
  writeFileSync(file, text, { mode: 0o600 });
  assert.equal(statSync(file).size, LEDGER_MAX_BYTES + 300);
  assert.equal(appendLedger(folder, [make('after-the-race')]), true, 'the over-cap ledger takes the row');
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((each) => JSON.parse(each));
  assert.equal(rows.at(-1).branch, 'after-the-race', 'the row reads back');
  assert.ok(statSync(file).size <= LEDGER_MAX_BYTES, `${statSync(file).size} bytes`);
});

// The code of a file, without its comment lines and its text after ` // `.
const code = (text) => text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/u.test(line)).map((line) => line.replace(/\s\/\/ .*$/u, '')).join('\n');
const FORGE_WORDS = /github|gitlab|graphql|statusCheckRollup|['"`]gh['"`]/iu;

test('the forge seam: session-prs.mjs and the hook name no forge; the gh reading sits in the forge-keyed rule', () => {
  for (const file of ['lib/session-prs.mjs', 'lib/git-push.mjs']) assert.doesNotMatch(code(readFileSync(path.join(PLUGIN, file), 'utf8')), FORGE_WORDS, file);
  // The hook names the rule's module path to load it, and nothing else of a forge.
  const hook = code(readFileSync(HOOK, 'utf8')).replace(/import\('\.\.\/lib\/rules\/[\w-]+\/session-calls\.mjs'\)/gu, '');
  assert.doesNotMatch(hook, FORGE_WORDS);
  const rule = readFileSync(path.join(PLUGIN, 'lib/rules/github/session-calls.mjs'), 'utf8');
  assert.match(rule, /GH_REPO/u);
  assert.doesNotMatch(code(rule), /\b(?:spawn|spawnSync|execFile|execSync|runGit|runGh|forgeFor)\(/u, 'the rule runs nothing');
});

test('the PostToolUse Bash group comes last in hooks.json, so the tracker hooks keep their trust keys', () => {
  const { hooks } = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8'));
  const last = hooks.PostToolUse.at(-1);
  assert.equal(last.matcher, 'Bash');
  assert.deepEqual(last.hooks.map(({ command }) => command), ['node "$CLAUDE_PLUGIN_ROOT/scripts/hook-bash-post.mjs"']);
  assert.ok(!JSON.stringify(hooks.PostToolUseFailure ?? []).includes('hook-bash-post.mjs'), 'no row for a call that failed');
});

// A project checkout with one commit and a worktree of `branch`, under `parent` (a folder that may be reached by a
// symlink), whose origin is `origin` or none. `tree` is the worktree's folder as the command spelled it, `listed` its
// path as `git worktree list` prints it.
let worktreeRepos = 0;
function worktreeRepo(branch, { origin = 'git@github.com:acme/widgets.git', parent = ROOT, config = [] } = {}) {
  worktreeRepos += 1;
  const dir = path.join(parent, `wt-${worktreeRepos}`);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const env = { ...ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => {
    const ran = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(ran.status, 0, `${args.join(' ')}: ${ran.stderr}`);
    return ran.stdout;
  };
  git('init', '-q', '-b', 'main');
  for (const [key, value] of config) git('config', key, value);
  if (origin) git('remote', 'add', 'origin', origin);
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  const tree = path.join(parent, `wt-${worktreeRepos}-tree`);
  git('worktree', 'add', '-q', '-b', branch, tree);
  const listed = git('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))[1];
  return { dir, tree, listed };
}

// The line `aidrian worktree new` prints when it created the worktree `tree` of `branch`, and when it refused.
const createdLine = (branch, tree) => JSON.stringify({ status: 'created', worktree_path: tree, branch, branch_mode: 'new', base: 'main', base_sha: 'f'.repeat(40), bootstrap: null });
const blockedLine = (branch) => JSON.stringify({ status: 'blocked', phase: 'validate-branch', reason: `${branch} is checked out in /x`, next_step: 'Work in /x.' });

// The rows the hook appended to the session's links.jsonl, in each project's state folder, for `command` run in `cwd`
// with `stdout`, by the project id they were filed under.
// The hook runs with Date.now stepping 1 ms each read, so the links' 1 s budget (hook-bash-post.mjs LINKS_BUDGET_MS),
// which a loaded machine spends on git's start-ups alone, holds for the reads of one line however slowly they run: these
// tests check which rows land where, and the stalled-git tests below check the budget on the real clock. A clock that
// steps, not one that stands, still ends a lock's wait (lib/session-folder.mjs exclusive).
async function linkRowsByProject(command, cwd, { stdout = '', session = nextSession(), env = {} } = {}) {
  let clock = Date.now();
  const stepped = mock.method(Date, 'now', () => (clock += 1));
  try {
    await runHook(payload(command, { cwd, session, stdout }), env);
  } finally {
    stepped.mock.restore();
  }
  const projects = path.join(STATE, 'aidrian/projects');
  return Object.fromEntries(readdirSync(projects).map((id) => [id, path.join(projects, id, 'sessions', session, 'links.jsonl')]).filter(([, file]) => existsSync(file))
    .map(([id, file]) => [id, readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))]));
}
const linkRows = async (command, cwd, options) => Object.values(await linkRowsByProject(command, cwd, options)).flat();

test('aidrian worktree new records one links row under the payload`s session: its branch, git`s path, and origin', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree, listed } = worktreeRepo('feat/wt');
  const [only, ...more] = await linkRows('aidrian worktree new feat/wt', dir, { stdout: `${createdLine('feat/wt', tree)}\n` });
  assert.deepEqual(more, []);
  assert.deepEqual({ ...only, at: 'x' }, { at: 'x', kind: 'worktree', host: 'github.com', path: 'acme/widgets', branch: 'feat/wt', cwd: listed });
  assert.equal((await linkRows('aidrian worktree new feat/wt --base origin/main', dir, { stdout: `${createdLine('feat/wt', tree)}\n` })).length, 1);
  const none = worktreeRepo('feat/no-origin', { origin: null });
  assert.deepEqual((await linkRows('aidrian worktree new feat/no-origin', none.dir, { stdout: createdLine('feat/no-origin', none.tree) })).map(({ host, path: repo }) => [host, repo]), [[null, null]]);
});

test('a shell-filled branch, an option, --plan, or a branch git lists no worktree for records no links row', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree } = worktreeRepo('feat/quiet');
  for (const command of ['aidrian worktree new "$B"', 'aidrian worktree new -x', 'aidrian worktree new feat/quiet --plan', 'aidrian worktree new feat/never']) {
    assert.deepEqual(await linkRows(command, dir, { stdout: `${createdLine('feat/quiet', tree)}\n${createdLine('feat/never', tree)}\n` }), [], command);
  }
});

test('a worktree the call did not create records no links row: no result, a refusal, a skipped call, or another path', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree } = worktreeRepo('feat/existing');
  const cases = [
    ['aidrian worktree new feat/existing', ''],
    ['aidrian worktree new feat/existing', `${blockedLine('feat/existing')}\n`],
    ['false && aidrian worktree new feat/existing', ''],
    ['aidrian worktree new feat/existing', `${createdLine('feat/existing', path.join(ROOT, 'somewhere-else'))}\n`],
    ['aidrian worktree new main', `${createdLine('main', dir)}\n`],
    ['aidrian worktree new feat/existing', `{"status":"created","branch":"feat/existing","worktree_path":"relative/tree"}\n`],
    // Another command's output: a saved result printed beside a skipped or refused call claims nothing.
    [`echo '${createdLine('feat/existing', tree)}'; aidrian worktree new feat/existing`, `${createdLine('feat/existing', tree)}\n`],
    ['false && aidrian worktree new feat/existing; cat saved.json', `${createdLine('feat/existing', tree)}\n`],
    // A call that printed nothing, then a command that runs anyway and prints a saved result: not the call's own.
    ['aidrian worktree new feat/existing; cat saved.json', `${createdLine('feat/existing', tree)}\n`],
    ['aidrian worktree new feat/existing || cat saved.json', `${createdLine('feat/existing', tree)}\n`],
    // A refused call, and the saved result of the next call's branch: that place is the refusal's.
    ['aidrian worktree new feat/other && aidrian worktree new feat/existing', `${blockedLine('feat/other')}\n`],
    // A command after the calls that runs even when a call failed, so a saved result can take a call's place.
    ['aidrian worktree new feat/existing && npm test; cat saved.json', `${createdLine('feat/existing', tree)}\n`],
    ['aidrian worktree new feat/existing && npm test || cat saved.json', `${createdLine('feat/existing', tree)}\n`],
    ['aidrian worktree new feat/other && aidrian worktree new feat/existing && npm test || cat saved-b.json', `${blockedLine('feat/other')}\n${createdLine('feat/existing', tree)}\n`],
    [`aidrian worktree new feat/existing <<'EOF'\nbody\nEOF\ncat saved.json`, `${createdLine('feat/existing', tree)}\n`],
    // A relative cd: the payload may name the folder the line started in or the one it ended in.
    ['cd sub && aidrian worktree new feat/existing', `${createdLine('feat/existing', tree)}\n`],
  ];
  for (const [command, stdout] of cases) assert.deepEqual(await linkRows(command, dir, { stdout }), [], `${command} printing ${stdout || 'nothing'}`);
  assert.equal((await linkRows('aidrian worktree new feat/existing', dir, { stdout: `output before\n${createdLine('feat/existing', tree)}\n` })).length, 1, 'the created result, among other lines');
});

test('a created result is recorded when other commands share its line: one after it, or a second creation', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree, listed } = worktreeRepo('feat/first');
  const second = path.join(ROOT, `wt-${worktreeRepos}-second`);
  assert.equal(spawnSync('git', ['worktree', 'add', '-q', '-b', 'feat/second', second], { cwd: dir, env: ENV }).status, 0);
  const secondListed = realpathSync(second);
  const branches = (rows) => rows.map(({ branch, cwd }) => [branch, cwd]);
  assert.deepEqual(branches(await linkRows('aidrian worktree new feat/first && npm test', dir, { stdout: `${createdLine('feat/first', tree)}\ntest output\n` })), [['feat/first', listed]]);
  const both = await linkRows('aidrian worktree new feat/first && aidrian worktree new feat/second && npm test', dir, { stdout: `${createdLine('feat/first', tree)}\n${createdLine('feat/second', second)}\nok\n` });
  assert.deepEqual(branches(both), [['feat/first', listed], ['feat/second', secondListed]], 'two creations, in order');
  // An echoed result of an existing worktree, before or after a call: never that call's own result.
  assert.deepEqual(await linkRows(`echo '${createdLine('feat/first', tree)}' && aidrian worktree new feat/first && npm test`, dir, { stdout: `${createdLine('feat/first', tree)}\n${blockedLine('feat/first')}\n` }), []);
  assert.deepEqual(await linkRows(`aidrian worktree new feat/first; echo '${createdLine('feat/first', tree)}'`, dir, { stdout: `${createdLine('feat/first', tree)}\n` }), []);
});

test('a create whose output went through a filter records its link, and one the filter dropped records none', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree, listed } = worktreeRepo('feat/filtered');
  const branches = (rows) => rows.map(({ branch, cwd }) => [branch, cwd]);
  // The shape an orchestrating session writes to keep a long bootstrap out of its context, and the one this fix is for.
  assert.deepEqual(branches(await linkRows(`cd ${dir} && aidrian worktree new feat/filtered --base origin/main 2>&1 | tail -15`, dir,
    { stdout: `${createdLine('feat/filtered', tree)}\n` })), [['feat/filtered', listed]], 'tail kept the one line the command prints');
  assert.deepEqual(await linkRows('aidrian worktree new feat/filtered | grep -v status', dir, { stdout: 'nothing of it\n' }), [],
    'a filter that dropped the result records nothing, as a redirection does');
  assert.deepEqual(await linkRows('aidrian worktree new feat/filtered > out.json', dir, { stdout: `${createdLine('feat/filtered', tree)}\n` }), [],
    'its own output redirected elsewhere: the result reaches no output this hook reads');
});

test('two calls on one line in two projects: each row lands in its own project`s session folder', { skip: WITHOUT_POSIX }, async () => {
  const here = worktreeRepo('feat/here-call');
  const there = worktreeRepo('feat/there-call', { origin: 'git@github.com:acme/there.git' });
  const command = `aidrian worktree new feat/here-call && env -C ${there.dir} aidrian worktree new feat/there-call && npm test`;
  const byProject = await linkRowsByProject(command, here.dir, { stdout: `${createdLine('feat/here-call', here.tree)}\n${createdLine('feat/there-call', there.tree)}\nok\n` });
  const idOf = (dir) => path.basename(stateDir(findProject(dir)));
  assert.deepEqual(Object.keys(byProject).sort(), [idOf(here.dir), idOf(there.dir)].sort(), 'one session folder each');
  assert.deepEqual(byProject[idOf(here.dir)].map(({ branch, cwd, path: repo }) => [branch, cwd, repo]), [['feat/here-call', here.listed, 'acme/widgets']]);
  assert.deepEqual(byProject[idOf(there.dir)].map(({ branch, cwd, path: repo }) => [branch, cwd, repo]), [['feat/there-call', there.listed, 'acme/there']]);
});

test('a worktree made after a cd is filed in the project of that folder, with its own checkout`s path', { skip: WITHOUT_POSIX }, async () => {
  const here = worktreeRepo('feat/here');
  const there = worktreeRepo('feat/there', { origin: 'git@github.com:acme/there.git' });
  const byProject = await linkRowsByProject(`cd ${there.dir} && aidrian worktree new feat/there`, here.dir, { stdout: `${createdLine('feat/there', there.tree)}\n` });
  const filed = Object.values(byProject);
  assert.equal(filed.length, 1, 'one project`s session folder');
  assert.deepEqual(filed[0].map(({ branch, cwd, path: repo }) => [branch, cwd, repo]), [['feat/there', there.listed, 'acme/there']]);
  assert.equal(stateDir(findProject(there.dir)).endsWith(Object.keys(byProject)[0]), true, 'filed under the project the command ran in');
  assert.deepEqual(await linkRows(`cd /tmp && aidrian worktree new feat/here`, here.dir, { stdout: `${createdLine('feat/here', here.tree)}\n` }), [], 'a folder with no project records nothing');
  const same = worktreeRepo('feat/same');
  assert.deepEqual(await linkRows(`cd ${there.dir} && aidrian worktree new feat/same`, same.dir, { stdout: `${createdLine('feat/same', same.tree)}\n` }), [], 'the payload`s project is not looked up');
});

test('in a checkout under a symlinked folder, the row`s cwd is the path git worktree list prints', { skip: WITHOUT_POSIX }, async () => {
  const real = path.join(ROOT, 'real-parent');
  mkdirSync(real);
  const linked = path.join(ROOT, 'linked-parent');
  symlinkSync(real, linked);
  const { dir, tree, listed } = worktreeRepo('feat/linked', { parent: linked });
  const [row] = await linkRows('aidrian worktree new feat/linked', dir, { stdout: createdLine('feat/linked', tree) });
  assert.equal(row.cwd, listed);
});

test('a rewritten origin is recorded as the snapshot`s remotes read it, with no insteadOf applied', { skip: WITHOUT_POSIX }, async () => {
  const { dir, tree } = worktreeRepo('feat/short', { origin: 'gh:acme/widgets', config: [['url.git@github.com:.insteadOf', 'gh:']] });
  const [row] = await linkRows('aidrian worktree new feat/short', dir, { stdout: createdLine('feat/short', tree) });
  assert.deepEqual([row.host, row.path], [remoteRepos(dir)[0].host, remoteRepos(dir)[0].path]);
  assert.deepEqual([row.host, row.path], ['gh', 'acme/widgets']);
});

test('a git that stalls, on the links` own list or on the session folder`s checkout list, costs the links` 1 s budget at most', { skip: WITHOUT_POSIX, timeout: 120_000 }, async () => {
  const { dir, tree } = worktreeRepo('feat/slow');
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).stdout.trim();
  // `git -C <main> worktree list` is the links' list; a plain `git worktree list` is the session folder's checkout list,
  // which the links read after it. `none` proves that neither fixture branch activates without a match.
  const run = async (name, pattern, expected) => {
    const bin = path.join(ROOT, `stalling-git-${name}`);
    const marker = path.join(bin, 'stalled');
    mkdirSync(bin, { recursive: true });
    // Match after the hardening options, but forward every original argument to real Git on a miss.
    // A shell function gives the matcher its own positional arguments; optional -C remains part of the pattern.
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh
stall() {
  while [ "$1" = "-c" ] && [ "$#" -ge 2 ]; do shift 2; done
  case "$*" in ${pattern}) printf 'started\\n' > '${marker}'; exec sleep 30;; esac
}
stall "$@"
exec "${realGit}" "$@"
`);
    chmodSync(path.join(bin, 'git'), 0o755);
    const input = payload('aidrian worktree new feat/slow', { cwd: dir, stdout: `${createdLine('feat/slow', tree)}\n` });
    const observed = [];
    // Preparation consumes deterministic ticks, as linkRowsByProject does above. The target still waits on
    // spawnSync's real native timer; charge its real monotonic duration back to the shared budget afterward.
    let clock = Date.now();
    const stepped = mock.method(Date, 'now', () => (clock += 1));
    const realSpawn = spawnSync;
    const observe = (program, args, options) => {
      const target = program === 'git' && args.includes('worktree') && args.includes('list') && (name === 'links-list') === args.includes('-C') && name !== 'none';
      const started = performance.now();
      // process-proof: the real sleeper must be killed by the supplied Git timeout and signal, not a simulated result.
      const result = realSpawn(program, args, options);
      if (target) {
        clock += Math.ceil(performance.now() - started);
        observed.push({ args, cwd: options.cwd, timeout: options.timeout, killSignal: options.killSignal,
          error: result.error?.code, status: result.status, signal: result.signal });
      }
      return result;
    };
    // listWorktrees uses Node directly; projectCheckouts uses git.mjs. Observe both without double-delegating.
    const spawning = mock.method(childProcess, 'spawnSync', observe);
    syncBuiltinESMExports();
    stubGitSpawn(observe);
    let ran;
    try {
      ran = await hookCall(HOOK, { input: JSON.stringify(input), cwd: dir, env: { ...ENV, PATH: `${bin}${path.delimiter}${ENV.PATH}` } });
    } finally {
      stubGitSpawn();
      spawning.mock.restore();
      syncBuiltinESMExports();
      stepped.mock.restore();
    }
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', ''], name);
    assert.deepEqual(observed.map(({ args, cwd }) => ({ args, cwd })), expected, `${name}: exact stalled calls`);
    for (const call of observed) {
      assert.ok(call.timeout > 0 && call.timeout <= 1000, `${name}: supplied timeout ${call.timeout}`);
      assert.equal(call.killSignal, 'SIGKILL', `${name}: requested signal`);
      assert.deepEqual([call.error, call.status, call.signal], ['ETIMEDOUT', null, 'SIGKILL'], `${name}: actual timeout`);
    }
    assert.equal(existsSync(marker), name !== 'none', `${name}: the intended stall executed`);
    if (name !== 'none') assert.equal(readFileSync(marker, 'utf8'), 'started\n');
  };
  await run('none', 'no-such-call', []);
  for (const [name, pattern] of [['checkout-list', '"worktree list"*'], ['links-list', '"-C "*"worktree list"*']]) {
    const args = name === 'links-list' ? ['-C', dir, 'worktree', 'list', '--porcelain'] : ['worktree', 'list', '--porcelain'];
    await run(name, pattern, [{ args: hardenedArgs(args), cwd: name === 'links-list' ? undefined : dir }]);
  }
});

test('project discovery`s tracked-file check of a local switch runs inside the links` budget, and the ledger row is written', { skip: WITHOUT_POSIX }, () => {
  const here = worktreeRepo('feat/home');
  // The worktree is made in another project, whose main checkout's local file sets a value only an untracked file keeps,
  // so finding that project asks git whether it tracks the file.
  const there = worktreeRepo('feat/made-there');
  writeFileSync(path.join(there.dir, '.aidrian.local.json'), JSON.stringify({ review: { productFeedback: { auto: true } } }));
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).stdout.trim();
  const command = `cd ${there.dir} && aidrian worktree new feat/made-there && gh pr view 12`;
  const timed = (name, pattern) => {
    const bin = path.join(ROOT, `stalling-git-local-${name}`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in ${pattern}) exec sleep 30;; esac\nexec ${realGit} "$@"\n`);
    chmodSync(path.join(bin, 'git'), 0o755);
    const session = nextSession();
    const input = payload(command, { cwd: here.dir, session, stdout: `${createdLine('feat/made-there', there.tree)}\nx\n` });
    const started = Date.now();
    const ran = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: { ...ENV, PATH: `${bin}${path.delimiter}${ENV.PATH}` }, timeout: 15_000 });
    const took = Date.now() - started;
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', ''], name);
    const ledger = ledgerFiles(session).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n')).map((line) => JSON.parse(line));
    assert.deepEqual(ledger.map(({ kind, number }) => [kind, number]), [['touched', 12]], `${name}: the ledger row`);
    return took;
  };
  // The fastest of three runs that stall nothing, so one slow run under machine load does not hide a stall.
  const baseline = Math.min(...[1, 2, 3].map(() => timed('none', 'no-such-call')));
  const over = timed('ls-files', '*"ls-files"*') - baseline;
  // Git's own 2 s limit on that check would show as about 2 s over; the links' budget as 1 s at most.
  assert.ok(over < 1500, `the stalled tracked-file check cost ${over} ms over the ${baseline} ms baseline, past the links budget`);
});

test('the ledger row of a call is written before its links are looked at, and apart from them', { skip: WITHOUT_POSIX }, async () => {
  const { dir } = worktreeRepo('feat/both');
  const session = nextSession();
  // A pull request and a worktree on one line: the pull request prints first, so the worktree's result has no known
  // place and it records nothing, and the pull request records its touched row all the same.
  await runHook(payload('gh pr view 12 && aidrian worktree new feat/both', { cwd: dir, session, stdout: 'x' }));
  const ledger = ledgerFiles(session).flatMap((file) => readFileSync(file, 'utf8').trim().split('\n')).map((line) => JSON.parse(line));
  assert.deepEqual(ledger.map(({ kind, number }) => [kind, number]), [['touched', 12]]);
});

test('origin is read in the checkout the command ran in, so a worktree-specific origin is recorded', { skip: WITHOUT_POSIX }, async () => {
  // Origin set only in the linked checkout's own config: the main checkout has none.
  const { dir } = worktreeRepo('feat/linked-origin', { origin: null, config: [['extensions.worktreeConfig', 'true']] });
  const linked = path.join(ROOT, `wt-${worktreeRepos}-own`);
  const env = { ...ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, env, encoding: 'utf8' }).status, 0, args.join(' '));
  git(dir, 'worktree', 'add', '-q', '-b', 'feat/session-home', linked);
  git(linked, 'config', '--worktree', 'remote.origin.url', 'git@github.com:acme/fork.git');
  const tree = path.join(ROOT, `wt-${worktreeRepos}-made`);
  git(dir, 'worktree', 'add', '-q', '-b', 'feat/made-here', tree);
  const [row] = await linkRows('aidrian worktree new feat/made-here', linked, { stdout: createdLine('feat/made-here', tree) });
  assert.deepEqual([row?.host, row?.path], ['github.com', 'acme/fork']);
});

// The `call_actions` row (docs/dispatch-log.md#call_actions-what-a-shell-call-did-for-the-merge-hand-back-check): on a
// host whose transcript the Stop hook does not read, the merge hand-back actions of the call, read through the host's
// own exit. A project of its own, with its dispatch log in its state folder; it needs no remote, as the row names none.
function handBackProject(name) {
  const dir = path.join(ROOT, name);
  const state = path.join(ROOT, `${name}-state`);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  const log = path.join(state, 'dispatch-log.jsonl');
  const rows = (event) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
    .filter((row) => row.event === event);
  // An OpenCode shell call, as the bridge delivers it (test/fixtures/hosts/opencode/bash-post.json).
  const opencode = (session, command, output, { exitCode = 0, status = 'completed', agent } = {}) => hookCall(HOOK, {
    cwd: dir, env: { ...ENV, CLAUDECODE: '', OPENCODE: '1' }, input: JSON.stringify({ hook_event_name: 'PostToolUse',
      opencode: { version: '2.7.0' }, session_id: session, cwd: dir, tool_name: 'shell', ...(agent ? { agent_id: agent } : {}),
      tool_input: { command }, tool_response: { output: { output, exitCode }, content: [], metadata: { status } }, tool_use_id: 'call_1' }) });
  // Codex's PostToolUse payload of a Bash call (test/fixtures/hosts/codex/bash-post.json): the output is one string.
  const codex = (session, command, output) => hookCall(HOOK, { cwd: dir, env: { ...ENV, CLAUDECODE: '', OPENCODE: '' },
    input: JSON.stringify({ session_id: session, turn_id: 'turn-1', transcript_path: null, cwd: dir, hook_event_name: 'PostToolUse',
      model: 'gpt-5.5', permission_mode: 'default', tool_name: 'Bash', tool_input: { command }, tool_response: output, tool_use_id: 'call_1' }) });
  return { dir, log, rows, opencode, codex };
}

const HAND_BACK_LINE = 'aidrian pr auto-merge 401 --check && aidrian pr file-residuals 1450 --security --brief && git push origin HEAD && gh pr merge 12 --squash';
const HAND_BACK_OUTPUT = 'auto-merge off for #401: it changes "AGENTS.md", which instructs AI sessions\n{"status":"brief"}\n';
const GATE_ACTION = { kind: 'gate', pr: 401, path: 'AGENTS.md', plain: true };

test('an OpenCode call that completed with exit 0 records its gate verdict, filing, push and merge in a call_actions row', async () => {
  const p = handBackProject('handback-credited');
  await p.opencode('ses_credit', HAND_BACK_LINE, HAND_BACK_OUTPUT);
  const [row, ...rest] = p.rows('call_actions');
  assert.deepEqual(rest, []);
  assert.deepEqual({ ...row, ts: typeof row.ts }, { event: 'call_actions', ts: 'string', session_id: 'ses_credit', main_thread: true, actions: [
    GATE_ACTION, { kind: 'filing', filing: 'file-residuals', pr: 1450, security: true, repo: null }, { kind: 'push' }, { kind: 'merge', pr: 12 },
  ] });
  assert.ok(Number.isFinite(Date.parse(row.ts)));
});

test('an OpenCode call that did not complete, one that exited nonzero, and a Codex call credit no filing, push or merge, and keep the gate verdict', async () => {
  const p = handBackProject('handback-uncredited');
  await p.opencode('ses_not_completed', HAND_BACK_LINE, HAND_BACK_OUTPUT, { status: 'error' });
  await p.opencode('ses_nonzero', HAND_BACK_LINE, HAND_BACK_OUTPUT, { exitCode: 1 });
  await p.codex('ses_codex', HAND_BACK_LINE, HAND_BACK_OUTPUT);
  assert.deepEqual(p.rows('call_actions').map(({ session_id: session, actions }) => [session, actions]), [
    ['ses_not_completed', [GATE_ACTION]], ['ses_nonzero', [GATE_ACTION]], ['ses_codex', [GATE_ACTION]],
  ]);
});

test('a subagent`s call records main_thread false, a call with no hand-back action records no row, and Claude Code records none', async () => {
  const p = handBackProject('handback-scope');
  await p.opencode('ses_root', 'gh pr merge 12 --squash', 'ok', { agent: 'sub-1' });
  assert.deepEqual(p.rows('call_actions').map(({ main_thread: main, actions }) => [main, actions]), [[false, [{ kind: 'merge', pr: 12 }]]]);
  await p.opencode('ses_none', 'gh pr view 12', 'title');
  await p.opencode('ses_none', 'git push --dry-run origin HEAD', 'ok');
  // Claude Code's PostToolUse payload of a Bash call: its transcript is folded instead.
  await hookCall(HOOK, { cwd: p.dir, env: ENV, input: JSON.stringify({ session_id: 'claude-1', transcript_path: path.join(p.dir, 'none.jsonl'),
    cwd: p.dir, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr merge 12 --squash' },
    tool_response: { stdout: 'ok', stderr: '', interrupted: false } }) });
  assert.deepEqual(p.rows('call_actions').map(({ session_id: session }) => session), ['ses_root']);
});

test('a draft create beside a merge writes the draft row as before and the merge in its own row; a draft alone writes no call_actions row', async () => {
  const p = handBackProject('handback-draft');
  const url = 'https://github.com/acme/widgets/pull/12';
  await p.opencode('ses_draft', 'gh pr create --draft --title t --body-file b.md', `Creating draft pull request\n\n${url}\n`);
  assert.deepEqual(p.rows('call_actions'), []);
  await p.opencode('ses_both', 'gh pr create --draft --title t --body-file b.md && gh pr merge 13 --squash', `${url}\n`);
  const strip = ({ ts, ...row }) => row;
  assert.deepEqual(p.rows('draft_opened').map(strip), ['ses_draft', 'ses_both'].map((session) =>
    ({ event: 'draft_opened', session_id: session, main_thread: true, repo: 'acme/widgets', pr: 12 })));
  assert.deepEqual(p.rows('call_actions').map(strip), [{ event: 'call_actions', session_id: 'ses_both', main_thread: true, actions: [{ kind: 'merge', pr: 13 }] }]);
});
