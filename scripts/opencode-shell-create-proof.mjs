// Opt-in macOS probe. The model and private API both use loopback.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';

const commands = ['printf ok > allowed', 'printf ok > refused'];
const names = ['cold-refused', 'independent-allowed', 'independent-refused'];
const independent = names.map(name => `printf ok > ${name}`);
const refused = [commands[1], independent[0], independent[2]];
const creation = command => ['create.before', ['command', 'cwd', 'env', 'shell', 'timeout'],
  command, true, 'string', 'number', false, refused.includes(command)];

export function verifyShell({ startup, warm, statuses, markers }) {
  // The shell hook is installed before setup logs readiness. Either event can arrive first.
  const ready = startup.filter(row => row[0] !== 'create.before');
  assert.deepEqual(ready, [[proofVersion(ready[0]?.[0]), true]]);
  const blocked = statuses[0] === 500;
  assert.deepEqual(startup.filter(row => row[0] === 'create.before'), blocked ? [creation(independent[0])] : []);
  assert.deepEqual(warm, independent.slice(1).map(creation));
  assert.deepEqual(statuses, [blocked ? 500 : 200, 200, 500]);
  assert.deepEqual(markers, [blocked ? null : 'ok', 'ok', null]);
  return blocked ? 'blocked by the shell hook' : 'ran without a recorded shell hook';
}

export function listeningURL(stdout, timeout = 10000) {
  return new Promise((resolve, reject) => {
    let pending = '';
    const timer = setTimeout(() => fail(new Error('Timed out waiting for OpenCode listening announcement')), timeout);
    const ended = () => fail(new Error('OpenCode stdout closed before listening announcement'));
    function cleanup() {
      clearTimeout(timer);
      stdout.off('data', read).off('error', fail).off('end', ended).off('close', ended);
    }
    function fail(error) {
      cleanup();
      reject(error);
    }
    function read(chunk) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const match = /^(?:opencode )?server listening on (http:\/\/127\.0\.0\.1:([1-9]\d{0,4}))\/?$/u.exec(line.trim());
        if (match && Number(match[2]) <= 65535) {
          cleanup();
          resolve(match[1]);
          return;
        }
      }
    }
    stdout.on('data', read).once('error', fail).once('end', ended).once('close', ended);
  });
}

