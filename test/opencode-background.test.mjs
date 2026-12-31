// OpenCode's background handoff route (lib/hosts/opencode-background.mjs) and the five session calls it makes through
// the service transport (lib/hosts/opencode-service.mjs serviceCall). No test reaches a real OpenCode: the calls go to a
// stub service on loopback, and the adapter's `run` is a stand-in that answers as the service's command line does.
// test/handoff-continue-background.test.mjs drives the gate through this host's start.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { serviceCall } from '../plugins/aidrian/lib/hosts/opencode-service.mjs';
import { grantKey } from '../plugins/aidrian/lib/hosts/opencode-grants.mjs';
import { GRANT_ENV, GRANT_FOLDER_ENV, grantFolder, issueGrant } from '../plugins/aidrian/lib/write-grant.mjs';
import { serviceCallSync, sessionEnded, startBackground, startFolder, stopBackground } from '../plugins/aidrian/lib/hosts/opencode-background.mjs';

const execFile = promisify(execFileCallback);
const SERVICE = fileURLToPath(new URL('../plugins/aidrian/lib/hosts/opencode-service.mjs', import.meta.url));
const PASSWORD = 'service-password-not-a-real-one';
const BASE64 = Buffer.from(`opencode:${PASSWORD}`).toString('base64');
const HEADER = `Basic ${BASE64}`;
const OWN = 'ses_handingoff01';
// The folder the service records the handing-off session in, and another the gate judged: both real, since the start
// refuses a folder that is not there.
const FOLDERS = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-background-folders-')));
after(() => rmSync(FOLDERS, { recursive: true, force: true }));
const FOLDER = path.join(FOLDERS, 'project');
const JUDGED = path.join(FOLDERS, 'judged');
mkdirSync(FOLDER);
mkdirSync(JUDGED);

// A stub service of the five session routes, as 2.7.0's /openapi.json gives them: 401 without the header, a create that
// returns a session it already holds unchanged, and a prompt that returns a message it already holds unchanged. Each
// request is recorded with its body. The session `ses_gone` is one it does not hold.
async function stub(t) {
  const asked = [];
  const sessions = new Map([[OWN, { id: OWN, projectID: 'p', title: 'the Human\'s own title', agent: 'build',
    model: { id: 'claude-x', providerID: 'anthropic' }, time: { created: 1, updated: 2, busy: 5, idle: 9 }, location: { directory: FOLDER } }]]);
  const messages = new Map();
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; });
    request.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      asked.push({ method: request.method, url: request.url, authorization: request.headers.authorization ?? null, body });
      const send = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (request.headers.authorization !== HEADER) return send(401, { _tag: 'UnauthorizedError' });
      const [, , , id, action] = request.url.split('/');
      if (request.method === 'GET' && id === 'active') return send(200, { data: { ses_running01: { type: 'running' } } });
      if (request.method === 'POST' && id === undefined) {
        if (!sessions.has(body.id)) sessions.set(body.id, { id: body.id, projectID: 'p', title: body.title, time: { created: 3, updated: 3 }, location: body.location });
        return send(200, { data: sessions.get(body.id) });
      }
      if (!sessions.has(id)) return send(404, { _tag: 'SessionNotFoundError' });
      if (request.method === 'GET') return send(200, { data: sessions.get(id) });
      if (action === 'prompt') {
        if (!messages.has(body.id)) messages.set(body.id, { id: body.id, sessionID: id, time: { created: 4 }, type: 'user', payload: { text: body.text }, delivery: 'steer' });
        return send(200, { data: messages.get(body.id) });
      }
      if (action === 'interrupt') return send(200, { interrupted: false });
      return send(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const state = mkdtempSync(path.join(tmpdir(), 'aidrian-background-state-'));
  mkdirSync(path.join(state, 'opencode'));
  writeFileSync(path.join(state, 'opencode', 'service.json'),
    JSON.stringify({ id: 'svc', version: '2.7.0', url: `http://127.0.0.1:${server.address().port}`, pid: 1, password: PASSWORD }));
  const folder = grantFolder(path.join(state, 'aidrian'));
  // A grant as the gate issues one for the write `op` with `request`, under the key opencode-grants.mjs names.
  const grant = (op, request) => ({ token: issueGrant({ ...grantKey(op, request), folder }), folder });
  // The call as the background route makes it: a write with a fresh grant of its own, a read with none.
  const granted = (op, request, options = {}) => serviceCall(op, request, { env: { XDG_STATE_HOME: state }, ...options, ...(grantKey(op, request) ? { grant: grant(op, request) } : {}) });
  return { asked, sessions, messages, port: server.address().port, env: { XDG_STATE_HOME: state }, folder, grant, granted };
}

