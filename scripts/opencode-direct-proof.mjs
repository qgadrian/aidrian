// Opt in with node scripts/opencode-direct-proof.mjs [--child|--nested|--resumed|--ambiguous|--combined], or
// `--capture` alone, which writes the root run's two calls as the `tracker` pair.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { completed, planChild, verifyDispatch } from './opencode-child-plan.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';
import { traceStage, verifyTrackerTrace } from './opencode-tracker-trace.mjs';

import { proofVersion } from './opencode-proof-version.mjs';
import { capturePair } from './opencode-proof-stage.mjs';
import { setupSteps } from './opencode-setup-trace.mjs';

const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
const script = 'hook-tracker-pre.mjs';
const tool = 'linear_save_issue';
const ambiguousServers = ['linear_', 'linear__team'];
const renamed = 'renamed_save_issue';

export function directProject(dir) {
  return isolateProject(dir, {
    enabled: true, workspace: { field: 'workspace', expect: 'probe' }, workspaceInput: 'workspace',
    writeTools: ['mcp__linear__save_issue'], readTools: [],
  });
}

// The tracker pair as the fixtures hold it, from a root run's two calls: each in the shape the bridge sends a direct MCP
// call, with its folder and session replaced. A call of any other shape throws.
export function trackerPair(calls, dir) {
  assert.equal(calls.length, 2);
  const session = calls[0].session_id;
  assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
  const version = proofVersion(calls[0].opencode?.version);
  return ['wrong', 'probe'].map((workspace, i) => {
    const { cwd, session_id: id, ...payload } = calls[i];
    assert.ok(cwd === dir && id === session);
    assert.deepEqual(payload, { hook_event_name: 'PreToolUse', opencode: { version, info: { name: 'save_issue', namespace: 'linear' } },
      tool_name: tool, tool_input: { workspace }, tool_use_id: `call_${i}` });
    return { ...payload, session_id: 'ses_0a1b2c3d4e5fAbCdEfGhIjKlMn', cwd: '<cwd>' };
  });
}

export function verifyCalls(calls, dir, sessions = null, kind = '--child') {
  assert.equal(calls.length, 2);
  assert.match(calls[0].session_id, /^ses_[a-zA-Z0-9]+$/u);
  const version = proofVersion(calls[0].opencode.version);
  const root = calls[0].session_id;
  const agent = {};
  if (sessions !== null) {
    const observed = verifyDispatch(sessions, kind, [tool, tool]);
    assert.equal(root, observed.root);
    agent.agent_id = observed.child;
  }
  for (const [i, verdict] of ['refusal', 'control'].entries()) {
    const file = new URL(`../test/fixtures/hosts/opencode/tracker-${verdict}.json`, import.meta.url);
    const { pre } = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(calls[i], { ...pre, opencode: { ...pre.opencode, version }, cwd: dir, session_id: root, ...agent });
  }
}

export function verifyDirect({ events, received, trace, results }, combined = false) {
  assert.deepEqual(events, ['wrong', 'probe'].map(workspace => ({
    tool, name: 'save_issue', namespace: 'linear', codemode: false, workspace,
  })));
  assert.deepEqual(received, ['probe']);
  if (combined) verifyTrackerTrace(trace, [2, 0]);
  // This setup routes the PreToolUse guards and no session start, so it publishes no receipt, and says why: `start`.
  else assert.deepEqual(trace.map(row => [row.step, row.script, row.status]), [
    ...setupSteps(2, 'start'), ['run', script, 2], ['refuse', undefined, 'hook'], ['run', script, 0],
  ]);
  assert.deepEqual(results.map(row => row.tool_call_id), ['call_0', 'call_1']);
  assert.match(JSON.parse(results[0].content).error.message, /workspace is "wrong", and tracker\.workspace\.expect is "probe"/u);
  assert.equal(results[1].content, 'inert-probe-complete');
}

