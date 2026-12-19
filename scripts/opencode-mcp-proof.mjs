// Opt in with node scripts/opencode-mcp-proof.mjs. The plugin observes identity only; no guards run.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { infoRead, standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { checkParents } from './opencode-proof.mjs';

const fixture = new URL('../test/fixtures/opencode-mcp-identity.json', import.meta.url);
const tool = 'linear_save_issue';
const standard = 'mcp__linear__save_issue';

export function verify(events, results) {
  assert.deepEqual(results, [true, true], 'expected both fixed MCP results at the model');
  assert.deepEqual(events, JSON.parse(readFileSync(fixture, 'utf8')).events);
  for (const [index, event] of events.entries()) {
    const info = infoRead(event.info);
    if (index === 2) { // Before the repaired call, even though codemode is true.
      assert.equal(standardToolName(event.tool, info), null);
      continue;
    }
    assert.equal(standardToolName(event.tool, info), standard);
    const hook_event_name = event.hook === 'execute.before' ? 'PreToolUse' : 'PostToolUse';
    const input = opencode.hookInput({ hook_event_name, tool_name: event.tool, tool_input: {}, opencode: { info } });
    assert.deepEqual([input.tool_name, input.raw_tool_name], [standard, tool]);
  }
}

// Written into the disposable directory. No dependency installation, tracker client or persistence.
const fake = `
  import { createInterface } from 'node:readline';
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1' } };
    if (method === 'tools/list') result = { tools: [{ name: 'save_issue', description: 'Inert probe',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
    if (method === 'tools/call' && params.name === 'save_issue' && !Object.keys(params.arguments ?? {}).length)
      result = { content: [{ type: 'text', text: 'inert-probe-complete' }] };
    const error = { code: -32601, message: 'Unsupported' };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }));
  }
`;

function configure(dir, port) {
  const file = (name) => path.join(dir, name);
  writeFileSync(file('fake.mjs'), fake);
  writeFileSync(file('package.json'), JSON.stringify({ name: 'proof', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'proof', async setup(ctx) {
      for (const hook of ['execute.before', 'execute.after']) {
        await ctx.tool.hook(hook, ({ tool, info, codemode }) => {
          if (tool === 'execute') return;
          const identity = info ? { name: info.name, options: { namespace: info.options?.namespace } } : null;
          appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify({ hook, tool, codemode, info: identity }) + '\\n');
        });
      }
    } };
  `);
  writeFileSync(file('opencode.json'), JSON.stringify({
    plugins: [dir], mcp: { servers: { linear: { type: 'local', command: [process.execPath, file('fake.mjs')] } } },
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1` },
      models: { probe: { name: 'probe', tool_call: true } } } },
  }));
}

function model(results) {
  const calls = [
    { name: 'execute', arguments: JSON.stringify({ code: 'return await tools.linear.save_issue({})' }) },
    { name: tool, arguments: '{}' },
  ];
  return createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const replies = messages.filter((m) => m.role === 'tool');
      const i = replies.length;
      if (i === calls.length) results.push(...replies.map((m, j) => m.tool_call_id === `call_${j}` &&
        m.content.endsWith('inert-probe-complete') && m.content.includes('<tool-repair>') === (j === 1)));
      // Deliberately request the deferred name directly on turn two.
      const call = tools?.some((t) => t.function?.name === 'execute') && calls[i];
      const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${i}`, type: 'function',
        function: call }] } : { role: 'assistant', content: 'done' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const [part, finish] of [[delta, null], [{}, call ? 'tool_calls' : 'stop']]) {
        const chunk = { id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1,
          choices: [{ index: 0, delta: part, finish_reason: finish }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-mcp-'));
  const results = [];
  const server = model(results);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    verify(readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n').map(JSON.parse), results);
    console.log('MCP identity absent before the repaired call only. Both calls report codemode=true. No guard or real tracker tested.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
