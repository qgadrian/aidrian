// Names the stage at which a live proof failed, in the proof's own fixed words. A failed command's or assertion's message
// can hold a prompt, a terminal frame, a tool's text, or a private path, so a proof prints the stage and never the message.
const stages = new WeakMap();

// Runs `work`, sync or async, and gives its result. What it throws passes on unchanged, with `name` as its stage unless a
// stage inside `work` named it first.
export function stage(name, work) {
  const fail = error => {
    if (typeof error === 'object' && error !== null && !stages.has(error)) stages.set(error, name);
    throw error;
  };
  try {
    const result = work();
    return typeof result?.then === 'function' ? result.then(value => value, fail) : result;
  } catch (error) {
    return fail(error);
  }
}

// The stage `error` was thrown in, or null. Nothing on the error itself can name one.
export const failedStage = error => stages.get(error) ?? null;

// Where a standalone run stood when it ended without success: before its first model request, on one the model had not
// answered, or past the last answer, when it works on or shuts down. Times are seconds from the start, `arrivals` each
// request's, in milliseconds like `started` and `ended`; `answered` counts the replies sent.
export function runStage({ started, ended, arrivals, answered, timedOut }) {
  const at = ms => `${((ms - started) / 1000).toFixed(1)} s`;
  const how = `${timedOut ? 'timed out' : 'exited'} at ${at(ended)}`;
  if (!arrivals.length) return `startup: ${how}, before any model request`;
  const seen = `model requests: ${arrivals.length}, the first at ${at(arrivals[0])}, the last at ${at(arrivals.at(-1))}`;
  return `${answered < arrivals.length ? 'a model request' : 'work or shutdown after the last answer'}: ${how}; ${seen}`;
}
