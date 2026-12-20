import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

// The observer runs inside the private host. Keep only the user metadata and scripted answers.
async function setup(ctx, record) {
  let first = true;
  const requests = new Map();
  await ctx.session.hook('http.request', event => {
    event.request.headers.set('x-kind', event.kind);
    if (event.kind === 'primary') requests.set(event.sessionID, Date.now());
  });
  await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
    const { parentID } = await ctx.session.get({ sessionID });
    if (!parentID) return;
    const messages = await ctx.session.context({ sessionID });
    const users = messages.filter(m => m.type === 'user').map(({ text, ...metadata }) => metadata);
    const answer = messages.findLast(m => m.type === 'assistant')?.content.find(p => p.type === 'text')?.text;
    record({ sessionID, users, answer, request: requests.get(sessionID), idle: Date.now() });
    if (!first) return;
    first = false;
    await ctx.session.synthetic({ sessionID, text: 'CORRECT_CHILD' });
  });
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
  if (!primary || messages.at(-1).role === 'tool') return answer('DONE');
  if (last.endsWith('START_CHILD')) return answer('FIRST');
  if (last.endsWith('CORRECT_CHILD')) return answer('REVISED');
  if (last.endsWith('RESUME_CHILD')) return answer('FINAL');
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
    assert.equal((await exec('opencode', ['--version'], options)).stdout.trim(), 'opencode v2.6.6');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, server.address().port);
    await exec('opencode', ['run', '--standalone', '-m', 'localprobe/probe', 'Run the probe'], options);
    verifyTurns(readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n').map(JSON.parse));
    console.log('OpenCode 2.6.6: user id and time.created persisted through correction and changed on resume.');
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await run();
