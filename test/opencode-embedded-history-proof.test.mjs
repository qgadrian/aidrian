import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { isProofEntry, probeResult, verify } from '../scripts/opencode-embedded-history-proof.mjs';
import { readClientUsage } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';

test('missing and unresolved entry paths cannot start an imported proof', () => {
  assert.equal(isProofEntry(import.meta.filename, ''), false);
  assert.equal(isProofEntry(import.meta.filename, `${import.meta.filename}/missing`), false);
});

test('only the deliberate exit can supply an interrupted host result', async () => {
  const normal = { stdout: '{"ok":true}' };
  const exit = change => Promise.reject(Object.assign(new Error('exit'), normal, { code: 17 }, change));
  assert.deepEqual(await probeResult(Promise.resolve(normal)), { ok: true });
  assert.deepEqual(await probeResult(exit(), true), { ok: true });
  await assert.rejects(probeResult(Promise.resolve(normal), true), /Expected abrupt exit/);
  await assert.rejects(probeResult(exit()), /exit/);
  for (const change of [{ code: 1 }, { signal: 'SIGTERM' }, { killed: true }, { stdout: '{' }]) {
    await assert.rejects(probeResult(exit(change), true));
  }
});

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
