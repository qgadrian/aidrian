import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffName, verifyDelivery } from '../scripts/opencode-child-delivery-proof.mjs';

// The shapes the live probe reads back (scripts/opencode-child-delivery-proof.mjs), replayed with no model and no host,
// so the verifier itself is held to what it claims. The probe gives its child no file tool and no shell, so the one
// thing that can write the marker's file is the child stop on the host's vouch: a run that delivers without the vouch,
// or that writes a second file, or whose row records no write, is not that mechanism and fails here.
const handoff = `/state/dispatch/${handoffName}`;
const report = '{"status":"done","decision":"The handoff reached its file."}';
const stop = Object.freeze({ hook_event_name: 'SubagentStop', stop_hook_active: false, agent_id: 'ses_child',
  agent_type: 'general', last_assistant_message: report,
  handoff_request: { markers: [handoff], started_at: 1798578681106, settled: true } });
const row = Object.freeze({ event: 'stop', agent_type: 'general', handoffs_written: 1, sent_back: false, sent_back_for: [] });
const sample = () => ({
  payloads: [{ hook_event_name: 'SessionStart' }, { hook_event_name: 'Stop' }, { ...stop }],
  rows: [{ event: 'dispatch' }, { ...row }],
  written: [handoffName],
  handoff,
});

test('the delivery proof accepts one vouched child stop that wrote the dispatch`s handoff', () => {
  verifyDelivery(sample());
});

test('the delivery proof refuses a run that delivered without the vouch, wrote elsewhere, or logged no write', () => {
  const changes = [
    ['no vouch, which is the reporting-only request', p => { delete p.payloads.at(-1).handoff_request.settled; }],
    ['a vouch that is not the boolean true', p => { p.payloads.at(-1).handoff_request.settled = 'true'; }],
    ['no request at all, which an unverified dispatch gets', p => { delete p.payloads.at(-1).handoff_request; }],
    ['markers other than the dispatch`s', p => { p.payloads.at(-1).handoff_request.markers = ['/state/dispatch/other-general.json']; }],
    ['a start time that is no positive integer', p => { p.payloads.at(-1).handoff_request.started_at = 0; }],
    ['a transcript field, which precludes the request', p => { p.payloads.at(-1).agent_transcript_path = '/t.jsonl'; }],
    ['the other transcript field', p => { p.payloads.at(-1).transcript_path = '/t.jsonl'; }],
    ['a second child stop, so the child was sent back', p => p.payloads.push({ ...stop, stop_hook_active: true })],
    ['no child stop at all, which is the state this change ended', p => { p.payloads = p.payloads.slice(0, 2); }],
    ['a later idle taken for the first of the turn', p => { p.payloads.at(-1).stop_hook_active = true; }],
    ['a report other than the child`s last message', p => { p.payloads.at(-1).last_assistant_message = 'Done.'; }],
    ['an empty dispatch folder', p => { p.written = []; }],
    ['a second file in the dispatch folder', p => p.written.push('stray-general.json')],
    ['a row that records no write', p => { p.rows.at(-1).handoffs_written = 0; }],
    ['a row that records a send-back', p => { p.rows.at(-1).sent_back = true; p.rows.at(-1).sent_back_for = ['handoff']; }],
    ['no stop row', p => { p.rows = p.rows.slice(0, 1); }],
  ];
  for (const [why, change] of changes) {
    const proof = sample();
    change(proof);
    assert.throws(() => verifyDelivery(proof), assert.AssertionError, why);
  }
});
