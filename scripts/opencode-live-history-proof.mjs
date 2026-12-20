// Opt-in macOS counterexample: equal idle context reads can both omit a completed primary request.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkParents } from './opencode-proof.mjs';
import { model } from './opencode-compaction-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';
import { readTranscript } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';
import { sessionUsage } from '../plugins/aidrian/lib/session-length.mjs';

export async function verify(rows, kinds) {
  assert.deepEqual(kinds.filter(kind => kind !== 'title'), ['primary', 'compaction', 'primary']);
  assert.equal(rows.length, 4);
  const [first, repeat, last, again] = rows;
  const version = proofVersion(first.version);
  assert.deepEqual(first, repeat);
  assert.deepEqual(last, again);
  assert.equal(first.sessionID, last.sessionID);
  for (const row of rows) {
    assert.equal(row.version, version);
    assert.equal(row.id, row.sessionID);
    assert.deepEqual(row.data.map(m => m.type), row === first || row === repeat ?
      ['compaction'] : ['compaction', 'synthetic', 'assistant']);
    assert.equal(row.data[0].status, 'completed');
    assert.equal(row.data[0].id, first.data[0].id);
  }
  // Deliberately give the context suffix a synthetic end cursor to measure the loss.
  // The plugin supplies no cursor or assurance of completeness. Never use this as a history source.
  const text = await readTranscript({ sessionID: last.sessionID, readPage: () => ({ data: last.data, cursor: { next: null } }) });
  assert.ok(text);
  const { calls, first: initial, last: final, compactions } = sessionUsage(text);
  assert.deepEqual([calls, initial, final, compactions], [1, 17, 17, 1]);
  assert.equal(last.data.at(-1).tokens.output, 5);
}

export function configureHistory(dir, baseURL) {
    const file = name => path.join(dir, name);
    writeFileSync(file('opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe', provider: {
      localprobe: { npm: '@ai-sdk/openai-compatible', options: { baseURL, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } },
    } }));
    installObserver(file);
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-history-'));
  const file = name => path.join(dir, name);
  const requests = [];
  const server = model(requests);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
    configureHistory(dir, baseURL);
    await launch(dir, file, requests);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

function installObserver(file) {
    writeFileSync(file('package.json'), JSON.stringify({ name: 'history-proof', type: 'module', exports: { '.': './server.mjs' } }));
    writeFileSync(file('server.mjs'), `
      import { appendFileSync } from 'node:fs';
      export default { id: 'history-proof', async setup(ctx) {
        await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
        let requested = false;
        await ctx.session.hook('context', async ({ sessionID }) => {
          if (requested) return;
          requested = true;
          await ctx.session.compact({ sessionID });
        });
        let continued = false;
        await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
          for (let i = 0; i < 2; i++) {
            const data = await ctx.session.context({ sessionID });
            const session = await ctx.session.get({ sessionID });
            appendFileSync(${JSON.stringify(file('rows'))}, JSON.stringify({
              version: ctx.app.version, sessionID, id: session.id,
              history: [typeof ctx.message?.list, typeof ctx.client?.message?.list, typeof ctx.session.message?.list],
              data: data.map(({id, type, tokens, status, model}) => ({id, type, tokens, status,
                model: model && { providerID: model.providerID, id: model.id }}))
            }) + '\\n');
          }
          if (continued) return;
          continued = true;
          await ctx.session.synthetic({ sessionID, text: 'Continue the probe' });
        });
      } };
    `);
}

async function launch(dir, file, requests) {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: file('state'),
      XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
    await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, 'opencode', 'run', '--standalone',
      '-m', 'localprobe/probe', 'Run the probe'], { cwd: dir, env, timeout: 45000 });
    const rows = readFileSync(file('rows'), 'utf8').trim().split('\n').map(JSON.parse);
    await verify(rows, requests.map(r => r.kind));
    console.log('Server message.list, client.message.list and session.message.list:', rows[0].history);
    console.log(`OpenCode ${rows[0].version}: both idle read pairs agreed; context omitted the first of two primary requests.`);
}

if (process.argv[1] === import.meta.filename) run().catch(() => {
  console.error('OpenCode live history proof failed.');
  process.exitCode = 1;
});
