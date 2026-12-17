import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// The review record's `substitutes` (lib/review/state.mjs): what stood in for the Human under full autonomy, each bound
// to one head. The posted copy of a record that is not private keeps an entry only in its own shape (publish.mjs).

import { configFromText } from '../plugins/aidrian/lib/config.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';

const HEAD = 'a'.repeat(40);
const PUBLIC = { reading: { visibility: 'PUBLIC', inside: true }, names: [] };
const posted = (substitutes) => postedCopy({ ...emptyState(7, 'o/r'), substitutes }, PUBLIC).copy.substitutes;

test('the posted record keeps a substitute`s kind, head, and flows by any id the review config accepts', () => {
  const long = `${'a'.repeat(80)}-refunds`;
  const errors = [];
  configFromText(JSON.stringify({ review: { flows: { [long]: { files: ['src/refund/**'] } } } }), '.aidrian/config.json', errors);
  assert.deepEqual(errors, [], 'the config accepts the id');
  const entry = { kind: 'round-cap-filed', head: HEAD, flows: [long] };
  assert.deepEqual(posted([entry]), [entry]);
  assert.deepEqual(posted([{ kind: 'round-cap-filed', head: HEAD }]), [{ kind: 'round-cap-filed', head: HEAD }], 'flows are optional');
});

test('the posted record drops what a substitute does not hold in its own shape', () => {
  // A kind that is not lowercase letters, digits, and dashes, a head that is not a SHA, and a flow id the config refuses.
  assert.deepEqual(posted([{ kind: 'Round Cap', head: HEAD }]), [{ head: HEAD }]);
  assert.deepEqual(posted([{ kind: 'k', head: 'main' }]), [{ kind: 'k' }]);
  assert.deepEqual(posted([{ kind: 'k', head: HEAD, flows: ['Pay', 'pay'] }]), [{ kind: 'k', head: HEAD, flows: ['pay'] }]);
  // A field the record's shape does not name, such as free text, is not posted.
  assert.deepEqual(posted([{ kind: 'k', head: HEAD, reason: 'the Human said so' }]), [{ kind: 'k', head: HEAD }]);
});
