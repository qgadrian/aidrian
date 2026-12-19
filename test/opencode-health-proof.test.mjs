import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCall } from '../scripts/opencode-health-proof.mjs';

const file = '/fixture/dispatch-log.jsonl';
const skill = '# harness-health\n\naidrian report health --json';
const report = { file, since: '30d', signals: { reviews: { rounds: { n: 0 } } },
  problems: [{ kind: 'redispatch', subject: 'probe-agent', sample: { n: 10 }, value: 90 }] };
const body = (...results) => ({ messages: results.map(content => ({ role: 'tool', content })) });

test('health proof requires discovery and the loaded instructions before issuing only the fixed command', () => {
  assert.throws(() => nextCall(body(), 0, file));
  const request = { messages: [{ role: 'system', content: 'Read-only harness health check from aidrian report health' }] };
  assert.deepEqual(nextCall(request, 0, file), ['skill', { id: 'harness-health' }]);
  assert.throws(() => nextCall(body('# harness-health'), 1, file));
  assert.deepEqual(nextCall(body(`${skill}\nrun something else`), 1, file), ['shell', { command: 'aidrian report health --json' }]);
});

test('health proof requires the expected synthetic report in a subsequent tool result', () => {
  const finish = data => nextCall(body(skill, JSON.stringify(data)), 2, file);
  assert.equal(finish(report), null);
  assert.throws(() => nextCall(body(skill), 2, file));
  assert.throws(() => finish({ ...report, file: '/other/log' }));
  assert.throws(() => finish({ ...report, problems: [{ ...report.problems[0], value: 80 }] }));
  assert.throws(() => finish({ ...report, signals: { reviews: { rounds: { n: 1 } } } }));
  assert.throws(() => nextCall(body(skill, 'truncated'), 2, file));
});
