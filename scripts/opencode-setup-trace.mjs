// What plugins/aidrian/opencode/bridge.mjs writes to AIDRIAN_OPENCODE_TRACE at setup, before any hook of that session
// runs, for the live probes that compare a whole trace and for the fixtures that stand in for one.
//
// Two rows, in this order. `receipt` says whether this setup published the identifier its own tool guards are read
// against (lib/guard-receipt.mjs): `registered` when the blocking tool hook and the shell callback both took its
// callback, which only the optional session guards ask for; `unregistered` when it routed no tool guard at all, as
// every default install does, or found no Node; `shell` when the blocking hook registered and the shell callback did
// not; `start` when both took it and the setup routed no session start, or its context hook was refused, so the start
// line the receipt's claim rests on reaches no model (bridge.mjs setup). A probe that routes only the tool guard it
// proves, and no SessionStart, reads `start`. `setup` then counts the OpenCode hooks it registered. The bridge writes the receipt on every setup, whatever
// the host and whatever the install asked for, so that its absence never has to be interpreted; a probe that names
// only `setup` therefore reads the receipt as the setup it expected, and fails on the row after it.
//
// These two rows are all a setup writes only where every registration it made was accepted, which is what each of
// these probes installs and asserts. A setup that lost one records that too, so a probe reading a trace of such an
// install names those rows itself rather than taking this list for the whole of a setup.
//
// The probes keep this list, because what they compare it against is a live trace. The fixtures that stand in for one
// do not: test/opencode-setup-rows.mjs builds the same rows by setting the bridge up for real, so a row the bridge
// adds, drops or reorders at setup reaches the probe's own expectation through its fixture.

// The receipt statuses the bridge writes. Anything else is a probe naming a state that setup cannot reach.
export const RECEIPTS = Object.freeze(['registered', 'unregistered', 'shell', 'start']);

// The setup's rows as a probe reads its trace lines back: { step, status }, in the bridge's order.
export function setupRows(registered, receipt) {
  if (!RECEIPTS.includes(receipt)) throw new Error(`unknown guard receipt status: ${receipt}`);
  if (!Number.isInteger(registered) || registered < 0) throw new Error(`unknown registered hook count: ${registered}`);
  return [{ step: 'receipt', status: receipt }, { step: 'setup', status: registered }];
}

// The same rows as the [step, script, status] tuples the probes compare. Neither of these two rows carries a script,
// though other rows a setup writes can.
export const setupSteps = (registered, receipt) =>
  setupRows(registered, receipt).map(({ step, status }) => [step, undefined, status]);

// Past setup, the advisory prompt helper: in a setup that routes the session start, the bridge runs it on every root
// prompt the Human sends, once that session's start has run, whether or not a reply came before it
// (opencode/session-hooks.mjs namesHook). A probe that compares a whole trace expects this row once per such prompt,
// right after the start's row when the start ran for that prompt. A send-back is no prompt, so it runs none.
export const PROMPT_HELPER = 'names-reminder.mjs';
export const helperStep = Object.freeze(['run', PROMPT_HELPER, 0]);
