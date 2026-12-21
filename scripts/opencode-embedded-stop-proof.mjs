import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { RESUME_TOKENS, handoffStatus, sessionUsage, stopReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { isProofEntry, runEmbedded } from './opencode-embedded-history-proof.mjs';

const reason = mode => sampleReminder({ tokens: 10000, boundary: null }, { mode, maxTokens: 10000 }, null).reason;

export function verify({ id, idle, reads, exits, outcome }, requests, mode = 'auto') {
  assert.deepEqual(exits, mode === 'off' ? [0] : [2, 0]);
  verifyTurns({ id, idle, reads, outcome }, requests, mode);
}

export function verifyTurns({ id, idle, reads, outcome }, requests, mode = 'auto') {
  assert.equal(outcome, 'succeeded');
  assert.ok(['auto', 'ask', 'off'].includes(mode));
  const off = mode === 'off';
  assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(idle, off ? [id] : [id, id]);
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

const prompts = ['Run the probe', 'Continue the probe'];
const costTokens = requests => requests.some(r => r.kind === 'primary') ? 90000 : 1000;

export function verifyCost({ id, idle, reads, exits, outcome, samples, firstIdle, markerText }, requests, control) {
  const handoff = DEFAULTS.session.handoff;
  assert.equal(handoff.mode, 'ask');
  assert.equal(handoff.maxTokens, 0);
  assert.equal(handoff.costRatio, 2);
  assert.equal(handoff.resumeTokens, null);
  assert.equal(RESUME_TOKENS, 44000);
  assert.deepEqual(samples, [[988, 12, 0], [89988, 12, 0]]);
  const history = samples.map(([input_tokens, cache_read_input_tokens], i) => JSON.stringify({
    type: 'assistant', message: { id: `msg_${i}`, model: 'localprobe/probe', usage: { input_tokens, cache_read_input_tokens } },
  })).join('\n');
  const status = handoffStatus(sessionUsage(history), handoff, null);
  assert.equal(status.ratio, 2);
  assert.equal(status.ceiling, null);
  assert.equal(status.byCost, true);
  assert.equal(status.byTokens, false);
  const { reason, marker } = stopReminder(history, handoff, null);
  assert.equal(marker.lastRatio, 2);
  assert.equal(marker.tokens, 0);
  assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  const firstReads = control ? [] : [id];
  assert.deepEqual(firstIdle, { outcome: 'succeeded', reads: firstReads, exits: [0] });
  if (control) {
    assert.equal(markerText, null);
  } else {
    const recorded = JSON.parse(markerText);
    assert.equal(recorded.lastRatio, 2);
    assert.equal(recorded.tokens, 0);
  }
  assert.equal(outcome, 'succeeded');
  assert.deepEqual(exits, control ? [0, 0] : [0, 2, 0]);
  assert.deepEqual(idle, exits.map(() => id));
  assert.deepEqual(reads, control ? [] : [id, id]);
  const turns = requests.filter(r => r.kind !== 'title');
  assert.deepEqual(turns.map(r => r.kind), exits.map(() => 'primary'));
  for (const [i, turn] of turns.entries()) {
    const text = m => Array.isArray(m.content) ? m.content.map(p => p.text).join('') : m.content ?? '';
    const users = turn.messages.filter(m => m.role === 'user').map(text);
    assert.equal(users.length, i + 1);
    prompts.slice(0, i + 1).forEach((prompt, j) => assert.ok(users[j].includes(prompt)));
    const all = turn.messages.map(text).join('\n');
    assert.equal(all.split('This session is long:').length - 1, Number(i === 2));
    if (i === 2) assert.ok(users[2].includes(reason));
  }
}

export function prepareProject(dir, cwd, handoff) {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd, env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' } });
  mkdirSync(join(cwd, '.aidrian'));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff }, state: { dir: join(dir, 'state') } }));
  mkdirSync(join(cwd, 'node_modules'), { recursive: true });
  symlinkSync(new URL('../plugins/aidrian/', import.meta.url), join(cwd, 'node_modules/aidrian'), 'dir');
}

