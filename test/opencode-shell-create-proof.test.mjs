import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { listeningURL, modelHandler, verifyShell } from '../scripts/opencode-shell-create-proof.mjs';

test('only a complete loopback listening line supplies the port', async () => {
  const stdout = new PassThrough();
  const url = listeningURL(stdout);
  stdout.write('diagnostic http://127.0.0.1:1234\nserver listening on http://127.0.0.1:65536\nopencode serv');
  stdout.write('er listening on http://127.0.0.1:42');
  stdout.write('017\r\nmore diagnostics\n');
  assert.equal(await url, 'http://127.0.0.1:42017');
  assert.equal(stdout.listenerCount('data'), 0);
  stdout.end();
});

test('incomplete announcements fail on EOF or deadline', async () => {
  const partial = 'opencode server listening on http://127.0.0.1:42';
  await assert.rejects(listeningURL(Readable.from([partial])), /closed before/);
  const stdout = new PassThrough();
  stdout.write(partial);
  await assert.rejects(listeningURL(stdout, 10), /Timed out/);
  assert.equal(stdout.listenerCount('data'), 0);
  stdout.end();
});

test('bad requests cannot advance the scripted model or claim a refusal', async () => {
  let refusal = false;
  const handle = modelHandler(() => { refusal = true; });
  const messages = [{ role: 'tool', content: 'marker refused' }];
  const tools = [{ function: { name: 'shell' } }];
  for (const body of ['{', 'null', '{}', '{"messages":[null]}', '{"messages":[{"role":"tool"}]}',
    JSON.stringify({ messages, tools: {} }), JSON.stringify({ messages, tools: [...tools, null] })]) {
    const res = { writeHead(status) { this.status = status; return this; }, end() { this.ended = true; } };
    await handle(Readable.from([body]), res);
    assert.equal(res.status, 400);
    assert.ok(res.ended);
  }
  assert.equal(refusal, false);
  let output = '';
  await handle(Readable.from([JSON.stringify({ messages, tools })]), {
    writeHead(status) { assert.equal(status, 200); }, write(chunk) { output += chunk; }, end() {},
  });
  assert.match(output, /printf ok > allowed/);
  assert.ok(refusal);
});

test('interrupted model requests end with 400 when still writable', async () => {
  const handle = modelHandler(assert.fail);
  for (const destroyed of [true, false]) {
    const req = new PassThrough();
    const res = { destroyed, writeHead(status) { this.status = status; return this; }, end() {} };
    const result = handle(req, res);
    req.write('{');
    req.destroy(new Error('interrupted'));
    await result;
    assert.equal(res.status, destroyed ? undefined : 400);
  }
  const disconnected = {
    writeHead() { throw new Error('socket closed'); },
    destroy() { this.destroyed = true; },
  };
  await handle(Readable.from(['{']), disconnected);
  assert.ok(disconnected.destroyed);
});

const ready = ['2.6.4', true];
const hook = name => ['create.before', ['command', 'cwd', 'env', 'shell', 'timeout'],
  `printf ok > ${name}`, true, 'string', 'number', false, name.endsWith('refused')];
const cold = hook('cold-refused');
const warm = [hook('independent-allowed'), hook('independent-refused')];
const ran = { startup: [ready], warm, statuses: [200, 200, 500], markers: ['ok', 'ok', null] };
const blocked = { startup: [ready, cold], warm, statuses: [500, 200, 500], markers: [null, 'ok', null] };

test('cold evidence distinguishes an unobserved command from refusal during or after registration', () => {
  assert.equal(verifyShell(ran), 'ran without a recorded shell hook');
  for (const startup of [[ready, cold], [cold, ready]]) {
    assert.equal(verifyShell({ ...blocked, startup }), 'blocked by the shell hook');
  }
});

test('unexplained cold responses, markers and startup events fail', () => {
  for (const change of [{ statuses: ran.statuses }, { markers: ran.markers }, { startup: [ready] },
    { startup: [cold] }, { startup: [ready, ready, cold] }, { startup: [ready, cold, cold] },
    { startup: [ready, ['shell', cold[2]], cold] }, { statuses: [403, 200, 500] }]) {
    assert.throws(() => verifyShell({ ...blocked, ...change }));
  }
  assert.throws(() => verifyShell({ ...ran, startup: blocked.startup }));
  assert.throws(() => verifyShell({ ...blocked, startup: [ready, cold.with(-1, false)] }));
  assert.throws(() => verifyShell({ ...ran, markers: ['', 'ok', null] }));
});

test('both cold outcomes require exact warm metadata, order, responses and marker contents', () => {
  for (const sample of [ran, blocked]) {
    const changed = structuredClone(warm);
    changed[0][1].push('sessionID');
    for (const change of [{ warm: changed }, { warm: warm.slice(1) }, { warm: warm.toReversed() },
      { warm: [...warm, ready] }, { statuses: [sample.statuses[0], 200, 200] },
      { markers: [sample.markers[0], 'ok', 'ok'] }, { markers: [sample.markers[0], null, null] }]) {
      assert.throws(() => verifyShell({ ...sample, ...change }));
    }
  }
});
