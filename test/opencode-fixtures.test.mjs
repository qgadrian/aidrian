// The committed OpenCode fixtures (test/fixtures/hosts/opencode/) hold nothing of the machine they were recorded or built
// on: no home path, no field the bridge does not send, no message text, no environment beyond the adapter's own session
// variables, and nothing the public-text guard refuses (lib/review/publish.mjs refusedKind: a local path, a private
// host, an email address, or a secret). No check can tell conversation text from tool output inside a recorded result:
// such text is bounded by the fixture's `live` flag, its provenance line, and the pull request's review.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';
import { check, REASON } from '../plugins/aidrian/lib/rules/git-hook-bypass.mjs';
import { ASK_CALLS, BASH_SETUP, bashPair, checkParents, macAcl, rootCreated, startDelivered, verify, verifyAsk } from '../scripts/opencode-proof.mjs';
import { gatesPair } from '../scripts/opencode-agent-gates-proof.mjs';
import { trackerPair } from '../scripts/opencode-direct-proof.mjs';
import { filePairs } from '../scripts/opencode-file-proof.mjs';
import { stopPair } from '../scripts/opencode-stop-proof.mjs';
import { provenanceCommand, provenanceProbe } from '../scripts/opencode-proof-stage.mjs';
import { compareVersions, readings } from '../scripts/opencode-proof-readings.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';
import { GUARDS as ROUTED, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';
import { setupSteps } from '../scripts/opencode-setup-trace.mjs';
import { UNANSWERED_QUESTION } from '../plugins/aidrian/opencode/output.mjs';

test('startup guidance reaches the same model request as the prompt and respects local name precedence', () => {
  const prompt = { role: 'user', content: 'Run the probe' };
  const lines = ['Names: call the human "LocalHuman" and yourself "ProbeAssistant"',
    'Read now: docs/probe.md.', 'The main checkout is on probe-side, not main;'];
  const system = lines.map(content => ({ role: 'system', content }));
  assert.ok(startDelivered([prompt, ...system]));
  assert.equal(startDelivered(system), false);
  for (const [i, content] of lines.entries()) {
    assert.equal(startDelivered([prompt, ...system.with(i, { role: 'user', content })]), false);
  }
  assert.equal(startDelivered([prompt, ...system, { role: 'system', content: 'Names: call the human "ProbeHuman"' }]), false);
});
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { refusedKind } from '../plugins/aidrian/lib/review/publish.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const DIR = path.join(import.meta.dirname, 'fixtures/hosts/opencode');

test('probe setup isolates the checkout and pending review from inherited Git paths', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'probe-isolation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'checkout');
  const caller = path.join(root, 'outside', 'caller');
  mkdirSync(dir);
  mkdirSync(caller, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: caller, GIT_CONFIG_NOSYSTEM: '1', GIT_DIR: path.join(caller, '.git'), GIT_WORK_TREE: caller };
  execFileSync('git', ['init', '-q', '-b', 'caller'], { cwd: caller, env });
  const before = readdirSync(caller, { recursive: true }).sort();
  const probe = new URL('../scripts/opencode-proof.mjs', import.meta.url);
  execFileSync(process.execPath, ['--input-type=module', '--eval',
    `import { checkout } from ${JSON.stringify(probe.href)}; checkout(process.argv[1]);`, dir], { cwd: caller, env });
  assert.deepEqual(readdirSync(caller, { recursive: true }).sort(), before);
  assert.deepEqual(readdirSync(path.dirname(caller)), ['caller'], 'no probe-state beside the caller checkout');
  assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: caller, env, encoding: 'utf8' }).trim(), 'caller');
  const state = path.join(root, 'probe-state');
  const record = readdirSync(state, { recursive: true }).find((file) => /pr-7-review.*\.json$/u.test(file));
  assert.ok(record);
  assert.equal(JSON.parse(readFileSync(path.join(state, record), 'utf8')).pending[0].kind, 'request');
});

// The GitHub, child-idle and child-delivery probes import this probe and take `--capture` as their own flag, so a flag
// this probe reads for itself must not stop their import.
test('a probe that imports the live proof under its own --capture flag loads it, whatever else its arguments name', () => {
  const probe = new URL('../scripts/opencode-proof.mjs', import.meta.url);
  // process-proof: only a real process has the importing script's own arguments on process.argv at import time.
  const out = execFileSync(process.execPath, ['--input-type=module', '--eval',
    `const { ASK_CALLS } = await import(${JSON.stringify(probe.href)}); console.log(ASK_CALLS.length);`,
    '--', '--capture', '--ask', '--child'], { encoding: 'utf8' });
  assert.equal(out.trim(), '2');
});

