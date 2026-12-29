import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { check, observations, report } from '../scripts/opencode-foreign-root-proof.mjs';

// OpenCode 2.6.7 standalone, 2026-12-29, from node scripts/opencode-foreign-root-proof.mjs. Session ids replaced.
// The server served `alpha`, the probe ran in neither directory, and every create named its directory in the body
// while the request header named `alpha`, the directory the caller itself was working in.
const recorded = [
  { name: 'root-alpha', at: 'alpha', get: 'alpha', foreign: 'alpha', listed: ['alpha'], parentID: null },
  { name: 'root-beta', at: 'beta', get: 'beta', foreign: 'beta', listed: ['beta'], parentID: null },
  { name: 'child-beta', at: 'alpha', get: 'alpha', foreign: 'alpha', listed: ['alpha'], parentID: 'ses_disposable' },
  { name: 'root-absent', at: 'absent', get: 'absent', foreign: 'absent', listed: ['absent'], parentID: null, onDisk: false },
];

test('the recorded run holds every answer the guide states about a named directory', () => {
  const seen = observations(recorded);
  check(seen);
  // The reading itself: a parentless create puts the root in the directory it names even though neither the server
  // nor the caller runs there, and a create with a parent never does, because the handler drops the named location.
  assert.equal(seen['root-beta'].get, 'beta');
  assert.equal(seen['child-beta'].get, 'alpha');
  assert.match(report('2.6.7', seen), /^OpenCode 2\.6\.7: /u);
  assert.match(report('2.6.7', seen), /lands in beta, re-read as beta and as beta from the other directory, listed under beta/u);
  assert.match(report('2.6.7', seen), /the named path still does not exist afterwards$/u);
});

test('each answer that moves fails the check, and a refusal is reported rather than passed off', () => {
  // One answer a host upgrade could move, each on its own: the check must fail on every one of them, so the probe
  // cannot report a host that stopped honouring a named directory, or started honouring one on a child, as unchanged.
  const moved = [
    { name: 'root-beta', at: 'alpha', get: 'alpha', listed: ['alpha'] },
    { name: 'root-beta', get: 'alpha' },
    { name: 'root-beta', listed: ['alpha'] },
    { name: 'root-beta', listed: ['alpha', 'beta'] },
    { name: 'root-beta', foreign: 'alpha' },
    { name: 'root-alpha', get: 'beta' },
    { name: 'child-beta', at: 'beta', get: 'beta', listed: ['beta'] },
    { name: 'child-beta', listed: [] },
    { name: 'root-absent', onDisk: true },
    { name: 'root-absent', at: 'beta', get: 'beta' },
  ];
  for (const change of moved) {
    const rows = recorded.map(row => (row.name === change.name ? { ...row, ...change } : row));
    assert.throws(() => check(observations(rows)), assert.AssertionError, `no answer moved for ${JSON.stringify(change)}`);
  }
  // A create the host refused is a reading too, and never an answer about where the session landed.
  for (const name of ['root-alpha', 'root-beta', 'child-beta']) {
    const rows = recorded.map(row => (row.name === name ? { name, error: '400: refused' } : row));
    const seen = observations(rows);
    assert.equal(seen[name].outcome, 'refused');
    assert.equal(seen[name].get, undefined);
    assert.throws(() => check(seen), assert.AssertionError, `a refused ${name} passed the check`);
    assert.match(report('2.6.7', seen), /refused: 400: refused/u);
  }
  // The one create 2.6.7 does refuse nowhere: a path that does not exist is taken, so a refusal there is a change.
  assert.throws(() => check(observations(recorded.map(row =>
    (row.name === 'root-absent' ? { name: row.name, error: '400: Folder not found' } : row)))), assert.AssertionError);
});
