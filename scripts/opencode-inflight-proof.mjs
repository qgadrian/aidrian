// Opt in with node scripts/opencode-inflight-proof.mjs. Only the spawned server supplies session ids.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { saveGateSnapshot } from '../plugins/aidrian/lib/gate-snapshot.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const command = 'echo $$ > started && sleep 8 && touch finished';
const prompt = 'Run the child deletion probe';

async function reply(req, res) {
  let text = '';
  for await (const chunk of req) text += chunk;
  const { messages, tools } = JSON.parse(text);
  if (!JSON.stringify(messages).includes(prompt) || messages.some(m => m.role === 'tool') ||
      !tools?.some(t => t.function?.name === 'shell')) return stream(res, { role: 'assistant', content: 'done' });
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'call_probe', type: 'function',
    function: { name: 'shell', arguments: JSON.stringify({ command }) } }] }, true);
}

function configure(dir, port) {
  const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('opencode.json', { plugins: [dir], model: 'localprobe/probe', provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true } },
  } } });
  write('package.json', { name: 'inflight-proof', type: 'module', exports: { '.': './server.mjs' } });
  // Preserve the host's event order, delaying consumption until the cascade has finished.
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(bridge.href)};
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    export default { id: 'inflight-proof', async setup(ctx) {
      writeFileSync(${JSON.stringify(path.join(dir, 'version'))}, ctx.app.version);
      const event = { async *subscribe(options) {
        for await (const item of ctx.event.subscribe(options)) {
          while (!existsSync(${JSON.stringify(path.join(dir, 'release'))})) await delay(10);
          yield item;
          appendFileSync(${JSON.stringify(path.join(dir, 'handled'))}, item.data.sessionID + '\\n');
        }
      } };
      await setup({ ...ctx, event });
    } };
  `);
}

async function until(check, label) {
  for (let i = 0; i < 500; i++) {
    const result = check();
    if (result) return result;
    await delay(20);
  }
  throw new Error(`Timed out: ${label}`);
}

export function verifyDeletion(rows, intact, cancelled) {
  const relevant = rows.filter(row => ['hook-bash-post.mjs', 'hook-session-end.mjs'].includes(row.script));
  assert.deepEqual(relevant.map(row => [row.script, row.step, row.status]), [
    ['hook-bash-post.mjs', 'skip', 'status'],
    ['hook-session-end.mjs', 'skip', 'children'],
    ['hook-session-end.mjs', 'skip', 'subagent'],
  ]);
  assert.ok(intact, 'Root records disappeared');
  assert.ok(cancelled, 'Expected cancellation before deletion events reached the bridge');
}

async function exercise(url, dir, env, password) {
  const file = name => path.join(dir, name);
  const read = name => readFileSync(file(name), 'utf8');
  async function api(route, method = 'GET', body) {
    const response = await fetch(`${url}/api/session${route}`, { method, redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-opencode-directory': dir,
        authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} failed: ${response.status}`);
    const result = text && JSON.parse(text);
    return method === 'POST' ? result.data : result;
  }
  const { id: root } = await api('', 'POST', { title: 'Disposable root' });
  assert.match(root, /^ses_\w+$/u);
  const child = await api('', 'POST', { parentID: root, title: 'Disposable child' });
  assert.equal(child.parentID, root);
  const list = () => api(`?parentID=${root}&limit=1`);
  assert.deepEqual((await list()).data.map(s => s.id), [child.id]);
  const snapshot = saveGateSnapshot(root, dir, { general: {} }, { env });
  assert.ok(snapshot?.startsWith(env.XDG_STATE_HOME + path.sep));
  const tracker = snapshot.replace(/\.json$/u, '.tracker.json');
  writeFileSync(tracker, '{}');
  const records = [snapshot, tracker].map(name => [name, readFileSync(name, 'utf8')]);
  await api(`/${child.id}/prompt`, 'POST', { text: prompt });
  await until(() => existsSync(file('started')) && read('started').trim(), 'shell start');
  const pid = Number(read('started'));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  process.kill(pid, 0);
  await api(`/${root}`, 'DELETE');
  const page = await list();
  assert.deepEqual(page.data, []);
  assert.ok(page.cursor.next == null && page.cursor.previous == null);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const cancelled = !existsSync(file('finished'));
  writeFileSync(file('release'), '');
  await until(() => existsSync(file('handled')) && read('handled').trim().split('\n').length >= 2, 'deletion events');
  assert.deepEqual(read('handled').trim().split('\n'), [root, child.id]);
  const rows = read('trace').trim().split('\n').map(JSON.parse);
  const intact = records.every(([name, value]) => readFileSync(name, 'utf8') === value);
  verifyDeletion(rows, intact, cancelled);
}

export async function startHost(dir, env) {
  const host = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], { cwd: dir, env });
  await once(host, 'spawn');
  return host;
}

async function terminate(host, ms) {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (host.exitCode !== null || host.signalCode !== null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      if (!host.kill(signal)) break;
      if (host.exitCode !== null || host.signalCode !== null) return;
      await once(host, 'exit', { signal: controller.signal });
      return;
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  if (host.exitCode === null && host.signalCode === null) throw new Error('Private server still running');
}

// Only the revision proof needs confirmation that the child's pipes also closed.
export async function stopHost(host, ms = 3000, closed) {
  if (!host) return;
  let timer;
  try {
    await terminate(host, ms);
    if (!closed) return;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Private server pipes still open')), ms);
    });
    await Promise.race([closed, timeout]);
  } catch {
    host.unref();
    for (const pipe of [host.stdin, host.stdout, host.stderr]) pipe?.destroy();
    throw new Error('Private server shutdown failed');
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-inflight-'));
  const model = createServer((req, res) => reply(req, res).catch(() => res.writeHead(400).end()));
  let host;
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    configure(dir, model.address().port);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    // serve starts its own listener. No --service flag or inherited service credentials.
    host = await startHost(dir, env);
    let output = '';
    host.stdout.on('data', chunk => { output += chunk; });
    host.stderr.on('data', chunk => { output += chunk; });
    const url = await until(() => output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0], 'private server');
    const password = await until(() => output.match(/server password (\S+)\n/u)?.[1], 'private password');
    await exercise(url, dir, env, password);
    const release = readFileSync(path.join(dir, 'version'), 'utf8');
    assert.match(release, /^2\.\d+\.\d+$/u);
    console.log(`OpenCode ${release}: child shell cancelled and list empty before event delivery; bridge skipped both deletions and retained both root records.`);
  } finally {
    try {
      await stopHost(host);
    } finally {
      model.close();
      model.closeAllConnections();
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(error => {
    console.error(error.stack?.match(/opencode-inflight-proof\.mjs:\d+/u)?.[0]);
    console.error('OpenCode in-flight deletion proof failed. Check the private temporary directory and host behavior.');
    process.exitCode = 1;
  });
}
