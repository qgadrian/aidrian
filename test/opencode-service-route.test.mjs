import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
// Above the probe on purpose: a module that launches for its effects does so while the probe is imported, which is
// before any test body runs. `atImport` is what the probe's own import started, and must be nothing.
import { launches, resetLaunches } from './launch-spy.mjs';
import { describe as shapeOf, main, messageRoute, projectRows, readPage, READ_MS, ROWS, serviceFile, serviceRoute, TYPES }
  from '../scripts/opencode-service-route-proof.mjs';

const atImport = launches.slice();
const PROBE = new URL('../scripts/opencode-service-route-proof.mjs', import.meta.url);
// Passed to the entry-point child as `--import`, so that run holds the import-time half whatever this file's import
// order is. `atImport` above is the in-process reading of the same thing, and depends on that order.
const SPY = new URL('./launch-spy.mjs', import.meta.url).href;
const execFile = promisify(execFileCallback);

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

test('the reported shape counts the entries of each type and the span of the read alone', () => {
  const span = { status: 200, count: 2, types: { user: 1, assistant: 1 }, oldest: 1798539937834, newest: 1798539941928 };
  assert.deepEqual(shapeOf(projectRows(PAGE), { status: 200 }), span);
  // The read asks for the newest entry first, so the span must not be taken from the page's own order: the same two
  // rows reversed are the same two times. A positional first and last would report them the other way round.
  assert.deepEqual(shapeOf(projectRows(PAGE).reverse(), { status: 200 }), span);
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

  // Loopback by its parsed hostname, brackets and port removed. Splitting `host` on a colon cannot match an IPv6
  // record, so it read as no service at all: a false absence of a service that is there, rather than a refusal.
  for (const url of ['http://[::1]:49374', 'http://localhost:49374', 'http://127.0.0.1:49374']) {
    assert.equal(serviceRoute(record(dir, { url, password: PASSWORD }))?.origin, new URL(url).origin, url);
  }
  for (const url of ['http://[2001:db8::1]:49374', 'http://127.0.0.1.example.test:49374']) {
    assert.equal(serviceRoute(record(dir, { url, password: PASSWORD })), null, url);
  }
});

test('the record is found from the command environment alone, XDG_STATE_HOME included', () => {
  assert.equal(serviceFile({ XDG_STATE_HOME: '/state' }, '/home'), '/state/opencode/service.json');
  assert.equal(serviceFile({}, '/home'), '/home/.local/state/opencode/service.json');
});

test('the read is one bounded tail, with no cursor beside its order and no size a caller can raise', () => {
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one'),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=3&order=desc');
  // Both halves of the request, against every option a caller can pass. On 2.7.0 the route answered a cursor beside
  // an order with 400 InvalidCursorError, so a request carrying both is one this proof could never make; and the size
  // is the bound, so a caller cannot raise it past what a hook can spend. Either coming back fails here.
  for (const options of [undefined, {}, { type: 'user' }, { cursor: 'cur_next' }, { cursor: 'cur_next', type: 'user' },
    { limit: 200 }, { limit: 200, cursor: 'cur_next' }]) {
    const url = messageRoute('http://127.0.0.1:49374', 'ses_one', options);
    assert.ok(!url.includes('cursor'), `a cursor reached the route: ${url}`);
    assert.ok(url.includes('order=desc'), `the read lost its order: ${url}`);
    assert.ok(url.includes(`limit=${ROWS}`), `the read lost its bound: ${url}`);
  }
  // The measurement behind the number those assertions pin: on 2.7.0 five pages that really held 100 entries answered
  // 394 KB, 445 KB, 649 KB, 1.1 MB and 2.4 MB, against the 8 MiB the shared reader spends on a whole session, while
  // this tail answered 5 to 20 KB. A few rows is what a hook can afford, and the route caps `limit` at 200 anyway.
  assert.ok(messageRoute('http://127.0.0.1:49374', 'a/b').includes('a%2Fb'));
});

