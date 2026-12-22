// Opt-in macOS transport proofs. Each fixture supplies its own fixed calls.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

const plugin = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
const command = 'aidrian report health --json';
const policy = `(version 1)(allow default)(deny network-outbound)(allow network-outbound
  (remote tcp "localhost:*") (remote unix-socket))`;

export function nextCall(body, step, file) {
  const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results.length, step);
  if (step === 0) {
    assert.ok(JSON.stringify(body).includes('Read-only harness health check from aidrian report health'));
    return ['skill', { id: 'harness-health' }];
  }
  assert.match(results[0], /# harness-health/u);
  assert.ok(results[0].includes(command));
  if (step === 1) return ['shell', { command }];
  assert.equal(step, 2);
  const report = JSON.parse(results[1]);
  assert.equal(report.file, file);
  assert.equal(report.since, '30d');
  assert.equal(report.signals.reviews.rounds.n, 0);
  const problem = report.problems.find(p => p.kind === 'redispatch' && p.subject === 'probe-agent');
  assert.equal(problem?.sample.n, 10);
  assert.equal(problem.value, 90);
  return null;
}

function health({ file, run, dir }) {
  writeFileSync(file('bin/gh'), `#!/bin/sh
case "$1" in
  repo) echo '{"nameWithOwner":"probe/fixture"}' ;;
  pr) echo queried > "$HOME/forge-called"; echo '[]' ;;
  *) exit 1 ;;
esac\n`, { mode: 0o700 });
  const state = run(path.join(plugin, 'bin/aidrian'), 'state').trim();
  assert.ok(path.resolve(state).startsWith(`${dir}/`));
  mkdirSync(state, { recursive: true });
  const log = path.join(state, 'dispatch-log.jsonl');
  const rows = Array.from({ length: 10 }, (_, i) => JSON.stringify({ event: 'dispatch', ts: new Date().toISOString(),
    session_id: 'synthetic', agent_id: `probe-${i}`, agent_type: 'probe-agent', description: 'same task' }));
  writeFileSync(log, `${rows.join('\n')}\n`);
  return {
    call: (body, step) => nextCall(body, step, log),
    verify() {
      assert.equal(readFileSync(file('forge-called'), 'utf8').trim(), 'queried');
      console.log('OpenCode loaded harness-health and returned the real CLI report: 9 of 10 synthetic dispatches repeated.');
    },
  };
}

function fixture(dir, port, prepare) {
  const file = name => path.join(dir, name);
  const bin = file('bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, file('bin/node'));
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, SHELL: '/bin/sh', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_CEILING_DIRECTORIES: path.dirname(dir),
    XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
  const run = (...args) => execFileSync('/usr/bin/sandbox-exec', ['-p', policy, ...args], { cwd: dir, env, encoding: 'utf8' });
  run('git', 'init', '-q', '-b', 'main');
  mkdirSync(file('.aidrian'));
  writeFileSync(file('.aidrian/config.json'), '{"version":1}');
  writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [plugin], provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' }, models: { probe: { name: 'probe', tool_call: true } } } } }));
  return { env, ...prepare({ dir, file, run, env }) };
}

export async function runSkillProof(prepare, { separateCheckout = false } = {}) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'aidrian-skill-proof-'));
  const dir = separateCheckout ? path.join(root, 'checkout') : root;
  let step = 0;
  let failure;
  let project;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      if (!body.tools?.length) return stream(res, { role: 'assistant', content: 'done' });
      const call = project.call(body, step);
      step += 1;
      if (call) {
        const [name, input] = call;
        assert.ok(body.tools.some(tool => tool.function.name === name));
        return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `call_${step}`, type: 'function',
          function: { name, arguments: JSON.stringify(input) } }] }, true);
      }
    } catch (error) {
      failure ??= error;
    }
    stream(res, { role: 'assistant', content: project?.reply?.() ?? 'done' });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (separateCheckout) mkdirSync(dir);
    project = fixture(dir, server.address().port, prepare);
    const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    const { stdout } = await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, binary, 'run', '--standalone', '-m', 'localprobe/probe', project.prompt ?? 'Run the probe'],
      { cwd: project.cwd ?? dir, env: project.env, timeout: 45000 });
    if (failure) throw failure;
    assert.equal(project.leafSteps?.() ?? step, project.expectedSteps ?? 3);
    project.verifyOutput?.(stdout);
    project.verify();
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSkillProof(health);
