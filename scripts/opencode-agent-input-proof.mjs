import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents } from './opencode-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

const rootPrompt = 'Run root input probe';
const original = { agent: 'general', description: 'Check input', prompt: 'Original child marker' };
const updated = { ...original, prompt: 'Updated child marker', model: 'localprobe/alternate' };
const follow = { ...original, prompt: 'Original follow-up marker' };
const revised = { ...follow, prompt: 'Updated follow-up marker', model: 'localprobe/second' };

function reply(body, res, evidence) {
  const at = body.messages.findLastIndex(m => m.role === 'user');
  const prompt = body.messages[at]?.content;
  const text = JSON.stringify(prompt) ?? '';
  const tool = body.tools?.find(t => t.function?.name === 'subagent');
  const first = !body.messages.slice(at + 1).some(m => m.role === 'tool');
  const root = text.includes(rootPrompt) && tool && first && !evidence.schema;
  if (root) {
    assert.equal(body.model, 'probe');
    evidence.schema = tool.function.parameters;
  }
  // Wait for the first child's completion notice, not the immediate dispatch receipt.
  const resume = tool && first && text.includes('<background-result') && !evidence.sentFollow;
  const sessionID = resume && text.match(/ses_[a-zA-Z0-9]+/u)?.[0];
  if (resume) {
    assert.ok(sessionID);
    evidence.sentFollow = true;
  }
  const second = text.includes('follow-up marker');
  const child = first && (second || text.includes('child marker'));
  if (child) evidence.requests.push({ prompt, model: body.model });
  const call = root || resume || child;
  const name = child ? 'read' : 'subagent';
  const input = child ? { path: second ? 'second.txt' : 'marker.txt' } : resume ? { ...follow, sessionID } : original;
  const id = `call_${child ? 'child' : 'root'}_${second || resume ? 1 : 0}`;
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

function configure(dir, port, rewrite) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('opencode.json', { plugins: [dir], model: 'localprobe/probe', provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { second: { name: 'second', tool_call: true }, alternate: { name: 'alternate', tool_call: true }, probe: { name: 'probe', tool_call: true } },
  } } });
  writeFileSync(path.join(dir, 'marker.txt'), 'ok');
  writeFileSync(path.join(dir, 'second.txt'), 'ok');
  write('package.json', { name: 'input-proof', type: 'module', exports: { '.': './server.mjs' } });
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { transform } from ${JSON.stringify(new URL('../plugins/aidrian/opencode/output.mjs', import.meta.url))};
    // Synthetic hook answer through the installed output path. No production route.
    const before = transform('execute.before', {
      select: () => ({ routes: [{ event: 'PreToolUse' }] }),
      call: event => ({ agent: null, input: event.input }),
      run: (_, { input }) => ({ exit: 0, stdout: JSON.stringify({ hookSpecificOutput: {
        hookEventName: 'PreToolUse', updatedInput: {
          ...input, subagent_type: input.agent,
          ...(input.sessionID ? ${JSON.stringify(revised)} : ${JSON.stringify(updated)}),
        },
      } }) }),
    });
    export default { id: 'input-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async event => {
        const { sessionID, tool, agent, input } = event;
        const session = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, sessionID, id: session.id, parentID: session.parentID,
          tool, agent, input };
        if (${rewrite} && tool === 'subagent') await before(event);
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

// Compare each turn's first provider request with the input seen before dispatch.
// A successful assignment alone says nothing about what ran.
export function verify({ schema, requests }, events, rewrite) {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual([...schema.required].sort(), ['agent', 'description', 'prompt']);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['agent', 'description', 'model', 'prompt', 'sessionID']);
  for (const field of Object.values(schema.properties)) assert.equal(field.type, 'string');
  const root = events[0].sessionID;
  const child = events[1].sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const version = proofVersion(events[0].version);
  assert.deepEqual(events, [
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input: original },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent: 'general', input: { path: 'marker.txt' } },
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input: { ...follow, sessionID: child } },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent: 'general', input: { path: 'second.txt' } },
  ]);
  assert.equal(requests.length, 2);
  for (const [index, before, after, chosen] of [[0, original, updated, 'alternate'], [1, follow, revised, 'second']]) {
    const { prompt, model } = requests[index];
    assert.equal(model, rewrite ? chosen : 'probe');
    assert.equal(typeof prompt, 'string');
    assert.ok(prompt.includes(rewrite ? after.prompt : before.prompt));
    assert.ok(!prompt.includes(rewrite ? before.prompt : after.prompt));
  }
}

async function run(rewrite) {
  const evidence = { requests: [] };
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-input-'));
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      reply(JSON.parse(text), res, evidence);
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port, rewrite);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: path.join(dir, 'state'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', rootPrompt],
      { cwd: dir, env, timeout: 45000 });
    const read = (name) => readFileSync(path.join(dir, name), 'utf8');
    const events = read('events').trim().split('\n').map(JSON.parse);
    verify(evidence, events, rewrite);
    return events[0].version;
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const version = await run(false);
    assert.equal(await run(true), version);
    console.log(`OpenCode ${version}: native subagent schema, child identity, prompts and models verified on dispatch and follow-up.`);
  } catch {
    console.error('OpenCode input proof failed. Check the private temporary directory and OpenCode version.');
    process.exitCode = 1;
  }
}
