// Opt-in macOS probe. The model and private API both use loopback.
import assert from 'node:assert/strict';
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
const ready = ['2.6.4', true];
const creation = command => ['create.before', ['command', 'cwd', 'env', 'shell', 'timeout'],
  command, true, 'string', 'number', false, refused.includes(command)];

export function verifyShell({ startup, warm, statuses, markers }) {
  // The shell hook is installed before setup logs readiness. Either event can arrive first.
  assert.deepEqual(startup.filter(row => row[0] !== 'create.before'), [ready]);
  const blocked = statuses[0] === 500;
  assert.deepEqual(startup.filter(row => row[0] === 'create.before'), blocked ? [creation(independent[0])] : []);
  assert.deepEqual(warm, independent.slice(1).map(creation));
  assert.deepEqual(statuses, [blocked ? 500 : 200, 200, 500]);
  assert.deepEqual(markers, [blocked ? null : 'ok', 'ok', null]);
  return blocked ? 'blocked by the shell hook' : 'ran without a recorded shell hook';
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-shell-'));
  const file = (name) => path.join(dir, name);
  const events = () => readFileSync(file('events'), 'utf8').trim().split('\n').map(JSON.parse);
  let index = 0;
  let refusalSeen = false;
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    if (body.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes('marker refused'))) {
      refusalSeen = true;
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
  });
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
    const normal = [ready, ...commands.flatMap(command => [['shell', command], creation(command)])];
    assert.deepEqual(events(), normal);
    const password = randomBytes(32).toString('hex');
    const child = spawn('/usr/bin/sandbox-exec', ['-p', policy, 'opencode', 'serve', '--port', '0'],
      { cwd: dir, env: { ...env, OPENCODE_PASSWORD: password }, timeout: 30000 });
    const closed = once(child, 'close');
    const statuses = [];
    let startup;
    try {
      const [line] = await Promise.race([once(child.stdout, 'data'), closed]);
      const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
      assert.ok(url);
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
    console.log(`OpenCode 2.6.4: cold API shell ${outcome}. Normal and warm API refusals blocked both markers.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
