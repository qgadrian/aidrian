import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROWS, check, observations, report } from '../scripts/opencode-foreign-root-proof.mjs';

// OpenCode 2.6.7 standalone, 2026-12-29, from node scripts/opencode-foreign-root-proof.mjs. Session ids replaced.
// The server served `alpha`, `beta` was a linked Git worktree of it, `outside` a real directory in no repository,
// `absent` a missing path inside the worktree and `deep` one whose own parent is missing too. The probe ran in none
// of them, and every create named its directory in the body while the request header named `alpha`, the directory
// the caller itself was working in.
const recorded = [
  { name: 'root-alpha', at: 'alpha', get: 'alpha', foreign: 'alpha', listed: ['alpha'], parentID: null, onDisk: true },
  { name: 'root-beta', at: 'beta', get: 'beta', foreign: 'beta', listed: ['beta'], parentID: null, onDisk: true },
  { name: 'child-beta', at: 'alpha', get: 'alpha', foreign: 'alpha', listed: ['alpha'], parentID: 'ses_disposable', onDisk: true },
  { name: 'root-absent', at: 'absent', get: 'absent', foreign: 'absent', listed: ['absent'], parentID: null, onDisk: false },
  { name: 'root-outside', at: 'outside', get: 'outside', foreign: 'outside', listed: ['outside'], parentID: null, onDisk: true },
  { name: 'root-deep', at: 'deep', get: 'deep', foreign: 'deep', listed: ['deep'], parentID: null, onDisk: false },
];

