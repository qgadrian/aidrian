import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffCost, handoffReason, sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { verify, verifyCost } from '../scripts/opencode-embedded-stop-proof.mjs';

test('only the history reader delivers an ask at twice the fresh cost without a ceiling', () => {
  const id = 'ses_root';
  const result = { id, idle: [id, id, id], reads: [id, id], exits: [0, 2, 0], outcome: 'succeeded',
    firstIdle: { outcome: 'succeeded', reads: [id], exits: [0] },
    markerText: JSON.stringify({ lastRatio: 2, tokens: 0 }),
    samples: [[988, 12, 0], [89988, 12, 0]] };
  const control = { ...result, idle: [id, id], reads: [], exits: [0, 0], markerText: null,
    firstIdle: { ...result.firstIdle, reads: [] } };
  const cost = handoffCost({ calls: 2, first: 1000, last: 90000, model: 'localprobe/probe' });
  assert.equal(cost.ratio, 2);
  const reason = handoffReason('ask', { cost,
    next: ["each call costs 4 times what a fresh session's would"] });
  const turn = (...texts) => ({ kind: 'primary', messages: texts.map(content => ({ role: 'user', content })) });
  const prompts = ['Run the probe', 'Continue the probe'];
  const pair = [turn(prompts[0]), turn(...prompts)];
  const requests = [...pair, turn(...prompts, [{ text: reason }])];
  verifyCost(result, requests, false);
  verifyCost(control, pair, true);
  for (const markerText of [null, JSON.stringify({ lastRatio: 2.00001, tokens: 0 }),
    JSON.stringify({ lastRatio: 2, tokens: 1 })]) {
    assert.throws(() => verifyCost({ ...result, markerText }, requests, false));
  }
  for (const markerText of [undefined, '', 'null', result.markerText]) {
    assert.throws(() => verifyCost({ ...control, markerText }, pair, true));
  }
  for (const [trial, turns, isControl] of [[result, requests, false], [control, pair, true]]) {
    for (const change of [{ reads: isControl ? [id] : [] }, { exits: [] }, { outcome: 'failed' }]) {
      const firstIdle = { ...trial.firstIdle, ...change };
      assert.throws(() => verifyCost({ ...trial, firstIdle }, turns, isControl));
    }
  }
  for (const change of [{ exits: [2, 0, 0] }, { reads: [id] }, { idle: [id, id] },
    { outcome: 'failed' }, { samples: [[1000, 12, 0], [90000, 12, 0]] }]) {
    assert.throws(() => verifyCost({ ...result, ...change }, requests, false));
  }
  for (const extra of [reason + reason, reason.replace('2.0 times', '3.0 times'), 'done']) {
    assert.throws(() => verifyCost(result, [...pair, turn(...prompts, extra)], false));
  }
  const leaked = { ...pair[1], messages: [...pair[1].messages, { role: 'system', content: reason }] };
  assert.throws(() => verifyCost(control, [pair[0], leaked], true));
  assert.throws(() => verifyCost(control, requests, true));
  assert.throws(() => verifyCost({ ...control, reads: [id] }, pair, true));
  assert.throws(() => verifyCost(result, [...requests, { kind: 'compaction' }], false));
  assert.throws(() => verifyCost(result, [pair[0], turn(prompts[0], prompts[0]), requests[2]], false));
});

test('only the second model request receives one reminder for the original root', () => {
  const id = 'ses_root';
  const result = { id, idle: [id, id], reads: [id], exits: [2, 0], outcome: 'succeeded' };
  const reminder = sampleReminder({ tokens: 10000, boundary: null }, { mode: 'auto', maxTokens: 10000 }, null).reason;
  const turn = (...texts) => ({ kind: 'primary', messages: texts.map(content => ({ role: 'user', content })) });
  const first = turn('Run the probe');
  const second = turn('Run the probe', [{ type: 'text', text: reminder }]);
  verify(result, [first, second]);
  const ask = sampleReminder({ tokens: 10000, boundary: null }, { mode: 'ask', maxTokens: 10000 }, null).reason;
  const question = turn('Run the probe', ask);
  verify(result, [first, question], 'ask');
  assert.throws(() => verify(result, [first, second], 'ask'));
  assert.throws(() => verify(result, [first, turn('Run the probe', reminder + ask)]));
  const off = { ...result, idle: [id], exits: [0] };
  verify(off, [first], 'off');
  for (const outcome of [undefined, 'interrupted', 'failed']) {
    assert.throws(() => verify({ ...off, outcome }, [first], 'off'));
    assert.throws(() => verify({ ...result, outcome }, [first, second]));
  }
  assert.throws(() => verify(off, [first, second], 'off'));
  assert.throws(() => verify(off, [turn(ask)], 'off'));
  assert.throws(() => verify({ ...off, exits: [] }, [first], 'off'));
  for (const role of ['system', 'assistant', 'tool', 'developer']) {
    const extra = request => ({ ...request, messages: [{ role, content: reminder }, ...request.messages] });
    assert.throws(() => verify(result, [extra(first), second]));
    assert.throws(() => verify(result, [first, extra(second)]));
    assert.throws(() => verify(result, [first, extra(turn('Run the probe', 'unrelated'))]));
  }
  for (const change of [{ idle: [id] }, { idle: [id, 'ses_other'] }, { reads: [] }, { reads: [id, id] }]) {
    assert.throws(() => verify({ ...result, ...change }, [first, second]));
  }
  for (const requests of [[first], [first, first], [first, second, second],
    [first, turn('Run the probe', reminder + reminder)], [turn(reminder), turn(reminder, reminder)]]) {
    assert.throws(() => verify(result, requests));
  }
});
