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

// Preloaded into a fresh process with `--import`, this reports on exit instead of being read in memory, which is how a
// child run holds the import-time half without depending on where an import sits in the caller's source. The line is
// written whenever the module was preloaded, zero launches included, so a caller asserts two things from it: that the
// flag took effect at all, and that the count is zero. Dropping the flag therefore fails the assertion rather than
// quietly proving nothing. Imported normally, as a test module does, it writes nothing and is read directly.
// The `--import` flag naming this module, in either form. Matching the module's name anywhere in execArgv would also
// match an inline `-e` program that mentions it, which is how the first version of this reported from a process that
// had merely imported the module normally.
const SELF = 'launch-spy.mjs';
const PRELOADED = process.execArgv.some((argument, index) =>
  (argument === '--import' && String(process.execArgv[index + 1] ?? '').includes(SELF))
  || /^--import=/u.test(argument) && argument.includes(SELF));
if (PRELOADED) {
  process.on('exit', () => {
    try {
      process.stderr.write(`launch-spy: ${launches.length} launch(es)\n`);
    } catch {
      // A report that cannot be written leaves the caller's assertion to fail on its absence, which is the safe way round.
    }
  });
}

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
