import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { verify } from '../scripts/opencode-embedded-stop-proof.mjs';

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
