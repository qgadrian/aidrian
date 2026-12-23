// What the host does with a packaged child whose work belongs in a linked worktree: where a child created with an
// explicit linked directory actually runs, whether a native session move relocates it, and which checkout the same
// child reads on a follow-up correction. The probe records the answers; the guide states them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { startHost, stopHost } from './opencode-inflight-proof.mjs';
import { checkParents } from './opencode-proof.mjs';
import { failedStage, stage } from './opencode-proof-stage.mjs';

const agent = 'aidrian-explorer';
const profile = { coordinatorProfile: 'fixture', aidrianModels: { [agent]: { model: 'localprobe/probe' } } };
const model = { providerID: 'localprobe', id: 'probe', variant: 'default' };
const follow = 'Read the marker of this checkout';

// The fixture server plugin, stringified into both checkouts: it records every tool call with the session's own
// location, moves the child once, and runs the real correction check on the follow-up.
function fixture(ctx, plugin, { events, child, linked }) {
  const { appendFileSync: write, readFileSync: read } = require('node:fs');
  const log = row => write(events, `${JSON.stringify(row)}\n`);
  return ctx.tool.hook('execute.before', async event => {
    const { sessionID, tool, input, agent: role } = event;
    const session = await ctx.session.get({ sessionID });
    log({ tool, input, role, sessionID, at: session.location, context: ctx.location.directory, version: ctx.app.version });
    if (tool === 'read' && !session.parentID) {
      const id = JSON.parse(read(child, 'utf8')).id;
      const moved = await ctx.session.move({ sessionID: id, directory: linked }).then(
        value => ({ value: value ?? null }), error => ({ error: String(error?.message ?? error) }));
      const after = await ctx.session.get({ sessionID: id });
      log({ move: moved, keys: Object.keys(ctx.session).sort(), after: after.location });
      return;
    }
    if (tool !== 'subagent' || session.parentID) return;
    const { applyChoices } = await import(`${plugin}/opencode/orchestration.mjs`);
    const { readCatalog: catalog } = await import(`${plugin}/opencode/agents.mjs`);
    const { linkedCheckout } = await import(`${plugin}/lib/linked-checkout.mjs`);
    const author = await ctx.session.get({ sessionID: input.sessionID });
    const checks = [];
    const check = (from, to) => {
      const valid = linkedCheckout(from, to);
      checks.push({ from, to, valid });
      return valid;
    };
    try {
      await applyChoices(ctx, { tool, agent: role, input, sessionID }, catalog(), check);
      log({ resume: author.location, checks, accepted: true });
    } catch (error) {
      log({ resume: author.location, checks, refused: String(error?.message ?? error) });
    }
  });
}

