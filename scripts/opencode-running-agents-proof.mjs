// Opt-in macOS trial. Only the PTY reader can acknowledge the rendered row.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { driver, runTerminal, withHome } from './opencode-attended-proof.mjs';
import { configure, fixture } from './opencode-child-background-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

export const terminal = driver(String.raw`[
    (b"CockpitTrial", b""),
    (re.compile(r"Running agents · 1(?=\s)".encode()), b""),
    (re.compile(r"(?:◐|◓|◑|◒) Running · Run WORKER(?=\s)".encode()), lambda: open("rendered", "x").close()),
    (b"CockpitIdle", b"")
]`);

async function probe(ctx, dir) {
  const location = ctx.location ?? ctx.data.location.default();
  proofVersion(ctx.app.version);
  if (location.directory !== dir) throw Error();
  const root = await ctx.client.session.create({ location, title: 'CockpitTrial' });
  if (root.parentID != null || root.location.directory !== dir) throw Error();
  const sessionID = root.id;
  await ctx.client.session.prompt({ sessionID, text: 'ROOT' });
  // Mount the root sidebar only after the provider has parked the child response.
  for (let i = 0; !existsSync('held'); i++) {
    if (i === 80) throw Error();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  ctx.ui.router.navigate({ type: 'session', sessionID });
  await ctx.data.session.sync(sessionID);
  const selected = () => ctx.ui.router.current().sessionID === sessionID;
  if (!selected()) throw Error();
  const sessions = ctx.data.session;
  for (let i = 0; i < 180 && selected(); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!existsSync('rendered')) continue;
    const child = readFileSync('held', 'utf8');
    if (!existsSync('release')) {
      if (sessions.root(child) !== sessionID || sessions.status(child) !== 'running' ||
          sessions.get(child)?.title !== 'Run WORKER' || !selected()) throw Error();
      writeFileSync('release', JSON.stringify({ sessionID, version: ctx.app.version }));
    } else if (existsSync('finished') && sessions.status(child) === 'idle' &&
        sessions.status(sessionID) === 'idle' && selected()) {
      ctx.ui.toast.show({ message: 'CockpitIdle', variant: 'success' });
      return;
    }
  }
}

export function verify(events, root, child) {
  assert.notEqual(root, child);
  const calls = events.filter(e => e.role);
  assert.deepEqual(calls.filter(e => e.role === 'WORKER').map(e => e.sessionID), [child]);
  assert.deepEqual(calls.filter(e => e.role !== 'WORKER').map(e => [e.role, e.sessionID]),
    [['ROOT', root], ['ROOT', root], ['ROOT', root]]);
  const idle = events.filter(e => e.background);
  assert.deepEqual(idle.map(e => [e.sessionID, e.parentID, e.background.length]),
    [[root, undefined, 1], [child, root, 0], [root, undefined, 0]]);
  assert.equal(idle[0].background[0].childSessionID, child);
  const delivery = events.findLastIndex(e => e.role);
  assert.equal(events[delivery].role, 'ROOT');
  assert.ok(events.indexOf(idle[1]) < delivery && delivery < events.indexOf(idle[2]),
    'Completed delivery must follow child idle and precede final root idle');
  assert.ok(events[delivery].users.some(text => text.includes(
    `sessionID="${child}" state="completed" description="Run WORKER">\nWORKER_DONE\n</background-result>`)));
}

