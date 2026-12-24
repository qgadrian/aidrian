import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { cliForge, HEAD, repo } from './merge-trust-fixture.mjs';

// The standalone case read `[null, true]` until acceptance test T7: a process no adapter claims is a process whose host
// variables may simply have been unset, which the session itself controls, so the old expectation took the gate's
// strictness from its subject's input and dropped the merge-guard refusal on exactly the environment that differs from a
// normal run. An unproven identity is now refused like any host that delivers no guard.
test('registered hosts get the expected merge verdict, and a caller that proves no host is refused', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const [name, allowed] of [['opencode', false], ['claude-code', true], ['codex', true], [null, false]]) {
    const runHost = name === null ? UNKNOWN_HOST : HOSTS.find(host => host.id === name);
    const label = name ?? 'standalone';
    assert.ok(runHost, label);
    const { forge } = cliForge(r.text);
    const lines = [];
    const code = runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge, runHost, unattended: () => false,
      out: { log: line => lines.push(line), error: assert.fail } });
    const result = JSON.parse(lines[0]);
    assert.equal(result.reason, allowed ? null : 'host', `${label}: ${result.why}`);
    assert.equal(result.effective, allowed, label);
    assert.equal(code, allowed ? 0 : 1, label);
  }
});

// Acceptance test T7, on the environment the suite itself runs in: scripts/test-state.mjs unsets every host variable,
// so `sessionIdentity` gives no session id and `detectHost` gives UNKNOWN_HOST, which is exactly an OpenCode session
// that ran the gate with OPENCODE and OPENCODE_SESSION_ID unset. Two unset variables used to drop the strongest check
// in the gate: the host refusal was skipped, and a null session id read as "no mark", which reads as attended, so merge
// trust never ran.
test('a caller with no host and no session id is refused and judged unattended, and --standalone alone authorizes nothing', (t) => {
  // process-proof: the identity refusal is read over a real project's committed config, origin and review record, so no stub stands between the stripped environment and the verdict.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const gate = (argv) => {
    const lines = [];
    const { forge } = cliForge(r.text);
    const code = runAutoMergeCommand(argv, r.project, { forge, out: { log: (line) => lines.push(line), error: assert.fail } });
    return { code, result: JSON.parse(lines[0]) };
  };
  // No flag: the gate refuses, and the identity refusal is in the answer whichever check spoke first.
  const stripped = gate(['7', '--check', '--json']);
  assert.equal(stripped.code, 1);
  assert.equal(stripped.result.effective, false);
  assert.ok([stripped.result.why, ...(stripped.result.others ?? []).map(({ why }) => why)]
    .some((why) => /proves no host and no session id/u.test(why)), `the identity refusal is named: ${JSON.stringify(stripped.result)}`);
  assert.equal(stripped.result.reason, 'host', 'the identity refusal is the verdict, not a sentence about a checkout');
  // R1-5: the flag authorizes nothing, and it must not trade the identity refusal for one that says less. Before this,
  // --standalone suppressed the host refusal and a hold that names no checkout refused instead, with reason `team`, a
  // sentence about a main checkout the caller never had, and nothing a person could act on.
  const flagged = gate(['7', '--check', '--json', '--standalone']);
  assert.equal(flagged.code, 1, '--standalone alone does not authorize a merge');
  assert.equal(flagged.result.effective, false);
  assert.equal(flagged.result.reason, 'host', 'the identity refusal stands, with or without the flag');
  assert.match(flagged.result.why, /proves no host and no session id/u);
  assert.match(flagged.result.why, /a person merges it in their own shell with `gh pr merge 7 --repo github\.com\/acme\/notes --squash --match-head-commit abcdef1234567890abcdef1234567890abcdef12`/u, 'the refusal names the by-hand command');
  assert.doesNotMatch(flagged.result.why, /--standalone/u, 'and stops telling a caller that already passed it to pass it');
  assert.equal(flagged.result.command, undefined, 'and no merge command of its own');
  // Both ways the answer still says it is judged as a session no Human attends, in words a plain shell can read.
  for (const result of [stripped.result, flagged.result]) {
    const said = [result.why, ...(result.others ?? []).map(({ why }) => why)];
    assert.ok(said.some((why) => /no Human attends this session, since it proves no session id/u.test(why)), `judged unattended: ${JSON.stringify(said)}`);
    assert.ok(!said.some((why) => /the main checkout its hold names cannot be read/u.test(why)), `no sentence about a checkout it never had: ${JSON.stringify(said)}`);
  }
  // The flag is no argument error, and it does not lift a claimed host's own refusal.
  const openCode = HOSTS.find((host) => host.id === 'opencode');
  const lines = [];
  const claimed = runAutoMergeCommand(['7', '--check', '--json', '--standalone'], r.project,
    { forge: cliForge(r.text).forge, runHost: openCode, unattended: () => false, out: { log: (line) => lines.push(line), error: assert.fail } });
  assert.deepEqual([claimed, JSON.parse(lines[0]).reason], [1, 'host'], 'a claimed host keeps its own host refusal');
  assert.match(JSON.parse(lines[0]).why, /does not deliver the merge guard/u);
});