test('each session call sends its own route, method and checked body, and keeps only the fields it names', async (t) => {
  const service = await stub(t);
  const { env, granted } = service;
  const own = await serviceCall('session', { session: OWN }, { env });
  assert.deepEqual(own, { ok: true, id: OWN, directory: FOLDER, agent: 'build', model: { id: 'claude-x', providerID: 'anthropic' }, busy: 5, idle: 9 },
    'no title, project or other field of the session leaves the call');
  assert.deepEqual(await serviceCall('active', {}, { env }), { ok: true, ids: ['ses_running01'] });
  const ask = { id: 'ses_aidriannew0001', directory: FOLDER, title: 'widget · 1', agent: 'build', model: { id: 'claude-x', providerID: 'anthropic' } };
  assert.deepEqual(await granted('create', ask), { ok: true, id: ask.id, directory: FOLDER, busy: null }, 'created idle: its agent never ran');
  const text = 'Handoff continuation: the first message';
  assert.deepEqual(await granted('prompt', { session: ask.id, message: 'msg_aidriannew0001', text }), { ok: true, id: 'msg_aidriannew0001', session: ask.id },
    'the prompt text is not echoed back');
  assert.deepEqual(await granted('interrupt', { session: ask.id }), { ok: true, interrupted: false });
  assert.deepEqual(service.asked.map(({ method, url, body }) => ({ method, url, body })), [
    { method: 'GET', url: `/api/session/${OWN}`, body: null },
    { method: 'GET', url: '/api/session/active', body: null },
    { method: 'POST', url: '/api/session', body: { id: ask.id, title: 'widget · 1', location: { directory: FOLDER }, agent: 'build', model: { id: 'claude-x', providerID: 'anthropic' } } },
    { method: 'POST', url: `/api/session/${ask.id}/prompt`, body: { id: 'msg_aidriannew0001', text } },
    { method: 'POST', url: `/api/session/${ask.id}/interrupt`, body: null },
  ]);
  assert.ok(service.asked.every((call) => call.authorization === HEADER), 'every call carries the header');
});

test('a first message the service answers for another session or message is out of shape, not a start', async (t) => {
  const { granted } = await stub(t);
  for (const id of ['ses_aidrianmine01', 'ses_aidrianother1']) assert.equal((await granted('create', { id, directory: FOLDER, title: 'widget · 1' })).ok, true);
  // The service holds the message id under the other session already, and returns that message unchanged.
  assert.equal((await granted('prompt', { session: 'ses_aidrianother1', message: 'msg_aidrianshared1', text: 'go' })).ok, true);
  assert.deepEqual(await granted('prompt', { session: 'ses_aidrianmine01', message: 'msg_aidrianshared1', text: 'go' }), { ok: false, reason: 'malformed', sent: true });
});

