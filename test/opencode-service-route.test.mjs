import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { describe as shapeOf, main, messageRoute, projectRows, readPage, serviceFile, serviceRoute, TYPES }
  from '../scripts/opencode-service-route-proof.mjs';

const PASSWORD = 'service-password-not-a-real-one';
// One page as OpenCode 2.6.7 returns it: a Human prompt as `text`, an assistant reply as `content` parts.
const PAGE = {
  data: [
    { id: 'msg_user', type: 'user', time: { created: 1798539937834 }, text: 'the Human typed this prompt' },
    { id: 'msg_reply', type: 'assistant', time: { created: 1798539941928, firstToken: 1798539942000 }, agent: 'build',
      model: { providerID: 'anthropic', modelID: 'claude' }, credentialID: 'cred', tokens: { input: 42 }, cost: 0,
      snapshot: 'snap', content: [{ type: 'text', text: 'the reply body' }, { type: 'tool', name: 'read', state: { output: 'a file the session read' } }] },
  ],
  cursor: { previous: null, next: 'cur_next' },
};

const home = () => mkdtempSync(join(tmpdir(), 'aidrian-service-'));
const record = (dir, value) => {
  const file = join(dir, 'service.json');
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
};

test('a projected row carries the type, the id and the time, and no message text', () => {
  const rows = projectRows(PAGE);
  assert.deepEqual(rows, [
    { type: 'user', id: 'msg_user', time: 1798539937834 },
    { type: 'assistant', id: 'msg_reply', time: 1798539941928 },
  ]);
  for (const row of rows) assert.deepEqual(Object.keys(row), ['type', 'id', 'time']);
  // Every value the route carries beside those three, in the projection and in what the run reports.
  const carried = ['the Human typed this prompt', 'the reply body', 'a file the session read', 'snap', 'cred', 'build', 'anthropic'];
  const printed = JSON.stringify([rows, shapeOf(rows, { status: 200, cursor: PAGE.cursor.next })]);
  for (const value of carried) assert.ok(!printed.includes(value), `the projection kept ${value}`);
  assert.equal(projectRows({}), null);
  assert.equal(projectRows(null), null);
});

test('the reported shape counts the entries of each type and the span of the page alone', () => {
  assert.deepEqual(shapeOf(projectRows(PAGE), { status: 200, cursor: 'cur_next' }),
    { status: 200, count: 2, types: { user: 1, assistant: 1 }, first: 1798539937834, last: 1798539941928, more: true });
  assert.deepEqual(shapeOf(null, { status: 404 }), { status: 404, rows: null });
});

test('the service record gives one header and never hands back the password', () => {
  const dir = home();
  const route = serviceRoute(record(dir, { id: 'svc', version: '2.6.7', url: 'http://127.0.0.1:49374', pid: 1, password: PASSWORD }));
  assert.deepEqual(Object.keys(route), ['origin', 'authorization']);
  assert.equal(route.origin, 'http://127.0.0.1:49374');
  assert.equal(route.authorization, `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}`);
  assert.ok(!JSON.stringify(route).includes(PASSWORD));
  // A record this reader does not understand, or one naming a service off this machine, is no route at all.
  for (const value of ['{', { url: 'http://127.0.0.1:49374' }, { password: PASSWORD }, { url: 'nonsense', password: PASSWORD },
    { url: 'http://example.test:49374', password: PASSWORD }, { url: '', password: PASSWORD }]) {
    assert.equal(serviceRoute(record(dir, value)), null);
  }
  assert.equal(serviceRoute(join(dir, 'absent.json')), null);
});

test('the record is found from the command environment alone, XDG_STATE_HOME included', () => {
  assert.equal(serviceFile({ XDG_STATE_HOME: '/state' }, '/home'), '/state/opencode/service.json');
  assert.equal(serviceFile({}, '/home'), '/home/.local/state/opencode/service.json');
});

