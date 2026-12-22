import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { READS_FOLDER, recordIssueReads } from '../plugins/aidrian/lib/project-issue-text.mjs';
import { markFolder } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { startHost, stopHost } from './opencode-inflight-proof.mjs';
import { isolateProject, scriptedModel } from './opencode-mcp-proof.mjs';
import { checkParents } from './opencode-proof.mjs';

const end = 'hook-session-end.mjs';
const stop = 'hook-stop.mjs';

async function until(check, label) {
  for (let i = 0; i < 500; i++) {
    const value = check();
    if (value) return value;
    await delay(30);
  }
  throw new Error(`Timed out: ${label}`);
}

export function seedReads(env, root, other) {
  assert.notEqual(root, other);
  const reads = path.join(markFolder(env), READS_FOLDER);
  assert.ok(reads.startsWith(env.XDG_STATE_HOME + path.sep));
  for (const id of [root, other]) {
    assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
    assert.equal(recordIssueReads(id, [{ key: 'TEST-1', text: { title: 'Synthetic issue' } }], { env }), 1);
  }
  const control = path.join(reads, other);
  const contents = () => readdirSync(control).map(name => [name, readFileSync(path.join(control, name))]);
  const before = contents();
  assert.equal(before.length, 1);
  const target = path.join(reads, root);
  assert.equal(readdirSync(target).length, 1);
  return rows => {
    assert.deepEqual(rows.filter(row => [stop, end].includes(row.script))
      .map(row => [row.script, row.step, row.status]), [[stop, 'run', 0], [end, 'run', 0]]);
    assert.equal(existsSync(target), false);
    assert.deepEqual(contents(), before);
  };
}

async function exercise(host, dir, env) {
  let output = '';
  for (const pipe of [host.stdout, host.stderr]) pipe.on('data', chunk => { output += chunk; });
  const url = await until(() => output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/u)?.[0], 'private listener');
  const password = await until(() => output.match(/server password (\S+)\n/u)?.[1], 'private password');
  async function api(route, method, body) {
    const response = await fetch(`${url}/api/session${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000), body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-opencode-directory': dir,
        authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') },
    });
    assert.ok(response.ok, `${method} failed: ${response.status}`);
    if (route === '') return (await response.json()).data;
    await response.body?.cancel();
  }
  const root = await api('', 'POST', { title: 'Disposable root' });
  const other = await api('', 'POST', { title: 'Control root' });
  assert.ok(root.parentID == null && other.parentID == null);
  assert.match(root.id, /^ses_[a-zA-Z0-9]+$/u);
  const trace = () => existsSync(env.AIDRIAN_OPENCODE_TRACE)
    ? readFileSync(env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  await api(`/${root.id}/prompt`, 'POST', { text: 'Reply done.' });
  await until(() => trace().some(row => row.script === stop && row.status === 0), 'root Stop');
  const verify = seedReads(env, root.id, other.id);
  await api(`/${root.id}`, 'DELETE');
  await until(() => trace().some(row => row.script === end), 'SessionEnd');
  verify(trace());
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-root-delete-'));
  const model = scriptedModel([], []);
  let prompted = false;
  model.on('request', req => { if (req.url === '/v1/chat/completions') prompted = true; });
  let host;
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const env = { ...isolateProject(dir), HOME: dir, TMPDIR: dir, PATH: process.env.PATH,
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
      plugins: [fileURLToPath(new URL('../plugins/aidrian/', import.meta.url))], model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', models: { probe: { name: 'probe' } },
        options: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'dummy' } } },
    }));
    console.log(`OpenCode ${cliVersion(execFileSync('opencode', ['--version'], { cwd: dir, env, encoding: 'utf8' }).trim())}`);
    host = await startHost(dir, env);
    await exercise(host, dir, env);
    assert.ok(prompted, 'Expected a scripted model request');
    console.log('Root SessionEnd removed only the deleted session’s issue reads.');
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

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
