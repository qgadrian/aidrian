// Opt-in: on the installed OpenCode, archive a root and then delete it, delete a root a live child hangs under, and run
// one root whose setup finds the deletion stream unavailable, which must tell the model so.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { READS_FOLDER, recordIssueReads } from '../plugins/aidrian/lib/project-issue-text.mjs';
import { markFolder } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { startHost, stopHost } from './opencode-inflight-proof.mjs';
import { isolateProject, scriptedModel } from './opencode-mcp-proof.mjs';
import { checkParents } from './opencode-proof.mjs';

const end = 'hook-session-end.mjs';
const stop = 'hook-stop.mjs';
// How long the archive stage waits after the host published the archive, for a SessionEnd that must never come. The
// hook spawns within milliseconds of a delete, as the delete stage shows, so this is far past where one would appear.
const SETTLE_MS = 1000;

async function until(check, label) {
  for (let i = 0; i < 500; i++) {
    const value = check();
    if (value) return value;
    await delay(30);
  }
  throw new Error(`Timed out: ${label}`);
}

// The names and bytes of the recorded issue reads of the session `id`, read as a listing that must succeed: a folder
// that cannot be listed throws here instead of comparing equal to an empty one.
const readsOf = (env, id) => {
  const folder = path.join(markFolder(env), READS_FOLDER, id);
  return readdirSync(folder).map(name => [name, readFileSync(path.join(folder, name))]);
};

export function seedReads(env, root, other) {
  assert.notEqual(root, other);
  const reads = path.join(markFolder(env), READS_FOLDER);
  assert.ok(reads.startsWith(env.XDG_STATE_HOME + path.sep));
  for (const id of [root, other]) {
    assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
    assert.equal(recordIssueReads(id, [{ key: 'TEST-1', text: { title: 'Synthetic issue' } }], { env }), 1);
  }
  const contents = () => readsOf(env, other);
  const before = contents();
  assert.equal(before.length, 1);
  const target = path.join(reads, root);
  assert.equal(readdirSync(target).length, 1);
  return rows => {
    assert.deepEqual(rows.filter(row => [stop, end].includes(row.script))
      .map(row => [row.script, row.step, row.status]), [[stop, 'run', 0], [end, 'run', 0]]);
    assert.equal(existsSync(target), false);
    assert.deepEqual(contents(), before);
  };
}

// What an archived root must leave, for the stage that archives the root before deleting it: a verifier of the hook
// trace and of the host's read-back of the session. Archiving is not deletion, so the records of a session a person
// can still open must stay, and a reader must be able to tell the two apart.
//
// The trace says that no SessionEnd ran only once it proves the hooks ran in this setup at all: that is the root's own
// Stop row. Without it the trace cannot answer the question, so this refuses rather than read a missing SessionEnd row
// as proof that none came. `session` is the host's answer to a read of the archived session, and must be that session,
// marked archived; a read that failed, or one of another shape, is no evidence of a recoverable session either.
export function archiveKept(env, root) {
  const before = readsOf(env, root);
  assert.equal(before.length, 1);
  return (rows, session) => {
    assert.ok(Array.isArray(rows), 'the hook trace could not be read');
    assert.ok(rows.some(row => row.script === stop && row.step === 'run' && row.status === 0),
      'no Stop row ran: the trace cannot say whether SessionEnd ran, so a missing row proves nothing');
    assert.deepEqual(rows.filter(row => row.script === end), [], 'an archived root must run no SessionEnd');
    assert.deepEqual(readsOf(env, root), before, 'an archived root keeps its recorded issue reads');
    assert.ok(session !== null && typeof session === 'object' && !Array.isArray(session) && session.id === root,
      'the archived root must still read back, so archived is told from deleted');
    assert.ok(Number.isInteger(session.time?.archived) && session.time.archived > 0,
      'the read of an archived root must carry the time it was archived');
  };
}

// What a root's delete leaves of its children, for the stage that deletes a root a live child hangs under: the root's
// own `session.deleted` comes first, while the child still exists, and the child's follows, so no child of a deleted
// root outlives it. `page` is the host's listing of the root's children once the delete returned, and must be a
// complete answer that names none: an empty `data` with no cursor is a listing that could not answer, not a proof of
// no children, and `child` must be the host's refusal to read the child, `null` here, not a session.
export function deleteCascade(root, child) {
  assert.notEqual(root, child);
  return (events, { page, child: read }) => {
    assert.ok(Array.isArray(events), 'the event stream could not be read');
    assert.deepEqual(events.filter(([type]) => type === 'session.deleted').map(([, id]) => id), [root, child],
      'the root`s delete is published first, then its child`s');
    assert.ok(Array.isArray(page?.data) && page.data.length === 0, 'the children of the deleted root must list as none');
    assert.ok(page.cursor !== null && typeof page.cursor === 'object' && !Array.isArray(page.cursor),
      'a listing with no cursor could not answer: it is no proof of no children');
    assert.equal(read, null, 'the child of a deleted root must be gone too');
  };
}

