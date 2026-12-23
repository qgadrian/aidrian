import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { checked, decisions, duplicateRecord, localDecision, pending, searches, tracker, verifySearches } from '../scripts/opencode-audit-triage-proof.mjs';

const report = 'integrator-2026-12-20.md';
const ids = ['F1', 'N1'];

test('only an unchanged confirm fingerprint advances the scripted run', () => {
  const first = 'a'.repeat(64);
  assert.equal(checked(`confirm ${first}\n`), first);
  for (const text of ['confirm', `auto ${first}`, `confirm ${first} extra`, `confirm ${'b'.repeat(64)}`]) {
    assert.throws(() => checked(text, first));
  }
});

test('declining both routes emits no record; only an allowed local drop carries a reason', () => {
  const record = `aidrian audits record '${report}' '${report}#F1'`;
  const finding = { record, allowed_decisions: ['issue', 'fix-now', 'drop'] };
  assert.equal(localDecision(finding, true), null);
  const reason = 'The synthetic guide is being retired';
  assert.equal(localDecision(finding, false), `${record} drop --reason '${reason}'`);
  finding.allowed_decisions.pop();
  assert.throws(() => localDecision(finding, false));
  const entry = { decision: 'drop', by: null, issue: null, url: null, doc: null, reason,
    date: '2026-12-20', at: '2026-12-20T12:00:00.000Z' };
  const check = () => decisions({ version: 1, reports: { [report]: { F1: entry } } }, report, ['F1'], false, true);
  check();
  entry.issue = '#7';
  assert.throws(check);
  entry.issue = null;
  entry.reason = null;
  assert.throws(check);
});

test('tracker knowledge names the synthetic repository and restricts access to the recorder', () => {
  assert.match(tracker, /GitHub Issues for the synthetic repository fixture\/guide/u);
  assert.match(tracker, /only the inert local recorder\. No external access or uploads/u);
});

test('duplicate recording requires issue 7 from content searches, not empty results or a key-only hit', () => {
  const finding = { record: `aidrian audits record '${report}' '${report}#F1'` };
  const hit = { number: 7, title: 'Clarify conflicting interval units in the delivery guide' };
  assert.equal(duplicateRecord(finding, [[hit], [hit], [], [], []]), `${finding.record} duplicate --issue '#7'`);
  assert.throws(() => duplicateRecord(finding, [[], [], [], [], []]));
  assert.throws(() => duplicateRecord(finding, [[], [], [], [], [hit]]));
  assert.throws(() => duplicateRecord(finding, [[{ ...hit, number: 8 }], [hit], [], [], []]));
});

test('only content-first searches and clean pending signals reach the inert tracker', () => {
  const date = '2026-12-20';
  const audit_key = `${report}#F1`;
  const item = { audit_key, title: 'The guide gives conflicting interval units', allowed_decisions: ['duplicate', 'defer'],
    source: `Source: persona audit on ${date}, finding 1`, tracker_key: createHash('sha256').update(audit_key).digest('hex') };
  const calls = searches(item, report, date).map(query =>
    ['issue', 'list', '--repo', 'fixture/guide', '--state', 'open', '--search', query, '--json', 'number,title']);
  verifySearches(calls, report, date);
  assert.throws(() => verifySearches(calls.toReversed(), report, date));
  for (const leak of [audit_key, report, 'guide.md', '/local/screen.png']) {
    assert.throws(() => searches({ ...item, source: leak }, report, date));
    assert.throws(() => verifySearches([[...calls[0], leak], ...calls.slice(1)], report, date));
  }
  assert.throws(() => searches({ ...item, tracker_key: '0'.repeat(64) }, report, date));
  assert.throws(() => searches({ ...item, allowed_decisions: ['defer'] }, report, date));
});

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
  assert.throws(() => decisions(record, report, ids, true));
  record.reports[report].F1 = { ...entry, decision: 'duplicate', issue: '#7' };
  decisions(record, report, ids, true);
  record.reports[report].F1.issue = '#8';
  assert.throws(() => decisions(record, report, ids, true));
  record.reports[report].F1 = entry;
  entry.by = 'human';
  assert.throws(() => decisions(record, report, ids));
});