export function verifyAmbiguous({ events, received, trace, results }) {
  verifyDirect({ events: events.slice(0, 2), received, trace: trace.slice(0, 5), results: results.slice(0, 2) });
  const expected = ambiguousServers.map(namespace => ({
    tool: `${namespace}_save_issue`, name: 'save_issue', namespace, codemode: false, workspace: 'probe',
  }));
  expected.push({ tool: renamed, name: 'save_issue', namespace: 'linear', codemode: false, workspace: 'rename' });
  assert.deepEqual(events.slice(2), expected);
  assert.deepEqual(trace.slice(5).map(row => [row.step, row.status]), expected.map(() => ['refuse', 'unknown']));
  assert.deepEqual(results.slice(2).map(row => [row.tool_call_id, JSON.parse(row.content).error.message]),
    expected.map((_, i) => [`call_${i + 2}`, 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.']));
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

function configure(dir, port, child, ambiguous, combined) {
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
      if (${ambiguous}) await ctx.tool.hook('execute.before', event => {
        if (event.tool === '${tool}' && event.input?.workspace === 'rename') event.tool = '${renamed}';
      });
      await ctx.tool.hook('execute.before', async ({ tool, info, codemode, input, sessionID, agent }) => {
        if (${child}) {
          const { id, parentID } = await ctx.session.get({ sessionID });
          const session = { sessionID, id, parentID, tool, agent, resume: input.sessionID };
          appendFileSync(${JSON.stringify(file('sessions'))}, JSON.stringify(session) + '\\n');
          if (tool === 'subagent') return;
        }
        const row = { tool, name: info?.name, namespace: info?.options?.namespace, codemode, workspace: input?.workspace };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(row) + '\\n');
      });
      if (!${combined}) await setup(ctx, { spawn: record, routes: ${JSON.stringify(file('routes.json'))},
        guards: [{ event: 'PreToolUse', script: '${script}', fixture: 'tracker' }] });
    } };
  `);
  const names = ambiguous ? ['linear', ...ambiguousServers] : ['linear'];
  const servers = Object.fromEntries(names.map(name => [name, { type: 'local', codemode: false, command: [process.execPath, file('fake.mjs')] }]));
  const plugins = [dir];
  if (combined) plugins.push({ package: fileURLToPath(new URL('../', bridge)), options: { sessionGuards: true } });
  writeFileSync(file('opencode.json'), JSON.stringify({
    plugins, model: 'localprobe/probe', mcp: { servers },
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1` },
      models: { probe: { name: 'probe', tool_call: true } } } },
  }));
}

function model(results, kind, ambiguous) {
  const calls = ['wrong', 'probe'].map(workspace => ({ name: tool, arguments: { workspace } }));
  if (ambiguous) {
    for (const name of ambiguousServers) calls.push({ name: `${name}_save_issue`, arguments: { workspace: 'probe' } });
    calls.push({ name: tool, arguments: { workspace: 'rename' } });
  }
  return createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      const replies = messages.filter(m => m.role === 'tool');
      const i = replies.length;
      const plan = kind ? planChild(kind, messages, replies.map(m => m.content), calls) : calls;
      if (plan === calls && i === calls.length) results.push(...replies);
      const { name, arguments: input } = plan[i] ?? {};
      const call = input && tools?.some(t => t.function?.name === name);
      const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: name === 'subagent' ? `dispatch_${i}` : `call_${i}`, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: plan.length ? 'done' : completed };
      stream(res, delta, call);
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function run(mode) {
  const capturing = mode === '--capture';
  if (capturing) mode = undefined;
  const ambiguous = mode === '--ambiguous';
  const combined = mode === '--combined';
  const kind = ambiguous || combined ? undefined : mode;
  assert.ok([undefined, '--child', '--nested', '--resumed'].includes(kind));
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-direct-'));
  const results = [];
  const server = model(results, kind, ambiguous);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, Boolean(kind), ambiguous, combined);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...directProject(dir),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    const proof = { events: lines('events'), results, received: lines('received'), trace: lines('trace') };
    if (ambiguous) verifyAmbiguous(proof);
    else verifyDirect(proof, combined);
    if (capturing) {
      const outcomes = { refusal: 'Exit 2; the model received the workspace refusal and the server received no write for this call.',
        control: 'Exit 0; only this call reached the server and the model received its result.' };
      const pair = trackerPair(lines('calls'), dir);
      capturePair('tracker', script, pair, 'scripts/opencode-direct-proof.mjs --capture', (verdict) =>
        'Standalone root session, scripted loopback model and inert direct MCP server. Captured on hook stdin, cwd and ' +
        `session id replaced. ${outcomes[verdict]}`);
    }
    if (!combined) verifyCalls(lines('calls'), dir, kind ? lines('sessions') : null, kind);
    if (kind) console.log(`${kind}: both tracker calls carried the dispatch root and the calling agent.`);
    if (ambiguous) console.log('Both ambiguous namespaces and a plugin rename were refused before dispatch.');
    if (combined) console.log('Session guards enabled: both calls passed the agent gate. Only the control ran the tracker post hook.');
    console.log('Direct MCP: tracker refused the wrong workspace. Only the control reached the inert server.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run(process.argv[2]).catch(error => {
    if (error.message.startsWith(traceStage)) console.error(traceStage);
    console.error('Direct tracker proof failed. Check the OpenCode version and the private temporary directory.');
    process.exitCode = 1;
  });
}
