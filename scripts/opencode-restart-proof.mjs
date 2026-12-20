// Opt in with node scripts/opencode-restart-proof.mjs. Only the temporary plugin routes reads.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

const marker = 'private restart marker';
const rootPrompt = 'Dispatch restart probe';
const childPrompt = 'Read restart probe';

function reply({ messages, tools }, res, turn) {
  const at = messages.findLastIndex(m => m.role === 'user');
  const text = JSON.stringify(messages[at]?.content) ?? '';
  const results = messages.slice(at + 1).filter(m => m.role === 'tool');
  const child = text.includes(childPrompt);
  const name = child ? 'read' : 'subagent';
  const id = `call_${name}_${turn.index}`;
  if (child && results.some(m => m.tool_call_id === id && JSON.stringify(m.content).includes(marker))) turn.read = true;
  if (results.length || !tools?.some(t => t.function?.name === name) || (!child && !text.includes(rootPrompt))) {
    return stream(res, { role: 'assistant', content: 'done' });
  }
  const input = child ? { path: 'marker.txt' } : { agent: 'general', description: 'Check restart identity',
    prompt: `${childPrompt} ${turn.index}`, sessionID: turn.child };
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
    function: { name, arguments: JSON.stringify(input) } }] }, true);
}

function configure(dir, port) {
  const file = name => path.join(dir, name);
  const write = (name, value) => writeFileSync(file(name), JSON.stringify(value));
  write('opencode.json', { plugins: [dir], model: 'localprobe/probe', provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true } },
  } } });
  write('package.json', { name: 'restart-proof', type: 'module', exports: { '.': './server.mjs' } });
  writeFileSync(file('marker.txt'), marker);
  write('routes.json', [{ event: 'PreToolUse', matcher: '*', script: 'hook-record.mjs', args: [], timeoutMs: 5000 }]);
  writeFileSync(file('hook-record.mjs'), `
    import { appendFileSync, readFileSync } from 'node:fs';
    appendFileSync(new URL('calls', import.meta.url), readFileSync(0, 'utf8') + '\\n');
  `);
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { setup } from ${JSON.stringify(new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url))};
    export default { id: 'restart-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const { id, parentID } = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, sessionID, id, parentID, tool, agent, resume: input.sessionID };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      });
      await setup(ctx, { events: { PreToolUse: 'execute.before' }, scripts: ${JSON.stringify(dir)},
        routes: ${JSON.stringify(file('routes.json'))} });
    } };
  `);
}

export function verifyTurn(events, calls, read, prior) {
  const root = events[0].sessionID;
  const child = events[1].sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const version = proofVersion(events[0].version);
  if (prior) assert.deepEqual({ root, child, version }, prior);
  assert.deepEqual(events, [
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', ...(prior && { resume: child }) },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent: 'general' },
  ]);
  assert.deepEqual(calls.map(c => [c.hook_event_name, c.tool_name, c.session_id, c.agent_id]), [
    ['PreToolUse', 'subagent', root, undefined], ['PreToolUse', 'read', root, child],
  ]);
  assert.equal(calls[1].tool_input.path, 'marker.txt');
  assert.equal(read, true);
  return { root, child, version };
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-restart-'));
  let turn;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res, turn);
    } catch { res.writeHead(400).end(); }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const rows = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    let prior;
    for (const index of [0, 1, 2]) {
      turn = { index, child: prior?.child };
      for (const name of ['events', 'calls']) writeFileSync(path.join(dir, name), '');
      const resume = prior ? ['-s', prior.root] : [];
      await promisify(execFile)('opencode', ['run', '--standalone', ...resume, '-m', 'localprobe/probe', `${rootPrompt} ${index}`],
        { cwd: dir, env, timeout: 45000 });
      prior = verifyTurn(rows('events'), rows('calls'), turn.read, prior);
    }
    console.log(`OpenCode ${prior.version} retained root and child identities on reads after two standalone restarts.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(() => {
    console.error('OpenCode restart proof failed. Check standalone support and version.');
    process.exitCode = 1;
  });
}
