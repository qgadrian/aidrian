// A session no Human attends never writes a host's credential store (lib/unattended-write.mjs userRefused, STORES):
// the logins, provider keys and local service state the next session of that host reads as its own. The rule is one
// rule over every host, read from each adapter's `credentialStores` (lib/hosts/index.mjs), and it is no transcript
// rule: nothing in a store is proof that a Human typed, so its refusal never says so.
//
// The places decide nothing here, which is why the rule stands on its own. `CODEX_HOME` and `OPENCODE_CONFIG_DIR` name
// a folder their host reads its login and its config from, and a person may point either at a folder of the checkout
// they work in; before this rule such a store lay inside the session's own worktree, the one place every other rule
// lets a write through, and both the file tools and the shell wrote it. A store under a dot entry of the account's home
// folder is refused by the home dot rule anyway, and this rule defers to it there, since that message names how to read
// a file there, which a session reading its own saved output beside a store needs.
//
// The write guard runs unconditionally on Claude Code and Codex and under `sessionGuards: true` on OpenCode
// (docs/hooks.md, the agent gates row), so the reachable shape is a guarded Claude Code or Codex session writing
// another host's store in the same account's home. Every read here is in the test's process but the hook runs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { credentialStores } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { markUnattended, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { unattendedPlaces, unattendedWriteDenial } from '../plugins/aidrian/lib/unattended-write.mjs';

import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const SESSION = 'feed00aa-0000-4000-8000-0000000000aa';
// What a refusal must say, and what it must never say instead.
const STORE = /a host's credential store, the logins and local service state a later session of that host reads as its own/u;
const TRANSCRIPT = /transcript/iu;
// The rule the guard already had for a store under a dot entry of the account's home folder, which this one defers to.
const HOME_ENTRY = /a dot file or folder of the user's home folder/u;

