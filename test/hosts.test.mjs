// Checks against the real Claude Code, Codex, and OpenCode command lines. No model runs and no login are needed.
// Each test skips when its command is not on PATH, or when AIDRIAN_SKIP_HOSTS=1; OpenCode's also skips below
// major version 2.
//
// Every skip reason carries its class's tag, so the run's summary counts a case this run turned off apart from one
// whose host is not installed, and a pass with every host case skipped never reads as host coverage
// (scripts/run-failures.mjs).

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

import { SESSION_HOOKS } from '../plugins/aidrian/opencode/bridge.mjs';
import { DELETED_EVENT, EVENTS } from '../plugins/aidrian/opencode/routes.mjs';
import { SKIP_OFF, SKIP_UNAVAILABLE, skipOf } from '../scripts/run-failures.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { continuation, handoffReason } from '../plugins/aidrian/lib/session-length.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins/aidrian');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const MARKETPLACE = JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8')).name;
const VERSION = JSON.parse(readFileSync(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8')).version;
const SKILLS = readdirSync(path.join(PLUGIN, 'skills')).sort();
const AGENTS = readdirSync(path.join(PLUGIN, 'agents')).map((file) => file.replace(/\.md$/, '')).sort();
const HOOK_EVENTS = Object.keys(JSON.parse(readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks).sort();
const MANUAL_SKILL = 'visual-brief';

// The OpenCode gate: OpenCode 2.0 and later loads a server plugin from a package, so an older one, or output with no
// version in it, skips. The version is the first <digits>.<digits>.<digits> of `opencode --version`'s output.
function opencodeSkip(output) {
  const major = /(\d+)\.\d+\.\d+/u.exec(output ?? '')?.[1];
  if (major === undefined) return `${SKIP_UNAVAILABLE}opencode --version printed no version`;
  return Number(major) >= 2 ? false : `${SKIP_UNAVAILABLE}opencode ${major}.x is older than 2.0`;
}
// PATH locates the installed command. Nothing else comes from the launching session.
function isolatedHost(command, home, from) {
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    TMPDIR: path.join(home, 'tmp'),
  };
  if (command === 'codex') env.CODEX_HOME = path.join(home, 'codex');
  if (command === 'opencode') {
    env.OPENCODE_TEST_HOME = home;
    env.OPENCODE_CONFIG_DIR = path.join(env.XDG_CONFIG_HOME, 'opencode');
  }
  for (const dir of new Set(Object.values(env))) mkdirSync(dir, { recursive: true });
  env.PATH = from.PATH;
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
}

function hostEnv(t, command, from = process.env) {
  const home = mkdtempSync(path.join(realpathSync(tmpdir()), `aidrian-${command}-`));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return isolatedHost(command, home, from);
}

function run(command, args, env, cwd = env.HOME) {
  // process-proof: check the command's actual output and fail on a nonzero exit.
  return execFileSync(command, args, { env, cwd, encoding: 'utf8', timeout: 120_000 });
}

// An opencode runner that refuses a call without --standalone, which keeps it off the user's background service; only
// --version and a --help last reach no server.
const opencodeRunner = (env, cwd) => (...args) => {
  assert.ok(args.includes('--standalone') || ['--version', '--help'].includes(args.at(-1)), `opencode ${args.join(' ')} passes no --standalone`);
  assert.ok(!args.includes('service'), 'never contact the background service');
  // process-proof: ask the real CLI only after enforcing its private-server flag.
  return run('opencode', args, env, cwd);
};

// The trace lines of `trace`, oldest first, or none when the file is not there or holds a line this cannot parse.
const linesIn = (trace) => {
  try {
    return readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

function opencodeModels(env, cwd, trace) {
  env.AIDRIAN_OPENCODE_TRACE = trace;
  try {
    // process-proof: listing models waits for the bridge to load and write this attempt's setup trace.
    opencodeRunner(env, cwd)('models', '--standalone');
  } finally {
    delete env.AIDRIAN_OPENCODE_TRACE;
  }
}

function skipUnless(command, from = process.env) {
  if (from.AIDRIAN_SKIP_HOSTS === '1') return `${SKIP_OFF}AIDRIAN_SKIP_HOSTS=1`;
  const home = mkdtempSync(path.join(realpathSync(tmpdir()), `aidrian-${command}-probe-`));
  try {
    const env = isolatedHost(command, home, from);
    if (command !== 'opencode') {
      // process-proof: Claude and Codex qualify by their actual version command's exit status.
      return spawnSync(command, ['--version'], { env, cwd: home }).status === 0 ? false : `${SKIP_UNAVAILABLE}${command} is not on PATH`;
    }
    try {
      // process-proof: OpenCode registration requires a parseable version from the installed CLI.
      return opencodeSkip(opencodeRunner(env, home)('--version'));
    } catch {
      return `${SKIP_UNAVAILABLE}opencode is not on PATH`;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// Use the catalog exposed to clients, without starting a thread or a model turn.
async function codexSkillCatalog(cwd, env) {
  // process-proof: only the app-server exposes the explicit skills/list catalog over stdio.
  const server = spawn('codex', ['app-server', '--stdio'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => server.once('close', resolve));
  let processError;
  server.on('error', (error) => { processError = error; });
  server.stdin.on('error', (error) => { processError = error; });
  const messages = createInterface({ input: server.stdout });
  const send = (message) => server.stdin.write(JSON.stringify(message) + '\n');
  const timeout = setTimeout(() => server.kill('SIGKILL'), 15_000);
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'aidrian-hosts-test', version: '1' } } });
    for await (const line of messages) {
      const message = JSON.parse(line);
      if (message.id === 1) {
        assert.ok(message.result, 'app-server initialize failed');
        send({ method: 'initialized' });
        send({ id: 2, method: 'skills/list', params: { cwds: [cwd] } });
      }
      if (message.id === 2) {
        assert.ok(message.result, 'app-server skills/list failed');
        return message.result.data[0].skills;
      }
    }
    throw processError ?? new Error('app-server did not return a skills catalog');
  } finally {
    messages.close();
    server.kill();
    await closed;
    clearTimeout(timeout);
  }
}

function validateClaude(env, target) {
  // process-proof: strict validation must come from Claude's own manifest parser.
  return run('claude', ['plugin', 'validate', '--strict', target], env);
}

function claudeDetails(env, plugin) {
  // process-proof: query the inventory from the explicitly loaded plugin directory.
  return run('claude', ['--plugin-dir', plugin, 'plugin', 'details', 'aidrian'], env);
}

test('Claude Code validates the marketplace and plugin, and loads every agent, skill, and hook event', { skip: skipUnless('claude') }, (t) => {
  const env = hostEnv(t, 'claude');
  // process-proof: Claude's strict validator must accept the marketplace.
  assert.match(validateClaude(env, ROOT), /Validation passed/);
  // process-proof: validate the plugin manifest separately from the marketplace listing.
  assert.match(validateClaude(env, PLUGIN), /Validation passed/);

  // process-proof: the plugin details report what Claude actually loaded.
  const details = claudeDetails(env, PLUGIN);
  const listed = (kind) => details.match(new RegExp(`^\\s*${kind} \\((\\d+)\\)\\s+(.*)$`, 'm'))?.[2].replace(/\s+\(.*\)$/, '').split(', ').sort();
  assert.deepEqual(listed('Skills'), SKILLS);
  assert.deepEqual(listed('Agents'), AGENTS);
  assert.deepEqual(listed('Hooks'), HOOK_EVENTS, 'every event in hooks.json loads');
});

function installCodex(env, root, marketplace) {
  // process-proof: register the local marketplace with Codex in the empty home.
  run('codex', ['plugin', 'marketplace', 'add', root], env);
  // process-proof: Codex itself must populate the versioned plugin cache.
  run('codex', ['plugin', 'add', `aidrian@${marketplace}`], env);
  // process-proof: read back the enabled plugin and version reported by Codex.
  return run('codex', ['plugin', 'list', '--json'], env);
}

function codexPrompt(env, cwd) {
  // process-proof: Codex assembles prompt input from the roles and instructions visible at launch.
  return run('codex', ['debug', 'prompt-input', 'hello'], env, cwd);
}

test('Codex packages all skills, lists the manual skill in its catalog, and loads implicit skills and agents in a session', { skip: skipUnless('codex') }, async (t) => {
  const env = hostEnv(t, 'codex');
  // process-proof: check the real marketplace installation against the shipped version.
  const installed = JSON.parse(installCodex(env, ROOT, MARKETPLACE)).installed;
  assert.deepEqual(installed.map((p) => [p.pluginId, p.version, p.enabled]), [[`aidrian@${MARKETPLACE}`, VERSION, true]]);

  const cached = path.join(env.CODEX_HOME, 'plugins/cache', MARKETPLACE, 'aidrian', VERSION);
  assert.deepEqual(readdirSync(path.join(cached, 'skills')).sort(), SKILLS, 'all skill folders reach the installation');
  // process-proof: the cached installer must find its roles with no target argument.
  run(process.execPath, [path.join(cached, 'codex/install-agents.mjs')], env);

  // process-proof: the example prompt distinguishes implicit discovery from catalog membership.
  const prompt = codexPrompt(env, EXAMPLE);
  for (const skill of SKILLS) assert.equal(prompt.includes(`aidrian:${skill}:`), skill !== MANUAL_SKILL, `implicit skill ${skill}`);
  for (const agent of AGENTS) assert.ok(prompt.includes(`aidrian-${agent}:`), `agent ${agent}`);
  assert.ok(prompt.includes('Project rules live in knowledge buckets'), 'the example AGENTS.md');

  const catalog = await codexSkillCatalog(EXAMPLE, env);
  const manual = catalog.find((skill) => skill.name === `aidrian:${MANUAL_SKILL}`);
  assert.ok(manual?.enabled, 'manual skill is discoverable and enabled in the explicit catalog');
  assert.equal(manual.interface?.displayName, 'Visual Brief');
  assert.equal(realpathSync(manual.path), realpathSync(path.join(cached, 'skills', MANUAL_SKILL, 'SKILL.md')));
  assert.equal(manual.pluginId, `aidrian@${MARKETPLACE}`);
});

test('Codex gives a role the model and effort that a project install writes from models.codex', { skip: skipUnless('codex') }, (t) => {
  const env = hostEnv(t, 'codex');
  const project = path.join(env.HOME, 'project');
  mkdirSync(path.join(project, '.aidrian'), { recursive: true });
  // process-proof: Codex needs a repository boundary for project trust and role discovery.
  run('git', ['init', '-q'], env, project);
  const models = { codex: { agents: { 'planning-agent': { model: 'gpt-5.5', effort: 'low' } } } };
  writeFileSync(path.join(project, '.aidrian/config.json'), JSON.stringify({ version: 1, models }));
  // Codex reads a project's .codex folder only once the project is trusted.
  writeFileSync(path.join(env.CODEX_HOME, 'config.toml'), `[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`);

  // process-proof: the installer's explicit project target must apply models.codex.
  run(process.execPath, [path.join(PLUGIN, 'codex/install-agents.mjs'), '--target', path.join(project, '.codex/agents')], env, project);
  // process-proof: check the trusted project's model and effort in the host-generated prompt.
  const prompt = codexPrompt(env, project);
  assert.match(prompt, /aidrian-planning-agent: \{\\n[^}]*This role's model is set to `gpt-5\.5` and its reasoning effort is set to `low`\./);
});

test('the OpenCode gate runs on major version 2 and later, and skips an older version or output with no version', () => {
  for (const output of ['1.14.0', 'opencode v1.14.0\n']) assert.equal(opencodeSkip(output), `${SKIP_UNAVAILABLE}opencode 1.x is older than 2.0`, output);
  for (const output of ['2.0.0', 'opencode v2.4.0\n', '3.1.0']) assert.equal(opencodeSkip(output), false, output);
  for (const output of ['', 'opencode\n', 'v2', undefined]) assert.equal(opencodeSkip(output), `${SKIP_UNAVAILABLE}opencode --version printed no version`, String(output));
});

test('every reason a host case skips for is counted as a host that is not there, and only AIDRIAN_SKIP_HOSTS=1 as turned off', () => {
  const reasons = ['1.14.0', '', 'opencode\n'].map((output) => opencodeSkip(output));
  for (const reason of [...reasons, ...['claude', 'codex', 'opencode'].map((command) => `${SKIP_UNAVAILABLE}${command} is not on PATH`)]) {
    // A reason the summary cannot class keeps no words, so an untagged one would report the absence as nothing at all.
    assert.deepEqual(skipOf({ file: import.meta.filename, skip: reason }, { root: ROOT }).why, 'unavailable', reason);
  }
  assert.equal(skipOf({ file: import.meta.filename, skip: skipUnless('opencode', { AIDRIAN_SKIP_HOSTS: '1', PATH: '' }) }, { root: ROOT }).why, 'off');
});

test('host probes and commands see only disposable settings; OpenCode requires --standalone', async (t) => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'aidrian-host-fake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const record = path.join(bin, 'called');
  function expectCalls(...calls) {
    const fields = calls.flatMap(([command, cwd, ...args]) => [command, cwd, String(args.length), ...args]);
    assert.deepEqual(readFileSync(record, 'utf8').split('\0'), [...fields, '']);
    rmSync(record);
  }
  const from = {
    PATH: bin, HOME: '/stale', CODEX_HOME: '/stale', PROVIDER_SENTINEL: 'unrelated',
    GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG_SYSTEM: '/stale', GIT_CONFIG_GLOBAL: '/stale', GIT_DIR: '/stale', GIT_WORK_TREE: '/stale',
    OPENCODE_TEST_HOME: '/stale', OPENCODE_CONFIG_DIR: '/stale', OPENCODE_CONFIG: '/stale', AIDRIAN_OPENCODE_TRACE: '/stale',
  };
  // Shell builtins only: no fallback to installed hosts, and never write an environment dump.
  const fake = `#!/bin/sh
set -eu
bin=\${0%/*}
printf '%s\\000' "\${0##*/}" "$PWD" "$#" "$@" >> "$bin/called"
test "$PATH" = "$bin"
test "$GIT_CONFIG_NOSYSTEM" = 1
test -z "\${GIT_CONFIG_SYSTEM+x}\${GIT_CONFIG_GLOBAL+x}\${GIT_DIR+x}\${GIT_WORK_TREE+x}"
test -z "\${PROVIDER_SENTINEL+x}\${OPENCODE_CONFIG+x}\${AIDRIAN_SKIP_HOSTS+x}"
for folder in "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" "$TMPDIR"; do
  case "$folder" in "$HOME"/*) test -d "$folder";; *) exit 1;; esac
done
case "\${0##*/}" in
  codex) test "$CODEX_HOME" = "$HOME/codex"; test -d "$CODEX_HOME";;
  opencode) test "$OPENCODE_TEST_HOME" = "$HOME"; test "$OPENCODE_CONFIG_DIR" = "$XDG_CONFIG_HOME/opencode"; test -d "$OPENCODE_CONFIG_DIR";;
esac
case "$*" in
  "models --standalone") test "$AIDRIAN_OPENCODE_TRACE" = "$HOME/trace";;
  *) test -z "\${AIDRIAN_OPENCODE_TRACE+x}";;
esac
if test "$1" = --version; then
  test "$HOME" = "$PWD"
  echo 'opencode v2.4.0'
elif test "$1" = app-server; then
  read -r initialize
  echo '{"id":1,"result":{}}'
  read -r initialized
  read -r list
  echo '{"id":2,"result":{"data":[{"skills":[]}]}}'
fi
`;
  for (const command of ['claude', 'codex', 'opencode']) {
    writeFileSync(path.join(bin, command), fake, { mode: 0o755 });
    from.AIDRIAN_SKIP_HOSTS = '1';
    assert.equal(skipUnless(command, from), `${SKIP_OFF}AIDRIAN_SKIP_HOSTS=1`);
    assert.equal(existsSync(record), false, 'AIDRIAN_SKIP_HOSTS=1 runs nothing');
    from.AIDRIAN_SKIP_HOSTS = '0';
    // process-proof: the version executable checks the directories before probe cleanup removes them.
    assert.equal(skipUnless(command, from), false);
    const [, home] = readFileSync(record, 'utf8').split('\0');
    expectCalls([command, home, '--version']);
    assert.ok(home.startsWith(path.join(realpathSync(tmpdir()), `aidrian-${command}-probe-`)));
    assert.equal(existsSync(home), false, 'the probe home is removed');
  }
  const claude = hostEnv(t, 'claude', from);
  const codex = hostEnv(t, 'codex', from);
  const env = hostEnv(t, 'opencode', from);
  for (const fixture of [claude, codex, env]) {
    assert.equal(fixture.GIT_CONFIG_NOSYSTEM, '1');
    const keys = ['PATH', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'TMPDIR'];
    if (fixture === codex) keys.push('CODEX_HOME');
    if (fixture === env) keys.push('OPENCODE_TEST_HOME', 'OPENCODE_CONFIG_DIR');
    assert.deepEqual(Object.keys(fixture).sort(), keys.sort());
  }
  const plugin = path.join(dir, 'fixture plugin');
  const example = path.join(dir, 'example');
  const project = path.join(codex.HOME, 'project');
  for (const folder of [plugin, example, project]) mkdirSync(folder);
  // process-proof: the marketplace path is an argument, not Claude's working directory.
  validateClaude(claude, dir);
  // process-proof: the validator must receive the plugin path with its space as one argument.
  validateClaude(claude, plugin);
  // process-proof: the separate details command must also start in the private home.
  claudeDetails(claude, plugin);
  expectCalls(
    ['claude', claude.HOME, 'plugin', 'validate', '--strict', dir],
    ['claude', claude.HOME, 'plugin', 'validate', '--strict', plugin],
    ['claude', claude.HOME, '--plugin-dir', plugin, 'plugin', 'details', 'aidrian'],
  );
  // process-proof: registration, installation and listing must share one disposable Codex home.
  installCodex(codex, dir, 'fixture');
  // process-proof: the packaged prompt must use the example instead of the installation cwd.
  codexPrompt(codex, example);
  // process-proof: the separate stdio launch must also reach the example with the Codex home.
  assert.deepEqual(await codexSkillCatalog(example, codex), []);
  // process-proof: the role prompt must use the project rather than the example.
  codexPrompt(codex, project);
  expectCalls(
    ['codex', codex.HOME, 'plugin', 'marketplace', 'add', dir],
    ['codex', codex.HOME, 'plugin', 'add', 'aidrian@fixture'],
    ['codex', codex.HOME, 'plugin', 'list', '--json'],
    ['codex', example, 'debug', 'prompt-input', 'hello'],
    ['codex', example, 'app-server', '--stdio'],
    ['codex', project, 'debug', 'prompt-input', 'hello'],
  );
  const opencode = opencodeRunner(env, dir);
  for (const args of [['plugin', 'list'], ['models'], ['debug', 'config']]) assert.throws(() => opencode(...args), /passes no --standalone/u, args.join(' '));
  assert.throws(() => opencode('service', '--standalone'), /background service/u);
  assert.equal(existsSync(record), false, 'a refused call runs nothing');
  // process-proof: config inspection reaches the private runner without a stale trace.
  opencode('debug', 'config', '--standalone');
  // process-proof: only the models process receives the requested trace file.
  opencodeModels(env, dir, path.join(env.HOME, 'trace'));
  assert.equal(Object.hasOwn(env, 'AIDRIAN_OPENCODE_TRACE'), false);
  expectCalls(
    ['opencode', dir, 'debug', 'config', '--standalone'],
    ['opencode', dir, 'models', '--standalone'],
  );
});

// Isolated from the user's OpenCode: a new HOME with every OpenCode folder inside it, no OPENCODE_* variable inherited,
// --standalone on every call, and `opencode service` never run.
test('OpenCode loads the plugin folder as a package from its config, and the bridge\'s setup runs', { skip: skipUnless('opencode') }, (t) => {
  const env = hostEnv(t, 'opencode');
  const home = env.HOME;
  const cwd = path.join(home, 'work');
  mkdirSync(cwd);
  const config = path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json');
  writeFileSync(config, JSON.stringify({ plugins: [PLUGIN] }));
  const opencode = opencodeRunner(env, cwd);
  const setupsIn = (trace) => linesIn(trace).filter(({ step }) => step === 'setup');

  // The only config OpenCode reads is this test's.
  const sources = JSON.parse(opencode('debug', 'config', '--standalone'));
  assert.deepEqual(sources.map((source) => source.path), [config, env.OPENCODE_CONFIG_DIR]);
  assert.deepEqual(sources[0].info, { plugins: [PLUGIN] });

  // The command that writes the setup line is `models --standalone`, the first of plugin list, debug config, and models
  // that does: plugins can add models, so the list waits for them. On OpenCode 2.4.0 `plugin list --standalone` asks its
  // private server before any plugin has loaded, and always prints "No plugins found", even with --builtin, so it is not
  // asserted here. The id the list would show is held by the manifest test in test/opencode-bridge.test.mjs.
  // `models` polls its server's plugin.list every 25 ms for at most 5 seconds, OpenCode 2.4.0's own wait that no flag
  // changes, then lists and stops the server: on a loaded machine the plugin can take longer, and its setup never
  // finishes or writes a line.
  // So the call is made up to 3 times, each with its own trace file and a new private server, while none wrote a line;
  // a later one loads from the cache the earlier filled. The attempt that wrote one must hold exactly one.
  const ATTEMPTS = 3;
  let found = [];
  let lines = [];
  for (let attempt = 1; attempt <= ATTEMPTS && !found.length; attempt += 1) {
    const trace = path.join(home, `trace-${attempt}.jsonl`);
    // process-proof: a retry uses a fresh standalone server only if the previous attempt wrote no setup.
    opencodeModels(env, cwd, trace);
    lines = linesIn(trace);
    found = setupsIn(trace);
  }
  assert.notEqual(found.length, 0, `no models --standalone of ${ATTEMPTS} ran the bridge's setup within OpenCode 2.4.0's 5-second plugin.list wait`);
  assert.equal(found.length, 1, 'models --standalone ran the bridge\'s setup once');
  // Count each route callback once, plus native prompt and compaction delivery.
  // SessionEnd's `session.deleted` is an event the bridge reads from the
  // event stream, not a hook it registers, so it is no part of the count; the count stays exact, so a hook lost fails.
  const hooks = Object.values(EVENTS).filter((hook) => hook !== DELETED_EVENT);
  assert.ok(Object.values(EVENTS).includes(DELETED_EVENT) && hooks.length > 0, 'EVENTS names SessionEnd`s event and the hooks the count holds');
  assert.equal(found[0].status, new Set([...hooks, ...SESSION_HOOKS]).size, 'setup registered one hook for each OpenCode hook of EVENTS, and the session hooks');
  // The guard receipt's own line, from a real OpenCode: this install asks for no session guards, so the bridge routes
  // no blocking tool hook, publishes no setup identifier, and says `unregistered`. A default install that reported
  // anything else would be a receipt vouching for guards that never registered here (lib/guard-receipt.mjs).
  assert.deepEqual(lines.filter(({ step }) => step === 'receipt').map(({ status }) => status), ['unregistered'],
    'the setup said once whether it published what a guard receipt is read against');
});

// The guard receipt's publishing path on a real OpenCode, which the test above proves the refusing half of: the same
// isolated home, with `sessionGuards: true` in the plugin entry's options, so the bridge routes the blocking tool hook
// and publishes this setup's identifier to its guards and its shells. A setup that stopped publishing - a refused
// blocking hook, a refused shell callback, or a published claim short of a merge-guard script - would say
// `unregistered` here while the default install still said `unregistered` too, and nothing else on the machine records
// the fact (lib/guard-receipt.mjs, opencode/bridge.mjs registerAll). No model runs: listing models loads the plugin,
// and the trace line is written by the setup, not by a judged call.
test('OpenCode publishes the guard receipt\'s setup when the install asks for session guards', { skip: skipUnless('opencode') }, (t) => {
  const env = hostEnv(t, 'opencode');
  const cwd = path.join(env.HOME, 'work');
  mkdirSync(cwd);
  writeFileSync(path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json'),
    JSON.stringify({ plugins: [{ package: PLUGIN, options: { sessionGuards: true } }] }));
  // As above: OpenCode's own 5-second plugin.list wait can end before the bridge's setup does, so the call is made up
  // to 3 times, each with its own trace file, while none wrote a setup line.
  const ATTEMPTS = 3;
  let lines = [];
  for (let attempt = 1; attempt <= ATTEMPTS && !lines.some(({ step }) => step === 'setup'); attempt += 1) {
    // process-proof: only a real OpenCode decides whether its blocking tool hook and shell callback took this setup's callbacks.
    opencodeModels(env, cwd, path.join(env.HOME, `guards-trace-${attempt}.jsonl`));
    lines = linesIn(path.join(env.HOME, `guards-trace-${attempt}.jsonl`));
  }
  assert.ok(lines.some(({ step }) => step === 'setup'), `no models --standalone of ${ATTEMPTS} ran the bridge's setup within OpenCode's plugin.list wait`);
  assert.deepEqual(lines.filter(({ step }) => step === 'receipt').map(({ status }) => status), ['registered'],
    'the opt-in install published once what a guard receipt is read against');
});

// The real OpenCode adapter, from its declared capability through the hooks' continuation() to the reminder's words: a
// case that hands handoffReason its own `how` passes while production would pass null.
test('OpenCode words the compact route from its own step, through continuation, and the background default as none', async () => {
  const opencode = HOSTS.find((host) => host.id === 'opencode');
  const { steps } = opencode.capabilities.handoffContinue;
  assert.equal(typeof steps.compact, 'string');
  const routed = await continuation({ mode: 'auto', continue: 'compact' }, opencode, null, null, null);
  assert.deepEqual(routed, { route: 'compact', how: steps.compact, capped: false });
  const reason = handoffReason('auto', { tokens: 200_000, next: ['the context reaches 400k tokens'], ...routed });
  // The host's own step, which names the managed service the route needs, and what to do when the gate finds none.
  assert.ok(reason.includes(`then end this turn: ${steps.compact}. When that step prints \`continue: none\` instead, as for a session the service does not serve, nothing compacts this one: say what it prints, and promise no compaction.`), reason);
  assert.ok(reason.endsWith('promise no compaction.'), reason);
  // The default auto mode derives the background route, which this host does not list: it is worded as none.
  const fallback = await continuation({ mode: 'auto', continue: 'background' }, opencode, null, null, null);
  assert.deepEqual(fallback, { route: 'none', how: null, capped: false });
  assert.match(handoffReason('auto', { tokens: 200_000, next: ['x'], ...fallback }), /the session-continue skill resumes it\.$/u);
});
