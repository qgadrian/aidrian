import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyShell } from '../scripts/opencode-shell-create-proof.mjs';

const ready = ['2.6.4', true];
const hook = name => ['create.before', ['command', 'cwd', 'env', 'shell', 'timeout'],
  `printf ok > ${name}`, true, 'string', 'number', false, name.endsWith('refused')];
const cold = hook('cold-refused');
const warm = [hook('independent-allowed'), hook('independent-refused')];
const ran = { startup: [ready], warm, statuses: [200, 200, 500], markers: ['ok', 'ok', null] };
const blocked = { startup: [ready, cold], warm, statuses: [500, 200, 500], markers: [null, 'ok', null] };

test('cold evidence distinguishes an unobserved command from refusal during or after registration', () => {
  assert.equal(verifyShell(ran), 'ran without a recorded shell hook');
  for (const startup of [[ready, cold], [cold, ready]]) {
    assert.equal(verifyShell({ ...blocked, startup }), 'blocked by the shell hook');
  }
});

test('unexplained cold responses, markers and startup events fail', () => {
  for (const change of [{ statuses: ran.statuses }, { markers: ran.markers }, { startup: [ready] },
    { startup: [cold] }, { startup: [ready, ready, cold] }, { startup: [ready, cold, cold] },
    { startup: [ready, ['shell', cold[2]], cold] }, { statuses: [403, 200, 500] }]) {
    assert.throws(() => verifyShell({ ...blocked, ...change }));
  }
  assert.throws(() => verifyShell({ ...ran, startup: blocked.startup }));
  assert.throws(() => verifyShell({ ...blocked, startup: [ready, cold.with(-1, false)] }));
  assert.throws(() => verifyShell({ ...ran, markers: ['', 'ok', null] }));
});

test('both cold outcomes require exact warm metadata, order, responses and marker contents', () => {
  for (const sample of [ran, blocked]) {
    const changed = structuredClone(warm);
    changed[0][1].push('sessionID');
    for (const change of [{ warm: changed }, { warm: warm.slice(1) }, { warm: warm.toReversed() },
      { warm: [...warm, ready] }, { statuses: [sample.statuses[0], 200, 200] },
      { markers: [sample.markers[0], 'ok', 'ok'] }, { markers: [sample.markers[0], null, null] }]) {
      assert.throws(() => verifyShell({ ...sample, ...change }));
    }
  }
});