test('the macOS probe detects ACL entries even when extended attributes hide the plus sign', () => {
  const inspect = (marker, entries = '') => macAcl('/parent', (command, args) => {
    assert.equal(command, '/bin/ls');
    assert.deepEqual(args, ['-lde', '/parent']);
    return `drwx------${marker} 2 root wheel 64 Dec 19 10:00 /parent\n${entries}`;
  }, 'darwin');
  assert.equal(inspect(' '), false);
  assert.equal(inspect('@'), false);
  for (const marker of ['+', '@']) assert.equal(inspect(marker, ' 0: group:staff allow add_file\n'), true);
});

test('the probe refuses inherited configuration and writable or untrusted ancestors before launch', () => {
  const safe = { isDirectory: () => true, uid: 0, mode: 0o755 };
  const check = (entries, acl = () => false) => checkParents('/parent/private', (file, options) => entries[file] ?? (options ? undefined : safe), acl);
  check({});
  assert.throws(() => check({}, (dir) => dir === '/parent'), /Unsafe probe parent/u);
  for (const name of ['.opencode', 'opencode.json', 'opencode.jsonc']) {
    for (const dir of ['/', '/parent', '/parent/private']) {
      assert.throws(() => check({ [path.join(dir, name)]: {} }), /OpenCode configuration/u);
    }
  }
  for (const change of [{ mode: 0o1777 }, { mode: 0o775 }, { uid: process.getuid() + 1 }]) {
    assert.throws(() => check({ '/parent': { ...safe, ...change } }), /Unsafe probe parent/u);
  }
});

