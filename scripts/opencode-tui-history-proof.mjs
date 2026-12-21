// Opt-in macOS proof, in a disposable standalone terminal.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';
import { model, verifyHistory } from './opencode-compaction-proof.mjs';
import { configureHistory, verify } from './opencode-live-history-proof.mjs';
import { runTerminal, withHome } from './opencode-attended-proof.mjs';

async function probe(ctx, directory) {
  const location = ctx.location ?? ctx.data.location.default();
  if (ctx.app.version !== '2.6.6' || location.directory !== directory) throw Error();
  const root = await ctx.client.session.create({ location, title: 'HistoryTrial' });
  if (root.location.directory !== directory || root.parentID != null) throw Error();
  const sessionID = root.id;
  await ctx.client.session.prompt({ sessionID, text: 'Run the probe' });
  for (let i = 0; i < 70; i++) {
    await ctx.data.session.message.sync(sessionID);
    const messages = ctx.data.session.message.list(sessionID);
    if (messages.at(-1)?.type === 'idle' && messages.filter(m => m.type === 'assistant').length === 2) break;
    if (i === 69) throw Error('Missing final idle');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const pages = [];
  const cancelled = await ctx.client.message.list({ sessionID, limit: 1, order: 'asc' },
    { signal: AbortSignal.abort() }).then(() => false, () => true);
  const text = await readClientUsage({ message: { async list(query, options) {
    if (query.sessionID !== sessionID) throw Error();
    const page = await ctx.client.message.list({ ...query, limit: 1 }, options);
    pages.push(page.data.length);
    return page;
  } } }, sessionID);
  ctx.ui.router.navigate({ type: 'session', sessionID });
  await ctx.data.session.sync(sessionID);
  let estimate;
  await handoffEstimate({
    client: ctx.client, data: ctx.data,
    ui: { router: ctx.ui.router, dialog: { alert({ message }) { estimate = message; } } },
  }).run();
  if (!estimate?.startsWith('Context tokens: first 42, latest 17\nCalls: 2 · Compactions: 1\n')) throw Error();
  return { sessionID, pages, text, cancelled };
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const requests = [];
  const server = model(requests, { cached: true });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await withHome(base, async dir => {
      configureHistory(dir, `http://127.0.0.1:${server.address().port}/v1`);
      const plugin = join(dir, 'config/opencode/plugins/history');
      mkdirSync(plugin, { recursive: true });
      const source = new URL('../plugins/aidrian/lib/hosts/opencode-transcript.mjs', import.meta.url);
      writeFileSync(join(plugin, 'tui.ts'), `
        import { writeFileSync } from 'node:fs';
        import { readClientUsage } from ${JSON.stringify(fileURLToPath(source))};
        import { handoffEstimate } from ${JSON.stringify(fileURLToPath(new URL('../plugins/aidrian-opencode-mod/handoff-estimate.mjs', import.meta.url)))};
        ${probe.toString()}
        export default { id: 'terminal-history', setup(ctx) {
          setTimeout(() => probe(ctx, ${JSON.stringify(dir)})
            .then(result => writeFileSync(${JSON.stringify(join(dir, 'result'))}, JSON.stringify(result)))
            .catch(() => {})
            .finally(() => ctx.ui.toast.show({ message: 'TrialComplete', variant: 'success' })), 1000);
        } };
      `);
      await runTerminal(dir);
      const rows = readFileSync(join(dir, 'rows'), 'utf8').trim().split('\n').map(JSON.parse);
      await verify(rows, requests.map(r => r.kind));
      const { sessionID, pages, text, cancelled } = JSON.parse(readFileSync(join(dir, 'result'), 'utf8'));
      assert.equal(sessionID, rows[0].sessionID);
      assert.equal(cancelled, true);
      assert.deepEqual(pages, [1, 1, 1, 1, 1, 1, 0]);
      verifyHistory(text, requests);
      assert.equal(JSON.parse(text.split('\n')[1]).boundary, rows[0].data[0].id);
      console.log(`OpenCode 2.6.6: ${pages.length} live pages, two primary requests across one compaction.`);
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

run().catch(error => {
  console.error(error.message.startsWith('Shutdown unconfirmed;') ? error.message : 'OpenCode terminal history proof failed.');
  process.exitCode = 1;
});
