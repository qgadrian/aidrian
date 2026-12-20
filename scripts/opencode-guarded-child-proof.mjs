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
import { setupTermsProject, verifyWrite } from './opencode-file-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

function pair(tool) {
  return ['refusal', 'control'].map(verdict => {
    const url = new URL(`../test/fixtures/hosts/opencode/${tool}-${verdict}.json`, import.meta.url);
    return { name: tool, arguments: JSON.parse(readFileSync(url)).pre.tool_input };
  });
}
const sequences = {
  probe: [...pair('write'), ...['untouched.md', 'edited.md'].map(path => ({ name: 'read', arguments: { path } })), ...pair('edit')],
  'gpt-5': pair('patch'),
};

export function verifyGuards(trace, count) {
  assert.deepEqual(trace.filter(row => row.step === 'setup').map(row => row.status), [6]);
  const gates = trace.filter(row => row.script === 'hook-agent-gates.mjs');
  assert.ok(gates.length >= count);
  for (const gate of gates) assert.equal(gate.status, 0);
  const writes = trace.filter(row => row.script === 'hook-write.mjs' || row.step === 'refuse');
  assert.deepEqual(writes.map(row => row.status), Array(count / 2).fill([2, 'hook', 0]).flat());
  return writes;
}

function configure(dir, port) {
  setupTermsProject(dir);
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('package.json', { name: 'child-observer', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'child-observer', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const { id, parentID } = await ctx.session.get({ sessionID });
        const event = { sessionID, id, parentID, tool, agent, resume: input.sessionID };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(event) + '\\n');
      });
    } };
  `);
  const pkg = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
  write('opencode.json', {
    plugins: [dir, { package: pkg, options: { sessionGuards: true } }],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: Object.fromEntries(Object.keys(sequences).map(name => [name, { name, tool_call: true }])) } },
  });
}

async function run(kind) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-child-'));
  const observations = [];
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const { messages, tools, model } = JSON.parse(text);
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const calls = sequences[model];
      const plan = planChild(kind, messages, results, calls);
      if (plan === calls && results.length === calls.length) observations.push(results);
      const call = plan[results.length];
      const offered = call && tools.some(t => t.function?.name === call.name);
      const id = plan === calls ? `call_${results.length}` : results.length ? 'resume' : 'dispatch';
      stream(res, offered ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }
        : { role: 'assistant', content: plan.length ? 'done' : completed }, offered);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const lines = file => readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
    const events = path.join(dir, 'events');
    const writes = [];
    for (const [model, calls] of Object.entries(sequences)) {
      writeFileSync(events, '');
      env.AIDRIAN_OPENCODE_TRACE = path.join(dir, model + '.trace');
      await promisify(execFile)('opencode', ['run', '--standalone', '-m', `localprobe/${model}`, 'Run the probe'],
        { cwd: dir, env, timeout: 45000 });
      verifyDispatch(lines(events), kind, calls.map(call => call.name));
      // The shared file verifier expects the two-route bridge's setup marker.
      writes.push({ step: 'setup', status: 2 }, ...verifyGuards(lines(env.AIDRIAN_OPENCODE_TRACE),
        calls.filter(call => call.name !== 'read').length));
    }
    verifyWrite(writes, observations, dir);
    console.log(`OpenCode ${kind === '--child' ? 'direct' : 'resumed'} child file guards verified.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const kind of ['--child', '--resumed']) await run(kind);
}
