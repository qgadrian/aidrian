// The Code Mode proof's verifier (scripts/opencode-codemode-proof.mjs), held to the run it recorded on OpenCode 2.7.0:
// it accepts that run, and rejects each shape the bridge gave before the wrapper was read as one, or a guard that a
// code-mode call slipped past.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CODEMODE_FLAG_REFUSAL } from '../plugins/aidrian/opencode/output.mjs';
import { failureLine, main, verify, verifyFlagged } from '../scripts/opencode-codemode-proof.mjs';
import { run as identityRun } from '../scripts/opencode-identity-proof.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/opencode-codemode-proof.json', import.meta.url), 'utf8'));
const run = () => structuredClone(recorded);

test('the recorded run: the wrapper ran no route, the tracker guard refused the first write and allowed the rest, OpenCode`s session start and worktree list were refused by name, and an unidentified tool was refused', () => {
  assert.equal(verify(run()), '2.7.0');
});

test('the verifier rejects the wrapper refused, a code-mode call refused unjudged, a write that reached the server, and a lost refusal', () => {
  const unknown = { step: 'refuse', status: 'unknown' };
  // Rows by what they are, not where they sit: a host release that adds a session-start row moves every index.
  const wrapper = (r) => r.trace.findIndex((row) => row.status === 'wrapper');
  const firstGate = (r) => r.trace.findIndex((row) => row.script === 'hook-tracker-pre.mjs');
  const reserved = (r) => r.trace.findIndex((row) => row.status === 'reserved');
  const changes = {
    'the wrapper refused as unknown': (r) => { r.trace.splice(wrapper(r), 1, unknown); },
    'a code-mode call refused before any guard ran': (r) => { r.trace.splice(wrapper(r) + 1, 3, { step: 'refuse', status: 'codemode' }); },
    'the first write reached the server': (r) => { r.received.unshift(['save_issue', 'first']); },
    // The two routes of one call finish in either order, so the refusal row that follows them is what gets replaced.
    'the tracker guard allowed the first write': (r) => { r.trace[firstGate(r)].status = 0; r.trace[r.trace.findIndex((row) => row.status === 'hook')] = { step: 'run', script: 'hook-tracker-post.mjs', status: 0 }; },
    'the session start refused as unidentified': (r) => { r.trace.splice(reserved(r), 1, unknown); },
    'the session start ran': (r) => { r.trace.splice(reserved(r), 1); },
    'the program never read the session start`s refusal by name': (r) => { r.results[0].content = r.results[0].content.replace(/`opencode_session_create`/u, 'x'); },
    'the worktree list refused without its guarded way': (r) => { r.results[0].content = r.results[0].content.replace(/git worktree list/u, 'x'); },
    'the program never read the refusal': (r) => { r.results[0].content = JSON.stringify(['inert-probe-complete', { workspace: 'probe' }, 'inert-probe-complete']); },
    'an inner call out of code mode': (r) => { r.events[1].codemode = false; },
    'an inner call without its own arguments': (r) => { r.events[3].title = null; },
    'no wrapper call at all': (r) => { r.events.shift(); },
    'the unidentified tool ran': (r) => { r.trace.splice(r.trace.findIndex((row) => row.status === 'unknown'), 1); },
    'the program never read the unidentified tool`s refusal': (r) => { r.results[0].content = r.results[0].content.replace(/"unknown":"[^"]*"/u, '"unknown":"x"'); },
  };
  for (const [name, change] of Object.entries(changes)) {
    const changed = run();
    change(changed);
    assert.throws(() => verify(changed), name);
  }
});

// Each refusal is read in its own call's slot of what the program returned: the same text, moved to another slot or
// carried beside another answer, answers for no call, and the verifier names the call whose slot lost it.
test('the verifier reads each refusal in its call`s own slot, not anywhere in the returned text', () => {
  const slotted = (edit) => { const r = run(); const slots = JSON.parse(r.results[0].content); edit(slots); r.results[0].content = JSON.stringify(slots); return r; };
  // Each case: the edit, the refusal text it keeps somewhere in the result, and the verifier's message for the slot it emptied.
  const cases = {
    'the session start`s and the worktree list`s refusals swapped': [(s) => { [s[3], s[4]] = [s[4], s[3]]; }, '`opencode_session_create`', /the session start was refused to the program by name/u],
    'the session start ran, its refusal carried in the first write`s slot': [(s) => { s[0] = { ...s[0], also: s[3].reserved }; s[3] = { id: 'ses_started' }; }, '`opencode_session_create`', /the first write was refused in its own slot/u],
    'the session start returned a session, its refusal beside it': [(s) => { s[3] = { ...s[3], id: 'ses_started' }; }, '`opencode_session_create`', /the session start was refused to the program by name/u],
    'the unidentified tool`s refusal moved into the worktree list`s slot': [(s) => { s[4] = s[5]; s[5] = []; }, 'cannot identify this OpenCode tool', /the worktree list was refused to the program by name/u],
  };
  for (const [name, [edit, kept, message]] of Object.entries(cases)) {
    const changed = slotted(edit);
    assert.ok(changed.results[0].content.includes(kept), `${name}: the refusal text is still in the result`);
    assert.throws(() => verify(changed), message, name);
  }
});

// A failed run prints its stage alone: neither a result that is no JSON nor one with a refusal out of its slot puts
// what the tools returned into the line, though the parse error and the assertion diff both quote it.
test('a failed verification prints its stage and none of the tools` output', async (t) => {
  const secret = 'tool-output-7f3a';
  const unparsed = run();
  unparsed.results[0].content = `[{"reserved":"${secret}`;
  const misplaced = run();
  misplaced.results[0].content = JSON.stringify(['x', secret, 'y', { reserved: secret }, {}, {}]);
  const printed = t.mock.method(console, 'error', () => {});
  // The command's own handler, over the probe's own verify: only the live launch is stood in for.
  const lines = (rows) => rows.map((row) => JSON.stringify(row)).join('\n');
  for (const [name, changed] of Object.entries({ 'no JSON': unparsed, 'a refusal out of its slot': misplaced })) {
    await main(async (probe) => { probe.calls(false, changed.results); return probe.verify('', changed.events, (file) => lines(file === 'trace' ? changed.trace : changed.received)); });
    assert.equal(process.exitCode, 1, name);
    assert.deepEqual(printed.mock.calls.at(-1).arguments, ['Code Mode proof failed at the result the model saw.'], name);
  }
  await main(async (probe) => probe.verify('', recorded.events, () => `{"${secret}`));
  assert.deepEqual(printed.mock.calls.at(-1).arguments, ['Code Mode proof failed at the recorded trace.'], 'a trace it cannot read');
  await main(async (probe) => probe.verify('', recorded.events, (file) => (file === 'trace' ? lines(recorded.trace) : `{"${secret}`)));
  assert.deepEqual(printed.mock.calls.at(-1).arguments, ['Code Mode proof failed at the calls the server recorded.'], 'calls it cannot read');
  // The identity run's own read of the tool calls, with no host launched and so no events file written.
  await main((probe) => identityRun({ ...probe, configure() {} }, { launch: async () => {}, checkBase() {} }));
  assert.deepEqual(printed.mock.calls.at(-1).arguments, ['Code Mode proof failed at the recorded tool calls.'], 'tool calls it cannot read');
  process.exitCode = undefined;
  assert.doesNotMatch(String(failureLine(new Error(secret))), new RegExp(secret, 'u'), 'an error of no stage prints no message either');
});

// The flagged runs: the bridge's own refusal of the wrapper, as the model reads it, with nothing run inside.
test('the flagged runs: the wrapper refused for the flag, nothing inside it run, and every other shape rejected', () => {
  const flagged = (flag) => ({ events: [recorded.events[0]], received: [],
    trace: [...recorded.trace.slice(0, 3), { step: 'refuse', status: 'codemode' }, { step: 'run', script: 'hook-stop.mjs', status: 0 }],
    results: [{ role: 'tool', tool_call_id: 'call_root_0', content: JSON.stringify({ error: { message: CODEMODE_FLAG_REFUSAL([flag]) } }) }] });
  for (const flag of ['codemode_agents', 'full_codemode']) {
    assert.equal(verifyFlagged(flagged(flag), flag), '2.7.0');
    assert.throws(() => verifyFlagged(flagged(flag), flag === 'full_codemode' ? 'codemode_agents' : 'full_codemode'), 'another flag named');
    assert.throws(() => verifyFlagged({ ...flagged(flag), events: recorded.events }, flag), 'the program ran');
    assert.throws(() => verifyFlagged({ ...flagged(flag), received: [['save_issue', 'first']] }, flag), 'the server saw a call');
    assert.throws(() => verifyFlagged({ ...run(), results: flagged(flag).results }, flag), 'the wrapper skipped');
  }
});

// The flagged runs as OpenCode 2.7.0 recorded them (node scripts/opencode-codemode-proof.mjs --record): with each flag
// on through OPENCODE_FLAGS the bridge refused the wrapper itself, and the run of one flag is no run of the other.
const flaggedRecord = JSON.parse(readFileSync(new URL('./fixtures/opencode-codemode-flagged.json', import.meta.url), 'utf8'));

test('the recorded flagged runs: the wrapper refused for each flag, nothing inside it run', () => {
  assert.deepEqual(Object.keys(flaggedRecord.runs).sort(), ['codemode_agents', 'full_codemode']);
  for (const [flag, evidence] of Object.entries(flaggedRecord.runs)) {
    assert.equal(verifyFlagged(structuredClone(evidence), flag), '2.7.0', flag);
    assert.throws(() => verifyFlagged(structuredClone(evidence), flag === 'full_codemode' ? 'codemode_agents' : 'full_codemode'), flag);
  }
});
