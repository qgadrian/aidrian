// Opt-in live proof. --routed also exercises the disposable PreCompact route.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-compact.mjs';
import { sessionUsage } from '../plugins/aidrian/lib/session-length.mjs';
import { aggregateUsage } from '../plugins/aidrian/lib/transcript.mjs';
import { readStandalone } from '../plugins/aidrian/lib/hosts/opencode-history.mjs';
import { checkParents } from './opencode-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { verifySteps } from './opencode-step-usage.mjs';

export function verify(trace, requests, checklist, expectedRuns = 1) {
  assert.ok(checklist.trim(), 'empty hook output');
  const runs = trace.filter(row => row.step === 'run' && row.script === 'hook-compact.mjs');
  assert.deepEqual(runs.map(row => row.status), Array(expectedRuns).fill(0), 'expected successful PreCompact runs');
  const index = requests.findIndex(row => row.kind === 'compaction');
  assert.ok(index > 0 && requests.slice(0, index).some(row => row.kind === 'primary'), 'missing primary or compaction request');
  for (const { kind, messages } of requests) {
    const matches = messages.flatMap(({ role, content }) => {
      const parts = Array.isArray(content) ? content.map(part => part.text) : [content];
      return parts.flatMap(text => typeof text === 'string' ? Array(text.split(checklist).length - 1).fill(role) : []);
    });
    if (kind === 'compaction') assert.deepEqual(matches, ['system'], 'missing checklist in system');
    else assert.equal(matches.length, 0, 'checklist outside compaction');
  }
}

export function verifyHost(idle, sessionID) {
  const version = proofVersion(idle[0]?.version);
  assert.ok(sessionID && idle.every(row => row.sessionID === sessionID && row.version === version));
}

