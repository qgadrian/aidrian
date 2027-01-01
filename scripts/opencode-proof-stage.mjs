// Names the stage at which a live proof failed, in the proof's own fixed words. A failed command's or assertion's message
// can hold a prompt, a terminal frame, a tool's text, or a private path, so a proof prints the stage and never the message.
import { writeFileSync } from 'node:fs';

import { proofVersion } from './opencode-proof-version.mjs';

const stages = new WeakMap();

// The one writer of a live guard pair, for every probe's `--capture`: `<fixture>-refusal.json` and
// `<fixture>-control.json` under test/fixtures/hosts/opencode/, each { live, script, verdict, provenance, pre }, the
// shape scripts/opencode-evidence.mjs checkGuards reads. `pair` is the refusal's and the control's hook stdin, with its
// folder and session ids already replaced, both read on one release. `command` is the probe as it was run, its script
// path first, and `describe(verdict)` the run and its outcome for that verdict. Each file's provenance then opens with
// the release the call itself carried, the day and the command, in that order, which `provenanceProbe` reads back, so
// the pair names the probe whose § Live probe readings row it answers to (test/opencode-fixtures.test.mjs).
export function capturePair(fixture, script, pair, command, describe) {
  if (!/^[a-z0-9-]+$/u.test(fixture) || pair.length !== 2) throw new Error(`no guard pair to write for ${fixture}`);
  const version = proofVersion(pair[0]?.opencode?.version);
  if (pair[1]?.opencode?.version !== version) throw new Error(`the ${fixture} pair was read on two releases`);
  if (!PROBE_COMMAND.test(command)) throw new Error(`no probe command: ${command}`);
  const day = new Date().toISOString().slice(0, 10);
  for (const [i, verdict] of ['refusal', 'control'].entries()) {
    const pre = pair[i];
    const provenance = `OpenCode ${version}, ${day}, \`node ${command}\`. ${describe(verdict)}`;
    const file = new URL(`../test/fixtures/hosts/opencode/${fixture}-${verdict}.json`, import.meta.url);
    writeFileSync(file, JSON.stringify({ live: true, script, verdict, provenance, pre }, null, 2) + '\n');
  }
}

const PROBE_COMMAND = /^scripts\/opencode-[a-z0-9-]+\.mjs(?: --[a-z-]+)*$/u;

// The probe command a captured pair's provenance names, its script path first and its flags after, or null when it
// names none in the words `capturePair` writes.
export function provenanceCommand(provenance) {
  const found = /^OpenCode \d+\.\d+\.\d+, \d{4}-\d{2}-\d{2}, `node (scripts\/opencode-[a-z0-9-]+\.mjs(?: --[a-z-]+)*)`\. /u
    .exec(provenance ?? '');
  return found ? found[1] : null;
}

// The probe a captured pair's provenance names, as the bare script path, or null when it names none.
export const provenanceProbe = (provenance) => provenanceCommand(provenance)?.split(' ')[0] ?? null;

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