test('a request out of shape is refused before the service record is read or anything is sent', async (t) => {
  const service = await stub(t);
  const { env } = service;
  const refusals = [
    ['session', { session: '../other' }], ['session', { session: 'abc' }], ['session', {}], ['active', null],
    // Not strings: a regular expression would read the array as its element, and an absent field as "undefined".
    ['session', { session: ['ses_handingoff01'] }],
    ['create', { id: 'ses_aidriannew0001', directory: FOLDER, title: 'widget · 1', agent: ['build'] }],
    ['create', { id: 'ses_aidriannew0001', directory: 'relative/folder', title: 'widget · 1' }],
    ['create', { id: 'ses_aidriannew0001', directory: `${FOLDER}\nx`, title: 'widget · 1' }],
    ['create', { id: 'ses_aidriannew0001', directory: FOLDER, title: 'a\ntitle' }],
    ['create', { id: 'ses_aidriannew0001', directory: FOLDER, title: 'widget · 1', model: { id: 'x' } }],
    ['prompt', { session: 'ses_aidriannew0001', message: 'not-a-message', text: 'x' }],
    ['prompt', { session: 'ses_aidriannew0001', message: 'msg_x1', text: '' }],
    ['prompt', { session: 'ses_aidriannew0001', message: 'msg_x1', text: 'x'.repeat(64 * 1024 + 1) }],
    ['delete', { session: OWN }], ['toString', {}],
  ];
  for (const [op, request] of refusals) {
    assert.deepEqual(await serviceCall(op, request, { env }), { ok: false, reason: 'invalid', sent: false }, `${op} ${JSON.stringify(request)}`);
  }
  assert.deepEqual(service.asked, [], 'nothing reached the service');
  // Each failure says which: no record, a refusal by status, a session the service does not hold.
  assert.deepEqual(await serviceCall('session', { session: OWN }, { env: { XDG_STATE_HOME: path.join(env.XDG_STATE_HOME, 'none') } }), { ok: false, reason: 'absent', sent: false });
  assert.deepEqual(await serviceCall('session', { session: 'ses_gone01' }, { env }), { ok: false, reason: 'not-found', sent: false });
  const wrong = path.join(env.XDG_STATE_HOME, 'wrong');
  mkdirSync(path.join(wrong, 'opencode'), { recursive: true });
  writeFileSync(path.join(wrong, 'opencode', 'service.json'), JSON.stringify({ url: `http://127.0.0.1:${service.port}`, password: 'wrong' }));
  assert.deepEqual(await serviceCall('session', { session: OWN }, { env: { XDG_STATE_HOME: wrong } }), { ok: false, reason: 'unauthorized', sent: false });
});

test('the command line answers on standard output and no output or argument of it carries the credential', { timeout: 20000 }, async (t) => {
  const service = await stub(t);
  const ask = { id: 'ses_aidriannew0002', directory: FOLDER, title: 'widget · 2' };
  const args = [SERVICE, 'create', JSON.stringify(ask)];
  const { token, folder } = service.grant('create', ask);
  // process-proof: the route runs this file as a command of its own, so only a process shows what its streams carry.
  const { stdout, stderr } = await execFile(process.execPath, args,
    { env: { ...process.env, XDG_STATE_HOME: service.env.XDG_STATE_HOME, NODE_DEBUG: 'http,https,net,tls', [GRANT_ENV]: token, [GRANT_FOLDER_ENV]: folder }, encoding: 'utf8', timeout: 15000 });
  assert.deepEqual(JSON.parse(stdout.trim()), { ok: true, id: 'ses_aidriannew0002', directory: FOLDER, busy: null });
  // The control: the header reached the service, and the debug logger was on in that process.
  assert.equal(service.asked.at(-1).authorization, HEADER);
  assert.match(stderr, /^HTTP \d+:/mu);
  for (const secret of [PASSWORD, BASE64, HEADER, token]) {
    assert.ok(![stdout, stderr, ...args].some((each) => each.includes(secret)), 'an output or argument carried the credential');
  }
});

