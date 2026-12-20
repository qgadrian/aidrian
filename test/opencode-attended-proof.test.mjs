import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyTransition } from '../scripts/opencode-attended-proof.mjs';

function trace() {
  return ['2.6.6',
    { id: 'ses_a', parent: null, title: 'SourceRoot' }, { type: 'session', sessionID: 'ses_a' },
    'dismissed', 'fresh',
    { id: 'ses_b', parent: null, title: 'DestinationRoot' }, { type: 'session', sessionID: 'ses_b' },
  ];
}

test('scripted dismissal followed by selection of a distinct root', () => {
  verifyTransition(trace());
});

for (const [failure, change] of Object.entries({
  'reused root': rows => { rows[5].id = rows[6].sessionID = 'ses_a'; },
  'child destination': rows => { rows[5].parent = 'ses_a'; },
  'stale route': rows => { rows[6].sessionID = 'ses_a'; },
  'dismissal created a session': rows => rows.splice(4, 0, rows[5]),
  'no selection': rows => { rows[4] = 'dismissed'; },
  'missing destination route': rows => rows.pop(),
})) {
  test(`rejects ${failure}`, () => {
    const rows = trace();
    change(rows);
    assert.throws(() => verifyTransition(rows), assert.AssertionError);
  });
}