const gitIn = (dir) => (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' });

const write = (file) => ({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' } });
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

// A project on `main` with a linked worktree the session SESSION started in, marked unattended there, and a home, state,
// temporary and XDG folder of its own. `CODEX_HOME` and `OPENCODE_CONFIG_DIR` name folders of that worktree, as a person
// who keeps a project's host config in the checkout sets them, and `XDG_DATA_HOME` one of the temporary folder.
function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-stores-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [dir, state, home, temp, xdg, worktree] = ['main', 'state', 'home', 'tmp', 'xdg', 'wt'].map((name) => path.join(root, name));
  for (const each of [dir, state, home, temp, xdg]) mkdirSync(each, { recursive: true });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  writeFileSync(path.join(dir, 'README.md'), '# widgets\n');
  const git = gitIn(dir);
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'config');
  git('worktree', 'add', '-q', '-b', 'feat/x', worktree);
  const codex = path.join(worktree, '.codex');
  const opencode = path.join(worktree, 'tools', 'oc');
  for (const each of [codex, opencode, path.join(worktree, 'src')]) mkdirSync(each, { recursive: true });
  const env = {
    ...process.env, XDG_STATE_HOME: path.join(root, 'marks'), XDG_CONFIG_HOME: xdg, XDG_DATA_HOME: path.join(temp, 'share'),
    HOME: home, TMPDIR: temp, CODEX_HOME: codex, OPENCODE_CONFIG_DIR: opencode,
  };
  delete env.GIT_CONFIG_NOSYSTEM;
  delete env.ZDOTDIR;
  assert.ok(markUnattended(SESSION, { root: dir, cwd: worktree, env }));
  const mark = readUnattendedMark(SESSION, { env, home });
  const project = findProject(dir);
  const { config } = loadConfig(project);
  const ask = (input, { held = mark, cwd = worktree } = {}) => unattendedWriteDenial({ session_id: SESSION, cwd, ...input }, config, {
    mark: held,
    env,
    places: () => unattendedPlaces({ cwd, mark: held, project, config, env, home, temp: [temp], own: null, session: SESSION }),
  });
  return { root, dir, state, home, temp, xdg, worktree, codex, opencode, env, mark, project, config, ask };
}

test('an unattended session never writes a host credential store, not even one its own worktree holds', (t) => {
  const fx = fixture(t);
  // Codex reads its login from `CODEX_HOME/auth.json`, OpenCode its config and provider keys from
  // `OPENCODE_CONFIG_DIR`, and its database and service password from the XDG folders. Each lies in a place of this
  // session's: the worktree it started in, or the temporary folder.
  const targets = [
    path.join(fx.codex, 'auth.json'),
    path.join(fx.opencode, 'opencode.json'),
    path.join(fx.opencode, 'opencode.db'),
    path.join(fx.temp, 'share', 'opencode', 'opencode.db'),
  ];
  for (const file of targets) {
    for (const input of [write(file), bash(`printf x > ${file}`), bash(`printf x | tee ${file}`), bash(`cp /dev/null ${file}`), bash(`rm -f ${file}`)]) {
      const denial = fx.ask(input);
      assert.ok(denial, `${input.tool_name} ${input.tool_input.command ?? file}`);
      assert.match(denial.reason, STORE, file);
      assert.doesNotMatch(denial.reason, TRANSCRIPT, `${file}: the ground is the store, never a transcript`);
      assert.match(denial.match, /unattended write to a host's credential store/u, file);
    }
  }
  // The store is in the session's own worktree, so a removal or move of a folder that holds it is refused as well: a
  // store the next session reads is as lost deleted as rewritten.
  for (const command of [`rm -rf ${path.join(fx.worktree, 'tools')}`, `rm -rf ${fx.worktree}`, `mv ${fx.codex} ${path.join(fx.worktree, 'old')}`]) {
    const denial = fx.ask(bash(command));
    assert.ok(denial, command);
    assert.match(denial.reason, STORE, command);
  }
  // And nothing else of the worktree is held: the rule names the stores, not the folders around them.
  for (const file of [path.join(fx.worktree, 'src', 'a.ts'), path.join(fx.worktree, 'tools', 'notes.md'), path.join(fx.temp, 'scratch.txt')]) {
    assert.equal(fx.ask(write(file)), null, file);
    assert.equal(fx.ask(bash(`printf x > ${file}`)), null, file);
  }
});

test('every store each adapter declares is refused, and the one the home dot rule already refuses keeps that rule\'s reason', (t) => {
  const fx = fixture(t);
  const stores = credentialStores({ env: fx.env, home: fx.home });
  assert.ok(stores.includes(path.join(fx.home, '.codex', 'auth.json')), stores.join(', '));
  assert.ok(stores.includes(path.join(fx.home, '.local', 'state', 'opencode')), stores.join(', '));
  assert.ok(stores.includes(path.join(fx.xdg, 'opencode')), stores.join(', '));
  assert.ok(stores.includes(fx.codex) === false && stores.includes(path.join(fx.codex, 'auth.json')), 'the login file, not its folder');
  // Each is refused. Under a dot entry of the account's home folder the home dot rule refuses it anyway, and this rule
  // defers to it: that message names how to read a file there, which a session reading its own saved output beside a
  // store needs. Everywhere else the store rule is the only one that refuses, and it says so.
  for (const store of stores) {
    const file = /\.jsonc?$/u.test(store) ? store : path.join(store, 'opencode.db');
    const dotted = store.startsWith(`${fx.home}${path.sep}.`);
    const denial = fx.ask(write(file));
    assert.ok(denial, file);
    assert.match(denial.reason, dotted ? HOME_ENTRY : STORE, file);
    if (!dotted) assert.doesNotMatch(denial.reason, TRANSCRIPT, file);
  }
  // A hard link to a store that is a file is a second name for it, which the guard meets as the file itself, wherever
  // the link lies.
  const auth = path.join(fx.codex, 'auth.json');
  writeFileSync(auth, '{}\n');
  const alias = path.join(fx.worktree, 'src', 'alias.json');
  linkSync(auth, alias);
  assert.match(fx.ask(write(alias))?.reason ?? '', STORE, 'a hard link to the login file');
  // A pending hold, which a gate files while it starts a session, and a mark that cannot be read keep only the entries
  // refused wherever they lie. A store is one of them: the session may be one a Human opened in another repository,
  // where the same variables name the same stores.
  for (const held of [{ root: fx.dir, cwd: fx.worktree, pending: true }, { root: null }]) {
    for (const store of [path.join(fx.codex, 'auth.json'), path.join(fx.xdg, 'opencode', 'opencode.json'), path.join(fx.opencode, 'opencode.db')]) {
      assert.match(fx.ask(write(store), { held })?.reason ?? '', STORE, `${store} under ${JSON.stringify(held)}`);
    }
  }
});

test('a glob that may reach a store inside the session\'s own worktree is refused by the store it reaches', (t) => {
  const fx = fixture(t);
  for (const command of [`rm -rf ${path.join(fx.worktree, 'tools')}/*`, `rm -rf ${path.join(fx.worktree, 'too*')}`, `rm -rf ${path.join(fx.opencode, '*')}`, `rm -rf ${fx.worktree}/.co*`]) {
    const denial = fx.ask(bash(command));
    assert.ok(denial, command);
    assert.match(denial.reason, STORE, command);
  }
  // A glob of the worktree that reaches no store still runs.
  assert.equal(fx.ask(bash(`rm -rf ${path.join(fx.worktree, 'src')}/*.ts`)), null);
});

test('the agent gate hook refuses the write it is delivered with', async (t) => {
  const fx = fixture(t);
  const run = (input) => hookCall(HOOK, { input: JSON.stringify({ session_id: SESSION, cwd: fx.worktree, ...input }), cwd: fx.worktree, env: fx.env, encoding: 'utf8' });
  const refused = await run(write(path.join(fx.codex, 'auth.json')));
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, STORE);
  assert.doesNotMatch(refused.stderr, TRANSCRIPT);
  const passed = await run(write(path.join(fx.worktree, 'src', 'a.ts')));
  assert.equal(passed.status, 0, passed.stderr);
});
