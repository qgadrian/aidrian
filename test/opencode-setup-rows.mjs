// The setup rows a real plugins/aidrian/opencode/bridge.mjs setup writes, for the fixtures that stand in for a live
// probe's trace. A fixture built by hand agrees with whatever the probe expected when it was written: the probe then
// cannot run, the fixture passes, and the suite reports nothing. These rows come from the bridge instead, so a row it
// adds, drops or reorders at setup travels into the fixture and fails the probe's own expectation there.
//
// Only the hook count is substituted, because it belongs to the install the probe runs against and not to this setup.
// Which setup to observe follows from what the probed install asked for: `registered` for the optional session guards,
// whose blocking tool hook is what the bridge publishes a guard receipt for, `unregistered` for a default install,
// which routes no tool guard at all, and `start` for a probe that routes only the tool guards it proves and no session
// start, as the bash, GitHub, tracker, write and agent-gates probes do. test/hosts.test.mjs reads the first two
// statuses off a real OpenCode, and those probes the third.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

import { setup as bridgeSetup } from '../plugins/aidrian/opencode/bridge.mjs';

// The OpenCode hook each receipt status follows from: the blocking tool hook the guards register on, or an after-hook
// that registers no guard. The bridge's own routes.generated.json and scripts/ supply the routes either way.
// A publishing setup takes every half the bridge requires - the blocking tool hook that judges the calls, the shell
// callback it registers unconditionally, and the context hook the session's start line arrives on - so the observed
// setup routes the start too, as the real route table does on every install. Routing the blocking hook alone observes
// a setup that publishes nothing, with a `start` receipt, which is what the probes that route a guard alone write.
const EVENTS = Object.freeze({
  registered: { PreToolUse: 'execute.before', SessionStart: 'context' },
  unregistered: { PostToolUse: 'execute.after' },
  start: { PreToolUse: 'execute.before' },
});

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-setup-rows-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));

// A context that accepts every registration, so the only rows this setup writes are its own two.
function acceptingContext() {
  const keep = async () => {};
  return {
    app: { name: 'opencode', version: '2.7.0' },
    location: { directory: ROOT },
    tool: { hook: keep },
    shell: { hook: keep },
    session: { hook: keep, context: async () => [], get: async ({ sessionID }) => ({ id: sessionID }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  };
}

// One setup a receipt status, read once and shared: the rows do not depend on the hook count a caller substitutes.
const observed = new Map();

async function observe(receipt) {
  const trace = path.join(ROOT, `setup-${receipt}.jsonl`);
  const notices = [];
  await bridgeSetup(acceptingContext(), { spawn: () => { throw new Error('a setup starts no process'); },
    env: { PATH: '/usr/bin:/bin', HOME: ROOT, AIDRIAN_OPENCODE_TRACE: trace },
    node: process.execPath, events: EVENTS[receipt], notices });
  assert.deepEqual(notices, [], `a setup for a ${receipt} receipt told the session nothing`);
  // Each row whole but for `at`, the only field no probe reads: a probe compares `script` and expects neither of these
  // rows to carry one, so a row that kept less than the probe compares would agree with it for a reason it would not
  // accept - the divergence these rows exist to close. A script name on either row therefore reaches the comparison.
  const rows = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean)
    .map(line => JSON.parse(line)).map(({ at, ...row }) => row);
  assert.equal(rows.filter(row => row.step === 'setup').length, 1, 'the setup counted its hooks once');
  return rows;
}

// The rows that setup wrote, with `registered` in place of its own hook count. Every other field reaches the fixture
// as the bridge wrote it: the guard receipt's row and status, and the `script` neither row carries.
export async function observedSetupRows(registered, receipt) {
  if (!Object.hasOwn(EVENTS, receipt)) throw new Error(`no observed setup for a ${receipt} receipt`);
  if (!observed.has(receipt)) observed.set(receipt, await observe(receipt));
  return observed.get(receipt).map(row => (row.step === 'setup' ? { ...row, status: registered } : row));
}