async function trial(dir) {
  const events = [];
  const abort = new AbortController();
  let child;
  const server = fixture(events, null, async id => {
    child = id;
    writeFileSync(join(dir, 'held'), id);
    for (let i = 0; i < 150; i++) {
      if (existsSync(join(dir, 'release'))) return;
      await delay(100, null, { signal: abort.signal });
    }
    throw Error();
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, `http://127.0.0.1:${server.address().port}`, false, true);
    const plugin = join(dir, 'config/opencode/plugins/trial');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({ plugins: [
      { package: join(import.meta.dirname, '../plugins/aidrian-opencode-mod'), options: { providerUsage: { enabled: false } } },
    ] }));
    writeFileSync(join(plugin, 'tui.ts'), `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      ${proofVersion.toString()}
      ${probe.toString()}
      export default { id: 'terminal-agents', setup(ctx) {
        setTimeout(() => probe(ctx, ${JSON.stringify(dir)}).catch(() => {}), 1000);
      } };
    `);
    server.on('request', (_, res) => res.on('finish', () => {
      if (child && events.at(-1)?.background?.length === 0 && !events.at(-1).parentID)
        writeFileSync(join(dir, 'finished'), '');
    }));
    await runTerminal(dir, terminal);
    const { sessionID, version } = JSON.parse(readFileSync(join(dir, 'release'), 'utf8'));
    verify(events, sessionID, child);
    console.log(`OpenCode ${version}: the plugin's own event records hold one running child, Run WORKER, ` +
      'then child and root idle. Release was paced on `Running agents · 1` and a spinner beside `Running · Run WORKER` reaching ' +
      'accumulated output; whether one frame held both rows is not read.');
  } finally {
    abort.abort();
    server.close();
    server.closeAllConnections();
  }
}

// Only the first draw of the section writes its whole heading: a terminal redraws a count that falls from 2 to 1
// as the changed cell alone, so accumulated output can acknowledge the two rows appearing but not the fall.
// The probe releases the second child once the list it renders from holds one row, and the fall is read there.
export const concurrentTerminal = driver(String.raw`[
    (b"CockpitTrial", b""),
    (re.compile(r"Running agents · 2(?=\s)".encode()), b""),
    (re.compile(r"(?:◐|◓|◑|◒) Running · Run ALPHA(?=\s)".encode()), b""),
    (re.compile(r"(?:◐|◓|◑|◒) Running · Run BETA(?=\s)".encode()), lambda: open("release-ALPHA", "x").close()),
    (b"CockpitIdle", b"")
]`);

// Holds both children's first reply at once, so the root's family has two running descendants.
function concurrent(dir, events) {
  const children = ['ALPHA', 'BETA'];
  // Tool results are not user messages, so the root's later turns look like its first. Dispatch once.
  let dispatched = false;
  return createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req.setEncoding('utf8')) text += chunk;
    if (req.url === '/idle') {
      events.push(JSON.parse(text));
      return res.end();
    }
    if (req.headers['x-kind'] !== 'primary') return stream(res, { role: 'assistant', content: 'TITLE' });
    const users = JSON.parse(text).messages.filter(m => m.role === 'user').map(m => m.content);
    const role = children.find(name => users[0].endsWith(name));
    if (!role) {
      if (dispatched) return stream(res, { role: 'assistant', content: 'ROOT_DONE' });
      dispatched = true;
      return stream(res, { role: 'assistant', tool_calls: children.map((name, index) => ({
        index, id: `dispatch_${name}`, type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify({ agent: 'worker', description: `Run ${name}`, prompt: name }) },
      })) }, true);
    }
    for (let i = 0; !existsSync(join(dir, `release-${role}`)); i++) {
      if (i === 300) return res.writeHead(400).end();
      await delay(100);
    }
    return stream(res, { role: 'assistant', content: `${role}_DONE` });
  });
}

