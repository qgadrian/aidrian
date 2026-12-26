import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { configure, terminal, verify, watchConfirmation } from '../scripts/opencode-coordinator-start-proof.mjs';

test('the trial refuses a parent that will remove an unconfirmed home on exit', () => {
  const script = join(import.meta.dirname, '../scripts/opencode-coordinator-start-proof.mjs');
  const result = spawnSync(process.execPath, [script], {
    env: { ...process.env, PATH: '' }, timeout: 5000, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Run directly without test-state cleanup/u);
});

test('the configured default differs from the stored selection and both use the same local endpoint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coordinator-config-'));
  configure(dir, 'build', 12345);
  const config = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  assert.equal(config.model, 'localprobe/fallback');
  assert.deepEqual(Object.keys(config.provider.localprobe.models).sort(), ['fallback', 'probe']);
  assert.equal(config.provider.localprobe.options.baseURL, 'http://127.0.0.1:12345/v1');
});

test('only settlement of the real launch confirmation reports a decision', async () => {
  const pending = Promise.withResolvers();
  const options = { title: 'Start a new orchestrator session?' };
  const dialog = {
    select() {},
    confirm(input) {
      assert.equal(this, dialog);
      assert.equal(input, options);
      return pending.promise;
    },
  };
  const results = [];
  const ctx = watchConfirmation({ ui: { dialog } }, value => results.push(value));
  assert.equal(ctx.ui.dialog.select, dialog.select);
  const decision = ctx.ui.dialog.confirm(options);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(results, []);
  pending.resolve(false);
  assert.equal(await decision, false);
  assert.deepEqual(results, [false]);
  dialog.confirm = async () => true;
  assert.equal(await ctx.ui.dialog.confirm({ title: 'Other' }), true);
  assert.equal(await ctx.ui.dialog.confirm(options), true);
  assert.deepEqual(results, [false, true]);
});

test('neither a buffered nor a delayed source title can signal cancellation', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  const probe = spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
  const dir = mkdtempSync(join(tmpdir(), 'coordinator-cancel-'));
  const stub = String.raw`
import os, time, tty
tty.setraw(0)
os.write(1, b"Start orchestrator session")
while os.read(0, 1) != b"\r": pass
os.write(1, b"SourceRoot Start a new orchestrator session")
assert os.read(0, 1) == b"\x1b"
open("escaped", "x").close()
time.sleep(.1)
os.write(1, b"SourceRoot")
time.sleep(4)
`;
  // SHORTCUT: the one-second wait checks PTY input, not observer settlement order under load.
  // Synchronize the driver with the confirmation observer to prove that ordering.
  const result = spawnSync('python3', ['-I', '-c', terminal, '1', 'python3', '-I', '-c', stub], {
    cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, timeout: 10000, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TimeoutError: b'Start orchestrator session'/u);
  assert.ok(existsSync(join(dir, 'escaped')));
  assert.ok(existsSync(join(dir, 'stopped')), result.stderr);
  assert.ok(!existsSync(join(dir, 'cancelled')));
});

function fixture(agent) {
  const root = (id, name) => ({
    id, agent: name, model: { providerID: 'localprobe', id: 'probe', variant: 'default' }, messages: 0,
  });
  const before = { route: { type: 'session', sessionID: 'ses_old' }, sessions: [root('ses_old', agent)] };
  const launched = {
    route: { type: 'session', sessionID: 'ses_new' },
    sessions: [root('ses_old', agent), root('ses_new', 'aidrian-coordinator')],
  };
  const returned = () => ({ ...structuredClone(launched), route: { ...before.route } });
  return [before, structuredClone(before), launched, returned(), returned(),
    { project: 'inherit', personal: null }];
}

for (const agent of ['build', 'plan']) {
  test(`${agent}: only confirmation adds a root and neither session receives a prompt`, () => {
    const version = '2.13.4';
    const evidence = { version, rows: fixture(agent) };
    assert.equal(verify(agent, evidence, 0), version);
    assert.throws(() => verify(agent, { ...evidence, version: '3.0.0' }, 0), assert.AssertionError);
    assert.throws(() => verify(agent, evidence, 1), assert.AssertionError);
    for (const change of [
      rows => rows[1].sessions.push(rows[2].sessions[1]),
      rows => rows[2].sessions.push(rows[2].sessions[0]),
      rows => { rows[2].route.sessionID = 'ses_old'; },
      rows => { rows[2].sessions[1].id = 'ses_other'; },
      rows => { rows[2].sessions[1].agent = agent; },
      rows => { rows[2].sessions[1].model.id = 'fallback'; },
      rows => { rows[3].sessions[0].model.id = 'fallback'; },
      rows => { rows[2].sessions[1].messages++; },
      rows => { rows[3].route.sessionID = 'ses_new'; },
      rows => { rows[3].sessions[0].agent = 'aidrian-coordinator'; },
      rows => { rows[3].sessions[0].model.variant = 'high'; },
      rows => { rows[3].sessions[0].messages++; },
      rows => { rows[3].sessions[1].messages++; },
      rows => rows[3].sessions.pop(),
      // Saving a default must leave the active session and its route exactly as they were.
      rows => { rows[4].route.sessionID = 'ses_new'; },
      rows => { rows[4].sessions[0].agent = 'aidrian-coordinator'; },
      rows => { rows[4].sessions[0].model.variant = 'high'; },
      rows => { rows[4].sessions[0].messages++; },
      rows => { rows[4].sessions[1].messages++; },
      rows => rows[4].sessions.push(rows[4].sessions[0]),
      rows => rows[4].sessions.pop(),
      rows => { rows[5].project = null; },
      rows => { rows[5].project = 'openai-low'; },
      rows => { rows[5].personal = 'inherit'; },
    ]) {
      const rows = fixture(agent);
      change(rows);
      assert.throws(() => verify(agent, { version, rows }, 0), assert.AssertionError, change.toString());
    }
  });
}
