// Opt-in macOS proof. Only the disposable Bun process imports the SDK.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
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

export async function runEmbedded(prepare, { primaryTokens } = {}) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-embedded-'));
  const requests = [];
  let withhold;
  const server = model(requests, { cached: true, primaryTokens, withhold: (...args) => withhold?.(...args) });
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
      model: 'localprobe/probe', small_model: 'localprobe/probe', provider: { localprobe: {
        npm: '@ai-sdk/openai-compatible', options: { baseURL, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } },
      } },
    }));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    const exec = promisify(execFile);
    await exec('npm', ['install', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund', '@opencode/sdk@2.6.6'],
      { cwd: dir, env, timeout: 300000 });
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*"))';
    const run = expectExit => probeResult(exec('/usr/bin/sandbox-exec', ['-p', policy, 'bun', '--no-install', 'probe.mjs'],
      { cwd, env, timeout: 45000, killSignal: 'SIGKILL' }), expectExit);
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
