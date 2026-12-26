// A preload for a hook a test runs as a program, `node --import <this file> <hook>`: it blocks the process for
// SLOW_START_MS before anything else of the hook loads, as a loaded machine delays node's own start, every module read
// and every syscall on the way to the hook's first line. It blocks rather than spins, so it spends no processor time:
// a test that bounds the hook's work by its processor time measures the same work with the delay as without it.
// With no SLOW_START_MS it does nothing, so node --test, which loads every file under test/, finds a file with no tests.

const ms = Number(process.env.SLOW_START_MS ?? 0);
if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
