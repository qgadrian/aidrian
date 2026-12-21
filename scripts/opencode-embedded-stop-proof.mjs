import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';

const reason = mode => sampleReminder({ tokens: 10000, boundary: null }, { mode, maxTokens: 10000 }, null).reason;

export function verify({ id, idle, reads, exits, outcome }, requests, mode = 'auto') {
  assert.equal(outcome, 'succeeded');
  assert.ok(['auto', 'ask', 'off'].includes(mode));
  const off = mode === 'off';
  assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(idle, off ? [id] : [id, id]);
  assert.deepEqual(exits, off ? [0] : [2, 0]);
  assert.deepEqual(reads, [id]);
  const turns = requests.filter(r => r.kind !== 'title');
  assert.deepEqual(turns.map(r => r.kind), off ? ['primary'] : ['primary', 'primary']);
  const text = m => Array.isArray(m.content) ? m.content.map(p => p.text).join('') : m.content ?? '';
  for (const candidate of ['auto', 'ask']) {
    const reminder = reason(candidate);
    const occurrences = messages => messages.reduce((total, m) => total + text(m).split(reminder).length - 1, 0);
    assert.deepEqual(turns.map(t => occurrences(t.messages)), off ? [0] : [0, Number(candidate === mode)]);
  }
  const [first, second] = turns.map(t => t.messages.filter(m => m.role === 'user').map(text));
  assert.equal(first.length, 1);
  if (off) return;
  assert.equal(second.length, 2);
  assert.equal(second[0], first[0]);
  assert.equal(second[1].split(reason(mode)).length, 2);
}

function prepare(dir, cwd, mode) {
  const handoff = { mode, maxTokens: 10000 };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd, env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' } });
  mkdirSync(join(cwd, '.aidrian'));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff }, state: { dir: join(dir, 'state') } }));
  mkdirSync(join(cwd, 'node_modules'), { recursive: true });
  symlinkSync(new URL('../plugins/aidrian/', import.meta.url), join(cwd, 'node_modules/aidrian'), 'dir');
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { readFileSync } from 'node:fs';
    import { createEmbeddedPlugin } from 'aidrian/embedded';
    process.env.AIDRIAN_NODE = ${JSON.stringify(process.execPath)};
    process.env.AIDRIAN_OPENCODE_TRACE = ${JSON.stringify(join(dir, 'stop.trace'))};
    const reads = [], idle = [];
    const done = Promise.withResolvers();
    const plugin = createEmbeddedPlugin((query, options) => {
      if (!query.cursor) reads.push(query.sessionID);
      return host.message.list(query, options);
    });
    const observer = { id: 'embedded-stop', async setup(ctx) {
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      await ctx.session.hook('experimental.idle', ({ sessionID }) => {
        idle.push(sessionID);
        if (idle.length === ${mode === 'off' ? 1 : 2}) done.resolve();
      });
    }};
    const host = await OpenCode.create({ plugins: [plugin, observer] });
    try {
      const { id } = await host.sessions.create({ location: { directory: process.cwd() } });
      await host.sessions.prompt({ sessionID: id, text: 'Run the probe' });
      const timer = setTimeout(() => done.reject(Error('Missing reminder turn: ' + JSON.stringify({ idle, reads }))), 20000);
      await done.promise.finally(() => clearTimeout(timer));
      let outcome;
      for (let attempt = 0; attempt < 100; attempt++) {
        const { data } = await host.message.list({ sessionID: id, order: 'asc', limit: 20 });
        const last = data.at(-1);
        if (last?.type === 'idle' && data.filter(m => m.type === 'assistant').length === ${mode === 'off' ? 1 : 2}) {
          outcome = last.outcome;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!outcome) throw Error('Missing persisted final idle');
      const exits = readFileSync(process.env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\\n')
        .map(line => JSON.parse(line)).filter(row => row.step === 'run' && row.script === 'hook-stop.mjs')
        .map(row => row.status);
      console.log(JSON.stringify({ id, idle, reads, exits, outcome }));
    } finally { await host.close(); }
  `;
  return { program, check: (result, requests) => verify(result, requests, mode) };
}

if (process.argv[1] === import.meta.filename) {
  for (const mode of ['auto', 'ask', 'off']) {
    await runEmbedded((dir, cwd) => prepare(dir, cwd, mode), { primaryTokens: () => 10000 });
    console.log('Verified embedded Stop handoff mode: ' + mode);
  }
}
