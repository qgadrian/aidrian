import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const script = 'hook-subagent-stop.mjs';

export function configure(dir, url, bridge, single = false) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  if (bridge) {
    mkdirSync(path.join(dir, '.aidrian'));
    write('.aidrian/config.json', { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } });
  }
  const plugin = name => JSON.stringify(path.resolve(import.meta.dirname, '../plugins/aidrian/opencode', name));
  const imports = bridge ? `
    import { setup } from ${plugin('bridge.mjs')};
    import { GUARDS } from ${plugin('routes.mjs')};` : '';
  const setup = bridge ? `await setup(ctx, { guards: [...GUARDS,
        { event: 'SubagentStop', script: '${script}', fixture: 'subagent-stop' }] });` : '';
  write('package.json', { name: 'background-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    ${imports}
    export default { id: 'background-proof', async setup(ctx) {
      ${setup}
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
    ...(single && { model: 'localprobe/probe' }),
    agents: { worker: { mode: 'subagent', description: 'Delegate work',
      permissions: single ? [] : [{ action: 'subagent', resource: '*', effect: 'allow' }] } },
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

export function verifyBackground(events, bridge) {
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
  if (!bridge) return;
  const stops = rows => rows.filter(row => row.event === 'stop').map(row => [
    row.session_id, row.agent_id, row.running, row.sent_back, row.sent_back_for, row.output_sha256,
  ]);
  const pending = [root, worker, 1, false, [], null];
  assert.deepEqual(stops(bridge.beforeLeaf), [pending]);
  assert.deepEqual(stops(bridge.rows), [
    pending,
    [root, leaf, 0, false, [], reportHash('LEAF_DONE')],
    [root, worker, 0, false, [], reportHash('WORKER_DONE')],
  ]);
  const actions = bridge.trace.filter(row => row.script === script || row.step === 'send-back');
  assert.deepEqual(actions.map(row => [row.step, row.status]), [['run', 0], ['run', 0], ['run', 0]]);
}

export function fixture(events, beforeLeaf, holdWorker) {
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
      const dispatch = role !== 'LEAF' && !seen.has(role) && !(holdWorker && role === 'WORKER');
      seen.add(role);
      if (role === 'WORKER') await rootIdle.promise;
      if (role === 'WORKER' && holdWorker) await holdWorker(sessionID);
      if (role === 'LEAF') {
        await nestedVisible.promise;
        beforeLeaf();
      }
      respond(res, role, dispatch);
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run(bridge) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'background-proof-'));
  const events = [];
  const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
  const rows = () => lines('records/dispatch-log.jsonl');
  let beforeLeaf;
  const server = fixture(events, () => {
    if (bridge) beforeLeaf = rows();
  });
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    if (bridge) env.AIDRIAN_OPENCODE_TRACE = path.join(dir, 'trace');
    const options = { cwd: dir, env, timeout: 45000, killSignal: 'SIGKILL' };
    const exec = promisify(execFile);
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, `http://127.0.0.1:${server.address().port}`, bridge);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'ROOT'], options);
    verifyBackground(events, bridge && { beforeLeaf, rows: rows(), trace: lines('trace') });
    if (bridge) console.log('Bridge: worker report hash deferred until leaf completion; no send-back.');
    console.log(`OpenCode ${version}: nested completion woke the owning child before its final report reached the root.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run(process.argv.includes('--bridge'));
