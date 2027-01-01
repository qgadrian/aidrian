// A session no Human attends never writes a host's credential store (lib/unattended-write.mjs userRefused, STORES):
// the logins, provider keys and local service state the next session of that host reads as its own. The rule is one
// rule over every host, read from each adapter's `credentialStores` (lib/hosts/index.mjs), and it is no transcript
// rule: nothing in a store is proof that a Human typed, so its refusal never says so.
//
// The places decide nothing here, which is why the rule stands on its own. A host reads its login and its config from
// the folder its own variable names, and a person may point that variable at a folder of the checkout they work in;
// before this rule such a store lay inside the session's own worktree, the one place every other rule lets a write
// through, and both the file tools and the shell wrote it, by a literal path and through the variable alike.
//
// The entry always refuses and only its words change (storeWords): where the home dot entry rule would refuse the same
// path anyway it speaks as that rule, whose message names how to read a file there, which a session reading its own
// saved output beside a store needs. It never steps aside, because which rule runs depends on the places: a dotfiles
// checkout under a dot entry of the account home is both, and an entry that stood aside there would leave the write to
// the holder branch, which passes it.
//
// The write guard runs unconditionally on Claude Code and Codex and under `sessionGuards: true` on OpenCode
// (docs/hooks.md, the agent gates row), so the reachable shape is a guarded Claude Code or Codex session writing
// another host's store in the same account's home. Every read here is in the test's process but the hook runs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { hostServiceDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { credentialStores, localServices } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { markUnattended, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { unattendedPlaces, unattendedWriteDenial } from '../plugins/aidrian/lib/unattended-write.mjs';

import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const SESSION = 'feed00aa-0000-4000-8000-0000000000aa';
// What a refusal must say, and what it must never say instead.
const STORE = /a host's credential store, the logins and local service state a later session of that host reads as its own/u;
const HELD = /a folder that holds a host's credential store, whose removal or move takes along the logins and local service state/u;
const TRANSCRIPT = /transcript/iu;
// The rule the guard already had for a path under a dot entry of the account's home folder that no place holds, whose
// words the store entry borrows there, and the two routes those words carry.
const HOME_ENTRY = /a dot file or folder of the user's home folder/u;
const READ_ROUTE = /to read it, use the host's file read tool with an offset and a limit, or `cat`/u;
const SCRATCH_ROUTE = /write scratch files in /u;

