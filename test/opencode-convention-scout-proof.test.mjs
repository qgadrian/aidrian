import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { permissions, reportFor } from '../scripts/opencode-convention-scout-proof.mjs';

test('scout has only two exact reads and the knowledge skill', () => {
  const [fallback, ...grants] = permissions;
  assert.deepEqual(fallback, { action: '*', resource: '*', effect: 'deny' });
  assert.deepEqual(grants.map(rule => `${rule.effect} ${rule.action} ${rule.resource}`).sort(), [
    'allow read snapshot/current.js', 'allow read snapshot/legacy.js', 'allow skill knowledge',
  ]);
});

test('counterexamples follow the returned text and incomplete coverage fails', () => {
  const results = ['knowledge_BODY', 'send(value);', 'send(trim(value));', 'permission.rejected', 'permission.rejected'];
  assert.deepEqual(reportFor(results), {
    precedent: [], counterexample: ['snapshot/current.js'], alternative: ['snapshot/legacy.js'],
  });
  assert.throws(() => reportFor(results.slice(0, 4)));
  assert.throws(() => reportFor(results.with(3, 'permissionXrejected')));
  assert.throws(() => reportFor(results.with(4, 'allowed')));
});