test('every host is told to keep a head branch an open pull request is based on, and no host gets a command that deletes it', (t) => {
  // process-proof: each registered host's own capabilities meet the gate over a real project's record and config.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const mergeStatus = () => ({ state: 'open', merged: false, mergedAt: null, head: HEAD, autoMerge: null, queued: false });
  for (const runHost of [...HOSTS, UNKNOWN_HOST]) {
    const lines = [];
    const forge = { ...cliForge(r.text).forge, mergeStatus, changesOnto: () => [8] };
    // `unattended` is named: this case is about each host's capability, and the suite's own stripped environment proves
    // no session id, which the gate reads as a session no Human attends.
    runAutoMergeCommand(['7', '--json'], r.project, { forge, runHost, unattended: () => false, out: { log: (line) => lines.push(line), error: assert.fail } });
    const result = JSON.parse(lines[0]);
    const label = runHost.id ?? 'standalone';
    assert.equal(result.deleteBranch, false, label);
    assert.match(result.keepBranch, /^open pull request #8 is based on it/u, label);
    // A host that delivers no merge guard gets no command, OpenCode and a caller that proves no host alike.
    if (runHost.capabilities?.mergeGuard !== true) assert.equal(result.command, undefined, label);
    else assert.match(result.command, /^gh pr merge 7 (?!.*--delete-branch)/u, label);
  }
});

test('OpenCode refuses a merge command even with a received review', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const runHost = HOSTS.find(host => host.id === 'opencode');
  assert.ok(runHost);
  const { forge } = cliForge(r.text);
  const lines = [];
  const code = runAutoMergeCommand(['7', '--json'], r.project, { forge, runHost, unattended: () => false,
    out: { log: line => lines.push(line), error: assert.fail } });
  const result = JSON.parse(lines[0]);
  assert.equal(code, 1);
  assert.equal(result.reason, 'host');
  assert.equal(result.command, undefined);
});

test('hosts without merge guard delivery get neither approval nor a merge command', (t) => {
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const host of [...HOSTS, { name: 'Example', delivery: 'bridge' }]) {
    const missing = { ...host.capabilities };
    delete missing.mergeGuard;
    for (const capabilities of [missing, { ...missing, mergeGuard: false }]) {
      const runHost = { ...host, capabilities };
      for (const args of [['7', '--json'], ['7', '--check', '--json']]) {
        const label = `${host.id ?? host.name}: mergeGuard=${capabilities.mergeGuard ?? 'missing'}, ${args.join(' ')}`;
        const { forge } = cliForge(r.text);
        const lines = [];
        const code = runAutoMergeCommand(args, r.project, { forge, runHost, unattended: () => false,
          out: { log: (line) => lines.push(line), error: assert.fail } });
        assert.equal(code, 1, label);
        const result = JSON.parse(lines[0]);
        assert.equal(result.reason, 'host', label);
        assert.equal(result.effective, false, label);
        assert.equal(result.command, undefined, label);
      }
    }
  }
});