// A stand-in for the adapter's `run` that answers as the service's command line does, recording each call it was
// asked for. `answers[op]` is a reply, or a function of the request and the calls so far that returns one.
function serviceRun(answers = {}) {
  const calls = [];
  const working = {
    session: ({ session }) => ({ ok: true, id: session, directory: FOLDER, agent: 'build', busy: null, idle: null }),
    active: () => ({ ok: true, ids: ['ses_running01'] }),
    create: ({ id, directory }) => ({ ok: true, id, directory }),
    prompt: ({ session, message }) => ({ ok: true, id: message, session }),
    interrupt: () => ({ ok: true, interrupted: true }),
  };
  const run = (command, args, options) => {
    const [file, op, json] = args;
    const request = JSON.parse(json);
    calls.push({ command, file, op, request, options });
    const answer = op in answers ? answers[op] : working[op];
    const reply = typeof answer === 'function' ? answer(request, calls) : answer;
    return { status: 0, stdout: `${JSON.stringify(reply)}\n`, stderr: '' };
  };
  return { run, calls };
}

const PROMPT = 'Handoff continuation: this session continues the work of the handoff brief, sha256 0123';
// The gate's `authorize` as a stand-in: it records each grant asked for, and answers a token and a folder.
function authorizer() {
  const asked = [];
  const authorize = (message, session) => { asked.push({ session, message }); return { token: 'a'.repeat(64), folder: '/grants' }; };
  return { authorize, asked };
}
const startWith = (run, extra = {}) => {
  const held = [];
  const grants = authorizer();
  const answer = startBackground({ session: OWN, slug: 'widget', chain: 1, env: {}, prompt: PROMPT, hold: (ask) => { held.push(ask); return true; }, identify: () => true, attempt: () => CLAIM, run, authorize: grants.authorize, start: OWN_FOLDER, ...extra });
  return { answer, held, grants: grants.asked };
};
// startFolder's answer for the handing-off session, as the gate passes it on as `start`.
const OWN_FOLDER = { cwd: FOLDER, own: { agent: 'build' } };
// The id of the claim the gate's hold took for an attempt, as startHeld's `attempt()` answers it.
const CLAIM = '0123456789abcdef0123456789abcdef';

test('the start creates the session idle in the folder the gate judged, after the hold, and only then sends the brief', () => {
  const { run, calls } = serviceRun();
  assert.deepEqual(startFolder({ session: OWN, env: {}, run }), OWN_FOLDER, 'the folder and agent the service records');
  calls.length = 0;
  const { answer, held } = startWith(run);
  assert.deepEqual(calls.map((call) => call.op), ['active', 'create', 'prompt']);
  assert.ok(calls.every((call) => call.command === process.execPath && call.file === SERVICE), 'the service\'s own command line, by node');
  assert.deepEqual(held, [{ cwd: FOLDER, known: ['ses_running01'] }], 'held before the create, with the sessions the service runs now');
  const [, create, prompt] = calls;
  assert.match(create.request.id, /^ses_aidrian[0-9a-f]{24}$/u);
  assert.deepEqual(create.request, { id: create.request.id, directory: FOLDER, title: 'widget · 1', agent: 'build' });
  assert.deepEqual(prompt.request, { session: create.request.id, message: prompt.request.message, text: PROMPT }, 'the gate\'s first message, as it wrote it');
  assert.deepEqual(answer, { id: create.request.id, session: create.request.id, name: 'widget · 1', cwd: FOLDER });
  // The ids are the start's own: the same session and first message name the same ones, and another names others.
  const again = serviceRun();
  startWith(again.run);
  assert.deepEqual(again.calls.slice(1).map((call) => call.request), [create.request, prompt.request]);
  const other = serviceRun();
  startWith(other.run, { prompt: `${PROMPT}4` });
  assert.notEqual(other.calls[1].request.id, create.request.id);
  // Another attempt, under the new claim the gate's hold took for it, names new ones for both.
  const later = serviceRun();
  startWith(later.run, { attempt: () => 'f'.repeat(32) });
  assert.notEqual(later.calls[1].request.id, create.request.id);
  assert.notEqual(later.calls[2].request.message, prompt.request.message);
});