// Runs inside the terminal. It reads the same two functions the sidebar renders from, so the recorded
// transitions are the list the view had, not a second reading of it.
async function concurrentProbe(ctx, dir, cockpit, files) {
  const location = ctx.location ?? ctx.data.location.default();
  writeFileSync(files.version, JSON.stringify(proofVersion(ctx.app.version)));
  if (location.directory !== dir) throw Error();
  const root = await ctx.client.session.create({ location, title: 'CockpitTrial' });
  if (root.parentID != null || root.location.directory !== dir) throw Error();
  const sessionID = root.id;
  await ctx.client.session.prompt({ sessionID, text: 'ROOT' });
  ctx.ui.router.navigate({ type: 'session', sessionID });
  await ctx.data.session.sync(sessionID);
  if (ctx.ui.router.current().sessionID !== sessionID) throw Error();
  const sessions = ctx.data.session;
  let last = '';
  let seen = 0;
  for (let i = 0; i < 600; i++) {
    const shown = cockpit.agentRows(ctx.data, sessionID).map(id => {
      const session = sessions.get(id);
      // The row syncs an empty message list before reading the model. Mirror it, so a missing
      // model row is the host's reading and not an unsynced list here.
      if (!sessions.message.list(id).length) void sessions.message.sync(id).catch(() => {});
      const model = cockpit.agentModel(sessions.message.list(id), session);
      return { title: session?.title ?? null, status: sessions.status(id), owned: sessions.root(id) === sessionID,
        model: model ? `${model.providerID}/${model.id}` : null, variant: model?.variant ?? null };
    });
    const line = JSON.stringify(shown);
    if (line !== last) appendFileSync(files.rows, line + '\n');
    last = line;
    seen = Math.max(seen, shown.length);
    if (seen === 2 && shown.length === 1) writeFileSync(files.release, '');
    const family = [...new Set(sessions.family(sessionID))];
    if (seen === 2 && !shown.length && family.length === 3 &&
        family.every(id => sessions.status(id) === 'idle' && ctx.ui.router.current().sessionID === sessionID)) {
      ctx.ui.toast.show({ message: 'CockpitIdle', variant: 'success' });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error();
}

// The list rose to both children and then fell one at a time to none. Before it first held both, it may hold
// only the child that started first; after that it never rises again. Returns the model and effort of each row.
export function verifyConcurrent(rows) {
  assert.ok(rows.length >= 3, 'Expected at least the two-child, one-child and empty states');
  const sizes = rows.map(row => row.length);
  const both = sizes.indexOf(2);
  assert.ok(both >= 0, 'The list never held both children');
  assert.deepEqual(sizes.slice(0, both).filter(size => size > 1), []);
  assert.deepEqual(sizes.slice(both), [2, 1, 0]);
  for (const row of rows.slice(0, both + 2)) {
    for (const agent of row) assert.deepEqual([agent.status, agent.owned], ['running', true]);
  }
  assert.deepEqual(rows[both].map(agent => agent.title).sort(), ['Run ALPHA', 'Run BETA']);
  assert.deepEqual(rows[both + 1], rows[both].filter(agent => agent.title === 'Run BETA'));
  return rows[both].map(agent => [agent.title, agent.model, agent.variant]);
}

async function concurrentTrial(dir) {
  const events = [];
  const server = concurrent(dir, events);
  const mod = fileURLToPath(new URL('../plugins/aidrian-opencode-mod', import.meta.url));
  const rows = join(dir, 'rows');
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    configure(dir, `http://127.0.0.1:${server.address().port}`, false, true);
    const plugin = join(dir, 'config/opencode/plugins/trial');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({ plugins: [
      { package: mod, options: { providerUsage: { enabled: false } } },
    ] }));
    writeFileSync(join(plugin, 'tui.ts'), `
      import { appendFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      import { agentRows } from ${JSON.stringify(join(mod, 'rows.mjs'))};
      import { agentModel } from ${JSON.stringify(join(mod, 'meter.mjs'))};
      ${proofVersion.toString()}
      ${concurrentProbe.toString()}
      export default { id: 'terminal-concurrent', setup(ctx) {
        setTimeout(() => concurrentProbe(ctx, ${JSON.stringify(dir)}, { agentRows, agentModel },
          ${JSON.stringify({ rows, release: join(dir, 'release-BETA'), version: join(dir, 'version') })}).catch(() => {}), 1000);
      } };
    `);
    await runTerminal(dir, concurrentTerminal);
    const version = proofVersion(JSON.parse(readFileSync(join(dir, 'version'), 'utf8')));
    const shown = verifyConcurrent(readFileSync(rows, 'utf8').trim().split('\n').map(JSON.parse));
    const delivered = events.filter(e => !e.parentID && e.background?.length === 2).length;
    assert.ok(delivered > 0, 'The root never held both dispatches at once');
    console.log(`OpenCode ${version}: the list the rows render from held both child rows, then one after the ` +
      'first release, then none. The first release was paced on `Running agents · 2` and spinners beside ' +
      '`Running · Run ALPHA` and `Running · Run BETA` reaching the accumulated output of the 140-column terminal; whether one frame carried them ' +
      'is not read.');
    console.log(`Each row's model and effort while its first reply is held: ${shown
      .map(([title, model, variant]) => `${title} ${model ?? 'no model row'} ${variant ?? 'no effort'}`).join(', ')}.`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  await withHome(base, process.argv.includes('--concurrent') ? concurrentTrial : trial);
}
