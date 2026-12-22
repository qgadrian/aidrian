// Opt-in macOS trial. Only the standalone terminal loads the cockpit and bridge.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { checkParents } from './opencode-proof.mjs';
import { driver, runTerminal, ShutdownUnconfirmed, withHome } from './opencode-attended-proof.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';

const model = { providerID: 'localprobe', id: 'probe' };

export function verify(agent, rows, requests) {
  assert.ok(['build', 'plan'].includes(agent));
  assert.equal(requests, 0);
  const source = rows[0]?.route?.sessionID;
  const fresh = rows[2]?.route?.sessionID;
  for (const id of [source, fresh]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(source, fresh);
  const stored = { ...model, variant: 'default' };
  const original = { id: source, agent, model: stored, messages: 0 };
  const roots = [original, { id: fresh, agent: coordinator, model: stored, messages: 0 }];
  const snapshot = (sessionID, sessions) => ({ route: { type: 'session', sessionID }, sessions });
  const unchanged = snapshot(source, [original]);
  assert.deepEqual(rows, [unchanged, unchanged, snapshot(fresh, roots), snapshot(source, roots)]);
}

// Serialized into the isolated terminal plugin. Read stored selections, not sidebar labels.
async function observe(ctx, agent, model, cancelled) {
  const location = ctx.location ?? ctx.data.location.default();
  if (location.directory !== process.cwd() || ctx.app.version !== '2.6.6') throw new Error('Unexpected host');
  const { session } = ctx.client;
  const source = await session.create({ location, agent, model, title: 'SourceRoot' });
  async function until(ready) {
    for (let i = 0; i < 160; i++) {
      if (ready()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Transition timed out');
  }
  async function snapshot() {
    const sessions = [];
    const page = await session.list({ limit: 3 });
    for (const { id } of page.data) {
      const item = await session.get({ sessionID: id });
      if (item.id !== id || item.parentID != null || item.fork != null || item.revert != null ||
          item.location.directory !== location.directory) throw new Error('Unexpected root');
      await ctx.data.session.message.sync(id);
      sessions.push({ id, agent: item.agent, model: item.model, messages: ctx.data.session.message.list(id).length });
    }
    sessions.sort((a, b) => Number(b.id === source.id) - Number(a.id === source.id));
    return { route: { ...ctx.ui.router.current() }, sessions };
  }
  async function back() {
    ctx.ui.router.navigate({ type: 'session', sessionID: source.id });
    await ctx.data.session.sync(source.id);
    await until(() => ctx.ui.router.current().sessionID === source.id);
    return snapshot();
  }
  const before = await back();
  ctx.keymap.dispatch('aidrian.settings');
  await until(cancelled);
  const cancel = await snapshot();
  ctx.keymap.dispatch('aidrian.settings');
  await until(() => {
    const route = ctx.ui.router.current();
    return route.type === 'session' && route.sessionID !== source.id;
  });
  return [before, cancel, await snapshot(), await back()];
}

// Sending Escape clears the driver's buffer. Require a new source redraw before reopening.
export const terminal = driver(String.raw`[
  (b"Start orchestrator session", b"\x1b[B\x1b[B\x1b[B\r"),
  (b"Start a new orchestrator session", b"\x1b"),
  (b"SourceRoot", lambda: open("cancelled","x").close()),
  (b"Start orchestrator session", b"\x1b[B\x1b[B\x1b[B\r"),
  (b"Start a new orchestrator session", lambda: (time.sleep(.5),os.write(fd,b"\r"))),
  (b"TrialComplete", b"")]`);

export function configure(dir, agent, port) {
  const plugins = join(import.meta.dirname, '../plugins');
  const plugin = join(dir, 'config/opencode/plugins/trial');
  mkdirSync(plugin, { recursive: true });
  const { agents } = agentSnippet(['aidrian-orchestrator', 'aidrian-explorer']);
  agents[coordinator] = { ...agents['aidrian-orchestrator'], mode: 'primary' };
  delete agents['aidrian-orchestrator'];
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({
    agents, plugins: [{ package: join(plugins, 'aidrian'), options: { orchestration: true } }],
    model: 'localprobe/fallback', provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { fallback: { name: 'fallback', tool_call: true }, probe: { name: 'probe', tool_call: true } } } },
  }));
  writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({
    plugins: [{ package: join(plugins, 'aidrian-opencode-mod'), options: { providerUsage: { enabled: false } } }],
  }));
  writeFileSync(join(plugin, 'tui.ts'), `
    import { existsSync, writeFileSync } from 'node:fs';
    ${observe.toString()}
    export default { id: 'trial', setup(ctx) {
      setTimeout(async () => {
        const rows = await observe(ctx, ${JSON.stringify(agent)}, ${JSON.stringify(model)}, () => existsSync('cancelled'));
        writeFileSync('events', JSON.stringify(rows));
        ctx.ui.toast.show({ message: 'TrialComplete' });
      }, 1000);
    } };
  `);
}

async function trial(dir, agent) {
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    res.writeHead(500).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    configure(dir, agent, server.address().port);
    await runTerminal(dir, terminal);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  const rows = JSON.parse(readFileSync(join(dir, 'events'), 'utf8'));
  verify(agent, rows, requests);
}

if (isProofEntry(import.meta)) {
  assert.ok(!process.env.AIDRIAN_TEST_STATE, 'Run directly without test-state cleanup to retain an unconfirmed home.');
  const base = realpathSync(tmpdir());
  checkParents(base);
  for (const agent of ['build', 'plan']) {
    try {
      await withHome(base, dir => trial(dir, agent));
      console.log(`${agent}: cancellation, coordinator launch and return passed; zero model requests.`);
    } catch (error) {
      const reason = error instanceof ShutdownUnconfirmed ? error.message : error.name;
      console.error(`${agent}: coordinator proof failed (${reason}).`);
      process.exitCode = 1;
      break;
    }
  }
}
