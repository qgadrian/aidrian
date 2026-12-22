import './test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { isProofEntry, runEmbedded } from './opencode-embedded-history-proof.mjs';
import { stream } from './opencode-proof.mjs';

const agent = 'aidrian-architect';
const description = 'Review fixture architecture';

export function originalMarker(text, folder) {
  return text.includes('The hook will not write it.') && text.includes(`\`${folder}/initial-architect.json\``) &&
    text.match(/[\w-]+-architect\.json/gu)?.length === 1;
}

export function receipt(text, child) {
  const prefix = `<background-result kind="subagent" sessionID="${child}" state=`;
  const suffix = ` description="${description}">\n`;
  if (text === `${prefix}"completed"${suffix}FRESH\n</background-result>`) return 'fresh';
  const start = `${prefix}"cancelled"${suffix}`;
  const end = '\n</background-result>';
  if (text.startsWith(start) && text.endsWith(end) &&
      !/<background-result|DRAFT|FRESH/u.test(text.slice(start.length, -end.length))) return 'cancelled';
  return 'unexpected';
}

export function verify({ root, child, launches, interrupted, events, turns, traffic, files }) {
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(launches, [[root, child, false, false], [root, child, true, true]]);
  assert.equal(interrupted, true);
  assert.deepEqual(events, [child]);
  const [first, second] = turns.at(-1);
  for (const id of [first, second]) assert.match(id, /^msg_\w+$/u);
  assert.notEqual(first, second);
  assert.deepEqual(turns, [[first], [first, second]]);
  assert.deepEqual(traffic, [
    [child, 'initial'], [child, 'original marker'], [root, 'cancelled', child],
    [root, 'resume'], [child, 'replacement'], [child, 'original marker'], [root, 'fresh', child],
  ]);
  assert.equal(files, 0);
}

// Runs inside the disposable SDK host. Only a verified launch can unlock the interrupt.
async function trial({ agent, prompts, node }) {
  const events = [], launches = [], turns = [];
  let root, child, context, interrupted, finished = false;
  const plugin = { id: 'interrupted-correction', async setup(ctx) {
    context = ctx;
    await ctx.session.hook('http.request', e => {
      e.request.headers.set('x-proof-kind', e.kind);
      e.request.headers.set('x-proof-correlation', e.sessionID);
    });
    await setup(ctx, { node, guards: [...GUARDS,
      { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }] });
    await ctx.session.hook('experimental.idle', ({ sessionID }) => {
      if (sessionID === root && child && existsSync(`fresh-${child}`)) finished = true;
    });
    void (async () => {
      for await (const event of ctx.event.subscribe()) {
        if (event.type === 'session.execution.interrupted') events.push(event.data.sessionID);
      }
    })();
    await ctx.tool.hook('execute.after', async ({ tool, sessionID, input, result, status }) => {
      if (tool !== 'subagent') return;
      const resumed = Object.hasOwn(input, 'sessionID');
      const id = result.output.sessionID;
      const info = await ctx.session.get({ sessionID: id });
      if (sessionID !== root || id === root || !/^ses_[a-zA-Z0-9]+$/u.test(id) || info.id !== id ||
          info.parentID !== root || info.agent !== agent || input.agent !== agent ||
          input.prompt !== prompts[Number(resumed)] || status !== 'completed' ||
          result.output.status !== 'running' || result.metadata.status !== 'running' ||
          result.metadata.sessionID !== id || (resumed && (input.sessionID !== child || id !== child))) {
        launches.push(false);
        return;
      }
      const history = await ctx.session.context({ sessionID });
      launches.push([sessionID, id, resumed, history.some(m => m.type === 'compaction' && m.status === 'completed')]);
      if (!resumed && launches.length === 1) child = id;
    });
  } };
  async function until(ready) {
    for (let i = 0; i < 200; i++) {
      if (ready()) return;
      await Bun.sleep(50);
    }
    throw Error('Missing fixture evidence');
  }
  async function snapshot() {
    const messages = await context.session.context({ sessionID: child });
    turns.push(messages.filter(m => m.type === 'user').map(m => m.id));
  }
  const host = await OpenCode.create({ plugins: [plugin], database: { path: `${process.cwd()}/../sessions.sqlite` } });
  try {
    root = (await host.sessions.create({ location: { directory: process.cwd() } })).id;
    await host.sessions.prompt({ sessionID: root, text: 'ROOT' });
    await until(() => child && launches.length === 1 && existsSync(`held-${child}`));
    await snapshot();
    if (turns[0].length !== 1) throw Error('Ambiguous child turn');
    ({ interrupted } = await host.sessions.interrupt({ sessionID: child }));
    if (interrupted !== true) throw Error('Interrupt not acknowledged');
    await until(() => events.includes(child) && existsSync(`cancelled-${child}`));
    await context.session.compact({ sessionID: root });
    await host.sessions.prompt({ sessionID: root, text: 'RESUME' });
    await until(() => finished);
    await snapshot();
  } finally {
    await host.close();
  }
  console.log(JSON.stringify({ root, child, launches, interrupted, events, turns }));
}