test('the route asks for one ascending page, then follows the cursor', () => {
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one'),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=100&order=asc');
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one', { cursor: 'cur_next', limit: 2 }),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=2&cursor=cur_next');
  assert.ok(messageRoute('http://127.0.0.1:49374', 'a/b').includes('a%2Fb'));
});

test('one entry type can be asked for alone, and only a type the route knows', () => {
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one', { type: 'user' }),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=100&order=asc&type=user');
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one', { cursor: 'c', type: 'synthetic' }),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=100&cursor=c&type=synthetic');
  // The route refuses an unknown type with 400 rather than ignoring it, so one never reaches it from here.
  for (const type of ['notatype', '', null, 'USER', 'user; drop']) {
    assert.ok(!messageRoute('http://127.0.0.1:49374', 'ses_one', { type }).includes('type='), `${type} reached the route`);
  }
  // The declared union, which is what makes `user` askable apart from `synthetic`.
  for (const type of ['user', 'synthetic', 'assistant', 'compaction', 'system', 'idle', 'skill', 'shell']) {
    assert.ok(TYPES.includes(type), `${type} is not in the declared union`);
  }
});

test('the probe starts no process: a read is a request, never a command that could start a service', () => {
  const source = readFileSync(new URL('../scripts/opencode-service-route-proof.mjs', import.meta.url), 'utf8');
  // The import, however it is written, and a call to any of the launchers. `opencode api` is the command whose bare
  // form starts a background service when none records itself, which is why a read here is a request instead.
  const code = source.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
  assert.ok(!/child_process/u.test(code), 'the probe imports a process launcher');
  for (const spawner of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    assert.ok(!new RegExp(`\\b${spawner}\\s*\\(`, 'u').test(code), `the probe calls ${spawner}`);
  }
  assert.ok(!/opencode\s+api/u.test(code), 'the probe runs opencode api');
});

test('a page reaches the probe only with the service header, and a refusal reads as no rows', async t => {
  const asked = [];
  const server = createServer((request, response) => {
    asked.push({ url: request.url, authorization: request.headers.authorization ?? null });
    if (request.headers.authorization !== `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}`) {
      response.writeHead(401).end('{"error":"unauthorized"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(PAGE));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const dir = home();
  record(join(dir), { id: 'svc', version: '2.6.7', url: `http://127.0.0.1:${port}`, pid: 1, password: PASSWORD });
  const state = mkdtempSync(join(tmpdir(), 'aidrian-state-'));
  const { mkdirSync, copyFileSync } = await import('node:fs');
  mkdirSync(join(state, 'opencode'));
  copyFileSync(join(dir, 'service.json'), join(state, 'opencode', 'service.json'));

  assert.deepEqual(await main(['ses_one'], { XDG_STATE_HOME: state }),
    { status: 200, count: 2, types: { user: 1, assistant: 1 }, first: 1798539937834, last: 1798539941928, more: true });

  // The Human's own prompts asked for apart, which is the read that leaves every other entry's text unrequested.
  assert.equal((await main(['ses_one', 'user'], { XDG_STATE_HOME: state })).status, 200);

  const wrong = { origin: `http://127.0.0.1:${port}`, authorization: 'Basic wrong' };
  assert.deepEqual(await readPage(wrong, 'ses_one'), { status: 401, rows: null, cursor: undefined });
  assert.deepEqual(asked.map(call => call.url), ['/api/session/ses_one/message?limit=100&order=asc',
    '/api/session/ses_one/message?limit=100&order=asc&type=user',
    '/api/session/ses_one/message?limit=100&order=asc']);

  // No session id, an entry type the route does not know, and no service record where the command can read it each
  // report the absence rather than reading.
  assert.deepEqual(await main([], { XDG_STATE_HOME: state }), { status: 'no session id given' });
  assert.deepEqual(await main(['ses_one', 'notatype'], { XDG_STATE_HOME: state }), { status: 'no such entry type' });
  assert.deepEqual(await main(['ses_one'], { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-empty-')) }),
    { status: 'no service records itself where this command can read it' });
});
