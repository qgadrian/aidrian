// Names the stage at which a live proof failed, in the proof's own fixed words. A failed command's or assertion's message
// can hold a prompt, a terminal frame, a tool's text, or a private path, so a proof prints the stage and never the message.
import { writeFileSync } from 'node:fs';

const stages = new WeakMap();

// The one writer of a live guard pair, for every probe's `--capture`: `<fixture>-refusal.json` and
// `<fixture>-control.json` under test/fixtures/hosts/opencode/, each { live, script, verdict, provenance, pre }, the
// shape scripts/opencode-evidence.mjs checkGuards reads. `pair` is the refusal's and the control's hook stdin, with its
// folder and session ids already replaced; `provenance(verdict, pre)` is each file's line, which names the version.
export function capturePair(fixture, script, pair, provenance) {
  if (!/^[a-z0-9-]+$/u.test(fixture) || pair.length !== 2) throw new Error(`no guard pair to write for ${fixture}`);
  for (const [i, verdict] of ['refusal', 'control'].entries()) {
    const pre = pair[i];
    const file = new URL(`../test/fixtures/hosts/opencode/${fixture}-${verdict}.json`, import.meta.url);
    writeFileSync(file, JSON.stringify({ live: true, script, verdict, provenance: provenance(verdict, pre), pre }, null, 2) + '\n');
  }
}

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
