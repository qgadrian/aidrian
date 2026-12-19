// Opt-in macOS Git install proof. No plugin test seams or external network.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';

const policy = '(version 1)(allow default)(deny network-outbound)';
const sandbox = '/usr/bin/sandbox-exec';
const command = 'printf installed-probe-ok';

function snapshot(source, env) {
  mkdirSync(source);
  const run = (program, ...args) => execFileSync(sandbox, ['-p', policy, program, ...args],
    { cwd: source, env, timeout: 15000 });
  const archive = path.join(source, 'plugin.tar');
  run('git', '-C', path.resolve(import.meta.dirname, '..'), 'archive', '-o', archive, 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', archive);
  run('git', 'init', '-q', '-b', 'main');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  return `git+${pathToFileURL(source).href}#main::path:plugins/aidrian`;
}

const hooks = ['hook-session-start.mjs', 'hook-bash-post.mjs'];
// Only these locally constructed messages may reach stderr. Assertion diffs can contain private paths or tool output.
class ProbeFailure extends Error {}

export function verifyInstall(dir, paths, trace, results) {
  assert.deepEqual(results, ['installed-probe-ok'], new ProbeFailure('unexpected shell result'));
  for (const script of hooks) {
    if (trace.some(row => row.step === 'run' && row.script === script && row.status !== 0)) {
      throw new ProbeFailure(`${script} failed`);
    }
  }
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 3], ...hooks.map(script => ['run', script, 0]),
  ], new ProbeFailure('unexpected hook trace'));
  assert.equal(paths.length, hooks.length, new ProbeFailure('unexpected script count'));
  const installed = path.dirname(path.dirname(paths[0]));
  const cache = path.join(dir, 'cache', 'opencode', 'npm');
  assert.match(path.relative(cache, installed), /^git-source-[a-f0-9]+\/\d+\/node_modules\/aidrian$/u, new ProbeFailure('unexpected install location'));
  assert.deepEqual(paths, hooks.map(script => path.join(installed, 'scripts', script)), new ProbeFailure('unexpected script paths'));
  const source = path.join(dir, 'source', 'plugins', 'aidrian');
  for (const name of ['package.json', 'opencode/server.mjs', 'opencode/bridge.mjs', 'opencode/routes.generated.json',
    ...hooks.map(script => `scripts/${script}`)]) {
    const actual = path.join(installed, name);
    assert.equal(realpathSync(actual), actual, new ProbeFailure(`unexpected link in ${name}`));
    assert.ok(readFileSync(actual).equals(readFileSync(path.join(source, name))), new ProbeFailure(`installed ${name} differs from Git`));
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-install-'));
  const file = name => path.join(dir, name);
  const results = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const replies = messages.filter(m => m.role === 'tool');
      results.push(...replies.map(m => m.content));
      const call = !replies.length && tools?.some(t => t.function?.name === 'shell');
      const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_probe', type: 'function',
        function: { name: 'shell', arguments: JSON.stringify({ command }) } }] } : { role: 'assistant', content: 'done' };
      stream(res, delta, call);
    } catch { res.writeHead(400).end(); }
  });
  try {
    const cwd = file('project');
    mkdirSync(cwd);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...isolateProject(cwd),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
      XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
      AIDRIAN_NODE: file('node-launcher'), AIDRIAN_OPENCODE_TRACE: file('trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    const spec = snapshot(file('source'), env);
    writeFileSync(env.AIDRIAN_NODE, `#!/bin/sh\nexec "$PROBE_NODE" --import "$PROBE_IMPORT" "$@"\n`, { mode: 0o700 });
    env.PROBE_NODE = process.execPath;
    env.PROBE_IMPORT = pathToFileURL(file('observe.mjs')).href;
    writeFileSync(file('observe.mjs'), `import { appendFileSync, realpathSync } from 'node:fs';
      appendFileSync(new URL('paths', import.meta.url), JSON.stringify(realpathSync(process.argv[1])) + '\\n');`);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify({ plugins: [spec], model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: {
        baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const local = `${policy}(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))`;
    await promisify(execFile)(sandbox, ['-p', local, 'opencode', 'run', '--standalone',
      '-m', 'localprobe/probe', 'Run the probe'], { cwd, env, timeout: 45000 });
    const lines = name => readFileSync(file(name), 'utf8').trim().split('\n').map(JSON.parse);
    verifyInstall(dir, lines('paths'), lines('trace'), results);
    console.log('Git install verified: node_modules/aidrian/scripts/{hook-session-start,hook-bash-post}.mjs exited 0. No blocking hook ran.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run().catch(error => {
    const reason = error instanceof ProbeFailure ? error.message : error.code ?? error.name;
    console.error(`Git install proof failed (${reason}). Requires macOS sandbox-exec and OpenCode 2.6.4.`);
    process.exitCode = 1;
  });
}
