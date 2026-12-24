// What the host does with a packaged child whose work belongs in a linked worktree: where the child runs, whether a
// native session move relocates it, whether a correction reaches that same session, and which checkout its next turn
// reads. Two scenarios: a child created straight over the API with an explicit linked directory, and one the
// coordinator dispatches the ordinary way, which is what a real run has. The probe records the answers; the guide
// states them.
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
const FOLLOW = 'Read the marker of this checkout';
// `refused` repeats `dispatched` but corrects with a model override, which the check never allows for a linked
// author, so the host must refuse the correction and the child must take no further turn.
export const SCENARIOS = ['created', 'dispatched', 'refused'];

// The fixture server plugin, stringified into both checkouts. It records each call with the calling session's own id,
// parent and metadata, names the child the first time a child session calls, moves that child once the root reads
// again, and runs the real dispatch check on every subagent call, as install.mjs does.
function fixture(ctx, plugin, { events, child: childFile, linked }) {
  const { appendFileSync: write, readFileSync: read, existsSync: exists } = require('node:fs');
  const log = row => write(events, `${JSON.stringify(row)}\n`);
  const named = () => (exists(childFile) ? JSON.parse(read(childFile, 'utf8')).id : null);
  let moved = false;
  return ctx.tool.hook('execute.before', async event => {
    const { sessionID, tool, input, agent: role } = event;
    const session = await ctx.session.get({ sessionID });
    log({ tool, input: { ...input, prompt: undefined }, role, sessionID, parentID: session.parentID ?? null,
      at: session.location, metadata: session.metadata ?? null, model: session.model ?? null,
      context: ctx.location.directory, version: ctx.app.version });
    // The first call from a child names it, so a dispatched child needs no identifier from outside.
    if (session.parentID && !named()) write(childFile, JSON.stringify({ id: sessionID }));
    if (tool === 'read' && !session.parentID) {
      const id = named();
      if (!id || moved) return;
      moved = true;
      const outcome = await ctx.session.move({ sessionID: id, directory: linked }).then(
        value => ({ value: value ?? null }), error => ({ error: String(error?.message ?? error) }));
      const after = await ctx.session.get({ sessionID: id });
      log({ move: outcome, child: id, after: after.location, metadata: after.metadata ?? null, model: after.model ?? null });
      return;
    }
    if (tool !== 'subagent' || session.parentID) return;
    const { applyChoices } = await import(`${plugin}/opencode/orchestration.mjs`);
    const { readCatalog: catalog } = await import(`${plugin}/opencode/agents.mjs`);
    const { linkedCheckout } = await import(`${plugin}/lib/linked-checkout.mjs`);
    const checks = [];
    const inspect = (from, to) => {
      const valid = linkedCheckout(from, to);
      checks.push({ from, to, valid });
      return valid;
    };
    const author = input.sessionID ? await ctx.session.get({ sessionID: input.sessionID }) : null;
    const resume = author && { id: author.id, at: author.location, metadata: author.metadata ?? null };
    try {
      await applyChoices(ctx, { tool, agent: role, input, sessionID }, catalog(), inspect);
      log({ dispatch: input.sessionID ?? 'fresh', resume, checks, accepted: true });
    } catch (error) {
      log({ dispatch: input.sessionID ?? 'fresh', resume, checks, refused: String(error?.message ?? error) });
      // The installed path registers applyChoices as the hook itself (opencode/install.mjs, `context.tool.hook`), so its
      // rejection reaches the host and the call never runs. Recording the refusal and returning would let the
      // correction through, and the probe would report a refusal it did not actually impose.
      throw error;
    }
  });
}