test('guard registration requires a unique route and its own live refusal and control', () => {
  const routes = JSON.parse(readFileSync(new URL('../plugins/aidrian/opencode/routes.generated.json', import.meta.url)));
  const row = { event: 'PreToolUse', script: 'hook-bash.mjs', fixture: 'bash' };
  checkGuards(routes);
  checkGuards(routes, [row]);
  assert.throws(() => checkGuards(routes, [row, row]), /ambiguous/u);
  assert.throws(() => checkGuards(routes, [{ ...row, fixture: '' }]), /incomplete/u);
  assert.throws(() => checkGuards(routes, [{ ...row, fixture: 'absent' }]), /ENOENT/u);
  assert.throws(() => checkGuards(routes, [{ ...row, script: 'hook-agent-gates.mjs' }]), /live refusal/u);
  assert.throws(() => checkGuards(routes, [row], (name) => {
    const data = JSON.parse(readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
    data.pre.tool_input.command = 'same command, different call ids';
    return data;
  }), /distinct calls/u);
  for (const verdict of ['refusal', 'control']) {
    for (const change of [{ live: false }, { verdict: 'unknown' }, { pre: {} }, { provenance: '' }]) {
      assert.throws(() => checkGuards(routes, [row], (name) => {
        const data = JSON.parse(readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
        return data.verdict === verdict ? { ...data, ...change } : data;
      }), new RegExp(`live ${verdict}`, 'u'));
    }
  }
});

test('a shared guard requires distinct evidence for every matcher regardless of order', () => {
  const row = { event: 'PreToolUse', script: 'hook-bash.mjs', fixture: 'bash', additionalFixtures: ['other'] };
  const routes = ['Read', 'Bash'].map(matcher => ({ event: row.event, script: row.script, matcher }));
  const load = (name) => {
    const data = JSON.parse(readFileSync(path.join(DIR, name.replace(/^other-/u, 'bash-') + '.json'), 'utf8'));
    if (name.startsWith('other-')) data.pre.tool_name = 'read';
    return data;
  };
  checkGuards(routes, [row], load);
  assert.throws(() => checkGuards(routes, [{ ...row, additionalFixtures: [] }], load), /incomplete/u);
  assert.throws(() => checkGuards(routes, [{ ...row, additionalFixtures: ['bash'] }], load), /Duplicate/u);
  assert.throws(() => checkGuards(routes, [row], name => load(name === 'other-control' ? 'bash-control' : name)), /live control/u);
  assert.throws(() => checkGuards([routes[1], routes[1]], [row], load), /live refusal/u);
});

test('the two live root shell calls normalize to Bash and reproduce the Git rule verdicts', () => {
  const calls = ['refusal', 'control'].map((name) => {
    const data = JSON.parse(readFileSync(path.join(DIR, `bash-${name}.json`), 'utf8'));
    assert.equal(data.live, true);
    assert.ok(data.provenance.includes(data.pre.opencode.version));
    const input = normalizeHookInput(data.pre, {});
    assert.equal(input.tool_name, 'Bash');
    assert.equal(input.agent_id, undefined);
    return input.tool_input.command;
  });
  assert.deepEqual(calls.map((command) => check(command)), [REASON, null]);
});

// The setup rows a real bridge setup writes for the bash probe's routes, which hold no session start: the probe's own
// expectation must agree with them (test/opencode-setup-rows.mjs).
const bashSetup = await observedSetupRows(2, 'start');

test('the bash probe expects the setup rows the bridge writes for its routes', () => {
  assert.deepEqual(BASH_SETUP, bashSetup.map(({ step, script, status }) => [step, script, status]));
});

// Every live guard pair against the § Live probe readings row of the probe that captured it. Each pair names in its
// provenance, as scripts/opencode-proof-stage.mjs capturePair writes it, the command that wrote it, and that command
// must be the one capture of that pair in CAPTURES: a pair is never taken as evidence of another probe's run. The
// command's probe must have a row, and a `passed` row must be on the release the pair's calls carry, so a host bump
// shows here as stale evidence the moment the row is re-read on the new release and the pair is not recaptured. A
// `failed` row on that release or a newer one is the probe's answer there, with no pair to write since a capture writes
// only what it verified, so the pair stays as the last passing run's. Problems as text, [] when none.
const PAIRS = [...new Set(readdirSync(DIR).map((file) => /^(.+)-(?:refusal|control)\.json$/u.exec(file)?.[1]).filter(Boolean))];
const loadPair = (name) => ['refusal', 'control'].map((verdict) => JSON.parse(readFileSync(path.join(DIR, `${name}-${verdict}.json`), 'utf8')));
// The one probe command that writes each pair, as its capturePair call passes it.
const CAPTURES = {
  bash: 'scripts/opencode-proof.mjs --guards --capture',
  ask: 'scripts/opencode-proof.mjs --ask --capture',
  github: 'scripts/opencode-github-proof.mjs --capture',
  'plugin-github': 'scripts/opencode-github-proof.mjs --capture',
  'child-bash': 'scripts/opencode-github-proof.mjs --child --capture',
  'child-github': 'scripts/opencode-github-proof.mjs --child --capture',
  'child-plugin-github': 'scripts/opencode-github-proof.mjs --child --capture',
  tracker: 'scripts/opencode-direct-proof.mjs --capture',
  write: 'scripts/opencode-file-proof.mjs --write-guard --capture',
  edit: 'scripts/opencode-file-proof.mjs --write-guard --capture',
  patch: 'scripts/opencode-file-proof.mjs --write-guard --capture',
  'agent-gates': 'scripts/opencode-agent-gates-proof.mjs --capture',
  stop: 'scripts/opencode-stop-proof.mjs --capture',
  'subagent-stop': 'scripts/opencode-child-idle-proof.mjs --bridge --capture',
};

function pairReadingProblems(names, rows, load = loadPair) {
  const problems = [];
  for (const name of names) {
    for (const { verdict, provenance, pre } of load(name)) {
      const command = provenanceCommand(provenance);
      const probe = provenanceProbe(provenance);
      const version = pre?.opencode?.version;
      const row = rows.find((reading) => reading.probe === probe);
      const fresh = row && typeof version === 'string' && (row.verdict === 'passed' ? row.version === version : compareVersions(row.version, version) >= 0);
      if (command === null) problems.push(`${name}-${verdict} names no probe in its provenance`);
      else if (!CAPTURES[name]) problems.push(`${name}-${verdict} is a pair no probe command is known to capture`);
      else if (command !== CAPTURES[name]) problems.push(`${name}-${verdict} names ${command}, and ${CAPTURES[name]} captures it`);
      else if (!row) problems.push(`${name}-${verdict} was captured by ${probe}, which has no reading`);
      else if (!fresh) problems.push(`${name}-${verdict} is ${version}, and ${probe} ${row.verdict} on ${row.version}`);
      if (typeof version !== 'string' || !provenance.startsWith(`OpenCode ${version}, `)) problems.push(`${name}-${verdict}'s provenance names another release`);
    }
  }
  return problems;
}

test('every live guard pair was captured by its own probe on the release that probe last passed on', () => {
  const routed = SESSION_GUARDS.flatMap((row) => [row.fixture, ...(row.additionalFixtures ?? [])]);
  assert.ok(ROUTED.length > 0 && routed.length > ROUTED.length);
  for (const name of routed) assert.ok(PAIRS.includes(name), `the routed ${name} pair is read`);
  assert.deepEqual(Object.keys(CAPTURES).toSorted(), PAIRS.toSorted());
  assert.deepEqual(pairReadingProblems(PAIRS, readings()), []);
  // A readings row moved to a newer release as `passed`, with the pairs it captured left as they were, is stale
  // evidence; the same row as `failed` is the newer release's answer, and the last passing run's pair stands.
  const release = loadPair('bash')[0].pre.opencode.version;
  const newer = release.replace(/\d+$/u, (n) => String(Number(n) + 1));
  const older = '2.0.0';
  const moved = (change) => readings().map((row) => row.probe === 'scripts/opencode-proof.mjs' ? { ...row, ...change } : row);
  // The row failing on the Bash pair's release or a newer one leaves that pair standing, whatever release Ask is on, so
  // this reads the committed pairs and, below, a partial recapture with Ask on a later release.
  const bashStandsAfterFailure = (load) => {
    for (const version of [newer, release]) {
      assert.deepEqual(pairReadingProblems(['bash'], moved({ version, verdict: 'failed' }), load), [], `failed on ${version}`);
    }
  };
  bashStandsAfterFailure(loadPair);
  // Bash and Ask share that row, so a partial recapture, Ask captured on a later release and Bash kept after the same
  // release failed, stands; the row passing there leaves Bash alone stale, and failing below Ask's release is stale Ask.
  const later = newer.replace(/\d+$/u, (n) => String(Number(n) + 1));
  const recaptured = (name) => loadPair(name).map((data) => name !== 'ask' ? data : {
    ...data,
    provenance: data.provenance.replace(/^OpenCode \d+\.\d+\.\d+/u, `OpenCode ${later}`),
    pre: { ...data.pre, opencode: { ...data.pre.opencode, version: later } },
  });
  bashStandsAfterFailure(recaptured);
  assert.deepEqual(pairReadingProblems(['bash', 'ask'], moved({ version: later, verdict: 'failed' }), recaptured), []);
  assert.deepEqual(pairReadingProblems(['bash', 'ask'], moved({ version: later, verdict: 'passed' }), recaptured),
    ['refusal', 'control'].map((verdict) => `bash-${verdict} is ${release}, and scripts/opencode-proof.mjs passed on ${later}`));
  assert.deepEqual(pairReadingProblems(['bash', 'ask'], moved({ version: newer, verdict: 'failed' }), recaptured),
    ['refusal', 'control'].map((verdict) => `ask-${verdict} is ${later}, and scripts/opencode-proof.mjs failed on ${newer}`));
  assert.deepEqual(pairReadingProblems(['bash'], moved({ version: newer, verdict: 'passed' })),
    ['refusal', 'control'].map((verdict) => `bash-${verdict} is ${release}, and scripts/opencode-proof.mjs passed on ${newer}`));
  // A failed row older than the pair says nothing of the release the pair was captured on.
  assert.equal(compareVersions(older, release), -1);
  assert.equal(pairReadingProblems(['bash'], moved({ version: older, verdict: 'failed' })).length, 2);
  // A pair whose probe has no row, a provenance that names none, one that names another release, and one that names
  // a probe command other than the one that writes it, such as a Bash pair naming the GitHub probe, are each refused.
  assert.match(pairReadingProblems(['bash'], [])[0], /has no reading$/u);
  const edited = (change) => (name) => loadPair(name).map((data) => ({ ...data, ...change(data) }));
  assert.match(pairReadingProblems(['bash'], readings(), edited(() => ({ provenance: 'Recorded by hand.' })))[0], /names no probe/u);
  assert.ok(pairReadingProblems(['bash'], readings(), edited((data) => ({ provenance: data.provenance.replace(/^OpenCode \d+\.\d+\.\d+/u, 'OpenCode 2.0.0') })))
    .some((problem) => problem.endsWith('names another release')));
  const named = (command) => edited((data) => ({ provenance: data.provenance.replace(/`node [^`]+`/u, `\`node ${command}\``) }));
  for (const command of ['scripts/opencode-github-proof.mjs --capture', 'scripts/opencode-proof.mjs --ask --capture']) {
    assert.deepEqual(pairReadingProblems(['bash'], readings(), named(command)),
      ['refusal', 'control'].map((verdict) => `bash-${verdict} names ${command}, and ${CAPTURES.bash} captures it`));
  }
  assert.match(pairReadingProblems(['other'], readings(), () => loadPair('bash'))[0], /no probe command is known to capture$/u);
});

// Each --capture writer, given the committed pair back as the hook stdin it came from, in the order its probe's calls
// ran, rebuilds that pair exactly, and refuses the same calls with one field changed: so what a capture writes is what
// the probe sent, in the shape the pairs hold, and a call of another shape throws rather than becoming a fixture.
test('each capture rebuilds its committed pair from the calls, and refuses a call of another shape', () => {
  const [dir, root, child] = ['/probe', 'ses_probeRoot', 'ses_probeChild'];
  const live = (pre) => ({ ...pre, cwd: dir, session_id: root, ...(pre.agent_id ? { agent_id: child } : {}) });
  const pres = (name) => loadPair(name).map(({ pre }) => pre);
  const cases = [
    ['bash', () => pres('bash').map(live), (calls) => bashPair(calls, dir, pres('bash')[0].opencode.started_at)],
    ['tracker', () => pres('tracker').map(live), (calls) => trackerPair(calls, dir)],
    ['write, edit and patch', () => ['write', 'edit', 'patch'].flatMap(pres).map(live), (calls) => filePairs(calls, dir)],
    // The agent gates ran the root's write, then its dispatch, then the child's write.
    ['agent-gates', () => { const [refused, allowed] = pres('agent-gates').map(live);
      return [allowed, { tool_name: 'subagent', session_id: root }, refused]; },
    (calls) => gatesPair(calls, dir, root, child)],
    // The reminder run's first stop, below the ceiling, is the control, and its second the refusal.
    ['stop', () => pres('stop').map((pre) => ({ ...live(pre), last_assistant_message: 'done' })).toReversed(), (calls) => stopPair(calls)],
  ];
  for (const [name, calls, capture] of cases) {
    const expected = name === 'write, edit and patch' ? ['write', 'edit', 'patch'].flatMap(pres) : pres(name.split(',')[0]);
    assert.deepEqual(capture(calls()), expected, name);
    const changed = calls();
    const at = changed.findIndex((call) => call.tool_input);
    changed[at === -1 ? 0 : at] = { ...changed[at === -1 ? 0 : at], tool_use_id: 'call_other', opencode: { ...changed[0].opencode, version: '2.0.0' } };
    assert.throws(() => capture(changed), assert.AssertionError, name);
  }
  // The bash pair holds the root's creation time as OpenCode recorded it, so calls naming another time are not written.
  const created = pres('bash')[0].opencode.started_at;
  assert.throws(() => bashPair(pres('bash').map(live), dir, created + 1), /root session started/u);
  assert.throws(() => bashPair(pres('bash').map(live), dir), assert.AssertionError);
});

test('the live proof rejects an unloaded bridge, a missing refusal, a lost error or a forbidden write', () => {
  const calls = ['refusal', 'control'].map((name) => JSON.parse(readFileSync(path.join(DIR, `bash-${name}.json`), 'utf8')).pre);
  const run = (status) => ({ step: 'run', script: 'hook-bash.mjs', status });
  const trace = [...bashSetup, run(2), { step: 'refuse', status: 'hook' }, run(0)];
  const results = [[JSON.stringify({ error: { message: REASON } }), '(no output, exit code 0)']];
  const config = '[probe]\n\tcontrol = test';
  const created = calls[0].opencode.started_at;
  const proof = (steps, seen = results, file = config) => verify(steps, calls, seen, file, '<cwd>', created);
  proof(trace);
  // A later run's calls carry their own root session's start time, which the probe reads from OpenCode's record of the
  // root apart from the calls: a call with none, or with another session's, such as a child's, fails.
  const later = (change) => calls.map((pre) => ({ ...pre, opencode: { ...pre.opencode, ...change(pre.opencode) } }));
  const moved = later(({ started_at: at }) => ({ started_at: at + 60_000 }));
  verify(trace, moved, results, config, '<cwd>', created + 60_000);
  assert.throws(() => verify(trace, moved, results, config, '<cwd>', created), /root session started/u);
  assert.throws(() => verify(trace, calls, results, config, '<cwd>', created + 60_000), /root session started/u);
  assert.throws(() => verify(trace, later(() => ({ started_at: undefined })), results, config, '<cwd>', created), /root session started/u);
  assert.throws(() => verify(trace, calls, results, config, '<cwd>'), assert.AssertionError);
  assert.throws(() => proof([]), /registration/u);
  assert.throws(() => proof(trace.filter(({ step }) => step !== 'refuse')), /registration/u);
  assert.throws(() => proof(trace, []), assert.AssertionError);
  assert.throws(() => proof(trace, results, `[core]\n\thooksPath = test\n${config}`), assert.AssertionError);
});

// OpenCode's record of a session, as `opencode session export <id> --standalone` prints it, from a stand-in on PATH:
// the probe takes a root's creation time from it, and refuses a child's record, another session's, or one with no time.
test('the root start time comes from OpenCode\'s record of a root session, never a child\'s', async () => {
  const bin = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'aidrian-export-'));
  try {
    writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\ncat "$(dirname "$0")/export.json"\n');
    chmodSync(path.join(bin, 'opencode'), 0o755);
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const exported = (info) => writeFileSync(path.join(bin, 'export.json'), JSON.stringify({ info, messages: [] }));
    exported({ id: 'ses_root1', time: { created: 1798800405117, updated: 1798800409000 } });
    assert.equal(await rootCreated('ses_root1', bin, env), 1798800405117);
    await assert.rejects(rootCreated('ses_other', bin, env), /names the root session/u);
    await assert.rejects(rootCreated(undefined, bin, env), assert.AssertionError);
    exported({ id: 'ses_root1', parentID: 'ses_parent', time: { created: 1798800405117 } });
    await assert.rejects(rootCreated('ses_root1', bin, env), /is a root/u);
    exported({ id: 'ses_root1', time: {} });
    await assert.rejects(rootCreated('ses_root1', bin, env), /started/u);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('the question probe rebuilds the committed ask pair and rejects a lost refusal, an answered control, or another call', () => {
  const pair = ['refusal', 'control'].map((name) => JSON.parse(readFileSync(path.join(DIR, `ask-${name}.json`), 'utf8')).pre);
  const run = (status) => ({ step: 'run', script: 'hook-ask.mjs', status });
  const trace = [...setupSteps(5, 'registered').map(([step, , status]) => ({ step, status })), { step: 'run', script: 'hook-session-start.mjs', status: 0 },
    { step: 'run', script: 'names-reminder.mjs', status: 0 }, run(2), { step: 'refuse', status: 'hook' }, run(0)];
  // The prompt helper's payload follows the start's: the root session, and no reply, since none came before the prompt.
  const helper = { cwd: '/probe', session_id: 'ses_probe1', opencode: { version: pair[0].opencode.version } };
  const sent = () => [{ hook_event_name: 'SessionStart' }, { ...helper }, ...pair.map((pre) => ({ ...pre, cwd: '/probe', session_id: 'ses_probe1' }))];
  const refused = JSON.stringify({ error: { message: 'Blocked: the question says "you". the Human may see only the dialog.' } });
  const seen = [[refused, JSON.stringify({ error: { message: UNANSWERED_QUESTION } })]];
  assert.deepEqual(verifyAsk(trace, sent(), seen, '/probe'), pair);
  assert.deepEqual(pair.map((pre) => pre.tool_input), ASK_CALLS.map(([, input]) => input));
  assert.throws(() => verifyAsk(trace.filter(({ step }) => step !== 'refuse'), sent(), seen, '/probe'), /question guard registered/u);
  assert.throws(() => verifyAsk(trace, sent(), [[seen[0][1], seen[0][1]]], '/probe'), assert.AssertionError);
  assert.throws(() => verifyAsk(trace, sent(), [[refused, JSON.stringify({ output: 'Keep' })]], '/probe'), /asked nobody/u);
  const other = sent();
  other[3].tool_input = pair[0].tool_input;
  assert.throws(() => verifyAsk(trace, other, seen, '/probe'), assert.AssertionError);
  // The trace and the calls as they read before the helper ran on a prompt with no reply before it.
  assert.throws(() => verifyAsk(trace.filter(({ script }) => script !== 'names-reminder.mjs'), sent(), seen, '/probe'), /question guard registered/u);
  assert.throws(() => verifyAsk(trace, sent().toSpliced(1, 1), seen, '/probe'), assert.AssertionError);
  for (const change of [{ last_assistant_message: 'Done.' }, { opencode: null }, { opencode: { version: '0.0.1' } }]) {
    assert.throws(() => verifyAsk(trace, sent().with(1, { ...helper, ...change }), seen, '/probe'), assert.AssertionError);
  }
});

// A fixture's own keys, as test/adapters.test.mjs reads recorded calls: its provenance, the hook's environment, the
// values a test compares, and its payloads.
const FIXTURE = new Set(['live', 'provenance', 'env', 'number', 'output_path', 'pre', 'post', 'script', 'verdict']);
// The fields of a payload the bridge sends (opencode/bridge.mjs toolPayload and stopPayload, opencode/session-hooks.mjs,
// and SessionEnd's), each read by the adapter or a hook script (docs/providers/opencode.md#payload-fields).
const PAYLOAD = new Set(['hook_event_name', 'opencode', 'session_id', 'agent_id', 'cwd', 'tool_name', 'tool_input',
  'tool_response', 'tool_use_id', 'stop_hook_active', 'last_assistant_message', 'prompt', 'context_sample']);
// A child stop adds the child's role, its turn, and its cumulative tokens from the verified child session read
// (opencode/bridge.mjs stopPayload).
const CHILD_STOP = new Set([...PAYLOAD, 'agent_type', 'evidence_turn_id', 'child_token_total']);
// Payload fields of message text: a placeholder alone.
const TEXT = new Set(['prompt', 'last_assistant_message']);
// The `opencode` mark (opencode/call.mjs markOf), with a guarded shell call's `started_at`, the root session's creation
// time the stale body rule reads; its `info` as the name table reads it; and a completed call's result, OpenCode's
// `Tool.Result`, which the bridge sends as it came.
const MARK = new Set(['version', 'info', 'background', 'provider', 'model', 'started_at']);
const INFO = new Set(['name', 'namespace']);
const RESULT = new Set(['output', 'content', 'metadata']);
// Keys of a session's messages or system text, which no field the bridge sends holds at any depth.
const MESSAGE_KEYS = new Set(['system', 'messages', 'message', 'parts', 'transcript', 'instructions']);
const ENV_KEYS = new Set(['env', 'environment']);
// A folder in a person's home, on macOS, Linux, or Windows: the name ends at a separator, a quote, whitespace, or the end.
const HOME_PATH = /(?:^|[^\w.-])(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]Users[\\/])[^/\\\s"'<>]+(?=[/\\\s"'<>]|$)/u;
const SESSION = /^ses_[A-Za-z0-9]+$/u;
const PLACEHOLDER = /^<[a-z_]+>$/u;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const NO_TERMS = { hosts: [], accounts: [], variables: [] };

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// The problems of one fixture, as text, [] when none. `vars` is the variables its `env` may name; `homes` the running
// user's home folder and its real path, each matched where a separator, whitespace, a quote, or the end follows it.
function fixtureProblems(fixture, { vars, homes }) {
  const problems = [];
  const home = homes.length ? new RegExp(`(?:${homes.map(escaped).join('|')})(?=[/\\\\\\s"']|$)`, 'u') : null;
  const text = (value, at) => {
    if (HOME_PATH.test(value) || home?.test(value)) problems.push(`${at} holds a home path`);
    const kind = refusedKind(value, { terms: NO_TERMS });
    if (kind !== null) problems.push(`${at} holds ${kind}`);
  };
  const walk = (value, at) => {
    if (typeof value === 'string') return text(value, at);
    if (Array.isArray(value)) {
      if (value.some((each) => typeof each === 'string' && VARIABLE.test(each))) problems.push(`${at} is an environment list`);
      return value.forEach((each, index) => walk(each, `${at}[${index}]`));
    }
    if (!isObject(value)) return;
    for (const [key, each] of Object.entries(value)) {
      text(key, `${at} key`);
      if (MESSAGE_KEYS.has(key)) problems.push(`${at}.${key} carries message or system text`);
      if (ENV_KEYS.has(key) && at !== '') problems.push(`${at}.${key} is an environment map`);
      walk(each, `${at}.${key}`);
    }
  };
  walk(fixture, '');
  const unsent = (set, map, where) => Object.keys(map).filter((name) => !set.has(name)).forEach((name) => problems.push(`${where}.${name} is no field it may hold`));
  const session = (value, where) => {
    if (value !== undefined && !(typeof value === 'string' && (SESSION.test(value) || PLACEHOLDER.test(value)))) problems.push(`${where} is no session id`);
  };
  unsent(FIXTURE, fixture, '');
  if (fixture.env !== undefined) {
    if (!isObject(fixture.env)) problems.push('.env is no map of variables');
    else {
      for (const name of Object.keys(fixture.env)) if (!vars.has(name)) problems.push(`.env names ${name}, no session variable of the adapter`);
      session(fixture.env.OPENCODE_SESSION_ID, '.env.OPENCODE_SESSION_ID');
    }
  }
  for (const key of ['pre', 'post']) {
    const payload = fixture[key];
    if (!isObject(payload)) continue;
    const childStop = payload.hook_event_name === 'SubagentStop';
    unsent(childStop ? CHILD_STOP : PAYLOAD, payload, `.${key}`);
    if (childStop && (payload.agent_type !== 'general' || payload.evidence_turn_id !== '<turn>')) {
      problems.push(`.${key} must name the general child and replace its turn ID`);
    }
    if ('context_sample' in payload) {
      // The sample as lib/hosts/opencode-transcript.mjs contextSample gives it: tokens, the compaction boundary, which
      // a fixture replaces with null, and the reply's `providerID/id` model, which a scripted run names as its own.
      const sample = payload.context_sample;
      const keys = isObject(sample) ? Object.keys(sample).sort().join() : '';
      if (payload.hook_event_name !== 'Stop' || !['boundary,tokens', 'boundary,model,tokens'].includes(keys) ||
          !Number.isSafeInteger(sample.tokens) || sample.tokens <= 0 || sample.boundary !== null ||
          !(sample.model === undefined || (typeof sample.model === 'string' && /^[\w.-]+\/[\w.-]+$/u.test(sample.model)))) {
        problems.push(`.${key}.context_sample must hold only a positive token count, a null boundary and a model on Stop`);
      }
    }
    for (const field of TEXT) if (field in payload && !(typeof payload[field] === 'string' && PLACEHOLDER.test(payload[field]))) problems.push(`.${key}.${field} is message text`);
    session(payload.session_id, `.${key}.session_id`);
    session(payload.agent_id, `.${key}.agent_id`);
    if (isObject(payload.opencode)) {
      unsent(MARK, payload.opencode, `.${key}.opencode`);
      if (isObject(payload.opencode.info)) unsent(INFO, payload.opencode.info, `.${key}.opencode.info`);
    }
    if (isObject(payload.tool_response)) unsent(RESULT, payload.tool_response, `.${key}.tool_response`);
  }
  return problems;
}

const homes = (() => {
  const home = os.homedir();
  if (!path.isAbsolute(home) || path.dirname(home) === home) return [];
  let real = home;
  try {
    real = realpathSync(home);
  } catch {
    // A home folder that is not there is matched as written.
  }
  return [...new Set([home, real])];
})();
const settings = { vars: new Set([...opencode.identityVars, ...opencode.detectVars]), homes };

test('child stop evidence excludes raw turn IDs and private agent names', () => {
  const fixture = JSON.parse(readFileSync(path.join(DIR, 'subagent-stop-control.json'), 'utf8'));
  for (const change of [{ evidence_turn_id: 'msg_private' }, { agent_type: 'private' }]) {
    const pre = { ...fixture.pre, ...change };
    assert.ok(fixtureProblems({ ...fixture, pre }, settings).some(problem => problem.includes('turn ID')));
  }
});

test('Stop evidence excludes real compaction IDs, extra sample fields and nonnumeric usage', () => {
  const fixture = JSON.parse(readFileSync(path.join(DIR, 'stop-control.json'), 'utf8'));
  for (const change of [{ boundary: 'private' }, { extra: 'text' }, { tokens: 'private' }, { model: 'a private reply' }]) {
    const pre = { ...fixture.pre, context_sample: { ...fixture.pre.context_sample, ...change } };
    assert.ok(fixtureProblems({ ...fixture, pre }, settings).some(problem => problem.includes('context_sample')));
  }
});

test('every committed OpenCode fixture holds no home path, unsent field, message text, environment, or public-text refusal', () => {
  const files = readdirSync(DIR).filter((file) => file.endsWith('.json'));
  assert.ok(files.includes('bash-post.json'), 'the shell fixture is read');
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(path.join(DIR, file), 'utf8'));
    assert.deepEqual(fixtureProblems(fixture, settings), [], file);
  }
});

