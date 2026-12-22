// Opt-in macOS proof. Only the disposable Bun process imports the SDK.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { model, verifyHistory } from './opencode-compaction-proof.mjs';
import { checkParents } from './opencode-proof.mjs';

export function verify({ id, rows, resumed }, requests) {
  assert.equal(rows.length, 2);
  const [first, last] = rows;
  assert.deepEqual(rows.map(row => row.sessionID), [id, id]);
  verifyHistory(last.text, requests);
  const lines = last.text.trim().split('\n');
  assert.equal(first.text, `${lines[0]}\n${lines[1]}\n`);
  assert.equal(first.boundary, JSON.parse(lines[1]).boundary);
  assert.equal(last.boundary, first.boundary);
  assert.equal(resumed, last.text);
}

const reader = new URL('../plugins/aidrian/lib/hosts/opencode-transcript.mjs', import.meta.url);
const probe = `
  import { OpenCode } from '@opencode/sdk';
  import { readClientUsage } from ${JSON.stringify(reader.href)};
  const rows = [];
  let firstPage, resumed;
  const done = Promise.withResolvers();
  let requested = false;
  const plugin = { id: 'embedded-history', async setup(ctx) {
    await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
    await ctx.session.hook('context', async ({ sessionID }) => {
      if (requested) return;
      requested = true;
      await ctx.session.compact({ sessionID });
    });
    await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
      const text = await readClientUsage(host, sessionID);
      const context = await ctx.session.context({ sessionID });
      rows.push({ sessionID, text, boundary: context[0]?.id });
      if (rows.length === 1) {
        firstPage = await host.message.list({ sessionID, order: 'asc', limit: 100 });
        if (!firstPage.cursor?.next) throw new Error('No continuation cursor');
        await ctx.session.synthetic({ sessionID, text: 'Continue the probe' });
      } else {
        resumed = await readClientUsage({ message: { list(query, options) {
          return query.cursor ? host.message.list(query, options) : firstPage;
        } } }, sessionID);
        done.resolve();
      }
    });
  }};
  const host = await OpenCode.create({ plugins: [plugin] });
  try {
    const { id } = await host.sessions.create({ location: { directory: process.cwd() } });
    await host.sessions.prompt({ sessionID: id, text: 'Run the probe' });
    // Prompt submission can return before the first idle callback.
    const timer = setTimeout(() => done.reject(new Error('Missing idle history')), 30000);
    await done.promise.finally(() => clearTimeout(timer));
    console.log(JSON.stringify({ id, rows, resumed }));
  } finally {
    await host.close();
  }
`;

export async function probeResult(execution, expectExit = false) {
  let output;
  try {
    output = await execution;
  } catch (error) {
    if (!expectExit || error.code !== 17 || error.signal || error.killed) throw error;
    return JSON.parse(error.stdout);
  }
  assert.ok(!expectExit, 'Expected abrupt exit before host.close');
  return JSON.parse(output.stdout);
}

export function embeddedPolicy(port) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  return `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:${port}"))`;
}

export function verifyNetwork([provider, control], accepts) {
  assert.equal(provider, 'connected');
  assert.ok(['EPERM', 'EACCES'].includes(control), `Expected control permission denial, got ${control}`);
  assert.equal(accepts, 0);
}

async function checkNetwork(server, sandbox) {
  let accepts = 0;
  const control = createServer(socket => {
    accepts++;
    socket.destroy();
  });
  try {
    control.listen(0, '127.0.0.1');
    await once(control, 'listening');
    const ports = [server.address().port, control.address().port];
    const { stdout } = await sandbox(['-e', `
      // Bun's node:net can report ECONNREFUSED instead of the Darwin connect errno.
      import { dlopen, ptr, read } from 'bun:ffi';
      const { socket, connect, close, __error } = dlopen('/usr/lib/libSystem.B.dylib', {
        socket: { args: ['i32', 'i32', 'i32'], returns: 'i32' },
        connect: { args: ['i32', 'ptr', 'u32'], returns: 'i32' },
        close: { args: ['i32'], returns: 'i32' },
        __error: { args: [], returns: 'ptr' },
      }).symbols;
      const errno = __error();
      const results = [];
      for (const port of ${JSON.stringify(ports)}) {
        // Darwin sockaddr_in: length, AF_INET, network-order port, IPv4, padding.
        const address = new Uint8Array(16);
        address.set([16, 2, port >> 8, port & 255, 127, 0, 0, 1]);
        const fd = socket(2, 1, 0);
        if (fd < 0) throw new Error('socket failed');
        try {
          const rc = connect(fd, ptr(address), address.length);
          const code = read.i32(errno);
          results.push(rc === 0 ? 'connected' : ({1: 'EPERM', 13: 'EACCES'}[code] ?? code));
        } finally {
          close(fd);
        }
      }
      console.log(JSON.stringify(results));
    `], 5000);
    verifyNetwork(JSON.parse(stdout), accepts);
  } finally {
    await new Promise(resolve => control.close(resolve));
  }
}

export async function runEmbedded(prepare, { primaryTokens, provider = model } = {}) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-embedded-'));
  const requests = [];
  let withhold;
  const server = provider(requests, { cached: true, primaryTokens, withhold: (...args) => withhold?.(...args) });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const cwd = path.join(dir, 'project');
    mkdirSync(cwd);
    const trial = prepare(dir, cwd);
    const { program, check, reopen, interrupt } = trial;
    withhold = trial.withhold;
    writeFileSync(path.join(cwd, 'probe.mjs'), program);
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
    writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify({
      permissions: trial.permissions,
      agents: trial.agents,
      model: 'localprobe/probe', small_model: 'localprobe/probe', provider: { localprobe: {
        npm: '@ai-sdk/openai-compatible', options: { baseURL, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true, limit: trial.limit } },
      } },
    }));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    const exec = promisify(execFile);
    await exec('npm', ['install', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund', '@opencode/sdk@2.6.6'],
      { cwd: dir, env, timeout: 300000 });
    const policy = embeddedPolicy(server.address().port);
    const sandbox = (args, timeout) => exec('/usr/bin/sandbox-exec', ['-p', policy, 'bun', '--no-install', ...args],
      { cwd, env, timeout, killSignal: 'SIGKILL' });
    await checkNetwork(server, sandbox);
    const run = expectExit => probeResult(sandbox(['probe.mjs'], 45000), expectExit);
    const result = await run(interrupt);
    await check(result, requests);
    if (reopen) {
      const count = requests.length;
      const recovery = reopen(result);
      writeFileSync(path.join(cwd, 'probe.mjs'), recovery.program);
      recovery.check(await run());
      assert.equal(requests.length, count);
    }
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function isProofEntry(meta, entry = process.argv[1], options = process.execArgv) {
  if (typeof meta.main === 'boolean') return meta.main;
  // Before Node 22.18, eval and print can put an arbitrary argument in the script slot.
  if (!entry || options.some(arg => /^(?:-[ep]+$|--(?:eval|print)(?:=|$))/.test(arg))) return false;
  try {
    return realpathSync(entry) === realpathSync(meta.filename);
  } catch {
    // An importer may supply an argv entry that is not a file.
    return false;
  }
}

if (isProofEntry(import.meta)) {
  await runEmbedded(() => ({ program: probe, check: verify }));
  console.log('Embedded SDK 2.6.6: idle history includes both primary requests and one completed boundary.');
}