export function modelHandler(onRefusal) {
  let index = 0;
  const validMessage = m => typeof m?.role === 'string' &&
    (typeof m.content === 'string' || Array.isArray(m.content) ||
      (m.role === 'assistant' && Array.isArray(m.tool_calls)));
  const validTools = tools => Array.isArray(tools) && tools.every(t => typeof t?.function?.name === 'string');
  async function reply(req, res) {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    if (!Array.isArray(body?.messages) || !body.messages.length || !body.messages.every(validMessage) ||
        (body.tools !== undefined && !validTools(body.tools))) {
      throw new Error('Invalid model request');
    }
    if (body.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes('marker refused'))) {
      onRefusal();
    }
    const command = body.tools?.some(t => t.function.name === 'shell') && commands[index++];
    const delta = command ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${index}`, type: 'function',
      function: { name: 'shell', arguments: JSON.stringify({ command }) } }] } : { role: 'assistant', content: 'done' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [part, finish] of [[delta, null], [{}, command ? 'tool_calls' : 'stop']]) {
      const chunk = { id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1,
        choices: [{ index: 0, delta: part, finish_reason: finish }] };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  }
  return (req, res) => reply(req, res).catch(() => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    try {
      res.writeHead(400).end();
    } catch {
      res.destroy();
    }
  });
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-shell-'));
  const file = (name) => path.join(dir, name);
  const events = () => readFileSync(file('events'), 'utf8').trim().split('\n').map(JSON.parse);
  let refusalSeen = false;
  const server = createServer(modelHandler(() => { refusalSeen = true; }));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    writeFileSync(file('package.json'), JSON.stringify({ name: 'shell-proof', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(file('server.mjs'), `
      import { appendFileSync } from 'node:fs';
      const log = row => appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      export default { id: 'shell-proof', async setup(ctx) {
        await ctx.shell.hook('create.before', async e => {
          const refuse = ${JSON.stringify(refused)}.includes(e.command);
          log(['create.before', Object.keys(e).sort(), e.command, e.cwd === ctx.location.directory,
            typeof e.shell, typeof e.timeout, 'OPENCODE_SESSION_ID' in e.env, refuse]);
          if (refuse) throw new Error('marker refused');
        });
        await ctx.tool.hook('execute.before', async e => log([e.tool, e.input.command]));
        log([ctx.app.version, ctx.location.directory === ${JSON.stringify(dir)}]);
      } };
    `);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: file('state'),
      XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' };
    const policy = `(version 1)(allow default)(deny network-outbound)(allow network-outbound
      (remote tcp "localhost:*") (remote unix-socket))`;
    await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, 'opencode', 'run', '--standalone',
      '-m', 'localprobe/probe', 'Run shell proof'], { cwd: dir, env, timeout: 45000 });
    assert.ok(refusalSeen, 'Expected shell refusal in tool result');
    const version = proofVersion(events()[0]?.[0]);
    const ready = [version, true];
    const normal = [ready, ...commands.flatMap(command => [['shell', command], creation(command)])];
    assert.deepEqual(events(), normal);
    const password = randomBytes(32).toString('hex');
    const child = spawn('/usr/bin/sandbox-exec', ['-p', policy, 'opencode', 'serve', '--port', '0'],
      { cwd: dir, env: { ...env, OPENCODE_PASSWORD: password }, timeout: 30000 });
    const closed = once(child, 'close');
    const statuses = [];
    let startup;
    try {
      const url = await Promise.race([listeningURL(child.stdout), closed.then(() => {
        throw new Error('OpenCode stopped before listening');
      })]);
      const headers = { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
        'Content-Type': 'application/json' };
      const api = (route) => `${url}/api/${route}?location[directory]=${encodeURIComponent(dir)}`;
      for (const command of independent) {
        if (command === independent[1]) {
          const warm = await fetch(api('session'), { method: 'POST', headers, body: '{}', redirect: 'error' });
          assert.equal(warm.status, 200);
          const deadline = Date.now() + 5000;
          const sinceLaunch = () => events().slice(normal.length);
          while (!sinceLaunch().some(row => row[0] === ready[0]) && Date.now() < deadline) await delay(25);
          startup = sinceLaunch();
          assert.deepEqual(startup.filter(row => row[0] === ready[0]), [ready]);
        }
        const response = await fetch(api('shell'), {
          method: 'POST', headers, body: JSON.stringify({ command, cwd: dir }), redirect: 'error' });
        statuses.push(response.status);
        if (!response.ok) {
          assert.equal(response.status, 500);
          await response.body?.cancel();
        } else {
          const { data } = await response.json();
          let state = data;
          while (state.status === 'running') {
            await delay(25);
            const result = await fetch(api(`shell/${data.id}`), { headers, redirect: 'error' });
            assert.equal(result.status, 200);
            state = (await result.json()).data;
          }
          assert.equal(state.status, 'exited');
        }
      }
    } finally {
      child.kill();
      await closed;
    }
    const rows = events();
    const boundary = normal.length + startup.length;
    assert.deepEqual(rows.slice(0, boundary), [...normal, ...startup]);
    assert.equal(readFileSync(file('allowed'), 'utf8'), 'ok');
    assert.equal(existsSync(file('refused')), false);
    const markers = names.map(name => existsSync(file(name)) ? readFileSync(file(name), 'utf8') : null);
    const outcome = verifyShell({ startup, warm: rows.slice(boundary), statuses, markers });
    console.log(`OpenCode ${version}: cold API shell ${outcome}. Normal and warm API refusals blocked both markers.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
