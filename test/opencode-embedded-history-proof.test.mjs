import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-embedded-history-proof.mjs';
import { readClientUsage } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';

test('embedded idle history preserves the pre-compaction request and the same completed boundary', async () => {
  const id = 'ses_probe';
  const assistant = (name, input, read, output) => ({
    type: 'assistant', id: name, model: { providerID: 'localprobe', id: 'probe' },
    tokens: { input, output, cache: { read, write: 0 } },
  });
  const data = [assistant('first', 30, 12, 3), { type: 'compaction', status: 'completed', id: 'mark' }];
  const host = { message: { list: () => ({ data, cursor: { next: null } }) } };
  const snapshot = async () => ({ sessionID: id, boundary: 'mark', text: await readClientUsage(host, id) });
  const first = await snapshot();
  data.push(assistant('second', 11, 6, 5));
  const last = await snapshot();
  const requests = [{ kind: 'primary' }, { kind: 'compaction' }, { kind: 'primary', messages: ['Loopback probe marker'] }];
  verify({ id, rows: [first, last], resumed: last.text }, requests);
  for (const resumed of [null, first.text, last.text + last.text]) {
    assert.throws(() => verify({ id, rows: [first, last], resumed }, requests));
  }
  data.shift();
  for (const rows of [[first], [last, last], [first, await snapshot()], [first, { ...last, text: null }],
    [first, { ...last, sessionID: 'ses_other' }], [{ ...first, boundary: 'other' }, last]]) {
    assert.throws(() => verify({ id, rows, resumed: last.text }, requests));
  }
});
