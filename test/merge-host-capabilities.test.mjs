import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { cliForge, HEAD, repo } from './merge-trust-fixture.mjs';

test('a bridge without merge guard delivery gets neither approval nor a merge command', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const args of [['7', '--json'], ['7', '--check', '--json']]) {
    for (const capabilities of [{}, { mergeGuard: false }]) {
      const { forge } = cliForge(r.text);
      const lines = [];
      const code = runAutoMergeCommand(args, r.project, { forge, runHost: { name: 'Example', delivery: 'bridge', capabilities },
        out: { log: (line) => lines.push(line), error: assert.fail } });
      assert.equal(code, 1);
      const result = JSON.parse(lines[0]);
      assert.equal(result.reason, 'host');
      assert.equal(result.effective, false);
      assert.equal(result.command, undefined);
    }
  }
});
