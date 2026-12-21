import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withHome } from '../scripts/opencode-attended-proof.mjs';
import { terminal, verify } from '../scripts/opencode-running-agents-proof.mjs';

test('requires the held child, completed delivery and both final idle events', () => {
  const root = { role: 'ROOT', sessionID: 'root' };
  const events = [root, root, { role: 'WORKER', sessionID: 'child' },
    { sessionID: 'root', background: [{ childSessionID: 'child' }] },
    { sessionID: 'child', parentID: 'root', background: [] },
    { ...root, users: ['<background-result kind="subagent" sessionID="child" state="completed" description="Run WORKER">\nWORKER_DONE\n</background-result>'] },
    { sessionID: 'root', background: [] }];
  verify(events, 'root', 'child');
  for (const index of [6, 4]) {
    const reordered = events.with(5, events[index]).with(index, events[5]);
    assert.throws(() => verify(reordered, 'root', 'child'), assert.AssertionError);
  }
  for (const index of [4, 6]) assert.throws(() => verify(events.toSpliced(index, 1), 'root', 'child'));
  assert.throws(() => verify(events, 'root', 'other'));
  events[5].users = [];
  assert.throws(() => verify(events, 'root', 'child'));
});

test('only the exact cockpit heading and marked child title release the child',
  { skip: process.platform !== 'darwin' }, async t => {
    if (spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize']).status !== 0)
      return t.skip('Requires python3 with termios.tcsetwinsize');
    for (const [row, rendered] of [
      ['Running agents · 1 ◐ Run WORKER', true],
      ['Running agents · 1 Run WORKER', false],
      ['Run WORKER', false],
      ['Running agents · 10 ◐ Run WORKER', false],
      ['Running agents · 1 ◐ Run WORKERS', false],
    ]) {
      await withHome(tmpdir(), async dir => {
        const result = spawnSync('python3', ['-c', terminal, '1', 'python3', '-c',
          `import time; print("CockpitTrial ${row} CockpitIdle", flush=True); time.sleep(3)`],
        { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8' });
        if (rendered) assert.equal(result.status, 0, result.stderr);
        else assert.match(result.stderr, /TimeoutError/u);
        assert.equal(existsSync(join(dir, 'rendered')), rendered, row);
      });
    }
  });
