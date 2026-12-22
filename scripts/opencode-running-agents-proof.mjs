// Opt-in macOS trial. Only the PTY reader can acknowledge the rendered row.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { driver, runTerminal, withHome } from './opencode-attended-proof.mjs';
import { configure, fixture } from './opencode-child-background-proof.mjs';
import { checkParents } from './opencode-proof.mjs';

export const terminal = driver(String.raw`[
    (b"CockpitTrial", b""),
    (re.compile(r"Running agents · 1(?=\s)".encode()), b""),
    (re.compile(r"◐ Run WORKER(?=\s)".encode()), lambda: open("rendered", "x").close()),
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
    console.log(`OpenCode ${version}: Running agents · 1, ◐ Run WORKER, child and root idle.`);
  } finally {
    abort.abort();
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  await withHome(base, trial);
}
