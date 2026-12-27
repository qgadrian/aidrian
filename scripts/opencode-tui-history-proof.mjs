// Opt-in macOS proof, in a disposable standalone terminal.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';
import { usage } from '../plugins/aidrian-opencode-mod/profile-outcomes.mjs';
import { model, verifyHistory } from './opencode-compaction-proof.mjs';
import { configureHistory, verify } from './opencode-live-history-proof.mjs';
import { driver, runTerminal, ShutdownUnconfirmed, withHome } from './opencode-attended-proof.mjs';
import { failedStage, stage } from './opencode-proof-stage.mjs';

const stages = new Map([[41, 'startup'], [42, 'history readiness'], [43, 'palette'], [44, 'result']]);

export class TerminalFailure extends Error {}

export function historyFailure(error) {
  if (error instanceof ShutdownUnconfirmed) return 'Shutdown unconfirmed; retained disposable home.';
  const failed = error instanceof TerminalFailure ? stages.get(error.cause?.code) : failedStage(error);
  if (failed) return `OpenCode terminal history proof failed at ${failed}.`;
  return 'OpenCode terminal history proof failed.';
}

// Each write clears the driver's output buffer. The query cannot echo the full result label.
export const estimateTerminal = driver(String.raw`[
    (b"HistoryTrial", b""), (b"HistoryReady", b"\x10"),
    (b"Search commands", b"estimate handoff cost"),
    (b"Aidrian: Estimate handoff cost", b"\r"),
    (b"Handoff estimate", b""),
    (re.compile(rb"Context tokens: first 42, latest 17(?=\s)"), b""),
    (re.compile(r"Calls: 2 · Compactions: 1(?=\s)".encode()), b""),
    (b"Recorded root replies (tokens):", b""),
    (re.compile(rb"Uncached input: 41(?=\s)"), b""),
    (re.compile(rb"Output incl\. reasoning: 8(?=\s)"), b""),
    (re.compile(rb"Cache read: 18(?=\s)"), b""),
    (re.compile(rb"Cache write: 0(?=\s)"), b"")
]`, [41, 42, 43, 43, 44, 44, 44, 44, 44, 44, 44, 44]);

// Count at receipt, before body parsing or the history checks that exclude title traffic.
export function watchRequests(server, result) {
  let extra = 0;
  server.on('request', () => {
    if (existsSync(result)) extra++;
  });
  return () => assert.equal(extra, 0, 'Unexpected HTTP traffic after history was saved');
}

export async function probe(ctx, directory) {
  const location = ctx.location ?? ctx.data.location.default();
  if (location.directory !== directory) throw Error();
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
  if (ctx.ui.router.current().sessionID !== sessionID || ctx.data.session.status(sessionID) !== 'idle') throw Error();
  const { tokens, cost } = ctx.data.session.get(sessionID);
  return { version: ctx.app.version, sessionID, pages, text, cancelled, counters: { tokens, cost } };
}

export function verifyConversation(rows, kinds, terminalVersion) {
  return stage('the conversation rows', async () => {
    await verify(rows, kinds);
    assert.equal(terminalVersion, rows[0].version);
    return rows[0].version;
  });
}

export async function readConversation(dir, requests) {
  const [rows, result] = stage('reading the evidence files', () => [
    readFileSync(join(dir, 'rows'), 'utf8').trim().split('\n').map(JSON.parse),
    JSON.parse(readFileSync(join(dir, 'result'), 'utf8')),
  ]);
  const version = await verifyConversation(rows, requests.map(r => r.kind), result?.version);
  return { rows, result, version };
}

export function verifyCounters(counters) {
  const { input, output, reasoning, cache } = counters.tokens;
  assert.deepEqual([input, output, reasoning, cache.read, cache.write], [41 + 91, 8 + 11, 0, 18, 0]);
  assert.deepEqual(usage(counters), { tokens: 67 + 102, cost: 0 });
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
      const mod = fileURLToPath(new URL('../plugins/aidrian-opencode-mod', import.meta.url));
      writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({ plugins: [
        { package: mod, options: { providerUsage: { enabled: false } } },
      ] }));
      const source = new URL('../plugins/aidrian/lib/hosts/opencode-transcript.mjs', import.meta.url);
      const resultFile = join(dir, 'result');
      const checkRequests = watchRequests(server, resultFile);
      writeFileSync(join(plugin, 'tui.ts'), `
        import { writeFileSync } from 'node:fs';
        import { readClientUsage } from ${JSON.stringify(fileURLToPath(source))};
        ${probe.toString()}
        export default { id: 'terminal-history', setup(ctx) {
          setTimeout(() => probe(ctx, ${JSON.stringify(dir)})
            .then(result => {
              writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(result));
              ctx.ui.toast.show({ message: 'HistoryReady', variant: 'success' });
            }).catch(() => {}), 1000);
        } };
      `);
      await runTerminal(dir, estimateTerminal).catch(cause => {
        throw new TerminalFailure('Terminal failed', { cause });
      });
      stage('requests after the saved history', checkRequests);
      const { rows, result, version } = await readConversation(dir, requests);
      const { sessionID, pages, text, cancelled, counters } = result;
      stage('the session counters', () => verifyCounters(counters));
      stage('the history pages', () => {
        assert.equal(sessionID, rows[0].sessionID);
        assert.equal(cancelled, true);
        assert.deepEqual(pages, [1, 1, 1, 1, 1, 1, 0]);
      });
      stage('the history text', () => {
        verifyHistory(text, requests);
        assert.equal(JSON.parse(text.split('\n')[1]).boundary, rows[0].data[0].id);
      });
      console.log(`OpenCode ${version}: ${pages.length} live pages, and from the result file the estimate's ` +
        'contexts 42 → 17 and two calls across one compaction. Those lines reaching accumulated output is how ' +
        'the trial waits for the result; that the panel displayed them is not read.');
      console.log('Session: 169 tokens including 102 summary tokens, reported cost 0.');
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) run().catch(error => {
  console.error(historyFailure(error));
  process.exitCode = 1;
});
