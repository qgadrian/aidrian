// A project run with no Human whose issue's session meets a decision in a paused domain and lands a pull request that
// passes (test/full-autonomy-run-fixture.mjs). Each piece has its own tests; this one plays them together.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { playRun } from './full-autonomy-run-fixture.mjs';

test('a run ends with no question to the Human when its session meets a paused decision and lands a pull request', (t) => playRun(t, {
  branch: 'feat/eng-1-export',
  files: ['src/export.js'],
  // The non-security decision in a paused domain: the session decides it, and asks nobody.
  asks: (decide) => {
    const decided = decide();
    assert.deepEqual([decided.authority, decided.rule, decided.unattended, decided.pastPause], ['decide', 'mode', null, true], JSON.stringify(decided));
  },
}));
