// Records every process a module starts, from the moment this module is imported. Import it ABOVE the module under
// test: a module that launches for its effects does so while it is being imported, before any test body runs, so a spy
// installed inside a test would see nothing. `launches` is shared, append-only and never blocks a call.
//
// This exists because a source check cannot answer the question. A regular expression over imports sees the spellings
// it was written for: a bare `import './sibling.mjs'` has no `from` clause, `export * from './sibling.mjs'` has no
// `import` keyword, and a double-quoted specifier matches no single-quoted pattern. Each of those leaves a launcher in
// while the source reads clean. What a launcher cannot hide from is having been called, which is what this records.
//
// It wraps the same functions and republishes them the same way `scripts/test-state.mjs` does for the per-file budget,
// so a named import taken by an already-loaded module resolves to the wrapper too (syncBuiltinESMExports). What it
// does not see is a launch that never goes through this module: `process.binding` reaches the binding directly, and
// only a source check refuses that.

import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';

export const launches = [];
export const resetLaunches = () => launches.splice(0, launches.length);

const NAMES = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

const watched = (name, real) => function (...args) {
  launches.push({ name, program: String(args[0] ?? '') });
  return real.apply(this, args);
};

for (const name of NAMES) {
  const real = childProcess[name];
  const wrapper = watched(name, real);
  if (real[promisify.custom]) wrapper[promisify.custom] = watched(name, real[promisify.custom]);
  childProcess[name] = wrapper;
}
syncBuiltinESMExports();