test('the recorded run holds every answer the guide states about a named directory', () => {
  const seen = observations(recorded);
  check(seen);
  // The reading itself: a parentless create puts the root in the directory it names, a linked worktree included,
  // even though neither the server nor the caller runs there; a create with a parent never does, because the handler
  // drops the named location; and no named path is checked, inside a checkout or outside every one.
  assert.equal(seen['root-beta'].get, 'beta');
  assert.equal(seen['child-beta'].get, 'alpha');
  assert.deepEqual([seen['root-absent'].onDisk, seen['root-deep'].onDisk], [false, false]);
  const text = report('2.6.7', seen);
  assert.match(text, /^OpenCode 2\.6\.7: /u);
  assert.match(text, /naming a linked worktree neither the server nor the caller runs in lands in beta, re-read as beta with the caller's own directory in the header and as beta with another, listed under beta/u);
  assert.match(text, /the path inside the worktree still does not exist, the one whose parent is missing still does not exist and the real directory the fixture made now exists$/u);
  // Every row the probe records is a row the check holds, so a row added later cannot go unasserted.
  assert.deepEqual(ROWS.map(([name]) => name), recorded.map(row => row.name));
});

test('each recorded answer is pinned: moving any one of them fails the check', () => {
  // One answer a host upgrade could move, each on its own. Every field of every row appears here, so no value the
  // probe records is merely printed: a host that stopped honouring a named directory, started honouring one on a
  // child, began creating the path it was given, indexed a session nowhere, answered differently depending on who
  // asked, or lost a create's parent must fail rather than read as unchanged.
  const moved = [
    // The headline row, and each read that establishes it.
    { name: 'root-beta', at: 'alpha', get: 'alpha', listed: ['alpha'] },
    { name: 'root-beta', get: 'alpha' },
    { name: 'root-beta', at: 'alpha' },
    { name: 'root-beta', foreign: 'alpha' },
    { name: 'root-beta', listed: ['alpha'] },
    { name: 'root-beta', listed: [] },
    { name: 'root-beta', listed: ['alpha', 'beta'] },
    { name: 'root-beta', parentID: 'ses_invented' },
    { name: 'root-beta', onDisk: false },
    // The parented create, whose whole point is that the named location is dropped.
    { name: 'child-beta', at: 'beta', get: 'beta', listed: ['beta'] },
    { name: 'child-beta', get: 'beta' },
    { name: 'child-beta', foreign: 'beta' },
    { name: 'child-beta', listed: ['beta'] },
    { name: 'child-beta', listed: [] },
    // Without this the probe cannot tell a dropped location from a create that lost its parent and fell back to the
    // server's own directory: both land in alpha.
    { name: 'child-beta', parentID: null },
    { name: 'child-beta', parentID: '' },
    { name: 'child-beta', onDisk: false },
    // The serving directory, as the control.
    { name: 'root-alpha', get: 'beta' },
    { name: 'root-alpha', foreign: 'beta' },
    { name: 'root-alpha', listed: ['beta'] },
    { name: 'root-alpha', parentID: 'ses_invented' },
    { name: 'root-alpha', onDisk: false },
    // The three unchecked paths. `listed` is the "filed under that path" half of the finding: a host that accepted
    // the create, echoed the location and indexed the session nowhere would otherwise pass.
    { name: 'root-absent', at: 'alpha', get: 'alpha' },
    { name: 'root-absent', foreign: 'alpha' },
    { name: 'root-absent', listed: ['alpha'] },
    { name: 'root-absent', listed: [] },
    { name: 'root-absent', listed: ['alpha', 'beta', 'absent'] },
    { name: 'root-absent', parentID: 'ses_invented' },
    { name: 'root-absent', onDisk: true },
    { name: 'root-outside', get: 'alpha' },
    { name: 'root-outside', foreign: 'alpha' },
    { name: 'root-outside', listed: [] },
    { name: 'root-outside', parentID: 'ses_invented' },
    // The fixture's own directory going missing must not read as the host declining to create one.
    { name: 'root-outside', onDisk: false },
    { name: 'root-deep', get: 'outside' },
    { name: 'root-deep', foreign: 'outside' },
    { name: 'root-deep', listed: [] },
    { name: 'root-deep', parentID: 'ses_invented' },
    { name: 'root-deep', onDisk: true },
  ];
  for (const change of moved) {
    const rows = recorded.map(row => (row.name === change.name ? { ...row, ...change } : row));
    assert.throws(() => check(observations(rows)), assert.AssertionError, `no answer moved for ${JSON.stringify(change)}`);
  }
  // An unmeasured answer is not an absence: a row that never read the path fails rather than passing as "did not exist".
  for (const name of ['root-absent', 'root-deep']) {
    const rows = recorded.map(row => (row.name === name ? { ...row, onDisk: undefined } : row));
    assert.throws(() => check(observations(rows)), assert.AssertionError, `an unmeasured ${name} passed as an absence`);
    assert.match(report('2.6.7', observations(rows)), /was not measured/u);
  }
});

test('a refusal and a create never attempted are reported, not passed off as an answer', () => {
  for (const { name } of recorded) {
    const rows = recorded.map(row => (row.name === name ? { name, error: '400: refused' } : row));
    const seen = observations(rows);
    assert.equal(seen[name].outcome, 'refused');
    assert.equal(seen[name].get, undefined);
    assert.throws(() => check(seen), assert.AssertionError, `a refused ${name} passed the check`);
    assert.match(report('2.6.7', seen), /refused: 400: refused/u);
  }
  // The host refuses none of these on 2.6.7, the absent paths included, so a refusal anywhere is a change.
  const absent = observations(recorded.map(row =>
    (row.name === 'root-absent' ? { name: row.name, error: '400: Folder not found' } : row)));
  assert.throws(() => check(absent), assert.AssertionError);
  assert.match(report('2.6.7', absent), /refused: 400: Folder not found/u);
  // A create the probe never attempted, as `child-beta` is when the host refuses the root it would parent to: the
  // row must fail the check and say so, rather than being absent and reading as a pass.
  const missing = observations(recorded.filter(row => row.name !== 'child-beta'));
  assert.equal(missing['child-beta'], undefined);
  assert.throws(() => check(missing), assert.AssertionError);
  assert.match(report('2.6.7', missing), /lands in not reached/u);
});
