import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { decisions, pending } from '../scripts/opencode-audit-triage-proof.mjs';

const report = 'integrator-2026-12-20.md';
const ids = ['F1', 'N1'];

test('requires confirm mode, both pending groups in order and an empty final queue', () => {
  const groups = ids.map(id => ({ items: [{ audit_key: `${report}#${id}`, allowed_decisions: ['defer'] }] }));
  const result = JSON.stringify({ issue_creation: 'confirm', groups });
  pending(result, report, ids);
  assert.throws(() => pending(result.replace('confirm', 'auto'), report, ids));
  assert.throws(() => pending(result.replace('defer', 'drop'), report, ids));
  assert.throws(() => pending(result, report, ids.toReversed()));
  assert.throws(() => pending(result, report, []));
});

test('rejects premature bulk decisions, extra state and claims of human authorization', () => {
  const entry = { decision: 'defer', by: null, issue: null, url: null, doc: null, reason: null,
    date: '2026-12-20', at: '2026-12-20T12:00:00.000Z' };
  const record = { version: 1, reports: { [report]: { F1: entry, N1: entry } } };
  decisions(record, report, ids);
  assert.throws(() => decisions(record, report, ['F1']));
  assert.throws(() => decisions({ ...record, extra: true }, report, ids));
  entry.by = 'human';
  assert.throws(() => decisions(record, report, ids));
});
