import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';

const handoff = { mode: 'auto', maxTokens: 10000 };
const reminder = sampleReminder({ tokens: 10000, boundary: null }, handoff, null).reason;

export function verify({ id, idle, reads }, requests) {
  assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(idle, [id, id]);
  assert.deepEqual(reads, [id]);
  const turns = requests.filter(r => r.kind !== 'title');
  assert.deepEqual(turns.map(r => r.kind), ['primary', 'primary']);
  const text = m => Array.isArray(m.content) ? m.content.map(p => p.text).join('') : m.content ?? '';
  const occurrences = messages => messages.reduce((total, m) => total + text(m).split(reminder).length - 1, 0);
  assert.deepEqual(turns.map(t => occurrences(t.messages)), [0, 1]);
  const [first, second] = turns.map(t => t.messages.filter(m => m.role === 'user').map(text));
  assert.equal(first.length, 1);
  assert.equal(second.length, 2);
  assert.equal(second[0], first[0]);
  assert.equal(second[1].split(reminder).length, 2);
}

function prepare(dir, cwd) {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd, env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' } });
  mkdirSync(join(cwd, '.aidrian'));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff }, state: { dir: join(dir, 'state') } }));
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { setup } from ${JSON.stringify(new URL('../plugins/aidrian/opencode/bridge.mjs', import.meta.url).href)};
    const reads = [], idle = [];
    const done = Promise.withResolvers();
    const plugin = { id: 'embedded-stop', async setup(ctx) {
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      await setup(ctx, { node: ${JSON.stringify(process.execPath)}, client: { message: { list(query, options) {
        if (!query.cursor) reads.push(query.sessionID);
        return host.message.list(query, options);
      } } } });
      await ctx.session.hook('experimental.idle', ({ sessionID }) => {
        idle.push(sessionID);
        if (idle.length === 2) done.resolve();
      });
    }};
    const host = await OpenCode.create({ plugins: [plugin] });
    try {
      const { id } = await host.sessions.create({ location: { directory: process.cwd() } });
      await host.sessions.prompt({ sessionID: id, text: 'Run the probe' });
      const timer = setTimeout(() => done.reject(Error('Missing reminder turn: ' + JSON.stringify({ idle, reads }))), 20000);
      await done.promise.finally(() => clearTimeout(timer));
      console.log(JSON.stringify({ id, idle, reads }));
    } finally { await host.close(); }
  `;
  return { program, check: verify };
}

if (process.argv[1] === import.meta.filename) {
  await runEmbedded(prepare, { primaryTokens: () => 10000 });
  console.log('Embedded Stop delivered one handoff reminder with one history read.');
}
