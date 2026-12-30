import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createRawServer } from 'node:net';
import fs, { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspect, promisify } from 'node:util';
// Above the module on purpose: a sibling that launches for its effects does so while the module is imported, before
// any test body runs. `atImport` is what that import started, and must be nothing.
import { launches, resetLaunches } from './launch-spy.mjs';
import { MAX_BYTES, messagePath, READ_MS, READS, readService, readServiceUsage, requestPage, serviceCall, serviceClient,
  serviceFile, serviceRoute, WRITES }
  from '../plugins/aidrian/lib/hosts/opencode-service.mjs';
import { READ_MS as PROOF_READ_MS } from '../scripts/opencode-service-route-proof.mjs';
import { GRANT_ENV, GRANT_FOLDER_ENV, GRANT_MS, grantFolder, issueGrant, takeGrant } from '../plugins/aidrian/lib/write-grant.mjs';

const atImport = launches.slice();
const MODULE = new URL('../plugins/aidrian/lib/hosts/opencode-service.mjs', import.meta.url);
const PROOF = new URL('../scripts/opencode-service-route-proof.mjs', import.meta.url);
const SPY = new URL('./launch-spy.mjs', import.meta.url).href;
const execFile = promisify(execFileCallback);
const PASSWORD = 'service-password-not-a-real-one';
const BASE64 = Buffer.from(`opencode:${PASSWORD}`).toString('base64');
const HEADER = `Basic ${BASE64}`;

// Two pages as the 2.7.0 route returns them: the Human's prompt as `text`, the reply as `content` parts beside its
// usage. The first page's cursor leads to the second, whose `cursor.next` is null, the end of the history.
const ROWS = {
  first: [
    { id: 'msg_user', type: 'user', time: { created: 1 }, text: 'the Human typed this prompt' },
    { id: 'msg_reply', type: 'assistant', time: { created: 2 }, agent: 'build', finish: 'stop', credentialID: 'cred',
      model: { providerID: 'anthropic', id: 'claude-x' }, snapshot: 'snap', cost: 0.5,
      tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 100, write: 7 } },
      content: [{ type: 'text', text: 'the reply body' }, { type: 'tool', state: { output: 'a file the session read' } }] },
  ],
  second: [
    { id: 'msg_compact', type: 'compaction', status: 'completed', time: { created: 3 }, summary: 'the summary text' },
    { id: 'msg_reply2', type: 'assistant', time: { created: 4 }, finish: 'stop',
      model: { providerID: 'anthropic', id: 'claude-x' }, tokens: { input: 20, output: 1, cache: { read: 50, write: 0 } },
      content: [{ type: 'text', text: 'the second reply' }] },
  ],
};
const CARRIED = ['the Human typed this prompt', 'the reply body', 'a file the session read', 'snap', 'cred', 'build',
  'the summary text', 'the second reply'];

