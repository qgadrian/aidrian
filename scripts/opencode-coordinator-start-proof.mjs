// Opt-in macOS trial. Only the standalone terminal loads the cockpit and bridge.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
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

export function verify(agent, { version, rows }, requests) {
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
  // The last two rows come from saving a project default while the original root is on screen.
  const returned = snapshot(source, roots);
  assert.deepEqual(rows, [unchanged, unchanged, snapshot(fresh, roots), returned, returned,
    { project: 'inherit', personal: null }]);
  return proofVersion(version);
}

// Serialized into the disposable wrapper. Only observe the cockpit's real confirmation result.
export function watchConfirmation(ctx, settled) {
  const replace = (target, key, value) => new Proxy(target, {
    get: (object, name) => name === key ? value : Reflect.get(object, name),
  });
  const dialog = ctx.ui.dialog;
  const watched = replace(dialog, 'confirm', async options => {
    const result = await dialog.confirm(options);
    if (options.title === 'Start a new orchestrator session?') settled(result === true);
    return result;
  });
  return replace(ctx, 'ui', replace(ctx.ui, 'dialog', watched));
}

// Read stored selections, not sidebar labels.
async function observe(ctx, agent, model, confirmations) {
  const location = ctx.location ?? ctx.data.location.default();
  proofVersion(ctx.app.version);
  if (location.directory !== process.cwd()) throw new Error('Unexpected host');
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
  await until(() => confirmations.length > 0);
  if (confirmations.length !== 1 || confirmations[0]) throw new Error('Expected cancellation');
  const cancel = await snapshot();
  ctx.keymap.dispatch('aidrian.settings');
  await until(() => {
    const route = ctx.ui.router.current();
    return route.type === 'session' && route.sessionID !== source.id;
  });
  if (confirmations.length !== 2 || !confirmations[1]) throw new Error('Expected confirmation');
  const rows = [before, cancel, await snapshot(), await back()];
  // Saving a default writes terminal preferences only. The root on screen must stay as it is.
  const [saved] = ctx.storage.store('preferences', { initial: { cockpit: {}, projects: {} } });
  if (saved.selections || saved.personal) throw new Error('Expected no saved default');
  ctx.keymap.dispatch('aidrian.settings');
  await until(() => saved.selections?.[location.directory] != null);
  if (confirmations.length !== 2) throw new Error('Saving a default asked to start a session');
  return [...rows, await snapshot(),
    { project: saved.selections[location.directory], personal: saved.personal ?? null }];
}

export const terminal = driver(String.raw`[
  (b"Start orchestrator session", b"\x1b[B\x1b[B\x1b[B\r"),
  (b"Start a new orchestrator session", b"\x1b"),
  (b"Start orchestrator session", b"\x1b[B\x1b[B\x1b[B\r"),
  (b"Start a new orchestrator session", lambda: (time.sleep(.5),os.write(fd,b"\r"))),
  (b"Model profiles", b"\x1b[B\x1b[B\r"),
  (b"Model profiles \xc2\xb7 Default", b"\r"),
  (b"Assignments \xc2\xb7 inherit", b"\r"),
  (b"Use inherit", b"\x1b[B\x1b[B\r"),
  (b"TrialComplete", b"")]`);

export function configure(dir, agent, port) {
  const plugins = join(import.meta.dirname, '../plugins');
  const plugin = join(dir, 'config/opencode/trial');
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
    plugins: [{ package: plugin, options: { providerUsage: { enabled: false } } }],
  }));
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({
    name: 'trial', type: 'module', exports: { './tui': './tui.ts' },
  }));
  writeFileSync(join(plugin, 'tui.ts'), `
    import { writeFileSync } from 'node:fs';
    import cockpit from ${JSON.stringify(join(plugins, 'aidrian-opencode-mod/tui.tsx'))};
    ${watchConfirmation.toString()}
    import assert from 'node:assert/strict';
    ${proofVersion.toString()}
    ${observe.toString()}
    export default { id: cockpit.id, setup(ctx) {
      const confirmations = [];
      const dispose = cockpit.setup(watchConfirmation(ctx, result => confirmations.push(result)));
      setTimeout(async () => {
        const rows = await observe(ctx, ${JSON.stringify(agent)}, ${JSON.stringify(model)}, confirmations);
        writeFileSync('events', JSON.stringify({ version: ctx.app.version, rows }));
        ctx.ui.toast.show({ message: 'TrialComplete' });
      }, 1000);
      return dispose;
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
  return verify(agent, JSON.parse(readFileSync(join(dir, 'events'), 'utf8')), requests);
}

if (isProofEntry(import.meta)) {
  assert.ok(!process.env.AIDRIAN_TEST_STATE, 'Run directly without test-state cleanup to retain an unconfirmed home.');
  const base = realpathSync(tmpdir());
  checkParents(base);
  for (const agent of ['build', 'plan']) {
    try {
      const version = await withHome(base, dir => trial(dir, agent));
      console.log(`OpenCode ${version} ${agent}: cancellation, coordinator launch, return and a saved project default passed; zero model requests.`);
    } catch (error) {
      const reason = error instanceof ShutdownUnconfirmed ? error.message : error.name;
      console.error(`${agent}: coordinator proof failed (${reason}).`);
      process.exitCode = 1;
      break;
    }
  }
}
