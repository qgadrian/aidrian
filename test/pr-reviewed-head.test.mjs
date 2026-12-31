// `aidrian pr reviewed-head`: whether this machine's review record certifies the pull request's current head, the first
// step before `gh pr ready` (lib/pr-reviewed-head.mjs). Lesson a6361b08: a draft was marked ready on green checks three
// commits past the head its review covered, and a refusal keyed on the gate's reason `review` would also have held every
// `none_needed` one. Nothing here reaches GitHub: the forge is a stub.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { coverageProblem, headProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { runReviewedHead } from '../plugins/aidrian/lib/pr-reviewed-head.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const URL = 'https://github.com/acme/notes/pull/7';

function project(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-reviewed-head-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  return projectAt(dir);
}

// A record whose last outcome is `status` on `head`, with a round on `roundHead`, or no round when it is null, and the
// pass results `passes`, by id.
const record = (at, status, head, roundHead = head, passes = {}) => {
  const state = emptyState(7, 'acme/notes');
  if (roundHead) state.rounds.push({ head: roundHead });
  state.passes = passes;
  state.outcome = { status, head, at: '2026-12-31T08:43:53.000Z' };
  writeLocalState(at, state);
};
// A pass result an attest records: its head, reviewer, and count of findings.
const attested = (head) => ({ head, reviewer: 'code-reviewer', findings: 1, open: 0, verdicts: [], at: '2026-12-31T08:40:00.000Z' });

const run = (at, view = { number: 7, url: URL, headRefOid: HEAD }, argv = ['7']) => {
  const lines = [];
  const forge = { change: () => (view instanceof Error ? (() => { throw view; })() : view) };
  const exit = runReviewedHead(argv, at, { forge, log: (line) => lines.push(line), error: (line) => lines.push(line) });
  return { exit, out: lines.join('\n') };
};

test('reviewed-head exits 2 with no record, or a record of another head, and 0 on a head it certifies, none_needed included', (t) => {
  const at = project(t);
  assert.equal(run(at).exit, 2, 'no record: nothing certifies the head');
  record(at, 'extension_check', OLD);
  const stale = run(at);
  assert.equal(stale.exit, 2);
  assert.match(stale.out, /the last review covered bbbbbbb, not head aaaaaaa/u);
  record(at, 'none_needed', HEAD);
  const prose = run(at);
  assert.deepEqual([prose.exit, /`none_needed`/u.test(prose.out)], [0, true], prose.out);
  record(at, 'received', HEAD);
  assert.equal(run(at).exit, 0);
  // An attempt that reviewed nothing records the head it tried: no coverage.
  record(at, 'too_large', HEAD, null);
  const large = run(at);
  assert.deepEqual([large.exit, /ended `too_large`, which is no review of it/u.test(large.out)], [2, true], large.out);
  // An abandoned round: opened on the head, its dispatched agent never attested, then the cap. No coverage.
  record(at, 'round_limit', HEAD);
  const abandoned = run(at);
  assert.deepEqual([abandoned.exit, /ended `round_limit`, with no completed pass on it/u.test(abandoned.out)], [2, true], abandoned.out);
  // A write keeps the passes already on disk, so these only add one, each under its own id.
  record(at, 'round_limit', HEAD, HEAD, { 'code-reviewer': attested(OLD) });
  assert.equal(run(at).exit, 2, 'round_limit whose only completed pass is on another head');
  record(at, 'round_limit', HEAD, HEAD, { 'security-engineer': attested(HEAD) });
  assert.equal(run(at).exit, 0, 'round_limit after a pass completed on the head');
});

test('reviewed-head exits 3 on a usage error or a read that fails', (t) => {
  const at = project(t);
  assert.equal(run(at, undefined, []).exit, 3);
  assert.equal(run(at, undefined, ['7', '--head']).exit, 3);
  assert.equal(run(at, new Error('HTTP 502')).exit, 3);
  assert.equal(run(at, { number: 7, url: URL, headRefOid: 'abc' }).exit, 3, 'no full head commit');
});

// The merge gate's SHA comparison stays apart from coverage: outcomeProblems judges the status itself.
test('headProblem compares the head alone, whatever the outcome status', () => {
  assert.match(headProblem(null, HEAD), /holds no review record/u);
  assert.match(headProblem({ outcome: null }, HEAD), /no finished review/u);
  for (const status of ['received', 'none_needed', 'round_limit', 'too_large', 'error']) assert.equal(headProblem({ outcome: { status, head: HEAD } }, HEAD), null, status);
  assert.match(headProblem({ outcome: { status: 'received', head: OLD } }, HEAD), /covered bbbbbbb, not head aaaaaaa/u);
});

// Fails closed: only received and none_needed on the head cover it, and round_limit only with a pass completed on it.
test('coverageProblem counts received, none_needed, and round_limit with a completed pass on the head, and nothing else', () => {
  const at = (status, rounds = [], passes = {}) => ({ rounds, passes, outcome: { status, head: HEAD } });
  for (const status of ['received', 'none_needed']) assert.equal(coverageProblem(at(status), HEAD), null, status);
  const done = { 'code-reviewer': attested(HEAD) };
  assert.equal(coverageProblem(at('round_limit', [{ head: OLD }, { head: HEAD }], done), HEAD), null, 'round_limit after a pass completed on the head');
  assert.equal(coverageProblem(at('round_limit', [{ head: HEAD }], { a: attested(HEAD.slice(0, 12)) }), HEAD), null, 'a pass named by a short head');
  // Lesson R3-11: a round opened on the head whose dispatched agent never attested, then the cap, is no review of it.
  assert.match(coverageProblem(at('round_limit', [{ head: HEAD }]), HEAD), /ended `round_limit`, with no completed pass on it/u, 'an abandoned round');
  assert.match(coverageProblem(at('round_limit'), HEAD), /with no completed pass on it/u, 'no round and no pass');
  assert.match(coverageProblem(at('round_limit', [{ head: HEAD }], { a: attested(OLD) }), HEAD), /no completed pass/u, 'a pass on another head');
  // Neither a result that only carries earlier findings forward nor a pass entry with no count of findings is a completed pass.
  const carried = { a: { head: HEAD, at: '2026-12-31T08:40:00.000Z', files: null, carried: [{ id: 'R1-1' }] } };
  assert.match(coverageProblem(at('round_limit', [{ head: HEAD }], carried), HEAD), /no completed pass/u, 'a carried-only result');
  assert.match(coverageProblem(at('round_limit', [{ head: HEAD }], { a: { head: HEAD, reviewer: 'x' } }), HEAD), /no completed pass/u, 'no findings count');
  assert.match(coverageProblem({ outcome: { status: 'round_limit', head: HEAD } }, HEAD), /no completed pass/u, 'a record with no passes');
  for (const status of ['too_large', 'error', 'incomplete', 'stuck', 'unsatisfied', 'timed_out', 'blocked_quota', 'running', 'some_new_status', undefined]) {
    assert.match(coverageProblem(at(status, [{ head: HEAD }], done), HEAD), /which is no review of it/u, String(status));
  }
  assert.match(coverageProblem({ rounds: [{ head: HEAD }], outcome: { status: 'received', head: OLD } }, HEAD), /covered bbbbbbb/u, 'another head');
  assert.match(coverageProblem(null, HEAD), /holds no review record/u);
});