// One stub service: 401 without the header, 404 for a session it does not hold, 500 for one it fails on, an empty page
// for the session with none, an endless history for `ses_long`, a reply it cannot project for `ses_odd`, and the two
// pages for the rest. `held` sessions are accepted and never answered.
const stub = async (t) => {
  const asked = [];
  const held = [];
  const huge = { sent: 0 };
  huge.ended = new Promise((resolve) => { huge.closed = resolve; });
  const server = createServer((request, response) => {
    asked.push({ url: request.url, authorization: request.headers.authorization ?? null });
    const url = new URL(request.url, 'http://stub');
    const session = url.pathname.split('/')[3];
    const send = (body) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (request.headers.authorization !== HEADER) return response.writeHead(401).end('{"error":"unauthorized"}');
    if (session === 'ses_held') return held.push(response);
    if (session === 'ses_unknown') return response.writeHead(404).end('{"error":"not found"}');
    if (session === 'ses_broken') return response.writeHead(500).end('{"error":"boom"}');
    if (session === 'ses_empty') return send({ data: [], cursor: { previous: null, next: null } });
    // A first page past the whole byte budget, written in pieces so the test can count how much of it was sent.
    if (session === 'ses_huge') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"data":[{"id":"msg_big","type":"user","time":{"created":1},"text":"');
      const piece = 'x'.repeat(64 * 1024);
      const more = () => {
        while (!response.destroyed && huge.sent < 2 * MAX_BYTES) {
          huge.sent += piece.length;
          if (!response.write(piece)) return response.once('drain', more);
        }
        if (!response.destroyed) response.end('"}],"cursor":{"previous":null,"next":null}}');
      };
      response.on('close', () => huge.closed());
      return more();
    }
    if (session === 'ses_long') {
      const n = Number(url.searchParams.get('cursor')?.slice(4) ?? 0);
      return send({ data: [{ id: `msg_${n}`, type: 'user', time: { created: n } }], cursor: { next: `cur_${n + 1}` } });
    }
    if (session === 'ses_odd') {
      return send({ data: [{ id: 'msg_err', type: 'assistant', finish: 'error' }], cursor: { previous: null, next: null } });
    }
    if (url.searchParams.get('cursor') === 'cur_2') return send({ data: ROWS.second, cursor: { previous: 'p', next: null } });
    return send({ data: ROWS.first, cursor: { previous: null, next: 'cur_2' } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const response of held) response.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port;
  const state = mkdtempSync(join(tmpdir(), 'aidrian-client-state-'));
  mkdirSync(join(state, 'opencode'));
  const file = join(state, 'opencode', 'service.json');
  writeFileSync(file, JSON.stringify({ id: 'svc', version: '2.7.0', url: `http://127.0.0.1:${port}`, pid: 1, password: PASSWORD }));
  return { port, asked, huge, file, env: { XDG_STATE_HOME: state }, route: serviceRoute(file) };
};

test('the client passes the reader its query verbatim: ascending first, a bare cursor after, never both', async t => {
  const { asked, env, route } = await stub(t);
  const result = await readServiceUsage('ses_one', { env });
  assert.equal(result.status, 'read');
  assert.deepEqual(asked.map(call => call.url), [
    '/api/session/ses_one/message?limit=100&order=asc',
    '/api/session/ses_one/message?limit=100&cursor=cur_2',
  ]);
  // The route answers a cursor beside an order with 400 InvalidCursorError, so a request carrying both is a failed read.
  for (const { url } of asked) assert.ok(!(url.includes('cursor=') && url.includes('order=')), url);
  // Called directly, the client adds nothing and drops nothing, in the order the caller gave.
  asked.length = 0;
  await serviceClient(route).message.list({ sessionID: 'ses_one', limit: 3, order: 'desc', type: 'user' });
  assert.deepEqual(asked.map(call => call.url), ['/api/session/ses_one/message?limit=3&order=desc&type=user']);
  assert.equal(messagePath('a/b', { limit: 1 }), '/api/session/a%2Fb/message?limit=1');
});

test('a read keeps only each reply\'s id, model and usage, and the order the cost model reads', async t => {
  const { env } = await stub(t);
  const { lines, pages, bytes } = await readServiceUsage('ses_one', { env });
  assert.equal(pages, 2);
  assert.ok(bytes > 0);
  const rows = lines.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows, [
    { type: 'assistant', message: { id: 'msg_reply', model: 'anthropic/claude-x', usage:
      { input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 } } },
    { type: 'system', subtype: 'compact_boundary', boundary: 'msg_compact' },
    { type: 'assistant', message: { id: 'msg_reply2', model: 'anthropic/claude-x', usage:
      { input_tokens: 20, output_tokens: 1, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 } } },
  ]);
  for (const value of CARRIED) assert.ok(!lines.includes(value), `the projection kept ${value}`);
});

test('an empty history is a complete read of nothing, and every failed read says which one failed', async t => {
  const { env, port } = await stub(t);
  // `bytes` is the decoded page as JSON, the measure visitMessages spends its budget in.
  const empty = Buffer.byteLength(JSON.stringify({ data: [], cursor: { previous: null, next: null } }));
  assert.deepEqual(await readServiceUsage('ses_empty', { env }), { status: 'read', lines: '', pages: 1, bytes: empty });

  const reason = async (id, options) => {
    const result = await readServiceUsage(id, options);
    assert.equal(result.status, 'failed', id);
    assert.ok(!('lines' in result), `${id} reported usage`);
    return result.reason;
  };
  const none = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-client-none-')) };
  assert.equal(await reason('ses_one', { env: none }), 'absent');
  const bad = mkdtempSync(join(tmpdir(), 'aidrian-client-bad-'));
  mkdirSync(join(bad, 'opencode'));
  for (const value of ['{', JSON.stringify({ url: `http://127.0.0.1:${port}` }),
    JSON.stringify({ url: 'http://example.test:1', password: PASSWORD })]) {
    writeFileSync(join(bad, 'opencode', 'service.json'), value);
    assert.equal(await reason('ses_one', { env: { XDG_STATE_HOME: bad } }), 'unreadable', value);
  }
  writeFileSync(join(bad, 'opencode', 'service.json'),
    JSON.stringify({ url: `http://127.0.0.1:${port}`, password: 'the-wrong-one' }));
  assert.equal(await reason('ses_one', { env: { XDG_STATE_HOME: bad } }), 'unauthorized');
  assert.equal(await reason('ses_unknown', { env }), 'not-found');
  assert.equal(await reason('ses_broken', { env }), 'refused');
  // The budget is visitMessages' own, 20 pages: an endless history stops there, and is no prefix passed off as whole.
  const long = await readServiceUsage('ses_long', { env });
  assert.deepEqual({ reason: long.reason, pages: long.pages }, { reason: 'incomplete', pages: 20 });
  assert.equal(await reason('ses_odd', { env }), 'rejected');
  // A service that recorded itself and then stopped is refused at once, before any bound.
  const closed = createServer(() => {});
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const stopped = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  writeFileSync(join(bad, 'opencode', 'service.json'), JSON.stringify({ url: `http://127.0.0.1:${stopped}`, password: PASSWORD }));
  assert.equal(await reason('ses_one', { env: { XDG_STATE_HOME: bad } }), 'unreachable');
  // A record that is there but cannot be read is not one that is absent.
  assert.deepEqual(readService(join(bad, 'opencode')), { failure: 'unreadable' });
});

// The case's own timeout, well clear of the 60 ms bound it asserts, so a removed bound fails instead of hanging.
test('the deadline is the route\'s 10 seconds, and a held read ends at it as a failed read', { timeout: 5000 }, async t => {
  assert.equal(READ_MS, 10000);
  assert.equal(PROOF_READ_MS, READ_MS);
  const { env } = await stub(t);
  const started = Date.now();
  assert.equal((await readServiceUsage('ses_held', { env, ms: 60 })).reason, 'deadline');
  const outer = new AbortController();
  const read = readServiceUsage('ses_held', { env, ms: 4000, signal: outer.signal });
  outer.abort();
  assert.equal((await read).reason, 'aborted');
  assert.ok(Date.now() - started < 3000, 'the read waited past its bound');
});

test('a page past the byte budget is closed where it passes it, never decoded, and is no partial read', async t => {
  const { env, route, huge } = await stub(t);
  const result = await readServiceUsage('ses_huge', { env });
  assert.deepEqual(result, { status: 'failed', reason: 'too-large', pages: 0, bytes: 0 });
  // The service was cut off partway: it never finished the 16 MiB body it was writing.
  await huge.ended;
  assert.ok(huge.sent < 2 * MAX_BYTES, `the reader took the whole body, ${huge.sent} bytes`);
  // The bound is what is left of the budget, so a page that fits on its own still fails past what remains.
  assert.equal((await requestPage(route, messagePath('ses_one'), { limit: 10 })).status, 'too-large');
  const whole = await requestPage(route, messagePath('ses_empty'));
  assert.equal(whole.bytes, Buffer.byteLength(JSON.stringify(whole.page)));
});

test('the byte budget is shared across pages: two that each fit alone fail together, counting only the first', async () => {
  // Each page is five MiB of text, under the 8 MiB budget on its own and past it beside the other.
  const pageOf = (id, next) => Buffer.from(JSON.stringify({
    data: [{ id, type: 'user', time: { created: 1 }, text: 'x'.repeat(5 * 1024 * 1024) }],
    cursor: { previous: null, next } }));
  const pages = [pageOf('msg_one', 'cursor_two'), pageOf('msg_two', null)];
  assert.ok(pages.every(page => page.length < MAX_BYTES) && pages[0].length + pages[1].length > MAX_BYTES);
  let asked = 0;
  const call = async () => ({ ok: true, status: 200, body: [pages[asked++]] });
  const client = serviceClient({ origin: 'http://127.0.0.1:1', authorization: HEADER }, { call });
  await client.message.list({ sessionID: 'ses_one', limit: 100, order: 'asc' });
  await assert.rejects(client.message.list({ sessionID: 'ses_one', limit: 100, cursor: 'cursor_two' }),
    { message: 'too-large' });
  assert.deepEqual({ asked, failure: client.failure, pages: client.pages, bytes: client.bytes },
    { asked: 2, failure: 'too-large', pages: 1, bytes: pages[0].length });
});

// The pages a history serves, in order, through the injected transport, and the reason a read of them fails for.
const stopOf = async (pages) => {
  const state = mkdtempSync(join(tmpdir(), 'aidrian-client-stop-'));
  mkdirSync(join(state, 'opencode'));
  writeFileSync(join(state, 'opencode', 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:1', password: PASSWORD }));
  let asked = 0;
  const call = async () => ({ ok: true, status: 200, body: [Buffer.from(pages[asked++])] });
  const result = await readServiceUsage('ses_stop', { env: { XDG_STATE_HOME: state }, call });
  assert.equal(result.status, 'failed');
  return { reason: result.reason, pages: result.pages };
};
const row = (id) => ({ id, type: 'user', time: { created: 1 } });
const pageOf = (data, cursor) => JSON.stringify({ data, cursor });

test('a page with no next cursor and no end is its own failure, not history left', async () => {
  assert.deepEqual(await stopOf([pageOf([row('msg_a')], { previous: null })]), { reason: 'cursor-missing', pages: 1 });
  assert.deepEqual(await stopOf([pageOf([row('msg_a')], { previous: null, next: '' })]),
    { reason: 'cursor-missing', pages: 1 });
});

test('a cursor an earlier page named is a loop, not history left', async () => {
  assert.deepEqual(await stopOf([pageOf([row('msg_a')], { next: 'cur_1' }), pageOf([row('msg_b')], { next: 'cur_1' })]),
    { reason: 'cursor-repeated', pages: 2 });
});

test('a row the reader refuses fails as rejected on any page, with history left or not', async () => {
  const errored = { id: 'msg_err', type: 'assistant', finish: 'error' };
  // Mid-history: the page still has a valid cursor, which once read as history left.
  assert.deepEqual(await stopOf([pageOf([row('msg_a'), errored], { next: 'cur_1' }), pageOf([], { next: null })]),
    { reason: 'rejected', pages: 1 });
  // A refused row beside a missing cursor is the row: the reader checks rows first.
  assert.deepEqual(await stopOf([pageOf([errored], { previous: null })]), { reason: 'rejected', pages: 1 });
  // An id an earlier page carried is a row the reader refuses, though that page alone would pass.
  assert.deepEqual(await stopOf([pageOf([row('msg_a')], { next: 'cur_1' }), pageOf([row('msg_a')], { next: null })]),
    { reason: 'rejected', pages: 2 });
});

test('a page out of the route\'s shape is malformed, not a refused row', async () => {
  assert.deepEqual(await stopOf([pageOf('none', { next: null })]), { reason: 'malformed', pages: 1 });
  const over = Array.from({ length: 101 }, (_, i) => row(`msg_${i}`));
  assert.deepEqual(await stopOf([pageOf(over, { next: null })]), { reason: 'malformed', pages: 1 });
  // A body that decoded to a falsy value is a page that came back, counted, and not a request that failed.
  for (const body of ['null', 'false', '0', '""', '{}']) {
    assert.deepEqual(await stopOf([body]), { reason: 'malformed', pages: 1 }, body);
  }
});

test('the stop is the reader\'s own: a page of exactly 8 MiB with no cursor stops at the cursor, not the budget', async () => {
  const head = '{"data":[{"id":"msg_big","type":"user","text":"';
  const tail = '"}]}';
  const page = `${head}${'x'.repeat(MAX_BYTES - head.length - tail.length)}${tail}`;
  assert.equal(Buffer.byteLength(page), MAX_BYTES);
  assert.equal(Buffer.byteLength(JSON.stringify(JSON.parse(page))), MAX_BYTES);
  assert.deepEqual(await stopOf([page]), { reason: 'cursor-missing', pages: 1 });
});

test('the client keeps no page: a dump after a successful read carries no transcript content', async t => {
  const { route } = await stub(t);
  const client = serviceClient(route);
  const first = await client.message.list({ sessionID: 'ses_one', limit: 100, order: 'asc' });
  await client.message.list({ sessionID: 'ses_one', limit: 100, cursor: 'cur_2' });
  // The control: the pages the client handed back did carry the content.
  assert.ok(JSON.stringify(first).includes(CARRIED[0]));
  const dumps = [JSON.stringify(client), inspect(client, { depth: Infinity, showHidden: true })];
  for (const value of CARRIED) assert.ok(dumps.every(dump => !dump.includes(value)), `the client kept ${value}`);
  assert.deepEqual({ failure: client.failure, pages: client.pages }, { failure: null, pages: 2 });
});

test('each request stands alone: a call after an empty page does not read that page\'s shape', async () => {
  const call = async () => ({ ok: true, status: 200, body: [Buffer.from('{"data":[]}')] });
  const client = serviceClient({ origin: 'http://127.0.0.1:1', authorization: HEADER }, { call });
  assert.deepEqual(await client.message.list({ sessionID: 'ses_one' }), { data: [] });
  assert.deepEqual(await client.message.list({ sessionID: 'ses_one' }), { data: [] });
  assert.equal(client.pages, 2);
});

test('pages within the byte budget as sent and past it as the reader measures them are too-large', async () => {
  // `1E9` is three bytes as sent and ten once serialised again, so this page fits as it came and not as measured.
  const page = `{"data":[{"id":"msg_n","type":"user","n":[${Array(1024 * 1024).fill('1E9').join(',')}]}],"cursor":{"next":null}}`;
  assert.ok(Buffer.byteLength(page) < MAX_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(JSON.parse(page))) > MAX_BYTES);
  assert.deepEqual(await stopOf([page]), { reason: 'too-large', pages: 1 });
});

test('the request goes to the service directly, never through a proxy the environment names', { timeout: 20000 }, async t => {
  const { env, asked } = await stub(t);
  // A proxy that records what reaches it and refuses it with 502, so a request sent through it fails. Closing without
  // an answer is not enough: Node 24 retries a tunnel the proxy drops, without end and past the request's signal.
  const proxied = [];
  const proxy = createRawServer((socket) => {
    socket.once('data', (chunk) => {
      proxied.push(chunk.toString('latin1'));
      socket.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n');
    });
    socket.on('error', () => {});
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  const address = `http://127.0.0.1:${proxy.address().port}`;
  const { port } = new URL(readService(serviceFile(env)).route.origin);
  // The control is a plain `fetch` to the same service under another name, which a proxy-aware Node sends to the proxy.
  const program = `const { readServiceUsage } = await import(${JSON.stringify(MODULE.href)});
const usage = await readServiceUsage('ses_one', { env: { XDG_STATE_HOME: process.env.SERVICE_STATE } });
try { await fetch(process.env.CONTROL_URL, { signal: AbortSignal.timeout(3000) }); } catch {}
console.log(JSON.stringify({ status: usage.status, pages: usage.pages }));`;
  const childEnv = { ...process.env, SERVICE_STATE: env.XDG_STATE_HOME, CONTROL_URL: `http://localhost:${port}/control`,
    HTTP_PROXY: address, HTTPS_PROXY: address, http_proxy: address, https_proxy: address, NODE_USE_ENV_PROXY: '1' };
  for (const name of ['NO_PROXY', 'no_proxy']) delete childEnv[name];
  // process-proof: NODE_USE_ENV_PROXY takes effect only when a process starts, so only a fresh one has a proxy-aware fetch.
  const { stdout, stderr } = await execFile(process.execPath, ['--import', SPY, '--input-type=module', '-e', program],
    { env: childEnv, encoding: 'utf8', timeout: 15000 });
  const result = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.deepEqual({ status: result.status, pages: result.pages }, { status: 'read', pages: 2 });
  assert.ok(asked.some(call => call.url.startsWith('/api/session/ses_one/') && call.authorization === HEADER));
  const reached = proxied.join('\n');
  assert.ok(!reached.includes('127.0.0.1') && !reached.includes(BASE64), `the service request reached the proxy: ${reached}`);
  // Where Node reads the environment's proxy for fetch, from 24 on, the control shows the proxy was live for the process.
  if (Number(process.versions.node.split('.')[0]) >= 24) {
    assert.ok(reached.includes(`localhost:${port}`), `the control never reached the proxy: ${reached}`);
  }
  // The child loaded the spy by flag, and the module started nothing in it.
  assert.match(stderr, /launch-spy: 0 launch\(es\)/u);
});

test('no output path carries the password or the header it becomes, and nothing launches', async t => {
  assert.deepEqual(atImport, []);
  const { env, route, asked, port } = await stub(t);
  const written = [];
  const real = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const streams = { stdout: process.stdout.write, stderr: process.stderr.write };
  const restore = () => {
    Object.assign(console, real);
    process.stdout.write = streams.stdout;
    process.stderr.write = streams.stderr;
  };
  for (const name of Object.keys(real)) console[name] = (...args) => written.push(args.map(String).join(' '));
  // Each write still reaches its stream. Under `node --test` the file's own results travel on standard output, so a
  // capture that swallowed them dropped the report of the case before this one, and the run counted one case fewer.
  for (const name of Object.keys(streams)) {
    process[name].write = function (chunk, ...rest) {
      written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return streams[name].call(this, chunk, ...rest);
    };
  }
  t.after(restore);
  resetLaunches();
  try {
    // Every value a caller is handed, every error the client throws, on every path a read can take.
    for (const id of ['ses_one', 'ses_empty', 'ses_unknown', 'ses_broken', 'ses_odd', 'ses_long']) {
      written.push(JSON.stringify(await readServiceUsage(id, { env })));
    }
    written.push(JSON.stringify(await readServiceUsage('ses_held', { env, ms: 30 })));
    const client = serviceClient({ origin: 'http://127.0.0.1:1', authorization: HEADER });
    await assert.rejects(client.message.list({ sessionID: 'ses_one' }), (error) => {
      written.push(String(error), error.stack ?? '', JSON.stringify(error));
      return true;
    });
    written.push(JSON.stringify(client));
    written.push(JSON.stringify(await requestPage({ origin: 'http://127.0.0.1:1', authorization: HEADER }, '/x')));
    // The route holds the header by design, for the caller to hand back, and a dump of it leaves the header out.
    written.push(JSON.stringify(route), JSON.stringify(readService(serviceFile(env))), String(route), inspect(route),
      inspect(readService(serviceFile(env)), { depth: 4 }));
  } finally {
    restore();
  }
  const output = written.join('\n');
  for (const secret of [PASSWORD, BASE64, HEADER]) assert.ok(!output.includes(secret), 'an output carried the credential');
  // The control: the credential did reach the service, in the header and nowhere in the address.
  assert.ok(asked.some(call => call.authorization === HEADER));
  for (const { url } of asked) assert.ok(!url.includes(PASSWORD) && !url.includes(BASE64), url);
  assert.equal(route.authorization, HEADER);
  assert.equal(JSON.stringify(route), JSON.stringify({ origin: `http://127.0.0.1:${port}` }));
  // No process, so no process argument can carry it either.
  assert.deepEqual(launches, []);
});

test('Node\'s HTTP debug output carries no part of the credential, from this module or the route proof', { timeout: 20000 }, async t => {
  const { env, asked } = await stub(t);
  // A read that succeeds, one whose connection is refused, and the route proof's read, which shares the transport.
  const program = `const service = await import(${JSON.stringify(MODULE.href)});
const proof = await import(${JSON.stringify(PROOF.href)});
const env = { XDG_STATE_HOME: process.env.SERVICE_STATE };
const usage = await service.readServiceUsage('ses_one', { env });
const refused = await service.requestPage({ origin: 'http://127.0.0.1:1', authorization: process.env.HEADER }, '/x');
const tail = await proof.readPage(service.serviceRoute(service.serviceFile(env)), 'ses_one');
console.log(JSON.stringify({ usage: usage.status, refused: refused.status, tail: tail.status }));`;
  // process-proof: NODE_DEBUG is read once, when a process starts, so only a fresh one logs.
  const { stdout, stderr } = await execFile(process.execPath, ['--input-type=module', '-e', program],
    { env: { ...process.env, SERVICE_STATE: env.XDG_STATE_HOME, HEADER, NODE_DEBUG: 'http,https,net,tls' },
      encoding: 'utf8', timeout: 15000 });
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), { usage: 'read', refused: 'unreachable', tail: 200 });
  // The control: the logger was on, and the header did reach the service.
  assert.match(stderr, /^HTTP \d+:/mu);
  assert.ok(asked.some(call => call.authorization === HEADER));
  for (const secret of [PASSWORD, BASE64, HEADER]) {
    assert.ok(!stdout.includes(secret) && !stderr.includes(secret), 'the debug output carried the credential');
  }
});

test('the module reaches no launcher a spy cannot see, and names no command that starts a service', () => {
  const code = readFileSync(MODULE, 'utf8').split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
  assert.ok(!/process\s*\.\s*binding\b/u.test(code), 'the module reaches process.binding');
  assert.ok(!/\brequire\b/u.test(code), 'the module reaches for require');
  assert.ok(!/child_process/u.test(code), 'the module imports node:child_process');
  assert.ok(!/opencode\s+api/u.test(code), 'the module runs opencode api');
});

// A service that answers the compact route as the 2.7.0 schema says, recording each request's method, path, header and
// body. `ses_other` is answered with a compaction of another session, `ses_odd` with no compaction at all, `ses_gone`
// with 404, and `ses_echo` with a 500 whose body repeats the header it was sent.
const compactStub = async (t) => {
  const asked = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      asked.push({ method: request.method, url: request.url, authorization: request.headers.authorization ?? null,
        type: request.headers['content-type'] ?? null, body });
      const session = request.url.split('/')[3];
      const send = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (request.headers.authorization !== HEADER) return send(401, { _tag: 'UnauthorizedError' });
      if (session === 'ses_gone') return send(404, { _tag: 'SessionNotFoundError' });
      if (session === 'ses_echo') return send(500, { echo: request.headers.authorization });
      const id = JSON.parse(body || '{}').id;
      if (session === 'ses_odd') return send(200, { data: { id, sessionID: session, type: 'prompt' } });
      const owner = session === 'ses_other' ? 'ses_someone' : session;
      return send(200, { data: { id, sessionID: owner, time: { created: 1 }, type: 'compaction', payload: { auto: false },
        delivery: 'queue', summary: 'what the service holds' } });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const state = mkdtempSync(join(tmpdir(), 'aidrian-compact-state-'));
  mkdirSync(join(state, 'opencode'));
  writeFileSync(join(state, 'opencode', 'service.json'),
    JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: PASSWORD }));
  const env = { XDG_STATE_HOME: state };
  const folder = grantFolder(join(state, 'aidrian'));
  const issue = (request, now) => ({ token: issueGrant({ ...request, folder, now }), folder });
  // The call as the gate makes it: with a fresh grant for this session and message.
  const granted = (request, options = {}) => serviceCall('compact', request, { env, ...options, grant: issue(request) });
  return { asked, env, folder, issue, granted };
};

test('the compact write is one POST for the gate\'s session, delivered once the turn ends, keeping only its own fields', async t => {
  const { asked, granted } = await compactStub(t);
  const answer = await granted({ session: 'ses_gate1', message: 'msg_aidrian0123' });
  assert.deepEqual(answer, { ok: true, id: 'msg_aidrian0123', session: 'ses_gate1' });
  assert.equal(asked.length, 1);
  assert.deepEqual({ ...asked[0], body: JSON.parse(asked[0].body) }, { method: 'POST', url: '/api/session/ses_gate1/compact',
    authorization: HEADER, type: 'application/json', body: { id: 'msg_aidrian0123', delivery: 'queue' } });
  // An answer that is not this session's compaction is no compaction of it.
  assert.deepEqual(await granted({ session: 'ses_other', message: 'msg_a' }), { ok: false, reason: 'malformed', sent: true });
  assert.deepEqual(await granted({ session: 'ses_odd', message: 'msg_a' }), { ok: false, reason: 'malformed', sent: true });
  // A session the service does not hold, and a caller it refuses, are definite refusals: nothing was queued, so the
  // gate reports no compaction and the session keeps working; a 500 may follow a queued one.
  assert.deepEqual(await granted({ session: 'ses_gone', message: 'msg_a' }), { ok: false, reason: 'not-found', sent: false });
  assert.deepEqual(await granted({ session: 'ses_echo', message: 'msg_a' }), { ok: false, reason: 'refused', sent: true });
});

test('a compact the service refuses for its credential is a definite no-compaction too', async t => {
  const { env, granted } = await compactStub(t);
  const file = join(env.XDG_STATE_HOME, 'opencode', 'service.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), password: 'not-the-password' }));
  assert.deepEqual(await granted({ session: 'ses_gate1', message: 'msg_a' }), { ok: false, reason: 'unauthorized', sent: false });
});

test('the writes are exactly compact, create, prompt and interrupt, each behind a grant; every other call, and a request out of shape, is refused before the record is read', async () => {
  const call = () => { throw new Error('nothing may be sent'); };
  // No service record either: a refusal that read it would answer `absent`, so `invalid` says it was never read.
  const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-compact-none-')) };
  const refused = { ok: false, reason: 'invalid', sent: false };
  assert.deepEqual([...WRITES].sort(), ['compact', 'create', 'interrupt', 'prompt']);
  assert.deepEqual([...READS].sort(), ['active', 'session']);
  for (const op of ['message', 'delete', 'fork', 'share', 'abort', 'toString', '__proto__', 'constructor', '']) {
    assert.deepEqual(await serviceCall(op, { session: 'ses_gate1', message: 'msg_a', id: 'ses_new', directory: '/tmp', text: 'go' }, { env, call }), refused, op);
  }
  // Each write, well formed but with no grant, is refused before the record is read.
  const ungranted = { ok: false, reason: 'ungranted', sent: false };
  for (const [op, request] of [['compact', { session: 'ses_gate1', message: 'msg_a' }], ['create', { id: 'ses_new1', directory: '/tmp', title: 'widget · 1' }],
    ['prompt', { session: 'ses_new1', message: 'msg_a', text: 'go' }], ['interrupt', { session: 'ses_new1' }]]) {
    assert.deepEqual(await serviceCall(op, request, { env, call }), ungranted, op);
  }
  // A read needs none, and so reads the record, which is not there.
  assert.deepEqual(await serviceCall('active', {}, { env, call }), { ok: false, reason: 'absent', sent: false });
  for (const request of [null, 'ses_gate1', [], {}, { session: 'ses_gate1' }, { message: 'msg_a' }, { session: 'gate1', message: 'msg_a' },
    { session: 'ses_gate1', message: 'a' }, { session: 'ses_a/../b', message: 'msg_a' }, { session: ['ses_a'], message: 'msg_a' },
    { session: 'ses_gate1', message: 'msg_a\n' }]) {
    assert.deepEqual(await serviceCall('compact', request, { env, call }), refused, JSON.stringify(request));
  }
  // The control: a well-formed, granted compact does read the record, and answers that it is not there.
  const folder = grantFolder(join(env.XDG_STATE_HOME, 'aidrian'));
  const grant = { token: issueGrant({ session: 'ses_gate1', message: 'msg_a', folder }), folder };
  assert.deepEqual(await serviceCall('compact', { session: 'ses_gate1', message: 'msg_a' }, { env, call, grant }), { ok: false, reason: 'absent', sent: false });
});

test('no compact answer carries the credential, the service\'s own echo of it included, and nothing launches', async t => {
  const { asked, env, granted } = await compactStub(t);
  resetLaunches();
  const answers = [];
  for (const session of ['ses_gate1', 'ses_other', 'ses_odd', 'ses_gone', 'ses_echo']) {
    answers.push(await granted({ session, message: 'msg_a' }));
  }
  answers.push(await serviceCall('compact', { session: 'ses_gate1', message: 'msg_a' }, { env: {}, home: '/nonexistent' }));
  const output = JSON.stringify(answers) + inspect(answers, { depth: 6 });
  for (const secret of [PASSWORD, BASE64, HEADER]) assert.ok(!output.includes(secret), 'an answer carried the credential');
  // The service's own summary stays there too: only the named fields come back.
  assert.ok(!output.includes('what the service holds'));
  // The control: the header reached the service, and the echo case did send it back.
  assert.ok(asked.length >= 5 && asked.every(call => call.authorization === HEADER));
  assert.deepEqual(launches, []);
});

// The write boundary: only a grant the gate issued, unused, unexpired, and for this very session and message, lets the
// compact call read the service record and send; anything else is refused before the record is read, and sends nothing.
test('the compact write refuses a call with no grant, or a used, expired or mismatched one, before it reads the record', async t => {
  const { asked, env, folder, issue } = await compactStub(t);
  const request = { session: 'ses_gate1', message: 'msg_aidrian0123' };
  const ungranted = { ok: false, reason: 'ungranted', sent: false };
  const grant = (over = {}, now = Date.now()) => issue({ ...request, ...over }, now);
  // A direct call, as a session's own script would make it, with no grant, one that is not a token, or no folder.
  for (const given of [undefined, null, 'f'.repeat(64), { token: '' }, { token: 'x', folder }, { token: 'f'.repeat(64), folder }, { ...grant(), folder: undefined }]) {
    assert.deepEqual(await serviceCall('compact', request, { env, grant: given }), ungranted, JSON.stringify(given));
  }
  // A grant for another session or another message, or one past its expiry.
  assert.deepEqual(await serviceCall('compact', request, { env, grant: grant({ session: 'ses_someone' }) }), ungranted, 'another session');
  assert.deepEqual(await serviceCall('compact', request, { env, grant: grant({ message: 'msg_other' }) }), ungranted, 'another message');
  assert.deepEqual(await serviceCall('compact', request, { env, grant: grant({}, Date.now() - GRANT_MS - 1) }), ungranted, 'expired');
  // A grant used once, matching or not, is gone.
  const mismatched = grant({ session: 'ses_someone' });
  assert.deepEqual(await serviceCall('compact', { session: 'ses_someone', message: 'msg_other' }, { env, grant: mismatched }), ungranted);
  assert.deepEqual(await serviceCall('compact', { session: 'ses_someone', message: request.message }, { env, grant: mismatched }), ungranted, 'used up by a mismatch');
  // A grant file this account does not hold alone is none.
  const loose = grant();
  for (const name of readdirSync(folder)) chmodSync(join(folder, name), 0o644);
  assert.deepEqual(await serviceCall('compact', request, { env, grant: loose }), ungranted, 'a grant others may read');
  assert.equal(asked.length, 0, 'nothing reached the service');
  // The helper's own command line, run directly with no grant, sends nothing either.
  // process-proof: the helper's main reads the grant from its own environment, so only its command line shows that path.
  const direct = await execFile(process.execPath, [MODULE.pathname, 'compact', JSON.stringify(request)], { env: { ...process.env, ...env } });
  assert.deepEqual(JSON.parse(direct.stdout), ungranted);
  assert.equal(asked.length, 0, 'the direct command line reached the service');
  // The control: the gate's own grant, once, makes the one call, and a second use of it is refused.
  const good = grant();
  assert.deepEqual(await serviceCall('compact', request, { env, grant: good }), { ok: true, id: request.message, session: request.session });
  assert.deepEqual(await serviceCall('compact', request, { env, grant: good }), ungranted, 'reused');
  assert.equal(asked.length, 1);
  // And through the command line, with the token in its environment, which it prints nowhere.
  const { token } = grant();
  // process-proof: the token reaches the helper's command line by its environment, and its output must not show it.
  const run = await execFile(process.execPath, [MODULE.pathname, 'compact', JSON.stringify(request)], { env: { ...process.env, ...env, [GRANT_ENV]: token, [GRANT_FOLDER_ENV]: folder } });
  assert.deepEqual(JSON.parse(run.stdout), { ok: true, id: request.message, session: request.session });
  assert.ok(!`${run.stdout}${run.stderr}`.includes(token));
  assert.equal(asked.length, 2);
});

// Two gates issue at once: the second's sweep runs while the first's file exists but holds nothing yet, as a second
// process would see it between the first's open and its write. writeFileSync is split at that point, and the other
// issuer runs there; the first grant must survive it whole.
test('a grant another issuer sweeps while it is being written is still there to take', (t) => {
  const folder = grantFolder(mkdtempSync(join(tmpdir(), 'aidrian-grant-race-')));
  const real = fs.writeFileSync;
  let split = false;
  let other = null;
  fs.writeFileSync = (file, data, options) => {
    if (split || typeof file !== 'string' || !file.startsWith(folder)) return real(file, data, options);
    split = true;
    const fd = openSync(file, options.flag, options.mode);
    try {
      other = issueGrant({ session: 'ses_other', message: 'msg_other', folder });
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.writeFileSync = real;
    syncBuiltinESMExports();
  });
  const first = issueGrant({ session: 'ses_gate1', message: 'msg_a', folder });
  assert.ok(first && other, 'both grants were issued');
  assert.equal(takeGrant(first, { session: 'ses_gate1', message: 'msg_a', folder }), true, 'the sweep deleted a grant being written');
  assert.equal(takeGrant(other, { session: 'ses_other', message: 'msg_other', folder }), true);
  assert.deepEqual(readdirSync(folder), [], 'nothing is left behind');
});

// A cleanup that fails while a write or a take is failing leaves the answer as it was: issueGrant's null, and
// takeGrant's false, which the compact call answers as `ungranted`.
test('a grant cleanup that cannot remove its file never replaces the answer', (t) => {
  const folder = grantFolder(mkdtempSync(join(tmpdir(), 'aidrian-grant-cleanup-')));
  const good = issueGrant({ session: 'ses_gate1', message: 'msg_a', folder });
  const { rmSync: realRm, renameSync: realRename } = fs;
  let failRename = false;
  fs.rmSync = (file, options) => {
    if (typeof file === 'string' && file.startsWith(folder)) throw Object.assign(new Error('EBUSY: cannot remove'), { code: 'EBUSY' });
    return realRm(file, options);
  };
  fs.renameSync = (from, to) => {
    if (failRename && typeof from === 'string' && from.startsWith(folder)) throw Object.assign(new Error('EXDEV: cannot rename'), { code: 'EXDEV' });
    return realRename(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => {
    Object.assign(fs, { rmSync: realRm, renameSync: realRename });
    syncBuiltinESMExports();
  });
  assert.equal(takeGrant(good, { session: 'ses_someone', message: 'msg_a', folder }), false, 'a mismatched take whose cleanup fails');
  failRename = true;
  assert.equal(issueGrant({ session: 'ses_gate1', message: 'msg_b', folder }), null, 'a failed write whose cleanup fails');
});
