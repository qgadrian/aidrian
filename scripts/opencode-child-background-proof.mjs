import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

function configure(dir, url) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  write('package.json', { name: 'background-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    export default { id: 'background-proof', async setup(ctx) {
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-session', event.sessionID);
        event.request.headers.set('x-kind', event.kind);
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID, background }) => {
        const { parentID } = await ctx.session.get({ sessionID });
        await fetch('${url}/idle', { method: 'POST', body: JSON.stringify({ sessionID, parentID, background }) });
      });
    } };
  `);
  write('opencode.json', {
    plugins: [dir],
    agents: { worker: { mode: 'subagent', description: 'Delegate work',
      permissions: [{ action: 'subagent', resource: '*', effect: 'allow' }] } },
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `${url}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

function respond(res, role, dispatch) {
  if (!dispatch) return stream(res, { role: 'assistant', content: `${role}_DONE` });
  const agent = role === 'ROOT' ? 'worker' : 'general';
  const prompt = role === 'ROOT' ? 'WORKER' : 'LEAF';
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `dispatch_${role}`, type: 'function',
    function: { name: 'subagent', arguments: JSON.stringify({ agent, description: `Run ${prompt}`, prompt }) } }] }, true);
}

export function verifyBackground(events) {
  const id = role => events.find(e => e.role === role)?.sessionID;
  const root = id('ROOT');
  const worker = id('WORKER');
  const leaf = id('LEAF');
  for (const session of [root, worker, leaf]) assert.match(session, /^ses_\w+$/u);
  assert.equal(new Set([root, worker, leaf]).size, 3);
  const entry = (sessionID, childSessionID) => ({ kind: 'subagent', sessionID, childSessionID });
  const nested = entry(worker, leaf);
  const idle = events.filter(e => !e.role).map(e => ({
    ...e, background: e.background.map(({ kind, sessionID, childSessionID }) => ({ kind, sessionID, childSessionID })),
  }));
  assert.deepEqual(idle, [
    { sessionID: root, background: [entry(root, worker)] },
    { sessionID: worker, parentID: root, background: [nested] },
    { sessionID: root, background: [nested] },
    { sessionID: leaf, parentID: worker, background: [] },
    { sessionID: worker, parentID: root, background: [] },
    { sessionID: root, background: [] },
  ]);
  const seen = new Map();
  const deliveries = events.flatMap((e, index) => {
    if (!e.users) return [];
    const results = e.users.filter(text => text.includes('<background-result'));
    const prior = seen.get(e.sessionID) ?? [];
    assert.deepEqual(results.slice(0, prior.length), prior);
    seen.set(e.sessionID, results);
    const previous = events.slice(0, index).findLast(event => event.background);
    return results.slice(prior.length).map(text => [e.sessionID, previous?.sessionID, text]);
  });
  const result = (session, state, name, extra = '') =>
    `<background-result kind="subagent" sessionID="${session}" state="${state}" description="Run ${name}">\n${name}_DONE${extra}\n</background-result>`;
  assert.deepEqual(deliveries, [
    [root, worker, result(worker, 'running', 'WORKER',
      `\n\nBackground work still running:\n- subagent (General, sessionID: ${leaf}): Run LEAF`)],
    [worker, leaf, result(leaf, 'completed', 'LEAF')],
    [root, worker, result(worker, 'completed', 'WORKER')],
  ]);
}

function fixture(events) {
  const seen = new Set();
  const rootIdle = Promise.withResolvers();
  const nestedVisible = Promise.withResolvers();
  let count = 0;
  return createServer(async (req, res) => {
    try {
      if (++count > 24) return res.writeHead(400).end();
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const body = JSON.parse(text);
      if (req.url === '/idle') {
        events.push(body);
        res.end();
        // Keep each dispatch outstanding until the root has observed it.
        if (!body.parentID && body.background.some(e => e.sessionID === body.sessionID)) rootIdle.resolve();
        if (!body.parentID && body.background.some(e => e.sessionID !== body.sessionID)) nestedVisible.resolve();
        return;
      }
      if (req.headers['x-kind'] !== 'primary') return respond(res, 'TITLE', false);
      const sessionID = req.headers['x-session'];
      const users = body.messages.filter(m => m.role === 'user').map(m => m.content);
      const role = ['WORKER', 'LEAF'].find(name => users[0].endsWith(name)) ?? 'ROOT';
      events.push({ sessionID, role, users });
      const dispatch = role !== 'LEAF' && !seen.has(role);
      seen.add(role);
      if (role === 'WORKER') await rootIdle.promise;
      if (role === 'LEAF') await nestedVisible.promise;
      respond(res, role, dispatch);
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'background-proof-'));
  const events = [];
  const server = fixture(events);
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const options = { cwd: dir, env, timeout: 20000, killSignal: 'SIGKILL' };
    const exec = promisify(execFile);
    assert.equal((await exec('opencode', ['--version'], options)).stdout.trim(), 'opencode v2.6.6');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, `http://127.0.0.1:${server.address().port}`);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'ROOT'], options);
    verifyBackground(events);
    console.log('OpenCode 2.6.6: nested completion woke the owning child before its final report reached the root.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