test('a create the service answers with a session whose agent already ran starts nothing and sends no message', () => {
  const { run, calls } = serviceRun({ create: ({ id, directory }) => ({ ok: true, id, directory, busy: 5 }) });
  const { answer } = startWith(run);
  assert.equal(answer.uncertain, false);
  assert.match(answer.problem, /already holds a session under the id ses_aidrian[0-9a-f]{24} whose agent already ran, so none was started/u);
  assert.ok(!calls.some((call) => call.op === 'prompt'));
  // A session just created, which never ran, is started.
  assert.ok(startWith(serviceRun({ create: ({ id, directory }) => ({ ok: true, id, directory, busy: null }) }).run).answer.id);
});

test('with no folder the gate judged, the start makes no call at all', () => {
  const { run, calls } = serviceRun();
  const { answer, held } = startWith(run, { start: undefined });
  assert.match(answer.problem, /the gate passed no folder its push preflight judged/u);
  assert.deepEqual(held, []);
  assert.deepEqual(calls, [], 'no folder read, no create');
});

test('the start goes where the gate\'s judged folder says, and a hold that refuses starts nothing', () => {
  const { run, calls } = serviceRun();
  const { answer } = startWith(run, { start: { cwd: JUDGED, own: {} } });
  assert.deepEqual(calls.map((call) => call.op), ['active', 'create', 'prompt'], 'the folder is not read again');
  assert.equal(calls[1].request.directory, JUDGED);
  assert.equal(answer.cwd, JUDGED);
  // The service creates a session in a folder that is not there, so a folder that is not there starts nothing.
  const missing = serviceRun();
  const gone = startWith(missing.run, { start: { cwd: path.join(FOLDERS, 'gone'), own: {} } });
  assert.match(gone.answer.problem, /is not a folder on this machine/u);
  assert.deepEqual(gone.held, []);
  assert.deepEqual(missing.calls, []);
  const refused = serviceRun();
  const none = startBackground({ session: OWN, slug: 'widget', chain: 1, env: {}, prompt: PROMPT, hold: () => false, run: refused.run, start: OWN_FOLDER });
  assert.match(none.problem, /pending mark/u);
  assert.deepEqual(refused.calls.map((call) => call.op), ['active'], 'no create without the hold');
});

test('a write whose answer leaves it open is sent once more under the same ids, and only a lost first message is uncertain', () => {
  // A create that gave no answer, then created: one session, by one id.
  const create = serviceRun({ create: (request, calls) => (calls.filter((call) => call.op === 'create').length === 1 ? { ok: false, reason: 'no-answer', sent: true } : { ok: true, id: request.id, directory: request.directory }) });
  assert.ok(startWith(create.run).answer.id);
  const creates = create.calls.filter((call) => call.op === 'create');
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[0].request, creates[1].request);
  // A create that failed twice made no session that runs: no message reached one, so nothing started.
  const failed = serviceRun({ create: { ok: false, reason: 'unreachable', sent: true } });
  assert.deepEqual(startWith(failed.run).answer, { problem: 'the service did not create the new session (unreachable)', uncertain: false });
  assert.ok(!failed.calls.some((call) => call.op === 'prompt'));
  // A first message lost twice may have reached the session: the start is uncertain, and both tries named one message.
  const lost = serviceRun({ prompt: { ok: false, reason: 'no-answer', sent: true } });
  assert.deepEqual(startWith(lost.run).answer, { problem: 'the service did not take the new session\'s first message (no-answer)', uncertain: true });
  const prompts = lost.calls.filter((call) => call.op === 'prompt');
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[0].request, prompts[1].request);
  // A 500 or an answer too large may follow a message the service took: sent once more, and still uncertain.
  for (const reason of ['refused', 'too-large']) {
    const taken = serviceRun({ prompt: { ok: false, reason, sent: true } });
    assert.equal(startWith(taken.run).answer.uncertain, true, reason);
    assert.equal(taken.calls.filter((call) => call.op === 'prompt').length, 2, reason);
  }
  // A first message the service surely did not take, as a 404 says, is not sent again, and started nothing.
  const missing = serviceRun({ prompt: { ok: false, reason: 'not-found', sent: false } });
  assert.equal(startWith(missing.run).answer.uncertain, false);
  assert.equal(missing.calls.filter((call) => call.op === 'prompt').length, 1);
  // A first try that may have reached the service keeps its doubt when the second surely sent nothing, here for want of a
  // grant, so the start stays uncertain.
  const mixed = serviceRun({ prompt: { ok: false, reason: 'no-answer', sent: true } });
  let grants = 0;
  const once = (message, session) => (message.startsWith('prompt:') && (grants += 1) > 1 ? null : { token: 'a'.repeat(64), folder: `/grants/${session}` });
  const doubt = startWith(mixed.run, { authorize: once }).answer;
  assert.deepEqual(doubt, { problem: 'the service did not take the new session\'s first message (ungranted)', uncertain: true });
  assert.equal(mixed.calls.filter((call) => call.op === 'prompt').length, 1, 'the second try ran nothing');
});