function prepare(dir, cwd, mode) {
  const control = mode === 'control';
  const cost = control || mode === 'cost';
  const handoff = cost ? undefined : { mode, maxTokens: 10000 };
  const expected = { auto: 2, ask: 2, off: 1, cost: 3, control: 2 }[mode];
  prepareProject(dir, cwd, handoff);
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { lstatSync, readFileSync } from 'node:fs';
    import { stopMarkerPath } from ${JSON.stringify(new URL('../plugins/aidrian/lib/session-length.mjs', import.meta.url).href)};
    ${control ? "import plugin from 'aidrian';" : "import { createEmbeddedPlugin } from 'aidrian/embedded';"}
    process.env.AIDRIAN_NODE = ${JSON.stringify(process.execPath)};
    process.env.AIDRIAN_OPENCODE_TRACE = ${JSON.stringify(join(dir, 'stop.trace'))};
    const reads = [], idle = [];
    ${control ? '' : `const plugin = createEmbeddedPlugin((query, options) => {
      if (!query.cursor) reads.push(query.sessionID);
      return host.message.list(query, options);
    });`}
    const observer = { id: 'embedded-stop', async setup(ctx) {
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      await ctx.session.hook('experimental.idle', ({ sessionID }) => {
        idle.push(sessionID);
      });
    }};
    const host = await OpenCode.create({ plugins: [plugin, observer] });
    try {
      const { id } = await host.sessions.create({ location: { directory: process.cwd() } });
      async function prompt(text, count) {
        await host.sessions.prompt({ sessionID: id, text });
        for (let attempt = 0; attempt < 200; attempt++) {
          const { data } = await host.message.list({ sessionID: id, order: 'asc', limit: 20 });
          const last = data.at(-1);
          const replies = data.filter(m => m.type === 'assistant');
          if (idle.length === count && last?.type === 'idle' && replies.length === count) {
            if (last.outcome !== 'succeeded') throw Error('Unsuccessful idle: ' + last.outcome);
            return { outcome: last.outcome, replies };
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Missing persisted idle: ' + JSON.stringify({ idle, reads }));
      }
      const stopExits = () => readFileSync(process.env.AIDRIAN_OPENCODE_TRACE, 'utf8').trim().split('\\n')
        .map(line => JSON.parse(line)).filter(row => row.step === 'run' && row.script === 'hook-stop.mjs')
        .map(row => row.status);
      const prompts = ${JSON.stringify(prompts)};
      let firstIdle, markerText;
      if (${cost}) {
        const { outcome } = await prompt(prompts[0], 1);
        firstIdle = { outcome, reads: [...reads], exits: stopExits() };
      }
      const { outcome, replies } = await prompt(prompts[${Number(cost)}], ${expected});
      const samples = replies.slice(0, 2).map(({ tokens: t }) => [t.input, t.cache.read, t.cache.write]);
      if (${cost}) {
        const file = stopMarkerPath(id);
        if (!file) throw Error('Missing root marker path');
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (stat && !stat.isFile()) throw Error('Invalid root marker');
        markerText = stat ? readFileSync(file, 'utf8') : null;
      }
      console.log(JSON.stringify({ id, idle, reads, exits: stopExits(), outcome, samples, firstIdle, markerText }));
    } finally { await host.close(); }
  `;
  if (cost) return { program, check: (result, requests) => verifyCost(result, requests, control) };
  return { program, check: (result, requests) => verify(result, requests, mode) };
}

if (isProofEntry(import.meta)) {
  for (const mode of ['auto', 'ask', 'off']) {
    await runEmbedded((dir, cwd) => prepare(dir, cwd, mode), { primaryTokens: () => 10000 });
    console.log('Verified embedded Stop handoff mode: ' + mode);
  }
  for (const mode of ['cost', 'control']) {
    await runEmbedded((dir, cwd) => prepare(dir, cwd, mode), { primaryTokens: costTokens });
    console.log('Verified embedded Stop cost trial: ' + mode);
  }
}
