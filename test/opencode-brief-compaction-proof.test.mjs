import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runCompaction, verify } from '../scripts/opencode-brief-compaction-proof.mjs';
import { runAssignments } from '../scripts/opencode-assignment-proof.mjs';
import { cliVersion } from '../scripts/opencode-proof-version.mjs';
import { compareVersions, readings } from '../scripts/opencode-proof-readings.mjs';

// The releases this file hands the substituted runner. Nothing starts here: no host, no provider, no probe. The case
// holds `runBriefPair`'s comparison of the two trials' releases and says nothing about either probe, which is why it
// is the one suite reference to both runners and neither is covered by it. What those probes answered, and on which
// host, is recorded in docs/providers/opencode.md § Live probe readings.
//
// They are derived from that table rather than written here, two minors past the newest reading in it, so no reading
// can ever be a release this file invented and no run on a real release collides with one. A pair written in by hand
// would either have to be refused as a reading, which turns two real releases away from the table for good, or stand
// beside it unrelated, which is how a stub's pass comes to read as a probe's.
const RECORDED = readings();
const newest = RECORDED.map(({ version }) => version).sort(compareVersions).at(-1);
const FABRICATED = [1, 2].map(ahead => `${newest.split('.')[0]}.${Number(newest.split('.')[1]) + ahead}.0`);

for (const pair of [runCompaction, runAssignments]) {
  test(`${pair.name} compares the validated CLI releases from both trials`, async () => {
    assert.ok(RECORDED.every(({ version }) => compareVersions(FABRICATED[0], version) > 0),
      'this stub feeds a release a reading could be taken on');
    const trial = second => {
      const versions = [FABRICATED[0], second];
      return pair(async () => cliVersion(`opencode v${versions.shift()}`));
    };
    await assert.rejects(trial(FABRICATED[1]), /OpenCode release changed/u);
    assert.equal(await trial(FABRICATED[0]), FABRICATED[0]);
  });
}

const child = 'ses_child';
function sample(compact) {
  const input = { agent: 'general', description: 'Check original brief', prompt: 'ORIGINAL_BRIEF' };
  const original = { id: 'dispatch', message: 'msg_first', agent: 'build', input, status: 'completed', sessionID: child };
  const running = { id: 'resume', message: 'msg_next', agent: 'build', status: 'running',
    input: { ...input, prompt: 'FOLLOWUP_BRIEF', sessionID: child } };
  const boundaries = compact ? [{ id: 'msg_boundary', status: 'completed' }] : [];
  const retained = compact ? [] : [original];
  return [
    { stage: 'FIRST', boundaries: [], calls: [original] },
    { stage: 'before', boundaries, calls: [...retained, running] },
    { stage: 'FINAL', boundaries, calls: [...retained, { ...running, status: 'completed', sessionID: child }] },
  ].map(event => structuredClone({ ...event, parent: 'ses_parent', child }));
}

test('only the control retains the original dispatch through resume', () => {
  for (const compact of [false, true]) {
    const events = sample(compact);
    verify(events, child, compact);
    events[1].calls = sample(!compact)[1].calls;
    assert.throws(() => verify(events, child, compact), assert.AssertionError);
  }
});

test('loss requires a completed boundary before resume and a verified original dispatch', () => {
  for (const change of [
    events => { events[1].boundaries = []; },
    events => { events[1].boundaries[0].status = 'failed'; },
    events => { events[0].calls[0].message = 1; },
    events => { for (const event of events.slice(1)) event.boundaries[0].id = 'msg_next'; },
    events => { for (const event of events.slice(1)) event.boundaries[0].id = 42; },
    events => { events[0].calls[0].sessionID = 'ses_other'; },
    events => { events[0].calls[0].input.prompt = 'FOLLOWUP_BRIEF'; },
  ]) {
    const events = sample(true);
    change(events);
    assert.throws(() => verify(events, child, true), assert.AssertionError);
  }
});

test('the same parent must resume the original child and finish the observed call', () => {
  for (const change of [
    events => { events[1].parent = 'ses_other'; },
    events => { events[1].calls[0].input.sessionID = 'ses_other'; },
    events => { events[2].child = 'ses_other'; },
    events => { events[2].calls[0].message = 'msg_other'; },
    events => { events[2].calls[0].status = 'running'; },
  ]) {
    const events = sample(true);
    change(events);
    assert.throws(() => verify(events, child, true), assert.AssertionError);
  }
});
