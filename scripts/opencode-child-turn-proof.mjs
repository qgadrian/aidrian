import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

// The observer runs inside the private host. Discard commands, output and prompt text.
async function setup(ctx, record) {
  let first = true;
  const requests = new Map();
  const history = messages => messages.map(({ type, id, content }) => ({
    type, id, content: content?.filter(p => p.type === 'tool').map(p => ({
      type: p.type, name: p.name, id: p.id, status: p.state.status,
    })),
  }));
  await ctx.session.hook('http.request', event => {
    event.request.headers.set('x-kind', event.kind);
    if (event.kind === 'primary') requests.set(event.sessionID, Date.now());
  });
  await ctx.tool.hook('execute.after', async event => {
    const { tool, sessionID, messageID, id, status, result } = event;
    if (tool !== 'shell') return;
    const messages = await ctx.session.context({ sessionID });
    record({ sessionID, messageID, id, tool, status, exit: result.metadata.exit, messages: history(messages) });
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const { parentID } = await ctx.session.get({ sessionID });
    if (!parentID) return;
    const messages = await ctx.session.context({ sessionID });
    const users = messages.filter(m => m.type === 'user').map(({ text, ...metadata }) => metadata);
    const answer = messages.findLast(m => m.type === 'assistant')?.content.find(p => p.type === 'text')?.text;
    record({ sessionID, users, answer, request: requests.get(sessionID), idle: Date.now(), messages: history(messages) });
    if (!first) return;
    first = false;
    await ctx.session.synthetic({ sessionID, text: 'CORRECT_CHILD' });
  });
}

// No direct user link: locate the exact assistant and tool, then walk back to its user.
export function owner(messages, call, status) {
  const matches = messages.filter(m => m.type === 'assistant' && m.id === call.messageID);
  assert.equal(matches.length, 1);
  const [assistant] = matches;
  const parts = assistant.content.filter(p => p.type === 'tool' && p.id === call.id);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].name, call.tool);
  assert.equal(parts[0].status, status);
  const preceding = messages.slice(0, messages.indexOf(assistant));
  const user = preceding.findLast(m => m.type === 'user');
  assert.match(user?.id, /^msg_\w+$/u);
  return user.id;
}

function verifyTrace(trace) {
  assert.equal(trace.length, 5);
  const [first, fresh, corrected, second, resumed] = trace;
  verifyTurns([fresh, corrected, resumed]);
  assert.notEqual(first.messageID, second.messageID);
  for (const [call, idle] of [[first, fresh], [second, resumed]]) {
    assert.equal(call.sessionID, idle.sessionID);
    assert.match(call.messageID, /^msg_\w+$/u);
    assert.equal(call.tool, 'shell');
    assert.equal(call.id, 'print');
    assert.equal(call.status, 'completed');
    assert.equal(call.exit, 0);
    const current = idle.users.at(-1).id;
    assert.equal(call.messages.findLast(m => m.type === 'user').id, current);
    assert.equal(owner(call.messages, call, 'running'), current);
    assert.equal(owner(idle.messages, call, 'completed'), current);
  }
  for (const snapshot of [corrected, second, resumed]) {
    assert.equal(owner(snapshot.messages, first, 'completed'), fresh.users[0].id);
  }
}

export function verifyTurns(events) {
  assert.deepEqual(events.map(e => e.answer), ['FIRST', 'REVISED', 'FINAL']);
  const [fresh, corrected, resumed] = events;
  assert.match(fresh.sessionID, /^ses_\w+$/u);
  assert.equal(corrected.sessionID, fresh.sessionID);
  assert.equal(resumed.sessionID, fresh.sessionID);
  assert.equal(fresh.users.length, 1);
  assert.deepEqual(corrected.users, fresh.users);
  assert.equal(resumed.users.length, 2);
  const [start, resume] = resumed.users;
  assert.deepEqual(start, fresh.users[0]);
  assert.notEqual(start.id, resume.id);
  for (const user of resumed.users) {
    assert.match(user.id, /^msg_\w+$/u);
    assert.ok(Number.isSafeInteger(user.time.created) && user.time.created > 0);
    assert.deepEqual(user, { type: 'user', id: user.id, time: { created: user.time.created } });
  }
  for (const event of events) {
    assert.ok(event.users.at(-1).time.created <= event.request && event.request <= event.idle);
  }
  assert.ok(fresh.idle <= corrected.request);
  // A prior check recorded as late as the corrected idle must precede the resume.
  assert.ok(corrected.idle < resume.time.created);
}

function configure(dir, port) {
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('package.json', { name: 'turn-proof', type: 'module', exports: { '.': './observer.mjs' } });
  writeFileSync(path.join(dir, 'observer.mjs'), `import { appendFileSync } from 'node:fs';
    const record = event => appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(event) + '\\n');
    export default { id: 'turn-proof', setup: ctx => (${setup})(ctx, record) };`);
  write('opencode.json', {
    plugins: [dir],
    provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } },
  });
}

function reply(res, { messages, tools }, primary) {
  const users = messages.filter(m => m.role === 'user').map(m => m.content);
  const last = users.at(-1) ?? '';
  const answer = content => stream(res, { role: 'assistant', content }, false);
  if (!primary) return answer('DONE');
  if (last.endsWith('START_CHILD') || last.endsWith('RESUME_CHILD')) {
    const fresh = last.endsWith('START_CHILD');
    if (messages.at(-1).role === 'tool') return answer(fresh ? 'FIRST' : 'FINAL');
    const args = { command: 'printf probe' };
    return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'print', type: 'function',
      function: { name: 'shell', arguments: JSON.stringify(args) } }] }, true);
  }
  if (messages.at(-1).role === 'tool') return answer('DONE');
  if (last.endsWith('CORRECT_CHILD')) return answer('REVISED');
  const sessionID = last.match(/<background-result kind="subagent" sessionID="(ses_\w+)"/u)?.[1];
  if (sessionID && !last.includes('REVISED')) return answer('DONE');
  if (!tools?.some(t => t.function?.name === 'subagent')) return answer('DONE');
  const prompt = sessionID ? 'RESUME_CHILD' : 'START_CHILD';
  const args = { agent: 'general', description: 'Check turn metadata', prompt, sessionID };
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: prompt, type: 'function',
    function: { name: 'subagent', arguments: JSON.stringify(args) } }] }, true);
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'turn-proof-'));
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
    const version = cliVersion((await exec('opencode', ['--version'], options)).stdout.trim());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    verifyTrace(readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n').map(JSON.parse));
    console.log(`OpenCode ${version}: verified both shell owners at execute.after and idle, including correction and resume.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
