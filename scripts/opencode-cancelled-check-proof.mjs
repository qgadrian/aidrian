// Opt-in only. No service discovery: the only job client belongs to this embedded host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setup } from '../plugins/aidrian/opencode/bridge.mjs';
import { GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';
import { stream } from './opencode-proof.mjs';
import { checks, command, observer } from './opencode-shell-evidence-proof.mjs';

function identity({ id, kind, sessionID, shellID, command, status }) {
  return { id, kind, sessionID, shellID, command, status };
}

export function target({ root, child, shellID, cwd }, launch, jobs, receipt) {
  assert.match(root, /^ses_[a-zA-Z0-9]+$/u);
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.match(shellID, /^sh_[a-zA-Z0-9]+$/u);
  assert.equal(receipt, 'fixture started\n');
  assert.deepEqual(launch, { ...launch, root, agent: child, shellID, cwd, command, callID: 'fixture_shell' });
  const expected = { id: shellID, kind: 'shell', sessionID: child, shellID, command, status: 'running' };
  assert.deepEqual(jobs.map(identity), [expected]);
  return expected;
}

export function verify({ job, ack, updates, exits, events }, cancel, rows) {
  const { shellID, sessionID: child } = job;
  assert.equal(ack, cancel);
  const status = cancel ? 'cancelled' : 'completed';
  assert.deepEqual(updates.filter(u => u.status !== 'running'), [{ ...job, status }]);
  for (const update of updates.slice(0, -1)) assert.deepEqual(update, job);
  assert.equal(exits.length, 1);
  if (cancel) {
    assert.deepEqual(exits[0], { id: shellID, status: 'killed',
      ...('exit' in exits[0] ? { exit: exits[0].exit } : {}) });
    if ('exit' in exits[0]) assert.ok(Number.isSafeInteger(exits[0].exit));
  } else assert.deepEqual(exits[0], { id: shellID, status: 'exited', exit: 0 });
  const [{ root, turn }] = events;
  assert.match(turn, /^msg_[a-zA-Z0-9]+$/u);
  const launch = { type: 'launch', root, child, turn, inProject: true };
  const delivery = { type: 'delivery', shellID, exit: 0 };
  assert.deepEqual(events, cancel ? [launch] : [launch, delivery]);
  assert.deepEqual(rows.map(r => [r.name, r.agentId, r.turnId, r.command, r.status]),
    cancel ? [] : [[`sessions/${root}/checks.jsonl`, child, turn, command, 'passed']]);
}

function instrument(state, node) {
  const evidence = observer(state.cwd, node, state.events);
  const plugin = { id: 'cancelled-check', async setup(ctx) {
    await ctx.session.hook('http.request', e => e.request.headers.set('x-proof-kind', e.kind));
    await setup(ctx, { node, observeShellCall: evidence.after, guards: [...GUARDS,
      { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }] });
    void (async () => {
      for await (const event of ctx.event.subscribe()) {
        evidence.observe(event);
        const { type, data } = event;
        if (type === 'shell.exited') state.exits.push(data);
        if (type === 'experimental.job.updated' && data.info.kind === 'shell') {
          state.updates.push(identity(data.info));
        }
      }
      state.events.push({ type: 'subscription.closed' });
    })().catch(() => state.events.push({ type: 'subscription.error' }));
    await ctx.session.hook('experimental.idle', ({ sessionID, background }) => {
      if (sessionID !== state.root) return;
      if (background.some(task => task.kind === 'shell')) state.background = background;
      if (state.background && !background.length) state.finished = true;
    });
  } };
  return { plugin, evidence };
}

async function until(ready, label) {
  for (let i = 0; i < 150; i++) {
    if (ready()) return;
    await delay(50);
  }
  throw Error(`Missing ${label}`);
}

export async function trial(OpenCode, node, cancel) {
  const state = { cwd: process.cwd(), events: [], exits: [], updates: [], ack: false };
  const { plugin, evidence } = instrument(state, node);
  const host = await OpenCode.create({ plugins: [plugin] });
  try {
    const { id } = await host.sessions.create({ location: { directory: state.cwd } });
    state.root = id;
    await host.sessions.prompt({ sessionID: id, text: 'ROOT' });
    await until(() => state.background && existsSync('started'), 'running fixture');
    const [{ sessionID: child, shellID }] = state.background;
    assert.deepEqual(state.background, [{ kind: 'shell', sessionID: child, shellID, command }]);
    await until(() => evidence.pending(shellID), 'matched shell creation and tool result');
    const jobs = await host.experimental.job.list({ sessionID: child, kind: 'shell' });
    assert.deepEqual(state.updates.filter(u => u.status !== 'running'), []);
    assert.deepEqual(state.exits, []);
    assert.deepEqual(state.events.map(e => e.type), ['launch']);
    state.job = target({ ...state, child, shellID }, evidence.pending(shellID), jobs, readFileSync('started', 'utf8'));
    for (const update of state.updates) assert.deepEqual(update, state.job);
    if (cancel) {
      assert.equal(await host.experimental.job.cancel({ id: state.job.id }), undefined);
      state.ack = true;
    }
    await until(() => state.exits.length && state.updates.some(u => u.status !== 'running'), 'terminal job and shell events');
    await until(() => state.finished, 'final root idle');
    await delay(500);
    const events = await Promise.all(state.events);
    assert.equal(events.length, state.events.length);
    console.log(JSON.stringify({ ...state, events }));
  } catch (error) {
    console.error(JSON.stringify({ ack: state.ack, jobs: state.updates.map(u => u.status),
      exits: state.exits, events: state.events.map(e => e.type) }));
    throw error;
  } finally {
    await host.close();
  }
}

function prepare(dir, cwd, cancel) {
  execFileSync('git', ['init', '-q'], { cwd, timeout: 5000, env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' } });
  mkdirSync(join(cwd, '.aidrian'));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({
    version: 1, state: { dir: join(dir, 'records') }, telemetry: { enabled: true },
  }));
  const duration = cancel ? 15000 : 4000;
  writeFileSync(join(cwd, 'fixture.test.mjs'), `
    import test from 'node:test';
    import { writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    test('isolated shell', async () => {
      writeFileSync('started', 'fixture started\\n', { flag: 'wx' });
      await delay(${duration});
      if (${cancel}) throw Error('fixture expired without cancellation');
    });
  `);
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { trial } from ${JSON.stringify(import.meta.url)};
    await trial(OpenCode, ${JSON.stringify(process.execPath)}, ${cancel});
  `;
  const sent = new Set();
  function withhold(kind, requests, response) {
    if (kind !== 'primary') return false;
    const first = requests.at(-1).messages.find(m => m.role === 'user');
    const child = first.content.endsWith('FIXTURE_CHILD');
    const name = child ? 'shell' : 'subagent';
    if (sent.has(name)) return false;
    sent.add(name);
    const args = child ? { command, background: true, timeout: 20000 }
      : { agent: 'general', description: 'Check fixture', prompt: 'FIXTURE_CHILD' };
    stream(response, { role: 'assistant', tool_calls: [{ index: 0, id: `fixture_${name}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }, true);
    return true;
  }
  return { program, withhold, permissions: [{ action: 'shell', resource: command, effect: 'allow' }],
    check(result) {
      verify(result, cancel, checks(dir));
      console.log(JSON.stringify({ ack: result.ack, final: result.updates.at(-1).status, shell: result.exits[0] }));
    } };
}

if (process.argv[1] === import.meta.filename) {
  for (const cancel of [false, true]) await runEmbedded((dir, cwd) => prepare(dir, cwd, cancel));
}
