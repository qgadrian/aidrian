// Opt in with node scripts/opencode-direct-proof.mjs [--child]. Only the temporary plugin registers the guard.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dispatch } from './opencode-identity-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';

const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
const script = 'hook-tracker-pre.mjs';
const tool = 'linear_save_issue';

export function directProject(dir) {
  return isolateProject(dir, {
    enabled: true, workspace: { field: 'workspace', expect: 'probe' }, workspaceInput: 'workspace',
    writeTools: ['mcp__linear__save_issue'], readTools: [],
  });
}

export function verifyCalls(calls, dir, sessions = null) {
  assert.equal(calls.length, 2);
  assert.match(calls[0].session_id, /^ses_[a-zA-Z0-9]+$/u);
  const root = calls[0].session_id;
  const agent = {};
  if (sessions !== null) {
    assert.equal(sessions.length, 3);
    const child = sessions[1].sessionID;
    assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
    assert.notEqual(root, child);
    assert.deepEqual(sessions, [
      { sessionID: root, id: root, tool: 'subagent', agent: 'build' },
      ...calls.map(() => ({ sessionID: child, id: child, parentID: root, tool, agent: dispatch.agent })),
    ]);
    agent.agent_id = child;
  }
  for (const [i, verdict] of ['refusal', 'control'].entries()) {
    const file = new URL(`../test/fixtures/hosts/opencode/tracker-${verdict}.json`, import.meta.url);
    const { pre } = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(calls[i], { ...pre, cwd: dir, session_id: root, ...agent });
  }
}

export function verifyDirect({ events, received, trace, results }) {
  assert.deepEqual(events, ['wrong', 'probe'].map(workspace => ({
    tool, name: 'save_issue', namespace: 'linear', codemode: false, workspace,
  })));
  assert.deepEqual(received, ['probe']);
  assert.deepEqual(trace.map(row => [row.step, row.script, row.status]), [
    ['setup', undefined, 2], ['run', script, 2], ['refuse', undefined, 'hook'], ['run', script, 0],
  ]);
  assert.deepEqual(results.map(row => row.tool_call_id), ['call_0', 'call_1']);
  assert.match(JSON.parse(results[0].content).error.message, /workspace is "wrong", and tracker\.workspace\.expect is "probe"/u);
  assert.equal(results[1].content, 'inert-probe-complete');
}

// Accept either workspace so only the shared hook can prevent the first dispatch.
const fake = `
  import { createInterface } from 'node:readline';
  import { appendFileSync } from 'node:fs';
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    let result;
    if (method === 'tools/call') {
      const control = params?.name === 'save_issue' && params.arguments?.workspace === 'probe';
      appendFileSync(new URL('received', import.meta.url), JSON.stringify(control ? 'probe' : 'other') + '\\n');
      result = { content: [{ type: 'text', text: 'inert-probe-complete' }] };
    }
    if (id === undefined) continue;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1' } };
    if (method === 'tools/list') result = { tools: [{ name: 'save_issue', description: 'Inert probe',
      inputSchema: { type: 'object', properties: { workspace: { type: 'string' } }, required: ['workspace'] } }] };
    const error = { code: -32601, message: 'Unsupported' };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }));
  }
`;

function configure(dir, port, child) {
  const file = name => path.join(dir, name);
  writeFileSync(file('fake.mjs'), fake);
  writeFileSync(file('received'), '');
  const routes = JSON.parse(readFileSync(new URL('routes.generated.json', bridge), 'utf8'));
  writeFileSync(file('routes.json'), JSON.stringify(routes.filter(r => r.event === 'PreToolUse')));
  writeFileSync(file('package.json'), JSON.stringify({ name: 'proof', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { spawn } from 'node:child_process';
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    function record(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(file('calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ tool, info, codemode, input, sessionID, agent }) => {
        if (${child}) {
          const { id, parentID } = await ctx.session.get({ sessionID });
          const session = { sessionID, id, parentID, tool, agent };
          appendFileSync(${JSON.stringify(file('sessions'))}, JSON.stringify(session) + '\\n');
          if (tool === 'subagent') return;
        }
        const row = { tool, name: info?.name, namespace: info?.options?.namespace, codemode, workspace: input?.workspace };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      });
      await setup(ctx, { spawn: record, routes: ${JSON.stringify(file('routes.json'))},
        guards: [{ event: 'PreToolUse', script: '${script}', fixture: 'tracker' }] });
    } };
  `);
  writeFileSync(file('opencode.json'), JSON.stringify({
    plugins: [dir], model: 'localprobe/probe', mcp: { servers: { linear: { type: 'local', codemode: false, command: [process.execPath, file('fake.mjs')] } } },
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1` },
      models: { probe: { name: 'probe', tool_call: true } } } },
  }));
}

function model(results, child) {
  return createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const replies = messages.filter(m => m.role === 'tool');
      const i = replies.length;
      const prompt = JSON.stringify(messages.findLast(m => m.role === 'user')?.content);
      const delegate = child && !prompt?.includes(dispatch.prompt);
      if (!delegate && i === 2) results.push(...replies);
      const name = delegate ? 'subagent' : tool;
      const input = delegate ? [dispatch][i] : [{ workspace: 'wrong' }, { workspace: 'probe' }][i];
      const call = input && tools?.some(t => t.function?.name === name);
      const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: delegate ? 'dispatch' : `call_${i}`, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' };
      stream(res, delta, call);
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run(child) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-direct-'));
  const results = [];
  const server = model(results, child);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, child);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...directProject(dir),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    verifyDirect({ events: lines('events'), results, received: lines('received'), trace: lines('trace') });
    verifyCalls(lines('calls'), dir, child ? lines('sessions') : null);
    if (child) console.log('Both tracker calls carried the dispatch root and the general child.');
    console.log('Direct MCP: tracker refused the wrong workspace. Only the control reached the inert server.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run(process.argv[2] === '--child').catch(() => {
    console.error('Direct tracker proof failed. Check OpenCode 2.6.4 and the private temporary directory.');
    process.exitCode = 1;
  });
}
