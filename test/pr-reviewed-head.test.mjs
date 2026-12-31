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

// A record whose last outcome is `status` on `head`, with a round on `roundHead`, or no round when it is null.
const record = (at, status, head, roundHead = head) => {
  const state = emptyState(7, 'acme/notes');
  if (roundHead) state.rounds.push({ head: roundHead });
  state.outcome = { status, head, at: '2026-12-31T08:43:53.000Z' };
  writeLocalState(at, state);
};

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
  record(at, 'round_limit', HEAD);
  assert.equal(run(at).exit, 0, 'round_limit after a round on the head');
  record(at, 'round_limit', HEAD, OLD);
  assert.equal(run(at).exit, 2, 'round_limit with its rounds on another head');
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

// Fails closed: only received and none_needed on the head cover it, and round_limit only with a round recorded on it.
test('coverageProblem counts received, none_needed, and round_limit with a round on the head, and nothing else', () => {
  const at = (status, rounds = []) => ({ rounds, outcome: { status, head: HEAD } });
  for (const status of ['received', 'none_needed']) assert.equal(coverageProblem(at(status), HEAD), null, status);
  assert.equal(coverageProblem(at('round_limit', [{ head: OLD }, { head: HEAD }]), HEAD), null, 'round_limit after a round on the head');
  assert.match(coverageProblem(at('round_limit'), HEAD), /ended `round_limit`, with no round recorded on it/u);
  assert.match(coverageProblem(at('round_limit', [{ head: OLD }]), HEAD), /`round_limit`, with no round recorded on it/u);
  assert.match(coverageProblem({ outcome: { status: 'round_limit', head: HEAD } }, HEAD), /no round recorded/u, 'a record with no rounds list');
  for (const status of ['too_large', 'error', 'incomplete', 'stuck', 'unsatisfied', 'timed_out', 'blocked_quota', 'running', 'some_new_status', undefined]) {
    assert.match(coverageProblem(at(status, [{ head: HEAD }]), HEAD), /which is no review of it/u, String(status));
  }
  assert.match(coverageProblem({ rounds: [{ head: HEAD }], outcome: { status: 'received', head: OLD } }, HEAD), /covered bbbbbbb/u, 'another head');
  assert.match(coverageProblem(null, HEAD), /holds no review record/u);
});
