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
  const matches = jobs.filter(j => j.kind === 'shell' && j.sessionID === child &&
    j.shellID === shellID && j.command === command && j.status === 'running');
  assert.equal(matches.length, 1);
  const job = identity(matches[0]);
  assert.ok(typeof job.id === 'string' && job.id.trim() && !job.id.includes('\0'));
  assert.equal(jobs.filter(j => j.id === job.id).length, 1);
  return job;
}

function terminal(state) {
  return state.exits.length && state.updates.some(u => u.status !== 'running');
}

// Only an empty root idle observed after both subscription events starts the window.
// Once disturbed, another empty idle cannot hide the intervening work.
export function activity(state, sessionID, background) {
  if (state.finished && (background === undefined || background.length)) state.renewed = true;
  if (sessionID !== state.root || background === undefined) return;
  state.background = background;
  if (!background.length && terminal(state)) state.finished = true;
}

export function verify({ job, ack, updates, exits, events, finished, renewed }, cancel, rows) {
  assert.equal(finished, true, 'Missing post-terminal root idle');
  assert.ok(!renewed, 'Activity resumed after final root idle');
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

export function observe(state, { type, data }) {
  if (type === 'permission.asked' || type === 'session.execution.failed') state.events.push({ type });
  if (type === 'shell.exited') state.exits.push(data);
  if (type === 'experimental.job.updated' && data.info.kind === 'shell') {
    state.updates.push(identity(data.info));
  }
}

function instrument(state, node) {
  const evidence = observer(state.cwd, node, state.events);
  const plugin = { id: 'cancelled-check', async setup(ctx) {
    await ctx.session.hook('http.request', e => {
      if (e.kind === 'primary') activity(state, e.sessionID);
      e.request.headers.set('x-proof-kind', e.kind);
    });
    await setup(ctx, { node, observeShellCall: evidence.after, guards: [...GUARDS,
      { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }] });
    void (async () => {
      for await (const event of ctx.event.subscribe()) {
        evidence.observe(event);
        observe(state, event);
      }
      state.events.push({ type: 'subscription.closed' });
    })().catch(() => state.events.push({ type: 'subscription.error' }));
    await ctx.session.hook('experimental.idle', ({ sessionID, background }) => {
      if (sessionID === state.root && background.some(t => t.kind === 'subagent')) writeFileSync('root-ready', '');
      activity(state, sessionID, background);
    });
  } };
  return { plugin, evidence };
}

async function until(ready, label, attempts = 150) {
  for (let i = 0; i < attempts; i++) {
    if (ready()) return;
    await delay(50);
  }
  throw Error(`Missing ${label}`);
}

export async function trial(OpenCode, node, cancel) {
  const state = { cwd: process.cwd(), events: [], exits: [], updates: [], ack: false, fallback: false };
  const { plugin, evidence } = instrument(state, node);
  const host = await OpenCode.create({
    log: { level: 'warn', emit({ message }) {
      if (message === 'process daemon unavailable; spawning shell command instead') state.fallback = true;
    } },
    database: { path: join(state.cwd, '../sessions.sqlite') }, plugins: [plugin],
  });
  try {
    const { id } = await host.sessions.create({ location: { directory: state.cwd } });
    state.root = id;
    await host.sessions.prompt({ sessionID: id, text: 'ROOT' });
    await until(() => state.background?.some(t => t.kind === 'shell') && existsSync('started'), 'running fixture', 300);
    const [{ sessionID: child, shellID }] = state.background;
    await until(() => evidence.pending(shellID), 'matched shell creation and tool result');
    const jobs = await host.experimental.job.list({ sessionID: child, kind: 'shell', status: 'running' });
    assert.deepEqual(state.background, [{ kind: 'shell', sessionID: child, shellID, command }]);
    assert.deepEqual(state.updates.filter(u => u.status !== 'running'), []);
    assert.deepEqual(state.exits, []);
    assert.deepEqual(state.events.map(e => e.type), ['launch']);
    assert.ok(state.fallback, 'Expected the SDK direct-spawn fallback');
    state.job = target({ ...state, child, shellID }, evidence.pending(shellID), jobs, readFileSync('started', 'utf8'));
    for (const update of state.updates) assert.deepEqual(update, state.job);
    if (cancel) {
      assert.equal(await host.experimental.job.cancel({ id: state.job.id }), undefined);
      state.ack = true;
    } else writeFileSync('release', '', { flag: 'wx' });
    await until(() => terminal(state), 'terminal job and shell events');
    await until(() => state.finished, 'final root idle');
    await delay(500);
    const events = await Promise.all(state.events);
    assert.equal(events.length, state.events.length);
    console.log(JSON.stringify({ ...state, events }));
  } catch (error) {
    console.error(JSON.stringify({ fallback: state.fallback, started: existsSync('started'),
      ack: state.ack, jobs: state.updates.map(u => u.status),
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
  writeFileSync(join(cwd, 'fixture.test.mjs'), `
    import test from 'node:test';
    import { existsSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    test('isolated shell', async () => {
      writeFileSync('started', 'fixture started\\n', { flag: 'wx' });
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (!${cancel} && existsSync('release')) return;
        await delay(50);
      }
      throw Error('fixture expired');
    });
  `);
  const program = `
    import { OpenCode } from '@opencode/sdk';
    import { trial } from ${JSON.stringify(import.meta.url)};
    process.env.SHELL = '/bin/sh';
    // Keep the private host off the persistent daemon path, including its startup retries.
    process.env.OPENCODE_PTY_BIN = process.cwd() + '/no-pty';
    await trial(OpenCode, ${JSON.stringify(process.execPath)}, ${cancel});
  `;
  const sent = new Set();
  function withhold(kind, requests, response) {
    if (kind !== 'primary') return false;
    const first = requests.at(-1).messages.find(m => m.role === 'user');
    const text = Array.isArray(first.content) ? first.content.map(p => p.text).join('') : first.content;
    const child = text.endsWith('FIXTURE_CHILD');
    const name = child ? 'shell' : 'subagent';
    if (sent.has(name)) return false;
    sent.add(name);
    const args = child ? { command, background: true, timeout: 20000 }
      : { agent: 'general', description: 'Check fixture', prompt: 'FIXTURE_CHILD' };
    const reply = () => stream(response, { role: 'assistant', tool_calls: [{ index: 0, id: `fixture_${name}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }, true);
    if (!child) reply();
    else void until(() => existsSync(join(cwd, 'root-ready')), 'first root idle').then(reply, () => response.destroy());
    return true;
  }
  return { program, withhold, permissions: [{ action: 'shell', resource: command, effect: 'allow' },
    { action: 'subagent', resource: 'general', effect: 'allow' }],
    check(result) {
      const rows = checks(dir);
      verify(result, cancel, rows);
      console.log(JSON.stringify({ fallback: result.fallback, ack: result.ack, final: result.updates.at(-1).status,
        shell: result.exits[0], checks: rows.map(row => row.status) }));
    } };
}

if (process.argv[1] === import.meta.filename) {
  for (const cancel of [false, true]) await runEmbedded((dir, cwd) => prepare(dir, cwd, cancel));
}
