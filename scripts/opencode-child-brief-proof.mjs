import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

async function setup(ctx, record) {
  let first = true;
  await ctx.session.hook('http.request', event => {
    event.request.headers.set('x-kind', event.kind);
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const child = await ctx.session.get({ sessionID });
    if (!child.parentID) return;
    const parent = await ctx.session.get({ sessionID: child.parentID });
    const messages = await ctx.session.context({ sessionID: child.parentID });
    const history = await ctx.session.context({ sessionID });
    const session = ({ id, parentID, agent, time }) => ({ id, parentID, agent, created: time.created });
    const answer = history.findLast(m => m.type === 'assistant').content.find(p => p.type === 'text').text;
    record({ child: session(child), parent: session(parent), answer, idle: Date.now(),
      messages: messages.filter(m => m.type === 'assistant').map(({ id, type, agent, content }) =>
        ({ id, type, agent, content: content.filter(p => p.type === 'tool') })),
      users: history.filter(m => m.type === 'user') });
    if (!first) return;
    first = false;
    await ctx.session.synthetic({ sessionID, text: 'CORRECT_BRIEF' });
  });
}

function configure(dir, port) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('package.json', { name: 'brief-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `import { appendFileSync } from 'node:fs';
    const record = event => appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(event) + '\\n');
    export default { id: 'brief-proof', setup: ctx => (${setup})(ctx, record) };`);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

const original = 'Original assignment.\nSTART_BRIEF';
const resume = 'Different assignment.\nRESUME_BRIEF';

// Only the returned session ID identifies the child. An input session ID marks a follow-up.
export function dispatches({ child, parent, messages }) {
  assert.match(child.id, /^ses_[a-zA-Z0-9]+$/u);
  assert.match(parent.id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(child.parentID, parent.id);
  assert.notEqual(child.id, parent.id);
  assert.equal(parent.parentID, undefined);
  const calls = [];
  for (const message of messages) {
    if (message.type !== 'assistant') continue;
    for (const part of message.content) {
      if (part.type !== 'tool' || part.name !== 'subagent') continue;
      const { input, status, metadata } = part.state;
      if (status !== 'completed' || metadata?.sessionID !== child.id) continue;
      const resumed = Object.hasOwn(input, 'sessionID');
      if (resumed) assert.equal(input.sessionID, child.id);
      assert.equal(input.agent, child.agent);
      assert.equal(typeof input.prompt, 'string');
      calls.push({ resumed, prompt: input.prompt, role: input.agent, dispatcher: message.agent,
        messageID: message.id, callID: part.id, time: part.time, status: metadata.status });
    }
  }
  assert.equal(calls.filter(call => !call.resumed).length, 1);
  assert.equal(calls[0].resumed, false);
  return calls;
}

function verify(events) {
  assert.deepEqual(events.map(e => e.answer), ['FIRST', 'REVISED', 'FINAL']);
  const [fresh, corrected, resumed] = events;
  const [start] = dispatches(fresh);
  assert.equal(start.prompt, original);
  assert.equal(start.callID, 'dispatch');
  assert.deepEqual(corrected.users, fresh.users);
  assert.equal(fresh.users.length, 1);
  assert.ok(fresh.users[0].text.endsWith(original));
  assert.equal(resumed.users.length, 2);
  assert.deepEqual(resumed.users[0], fresh.users[0]);
  assert.equal(resumed.users[1].text, resume);
  for (const event of events) {
    assert.deepEqual(event.child, fresh.child);
    assert.deepEqual(event.parent, fresh.parent);
    const calls = dispatches(event);
    assert.deepEqual(calls[0], start);
    assert.equal(calls.length, event.users.length);
    for (const [index, call] of calls.entries()) {
      assert.equal(call.dispatcher, 'build');
      assert.equal(call.role, 'general');
      assert.equal(call.status, 'running');
      const { created, ran, completed } = call.time;
      assert.ok([created, ran, completed].every(Number.isSafeInteger));
      assert.ok(event.parent.created <= created && created <= ran && ran <= completed && completed <= event.idle);
      assert.ok(ran <= event.users[index].time.created && event.users[index].time.created <= event.idle);
    }
  }
  assert.ok(start.time.ran <= fresh.child.created && fresh.child.created <= start.time.completed);
  const followUp = dispatches(resumed)[1];
  assert.equal(followUp.prompt, resume);
  assert.equal(followUp.callID, 'continue');
  assert.notEqual(followUp.messageID, start.messageID);
  assert.ok(corrected.idle <= followUp.time.ran);
}

function reply(res, { messages, tools }, primary) {
  const last = messages.findLast(m => m.role === 'user')?.content ?? '';
  const answer = content => stream(res, { role: 'assistant', content }, false);
  if (!primary) return answer('DONE');
  if (last.endsWith('START_BRIEF')) return answer('FIRST');
  if (last.endsWith('CORRECT_BRIEF')) return answer('REVISED');
  if (last.endsWith('RESUME_BRIEF')) return answer('FINAL');
  if (messages.at(-1).role === 'tool') return answer('{"prompt":"DECOY"}');
  const sessionID = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)"/u)?.[1];
  if (sessionID && !last.includes('REVISED')) return answer('DONE');
  if (!tools?.some(t => t.function?.name === 'subagent')) return answer('DONE');
  const prompt = sessionID ? resume : original;
  const id = sessionID ? 'continue' : 'dispatch';
  const args = { agent: 'general', description: 'Check brief attribution', prompt, sessionID };
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
    function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'brief-proof-'));
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      reply(res, JSON.parse(text), req.headers['x-kind'] === 'primary');
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data'),
      XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const options = { cwd: dir, env, timeout: 45000 };
    const exec = promisify(execFile);
    assert.equal((await exec('opencode', ['--version'], options)).stdout.trim(), 'opencode v2.6.6');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    verify(readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n').map(JSON.parse));
    console.log('OpenCode 2.6.6: verified original dispatch, correction and resume at child idle; completed tool, running metadata.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
