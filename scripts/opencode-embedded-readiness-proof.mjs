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

export async function trial(OpenCode, createEmbeddedPlugin, mode, deadline = 5000, probe) {
  const events = [], reads = [], idle = [];
  const location = { directory: process.cwd() };
  function matches(value, source) {
    if (value?.directory === location.directory) return true;
    events.push(source + '-mismatch');
    return false;
  }
  const ready = Promise.withResolvers();
  const done = Promise.withResolvers();
  const plugin = createEmbeddedPlugin((query, options) => {
    if (!query.cursor) reads.push(query.sessionID);
    return host.message.list(query, options);
  });
  const wrapped = { id: plugin.id, async setup(ctx) {
    events.push('bridge-start');
    if (!matches(ctx.location, 'bridge')) return;
    const session = ctx.session;
    let registered = false;
    const hooks = forward(session, 'hook', (...args) => {
      if (args[0] !== 'experimental.idle') return session.hook(...args);
      if (mode === 'reject') {
        events.push('rejected');
        return Promise.reject(Error('fixture refused bridge idle'));
      }
      const result = session.hook(...args);
      Promise.resolve(result).then(() => {
        events.push('registered');
        registered = true;
      }, () => events.push('registration-failed'));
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
    if (!matches(ctx.location, 'observer')) return;
    await ctx.session.hook('http.request', event => {
      event.request.headers.set('x-proof-kind', event.kind);
      if (event.kind === 'primary') {
        events.push('primary');
        probe?.primary(event);
      }
    });
    await ctx.session.hook('experimental.idle', ({ sessionID }) => {
      idle.push(sessionID);
      if (idle.length === 2) done.resolve();
    });
    if (probe) await probe.observe(ctx.session);
    events.push('observer');
    observed.resolve();
  }};
  const plugins = mode === 'omit' ? [observer] : [wrapped, observer];
  const host = await OpenCode.create({ plugins });
  const result = { events, idle, reads };
  try {
    const root = await host.sessions.create({ location });
    if (!matches(root.location, 'root') || root.parentID != null) throw Error('Unexpected root');
    const { id } = root;
    result.id = id;
    events.push('created');
    if (mode !== 'no-read') {
      events.push('inventory');
      const expired = Promise.withResolvers();
      const limit = setTimeout(() => expired.reject(Error('Inventory timeout')), deadline);
      try {
        const page = await Promise.race([host.plugin.list({ location }), expired.promise]);
        if (!matches(page.location, 'inventory')) throw Error('Unexpected inventory directory');
        events.push('listed');
      } finally {
        clearTimeout(limit);
      }
    }
    const readyTimeout = Promise.withResolvers();
    const timer = setTimeout(() => readyTimeout.resolve(false), deadline);
    const complete = Promise.all([ready.promise, observed.promise]).then(() => true);
    result.ready = await Promise.race([complete, readyTimeout.promise]).finally(() => clearTimeout(timer));
    if (!result.ready || mode === 'no-read') {
      if (result.ready) throw Error('Unexpected readiness without inventory');
      events.push('deadline');
      return result;
    }
    if (mode !== 'positive') throw Error('Unexpected readiness in control');
    if (probe) return await probe.run(host, root, result);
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
  if (mode === 'no-read') {
    assert.equal(ready, false);
    assert.deepEqual(requests, []);
    assert.deepEqual(events, ['created', 'deadline', 'closed']);
    return 'no setup before deadline; registration untested';
  }
  assert.ok(['positive', 'omit', 'reject'].includes(mode));
  assert.match(result.id, /^ses_[a-zA-Z0-9]+$/u);
  const boundary = events.indexOf(mode === 'positive' ? 'prompt' : 'deadline');
  const before = events.slice(0, boundary);
  const application = ['created', 'inventory', 'listed'];
  const observer = ['observer-start', 'observer'];
  assert.deepEqual(before.filter(e => application.includes(e)), application);
  assert.deepEqual(before.filter(e => observer.includes(e)), observer);
  const bridge = before.filter(e => !application.includes(e) && !observer.includes(e));
  if (mode === 'positive') {
    assert.equal(ready, true);
    assert.deepEqual(bridge, ['bridge-start', 'registered', 'setup']);
    assert.deepEqual(events.slice(boundary), ['prompt', 'primary', 'primary', 'closed']);
    verifyTurns(result, requests);
    return 'ready';
  }
  assert.equal(ready, false);
  assert.deepEqual(events.slice(boundary), ['deadline', 'closed']);
  assert.deepEqual(bridge, mode === 'omit' ? [] : ['bridge-start', 'rejected', 'setup']);
  assert.deepEqual(requests, []);
  assert.deepEqual(result.idle, []);
  assert.deepEqual(result.reads, []);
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
  const modes = process.argv.includes('--no-read') ? ['no-read'] : ['positive', 'omit', 'reject'];
  for (const mode of modes) {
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
