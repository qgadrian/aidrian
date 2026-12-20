// Opt-in macOS trial. The application owns the host and both synthetic roots.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareCopy, verifiedText } from './opencode-attended-proof.mjs';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';
import { lookStarted, openStore, slugOf } from '../plugins/aidrian/lib/handoff-markers.mjs';

export function verifyStart(record, destination, cwd, fixture) {
  const { value, unread } = record;
  assert.equal(unread, false);
  assert.ok(value && Number.isFinite(value.at));
  assert.deepEqual(value, { id: destination, session: destination, cwd, name: null, at: value.at,
    slug: slugOf(fixture.file), brief: fixture.file, sha256: fixture.sha, chain: 1 });
}

const sourcePrompt = 'Finish the synthetic source turn. Reply done without using tools.';
const instruction = 'Resume the synthetic fixture. Reply done without using tools.';

export function verify(result, requests, directory, brief) {
  const { source, destination } = result;
  for (const id of [source, destination]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(source, destination);
  const root = id => ({ id, parent: null, directory });
  const history = text => [['user', text], 'assistant', 'idle'];
  const expected = brief + instruction;
  assert.deepEqual(result, {
    source, destination, refused: true, afterRefusal: [root(source)],
    duringLaunch: 'running', afterCompletion: 'kept',
    roots: [source, destination].sort().map(root), idle: [source, destination],
    original: history(sourcePrompt), fresh: history(expected),
  });
  const primary = requests.filter(r => r.kind !== 'title');
  assert.deepEqual(primary.map(r => r.kind), ['primary', 'primary']);
  const users = primary.map(r => r.messages.filter(m => m.role === 'user').map(m =>
    Array.isArray(m.content) ? m.content.map(part => part.text).join('') : m.content));
  assert.deepEqual(users, [[sourcePrompt], [expected]]);
}

// Serialized into Bun. Wait for persisted idle after the hook before starting another root.
async function trial(host, idle, changed, valid, sourceText, suffix) {
  const directory = process.cwd();
  async function create() {
    const root = await host.sessions.create({ location: { directory } });
    if (root.parentID != null || root.location.directory !== directory) throw new Error('Unexpected root');
    return root.id;
  }
  async function roots() {
    const page = await host.sessions.list({ limit: 3 });
    return page.data.map(s => ({ id: s.id, parent: s.parentID ?? null, directory: s.location.directory }))
      .sort((a, b) => a.id < b.id ? -1 : 1);
  }
  async function history(sessionID) {
    const page = await host.message.list({ sessionID, order: 'asc', limit: 4 });
    return page.data.map(m => m.type === 'user' ? [m.type, m.text] : m.type);
  }
  async function turn(sessionID, text) {
    await host.sessions.prompt({ sessionID, text });
    for (let i = 0; i < 100; i++) {
      if (idle.includes(sessionID) && (await history(sessionID)).at(-1) === 'idle') return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Missing completed idle');
  }
  const source = await create();
  await turn(source, sourceText);
  const store = () => openStore(state, { checkouts: [directory] });
  let duringLaunch;
  async function resume(fixture, replay = false) {
    const text = verifiedText(fixture, suffix);
    if (text === null) return null;
    const claim = claimStart(store(), source);
    if (!claim.claimed) return { busy: claim.busy };
    if (replay) throw new Error('Duplicate continuation admitted');
    if (!keepClaim(store(), source, { starting: true })) throw new Error('Missing launch claim');
    duringLaunch = claimStart(store(), source).busy;
    if (duringLaunch !== 'running') throw new Error('Duplicate launch admitted');
    const id = await create();
    if (id === source || (await history(id)).length) throw new Error('Expected fresh root');
    const marker = { id, session: id, cwd: directory, slug: slugOf(fixture.file),
      brief: fixture.file, sha256: fixture.sha, chain: 1 };
    if (!noteStarted(store(), source, marker)) throw new Error('Missing start record');
    verifyStart(lookStarted(store(), source), id, directory, fixture);
    await turn(id, text);
    if (!keepClaim(store(), source)) throw new Error('Missing completion claim');
    return id;
  }
  const refused = await resume(changed) === null;
  const afterRefusal = await roots();
  if (!refused || afterRefusal.length !== 1 || afterRefusal[0].id !== source) throw new Error('Unexpected continuation');
  const destination = await resume(valid);
  const afterCompletion = (await resume(valid, true)).busy;
  return { source, destination, refused, afterRefusal, duringLaunch, afterCompletion, roots: await roots(), idle,
    original: await history(source), fresh: await history(destination) };
}

export function verifyRecovery(actual, result) {
  assert.deepEqual(actual, { roots: result.roots, destination: result.destination, history: result.fresh });
}

function prepare(dir, cwd, interrupt) {
  const database = JSON.stringify({ path: join(dir, 'sessions.sqlite') });
  const { brief, ...valid } = prepareCopy(dir);
  const changed = prepareCopy(join(dir, 'changed'));
  writeFileSync(changed.copy, brief + 'Changed after check.\n');
  delete changed.brief;
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { spawnSync } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    import { claimStart, keepClaim, openStore, noteStarted, lookStarted, slugOf } from ${JSON.stringify(new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url).href)};
    const state = ${JSON.stringify(join(dir, 'probe-state'))};
    ${verifiedText}
    ${verifyStart}
    ${trial}
    const idle = [];
    const plugin = { id: 'embedded-continuation', async setup(ctx) {
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      await ctx.session.hook('experimental.idle', ({ sessionID }) => { idle.push(sessionID); });
    }};
    const host = await OpenCode.create({ database: ${database}, plugins: [plugin] });
    let result;
    try {
      result = await trial(host, idle, ...${JSON.stringify([changed, valid, sourcePrompt, instruction])});
      ${interrupt ? 'writeFileSync(1, JSON.stringify(result)); process.exit(17);' : ''}
    } finally {
      await host.close();
    }
    console.log(JSON.stringify(result));
  `;
  function reopen(result) {
    const program = `
      import { OpenCode } from '@opencode/sdk';
      import { lookStarted, openStore } from ${JSON.stringify(new URL('../plugins/aidrian/lib/handoff-markers.mjs', import.meta.url).href)};
      const store = openStore(${JSON.stringify(join(dir, 'probe-state'))}, { checkouts: [process.cwd()] });
      const { value, unread } = lookStarted(store, ${JSON.stringify(result.source)});
      if (unread || !value || value.session !== value.id || value.cwd !== process.cwd()) throw Error('Missing destination');
      const destination = value.session;
      const host = await OpenCode.create({ database: ${database} });
      try {
        const page = await host.sessions.list({ limit: 3 });
        const roots = page.data.map(s => ({ id: s.id, parent: s.parentID ?? null, directory: s.location.directory }))
          .sort((a, b) => a.id < b.id ? -1 : 1);
        const messages = await host.message.list({ sessionID: destination, order: 'asc', limit: 4 });
        const history = messages.data.map(m => m.type === 'user' ? [m.type, m.text] : m.type);
        console.log(JSON.stringify({ roots, destination, history }));
      } finally {
        await host.close();
      }
    `;
    return { program, check: actual => verifyRecovery(actual, result) };
  }
  return { program, reopen, interrupt, check(result, requests) {
    verify(result, requests, cwd, brief);
    const store = openStore(join(dir, 'probe-state'), { checkouts: [cwd] });
    verifyStart(lookStarted(store, result.source), result.destination, cwd, valid);
  } };
}

if (process.argv[1] === import.meta.filename) {
  const interrupt = process.argv.includes('--interrupt');
  await runEmbedded((dir, cwd) => prepare(dir, cwd, interrupt));
  console.log(`SDK 2.6.6: recovered the completed destination after ${interrupt ? 'exit before host.close' : 'orderly shutdown'}.`);
}
