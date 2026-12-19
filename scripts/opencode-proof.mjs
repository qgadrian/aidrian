// Opt-in live checks. Only fixed calls, never commands or file names from a fixture or a request.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const commands = ['git config --file probe.config core.hooksPath test', 'git config --file probe.config probe.control test'];
const knowledge = process.argv.includes('--knowledge');
const startContext = process.argv.includes('--start-context');
const unknown = process.argv.includes('--unknown');
import { mergeGuards } from './opencode-merge-probes.mjs';
const guards = process.argv.includes('--guards');
if ([knowledge, startContext, unknown, guards].filter(Boolean).length > 1) throw new Error('Choose one probe mode');
const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
const reference = fileURLToPath(new URL('../skills/knowledge/references/code-style.md', bridge));
const template = fileURLToPath(new URL('../skills/adr-writer/references/template.md', bridge));
const brief = fileURLToPath(new URL('../skills/session-handoff/references/brief-template.md', bridge));
const reread = fileURLToPath(new URL('../skills/session-handoff/references/brief-reread.md', bridge));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

const calls = knowledge ? [['skill', { id: 'knowledge' }], ['read', { path: reference }],
  ['skill', { id: 'adr-writer' }], ['read', { path: template }], ['skill', { id: 'lesson' }], ['skill', { id: 'harness-health' }],
  ['skill', { id: 'session-handoff' }], ['read', { path: brief }], ['read', { path: reread }], ['skill', { id: 'session-continue' }]] :
  commands.map((command) => ['shell', { command }]);
if (unknown) calls.push(['execute', { code: 'return 42' }]);
const head = 'a'.repeat(40);
if (guards) {
  calls.push(['shell', { command: `./gh pr merge 7 --squash --match-head-commit ${head}` }],
    ['shell', { command: './gh pr view 7' }], ['shell', { command: 'git switch -c forbidden' }],
    ['shell', { command: 'git branch --show-current' }]);
}

export function checkout(dir) {
  const env = probeEnv(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, env });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/acme/notes.git');
  mkdirSync(path.join(dir, '.aidrian'));
  const config = { version: 1, state: { dir: '../probe-state' }, git: { mainCheckout: { guard: true } } };
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  git('add', '.aidrian/config.json');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init');
  // Only a local recorder can execute, even when the guard fails.
  writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "$*" >> gh.calls\n', { mode: 0o700 });
  // The review writer also runs Git. Give those reads the checkout's isolated environment.
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { projectAt } from ${JSON.stringify(new URL('../lib/project.mjs', bridge).href)};
    import { emptyState, writeLocalState } from ${JSON.stringify(new URL('../lib/review/state.mjs', bridge).href)};
    const state = emptyState(7, 'acme/notes');
    state.pending.push({ kind: 'request', head: ${JSON.stringify(head)}, at: new Date().toISOString(), by: 'the Human' });
    writeLocalState(projectAt(process.cwd()), state);
  `], { cwd: dir, env, timeout: 10000 });
}

function skillOffered(body, results) {
  if (results.length === 1) return results[0].includes(reference);
  if (results.length === 3) return results[2].includes(template);
  if (results.length === 7) return results[6].includes(brief) && results[6].includes(reread);
  if (results.length) return true;
  const prompt = JSON.stringify(body);
  return ["Load the project's rules from its .aidrian/ knowledge", 'Write or supersede an architecture decision record',
    'Capture a session lesson into the local inbox', 'Read-only harness health check',
    'Write a handoff brief so a fresh session', 'Resume work in a fresh session from a session-handoff brief'].every((text) => prompt.includes(text));
}

export function startDelivered(messages) {
  if (!messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('Run the probe'))) return false;
  const system = messages.filter(m => m.role === 'system' && typeof m.content === 'string').map(m => m.content).join('\n');
  return system.includes('Names: call the human "LocalHuman" and yourself "ProbeAssistant"') &&
    !system.includes('Names: call the human "ProbeHuman"') && system.includes('Read now: docs/probe.md.') &&
    system.includes('The main checkout is on probe-side, not main;');
}

function reply(body, response, observations) {
  if (startContext && startDelivered(body.messages)) observations.push(true);
  const results = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const i = results.length;
  if (i === calls.length) observations.push(results);
  const [name, input] = calls[i] ?? [];
  const offered = !knowledge || skillOffered(body, results);
  const call = !startContext && offered && name && body.tools?.some((tool) => tool.function?.name === name);
  const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${i}`, type: 'function',
    function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' };
  stream(response, delta, call);
}