test('a slug at the gate\'s full length is cut in the session\'s name alone, so the start still runs', () => {
  const slug = `a${'b'.repeat(99)}`;
  const { run, calls } = serviceRun();
  const { answer } = startWith(run, { slug, chain: 12 });
  const title = calls.find((call) => call.op === 'create')?.request.title;
  assert.equal(title, `${slug.slice(0, 95)} · 12`);
  assert.equal(title.length, 100);
  assert.equal(answer.name, title);
  assert.ok(answer.id, JSON.stringify(answer));
});

test('a session the service already holds under the start\'s id in another folder is refused, never sent the brief', () => {
  const { run, calls } = serviceRun({ create: ({ id }) => ({ ok: true, id, directory: '/elsewhere' }) });
  const { answer } = startWith(run);
  assert.equal(answer.uncertain, false);
  assert.match(answer.problem, /already holds a session under the id ses_aidrian[0-9a-f]{24} in another folder/u);
  assert.ok(!calls.some((call) => call.op === 'prompt'));
});

test('a service the start cannot reach names no folder, and an answer the command line did not give is none', () => {
  const { run, calls } = serviceRun({ session: { ok: false, reason: 'absent', sent: false } });
  assert.deepEqual(startFolder({ session: OWN, env: {}, run }), { problem: 'the service did not answer which folder it records this session in (absent)' }, 'which read failed');
  const relative = serviceRun({ session: { ok: true, id: OWN, directory: 'relative/folder', busy: null, idle: null } });
  assert.deepEqual(startFolder({ session: OWN, env: {}, run: relative.run }), { problem: 'the service records no absolute folder of plain text for this session' }, 'an answer with no usable folder says so');
  assert.deepEqual(calls.map((call) => call.op), ['session']);
  // A command line that printed nothing it can read is no answer, and may have sent its request.
  assert.deepEqual(serviceCallSync('active', {}, { env: {}, run: () => ({ status: null, stdout: '', error: { code: 'ETIMEDOUT' } }) }), { ok: false, reason: 'no-answer', sent: true });
});

