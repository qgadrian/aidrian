// The wait scripts/run-tests.mjs keeps, once a signal ended its runner, for the test files still running, apart so a
// test drives it with its own clock and process probes.

import { pauseSync, pidRuns } from '../plugins/aidrian/lib/fs.mjs';
import { processState } from '../plugins/aidrian/lib/hosts/process-identity.mjs';
import { runCommand } from '../plugins/aidrian/lib/hosts/process.mjs';

// The longest pause between two steps of the wait.
const STEP_MS = 20;

// The process table's state of `pid`, read within `timeout` milliseconds, or null.
const tableState = (pid, timeout) => processState(pid, (program, args, options) => runCommand(program, args, { ...options, timeout }));

// Waits until none of `pids` still runs, for at most `limit` milliseconds by `now`. A zombie no parent reaped yet writes
// nothing more, so it counts as ended, and the table is read only while the signal-free probe `alive` finds the pid.
// The deadline is checked before each table read, and each read gets only the time left, so however many pids the probe
// still finds, the wait ends by its deadline.
export function awaitFiles(pids, limit, { now = () => Math.floor(performance.now()), alive = pidRuns, state = tableState, pause = pauseSync } = {}) {
  const end = now() + limit;
  const runs = (pid) => {
    const left = end - now();
    return left > 0 && alive(pid) && !state(pid, left)?.zombie;
  };
  while (pids.some(runs)) {
    const left = end - now();
    if (left <= 0) return;
    pause(Math.min(STEP_MS, left));
  }
}