// process-proof: the guard reads a repository's checkouts and git folders from real git, so a fixture worktree counts as a place the session may write only when git itself lists it.
const gitIn = (dir) => (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' });

const write = (file) => ({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' } });
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

// A project on `main` with a linked worktree the session SESSION started in, marked unattended there, and a home, state,
// temporary and XDG folder of its own. `CODEX_HOME` and `OPENCODE_CONFIG_DIR` name folders of that worktree, as a person
// who keeps a project's host config in the checkout sets them, and `XDG_DATA_HOME` one of the temporary folder.
// With `dotted`, the checkout and its worktree lie under a dot entry of the account's home folder, as a dotfiles
// repository does: the layout where a target is both a home dot entry and inside a place.
function fixture(t, { dotted = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-stores-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [state, home, temp, xdg] = ['state', 'home', 'tmp', 'xdg'].map((name) => path.join(root, name));
  const dir = dotted ? path.join(home, '.dotfiles') : path.join(root, 'main');
  const worktree = dotted ? path.join(home, '.dotfiles-wt') : path.join(root, 'wt');
  for (const each of [state, home, temp, xdg, dir]) mkdirSync(each, { recursive: true });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  writeFileSync(path.join(dir, 'README.md'), '# widgets\n');
  const git = gitIn(dir);
  // process-proof: placesOf gives no places at all unless git reads the mark's root as a repository, so without a real one here every store would be judged under a limited hold instead of the session's own places.
  git('init', '-q', '-b', 'main');
  // process-proof: git adds no worktree to a repository with no commit, and the store paths under test lie in that worktree.
  git('add', '.');
  // process-proof: the committed .aidrian/config.json is what loadConfig reads for the state folder the places are built from.
  git('commit', '-q', '-m', 'config');
  // process-proof: only a linked worktree git lists satisfies startTop, which is what makes the folder holding the stores a place the session may write, and so this rule the only one that refuses there.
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

// The stores this fixture puts inside a place the session may write, each with a file in it: the login file, the config
// file and the database, and the data store under the temporary folder.
const inPlaces = (fx) => [
  path.join(fx.codex, 'auth.json'),
  path.join(fx.opencode, 'opencode.json'),
  path.join(fx.opencode, 'opencode.db'),
  path.join(fx.temp, 'share', 'opencode', 'opencode.db'),
];
// What the session may still write around them, which the rule must leave alone.
const control = (fx) => [path.join(fx.worktree, 'src', 'a.ts'), path.join(fx.worktree, 'tools', 'notes.md'), path.join(fx.temp, 'scratch.txt')];

test('an unattended session never writes a host credential store, not even one its own worktree holds', (t) => {
  const fx = fixture(t);
  for (const file of inPlaces(fx)) {
    for (const input of [write(file), bash(`printf x > ${file}`), bash(`printf x | tee ${file}`), bash(`cp /dev/null ${file}`), bash(`rm -f ${file}`)]) {
      const denial = fx.ask(input);
      assert.ok(denial, `${input.tool_name} ${input.tool_input.command ?? file}`);
      assert.match(denial.reason, STORE, file);
      assert.doesNotMatch(denial.reason, TRANSCRIPT, `${file}: the ground is the store, never a transcript`);
      assert.match(denial.match, /unattended write to a host's credential store/u, file);
    }
  }
  for (const file of control(fx)) {
    assert.equal(fx.ask(write(file)), null, file);
    assert.equal(fx.ask(bash(`printf x > ${file}`)), null, file);
  }
});

// The entry must not step aside for the home dot entry rule, because that rule runs only after the holder branch, and a
// dotfiles checkout under a dot entry of the account home reaches the holder branch first. The condition that would
// defeat a deferring rule and the condition that makes the rule necessary are the same condition.
test('a store in a checkout under a dot entry of the account home is refused, where the home dot rule never runs', (t) => {
  const fx = fixture(t, { dotted: true });
  assert.ok(fx.worktree.startsWith(`${fx.home}${path.sep}.`), fx.worktree);
  for (const file of inPlaces(fx).slice(0, 3)) {
    for (const input of [write(file), bash(`printf x > ${file}`), bash(`rm -f ${file}`), bash('printf x > "$CODEX_HOME/auth.json"')]) {
      const denial = fx.ask(input);
      assert.ok(denial, `${input.tool_name} ${input.tool_input.command ?? file}`);
      assert.match(denial.reason, STORE, `${file}: ${input.tool_input.command ?? 'Write'}`);
      assert.doesNotMatch(denial.reason, TRANSCRIPT, file);
    }
  }
  // Removing a folder of that checkout which holds a store is refused as a holder, here too.
  assert.match(fx.ask(bash(`rm -rf ${path.join(fx.worktree, 'tools')}`))?.reason ?? '', HELD);
  // The same checkout's ordinary files stay writable: the dot entry above them refuses nothing the holder branch grants.
  for (const file of control(fx).slice(0, 2)) assert.equal(fx.ask(write(file)), null, file);
});

test('every store each adapter declares is refused, and the one the home dot rule would refuse anyway keeps that rule\'s words', (t) => {
  const fx = fixture(t);
  const stores = credentialStores({ env: fx.env, home: fx.home });
  assert.ok(stores.includes(path.join(fx.home, '.codex', 'auth.json')), stores.join(', '));
  assert.ok(stores.includes(path.join(fx.home, '.local', 'state', 'opencode')), stores.join(', '));
  assert.ok(stores.includes(path.join(fx.xdg, 'opencode')), stores.join(', '));
  assert.ok(!stores.includes(fx.codex) && stores.includes(path.join(fx.codex, 'auth.json')), 'the login file, not its folder');
  for (const store of stores) {
    const file = /\.jsonc?$/u.test(store) ? store : path.join(store, 'opencode.db');
    // A store under a dot entry of the account home that no place holds: the home dot rule would refuse it anyway, so
    // the entry speaks as that rule. Anywhere else the store rule is the only one that refuses, and it says so.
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
  assert.equal(fx.ask(bash(`rm -rf ${path.join(fx.worktree, 'src')}/*.ts`)), null, 'a glob of the worktree that reaches no store');
});

// A host's own documentation spells a store through the variable that places it, so that is the form a session writes.
// The guard saw a target it could not place and passed it, while every literal spelling of the same store was refused.
// The variables come from the adapters' stores and the environment (storeVariables), never from a list in shared code.
test('a store named through the variable that places it is refused, as its literal path is', (t) => {
  const fx = fixture(t);
  for (const command of [
    'printf x > "$CODEX_HOME/auth.json"', 'printf x > "${CODEX_HOME}/auth.json"', 'printf x > $CODEX_HOME/auth.json',
    'printf x > "$OPENCODE_CONFIG_DIR/opencode.json"', 'printf x > "$XDG_DATA_HOME/opencode/auth.json"',
    'printf x > "$XDG_STATE_HOME/opencode/service.json"', 'printf x > "$XDG_CONFIG_HOME/opencode/opencode.json"',
  ]) {
    const denial = fx.ask(bash(command));
    assert.ok(denial, command);
    assert.match(denial.reason, STORE, command);
  }
  // Removing the folder a variable names takes the store in it along, and says so.
  assert.match(fx.ask(bash('rm -rf "$CODEX_HOME"'))?.reason ?? '', HELD);
  // A variable that places no store is written out by nothing here: the temporary folder stays writable.
  assert.equal(fx.ask(bash('printf x > "$TMPDIR/scratch.txt"')), null, 'a variable that places no store');
});

// A folder that only holds a store is no store. A session told to remove its own worktree would otherwise read that the
// worktree is a credential store, name no store and get no next action, and most plausibly conclude the guard is wrong.
test('a folder that only holds a store is refused as a holder, naming the store and the next step', (t) => {
  const fx = fixture(t);
  for (const command of [`rm -rf ${fx.worktree}`, `rm -rf ${path.join(fx.worktree, 'tools')}`, `mv ${fx.codex} ${path.join(fx.worktree, 'old')}`]) {
    const denial = fx.ask(bash(command));
    assert.ok(denial, command);
    assert.match(denial.reason, HELD, command);
    assert.doesNotMatch(denial.reason, new RegExp(`${STORE.source}, which`, 'u'), `${command}: the folder holds a store, it is not one`);
    assert.ok(denial.reason.includes(path.join(fx.codex, 'auth.json')) || denial.reason.includes(fx.opencode), `names the store: ${denial.reason}`);
    assert.match(denial.reason, SCRATCH_ROUTE, command);
  }
});

// A host keeps a session's saved tool output beside or inside its store. Where the store falls under a dot entry of the
// account home the borrowed words carry the read route; where a variable puts it elsewhere the store's own words must.
test('the store refusal carries the read and scratch routes wherever the store lies', (t) => {
  const fx = fixture(t);
  const saved = path.join(fx.temp, 'share', 'opencode', 'tool-output', 'tool_1');
  const code = (body) => bash(`python3 - <<'E'\n${body}\nE`);
  for (const input of [
    code(`import json\nd=json.load(open('${saved}'))\nprint(json.dumps([e['id'] for e in d]))`),
    code(`s=open('${saved}').read()\nprint(s[0:9])\nopen('${saved}', 'w').write(s[0:9])`),
  ]) {
    const reason = fx.ask(input)?.reason ?? '';
    assert.match(reason, STORE, input.tool_input.command);
    assert.match(reason, READ_ROUTE, input.tool_input.command);
  }
  assert.match(fx.ask(write(saved))?.reason ?? '', SCRATCH_ROUTE, 'a direct write names where scratch goes');
  // A plain sliced read of its own saved output still runs: this rule refuses writes.
  assert.equal(fx.ask(code(`s=open('${saved}').read()\nprint(s[1900:24000])`)), null, 'a plain sliced read');
});

// The writer builds a pattern from each variable name it is given, so a name holding a regex metacharacter made that
// pattern fail to compile: the library threw, and the hook landed in its clause for an input it cannot read and exited 0
// with no output on the store write it was judging, where a clean environment refuses it with exit 2. Such a name can
// never be written as a variable in a shell command, so filtering to the shell identifier set loses no coverage. No
// session can set the hook's environment, so nothing reaches this through a session; it is here because a documented
// refusal that silently allows is the defect this file has produced once before.
test('a variable whose name a shell could not expand never reaches the writer, and the store write is still refused', async (t) => {
  const fx = fixture(t);
  const store = path.join(fx.codex, 'auth.json');
  for (const name of ['BAD(NAME', 'A+B', 'x[y', 'a*b', 'has space', '1leading']) {
    const env = { ...fx.env, [name]: fx.worktree };
    const command = `printf x > ${store} # ${name}`;
    const ask = (input) => unattendedWriteDenial({ session_id: SESSION, cwd: fx.worktree, ...input }, fx.config, {
      mark: fx.mark,
      env,
      places: () => unattendedPlaces({ cwd: fx.worktree, mark: fx.mark, project: fx.project, config: fx.config, env, home: fx.home, temp: [fx.temp], own: null, session: SESSION }),
    });
    assert.match(ask(bash(command))?.reason ?? '', STORE, name);
  }
  // Through the hook, where the compile failure was silent: the refusal must still be exit 2, not a pass with no output.
  const refused = await hookCall(HOOK, {
    input: JSON.stringify({ session_id: SESSION, cwd: fx.worktree, ...bash(`printf x > ${store} # BAD(NAME`) }),
    cwd: fx.worktree, env: { ...fx.env, 'BAD(NAME': fx.worktree }, encoding: 'utf8',
  });
  assert.equal(refused.status, 2, `exit 0 with stdout ${JSON.stringify(refused.stdout)} is the fail-open path, not a verdict`);
  assert.match(refused.stderr, STORE);
  // A name the shell can expand still reaches the writer: the filter narrows, it does not switch the writer off.
  assert.match(fx.ask(bash('printf x > "$CODEX_HOME/auth.json"'))?.reason ?? '', STORE);
});

test('the agent gate hook refuses the write it is delivered with', async (t) => {
  const fx = fixture(t);
  const run = (input) => hookCall(HOOK, { input: JSON.stringify({ session_id: SESSION, cwd: fx.worktree, ...input }), cwd: fx.worktree, env: fx.env, encoding: 'utf8' });
  const refused = await run(write(path.join(fx.codex, 'auth.json')));
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, STORE);
  assert.doesNotMatch(refused.stderr, TRANSCRIPT);
  const byVariable = await run(bash('printf x > "$CODEX_HOME/auth.json"'));
  assert.equal(byVariable.status, 2, byVariable.stderr);
  assert.match(byVariable.stderr, STORE);
  const passed = await run(write(path.join(fx.worktree, 'src', 'a.ts')));
  assert.equal(passed.status, 0, passed.stderr);
});

// The local service guard (lib/handoff-guard.mjs hostServiceDenial) reads a shell command's whole text, so a session that
// wrote a handoff naming the OpenCode config folder through `cat > file <<'EOF'` was refused as if it read the service's
// password. A quoted heredoc fed to `cat` or `tee` and written to a plain file is data: its body is cut from the raw
// command by the lexer's measured range, and every other byte is still read. Each case below that stays refused keeps a
// condition of that exemption, and the refusal is the hook's verdict, which stops the host running the call at all.
const SERVICE = /OpenCode's local service starts a session no guard holds/u;
const DATA_ROUTES = /to write data that names it, use a file tool, a quoted heredoc to `cat` or `tee`, or return the JSON as the final message/u;

// The fixture's OpenCode config folder (XDG_CONFIG_HOME/opencode), a credential store of the service, and an `ask` of
// the service guard alone, for a session no Human attends, through the Bash tool or, with `tool`, another.
function serviceFixture(t) {
  const fx = fixture(t);
  const store = path.join(fx.xdg, 'opencode');
  const data = `{"note": "the config lives in ${store}/opencode.json"}\n`;
  const ask = (command, tool = 'Bash') => hostServiceDenial({ session_id: SESSION, cwd: fx.worktree, tool_name: tool, tool_input: { command } }, fx.config, { unattended: () => true, env: fx.env, home: fx.home });
  const refused = (command, why = command, tool = 'Bash') => {
    const denial = ask(command, tool);
    assert.match(denial?.reason ?? '', SERVICE, why);
    return denial;
  };
  return { ...fx, store, data, ask, refused };
}

test('a quoted heredoc to cat or tee writes data that names a credential store, through the hook too', async (t) => {
  const fx = serviceFixture(t);
  const handoff = path.join(fx.state, 'dispatch', 'x.json');
  const run = (command) => hookCall(HOOK, { input: JSON.stringify({ session_id: SESSION, cwd: fx.worktree, ...bash(command) }), cwd: fx.worktree, env: fx.env, encoding: 'utf8' });
  for (const command of [
    `cat > ${handoff} <<'EOF'\n${fx.data}EOF`, `tee ${handoff} <<'EOF'\n${fx.data}EOF\n`, `tee -a notes.json <<'EOF'\n${fx.data}EOF`,
    `cat >> notes.json <<"EOF"\n${fx.data}EOF`, `cat > notes.json <<-'EOF'\n\t${fx.data}\tEOF`, `tee -- notes.json <<\\EOF\n${fx.data}EOF`,
    // Standard input named as descriptor 0 is standard input; a `>|` or `>&` inside a quoted name or a comment is no
    // redirection, so it costs the write nothing.
    `cat > notes.json 0<<'EOF'\n${fx.data}EOF`, `cat > 'a>|b.json' <<'EOF'\n${fx.data}EOF`, `tee "a>&b.json" <<'EOF'\n${fx.data}EOF`,
    `cat > notes.json <<'EOF' # not >| nor >& f\n${fx.data}EOF`,
  ]) {
    assert.equal(fx.ask(command), null, command);
    const passed = await run(command);
    assert.equal(passed.status, 0, `${command}\n${passed.stderr}`);
  }
  // The same body read by a shell is refused by the hook, and nothing was written.
  const refused = await run(`bash <<'EOF'\ncat > ${handoff} <<'X'\n${fx.data}X\nEOF`);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, SERVICE);
  assert.ok(!existsSync(handoff), 'the refused call wrote nothing');
});

test('a heredoc a program may run stays refused: a shell, an interpreter, xargs, eval, a substitution, a pipe or a chain', (t) => {
  const fx = serviceFixture(t);
  const body = (open) => `${open}\n${fx.data}EOF`;
  for (const command of [
    body("bash <<'EOF'"), body("sh -s <<'EOF'"), body('zsh <<EOF'),
    body("node <<'EOF'"), body("node - <<'EOF'"), body("python - <<'EOF'"), body("python3 -I - <<'EOF'"), body("perl <<'EOF'"), body("ruby <<'EOF'"),
    body("xargs cat <<'EOF'"), body("xargs -a /dev/stdin sh <<'EOF'"),
    `eval "$(cat <<'EOF'\n${fx.data}EOF\n)"`, `bash -c "$(cat <<'EOF'\n${fx.data}EOF\n)"`, `source <(cat <<'EOF'\n${fx.data}EOF\n)`,
    body("cat <<'EOF' | bash"), body("cat <<'EOF' | node"), body("tee f <<'EOF' | sh"),
    body("cat > f <<'EOF'; bash f"), body("cat > f <<'EOF' && sh f"), body("cat > f <<'EOF' && node f"), body("cat > f <<'EOF' && chmod +x f && ./f"),
    body("cat > f <<'EOF' &"),
  ]) fx.refused(command);
});

test('a heredoc followed by a newline and a command is two commands, and stays refused', (t) => {
  const fx = serviceFixture(t);
  for (const after of ['bash f', 'node f']) fx.refused(`cat > f <<'EOF'\n${fx.data}EOF\n${after}`, after);
});

test('an unquoted or partly quoted delimiter stays refused, and so does a qualifying heredoc beside an unquoted one', (t) => {
  const fx = serviceFixture(t);
  for (const line of ['$(cat $XDG_CONFIG_HOME/opencode/x)', '`ls $XDG_CONFIG_HOME/opencode`', '${XDG_CONFIG_HOME}/opencode/opencode.json']) fx.refused(`cat > f <<EOF\n${line}\nEOF`, line);
  fx.refused(`cat > f <<'E'OF\n${fx.data}EOF`, 'a partly quoted delimiter');
  fx.refused(`cat > f <<"E"OF\n${fx.data}EOF`, 'a partly double-quoted delimiter');
  fx.refused(`cat > f <<'EOF'\n${fx.data}`, 'a heredoc with no terminator');
  // The store is in the quoted body, so only a cut of that body alone, which the unquoted one beside it forbids, lets
  // the call through.
  fx.refused(`cat <<'A' > f <<B\n${fx.data}A\nnothing\nB`, 'a qualifying heredoc beside an unquoted one');
});

test('only the literal cat or tee, with no prefix, wrapper, path or other option, writes data', (t) => {
  const fx = serviceFixture(t);
  for (const program of ['env cat', 'command cat', '/bin/cat', 'FOO=1 cat', 'busybox cat', 'exec cat', 'sudo cat', '"cat"', 'c\\at']) {
    fx.refused(`${program} > f <<'EOF'\n${fx.data}EOF`, program);
  }
  for (const words of ['tee -p f', 'tee -i f', 'tee --append f', 'tee - f', 'cat -u > out', 'cat f > out', 'cat -- f > out']) fx.refused(`${words} <<'EOF'\n${fx.data}EOF`, words);
  // A sink that writes no file prints the body back: no exemption is for that.
  for (const words of ['cat', 'cat --', 'tee', 'tee -a', 'tee --']) fx.refused(`${words} <<'EOF'\n${fx.data}EOF`, `${words} writes no file`);
});

test('a heredoc on another descriptor than standard input stays refused', (t) => {
  const fx = serviceFixture(t);
  for (const open of ["cat > f 3<<'EOF'", "cat <&3 3<<'EOF'", "cat > f 1<<'EOF'", "cat > f {fd}<<'EOF'", "cat > f 00<<'EOF'"]) fx.refused(`${open}\n${fx.data}EOF`, open);
});

test('the body goes only to a plain file: a store, a variable, a descriptor, a device or any other operator stays refused', (t) => {
  const fx = serviceFixture(t);
  for (const write of [`> ${fx.store}/opencode.json`, '> $T', '> "$T"', '>&3', '> /dev/fd/3', '> /proc/self/fd/3', '>| f', '>& f', '>&f', `>& ${fx.worktree}/f`, '> /DEV/fd/3',
    `> ${'../'.repeat(40)}dev/fd/3`, '2> f', '&> f', '< in > f', '> ~/f', '> f*', '<<< x > f', '> >(sh)',
    // zsh's `>!` and `>>!` force-write operators take the `!`, which the lexer reads as the start of the target, so
    // the file zsh opens, `/dev/fd/3` or `f`, is not the `!`-word checked.
    '>!/dev/fd/3', '>>!/dev/fd/3', '>!f', '>>!f', '>! f', '>>! f']) {
    fx.refused(`cat ${write} <<'EOF'\n${fx.data}EOF`, write);
  }
  // The same write to a plain file passes: the cases above are refused for their target, not for the body.
  assert.equal(fx.ask(`cat > f <<'EOF'\n${fx.data}EOF`), null, 'a plain target');
  fx.refused(`tee $T <<'EOF'\n${fx.data}EOF`, 'a variable tee operand');
  fx.refused(`tee !f <<'EOF'\n${fx.data}EOF`, 'a tee operand starting with !');
  // zsh expands a word that starts with `=` to the path of the command it names, so `=node` overwrites node itself.
  fx.refused(`cat > =node <<'EOF'\n${fx.data}EOF`, 'a target zsh expands to a command path');
  fx.refused(`tee =node <<'EOF'\n${fx.data}EOF`, 'a tee operand zsh expands to a command path');
  fx.refused(`tee ${fx.store}/opencode.json <<'EOF'\nplain\nEOF`, 'a store as a tee operand');
});

test('the opaque form of a qualifying write gets no exemption', (t) => {
  const fx = serviceFixture(t);
  fx.refused(`cat > f <<'EOF'\n${fx.data}EOF`, 'PowerShell', 'PowerShell');
});

test('only the body is cut: a store named on the delimiter line, after the terminator, or in a target the body repeats stays refused', (t) => {
  const fx = serviceFixture(t);
  fx.refused(`cat > f <<'EOF' # ${fx.store}\nplain\nEOF`, 'the delimiter line');
  fx.refused(`cat > f <<'EOF'\nplain\nEOF\n# ${fx.store}`, 'after the terminator');
  const target = `${fx.store}/opencode.json`;
  fx.refused(`cat <<'EOF' > ${target}\n${target}\nEOF`, 'a target whose text the body repeats');
});

test('the device form of a service port is refused, and the refusal names the routes for data', (t) => {
  const fx = serviceFixture(t);
  fx.refused("cat > /dev/tcp/127.0.0.1/49374 <<'EOF'\nplain\nEOF");
  fx.refused('exec 3<>/dev/tcp/localhost/49374');
  fx.refused('echo x > /dev/udp/10.0.0.1/49374');
  assert.equal(fx.ask('echo x > /dev/tcp/127.0.0.1/493740'), null, 'another port');
  fx.refused("bash -c 'cat </dev/tcp/localhost/49374'", 'a device path after a quote and a redirect');
  fx.refused('(exec 3<>/dev/udp/localhost/49374)', 'a device path in a subshell');
  // `$'...'` and `$"..."` are literal words to the shell: the path inside starts a word after the `$`.
  fx.refused("cat <$'/dev/tcp/localhost/49374'", 'an ANSI-C quoted device path after a redirect');
  fx.refused('echo x > $"/dev/udp/localhost/49374"', 'a locale quoted device path after a redirect and a space');
  fx.refused("exec 3<> $'/dev/tcp/localhost/49374'", 'an ANSI-C quoted device path as its own word');
  // The shell reads a device path as written: a further `.` component or a doubled slash names no socket.
  assert.equal(fx.ask('ls /dev/tcp/demo/49374/.'), null, 'a tcp port followed by a dot component');
  assert.equal(fx.ask('ls /dev/udp/demo/49374/./'), null, 'a udp port followed by a dot component and a slash');
  // A device path counts only from its root at a word's start, to the whole port as its last component.
  assert.equal(fx.ask('echo ./fixtures/dev/tcp/demo/49374-report.txt'), null, 'an ordinary tcp path');
  assert.equal(fx.ask('cat docs/dev/udp/demo/49374/README.md'), null, 'an ordinary udp path');
  assert.equal(fx.ask('ls ./fixtures/dev/tcp/demo/49374'), null, 'a tcp device name inside a relative path');
  assert.equal(fx.ask('ls /tmp/fixtures/dev/udp/demo/49374'), null, 'a udp device name inside an absolute path');
  assert.equal(fx.ask('ls /dev/tcp/demo/49374-report.txt'), null, 'a port followed by more of a file name');
  assert.equal(fx.ask('ls /dev/udp/demo/49374/README.md'), null, 'a port followed by a further component');
  // A port written with leading zeros is the same port to every program that parses it as a number.
  const [port] = localServices({ env: fx.env, home: fx.home }).find(({ name }) => name === 'OpenCode').ports;
  for (const padded of [`0${port}`, `000${port}`]) {
    fx.refused(`curl 127.0.0.1:${padded}/api/info`, `host:port ${padded}`);
    fx.refused(`exec 3<>/dev/tcp/localhost/${padded}`, `device ${padded}`);
  }
  assert.equal(fx.ask(`curl 127.0.0.1:${port}0/api/info`), null, 'a longer port is another port');
  assert.match(fx.refused(`printf '%s' '${fx.data}' > f`).reason, DATA_ROUTES);
});