async function exercise(host, dir, env) {
  let output = '';
  for (const pipe of [host.stdout, host.stderr]) pipe.on('data', chunk => { output += chunk; });
  const url = await until(() => output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/u)?.[0], 'private listener');
  const password = await until(() => output.match(/server password (\S+)\n/u)?.[1], 'private password');
  const auth = { 'content-type': 'application/json', 'x-opencode-directory': dir,
    authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') };
  // `read` asks for the body as the host's answer, and null for a session it refuses to read, which is how a deleted
  // session answers: 'data' for what the reply carries, 'all' for the whole envelope, cursor included, which a listing
  // needs to say whether it answered at all. Without it a reply's body is cancelled, as a prompt's must be.
  async function api(route, method, body, read = false) {
    const response = await fetch(`${url}/api/session${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000), body: JSON.stringify(body), headers: auth,
    });
    if (read) {
      assert.ok(response.ok || response.status === 404, `${method} ${route} failed: ${response.status}`);
      const text = await response.text();
      if (!response.ok) return null;
      const payload = JSON.parse(text);
      return read === 'all' ? payload : payload.data ?? null;
    }
    assert.ok(response.ok, `${method} failed: ${response.status}`);
    if (route === '') return (await response.json()).data;
    await response.body?.cancel();
  }
  const watcher = watch(url, auth);
  const root = await api('', 'POST', { title: 'Disposable root' });
  const other = await api('', 'POST', { title: 'Control root' });
  assert.ok(root.parentID == null && other.parentID == null);
  assert.match(root.id, /^ses_[a-zA-Z0-9]+$/u);
  const trace = () => existsSync(env.AIDRIAN_OPENCODE_TRACE)
    ? readFileSync(env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  await api(`/${root.id}/prompt`, 'POST', { text: 'Reply done.' });
  await until(() => trace().some(row => row.script === stop && row.status === 0), 'root Stop');
  const verify = seedReads(env, root.id, other.id);
  // Archive first: the records of a session a person can still open must survive, and the delete below then proves
  // that the same records go once it is gone, so the two are told apart in one run.
  const kept = archiveKept(env, root.id);
  await api(`/${root.id}`, 'PATCH', { archived: true });
  await watcher.until(['session.archived', root.id], 'the archive event');
  await delay(SETTLE_MS);
  kept(trace(), await api(`/${root.id}`, 'GET', undefined, 'data'));
  await api(`/${root.id}`, 'PATCH', { archived: false });
  await watcher.until(['session.unarchived', root.id], 'the unarchive event');
  assert.equal((await api(`/${root.id}`, 'GET', undefined, 'data'))?.time?.archived, undefined);
  await api(`/${root.id}`, 'DELETE');
  await until(() => trace().some(row => row.script === end), 'SessionEnd');
  verify(trace());
  await cascade(api, watcher);
}

// A root deleted while a child hangs under it: what the host publishes, in which order, and what is left of the child.
// The bridge meets the root's end while the child still exists, so this is the order its cleanup rests on.
async function cascade(api, watcher) {
  const root = await api('', 'POST', { title: 'Outlived root' });
  const child = await api('', 'POST', { parentID: root.id, title: 'Surviving child' });
  assert.equal(child.parentID, root.id);
  const listed = await api(`?parentID=${root.id}&limit=1`, 'GET', undefined, 'data');
  assert.deepEqual(listed?.map(session => session.id), [child.id], 'the child must list under the live root');
  const check = deleteCascade(root.id, child.id);
  const from = watcher.mark();
  await api(`/${root.id}`, 'DELETE');
  await watcher.until(['session.deleted', child.id], 'the child`s delete event');
  check(watcher.since(from), { page: await api(`?parentID=${root.id}&limit=1`, 'GET', undefined, 'all'),
    child: await api(`/${child.id}`, 'GET', undefined, 'data') });
}

// The host's event stream, as `[type, sessionID]` in the order it published them. The bridge reads `data.sessionID`,
// and so does this, so a host that moved the id would fail here as it would there.
function watch(url, headers) {
  const events = [];
  const stream = (async () => {
    const response = await fetch(`${url}/api/event`, { headers, redirect: 'error' });
    assert.ok(response.ok, `event stream failed: ${response.status}`);
    let buffered = '';
    for await (const chunk of response.body) {
      buffered += new TextDecoder().decode(chunk, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) {
        const data = line.match(/^data: (.*)$/u)?.[1];
        if (data === undefined) continue;
        const event = JSON.parse(data);
        if (typeof event?.type === 'string') events.push([event.type, event.data?.sessionID ?? null]);
      }
    }
  })();
  stream.catch(() => {});
  return {
    mark: () => events.length,
    since: from => events.slice(from),
    until: ([type, id], label) => until(() => events.some(([t, i]) => t === type && i === id), label),
  };
}

// The notice the bridge gives every later model request of a setup whose `session.deleted` stream failed (bridge.mjs listen).
const PROMPT = 'Reply done.';
export const STREAM_NOTICE = 'OpenCode’s session.deleted stream is unavailable. SessionEnd cleanup will not run for the rest of this setup.';

// What a setup whose deletion stream is unavailable leaves: its trace names the lost event as `unregistered`, and the
// session's model requests after it carry the notice in a system message, once, never in the Human's own text. `requests` are the
// chat requests the scripted model received, as { system, user } text lists.
export function streamLostNoticed(trace, requests) {
  assert.ok(Array.isArray(trace) && trace.some(row => row.step === 'unregistered' && row.status === 'session.deleted'),
    'the setup must trace its lost deletion stream');
  // The session's own requests, whose user text is the prompt itself; the title request the host adds quotes the prompt
  // inside its own words and is no step of the session.
  const steps = requests.filter(({ user }) => user.includes(PROMPT));
  assert.ok(steps.length > 0, 'no model request of the session came after the setup');
  // Counted across the request's whole system text, so one message that holds the notice twice fails as two would.
  const times = system => system.reduce((sum, text) => sum + text.split(STREAM_NOTICE).length - 1, 0);
  assert.ok(steps.every(({ system }) => times(system) === 1),
    'every model request of the session must carry the notice once, in a system message');
  assert.ok(requests.every(({ user }) => !user.some(text => text.includes(STREAM_NOTICE))), 'the notice went into the Human`s text');
}

// One standalone root on the real bridge, whose plugin context answers `event.subscribe` with a failure, as a host whose
// event stream is down would: the only part of the setup replaced, everything else the installed host's own.
async function streamLost(base) {
  const dir = mkdtempSync(path.join(base, 'aidrian-stream-lost-'));
  const requests = [];
  const model = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { messages = [] } = JSON.parse(text || '{}');
    const of = role => messages.filter(m => m.role === role).map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    if (req.url === '/v1/chat/completions') requests.push({ system: of('system'), user: of('user') });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish] of [[{ role: 'assistant', content: 'done' }, null], [{}, 'stop']]) {
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-test', model: 'probe', object: 'chat.completion.chunk', created: 1,
        choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const bridge = fileURLToPath(new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'stream-lost', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(path.join(dir, 'server.mjs'), `
      import { setup } from ${JSON.stringify(bridge)};
      const event = { subscribe: async () => { throw new Error('probe: no event stream'); } };
      export default { id: 'stream-lost', setup: (ctx) => setup(Object.create(ctx, { event: { value: event } })) };
    `);
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', models: { probe: { name: 'probe' } },
        options: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'dummy' } } } }));
    const env = { ...isolateProject(dir), HOME: dir, TMPDIR: dir, PATH: process.env.PATH,
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    await promisify(execFile)('opencode', ['run', '--standalone', '-m', 'localprobe/probe', PROMPT], { cwd: dir, env, timeout: 45000 });
    const trace = readFileSync(env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    streamLostNoticed(trace, requests);
  } finally {
    model.close();
    model.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-root-delete-'));
  const model = scriptedModel([], []);
  let prompted = false;
  model.on('request', req => { if (req.url === '/v1/chat/completions') prompted = true; });
  let host;
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const env = { ...isolateProject(dir), HOME: dir, TMPDIR: dir, PATH: process.env.PATH,
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'),
      AIDRIAN_NODE: process.execPath, AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
      plugins: [fileURLToPath(new URL('../plugins/aidrian/', import.meta.url))], model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', models: { probe: { name: 'probe' } },
        options: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'dummy' } } },
    }));
    console.log(`OpenCode ${cliVersion(execFileSync('opencode', ['--version'], { cwd: dir, env, encoding: 'utf8' }).trim())}`);
    host = await startHost(dir, env);
    await exercise(host, dir, env);
    assert.ok(prompted, 'Expected a scripted model request');
    console.log('Archiving a root ran no SessionEnd and kept its issue reads; its delete removed only its own.');
    console.log('A deleted root published its own end before its child’s, and left neither the child nor a listing of one.');
    await stopHost(host);
    host = undefined;
    await streamLost(base);
    console.log('A setup whose deletion stream was unavailable traced it and told every later model request, once.');
  } finally {
    try {
      await stopHost(host);
    } finally {
      model.close();
      model.closeAllConnections();
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
