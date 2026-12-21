import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { idleSample, model, verify, verifyBoundaries, verifyHistory } from '../scripts/opencode-compaction-proof.mjs';

test('resuming a withheld response twice writes exactly one normal reply', async () => {
  for (const stream of [false, true]) {
    async function render(withhold) {
      const writes = [];
      const req = Object.assign([JSON.stringify({ messages: [], stream })], { headers: { 'x-proof-kind': 'primary' } });
      const record = (...args) => writes.push(args);
      const [handle] = model([], { withhold }).listeners('request');
      await handle(req, { writeHead: record, write: record, end: record });
      return writes;
    }
    let resume;
    const held = await render((kind, requests, res, send) => {
      resume = send;
      return true;
    });
    assert.deepEqual(held, []);
    resume();
    resume();
    assert.deepEqual(held, await render());
  }
});

test('completed boundary IDs persist across turns and change only at the next completed compaction', () => {
  const history = ['a', 'first', 'b', 'c', 'second', 'd', 'e'].map(id =>
    id.length === 1 ? { type: 'assistant', id } : { type: 'compaction', id, status: 'completed' });
  const epochs = [null, 'first', 'first', 'first', 'second', 'second', 'second'];
  const idle = history.map((row, i) => ({ ...row, sessionID: 'ses_probe', version: '2.6.4', boundary: epochs[i] }));
  verifyBoundaries(idle, 'ses_probe', history);
  verifyBoundaries(idle.map(row => ({ ...row, version: '2.6.6' })), 'ses_probe', history);
  assert.throws(() => verifyBoundaries(idle.with(1, { ...idle[1], version: '2.6.6' }), 'ses_probe', history));
  for (const [i, change] of [[0, { boundary: 'first' }], [2, { boundary: null }], [3, { sessionID: 'other' }],
    [4, { status: 'running' }], [5, { boundary: 'first' }], [6, { id: 'd' }]]) {
    assert.throws(() => verifyBoundaries(idle.with(i, { ...idle[i], ...change }), 'ses_probe', history));
  }
  for (const change of [{ id: 'first' }, { id: 'unrelated' }, { status: 'failed' }]) {
    assert.throws(() => verifyBoundaries(idle, 'ses_probe', history.with(4, { ...history[4], ...change })));
  }
});

test('idle size includes cache reads and writes but excludes output and reasoning', () => {
  const tokens = { input: 30, output: 100, reasoning: 7, cache: { read: 12, write: 4 } };
  const message = { type: 'assistant', id: 'reply', finish: 'stop', tokens };
  assert.equal(idleSample(undefined), null);
  assert.deepEqual(idleSample(message), { id: 'reply', context: 46 });
  for (const change of [{ type: 'compaction', status: 'completed' }, { type: 'synthetic' }, { id: '' },
    { finish: undefined }, { finish: 'tool-calls' }, { tokens: undefined }, { tokens: { input: 42 } },
    { tokens: { ...tokens, input: Number.MAX_SAFE_INTEGER } }, { tokens: { ...tokens, cache: { read: -1, write: 0 } } }]) {
    assert.equal(idleSample({ ...message, ...change }), null);
  }
});

const trace = [{ step: 'run', script: 'hook-compact.mjs', status: 0 }];
const primary = { kind: 'primary', messages: [{ role: 'user', content: 'probe' }] };
const checklist = 'Keep:\n- task\nDiscard:\n- noise';
const summary = { kind: 'compaction', messages: [{ role: 'system', content: checklist }] };

test('native summary context needs one full checklist and zero script runs', () => {
  verify([], [primary, summary], checklist, 0);
  assert.throws(() => verify(trace, [primary, summary], checklist, 0));
  const doubled = { role: 'system', content: `${checklist}\n${checklist}` };
  assert.throws(() => verify([], [primary, { ...summary, messages: [doubled] }], checklist, 0));
  assert.throws(() => verify([], [primary, { ...summary, messages: summary.messages.concat(summary.messages) }], checklist, 0));
});

test('requires a successful shared hook and the entire checklist in the compaction system message', () => {
  verify(trace, [primary, summary], checklist);
  for (const lines of [[], [{ ...trace[0], status: 2 }], [...trace, ...trace]]) {
    assert.throws(() => verify(lines, [primary, summary], checklist));
  }
  for (const wrong of [{ ...summary, kind: 'title' }, { ...summary, messages: [{ role: 'user', content: checklist }] },
    { ...summary, messages: [{ role: 'system', content: 'Keep:\n- task' }] }]) {
    assert.throws(() => verify(trace, [primary, wrong], checklist));
  }
  assert.throws(() => verify(trace, [primary, summary], ''));
});

test('requires an ordinary request before compaction and rejects checklist leakage', () => {
  const leak = { ...summary, kind: 'primary' };
  for (const requests of [[summary], [summary, primary], [leak, summary], [primary, summary, leak]]) {
    assert.throws(() => verify(trace, requests, checklist));
  }
});

const resumed = { kind: 'primary', messages: [{ role: 'system', content: 'Loopback probe marker' }] };
const turns = [primary, summary, resumed];
const reply = (id, input, output, cached = 0) => JSON.stringify({ type: 'assistant', message: {
  id, model: 'localprobe/probe', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cached },
} });
const before = reply('a', 30, 3, 12);
const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary' });
const after = reply('b', 11, 5, 6);

test('requires a resumed primary request carrying the successful summary', () => {
  const text = [before, boundary, after].join('\n');
  verifyHistory(text, turns);
  for (const wrong of [[primary, summary], [primary, summary, primary], [primary, resumed, summary]]) {
    assert.throws(() => verifyHistory(text, wrong));
  }
});

test('both primary calls count in order and summary tokens stay outside assistant usage', () => {
  for (const rows of [[before, after], [boundary, after], [before, boundary], [after, boundary, before],
    [reply('a', 42, 3), boundary, reply('b', 17, 5)],
    [boundary, before, after], [before, boundary, reply('b', 11, 16, 6)], [before, reply('c', 91, 11), boundary, after]]) {
    assert.throws(() => verifyHistory(rows.join('\n'), turns));
  }
});
