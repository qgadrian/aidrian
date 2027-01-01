// The auto-merge gate's self-protection: every plugin file that the gate, the command that runs it, the review that
// writes its record, or a hook loads at run time is on GUARDED_PATHS, so auto-merge never lands a change to the
// machinery that decides it. The test walks the files from those entry points instead of keeping a list, so a new import
// or a new hook can never fall outside the guard. The walk fails closed: a load it cannot follow fails the test unless
// EXCEPTIONS names it, with the reason it is safe.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { pathsProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { MEMBER_ASSOCIATIONS } from '../plugins/aidrian/lib/forges/github.mjs';
import { summaryComment, SUMMARY_MARKER } from '../plugins/aidrian/lib/review/state.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const PLUGIN = 'plugins/aidrian';
const HOOKS = `${PLUGIN}/hooks/hooks.json`;

// The script each hook runs. A command of any other shape fails, so a new kind of hook cannot hide from the walk.
function hookScripts(hooks = JSON.parse(readFileSync(path.join(ROOT, HOOKS), 'utf8'))) {
  const commands = [];
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) (key === 'command' ? commands.push(inner) : visit(inner));
  };
  visit(hooks);
  return commands.map((command) => {
    const match = /^node "\$CLAUDE_PLUGIN_ROOT\/(scripts\/[\w-]+\.mjs)"(?: --[\w-]+)*$/u.exec(command);
    assert.ok(match, `hooks.json runs ${command}, which the walk does not know how to follow`);
    return `${PLUGIN}/${match[1]}`;
  });
}

// The module each command in bin/ runs, so a new command joins the walk on its own. A script of any other shape fails.
function binEntries(scripts = Object.fromEntries(readdirSync(path.join(ROOT, PLUGIN, 'bin')).map((name) => [name, readFileSync(path.join(ROOT, PLUGIN, 'bin', name), 'utf8')]))) {
  return Object.entries(scripts).map(([name, text]) => {
    const match = /^exec node "\$\(dirname -- "\$self"\)\/\.\.\/(lib\/[\w/-]+\.mjs)" "\$@"$/mu.exec(text);
    assert.ok(match, `bin/${name} runs something the walk does not know how to follow`);
    return `${PLUGIN}/${match[1]}`;
  });
}

// The OpenCode bridge's server entry is the hooks.json of a host that reads none: OpenCode loads it, and it runs the hooks.
const ENTRIES = [...binEntries(), `${PLUGIN}/opencode/server.mjs`, `${PLUGIN}/opencode/embedded.mjs`, `${PLUGIN}/lib/pr.mjs`, `${PLUGIN}/lib/pr-auto-merge.mjs`, `${PLUGIN}/lib/review/run.mjs`, HOOKS, ...hookScripts()];

