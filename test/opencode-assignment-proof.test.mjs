import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-assignment-proof.mjs';

function sample(mode) {
  const children = { 'aidrian-explorer': 'ses_a', 'aidrian-code-reviewer': 'ses_b' };
  const root = { sessionID: 'ses_root', status: 'completed' };
  const events = Object.entries(children).map(([target, child]) => ({ ...root, target, child }));
  const path = 'AMBER17-BLUE42.txt';
  events.push({ ...root, path, boundaries: ['completed'] });
  return [mode, root.sessionID, events, children, [['ses_b', 'BLUE42'], ['ses_a', 'AMBER17']],
    [mode, 'receipt', 'summary', 'receipt', path, 'read-ok']];
}

test('parallel launch callbacks do not determine parent receipt order', () => {
  for (const mode of ['build', 'aidrian-coordinator']) {
    const args = sample(mode);
    verify(...args);
    const events = args[2];
    [events[0], events[1]] = [events[1], events[0]];
    verify(...args);
  }
});

test('identity, receipt, completed compaction, both markers and read output are independent requirements', () => {
  for (const change of [
    args => { args[2][0].child = 'ses_b'; },
    args => { args[4][1][0] = 'ses_other'; },
    args => args[4].reverse(),
    args => args[5].splice(2, 1),
    args => { args[2][2].boundaries = ['failed']; },
    args => { args[5][4] = 'AMBER17.txt'; },
    args => { args[2][2].path = 'BLUE42.txt'; },
    args => args[5].pop(),
  ]) {
    const args = sample('build');
    change(args);
    assert.throws(() => verify(...args), assert.AssertionError);
  }
});
