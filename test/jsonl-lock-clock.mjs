import assert from 'node:assert/strict';

// One synchronous call at a time. Only pauseSync advances the clock; jsonl still reads
// the holder on disk and asks the OS whether it lives, including at the deadline.
export function withLockClock(trace, call) {
  const [now, wait, kill] = [Date.now, Atomics.wait, process.kill];
  const start = Date.now();
  let reads = 0;
  Object.assign(trace, { checks: 0, waits: 0, elapsed: 0, violation: null });
  const reject = (message) => {
    trace.violation ??= new Error(message);
    throw trace.violation;
  };
  function checkOwner(...args) {
    if (args.length !== 2 || args[0] !== process.pid || args[1] !== 0) reject('unexpected owner probe');
    if (trace.checks !== trace.waits || trace.checks >= 501) reject('extra owner check');
    try {
      const alive = Reflect.apply(kill, this, args);
      if (alive === true) trace.checks++;
      else trace.violation ??= new Error('owner check failed');
      return alive;
    } catch (error) {
      // jsonl catches errors from process.kill.
      trace.violation ??= error;
      throw error;
    }
  }
  function poll(view, index, expected, ms) {
    if (arguments.length !== 4 || !(view instanceof Int32Array) || view.length !== 1 || view[0] !== 0
      || !(view.buffer instanceof SharedArrayBuffer) || view.buffer.byteLength !== 4
      || index !== 0 || expected !== 0 || ms !== 10) reject('unexpected lock poll');
    if (trace.checks !== trace.waits + 1) reject('missing owner check');
    if (trace.waits >= 500) reject('extra lock poll');
    trace.waits++;
    trace.elapsed += ms;
    reads = 0;
    return 'timed-out';
  }
  try {
    Date.now = () => {
      if (++reads > 1000) reject('lock clock stalled');
      return start + trace.elapsed;
    };
    Atomics.wait = poll;
    process.kill = checkOwner;
    return call();
  } finally {
    try {
      if (process.kill !== kill) process.kill = kill;
    } finally {
      try {
        if (Atomics.wait !== wait) Atomics.wait = wait;
      } finally {
        if (Date.now !== now) Date.now = now;
      }
    }
  }
}

export function verifyPolls(trace) {
  if (trace.violation) throw trace.violation;
  assert.deepEqual([trace.waits, trace.elapsed, trace.checks], [500, 5000, 501], 'incomplete lock trace');
}
