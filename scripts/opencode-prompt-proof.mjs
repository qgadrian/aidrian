// Opt-in live proof. --routed exercises the disposable blocking route instead.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkParents } from './opencode-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { helperStep } from './opencode-setup-trace.mjs';

const prompts = ['Run the prompt probe', 'Finish the prompt probe'];
const reply = 'I finished the first step.';
export const reminder = 'Names: the last reply said "I". In this reply, call the human "ProbeHuman" and yourself "ProbeAssistant"; a word that quotes someone goes in quotes or backticks.';
const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);

function configure(dir, port, routed) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  mkdirSync(path.join(dir, '.aidrian'));
  write('.aidrian/config.json', { version: 1, names: { human: 'ProbeHuman', ai: 'ProbeAssistant' } });
  write('opencode.json', { plugins: [dir], provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe: { name: 'probe', tool_call: true } } } } });
  write('package.json', { name: 'prompt-proof', type: 'module', exports: { '.': './server.mjs' } });
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    import { spawn } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    function record(...args) {
      const child = spawn(...args);
      if (!args[1][0].endsWith(${JSON.stringify(routed ? '/hook-prompt.mjs' : '/names-reminder.mjs')})) return child;
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, data + '\\n');
        return end(data, ...rest);
      };
      child.stdout.on('data', chunk => appendFileSync(${JSON.stringify(path.join(dir, 'output'))}, chunk));
      return child;
    }
    export default { id: 'prompt-proof', setup: ctx => setup(ctx, {
      spawn: record${routed ? ", events: { UserPromptSubmit: 'prompt' }" : ''}
    }) };
  `);
  writeFileSync(path.join(dir, 'output'), '');
}

function serve(turns) {
  return createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { messages, tools } = JSON.parse(body);
      if (tools?.length) turns.push(messages);
      const content = tools?.length && turns.length === 1 ? reply : 'done';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const [delta, finish_reason] of [[{ role: 'assistant', content }, null], [{}, 'stop']]) {
        const chunk = { id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1,
          choices: [{ index: 0, delta, finish_reason }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    } catch {
      res.writeHead(400).end();
    }
  });
}

export function verify(dir, trace, calls, output, turns, routed = true) {
  const steps = trace.map(({ step, script, status }) => [step, script, status]);
  if (routed) assert.deepEqual(steps, prompts.flatMap(() => [['setup', undefined, 1], ['run', 'hook-prompt.mjs', 0]]));
  // Unrouted, the advisory prompt helper runs on both prompts: the first has no reply, so its payload carries none.
  else assert.deepEqual(steps.filter(([, script]) => ['names-reminder.mjs', 'hook-prompt.mjs'].includes(script)),
    prompts.map(() => helperStep));
  const session_id = calls[0]?.session_id;
  assert.match(session_id, /^ses_[a-zA-Z0-9]+$/u);
  const version = proofVersion(calls[0].opencode?.version);
  if (routed) assert.deepEqual(calls, prompts.map((prompt, i) => ({
    hook_event_name: 'UserPromptSubmit', opencode: { version }, session_id, cwd: dir, prompt,
    ...(i ? { last_assistant_message: reply } : {}),
  })));
  else assert.deepEqual(calls, prompts.map((prompt, i) => ({ cwd: dir, session_id, opencode: { version },
    ...(i ? { last_assistant_message: reply } : {}) })));
  assert.equal(output, `${reminder}\n`);
  assert.equal(turns.length, 2);
  for (const [i, messages] of turns.entries()) {
    const text = messages.filter(m => ['user', 'assistant'].includes(m.role)).map(({ role, content }) =>
      [role, typeof content === 'string' ? content : content.map(part => part.text).join('')]);
    const attached = `${prompts[1]}\n\nAttached file: aidrian\nDescription: aidrian hook context\n\n${reminder}`;
    assert.deepEqual(text, [['user', prompts[0]], ['assistant', reply], ['user', attached]].slice(0, 2 * i + 1));
    assert.doesNotMatch(JSON.stringify(messages.filter(m => m.role !== 'user')), /Names: the last reply said/u);
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'prompt-proof-'));
  const turns = [];
  const server = serve(turns);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const routed = process.argv.includes('--routed');
    configure(dir, server.address().port, routed);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), GIT_CONFIG_NOSYSTEM: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    for (const [i, prompt] of prompts.entries()) {
      const resume = i ? ['--continue'] : [];
      await promisify(execFile)('opencode', ['run', '--standalone', ...resume, '-m', 'localprobe/probe', prompt],
        { cwd: dir, env, timeout: 45000 });
    }
    const read = name => readFileSync(path.join(dir, name), 'utf8');
    const lines = name => read(name).trim().split('\n').filter(Boolean).map(JSON.parse);
    verify(dir, lines('trace'), lines('calls'), read('output'), turns, routed);
    console.log('The resumed prompt carried the shared names reminder as an attachment without a transcript.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