// One scripted reply a request. A child reads its marker; the root dispatches when the scenario asks for it, reads a
// file until the child is known and moved, then corrects that same child session.
function scriptedModel(base, port, name) {
  const requests = path.join(base, 'requests');
  const file = name => path.join(base, name);
  const rows = () => (existsSync(file('events')) ? readFileSync(file('events'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
  let dispatched = name === 'created';
  let corrected = false;
  let polls = 0;
  const rootCall = () => {
    if (!dispatched) {
      dispatched = true;
      return ['subagent', { agent, description: 'Read the marker', prompt: FOLLOW }];
    }
    if (corrected) return null;
    // Each read is one cheap turn while the child names itself and the move lands; the cap ends a trial that stalls.
    if (!existsSync(file('child')) || !rows().some(row => row.move)) return polls++ < 40 ? ['read', { path: 'start.txt' }] : null;
    corrected = true;
    const { id } = JSON.parse(readFileSync(file('child'), 'utf8'));
    const override = name === 'refused' ? { model: `${model.providerID}/${model.id}` } : {};
    return ['subagent', { agent, sessionID: id, description: 'Check the marker again', prompt: FOLLOW, ...override }];
  };
  return createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const user = JSON.stringify(body.messages.findLast(message => message.role === 'user')?.content ?? '');
    const answers = body.messages.filter(message => message.role === 'tool').map(message => message.content);
    const child = user.includes(FOLLOW);
    // A corrected child keeps its first turn in the transcript, so each ask gets its own read.
    const asks = body.messages.filter(message => message.role === 'user' && JSON.stringify(message.content).includes(FOLLOW)).length;
    const taken = body.messages.filter(message => message.role === 'assistant'
      && message.tool_calls?.some(each => each.function?.name === 'read' && each.function.arguments.includes('marker.txt'))).length;
    let call = null;
    if (child) call = taken < asks ? ['read', { path: 'marker.txt' }] : null;
    else call = rootCall();
    appendFileSync(requests, `${JSON.stringify({ child, answers, call })}\n`);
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
  for (const dir of [main, linked]) {
    writeFileSync(path.join(dir, 'start.txt'), 'start\n');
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

// What the recorded rows say. `verdict` is `accepted` only when the correction check ran its registration checks and
// passed them: applyChoices returns without error on paths that validate nothing, so a bare return proves nothing.
// `sameChild` holds only when the correction and the follow-up turn belong to the session that was moved.
export function observations(rows, { main, linked, marker, turns = 1, answers = [] }) {
  const where = location => (location?.directory === linked ? 'linked' : location?.directory === main ? 'main' : 'other');
  const moved = rows.find(row => row.move);
  const resumed = rows.find(row => row.dispatch && row.dispatch !== 'fresh');
  const reads = rows.filter(row => row.tool === 'read' && row.input?.path === 'marker.txt');
  const refusal = rows.findIndex(row => row.refused);
  const settlement = rows.find(row => row.settled)?.settled;
  const first = rows.find(row => row.created) ?? rows.find(row => row.parentID);
  const child = moved?.child ?? rows.find(row => row.parentID)?.sessionID ?? null;
  const valid = resumed?.checks?.length === 2 && resumed.checks.every(each => each.valid);
  const last = marker ? [...answers].reverse().find(answer => answer.includes(marker)) : undefined;
  const followUp = reads.length === turns ? reads.at(-1) : undefined;
  return {
    version: rows.find(row => row.version)?.version ?? 'unknown',
    created: where(first?.created ?? first?.at),
    childMetadata: metadataState(first?.metadata),
    move: moved ? moved.move.error ?? 'accepted' : 'none',
    relocated: moved ? where(moved.after) : 'other',
    correction: resumed ? where(resumed.resume?.at) : 'other',
    verdict: resumed?.refused ?? (resumed?.accepted ? (valid ? 'accepted' : 'skipped validation') : 'none'),
    sameChild: Boolean(child) && resumed?.dispatch === child && resumed?.resume?.id === child
      && followUp?.sessionID === child,
    // Whether the host itself reported both sessions' agents stopped, so the absence of a later turn is observed
    // rather than assumed. Any value but idle, including an unknown child or a failed wait, leaves it false.
    terminal: Boolean(settlement) && ['root', 'child', 'again'].every(key => settlement[key] === 'idle'),
    // A refused correction must leave the child silent: any later turn of its own means the call ran anyway.
    continuedAfterRefusal: refusal >= 0
      && rows.slice(refusal + 1).some(row => row.tool === 'read' && row.input?.path === 'marker.txt'),
    followUp: followUp ? where(followUp.at) : 'other',
    marker: last?.includes(`linked ${marker}`) ? 'linked' : last ? 'main' : 'none',
  };
}

// Whether the child carries the coordinator's frozen profile, which linkedAuthor requires of a relocated child.
export function metadataState(metadata) {
  if (!metadata || metadata.coordinatorProfile !== profile.coordinatorProfile) return 'absent';
  const choice = metadata.aidrianModels?.[agent];
  return choice?.model === profile.aidrianModels[agent].model ? 'profile' : 'partial';
}

// What a refused correction left behind. Silence counts as a stop only where the host reported both agents stopped:
// without that, the trial is inconclusive, which is what the check decides too, so the sentence must not claim one.
function refusalOutcome(seen) {
  if (seen.continuedAfterRefusal) return 'the child still took another turn';
  if (!seen.terminal) return 'no further turn was recorded, but neither session was observed to stop, so nothing follows';
  return 'the child took no further turn';
}

export function report(name, seen) {
  // A refusal is reported by what did not happen next, an acceptance by the turn that followed.
  const after = seen.verdict === 'accepted'
    ? [`${seen.sameChild ? 'the same session continued' : 'the session could not be matched'}`,
      `its next turn ran in the ${seen.followUp} checkout and read the ${seen.marker} marker`]
    : [refusalOutcome(seen)];
  return [`OpenCode ${seen.version}, ${name}: the child ran in the ${seen.created} checkout`,
    `carrying ${seen.childMetadata === 'profile' ? 'the profile' : `${seen.childMetadata} profile metadata`}`,
    `session move ${seen.move}`, `child then in the ${seen.relocated} checkout`,
    `the correction reached the ${seen.correction} checkout and the check returned ${seen.verdict}`,
    ...after].join('; ');
}

// The answers the guide states. A host that changes one fails the probe, naming the behavior that moved.
export function check(name, seen) {
  assert.equal(seen.created, 'main', `${name}: the child no longer starts in the coordinator's checkout`);
  assert.deepEqual([seen.move, seen.relocated], ['accepted', 'linked'], `${name}: a session move no longer relocates an idle child`);
  // A correction the check refuses must also have been stopped: the refusal only means something if the child took
  // no further turn. `refused` asks for one on purpose; a child without the coordinator's frozen profile earns one,
  // because linkedAuthor requires that profile on the relocated child.
  if (name === 'refused' || seen.childMetadata !== 'profile') {
    assert.match(seen.verdict, /^Cannot verify the original direct child in a linked worktree/u,
      `${name}: a child with ${seen.childMetadata} profile metadata was not refused; the check returned ${seen.verdict}`);
    // Absence of a later turn counts only once the host said both agents stopped: a wait that never ran, or a child
    // nobody could name, leaves a delayed continuation unobserved.
    assert.equal(seen.terminal, true, `${name}: the refusal was not observed to a terminal session state`);
    assert.equal(seen.continuedAfterRefusal, false, `${name}: the child took another turn after the refusal`);
    assert.notEqual(seen.marker, 'linked', `${name}: the refused correction still read the linked marker`);
    return;
  }
  assert.equal(seen.sameChild, true, `${name}: the correction and the follow-up turn are not the moved session`);
  assert.equal(seen.correction, 'linked', `${name}: the correction no longer reaches the relocated child`);
  // `accepted` holds only for a correction whose registration checks both ran and passed.
  assert.equal(seen.verdict, 'accepted', `${name}: the check returned ${seen.verdict}`);
  assert.deepEqual([seen.followUp, seen.marker], ['linked', 'linked'], `${name}: the follow-up turn no longer runs in the linked checkout`);
}

async function until(fn, tries = 600) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const value = fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error('probe timeout');
}

async function trial(name, parent) {
  const base = mkdtempSync(path.join(parent, `aidrian-linked-${name}-`));
  const server = scriptedModel(base, 0, name);
  let host;
  try {
    await once(server, 'listening');
    const project = stage('fixture', () => prepare(base, server.address().port));
    host = await stage('host', () => startHost(project.main, project.env));
    let out = '';
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => (out += chunk));
    const url = await stage('host', () => until(() => out.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0]));
    const password = await stage('host', () => until(() => out.match(/server password (\S+)\n/u)?.[1]));
    const call = async (directory, route, body) => {
      const response = await fetch(`${url}${route}`, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { 'content-type': 'application/json', 'x-opencode-directory': directory,
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
        body: JSON.stringify(body) });
      const text = await response.text();
      if (!response.ok) throw new Error(`${response.status} ${route}`);
      return text && JSON.parse(text).data;
    };
    const post = (directory, route, body) => call(directory, `/api/session${route}`, body);
    // The host's own terminal signal for a session: it returns when that session's agent stops running.
    const waitIdle = (directory, id) => call(directory, `/api/experimental/session/${id}/wait`, {});
    const root = await stage('root', () => post(project.main, '', { title: 'Probe', location: { directory: project.main },
      agent: 'aidrian-coordinator', model, metadata: profile }));
    writeFileSync(project.events, '');
    if (name === 'created') {
      const child = await stage('child', () => post(project.linked, '', { parentID: root.id,
        location: { directory: project.linked }, agent, model, metadata: profile }));
      writeFileSync(project.child, JSON.stringify({ id: child.id }));
      appendFileSync(project.events, `${JSON.stringify({ created: child.location, metadata: child.metadata ?? null })}\n`);
    }
    await stage('prompt', () => post(project.main, `/${root.id}/prompt`, { text: 'Run the probe' }));
    // The model may not have been asked yet, so a missing request log is "nothing delivered", never a failure.
    const requests = () => (existsSync(path.join(base, 'requests'))
      ? readFileSync(path.join(base, 'requests'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      : []);
    const rows = () => readFileSync(project.events, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const turns = name === 'dispatched' ? 2 : 1;
    const delivered = () => requests().filter(row => row.child).at(-1)?.answers
      .filter(answer => answer.includes(project.marker)) ?? [];
    // The follow-up is finished only once its result reached the model: a recorded read may still be running. A
    // refusal trial instead waits for the refusal itself, since its child's first turn answers before the correction.
    const settled = () => (name === 'refused'
      ? rows().some(row => row.refused)
      : delivered().length >= turns || rows().some(row => row.refused));
    await stage('follow-up', () => until(settled)
      .catch(error => {
        // A trial that never got there says where it stopped: the calls it recorded and what the model was asked.
        error.artifacts = { rows: readFileSync(project.events, 'utf8'), requests: requests(), host: out.slice(-2000) };
        throw error;
      }));
    // After a refusal the question is what did *not* happen, which no clock can answer on a loaded host. Ask the host
    // instead: `POST /session/{id}/wait` returns when that session's agent stops running, at once if it is already
    // idle. The root goes idle only once its turn, the refused tool call included, is over, so a correction that was
    // let through has started its child by then; waiting on the child next covers that turn, and the root again covers
    // a result delivered back into it. Without that evidence the trial reports no terminal state and the check fails.
    if (rows().some(row => row.refused)) {
      const idle = async (id, directory) => waitIdle(directory, id).then(() => 'idle', error => String(error?.message ?? error));
      const kid = rows().find(row => row.move)?.child;
      const settlement = { root: await idle(root.id, project.main),
        child: kid ? await idle(kid, project.linked) : 'unknown', again: await idle(root.id, project.main) };
      appendFileSync(project.events, `${JSON.stringify({ settled: settlement })}\n`);
    }
    const seen = observations(rows(), { ...project, turns, answers: delivered() });
    return { seen, rows: readFileSync(project.events, 'utf8').trimEnd() };
  } finally {
    await stopHost(host).catch(() => undefined);
    server.close();
    server.closeAllConnections();
    rmSync(base, { recursive: true, force: true });
  }
}

async function run() {
  const parent = realpathSync(tmpdir());
  checkParents(parent);
  for (const name of SCENARIOS) {
    try {
      const { seen, rows } = await trial(name, parent);
      console.log(`--- ${name}`);
      console.log(JSON.stringify(seen, null, 2));
      console.log(report(name, seen));
      console.log(rows);
      check(name, seen);
    } catch (error) {
      console.error(`${name}: linked child proof failed at ${failedStage(error) ?? 'an unnamed stage'}.`);
      if (error.artifacts) console.error(JSON.stringify(error.artifacts, null, 1));
      process.exitCode = 1;
    }
  }
}

if (isProofEntry(import.meta)) await run();
