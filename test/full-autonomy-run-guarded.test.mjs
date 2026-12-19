// A project run with no Human whose issue's session lands a pull request that changes a guarded path, which the team's
// config lets through (test/full-autonomy-run-fixture.mjs). test/full-autonomy-run.test.mjs plays the run's other case.

import '../scripts/test-state.mjs';
import test from 'node:test';

import { playRun } from './full-autonomy-run-fixture.mjs';

const GUARDED = '.github/workflows/ci.yml';

test('a run ends with no question to the Human when its session lands a pull request on a guarded path', (t) => playRun(t, {
  branch: 'ci/eng-1-cache',
  files: ['src/cache.js', GUARDED],
  notes: [`guarded paths the config let through (github.autoMerge.includeGuardedPaths): "${GUARDED}"`],
}));