// One scripted reply a request: the root reads a file, then corrects the same child; the child reads its own marker.
function scriptedModel(base, port) {
  const requests = path.join(base, 'requests');
  let read = false;
  let corrected = false;
  return createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const user = JSON.stringify(body.messages.findLast(message => message.role === 'user')?.content ?? '');
    const answers = body.messages.filter(message => message.role === 'tool');
    const child = user.includes(follow);
    let call = null;
    if (child) call = answers.length ? null : ['read', { path: 'marker.txt' }];
    else if (!read) [read, call] = [true, ['read', { path: 'start.txt' }]];
    else if (!corrected && existsSync(path.join(base, 'child'))) {
      corrected = true;
      const { id } = JSON.parse(readFileSync(path.join(base, 'child'), 'utf8'));
      call = ['subagent', { agent, sessionID: id, description: 'Check the marker', prompt: follow }];
    }
    appendFileSync(requests, `${JSON.stringify({ user, answers: answers.map(a => a.content), call })}\n`);
    const delta = call
      ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${randomUUID()}`, type: 'function',
        function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }
      : { role: 'assistant', content: 'done' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [chunk, reason] of [[delta, null], [{}, call ? 'tool_calls' : 'stop']]) {
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-probe', model: body.model, object: 'chat.completion.chunk',
        created: 1, choices: [{ index: 0, delta: chunk, finish_reason: reason }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  }).listen(port, '127.0.0.1');
}

function prepare(base, port) {
  const main = path.join(base, 'main');
  const linked = path.join(base, 'linked');
  const marker = randomUUID();
  const env = { PATH: process.env.PATH, HOME: base, TMPDIR: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    XDG_CONFIG_HOME: path.join(base, 'config'), XDG_CACHE_HOME: path.join(base, 'cache'),
    XDG_DATA_HOME: path.join(base, 'data'), XDG_STATE_HOME: path.join(base, 'state'),
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  mkdirSync(main);
  const git = (...args) => execFileSync('git', args, { cwd: main, env, timeout: 45000, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  git('worktree', 'add', '-q', '-b', 'probe', linked);
  const plugin = path.resolve(import.meta.dirname, '..', 'plugins', 'aidrian');
  const catalog = readCatalog();
  const options = { events: path.join(base, 'events'), child: path.join(base, 'child'), linked };
  writeFileSync(path.join(main, 'start.txt'), 'start\n');
  for (const dir of [main, linked]) {
    writeFileSync(path.join(dir, 'marker.txt'), `${dir === main ? 'main' : 'linked'} ${marker}\n`);
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'probe', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(path.join(dir, 'server.mjs'), [
      "import { createRequire } from 'node:module';",
      'const require = createRequire(import.meta.url);',
      `export default { id: 'linked-child-probe', setup: ctx => (${fixture})`,
      `(ctx, ${JSON.stringify(plugin)}, ${JSON.stringify(options)}) };`,
    ].join('\n'));
    writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe',
      default_agent: 'aidrian-coordinator',
      agents: { 'aidrian-coordinator': { mode: 'primary', system: 'Probe coordinator' }, [agent]: catalog[agent] },
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
  }
  return { main, linked, marker, env, ...options };
}

// What the recorded rows say about the two questions the trial asks.
export function observations(rows, { main, linked, marker }) {
  const where = location => location?.directory === linked ? 'linked' : location?.directory === main ? 'main' : 'other';
  const moved = rows.find(row => row.move);
  const resume = rows.find(row => row.resume);
  const reads = rows.filter(row => row.tool === 'read' && row.input?.path === 'marker.txt');
  return {
    version: rows.find(row => row.version)?.version ?? 'unknown',
    created: where(rows.find(row => row.created)?.created),
    move: moved ? moved.move.error ?? 'accepted' : 'none',
    relocated: moved ? where(moved.after) : 'other',
    correction: resume ? where(resume.resume) : 'other',
    verdict: resume?.accepted ? 'accepted' : resume?.refused ?? 'none',
    followUp: reads.length === 1 ? where(reads[0].at) : 'other',
    marker: marker && rows.some(row => row.answer?.includes(`linked ${marker}`)) ? 'linked' : 'main',
  };
}

export function report(seen) {
  return [`OpenCode ${seen.version}: created in the ${seen.created} checkout`, `session move ${seen.move}`,
    `child then in the ${seen.relocated} checkout`, `correction saw the ${seen.correction} checkout`,
    `the check ${seen.verdict === 'accepted' ? 'accepted' : 'refused'} it`,
    `the follow-up ran in the ${seen.followUp} checkout and read the ${seen.marker} marker`].join('; ');
}

// Both answers the guide states, so a host that changes either one fails the probe rather than the reader.
export function check(seen) {
  assert.equal(seen.created, 'main', 'creation no longer ignores an explicit linked directory');
  assert.deepEqual([seen.move, seen.relocated], ['accepted', 'linked'], 'a session move no longer relocates an idle child');
  assert.deepEqual([seen.correction, seen.verdict], ['linked', 'accepted'], 'the correction no longer reaches the relocated child');
  assert.deepEqual([seen.followUp, seen.marker], ['linked', 'linked'], 'the follow-up turn no longer runs in the linked checkout');
}

async function until(fn, tries = 240) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const value = fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error('probe timeout');
}

async function run() {
  const parent = realpathSync(tmpdir());
  checkParents(parent);
  const base = mkdtempSync(path.join(parent, 'aidrian-linked-child-'));
  const server = scriptedModel(base, 0);
  let host;
  try {
    await once(server, 'listening');
    const project = stage('fixture', () => prepare(base, server.address().port));
    host = await stage('host', () => startHost(project.main, project.env));
    let out = '';
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => (out += chunk));
    const url = await stage('host', () => until(() => out.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0]));
    const password = await stage('host', () => until(() => out.match(/server password (\S+)\n/u)?.[1]));
    const post = async (directory, route, body) => {
      const response = await fetch(`${url}/api/session${route}`, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: { 'content-type': 'application/json', 'x-opencode-directory': directory,
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
        body: JSON.stringify(body) });
      const text = await response.text();
      if (!response.ok) throw new Error(`${response.status} ${route}`);
      return text && JSON.parse(text).data;
    };
    const rows = () => readFileSync(project.events, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const root = await stage('root', () => post(project.main, '', { title: 'Probe', location: { directory: project.main },
      agent: 'aidrian-coordinator', model, metadata: profile }));
    const child = await stage('child', () => post(project.linked, '', { parentID: root.id,
      location: { directory: project.linked }, agent, model, metadata: profile }));
    writeFileSync(project.child, JSON.stringify({ id: child.id }));
    writeFileSync(project.events, `${JSON.stringify({ created: child.location, root: root.location })}\n`);
    await stage('prompt', () => post(project.main, `/${root.id}/prompt`, { text: 'Run the probe' }));
    await stage('follow-up', () => until(() => {
      const seen = rows();
      return seen.some(row => row.tool === 'read' && row.input?.path === 'marker.txt') || seen.some(row => row.refused);
    }));
    const answers = readFileSync(path.join(base, 'requests'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const seen = observations([...rows(), ...answers.flatMap(row => row.answers.map(answer => ({ answer })))], project);
    console.log(JSON.stringify(seen, null, 2));
    console.log(report(seen));
    check(seen);
  } catch (error) {
    console.error(`linked child proof failed at ${failedStage(error) ?? 'an unnamed stage'}.`);
    process.exitCode = 1;
  } finally {
    await stopHost(host).catch(() => undefined);
    server.close();
    server.closeAllConnections();
    if (existsSync(path.join(base, 'events'))) console.log(readFileSync(path.join(base, 'events'), 'utf8').trimEnd());
    rmSync(base, { recursive: true, force: true });
  }
}

if (isProofEntry(import.meta)) await run();