test('the started session ends when the service no longer runs it after it ran, and the stop interrupts it', () => {
  const ended = (session, active = { ok: true, ids: [] }) => sessionEnded({ id: 'ses_started01', session: 'ses_started01', env: {}, run: serviceRun({ session, active }).run });
  assert.equal(ended({ ok: true, id: 'ses_started01', directory: FOLDER, busy: 5, idle: 9 }), true);
  assert.equal(ended({ ok: true, id: 'ses_started01', directory: FOLDER, busy: 5, idle: 9 }, { ok: true, ids: ['ses_started01'] }), false, 'it runs now');
  assert.equal(ended({ ok: true, id: 'ses_started01', directory: FOLDER, busy: 9, idle: 5 }), false, 'it started again after its last stop');
  assert.equal(ended({ ok: true, id: 'ses_started01', directory: FOLDER, busy: null, idle: null }), false, 'its agent never ran yet');
  assert.equal(ended({ ok: false, reason: 'not-found', sent: true }), true, 'the service holds it no more');
  assert.equal(ended({ ok: false, reason: 'unreachable', sent: true }), null);
  assert.equal(ended({ ok: true, id: 'ses_started01', directory: FOLDER, busy: 5, idle: 9 }, { ok: false, reason: 'unreachable', sent: true }), null);
  const stop = serviceRun();
  const grants = authorizer();
  assert.equal(stopBackground({ id: 'ses_started01', env: {}, run: stop.run, authorize: grants.authorize }), true);
  assert.deepEqual(stop.calls.map(({ op, request }) => ({ op, request })), [{ op: 'interrupt', request: { session: 'ses_started01' } }]);
  assert.deepEqual(grants.asked, [{ session: 'ses_started01', message: 'interrupt' }], 'the stop\'s grant names the started session');
  assert.equal(stopBackground({ id: 'not an id', env: {}, run: () => assert.fail('no call for an id out of shape') }), false);
});

test('each write asks the gate for a grant of its own and carries it in the environment alone; with none, no write runs', () => {
  const { run, calls } = serviceRun();
  const { answer, grants } = startWith(run);
  assert.ok(answer.id);
  const [, create, prompt] = calls;
  assert.deepEqual(grants, [{ session: create.request.id, message: 'create' }, { session: create.request.id, message: `prompt:${prompt.request.message}` }],
    'one grant a write, for the session it creates and the key the service module checks');
  for (const write of [create, prompt]) {
    assert.equal(write.options.env[GRANT_ENV], 'a'.repeat(64));
    assert.equal(write.options.env[GRANT_FOLDER_ENV], '/grants');
  }
  assert.equal(calls[0].options.env[GRANT_ENV], undefined, `${calls[0].op} carries no grant`);
  // A gate that gives no grant: the read runs, and no write does.
  const none = serviceRun();
  const refused = startBackground({ session: OWN, slug: 'widget', chain: 1, env: {}, prompt: PROMPT, hold: () => true, attempt: () => CLAIM, run: none.run, authorize: () => null, start: OWN_FOLDER });
  assert.deepEqual(refused, { problem: 'the service did not create the new session (ungranted)', uncertain: false });
  assert.deepEqual(none.calls.map((call) => call.op), ['active']);
  const unauthorized = serviceRun();
  assert.equal(stopBackground({ id: 'ses_started01', env: {}, run: unauthorized.run }), false);
  assert.deepEqual(unauthorized.calls, []);
});

test('a grant for one write makes no other, and is used up by the first', async (t) => {
  const { asked, grant, env } = await stub(t);
  const create = { id: 'ses_aidriannew0003', directory: FOLDER, title: 'widget · 3' };
  const prompt = { session: create.id, message: 'msg_aidriannew0003', text: 'go' };
  const ungranted = { ok: false, reason: 'ungranted', sent: false };
  assert.deepEqual(await serviceCall('prompt', prompt, { env, grant: grant('create', create) }), ungranted, 'a create\'s grant sends no message');
  assert.deepEqual(await serviceCall('interrupt', { session: create.id }, { env, grant: grant('prompt', prompt) }), ungranted, 'a prompt\'s grant stops nothing');
  assert.deepEqual(await serviceCall('create', { ...create, id: 'ses_aidrianother1' }, { env, grant: grant('create', create) }), ungranted, 'another session');
  assert.deepEqual(await serviceCall('compact', { session: create.id, message: prompt.message }, { env, grant: grant('prompt', prompt) }), ungranted, 'a prompt\'s grant compacts nothing');
  assert.deepEqual(asked, [], 'nothing reached the service');
  const once = grant('create', create);
  assert.equal((await serviceCall('create', create, { env, grant: once })).ok, true);
  assert.deepEqual(await serviceCall('create', create, { env, grant: once }), ungranted, 'used up');
});
