import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

const reminder = 'IDLE_RECHECK';
const prompt = 'CHILD_PROBE';
const initial = 'CHILD_INITIAL';
const revised = 'CHILD_REVISED';

export function verifyIdle(enabled, events, requests) {
  const children = events.filter(event => event.parentID);
  const { sessionID: child, parentID: root } = children[0] ?? {};
  for (const id of [child, root]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(children, (enabled ? [true, false] : [false]).map(send =>
    ({ sessionID: child, parentID: root, send })));
  assert.ok(events.some(event => event.sessionID === root));
  for (const event of events.filter(event => !event.parentID)) {
    assert.deepEqual(event, { sessionID: root, send: false });
  }
  const turns = requests.filter(r => r.sessionID === child);
  assert.equal(turns.length, enabled ? 2 : 1);
  assert.ok(turns[0].users.at(-1).endsWith(prompt));
  if (enabled) assert.deepEqual(turns[1].users, [...turns[0].users, reminder]);
  const deliveries = requests.flatMap(r => r.users.filter(text => text.includes(reminder)).map(() => r.sessionID));
  assert.deepEqual(deliveries, enabled ? [child] : []);
  assert.equal(requests.at(-1).sessionID, root);
  const results = requests.flatMap(r => r.users.filter(text => text.includes('<background-result'))
    .map(text => [r.sessionID, text]));
  assert.deepEqual(results, [[root, `<background-result kind="subagent" sessionID="${child}" state="completed" description="Check idle delivery">
${enabled ? revised : initial}
</background-result>`]]);
}

function configure(dir, port, enabled) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('package.json', { name: 'idle-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'idle-proof', async setup(ctx) {
      let sent = false;
      await ctx.session.hook('http.request', event => {
        event.request.headers.set('x-proof-session', event.sessionID);
        event.request.headers.set('x-proof-kind', event.kind);
      });
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        const { parentID } = await ctx.session.get({ sessionID });
        const send = Boolean(parentID && !sent && ${enabled});
        if (send) {
          sent = true;
          await ctx.session.synthetic({ sessionID, text: '${reminder}' });
        }
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))},
          JSON.stringify({ sessionID, parentID, send }) + '\\n');
      });
    } };
  `);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

async function run(enabled) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'idle-proof-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const users = messages.filter(m => m.role === 'user').map(m => m.content);
      const child = users.some(text => text.includes(prompt));
      const dispatch = !child && !messages.some(m => m.role === 'tool') &&
        tools?.some(t => t.function?.name === 'subagent');
      if (req.headers['x-proof-kind'] === 'primary') requests.push({ sessionID: req.headers['x-proof-session'], users });
      const content = child ? users.join('').includes(reminder) ? revised : initial : 'PARENT_DONE';
      stream(res, dispatch ? { role: 'assistant', tool_calls: [{ index: 0, id: 'dispatch', type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify({ agent: 'general',
          description: 'Check idle delivery', prompt }) } }] } : { role: 'assistant', content }, dispatch);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const options = { cwd: dir, env, timeout: 45000 };
    const exec = promisify(execFile);
    assert.equal((await exec('opencode', ['--version'], options)).stdout.trim(), 'opencode v2.6.6');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, enabled);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    const events = readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n').map(JSON.parse);
    verifyIdle(enabled, events, requests);
    console.log(`OpenCode 2.6.6: ${enabled ? 'one child reminder and revised result' : 'clean child and initial result'} verified.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const enabled of [true, false]) await run(enabled);
}