function configure(dir, port, automatic, routed, steps) {
  const observer = new URL('./opencode-step-usage.mjs', import.meta.url);
  const bridge = new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url);
  const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data));
  const probe = { name: 'probe', tool_call: true };
  const guards = [{ event: 'PreCompact', script: 'hook-compact.mjs', fixture: 'compact' }];
  if (automatic) {
    probe.limit = { context: 64000, output: 4096 };
    guards.push({ event: 'Stop', script: 'hook-stop.mjs', fixture: 'stop' });
    mkdirSync(path.join(dir, '.aidrian'));
    write('.aidrian/config.json', { version: 1, session: { handoff: automatic.handoff } });
  }
  write('opencode.json', { plugins: [dir], model: 'localprobe/probe', small_model: 'localprobe/probe', provider: { localprobe: {
    npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
    models: { probe },
  } } });
  write('package.json', { name: 'compact-proof', type: 'module', exports: { '.': './server.mjs' } });
  const request = automatic ? '' : `
        if (requested) return;
        requested = true;
        await ctx.session.compact({ sessionID });`;
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync, existsSync } from 'node:fs';
    import { setup } from ${JSON.stringify(fileURLToPath(bridge))};
    export default { id: 'compact-proof', async setup(ctx) {
      await setup(ctx${routed ? `, { guards: ${JSON.stringify(guards)} }` : ''});
      ${steps ? `const { observeSteps } = await import(${JSON.stringify(observer.href)});
      void observeSteps(ctx, ${JSON.stringify(steps)});` : ''}
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      let requested = !existsSync(${JSON.stringify(path.join(dir, 'compact'))});
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        const messages = await ctx.session.context({ sessionID });
        const { type, id, finish, status, tokens } = messages.at(-1);
        const boundary = messages.findLast(m => m.type === 'compaction' && m.status === 'completed');
        appendFileSync(${JSON.stringify(path.join(dir, 'idle'))}, JSON.stringify({
          sessionID, type, id, finish, status, tokens, version: ctx.app.version, boundary: boundary?.id ?? null,
        }) + '\\n');
        ${request}
      });
    } };
  `);
}

export function verifyHistory(text, requests) {
  const turns = requests.filter(row => row.kind !== 'title');
  assert.deepEqual(turns.map(row => row.kind), ['primary', 'compaction', 'primary']);
  assert.match(JSON.stringify(turns[2].messages), /Loopback probe marker/u);
  assert.ok(text, 'missing private session history');
  const rows = text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.subtype ?? row.type), ['assistant', 'compact_boundary', 'assistant']);
  assert.deepEqual(sessionUsage(text), {
    calls: 2, first: 42, last: 17, model: 'localprobe/probe', oneHourCache: false, compactions: 1,
  });
  const totals = aggregateUsage(text).perModel['localprobe/probe'];
  assert.equal(totals.input, 41);
  assert.equal(totals.cacheRead, 18);
  assert.equal(totals.output, 8);
}

// Only a completed primary at the tail can supply a threshold sample. Never search back
// past compaction or pass a context suffix to the full-session cost or usage folds.
export function idleSample({ type, id, finish, tokens } = {}) {
  if (type !== 'assistant' || finish !== 'stop' || typeof id !== 'string' || !id) return null;
  const parts = [tokens?.input, tokens?.cache?.read, tokens?.cache?.write];
  if (!parts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const context = parts.reduce((sum, n) => sum + n, 0);
  return Number.isSafeInteger(context) ? { id, context } : null;
}

function verifyIdle(idle, sessionID, text) {
  assert.deepEqual(idle.map(row => row.type), ['assistant', 'compaction', 'assistant']);
  verifyHost(idle, sessionID);
  assert.equal(idle[1].status, 'completed');
  const { first, last } = sessionUsage(text);
  const messages = text.trim().split('\n').map(line => JSON.parse(line).message).filter(Boolean);
  assert.deepEqual(messages.map(m => m.usage.cache_read_input_tokens), [12, 6]);
  assert.deepEqual(idle.map(idleSample), [
    { id: messages[0].id, context: first }, null, { id: messages[1].id, context: last },
  ]);
  for (const [index, row] of [idle[0], idle[2]].entries()) {
    const { usage } = messages[index];
    assert.deepEqual([row.tokens.input, row.tokens.cache.read, row.tokens.cache.write],
      [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens]);
  }
}

export function verifyBoundaries(idle, sessionID, history) {
  verifyHost(idle, sessionID);
  const expected = ['assistant', 'compaction', 'assistant', 'assistant', 'compaction', 'assistant', 'assistant'];
  assert.deepEqual(history.map(row => row.type), expected);
  assert.deepEqual(idle.map(row => row.type), expected);
  assert.ok(history.every(row => typeof row.id === 'string' && row.id.length > 0));
  assert.equal(new Set(history.map(row => row.id)).size, expected.length);
  assert.deepEqual(idle.map(row => row.id), history.map(row => row.id));
  for (const index of [1, 4]) {
    assert.equal(history[index].status, 'completed');
    assert.equal(idle[index].status, 'completed');
  }
  const first = history[1].id;
  const second = history[4].id;
  assert.deepEqual(idle.map(row => row.boundary), [null, first, first, first, second, second, second]);
}

export function summary(prompt) {
  const template = prompt.split('<template>\n').at(-1).split('</template>')[0];
  return template.match(/^##+ .+$/gmu).map(title => `${title}\n- Loopback probe marker`).join('\n\n');
}

export function model(requests, { cached = false, primaryTokens, failCompact, withhold } = {}) {
  return createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, stream } = JSON.parse(text);
      const kind = req.headers['x-proof-kind'];
      const compact = kind === 'compaction';
      if (compact && failCompact) {
        requests.push({ kind, messages, status: 400 });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Scripted summary failure', type: 'invalid_request_error' } }));
      }
      const resumed = requests.some(row => row.kind === 'compaction');
      const content = compact ? summary(messages.at(-1).content) : 'done';
      let usage = resumed ? { prompt_tokens: 17, completion_tokens: 5 } : { prompt_tokens: 42, completion_tokens: 3 };
      if (primaryTokens && kind === 'primary') usage.prompt_tokens = primaryTokens(requests);
      if (cached && kind === 'primary') usage.prompt_tokens_details = { cached_tokens: resumed ? 6 : 12 };
      if (compact) usage = { prompt_tokens: 91, completion_tokens: 11 };
      const correlation = req.headers['x-proof-correlation'];
      requests.push(correlation ? { kind, messages, correlation } : { kind, messages });
      let sent = false;
      const resume = () => {
        if (sent || res.destroyed || res.headersSent || res.writableEnded) return;
        sent = true;
        const message = { role: 'assistant', content };
        const common = { id: 'chatcmpl-test', model: 'probe', created: 1, usage };
        if (!stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ...common, object: 'chat.completion',
            choices: [{ index: 0, message, finish_reason: 'stop' }] }));
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const [delta, finish_reason] of [[message, null], [{}, 'stop']]) {
          const chunk = { ...common, object: 'chat.completion.chunk',
            choices: [{ index: 0, delta, finish_reason }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      };
      if (!withhold?.(kind, requests, res, resume)) resume();
    } catch {
      res.writeHead(400).end();
    }
  });
}

export function proofMode(flags, automatic) {
  const stepsOnly = flags.includes('--steps');
  if (stepsOnly && (automatic || flags.length !== 1)) throw new Error('--steps must run alone on the manual compaction proof');
  return { stepsOnly, routed: flags.includes('--routed') };
}

export async function run(automatic) {
  const { stepsOnly, routed } = proofMode(process.argv.slice(2), automatic);
  const base = realpathSync(tmpdir());
  checkParents(base);
  const requests = [];
  const server = model(requests, { cached: true, ...automatic });
  const dir = mkdtempSync(path.join(base, 'aidrian-compact-'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const steps = stepsOnly && path.join(dir, 'steps');
    if (steps) writeFileSync(steps, '');
    configure(dir, server.address().port, automatic, routed, steps);
    const compact = path.join(dir, 'compact');
    const readIdle = () => readFileSync(path.join(dir, 'idle'), 'utf8').trim().split('\n').map(JSON.parse);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, AIDRIAN_NODE: process.execPath,
      AIDRIAN_OPENCODE_TRACE: path.join(dir, 'trace'), XDG_STATE_HOME: path.join(dir, 'state'),
      XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config') };
    const execute = promisify(execFile);
    async function turn(sessionID, request) {
      if (request) writeFileSync(compact, '');
      else rmSync(compact, { force: true });
      const resume = sessionID ? ['-s', sessionID] : [];
      await execute('opencode', ['run', '--standalone', ...resume, '-m', 'localprobe/probe', 'Run the probe'],
        { cwd: dir, env, timeout: 45000 });
    }
    await turn(null, !automatic);
    const sessionID = readIdle()[0].sessionID;
    if (automatic) {
      if (automatic.failCompact) {
        await assert.rejects(turn(sessionID, false), { code: 1, stderr: /Scripted summary failure/u });
        // Otherwise OpenCode retries the over-limit summary before the next primary.
        const file = path.join(dir, 'opencode.json');
        const config = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(file, JSON.stringify({ ...config, compaction: { auto: false } }));
      } else await turn(sessionID, false);
      await turn(sessionID, false);
      await turn(sessionID, false);
    } else {
      await turn(sessionID, false);
      const text = await readStandalone({ directory: dir, sessionID });
      verifyHistory(text, requests);
      verifyIdle(readIdle(), sessionID, text);
      if (steps) {
        const rows = readFileSync(steps, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
        verifySteps(rows, readIdle());
        console.log(`OpenCode ${readIdle()[0].version}: two primary step pairs, no summary pair.`);
        return;
      }
      console.log('Idle primary IDs match history: 30 + 12 cached, then 11 + 6 cached. No sample at compaction.');
      for (const request of [true, false, false]) await turn(sessionID, request);
    }
    // Compare raw statuses with the completed boundaries in the shared projection.
    const history = [];
    const full = await readStandalone({ directory: dir, sessionID }, async (...args) => {
      const result = await execute(...args);
      for (const { id, type, status } of JSON.parse(result.stdout).data) {
        if (type === 'assistant' || type === 'compaction') history.push({ id, type, status });
      }
      return result;
    });
    assert.ok(full);
    const trace = readFileSync(env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\n').map(JSON.parse);
    console.log('OpenCode model requests:', requests.map(r => r.kind).join(', '));
    const expected = await callHook(handle, { hook_event_name: 'PreCompact', opencode: {} }, { cwd: dir, env });
    if (automatic) automatic.verify({ idle: readIdle(), sessionID, trace, requests, full, history });
    else {
      verifyBoundaries(readIdle(), sessionID, history);
      console.log('Two distinct completed boundary IDs each survived two standalone restarts and matched history.');
    }
    const attempts = requests.filter(r => r.kind === 'compaction').length;
    const runs = automatic ? attempts : 2;
    verify(trace, requests, expected.stdout.trim(), routed ? runs : 0);
    console.log(`OpenCode ${readIdle()[0].version}: complete checklist delivered via ${routed ? 'test route' : 'native summary context'}.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
