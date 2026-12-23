import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { check, observations, report } from '../scripts/opencode-linked-child-proof.mjs';

const main = '/probe/main';
const linked = '/probe/linked';
const marker = '0f2d4c6a';
const places = { main, linked, marker };

// The rows OpenCode 2.6.7 wrote in the live trial, in their recorded order and shape.
function recorded(changes = {}) {
  const at = directory => ({ directory });
  const rows = [
    { created: at(main), root: at(main) },
    { tool: 'read', input: { path: 'start.txt' }, role: 'aidrian-coordinator', at: at(main), version: '2.6.7' },
    { move: { value: null }, after: at(linked) },
    { tool: 'subagent', input: { agent: 'aidrian-explorer', sessionID: 'ses_child' }, at: at(main), version: '2.6.7' },
    { resume: at(linked), checks: [{ valid: true }, { valid: true }], accepted: true },
    { tool: 'read', input: { path: 'marker.txt' }, role: 'aidrian-explorer', at: at(linked), version: '2.6.7' },
    { answer: `Read file\n1: linked ${marker}` },
  ];
  return rows.map((row, index) => ({ ...row, ...changes[index] }));
}

test('the trial reads the two answers the guide states out of the recorded rows', () => {
  const seen = observations(recorded(), places);
  assert.deepEqual(seen, { version: '2.6.7', created: 'main', move: 'accepted', relocated: 'linked',
    correction: 'linked', verdict: 'accepted', followUp: 'linked', marker: 'linked' });
  check(seen);
  assert.equal(report(seen), 'OpenCode 2.6.7: created in the main checkout; session move accepted; ' +
    'child then in the linked checkout; correction saw the linked checkout; the check accepted it; ' +
    'the follow-up ran in the linked checkout and read the linked marker');
});

test('a host that changes either answer fails the probe, naming the behaviour that moved', () => {
  const cases = [
    [{ 0: { created: { directory: linked } } }, /creation no longer ignores/u],
    [{ 2: { move: { error: 'Unable to move session' } } }, /no longer relocates an idle child/u],
    [{ 2: { after: { directory: main } } }, /no longer relocates an idle child/u],
    [{ 4: { resume: { directory: main } } }, /no longer reaches the relocated child/u],
    [{ 4: { accepted: undefined, refused: 'Cannot verify the original direct child' } }, /no longer reaches/u],
    [{ 5: { at: { directory: main } } }, /no longer runs in the linked checkout/u],
    [{ 6: { answer: `Read file\n1: main ${marker}` } }, /no longer runs in the linked checkout/u],
  ];
  for (const [changes, message] of cases) {
    assert.throws(() => check(observations(recorded(changes), places)), message, JSON.stringify(changes));
  }
});

test('a trial that never reached a stage reports no answer rather than a passing one', () => {
  const seen = observations(recorded().slice(0, 2), places);
  assert.deepEqual([seen.move, seen.relocated, seen.correction, seen.verdict, seen.followUp],
    ['none', 'other', 'other', 'none', 'other']);
  assert.throws(() => check(seen), /no longer relocates an idle child/u);
  const twice = recorded().concat({ tool: 'read', input: { path: 'marker.txt' }, at: { directory: main } });
  assert.equal(observations(twice, places).followUp, 'other');
});
