// Opt in with node scripts/opencode-identity-proof.mjs. Only the private standalone server
// sees the generated session ids. The proof prints a fixed projection after checking equality.
import { execFile } from 'node:child_process';
import { proofVersion } from './opencode-proof-version.mjs';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents } from './opencode-proof.mjs';
import { runStage, stage } from './opencode-proof-stage.mjs';

const rootPrompt = 'Run root identity probe';
const childPrompt = 'Run child identity probe';
const rootCommand = 'printf %s "$OPENCODE_SESSION_ID" > root.id';
const childCommand = 'printf %s "$OPENCODE_SESSION_ID" > child.id';
export const dispatch = { agent: 'general', description: 'Check child identity', prompt: childPrompt };

function identityCall(body, probe) {
  const prompt = JSON.stringify(body.messages.findLast((m) => m.role === 'user')?.content);
  const child = prompt?.includes(childPrompt);
  const calls = probe ? probe.calls(child, body.messages.filter(m => m.role === 'tool')) : child ? [['shell', { command: childCommand }]] :
    [['shell', { command: rootCommand }], ['subagent', dispatch]];
  const index = body.messages.filter((m) => m.role === 'tool').length;
  probe?.observe?.(body, { child, index, root: prompt?.includes(rootPrompt) });
  const [name, input] = calls[index] ?? [];
  const call = (child || prompt?.includes(rootPrompt)) && body.tools?.some((t) => t.function?.name === name);
  if (call) return [name, input, `call_${child ? 'child' : 'root'}_${index}`];
}

function reply(body, res, probe) {
  const call = probe?.turn ? probe.turn(body, rootPrompt) : identityCall(body, probe);
  const [name, input, id] = call ?? [];
  const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id,
    type: 'function', function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish] of [[delta, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const chunk = { id: 'chatcmpl-test', model: body.model, object: 'chat.completion.chunk', created: 1,
      choices: [{ index: 0, delta: part, finish_reason: finish }] };
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  res.end('data: [DONE]\n\n');
}

function configure(dir, port, probe) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('opencode.json', { plugins: [dir], model: `localprobe/${probe?.rootModel ?? 'probe'}`, provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true }, ...probe?.models },
  } } });
  write('package.json', { name: 'identity-proof', type: 'module', exports: { '.': './server.mjs' } });
  if (probe) return probe.configure(dir, write);
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const session = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, sessionID, id: session.id, parentID: session.parentID,
          tool, agent, target: input.agent, command: input.command };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

export function verifyIdentity(events, root, child) {
  const valid = (id) => typeof id === 'string' && /^ses_[a-zA-Z0-9]+$/u.test(id);
  if (!valid(root) || !valid(child) || root === child) throw new Error('Expected distinct shell session ids');
  const expected = [
    { tool: 'shell', agent: 'build', sessionID: root, command: rootCommand },
    { tool: 'subagent', agent: 'build', sessionID: root, target: 'general' },
    { tool: 'shell', agent: 'general', sessionID: child, parentID: root, command: childCommand },
  ];
  if (events.length !== expected.length) throw new Error('Expected two shells and one dispatch');
  const version = proofVersion(events[0].version);
  return expected.map(({ tool, agent, sessionID, parentID, target, command }, index) => {
    const row = events[index];
    if (row.version !== version || row.tool !== tool || row.agent !== agent || row.id !== sessionID ||
        row.sessionID !== sessionID || row.parentID !== parentID || row.command !== command || row.target !== target) {
      throw new Error(`Unexpected identity on ${agent} ${tool}`);
    }
    const label = sessionID === root ? 'root' : 'child';
    return { version, tool, agent, sessionID: label, parentID: parentID ? 'root' : null,
      ...(target ? { target } : { OPENCODE_SESSION_ID: label }) };
  });
}

// A failed launch carries its stage and timing (opencode-proof-stage.mjs). Only a test gives `launch` or `checkBase`:
// it starts no OpenCode, and its temporary folder may sit under a shared one that a real run refuses.
export async function run(probe, { launch = promisify(execFile), checkBase = checkParents } = {}) {
  const base = realpathSync(tmpdir());
  checkBase(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-identity-'));
  const arrivals = [];
  let answered = 0;
  const server = createServer(async (req, res) => {
    arrivals.push(performance.now());
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res, probe);
    } catch {
      res.writeHead(400).end();
    }
    answered++;
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, probe);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
      AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const started = performance.now();
    await launch('opencode', ['run', '--standalone', '-m', `localprobe/${probe?.rootModel ?? 'probe'}`, rootPrompt],
      { cwd: dir, env, timeout: 45000 }).catch(error => stage(
      runStage({ started, ended: performance.now(), arrivals, answered, timedOut: error.killed === true }), () => { throw error; }));
    const read = (name) => readFileSync(path.join(dir, name), 'utf8');
    const events = stage('the recorded tool calls', () => read('events').trim().split('\n').map(JSON.parse));
    if (probe) return probe.verify(dir, events, read);
    console.log(JSON.stringify(verifyIdentity(events, read('root.id'), read('child.id')), null, 2));
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(() => {
    console.error('OpenCode identity proof failed. Check the private temporary directory and OpenCode version.');
    process.exitCode = 1;
  });
}