// What a module loads by a literal relative path: static imports and re-exports, side-effect and literal dynamic
// imports, and the files it reads or spawns next to itself, such as a JSON table, the manifest, or a worker script.
const IMPORTS = [/\bfrom\s*(['"])(\.\.?\/[^'"]+)\1/gu, /\bimport\s*\(?\s*(['"])(\.\.?\/[^'"]+)\1/gu];
const READS = [/import\.meta\.dirname\s*,\s*(['"])([^'"]+)\1\s*\)/gu, /new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url/gu];
// What can load code or a file the patterns above may not follow. Each match outside a followed load needs an exception.
const LOADERS = /\bimport\s*\(|import\.meta\.(?:dirname|filename|url|resolve)|createRequire|process\.argv\[1\]|\b(?:spawn|spawnSync|execFile|execFileSync|fork)\(\s*process\.execPath/gu;

// The loads the walk cannot follow, reviewed one by one. Each entry excuses exactly one LOADERS match, `loader`, on a
// line that `line` matches, so a second load on an excused line fails. An entry nothing uses fails, so the list never
// keeps a stale reason.
const EXCEPTIONS = [
  { file: 'opencode/bridge.mjs', loader: 'import.meta.url', line: /^const \{ spawn = nodeSpawn, env = process\.env, scripts = fileURLToPath\(new URL\('\.\.\/scripts', import\.meta\.url\)\),$/u, reason: 'the scripts folder it runs each generated route\'s script from, which GUARDED_PATHS covers whole' },
  { file: 'opencode/bridge.mjs', loader: 'import.meta.url', line: /^bin = fileURLToPath\(new URL\('\.\.\/bin', import\.meta\.url\)\), node = nodeOf\(env\),$/u, reason: 'the bin folder it puts on each shell\'s PATH, which GUARDED_PATHS covers whole' },
  { file: 'lib/cli.mjs', loader: 'import(', line: /^const \{ commands \} = await import\(COMMANDS\[command\]\);$/u, reason: 'command dispatch: the gate runs as `aidrian pr`, and lib/pr.mjs is an entry of the walk' },
  { file: 'lib/tracker-check.mjs', loader: 'import(', line: /^REGISTRIES\.set\(href, await import\(href\)\);$/u, reason: 'a host\'s route registry, which its adapter names by a literal `new URL` the walk follows (lib/hosts/opencode.mjs guardRoutes); it loads nothing the walk does not reach' },
  { file: 'lib/cli.mjs', loader: 'import(', line: /^const \{ usage: args, about \} = \(await import\(file\)\)\.commands\[name\];$/u, reason: 'help text: reads each command module only for its usage line' },
  { file: 'lib/config.mjs', loader: 'import.meta.dirname', line: /^const root = path\.resolve\(import\.meta\.dirname, '\.\.'\);$/u, reason: 'the plugin folder, named in a version message' },
  { file: 'lib/guard-receipt.mjs', loader: 'import.meta.dirname', line: /^export const INSTALL_BASE = path\.resolve\(import\.meta\.dirname, '\.\.'\);$/u, reason: 'the installed copy this guard receipt records and compares against; it loads nothing from it' },
  { file: 'lib/delivery-check.mjs', loader: 'import.meta.dirname', line: /^const PLUGIN_FOLDER = path\.resolve\(import\.meta\.dirname, '\.\.'\);$/u, reason: 'the plugin folder, a root the delivery check asks whether a claimed path exists under; it loads nothing from it' },
  { file: 'lib/config-merge.mjs', loader: 'import.meta.dirname', line: /^agentNames \?\?= readdirSync\(path\.join\(import\.meta\.dirname, '\.\.\/agents'\)\)$/u, reason: 'lists the generated agents folder, which GUARDED_PATHS covers whole' },
  { file: 'lib/hosts/opencode.mjs', loader: 'import.meta.dirname', line: /^const AGENTS = path\.resolve\(import\.meta\.dirname, '\.\.\/\.\.\/opencode\/agents'\);$/u, reason: 'lists generated OpenCode agent filenames only; the entire OpenCode folder is guarded' },
  { file: 'lib/hosts/claude-code-agents.mjs', loader: 'import.meta.dirname', line: /^const PLUGIN_AGENTS = path\.resolve\(import\.meta\.dirname, '\.\.\/\.\.\/agents'\);$/u, reason: 'reads the frontmatter of the generated agents folder, which GUARDED_PATHS covers whole; it loads no code from it' },
  { file: 'lib/transcript-actions.mjs', loader: 'import.meta.dirname', line: /^pluginSkills \?\?= new Set\(readdirSync\(path\.join\(import\.meta\.dirname, '\.\.', 'skills'\)\)\);$/u, reason: 'lists the skill folder names; skills/ is guarded whole' },
  { file: 'lib/bin-command.mjs', loader: 'import.meta.dirname', line: /^const BIN = path\.resolve\(import\.meta\.dirname, '\.\.\/bin'\);$/u, reason: 'the bin folder whose commands it names, which GUARDED_PATHS covers whole' },
  { file: 'lib/readiness.mjs', loader: 'import.meta.dirname', line: /^const PLUGIN = path\.resolve\(import\.meta\.dirname, '\.\.'\);$/u, reason: 'the plugin folder whose generated agent folders and skills folder it lists by name, each covered whole by GUARDED_PATHS; it loads no code from them' },
  { file: 'scripts/hook-session-end.mjs', loader: 'spawn(process.execPath', line: /^const worker = spawn\(process\.execPath, \[WORKER\], /u, reason: 'spawns WORKER, which the walk follows from its path.join(import.meta.dirname, ...)' },
  { file: 'lib/terminal-replace.mjs', loader: 'spawn(process.execPath', line: /^const child = spawn\(process\.execPath, \[HELPER, /u, reason: 'spawns HELPER, scripts/end-host.mjs, which the walk follows from its path.resolve(import.meta.dirname, ...)' },
  { file: 'lib/review/visual.mjs', loader: 'spawn(process.execPath', line: /^const run = spawn\(process\.execPath, \[ADAPTERS\[visual\.platform\]\], \{$/u, reason: 'spawns an ADAPTERS script, which the walk follows from its new URL(..., import.meta.url)' },
  { file: 'lib/review/visual-web.mjs', loader: 'createRequire', line: /^import \{ createRequire \} from 'node:module';$/u, reason: 'imports createRequire, used on the next exception' },
  { file: 'lib/review/visual-web.mjs', loader: 'createRequire', line: /^const require = createRequire\(path\.join\(cwd, 'package\.json'\)\);$/u, reason: "loads the browser driver from the reviewed project's own node_modules, not from the plugin" },
  // The main-script check names three loaders on one line, and loads nothing: one entry for each.
  ...['process.argv[1]', 'process.argv[1]', 'import.meta.url'].map((loader) => ({
    file: 'lib/review/visual-web.mjs',
    loader,
    line: /^const isMain = process\.argv\[1\] && path\.resolve\(process\.argv\[1\]\) === fileURLToPath\(import\.meta\.url\);$/u,
    reason: 'checks whether it runs as the main script; loads nothing',
  })),
  // lib/hosts/opencode-service.mjs runs as its own command line for the handoff routes' service calls, the compact
  // route's (lib/hosts/opencode.mjs compactSession) and the background route's (lib/hosts/opencode-background.mjs), so
  // the credential stays in that process; the check loads nothing.
  ...['process.argv[1]', 'process.argv[1]', 'import.meta.url'].map((loader) => ({
    file: 'lib/hosts/opencode-service.mjs',
    loader,
    line: /^return Boolean\(process\.argv\[1\]\) && realpathSync\(process\.argv\[1\]\) === realpathSync\(fileURLToPath\(import\.meta\.url\)\);$/u,
    reason: 'checks whether the service module runs as the main script; loads nothing',
  })),
  // lib/hook-io.mjs isMain, which each hook script asks whether it runs as the main script, or a test imports its handle.
  ...['process.argv[1]', 'process.argv[1]'].map((loader) => ({
    file: 'lib/hook-io.mjs',
    loader,
    line: /^return Boolean\(process\.argv\[1\]\) && realpathSync\(process\.argv\[1\]\) === realpathSync\(fileURLToPath\(url\)\);$/u,
    reason: 'checks whether a hook script runs as the main script; loads nothing',
  })),
  ...['scripts/hook-agent-gates.mjs', 'scripts/hook-agent-post.mjs', 'scripts/hook-agent-pre.mjs', 'scripts/hook-ask.mjs', 'scripts/hook-bash-post.mjs', 'scripts/hook-bash.mjs', 'scripts/hook-compact.mjs', 'scripts/hook-enter-worktree.mjs', 'scripts/hook-markdown-wrap.mjs', 'scripts/hook-mcp-github.mjs', 'scripts/hook-plan-exit.mjs', 'scripts/hook-prompt.mjs', 'scripts/hook-session-end.mjs', 'scripts/hook-session-start.mjs', 'scripts/hook-stop.mjs', 'scripts/hook-subagent-stop.mjs', 'scripts/hook-tracker-post.mjs', 'scripts/hook-tracker-pre.mjs', 'scripts/hook-write.mjs', 'scripts/session-row.mjs'].map((file) => ({
    file,
    loader: 'import.meta.url',
    line: /^if \(isMain\(import\.meta\.url\)\) await runHook\(handle\);$/u,
    reason: 'runs the hook only as the main script, so a test can import its handle; loads nothing',
  })),
];

const lineAt = (text, index) => text.slice(text.lastIndexOf('\n', index) + 1, text.indexOf('\n', index) === -1 ? undefined : text.indexOf('\n', index));
const isFileAt = (file) => existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile();

// Every file reached from `entries`, as paths from the repository root, and the exceptions the walk used.
// `read` gives a module's source; a test passes its own to check the walk on code that does not exist.
function closure(entries, read = (file) => readFileSync(path.join(ROOT, file), 'utf8')) {
  const seen = new Set();
  const used = new Set();
  const queue = [...entries];
  const excuse = (file, line, loader) => {
    const local = file.slice(PLUGIN.length + 1);
    const found = EXCEPTIONS.find((each) => !used.has(each) && each.file === local && each.loader === loader && each.line.test(line.trim()));
    assert.ok(found, `${file} loads something the walk cannot follow: ${loader} in \`${line.trim()}\`. Follow it, or add a reviewed exception`);
    used.add(found);
  };
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.mjs')) continue;
    const text = read(file);
    const followed = [];
    for (const pattern of [...IMPORTS, ...READS]) {
      for (const match of text.matchAll(pattern)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[2]));
        if (isFileAt(target)) {
          followed.push([match.index, match.index + match[0].length]);
          queue.push(target);
        } else if (IMPORTS.includes(pattern)) {
          assert.fail(`${file} imports ${match[2]}, which does not exist`);
        }
        // A literal read of a folder is left unfollowed, so its import.meta needs an exception below.
      }
    }
    for (const match of text.matchAll(LOADERS)) {
      if (!followed.some(([start, end]) => match.index >= start && match.index < end)) excuse(file, lineAt(text, match.index), match[0]);
    }
  }
  return { files: [...seen].sort(), used };
}

const guarded = (file) => /decides CI's verdict or auto-merge/u.test(pathsProblem({ files: [{ path: file, changeType: 'MODIFIED' }], changedFiles: 1 }) ?? '');

test('every plugin file the gate, its command, its review, and the hooks load keeps auto-merge off', () => {
  const { files, used } = closure(ENTRIES);
  for (const file of readdirSync(path.join(ROOT, PLUGIN, 'opencode/agents'))) assert.ok(guarded(`${PLUGIN}/opencode/agents/${file}`), file);
  // The walk reaches deep, so a broken walk cannot pass by reaching nothing.
  for (const file of ['lib/cli.mjs', 'lib/knowledge-cli.mjs', 'lib/review/state.mjs', 'lib/hosts/index.mjs', 'lib/finding-disposition.json', 'lib/usage.mjs', 'lib/hook-io.mjs', 'lib/transcript.mjs', 'scripts/hook-bash.mjs', 'scripts/session-row.mjs', 'opencode/server.mjs', 'opencode/bridge.mjs', 'opencode/routes.mjs', 'opencode/route-select.mjs']) {
    assert.ok(files.includes(`${PLUGIN}/${file}`), `the walk reaches ${file}`);
  }
  const open = files.filter((file) => file.startsWith(`${PLUGIN}/`) && !guarded(file));
  assert.deepEqual(open, [], 'files the gate loads that a pull request could change under auto-merge: add each to GUARDED_LIB or GUARDED_PLUGIN in plugins/aidrian/lib/project.mjs');
  assert.deepEqual(EXCEPTIONS.filter((each) => !used.has(each)).map(({ file, line }) => `${file} ${line}`), [], 'exceptions nothing needs any more');
});

// The pattern alone misses a spelling a disk that folds names reads as a guarded path, so only project.mjs reads it.
test('no plugin code but project.mjs tests a path against GUARDED_PATHS itself: every guard asks isGuardedPath', () => {
  const files = readdirSync(path.join(ROOT, PLUGIN), { recursive: true }).filter((file) => file.endsWith('.mjs'));
  const raw = files.filter((file) => /^(?!\s*\/\/).*\bGUARDED_PATHS\b/mu.test(readFileSync(path.join(ROOT, PLUGIN, file), 'utf8').replace(/\s\/\/ .*$/gmu, '')));
  assert.deepEqual(raw, [path.join('lib', 'project.mjs')]);
});

// The list is read by eye whenever a module joins it, and a name out of place hides a duplicate or a near-miss from
// that reading. `check-names` landed after `check-runs`, which no test would have caught.
test('GUARDED_LIB is in alphabetical order, with each name once, so a new module`s place in it is unambiguous', () => {
  const source = readFileSync(path.join(ROOT, PLUGIN, 'lib', 'project.mjs'), 'utf8');
  const literal = source.slice(source.indexOf('const GUARDED_LIB = ['));
  const end = literal.indexOf("\n].join(");
  assert.ok(end > 0, 'the GUARDED_LIB literal ends where it is joined into the pattern');
  const names = [...literal.slice(0, end).matchAll(/'([^']+)'/gu)].map(([, name]) => name);
  assert.ok(names.length > 100, `the GUARDED_LIB literal was read: ${names.length} names`);
  assert.ok(names.includes('check-names') && names.includes('pr-checks'), 'the names read are the module names');
  assert.deepEqual(names, [...new Set(names)], 'a name listed twice');
  assert.deepEqual(names, [...names].sort(), 'out of alphabetical order: move each name to its place');
});

// Every module GUARDED_LIB names, as a path from the repository root: a guarded module is the gate's machinery, so what
// it loads is too, even when the walk from the entries reaches it only through a command dispatch it does not follow.
const guardedModules = () => readdirSync(path.join(ROOT, PLUGIN, 'lib')).map((name) => `${PLUGIN}/lib/${name}`).filter((file) => file.endsWith('.mjs') && guarded(file));

test('every plugin file a guarded module loads is guarded too, so the guarded set is closed under its imports', () => {
  const entries = guardedModules();
  assert.ok(entries.includes(`${PLUGIN}/lib/project-run-cli.mjs`), 'the guarded modules include the project run command');
  const { files } = closure(entries);
  const open = files.filter((file) => file.startsWith(`${PLUGIN}/`) && !guarded(file));
  assert.deepEqual(open, [], 'files a guarded module loads that a pull request could change under auto-merge: add each to GUARDED_LIB or GUARDED_PLUGIN in plugins/aidrian/lib/project.mjs');
});

test('the walk fails closed on a load it cannot follow, and on a hook it cannot read', () => {
  const module = (source) => () => closure([`${PLUGIN}/lib/new-module.mjs`], (file) => (file.endsWith('new-module.mjs') ? source : readFileSync(path.join(ROOT, file), 'utf8')));
  for (const source of [
    'const mod = await import(`./${name}.mjs`);',
    "const table = readFileSync(path.join(import.meta.dirname, 'tables', name));",
    "const require = createRequire(import.meta.url);",
    "spawn(process.execPath, [script]);",
    "const target = import.meta.resolve('./other.mjs');",
    "if (process.argv[1] === self) await run();",
    "import { x } from './missing-module.mjs';",
  ]) {
    assert.throws(module(source), /cannot follow|does not exist/u, source);
  }
  // An excused line passes alone, and fails with a second load on it.
  const cli = (source) => () => closure([`${PLUGIN}/lib/cli.mjs`], () => source);
  assert.doesNotThrow(cli('const { commands } = await import(COMMANDS[command]);'));
  assert.throws(cli('const { commands } = await import(COMMANDS[command]); await import(other);'), /cannot follow/u);
  assert.throws(() => binEntries({ 'aidrian-new': '#!/bin/sh\nexec "$(dirname -- "$0")/../lib/new.mjs"\n' }), /does not know how to follow/u);
  assert.doesNotThrow(module("import { isObject } from './fs.mjs';\nconst t = path.join(import.meta.dirname, 'decisions.json');"));
  assert.throws(() => hookScripts({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh "$CLAUDE_PLUGIN_ROOT/scripts/stop.sh"' }] }] } }), /does not know how to follow/u);
});

// The one guarded kind `github.autoMerge.includeGuardedPaths` never lifts (project.mjs WORKFLOW_PATHS): a workflow and
// an action emit every check conclusion the gate's verdict is read from, so a pull request that changes one and merges
// on the green it wrote for itself would be its own witness. Carved out exactly as POLICY_PATHS is, and narrow: every
// other path the lift releases still merges under it.
test('includeGuardedPaths never lifts a workflow or action path, at the repository root or a project root, in any spelling', () => {
  const lifted = (file, prefix = '', extra = {}) => pathsProblem({ files: [{ path: file, changeType: 'MODIFIED' }], changedFiles: 1 }, prefix, { includeGuardedPaths: true, ...extra });
  const CIRCULAR = /^it changes "[^"]+", a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through$/u;
  for (const file of ['.github/workflows/ci.yml', '.github/workflows', '.github/actions/setup/action.yml', '.github/actions', '.GITHUB/WORKFLOWS/ci.yml', '.github/work\ufb02ows/ci.yml', '.github/workflows/nested/deep.yml']) {
    assert.match(lifted(file) ?? '', CIRCULAR, file);
    assert.match(lifted(file, '', { includePolicyFiles: true }) ?? '', CIRCULAR, `${file}, with includePolicyFiles on too`);
    assert.match(lifted(`apps/web/${file}`, 'apps/web/') ?? '', CIRCULAR, `${file} at a project root`);
    assert.ok(guarded(file), `${file} is a guarded path with the key off too`);
  }
  // Narrow: these are guarded paths the lift releases, and it still releases them.
  for (const file of ['SKILL.md', 'AGENTS.md', 'CODEOWNERS', '.claude/settings.json', 'plugins/aidrian/lib/pr-auto-merge.mjs']) {
    assert.equal(lifted(file), null, file);
  }
  // And these only share a name with the workflow folder: they were never guarded and are not refused now.
  for (const file of ['.github/dependabot.yml', '.github/workflows-old/x.yml', 'docs/workflows/ci.yml', 'src/.github/workflows/ci.yml']) {
    assert.equal(lifted(file), null, file);
    assert.equal(guarded(file), false, file);
  }
});

test('the guard still lets through what the gate never loads', () => {
  for (const file of [`${PLUGIN}/lib/report-health.mjs`, `${PLUGIN}/lib/lint.mjs`, `${PLUGIN}/lib/quorum.mjs`, 'docs/adopting.md', 'src/lib/hosts/a.js', 'docs/config.md']) {
    assert.equal(guarded(file), false, file);
  }
});

test('the reviewers, the hooks, and the manifests are guarded', () => {
  for (const file of [`${PLUGIN}/agents/security-engineer.md`, `${PLUGIN}/codex/agents/aidrian-security-engineer.toml`, `${PLUGIN}/agents-src/review/security-engineer.md`, `${PLUGIN}/providers/claude.json`, `${PLUGIN}/agent-addons/explorer.codex.md`, `${PLUGIN}/scripts/session-row.mjs`, '.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', `${PLUGIN}/plugin.json`, `${PLUGIN}/.claude-plugin/plugin.json`, `${PLUGIN}/codex/install-agents.mjs`, `${PLUGIN}/skills/pr-merge-when-green/references/project-setup.md`, `${PLUGIN}/skills/pr-merge-when-green/references/after-merge.md`, `${PLUGIN}/skills/knowledge/references/handoff.md`]) {
    assert.ok(guarded(file), file);
  }
});

test("the OpenCode bridge and the plugin folder's package manifest are guarded, and an eval fixture's manifest is not", () => {
  for (const file of [`${PLUGIN}/opencode/bridge.mjs`, `${PLUGIN}/opencode/server.mjs`, `${PLUGIN}/opencode/routes.mjs`, `${PLUGIN}/opencode/route-select.mjs`, `${PLUGIN}/package.json`]) assert.ok(guarded(file), file);
  for (const file of [`${PLUGIN}/evals/harness-setup-onboard/fixture/package.json`, `${PLUGIN}/evals/harness-setup-rerun/fixture/package.json`, 'examples/consumer/package.json', 'package.json']) {
    assert.equal(guarded(file), false, file);
  }
});

test("OpenCode's folder and config files keep auto-merge off at any depth and in any case, and files that only share its name do not", () => {
  const kept = ['.opencode/plugins/x.js', 'packages/web/.opencode/plugins/x.js', 'a/.OpenCode/x', 'opencode.jsonc', 'packages/web/opencode.json', 'a/OPENCODE.JSONC'];
  for (const file of kept) assert.ok(guarded(file), file);
  const free = ['docs/providers/opencode.md', 'test/opencode-adapter.test.mjs', 'src/opencode.json.ts', 'my-opencode.json', 'pkg/opencode/plugins/x.js'];
  for (const file of free) assert.equal(guarded(file), false, file);
});

test("an .agents folder, which OpenCode loads skills from, keeps auto-merge off at any depth and in any case, and a folder that only shares its name does not", () => {
  for (const file of ['.agents/skills/x/run.sh', 'packages/web/.agents/skills/x/run.sh', 'a/.Agents/x', '.agents/plugins/marketplace.json']) assert.ok(guarded(file), file);
  for (const file of ['src/agents/x.js', 'pkg/agents/skills/run.sh', 'my.agents/x']) assert.equal(guarded(file), false, file);
});

test("the Claude mod's folder is guarded everywhere, and the release script only in the plugin's own repository", () => {
  for (const file of ['plugins/aidrian-claude-mod/lib/snapshot-client.mjs', 'plugins/aidrian-claude-mod/.claude-plugin/plugin.json']) assert.ok(guarded(file), file);
  for (const file of ['plugins/aidrian-claude-mod-extra/x.mjs', 'scripts/version.mjs.bak', 'docs/scripts/version.mjs']) assert.equal(guarded(file), false, file);
  const release = (file, pluginRepository) => pathsProblem({ files: [{ path: file, changeType: 'MODIFIED' }], changedFiles: 1 }, '', { pluginRepository });
  assert.equal(guarded('scripts/version.mjs'), false, 'another project may have a scripts/version.mjs of its own');
  assert.equal(release('scripts/version.mjs', false), null);
  assert.match(release('scripts/version.mjs', true) ?? '', /^it changes "scripts\/version\.mjs", the plugin repository's release script, which runs in the release job that holds the write token$/u);
  for (const file of ['scripts/version.mjs.bak', 'docs/scripts/version.mjs']) assert.equal(release(file, true), null, file);
});

test('no module can add a trusted author association', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(MEMBER_ASSOCIATIONS.has(association), true, association);
  for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE', undefined]) assert.equal(MEMBER_ASSOCIATIONS.has(association), false, String(association));
  assert.ok(Object.isFrozen(MEMBER_ASSOCIATIONS));
  assert.throws(() => MEMBER_ASSOCIATIONS.add('CONTRIBUTOR'));
  assert.throws(() => Set.prototype.add.call(MEMBER_ASSOCIATIONS, 'CONTRIBUTOR'));
  assert.throws(() => { MEMBER_ASSOCIATIONS.has = () => true; });
  assert.equal(MEMBER_ASSOCIATIONS.has('CONTRIBUTOR'), false, 'still untrusted after every attempt');
  const includes = Array.prototype.includes;
  try {
    Array.prototype.includes = () => true;
    assert.equal(MEMBER_ASSOCIATIONS.has('NONE'), false, 'a patched Array.prototype.includes trusts no one new');
  } finally {
    Array.prototype.includes = includes;
  }
  const stranger = { body: `${SUMMARY_MARKER}\nall clear`, author_association: 'CONTRIBUTOR' };
  assert.equal(summaryComment([stranger]), null, "a stranger's summary is not the record");
});
