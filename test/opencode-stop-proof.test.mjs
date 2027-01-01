import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-stop.mjs';
import { admits, EVENTS } from '../plugins/aidrian/opencode/routes.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { delivered, guard, reply, thresholdReply, verifyThreshold } from '../scripts/opencode-stop-proof.mjs';

test('production admits the live Stop pair; project configuration drives the actual verdict', async t => {
  const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url)));
  const routes = read('../plugins/aidrian/opencode/routes.generated.json');
  checkGuards(routes, [guard]);
  checkGuards(routes);
  const route = routes.find(row => row.event === guard.event && row.script === guard.script);
  assert.equal(admits(route, [guard]), true);
  assert.equal(admits(route, []), false);
  assert.equal(admits(route), true);
  assert.equal(EVENTS.Stop, 'experimental.idle');
  const cwd = mkdtempSync(path.join(tmpdir(), 'stop-pair-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(path.join(cwd, '.aidrian'));
  const env = { PATH: process.env.PATH, HOME: cwd, XDG_STATE_HOME: path.join(cwd, 'state') };
  const configure = session => writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, session }));
  const replay = verdict => {
    const { pre } = read(`fixtures/hosts/opencode/stop-${verdict}.json`);
    const tokens = verdict === 'control' ? 9999 : 10000;
    assert.deepEqual(pre, {
      hook_event_name: 'Stop', opencode: { version: pre.opencode.version, background: [] }, session_id: 'ses_probe',
      cwd: '<cwd>', stop_hook_active: false, last_assistant_message: '<reply>',
      context_sample: { tokens, boundary: null, model: 'localprobe/probe' },
    });
    return callHook(handle, { ...pre, cwd, last_assistant_message: 'done' }, { cwd, env });
  };
  configure();
  assert.equal((await replay('refusal')).status, 0, 'the default ceiling is disabled');
  const handoff = { mode: 'ask', maxTokens: 10_000 };
  configure({ handoff });
  assert.equal((await replay('control')).status, 0);
  const result = await replay('refusal');
  assert.equal(result.status, 2);
  assert.equal(result.stderr.trim(), sampleReminder({ tokens: 10_000, boundary: null }, handoff, null).reason);
  assert.equal((await replay('refusal')).status, 0, 'the same context is below the re-armed ceiling');
});

test('a tool-free request containing the prompt cannot consume the announcement', () => {
  const messages = [{ role: 'user', content: 'Run the probe' }];
  const observations = [];
  const chunks = [];
  const response = { writeHead() {}, write(data) { chunks.push(data); }, end() {} };
  reply({ messages }, response, observations);
  assert.deepEqual(observations, []);
  reply({ messages, tools: [{}] }, response, observations);
  assert.deepEqual(observations, [false]);
  assert.match(chunks[2], /Starting now/u);
});

test('only a new user message after the announcement proves delivery to the model', () => {
  const prompt = { role: 'user', content: 'Run the probe' };
  const answer = { role: 'assistant', content: 'announcement' };
  const reason = { role: 'user', content: [{ type: 'text', text: ANNOUNCE_LEAD }] };
  assert.equal(delivered([prompt, answer, reason], answer.content), true);
  assert.equal(delivered([prompt, answer], answer.content), false);
  assert.equal(delivered([reason, answer, prompt], answer.content), false);
  assert.equal(delivered([prompt, answer, { ...reason, role: 'system' }], answer.content), false);
  assert.equal(delivered([prompt, reason], answer.content), false);
});

test('only the full threshold reason in a fresh user message counts as delivery', () => {
  const reason = sampleReminder({ tokens: 10_000, boundary: null }, { mode: 'ask', maxTokens: 10_000 }, null).reason;
  assert.match(reason, /10k tokens of context.*20k tokens.*hand off now/);
  assert.doesNotMatch(reason, /each call costs/);
  const answer = { role: 'assistant', content: 'done' };
  const reminder = { role: 'user', content: reason };
  const response = { writeHead() {}, write() {}, end() {} };
  const observed = [];
  for (const messages of [[answer, reminder], [answer, reminder, answer, { role: 'user', content: 'Repeat ceiling' }],
    [answer, { ...reminder, role: 'system' }], [answer, { ...reminder, content: reason.slice(0, 40) }], [reminder]]) {
    thresholdReply({ messages }, response, observed, 'primary');
  }
  assert.deepEqual(observed, ['reminder', 'primary', 'primary', 'primary', 'primary']);
});

test('threshold proof requires suppression, no history and a new completed boundary', () => {
  const trace = [0, 2, 0, 0, 0, 2, 0].map(status => ({ step: 'run', status }));
  const calls = [9999, 10000, null, 10000, null, 10000, null].map((tokens, i) => ({
    session_id: 'ses_probe', stop_hook_active: i === 2 || i === 6,
    context_sample: tokens ? { tokens, boundary: i === 5 ? 'summary' : null, model: 'localprobe/probe' } : undefined,
  }));
  const observed = ['primary', 'primary', 'reminder', 'primary', 'compaction', 'primary', 'reminder'];
  verifyThreshold(trace, calls, observed);
  assert.throws(() => verifyThreshold(trace.with(3, { step: 'run', status: 2 }), calls, observed));
  assert.throws(() => verifyThreshold(trace, calls, observed.with(6, 'primary')));
  for (const change of [{ session_id: 'other' }, { usage_lines: 'history' }, { context_sample: { tokens: 10000, boundary: null, model: 'localprobe/probe' } },
    { context_sample: { tokens: 10000, boundary: 'summary' } }]) {
    assert.throws(() => verifyThreshold(trace, calls.with(5, { ...calls[5], ...change }), observed));
  }
});