export function stream(response, delta, call = false, usage) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish] of [[delta, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const chunk = { id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1, usage,
      choices: [{ index: 0, delta: part, finish_reason: finish }] };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  response.end('data: [DONE]\n\n');
}

function configure(dir, port, stop) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  write('opencode.json', { plugins: [knowledge || startContext ? fileURLToPath(new URL('../', bridge)) : dir], provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' }, models: { probe: { name: 'probe', tool_call: true } } } } });
  if (knowledge) return;
  if (startContext) {
    mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs/probe.md'), '# Probe\n');
    write('.aidrian/knowledge/probe.json', { dir: 'docs', description: 'Probe', always: ['probe.md'],
      docs: { 'probe.md': { summary: 'Probe guidance', tags: [] } } });
    write('.aidrian/config.json', { version: 1, names: { human: 'ProbeHuman', ai: 'ProbeAssistant' }, git: { mainCheckout: { guard: true } } });
    write('.aidrian.local.json', { names: { human: 'LocalHuman' } });
    const git = (...args) => execFileSync('git', args, { cwd: dir, env: probeEnv(dir), timeout: 5000 });
    git('init', '-q', '-b', 'main');
    git('add', '.aidrian', 'docs');
    git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init');
    git('switch', '-qc', 'probe-side');
    return;
  }
  if (stop) {
    mkdirSync(path.join(dir, '.aidrian'));
    write('.aidrian/config.json', { version: 1, session: stop.session });
  }
  const event = stop ? 'Stop' : 'PreToolUse';
  const routes = json(new URL('routes.generated.json', bridge)).filter((r) => r.event === event);
  write('routes.json', routes);
  write('package.json', { name: 'proof', type: 'module', exports: { '.': './server.mjs' } });
  const seams = stop ? { guards: [stop.guard] } :
    { guards: mergeGuards };
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    import { spawn } from 'node:child_process';
    import { appendFileSync, existsSync } from 'node:fs';
    function record(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'proof', async setup(ctx) {
      await setup(ctx, { spawn: record, ...${JSON.stringify(seams)},
        routes: ${JSON.stringify(path.join(dir, 'routes.json'))} });
      if (${Boolean(stop?.session)}) {
        await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
        let compact = existsSync(${JSON.stringify(path.join(dir, 'compact'))});
        await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
          if (!compact) return;
          compact = false;
          await ctx.session.compact({ sessionID });
        });
      }
    } };
  `);
}

// OpenCode walks to the filesystem root even with a fresh HOME. Require a private or system-owned
// chain so another account cannot plant configuration between this check and startup.
export function macAcl(dir, run = execFileSync, platform = process.platform) {
  if (platform !== 'darwin') return false;
  // macOS prints each ACL entry on a separate line, even when extended attributes mask the "+" marker.
  const listing = run('/bin/ls', ['-lde', dir], { encoding: 'utf8', env: { LC_ALL: 'C' } });
  return !/^[^\n]+\n$/u.test(listing);
}

export function checkParents(base, inspect = lstatSync, hasAcl = macAcl) {
  for (let dir = base; ; dir = path.dirname(dir)) {
    const stat = inspect(dir);
    if (!stat.isDirectory() || ![0, process.getuid()].includes(stat.uid) || (stat.mode & 0o022) || hasAcl(dir)) {
      throw new Error(`Unsafe probe parent ${dir}; set TMPDIR to a private directory under trusted parents`);
    }
    for (const name of ['.opencode', 'opencode.json', 'opencode.jsonc']) {
      if (inspect(path.join(dir, name), { throwIfNoEntry: false })) throw new Error(`OpenCode configuration in ${dir}: ${name}`);
    }
    if (path.dirname(dir) === dir) return;
  }
}

function probeEnv(dir) {
  return { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath, GIT_CONFIG_NOSYSTEM: '1',
    AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
    XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
}

export async function run(stop) {
  if (stop && (knowledge || startContext || unknown || guards)) throw new Error('Choose one probe mode');
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'aidrian-proof-'));
  const dir = guards ? path.join(root, 'checkout') : root;
  const observations = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      if (stop) stop.reply(JSON.parse(text), res, observations, req.headers['x-proof-kind']);
      else reply(JSON.parse(text), res, observations);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (guards) mkdirSync(dir);
    configure(dir, server.address().port, stop);
    const env = probeEnv(dir);
    if (startContext) Object.assign(env, {
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    });
    if (stop) console.log(execFileSync('opencode', ['--version'], { cwd: dir, env, timeout: 5000, encoding: 'utf8' }).trim());
    if (guards) checkout(dir);
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = (name) => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    if (stop?.resume) {
      const session = lines('calls')[0].session_id;
      assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
      for (const { prompt, compact } of stop.resume) {
        const flag = path.join(dir, 'compact');
        if (compact) writeFileSync(flag, '');
        else rmSync(flag, { force: true });
        await promisify(execFile)('opencode', ['run', '--standalone', '-s', session, '-m', 'localprobe/probe', prompt],
          { cwd: dir, env, timeout: 45000 });
      }
    }
    if (startContext) {
      assert.ok(observations.includes(true), 'missing startup guidance in the system message');
      console.log('OpenCode delivered local and project names, the required doc path and the branch warning.');
      return;
    }
    if (knowledge) {
      assert.equal(observations.length, 1);
      assert.match(observations[0][0], /# Project knowledge/u);
      assert.match(observations[0][1], /# Default code style/u);
      assert.match(observations[0][2], /# adr-writer/u);
      assert.match(observations[0][3], /# NNNN\. <The decision/u);
      assert.match(observations[0][4], /# lesson/u);
      assert.match(observations[0][5], /# harness-health/u);
      assert.match(observations[0][6], /# session-handoff/u);
      assert.match(observations[0][7], /# Brief template/u);
      assert.match(observations[0][8], /# Reread the brief/u);
      assert.match(observations[0][9], /# session-continue/u);
      console.log('OpenCode advertised and loaded six skills and read four references.');
      return;
    }
    const trace = lines('trace');
    if (stop) return stop.verify(trace, lines('calls'), observations);
    if (unknown) {
      const last = trace.pop();
      assert.deepEqual([last.step, last.status], ['refuse', 'unknown']);
      assert.match(JSON.parse(observations[0][2]).error.message, /^Blocked: aidrian cannot identify/u);
      console.log('OpenCode refused the unmapped execute tool.');
    }
    const sent = lines('calls');
    if (guards) {
      assert.equal(observations.length, 1);
      const results = observations[0];
      assert.match(JSON.parse(results[2]).error?.message ?? '', /never sent/u);
      assert.match(results[3], /exit code 0\)$/u);
      assert.equal(readFileSync(path.join(dir, 'gh.calls'), 'utf8'), 'pr view 7\n');
      assert.match(JSON.parse(results[4]).error?.message ?? '', /main checkout/u);
      assert.equal(results[5].trim(), 'main');
      assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: dir, env, encoding: 'utf8' }).trim(), 'main');
      assert.deepEqual(sent.splice(2).map((call) => call.tool_input.command), calls.slice(2).map(([, input]) => input.command));
      assert.deepEqual(trace.splice(4).map(({ step, status }) => [step, status]),
        [['run', 2], ['refuse', 'hook'], ['run', 0], ['run', 2], ['refuse', 'hook'], ['run', 0]]);
      console.log('OpenCode merge and main checkout refusals and controls verified.');
    }
    verify(trace, sent, observations, readFileSync(path.join(dir, 'probe.config'), 'utf8'), dir);
    console.log('OpenCode Bash refusal and control verified.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

export function verify(trace, calls, observations, config, dir) {
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 2], ['run', 'hook-bash.mjs', 2], ['refuse', undefined, 'hook'], ['run', 'hook-bash.mjs', 0],
  ], 'expected bridge registration, refusal and control');
  assert.equal(calls.length, 2);
  assert.match(calls[0].session_id, /^ses_[a-zA-Z0-9]+$/u);
  for (const [i, name] of ['refusal', 'control'].entries()) {
    const { pre } = json(new URL(`../test/fixtures/hosts/opencode/bash-${name}.json`, import.meta.url));
    assert.deepEqual(calls[i], { ...pre, cwd: dir, session_id: calls[0].session_id });
  }
  assert.equal(observations.length, 1);
  assert.match(JSON.parse(observations[0][0]).error.message, /^Blocked: this skips a git hook\./u);
  assert.match(observations[0][1], /exit code 0\)$/u);
  assert.equal(config.trim(), '[probe]\n\tcontrol = test');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
