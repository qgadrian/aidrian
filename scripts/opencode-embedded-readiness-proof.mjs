// Opt-in macOS trial: nice -n 19 node scripts/opencode-embedded-readiness-proof.mjs
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';
import { prepareProject, verifyTurns } from './opencode-embedded-stop-proof.mjs';

export function forward(target, key, replacement) {
  return new Proxy(target, {
    get(object, name) {
      if (name === key) return replacement;
      const value = Reflect.get(object, name, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

export async function trial(OpenCode, createEmbeddedPlugin, mode, deadline = 5000) {
  const events = [], reads = [], idle = [];
  const ready = Promise.withResolvers();
  const done = Promise.withResolvers();
  const plugin = createEmbeddedPlugin((query, options) => {
    if (!query.cursor) reads.push(query.sessionID);
    return host.message.list(query, options);
  });
  const wrapped = { id: plugin.id, async setup(ctx) {
    events.push('bridge-start');
    const session = ctx.session;
    let registered = false;
    const hooks = forward(session, 'hook', (...args) => {
      if (args[0] !== 'experimental.idle') return session.hook(...args);
      if (mode === 'reject') {
        events.push('rejected');
        return Promise.reject(Error('fixture refused bridge idle'));
      }
      const result = session.hook(...args);
      Promise.resolve(result).then(() => { registered = true; }, () => {});
      return result;
    });
    const result = await plugin.setup(forward(ctx, 'session', hooks));
    events.push('setup');
    if (registered) ready.resolve();
    return result;
  }};
  const observed = Promise.withResolvers();
  const observer = { id: 'readiness-observer', async setup(ctx) {
    events.push('observer-start');
    await ctx.session.hook('http.request', event => {
      event.request.headers.set('x-proof-kind', event.kind);
      if (event.kind === 'primary') events.push('primary');
    });
    await ctx.session.hook('experimental.idle', ({ sessionID }) => {
      idle.push(sessionID);
      if (idle.length === 2) done.resolve();
    });
    events.push('observer');
    observed.resolve();
  }};
  const plugins = mode === 'omit' ? [observer] : [wrapped, observer];
  const host = await OpenCode.create({ plugins });
  const result = { events, idle, reads };
  try {
    const { id } = await host.sessions.create({ location: { directory: process.cwd() } });
    result.id = id;
    events.push('created');
    const readyTimeout = Promise.withResolvers();
    const timer = setTimeout(() => readyTimeout.resolve(false), deadline);
    const complete = Promise.all([ready.promise, observed.promise]).then(() => true);
    result.ready = await Promise.race([complete, readyTimeout.promise]).finally(() => clearTimeout(timer));
    if (!result.ready) {
      events.push('deadline');
      return result;
    }
    events.push('prompt');
    await host.sessions.prompt({ sessionID: id, text: 'Run the probe' });
    const timeout = setTimeout(() => done.reject(Error('Missing second idle')), 15000);
    await done.promise.finally(() => clearTimeout(timeout));
    for (let attempt = 0; attempt < 100; attempt++) {
      const { data } = await host.message.list({ sessionID: id, order: 'asc', limit: 20 });
      if (data.at(-1)?.type === 'idle' && data.filter(m => m.type === 'assistant').length === 2) {
        result.outcome = data.at(-1).outcome;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return result;
  } finally {
    await host.close();
    events.push('closed');
  }
}

export function verify(mode, result, requests) {
  const { events, ready } = result;
  assert.equal(events.at(-1), 'closed');
  assert.ok(events.includes('created'));
  if (!ready) {
    assert.deepEqual(requests.filter(r => r.kind !== 'title'), []);
    assert.deepEqual(events.slice(-2), ['deadline', 'closed']);
    if (events.length === 3) return 'no setup before deadline; registration untested';
  }
  assert.ok(events.includes('observer'));
  const steps = events.filter(step => !['observer', 'observer-start', 'created'].includes(step));
  if (mode === 'positive') {
    assert.equal(ready, true);
    assert.ok(events.indexOf('observer') < events.indexOf('prompt'));
    assert.deepEqual(steps, ['bridge-start', 'setup', 'prompt', 'primary', 'primary', 'closed']);
    verifyTurns(result, requests);
    return 'ready';
  }
  assert.equal(ready, false);
  const rejected = ['bridge-start', 'rejected', 'setup', 'deadline', 'closed'];
  assert.deepEqual(steps, mode === 'omit' ? ['deadline', 'closed'] : rejected);
  return 'blocked';
}

export function legacyEntry(entry, filename, options) {
  if (!entry || options.some(arg => /^(?:-[ep]+$|--(?:eval|print)(?:=|$))/.test(arg))) return false;
  try {
    return realpathSync(entry) === realpathSync(filename);
  } catch {
    return false;
  }
}

if (import.meta.main ?? legacyEntry(process.argv[1], import.meta.filename, process.execArgv)) {
  for (const mode of ['positive', 'omit', 'reject']) {
    await runEmbedded((dir, cwd) => {
      prepareProject(dir, cwd, { mode: 'auto', maxTokens: 10000 });
      const program = `
        import { OpenCode } from '@opencode/sdk';
        import { createEmbeddedPlugin } from 'aidrian/embedded';
        process.env.AIDRIAN_NODE = ${JSON.stringify(process.execPath)};
        ${forward}
        ${trial}
        console.log(JSON.stringify(await trial(OpenCode, createEmbeddedPlugin, '${mode}')));
      `;
      return { program, check(result, requests) {
        console.log(mode, result.events, requests.map(r => r.kind), verify(mode, result, requests));
      }};
    }, { primaryTokens: () => 10000 });
  }
}