test('the fixture check fails on each planted home path, unsent field, message text, environment, and refused text', () => {
  const fixture = JSON.parse(readFileSync(path.join(DIR, 'bash-post.json'), 'utf8'));
  const post = (fields) => (each) => ({ ...each, post: { ...each.post, ...fields } });
  // Home paths, emails, and secrets are joined here, so this file names none (`aidrian lint paths`).
  const mac = ['', 'Users', 'someone'].join('/');
  const linux = ['', 'home', 'someone', 'work'].join('/');
  const windows = ['C:', 'Users', 'someone', 'x'].join('\\');
  const email = ['someone', 'example.org'].join('@');
  const secret = ['ghp', 'a1B2c3D4e5F6g7H8'].join('_');
  const cases = [
    [post({ cwd: mac }), /^\.post\.cwd holds a home path$/u],
    [post({ cwd: linux }), /^\.post\.cwd holds a home path$/u],
    [post({ tool_input: { command: `cat ${windows}` } }), /^\.post\.tool_input\.command holds a home path$/u],
    [post({ system: ['You are a coding agent.'] }), /^\.post\.system carries message or system text$/u],
    [post({ tool_response: { ...fixture.post.tool_response, metadata: { messages: [] } } }), /\.metadata\.messages carries message or system text$/u],
    [post({ model: 'x' }), /^\.post\.model is no field it may hold$/u],
    [post({ opencode: { ...fixture.post.opencode, directory: 'x' } }), /^\.post\.opencode\.directory is no field it may hold$/u],
    [(each) => ({ ...each, raw: { tool_name: 'shell' } }), /^\.raw is no field it may hold$/u],
    [post({ prompt: 'fix the login page' }), /^\.post\.prompt is message text$/u],
    [post({ last_assistant_message: 'Done.' }), /^\.post\.last_assistant_message is message text$/u],
    [(each) => ({ ...each, env: { ...each.env, PATH: '/usr/bin' } }), /^\.env names PATH, no session variable of the adapter$/u],
    [post({ tool_input: { ...fixture.post.tool_input, env: { TOKEN: 'x' } } }), /^\.post\.tool_input\.env is an environment map$/u],
    [post({ tool_input: { ...fixture.post.tool_input, vars: ['TOKEN=x'] } }), /^\.post\.tool_input\.vars is an environment list$/u],
    [(each) => ({ ...each, env: ['OPENCODE=1'] }), /^\.env is an environment list$/u],
    [post({ session_id: 'session one' }), /^\.post\.session_id is no session id$/u],
    [post({ agent_id: '../x' }), /^\.post\.agent_id is no session id$/u],
    [(each) => ({ ...each, env: { ...each.env, OPENCODE_SESSION_ID: 'x y' } }), /^\.env\.OPENCODE_SESSION_ID is no session id$/u],
    [post({ tool_response: { ...fixture.post.tool_response, output: { output: `mail ${email}` } } }), /\.output\.output holds an email address$/u],
    [post({ tool_input: { command: `gh auth login --with-token ${secret}` } }), /^\.post\.tool_input\.command holds a secret$/u],
  ];
  for (const [change, expected] of cases) {
    const problems = fixtureProblems(change(structuredClone(fixture)), settings);
    assert.ok(problems.some((problem) => expected.test(problem)), `${expected}: ${JSON.stringify(problems)}`);
  }
  // A placeholder stands in for a session id or a message, and the running user's home is matched exactly too.
  assert.deepEqual(fixtureProblems(post({ agent_id: '<agent>', prompt: '<prompt>' })(structuredClone(fixture)), settings), []);
  for (const home of homes) {
    for (const cwd of [home, path.join(home, 'project')]) {
      const problems = fixtureProblems(post({ cwd })(structuredClone(fixture)), settings);
      assert.ok(problems.includes('.post.cwd holds a home path'), JSON.stringify(problems));
    }
  }
});
