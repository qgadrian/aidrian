// `aidrian pr reviewed-head`: whether this machine's review record certifies the pull request's current head, the first
// step before `gh pr ready` (lib/pr-reviewed-head.mjs). Lesson a6361b08: a draft was marked ready on green checks three
// commits past the head its review covered, and a refusal keyed on the gate's reason `review` would also have held every
// `none_needed` one. Nothing here reaches GitHub: the forge is a stub.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { headProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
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
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/notes.git'], { cwd: dir });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' } }));
  return projectAt(dir);
}

const record = (at, status, head) => {
  const state = emptyState(7, 'acme/notes');
  state.rounds.push({ head });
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
});

test('reviewed-head exits 3 on a usage error or a read that fails', (t) => {
  const at = project(t);
  assert.equal(run(at, undefined, []).exit, 3);
  assert.equal(run(at, undefined, ['7', '--head']).exit, 3);
  assert.equal(run(at, new Error('HTTP 502')).exit, 3);
  assert.equal(run(at, { number: 7, url: URL, headRefOid: 'abc' }).exit, 3, 'no full head commit');
});

test('headProblem compares the head alone, whatever the outcome status', () => {
  assert.match(headProblem(null, HEAD), /holds no review record/u);
  assert.match(headProblem({ outcome: null }, HEAD), /no finished review/u);
  for (const status of ['received', 'none_needed', 'round_limit']) assert.equal(headProblem({ outcome: { status, head: HEAD } }, HEAD), null, status);
  assert.match(headProblem({ outcome: { status: 'received', head: OLD } }, HEAD), /covered bbbbbbb, not head aaaaaaa/u);
});
