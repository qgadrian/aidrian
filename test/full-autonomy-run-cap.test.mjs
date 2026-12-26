// The merge gate of a project run's confined issue session on a pull request whose review stopped at its round limit
// (docs/config.md#full-autonomy): its one open finding, filed as a follow-up issue, stands in for the Human only while
// this machine's full autonomy switch is on, which the session reads from its start row and the run's machine.json.
// test/round-cap-filed-merge.test.mjs holds the stand-in's other checks, in a main checkout.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { MACHINE_FILE } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { begin, gate, openRun, PR } from './full-autonomy-run-fixture.mjs';
import { capped, filing, finding } from './round-cap-filed-fixture.mjs';

test('a confined issue session merges past the round cap on a filed finding, until the machine turns full autonomy off', (t) => {
  if (process.getuid?.() === 0) return t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
  const fx = openRun(t, { branch: 'feat/eng-1-export', files: ['src/export.js'] });
  const { entry, issue: filed, comment } = filing({ repo: 'acme/widgets', pr: PR, ids: ['R2-1'] });
  fx.forge.trails[PR].comments.push(comment);
  fx.forge.issue = (repo, n) => (repo === 'acme/widgets' && n === 9 ? filed : null);
  const review = capped([finding('R2-1', 'medium')], { entry });
  const issue = begin(fx);
  const recorded = () => [fx.rows().findLast((row) => row.event === 'start').machine.fullAutonomy, JSON.parse(readFileSync(path.join(runFolder(fx.state, 'launch'), MACHINE_FILE), 'utf8')).fullAutonomy];

  const allowed = `auto-merge allowed for #${PR} at abcdef1 with round-cap-filed in place of the Human's answer at the round cap (R2-1 filed as acme/widgets#9), this check merges nothing: squash, delete the branch, keep the worktree`;
  assert.deepEqual(gate(fx, issue, review), { code: 0, out: [allowed], err: [] });
  assert.deepEqual(recorded(), ['on', 'on']);
  fx.machine(false);
  fx.drive('wait', 'launch', '--max-wait', '0');
  assert.deepEqual(recorded(), ['on', 'off'], 'the next wait read lowers the switch');
  const off = gate(fx, issue, review);
  assert.equal(off.code, 1);
  assert.match(off.out[0], /^auto-merge off for #11: the review of head abcdef1 is `round_limit`, and the follow-up issue recorded for it cannot stand in for the Human: full autonomy is off \(this machine has not opted in \(autonomy\.full in \.aidrian\.local\.json of the project run's main checkout/u);
  return undefined;
});
