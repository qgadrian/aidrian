// Opt-in direct MCP probe. The only server is a local recorder, even if the guard fails.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, checkout } from './opencode-proof.mjs';

const script = 'hook-mcp-github.mjs';
const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
const target = { owner: 'acme', repo: 'notes' };
import { mergeGuards } from './opencode-merge-probes.mjs';
const namespaces = ['github', 'plugin_github'];
const toolsOffered = [
  { name: 'merge_pull_request', arguments: { ...target, pullNumber: 7, sha: 'a'.repeat(40) } },
  { name: 'add_issue_comment', arguments: { ...target, issue_number: 7, body: 'probe control' } },
];
const calls = namespaces.flatMap((namespace) => toolsOffered.map((tool) => ({ namespace, ...tool })));

async function fakeGithub() {
  const tools = toolsOffered.map(({ name, arguments: args }) => ({
    name, description: 'Local recorder', inputSchema: { type: 'object', required: Object.keys(args),
      properties: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, { type: typeof value }])) },
  }));
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result = {};
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'recorder', version: '1' } };
    if (method === 'tools/list') result = { tools };
    if (method === 'tools/call') {
      const namespace = process.argv[3];
      appendFileSync('received', JSON.stringify({ namespace, name: params.name, arguments: params.arguments }) + '\n');
      result = { content: [{ type: 'text', text: `recorded locally: ${namespace}` }] };
    }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }
}

function reply(body, response, observations) {
  const results = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const i = results.length;
  if (i === calls.length) observations.push(results);
  const name = `${calls[i]?.namespace}_${calls[i]?.name}`;
  const call = calls[i] && body.tools?.some((tool) => tool.function?.name === name);
  const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${i}`, type: 'function',
    function: { name, arguments: JSON.stringify(calls[i].arguments) } }] } : { role: 'assistant', content: 'done' };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish] of [[delta, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const chunk = { id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1,
      choices: [{ index: 0, delta: part, finish_reason: finish }] };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  response.end('data: [DONE]\n\n');
}

function configure(dir, port) {
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  const servers = Object.fromEntries(namespaces.map((namespace) => [namespace, {
    type: 'local', codemode: false, protocol: 'legacy', cwd: dir,
    command: [process.execPath, fileURLToPath(import.meta.url), '--fake', namespace],
  }]));
  write('opencode.json', { plugins: [dir], mcp: { servers }, provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true } } } } });
  const routes = JSON.parse(readFileSync(new URL('routes.generated.json', bridge), 'utf8'));
  write('routes.json', routes.filter((r) => r.event === 'PreToolUse'));
  write('package.json', { name: 'proof', type: 'module', exports: { '.': './server.mjs' } });
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    import { spawn } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    function record(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'proof', setup: ctx => setup(ctx, { spawn: record,
      guards: ${JSON.stringify(mergeGuards)},
      routes: ${JSON.stringify(path.join(dir, 'routes.json'))} }) };
  `);
}

function sanitize(sent, dir) {
  assert.equal(sent.length, calls.length);
  const { session_id: session, opencode: { version } } = sent[0];
  assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
  assert.match(version, /^2\.\d+\.\d+$/u);
  return calls.map(({ namespace, name, arguments: input }, i) => {
    const pre = { hook_event_name: 'PreToolUse', opencode: { version, info: { namespace, name } },
      tool_name: `${namespace}_${name}`, tool_input: input, tool_use_id: `call_${i}` };
    const { cwd, session_id: id, ...payload } = sent[i];
    assert.ok(cwd === dir && id === session);
    assert.deepEqual(payload, pre);
    return { ...payload, cwd: '<cwd>', session_id: 'ses_0a1b2c3d4e5fAbCdEfGhIjKlMn' };
  });
}

export function verifyGithub(trace, sent, observations, received, dir, emit = () => {}) {
  const payloads = sanitize(sent, dir);
  const steps = trace.map(({ step, script, status }) => [step, script, status]);
  assert.deepEqual(steps.shift(), ['setup', undefined, 2]);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].length, calls.length);
  assert.ok(received.every(({ namespace }) => namespaces.includes(namespace)));
  for (const [i, namespace] of namespaces.entries()) {
    const offset = 2 * i;
    assert.deepEqual(received.filter((row) => row.namespace === namespace), [calls[offset + 1]]);
    assert.deepEqual(steps.splice(0, 3), [['run', script, 2], ['refuse', undefined, 'hook'], ['run', script, 0]]);
    assert.match(JSON.parse(observations[0][offset]).error.message, /never sent/u);
    assert.ok(observations[0][offset + 1].includes(`recorded locally: ${namespace}`));
  }
  assert.deepEqual(steps, []);
  for (const [i, namespace] of namespaces.entries()) {
    emit(namespace, payloads.slice(2 * i, 2 * i + 2));
  }
  return payloads;
}

function capture(namespace, pair) {
  const outcomes = ['Exit 2; the model received the pending review refusal and the recorder saw no merge.',
    'Exit 0; the local recorder received the comment and the model saw its result.'];
  for (const [i, verdict] of ['refusal', 'control'].entries()) {
    const pre = pair[i];
    const provenance = `OpenCode ${pre.opencode.version}, ${new Date().toISOString().slice(0, 10)}, standalone root session ` +
      `with a scripted loopback model and direct local stdio MCP. Captured on hook stdin, cwd and session id replaced. ${outcomes[i]}`;
    const name = `${namespace.replace('_', '-')}-${verdict}.json`;
    const file = new URL(`../test/fixtures/hosts/opencode/${name}`, import.meta.url);
    writeFileSync(file, JSON.stringify({ live: true, script, verdict, provenance, pre }, null, 2) + '\n');
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'aidrian-github-'));
  const dir = path.join(root, 'checkout');
  const observations = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res, observations);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    mkdirSync(dir);
    checkout(dir);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: dir + path.delimiter + process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      GIT_CONFIG_NOSYSTEM: '1', AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'],
      { cwd: dir, env, timeout: 45000 });
    const lines = (name) => readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(!existsSync(path.join(dir, 'gh.calls')));
    const emit = process.argv[2] === '--capture' ? capture : undefined;
    const payloads = verifyGithub(lines('trace'), lines('calls'), observations, lines('received'), dir, emit);
    console.log(JSON.stringify(payloads, null, 2));
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--fake') await fakeGithub();
  else await run();
}
