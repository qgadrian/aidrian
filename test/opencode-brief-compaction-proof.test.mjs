import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runCompaction, verify } from '../scripts/opencode-brief-compaction-proof.mjs';
import { runAssignments } from '../scripts/opencode-assignment-proof.mjs';
import { cliVersion } from '../scripts/opencode-proof-version.mjs';
import { readings } from '../scripts/opencode-proof-readings.mjs';

// The releases this file hands the substituted runner. Nothing starts here: no host, no provider, no probe. The case
// holds `runBriefPair`'s comparison of the two trials' releases and says nothing about either probe, which is why it
// is the one suite reference to both runners and neither is covered by it. What those probes answered, and on which
// host, is recorded in docs/providers/opencode.md § Live probe readings; the last assertion keeps these releases out
// of it, since a reading on a release only this file invents is a run nobody took.
const FABRICATED = ['2.10.0', '2.10.1'];

for (const pair of [runCompaction, runAssignments]) {
  test(`${pair.name} compares the validated CLI releases from both trials`, async () => {
    const trial = second => {
      const versions = [FABRICATED[0], second];
      return pair(async () => cliVersion(`opencode v${versions.shift()}`));
    };
    await assert.rejects(trial(FABRICATED[1]), /OpenCode release changed/u);
    assert.equal(await trial(FABRICATED[0]), FABRICATED[0]);
    assert.deepEqual(readings().filter(row => FABRICATED.includes(row.version)), [],
      'a recorded reading names a release only this stub invents');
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
