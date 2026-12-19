import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-compaction-proof.mjs';

const trace = [{ step: 'run', script: 'hook-compact.mjs', status: 0 }];
const primary = { kind: 'primary', messages: [{ role: 'user', content: 'probe' }] };
const checklist = 'Keep:\n- task\nDiscard:\n- noise';
const summary = { kind: 'compaction', messages: [{ role: 'system', content: checklist }] };

test('requires a successful shared hook and the entire checklist in the compaction system message', () => {
  verify(trace, [primary, summary], checklist);
  for (const lines of [[], [{ ...trace[0], status: 2 }], [...trace, ...trace]]) {
    assert.throws(() => verify(lines, [primary, summary], checklist));
  }
  for (const wrong of [{ ...summary, kind: 'title' }, { ...summary, messages: [{ role: 'user', content: checklist }] },
    { ...summary, messages: [{ role: 'system', content: 'Keep:\n- task' }] }]) {
    assert.throws(() => verify(trace, [primary, wrong], checklist));
  }
  assert.throws(() => verify(trace, [primary, summary], ''));
});

test('requires an ordinary request before compaction and rejects checklist leakage', () => {
  const leak = { ...summary, kind: 'primary' };
  for (const requests of [[summary], [summary, primary], [leak, summary], [primary, summary, leak]]) {
    assert.throws(() => verify(trace, requests, checklist));
  }
});