function prepare(dir, cwd) {
  const folder = join(dir, 'records/dispatch');
  const config = join(dir, '.config/opencode');
  for (const path of [folder, config, join(cwd, '.aidrian')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(config, 'opencode.json'), JSON.stringify(agentSnippet([agent])));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({
    version: 1, state: { dir: join(dir, 'records') }, telemetry: { enabled: true },
  }));
  const prompts = ['initial', 'replacement'].map(name => `Check ${name}.\nHandoff file: ${folder}/${name}-architect.json`);
  const plugin = name => JSON.stringify(new URL(`../plugins/aidrian/opencode/${name}.mjs`, import.meta.url).href);
  const program = `
    import { existsSync } from 'node:fs';
    import { OpenCode } from '@opencode/sdk';
    import { setup } from ${plugin('bridge')};
    import { GUARDS } from ${plugin('routes')};
    await (${trial})(${JSON.stringify({ agent, prompts, node: process.execPath })});`;
  const traffic = [];
  let held, launched = false, resumed = false;
  function signal(stage) {
    writeFileSync(join(cwd, `${stage}-${held}`), '');
  }
  function withhold(kind, rows, res) {
    if (kind !== 'primary') return false;
    const { messages, correlation: session } = rows.at(-1);
    const last = messages.at(-1);
    // History repeats on subsequent requests. Compaction can drop the cancellation.
    const content = m => typeof m.content === 'string' ? m.content : m.content.map(p => p.text).join('');
    const results = messages.filter(m => m.role === 'user').map(content)
      .filter(text => text.includes('<background-result')).map(text => receipt(text, held));
    if (!['', 'cancelled', 'fresh', 'cancelled,fresh'].includes(results.join(','))) traffic.push(['unexpected history']);
    if (last.role !== 'user') return false;
    const text = content(last);
    if (text.includes('<background-result')) {
      const stage = receipt(text, held);
      traffic.push([session, stage, held]);
      signal(stage);
      return false;
    }
    const index = prompts.findIndex(prompt => text.endsWith(prompt));
    if (index >= 0) {
      traffic.push([session, index ? 'replacement' : 'initial']);
      stream(res, { role: 'assistant', content: `DRAFT-${index}` });
      return true;
    }
    if (text.includes('The hook will not write it.')) {
      const original = originalMarker(text, folder);
      traffic.push([session, original ? 'original marker' : 'wrong marker']);
      if (!original || !/^ses_[a-zA-Z0-9]+$/u.test(session)) return false;
      if (!held) {
        held = session;
        signal('held');
      } else stream(res, { role: 'assistant', content: 'FRESH' });
      return true;
    }
    const next = text.endsWith('RESUME');
    if (next ? !held || resumed : launched || !text.endsWith('ROOT')) return false;
    if (next) traffic.push([session, 'resume']);
    launched = true;
    resumed = next;
    const args = { agent, description, prompt: prompts[Number(next)], sessionID: held };
    const call = { index: 0, id: next ? 'resume' : 'launch', type: 'function',
      function: { name: 'subagent', arguments: JSON.stringify(args) } };
    stream(res, { role: 'assistant', tool_calls: [call] }, true);
    return true;
  }
  return { program, withhold, permissions: [{ action: 'subagent', resource: agent, effect: 'allow' }],
    check(result) { verify({ ...result, traffic, files: readdirSync(folder).length }); } };
}

if (isProofEntry(import.meta)) {
  await runEmbedded(prepare).catch(() => { throw Error('Interrupted correction proof failed or incomplete'); });
  console.log('SDK 2.6.6: cancelled correction, same child after parent compaction, original marker and fresh reply.');
}