test('one entry type can be asked for alone, and only a type the route knows', () => {
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one', { type: 'user' }),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=3&order=desc&type=user');
  assert.equal(messageRoute('http://127.0.0.1:49374', 'ses_one', { type: 'synthetic' }),
    'http://127.0.0.1:49374/api/session/ses_one/message?limit=3&order=desc&type=synthetic');
  // The route refuses an unknown type with 400 rather than ignoring it, so one never reaches it from here.
  for (const type of ['notatype', '', null, 'USER', 'user; drop']) {
    assert.ok(!messageRoute('http://127.0.0.1:49374', 'ses_one', { type }).includes('type='), `${type} reached the route`);
  }
  // The declared union, which is what makes `user` askable apart from `synthetic`.
  for (const type of ['user', 'synthetic', 'assistant', 'compaction', 'system', 'idle', 'skill', 'shell']) {
    assert.ok(TYPES.includes(type), `${type} is not in the declared union`);
  }
});

test('the probe starts no process, as every launcher records being called rather than being spelled', async t => {
  // What the probe's own import started: nothing. This is the half a source check kept missing — a bare
  // `import './sibling.mjs'`, a re-export of one, or a double-quoted specifier all read clean and launch here.
  assert.deepEqual(atImport, []);
  const { env } = await stub(t);
  resetLaunches();
  await main(['ses_one'], env);
  await main(['ses_one', 'user'], env);
  await main(['ses_unknown'], env);
  await main(['ses_one'], { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-nolaunch-')) });
  assert.deepEqual(launches, []);
});

test('the probe reaches no launcher a spy cannot see, and names no command that starts a service', () => {
  const source = readFileSync(PROBE, 'utf8');
  const code = source.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
  // Only what being called cannot reveal. `process.binding` reaches the binding directly, so no wrapper of
  // node:child_process is in its way and the spy above would record nothing; the same holds for a require of it.
  assert.ok(!/process\s*\.\s*binding\b/u.test(code), 'the probe reaches process.binding');
  assert.ok(!/\brequire\b/u.test(code), 'the probe reaches for require');
  // `opencode api` is the command whose bare form starts a background service when none records itself, which is why
  // a read here is a request. Its name never belongs in this script, in code or in a command it builds.
  assert.ok(!/opencode\s+api/u.test(code), 'the probe runs opencode api');
});

// One stub service for the reads below: 401 without the header, 404 for a session it does not hold, an empty page for
// the session that has none, and the fixture page for the rest.
const stub = async (t, asked = []) => {
  const server = createServer((request, response) => {
    asked.push({ url: request.url, authorization: request.headers.authorization ?? null });
    if (request.headers.authorization !== `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}`) {
      response.writeHead(401).end('{"error":"unauthorized"}');
      return;
    }
    if (request.url.startsWith('/api/session/ses_unknown/')) {
      response.writeHead(404).end('{"error":"not found"}');
      return;
    }
    const body = request.url.startsWith('/api/session/ses_empty/') ? { data: [], cursor: { previous: null, next: null } } : PAGE;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const state = mkdtempSync(join(tmpdir(), 'aidrian-state-'));
  mkdirSync(join(state, 'opencode'));
  writeFileSync(join(state, 'opencode', 'service.json'),
    JSON.stringify({ id: 'svc', version: '2.6.7', url: `http://127.0.0.1:${port}`, pid: 1, password: PASSWORD }));
  return { port, state, asked, env: { XDG_STATE_HOME: state } };
};

test('a page reaches the probe only with the service header, and a refusal reads as no rows', async t => {
  const { port, env, asked } = await stub(t);

  assert.deepEqual(await main(['ses_one'], env),
    { status: 200, count: 2, types: { user: 1, assistant: 1 }, oldest: 1798539937834, newest: 1798539941928 });

  // The Human's own prompts asked for apart, which is the read that leaves every other entry's text unrequested.
  assert.equal((await main(['ses_one', 'user'], env)).status, 200);

  const wrong = { origin: `http://127.0.0.1:${port}`, authorization: 'Basic wrong' };
  assert.deepEqual(await readPage(wrong, 'ses_one'), { status: 401, rows: null, cursor: undefined });
  // Three runs, three requests, and each one the bounded tail: the fixture page answers with a `cursor.next` and no
  // run follows it. A paging loop added here would show up as a fourth request.
  assert.deepEqual(asked.map(call => call.url), ['/api/session/ses_one/message?limit=3&order=desc',
    '/api/session/ses_one/message?limit=3&order=desc&type=user',
    '/api/session/ses_one/message?limit=3&order=desc']);

  // No session id, an entry type the route does not know, and no service record where the command can read it each
  // report the absence rather than reading.
  assert.deepEqual(await main([], env), { status: 'no session id given' });
  assert.deepEqual(await main(['ses_one', 'notatype'], env), { status: 'no such entry type' });
  assert.deepEqual(await main(['ses_one'], { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-empty-')) }),
    { status: 'no service records itself where this command can read it' });
});

test('a session the service does not hold reads as no rows, and a session with none reads as a count of zero', async t => {
  const { env, state } = await stub(t);
  const route = serviceRoute(join(state, 'opencode', 'service.json'));

  // 404 is the status the whole design turns on: a `--standalone` session, and a session that has been deleted, are
  // both this answer. Everything downstream of a transcript reader treats "no prompts" as unattended, so a 404 that
  // read as an empty conversation would turn every transcript-dependent check off instead of refusing.
  assert.deepEqual(await readPage(route, 'ses_unknown'), { status: 404, rows: null, cursor: undefined });
  assert.deepEqual(await main(['ses_unknown'], env), { status: 404, rows: null });

  // A page of none is the other thing, and must not read the same: the service answered, and the answer is zero.
  assert.deepEqual(await readPage(route, 'ses_empty'), { status: 200, rows: [], cursor: null });
  assert.deepEqual(await main(['ses_empty'], env),
    { status: 200, count: 0, types: {}, oldest: null, newest: null });
});

test('a page short of what was asked still carries a cursor, and the report claims nothing from it', async t => {
  const { env, state } = await stub(t);
  const route = serviceRoute(join(state, 'opencode', 'service.json'));
  // Why the fixture is that shape, rather than a value a stub made up: read on 2026-12-29 on 2.7.0, `limit=200&
  // order=desc` answered 87, 93 and 109 rows on three sessions -- every entry each of them had, well short of the
  // limit -- and every one of those pages carried `cursor.next` all the same. Following one answered 200 with no rows,
  // 50 bytes, and `cursor.next: null`. So a cursor comes back for any non-empty page, and a report that read one as
  // "the session holds more" was false for every session whose entries all fit in one read.
  assert.ok(PAGE.data.length < ROWS, 'the fixture page is not short of what the read asks for');
  assert.equal(typeof (await readPage(route, 'ses_one')).cursor, 'string');
  const shape = await main(['ses_one'], env);
  // Above the comparison below, not under it: that comparison fails on any extra own key, so this one could never
  // fail where it passed, and the message written for the reader who hits this regression would never speak.
  assert.ok(!('more' in shape), 'the report claims the session holds more than it read');
  assert.deepEqual(shape, { status: 200, count: 2, types: { user: 1, assistant: 1 }, oldest: 1798539937834, newest: 1798539941928 });
});

test('a record whose service has stopped is a failed read, not an absence, and never a rejection', async t => {
  // A port with nothing behind it is the live shape of a service that recorded itself and then stopped: the case
  // needs a real refused connection, because the point is that it ends in a status and not an unhandled rejection.
  // This starts a listener and closes it, not a child process.
  const closed = createServer(() => {});
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise(resolve => closed.close(resolve));

  const state = mkdtempSync(join(tmpdir(), 'aidrian-stopped-'));
  mkdirSync(join(state, 'opencode'));
  writeFileSync(join(state, 'opencode', 'service.json'),
    JSON.stringify({ id: 'svc', version: '2.6.7', url: `http://127.0.0.1:${port}`, pid: 1, password: PASSWORD }));

  assert.deepEqual(await main(['ses_one'], { XDG_STATE_HOME: state }), { status: 'unreachable', rows: null });
  // A body that is not a page is the same kind of answer: the read failed, and no page of none is invented for it.
  const route = { origin: 'http://127.0.0.1:1', authorization: 'Basic x' };
  // Streamed, as the transport answers, so the body reaches the parser and fails there.
  const notJson = async () => ({ ok: true, status: 200, body: new Response('{"data": not json').body });
  assert.deepEqual(await readPage(route, 'ses_one', {}, notJson), { status: 'unreachable', rows: null, cursor: undefined });
  // Four refusals, four shapes: none of them is any other.
  const statuses = ['no session id given', 'no such entry type', 'no service records itself where this command can read it', 'unreachable'];
  assert.equal(new Set(statuses).size, 4);
});

const BASE64 = Buffer.from(`opencode:${PASSWORD}`).toString('base64');
const HEADER = `Basic ${BASE64}`;
const carriesNothing = (output, where) => {
  for (const secret of [PASSWORD, BASE64, HEADER]) {
    assert.ok(!output.includes(secret), `${where} carried the credential`);
  }
};

test('nothing the probe writes carries the password or the header it becomes', async t => {
  const { env, state } = await stub(t);
  const written = [];
  const real = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const streams = { stdout: process.stdout.write, stderr: process.stderr.write };
  const restore = () => {
    Object.assign(console, real);
    process.stdout.write = streams.stdout;
    process.stderr.write = streams.stderr;
  };
  for (const name of Object.keys(real)) console[name] = (...args) => written.push(args.map(String).join(' '));
  // The console methods are not every way out. A direct stream write bypasses all five of them, and the reader is
  // where one would be added, so both writers are captured beside them.
  for (const name of Object.keys(streams)) {
    process[name].write = (chunk, ...rest) => {
      written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      const callback = rest.at(-1);
      if (typeof callback === 'function') callback();
      return true;
    };
  }
  t.after(restore);
  try {
    // Every path a run can take, so a write added anywhere in the call graph is captured, not only one on success.
    await main(['ses_one'], env);
    await main(['ses_one', 'user'], env);
    await main(['ses_unknown'], env);
    await main([], env);
    await main(['ses_one'], { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), 'aidrian-none-')) });
    serviceRoute(join(state, 'opencode', 'service.json'));
    await readPage({ origin: 'http://127.0.0.1:1', authorization: HEADER }, 'ses_one');
  } finally {
    restore();
  }
  carriesNothing(written.join('\n'), 'an in-process run');
});

test('the entry point writes no credential either, on the read it prints and on a failed one', async t => {
  const { env } = await stub(t);
  // The stub answers from this process, so the child must not be waited for synchronously: execFileSync would hold
  // this event loop and the request would reach nobody until the read gave up at its bound.
  const run = async (id) => {
    // The entry-point block never runs while a test imports the module, and it is exactly where a debug line gets
    // added, so only the script as its own process reads what that path writes to standard output and error. The spy
    // is preloaded into that process, which is what holds the import-time half here rather than in this file's import
    // order: a sibling launching while the probe loads is recorded in a process that loaded the spy first by flag.
    // process-proof: only the script as its own process writes the entry point's standard output and error.
    const { stdout, stderr } = await execFile(process.execPath, ['--import', SPY, PROBE.pathname, id],
      { env: { ...process.env, ...env }, encoding: 'utf8' });
    return { stdout, stderr, both: `${stdout}\n${stderr}` };
  };
  const read = await run('ses_one');
  assert.equal(JSON.parse(read.stdout).status, 200);
  carriesNothing(read.both, 'the entry point');
  // Both halves of the report: that the flag took effect, so dropping it fails here, and that the count is zero.
  assert.match(read.stderr, /^launch-spy: 0 launch\(es\)$/mu);
  const missing = await run('ses_unknown');
  assert.deepEqual(JSON.parse(missing.stdout), { status: 404, rows: null });
  carriesNothing(missing.both, 'the entry point on a 404');
  assert.match(missing.stderr, /^launch-spy: 0 launch\(es\)$/mu);
});

// The case's own timeout, well clear of the 60 ms bound it asserts: without it, a read whose bound was removed waits
// on the held response until something else closes the socket, so the guard answered in minutes instead of failing.
test('the read is bounded: a service that answers nothing is a failed read at its bound', { timeout: 5000 }, async t => {
  const held = [];
  const server = createServer((request, response) => {
    // Accepted and never answered: the one shape a refused connection cannot produce, and the only one that reaches
    // the bound. A stopped service is refused at once, which is why that case leaves the bound unexercised.
    held.push(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const response of held) response.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  const route = { origin: `http://127.0.0.1:${server.address().port}`, authorization: HEADER };
  const started = Date.now();
  assert.deepEqual(await readPage(route, 'ses_slow', { ms: 60 }), { status: 'unreachable', rows: null, cursor: undefined });
  assert.ok(Date.now() - started < 5000, 'the read waited past its bound');
  assert.equal(READ_MS, 10000);
});
