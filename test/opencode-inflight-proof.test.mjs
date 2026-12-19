import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyDeletion } from '../scripts/opencode-inflight-proof.mjs';

const post = { script: 'hook-bash-post.mjs', step: 'skip', status: 'status' };
const root = { script: 'hook-session-end.mjs', step: 'skip', status: 'children' };
const child = { ...root, status: 'subagent' };
const rows = [post, root, child];

test('deletion requires cancellation before the two distinct bridge skips', () => {
  verifyDeletion(rows, true, true);
  for (const trace of [[root, child], [root, post, child], [post, child, root], [post, { ...root, status: 'read' }, child]]) {
    assert.throws(() => verifyDeletion(trace, true, true));
  }
  assert.throws(() => verifyDeletion(rows, true, false), /cancellation/u);
});

test('a cleanup attempt or a missing root record fails the proof', () => {
  assert.throws(() => verifyDeletion([...rows, { ...root, step: 'run', status: 0 }], true, true));
  assert.throws(() => verifyDeletion(rows, false, true), /records/u);
});
