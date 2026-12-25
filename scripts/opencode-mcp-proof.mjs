// Opt in with node scripts/opencode-mcp-proof.mjs [--enforce].
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);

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

const UNKNOWN_TOOL = 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.';

// UNVERIFIED for the inner-only run: the expectation below follows from the bridge's code, not from a recorded
// session. output.mjs refuses a code-mode call on a blocking route for every caller, a root session's own included, so
// the inner MCP call is refused before the tracker hook starts and no tools/call reaches the server. What Code Mode
// itself hands the model for that refused inner call is not derivable, so the first result is only held to not being
// the control's own, and whether a refused call still gets an `execute.after` callback is left open. Showing an
// allowed control again needs a direct, non-code-mode MCP call, which this probe does not yet make: until a live
// rerun records both, the inner-only run proves the refusal, not an allowed control.
export function verifyEnforcement({ innerOnly, events, results, received, trace }) {
  const [before, after, repaired] = JSON.parse(readFileSync(fixture, 'utf8')).events;
  const outer = { hook: 'execute.before', tool: 'execute', codemode: false, info: { name: 'execute', options: {} } };
  const key = (entry) => JSON.stringify(entry);
  // Each after callback is optional, since its delivery for a refused call is unconfirmed, but it is allowed at most
  // once and only where the host would deliver it: the inner call's before it, then the wrapper's, between the two
  // before callbacks and the repaired call. The sequence is checked whole, so a repeat or a misplaced one fails.
  const optional = innerOnly ? [after, { ...outer, hook: 'execute.after' }] : [];
  const delivered = optional.filter((entry) => events.some((seen) => key(seen) === key(entry)));
  assert.deepEqual(events, [outer, ...(innerOnly ? [before] : []), ...delivered, repaired]);
  assert.equal(standardToolName(repaired.tool, infoRead(repaired.info)), null);
  assert.equal(standardToolName(before.tool, infoRead(before.info)), standard);
  assert.deepEqual(received, [], 'unexpected MCP tools/call');
  const refused = ['refuse', undefined, 'unknown'];
  const first = innerOnly ? ['refuse', undefined, 'codemode'] : refused;
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [['setup', undefined, 2], first, refused]);
  assert.deepEqual(results.map(m => m.tool_call_id), ['call_0', 'call_1']);
  if (innerOnly) assert.notEqual(results[0].content, 'inert-probe-complete', 'a refused code-mode call reaches no server');
  assert.equal(JSON.parse(results.at(-1).content).error.message, UNKNOWN_TOOL);
  if (!innerOnly) assert.equal(JSON.parse(results[0].content).error.message, UNKNOWN_TOOL);
}

// Record every dispatch, including unsupported calls, without copying session metadata.
const fake = `
  import { createInterface } from 'node:readline';
  import { appendFileSync } from 'node:fs';
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    const control = params?.name === 'save_issue' && params.arguments?.control === true;
    if (method === 'tools/call') appendFileSync(new URL('received', import.meta.url), JSON.stringify(control ? 'control' : 'other') + '\\n');
    if (id === undefined) continue;
    let result;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1' } };
    if (method === 'tools/list') result = { tools: [{ name: 'save_issue', description: 'Inert probe',
      inputSchema: { type: 'object', properties: { control: { type: 'boolean' } }, additionalProperties: false } }] };
    if (method === 'tools/call' && params.name === 'save_issue' && (control || !Object.keys(params.arguments ?? {}).length))
      result = { content: [{ type: 'text', text: 'inert-probe-complete' }] };
    const error = { code: -32601, message: 'Unsupported' };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }));
  }
`;

// A private HOME alone does not stop findProject from walking above TMPDIR.
export function isolateProject(dir, tracker = { enabled: false }) {
  const state = path.join(dir, 'state');
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(path.join(dir, '.aidrian'), { mode: 0o700 });
  writeFileSync(path.join(dir, '.aidrian', 'config.json'), JSON.stringify({
    version: 1, tracker, telemetry: { enabled: false },
    state: { dir: path.join(state, 'aidrian', 'probe') },
  }), { mode: 0o600 });
  return { XDG_STATE_HOME: state, GIT_CEILING_DIRECTORIES: path.dirname(dir) };
}

function configure(dir, port, enforce, innerOnly) {
  const file = (name) => path.join(dir, name);
  writeFileSync(file('fake.mjs'), fake);
  writeFileSync(file('received'), '');
  writeFileSync(file('events'), '');
  if (enforce) {
    const routes = JSON.parse(readFileSync(new URL('routes.generated.json', bridge), 'utf8'));
    writeFileSync(file('routes.json'), JSON.stringify(routes.filter(r => r.event === 'PreToolUse')));
  }
  writeFileSync(file('package.json'), JSON.stringify({ name: 'proof', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'proof', async setup(ctx) {
      for (const hook of ['execute.before', 'execute.after']) {
        await ctx.tool.hook(hook, ({ tool, info, codemode }) => {
          if (tool === 'execute' && !${enforce}) return;
          const identity = info ? { name: info.name, options: { namespace: info.options?.namespace } } : null;
          appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify({ hook, tool, codemode, info: identity }) + '\\n');
        });
      }
      if (${enforce}) {
        const { setup } = await import(${JSON.stringify(fileURLToPath(bridge))});
        const inner = { hook: (hook, callback) => ctx.tool.hook(hook, (event) => {
          if (event.tool !== 'execute') return callback(event);
        }) };
        const context = ${innerOnly} ? { ...ctx, tool: inner } : ctx;
        await setup(context, { routes: ${JSON.stringify(file('routes.json'))},
          guards: [{ event: 'PreToolUse', script: 'hook-tracker-pre.mjs', fixture: 'tracker' }] });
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
  return scriptedModel(results, [
    { name: 'execute', arguments: JSON.stringify({ code: 'return await tools.linear.save_issue({control:true})' }) },
    { name: tool, arguments: '{}' },
  ]);
}

export function scriptedModel(results, calls) {
  return createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const replies = messages.filter((m) => m.role === 'tool');
      const i = replies.length;
      if (i === calls.length) results.push(...replies);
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

async function run(enforce, innerOnly = false) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-mcp-'));
  const results = [];
  const server = model(results);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, enforce, innerOnly);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...isolateProject(dir),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    if (enforce) {
      verifyEnforcement({ innerOnly, events: lines('events'), results, received: lines('received'), trace: lines('trace') });
      console.log(innerOnly
        ? 'With the outer execute hook excluded, the identified inner call was refused for being in code mode, before the tracker hook ran. The repaired call stayed blocked, and no MCP call reached the server. This run shows no allowed control: that needs a direct MCP call.'
        : 'The test bridge blocked both execute and the repaired MCP call. Both refusals reached the model; no MCP calls reached the server.');
      return;
    }
    assert.deepEqual(lines('received'), ['control', 'other']);
    verify(lines('events'), results.map((m, j) => m.tool_call_id === `call_${j}` &&
      m.content.endsWith('inert-probe-complete') && m.content.includes('<tool-repair>') === (j === 1)));
    console.log('MCP identity absent before the repaired call only. Both calls report codemode=true. No guard or real tracker tested.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const enforce = process.argv.includes('--enforce');
  await run(enforce);
  if (enforce) await run(true, true);
}
