import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { HOSTS, UNKNOWN_HOST } from '../plugins/aidrian/lib/hosts/index.mjs';
import { hostRefusalLine, identityRefusalLine, receiptRefusalLine, runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { cliForge, HEAD, repo } from './merge-trust-fixture.mjs';
import { offeredSkills } from './opencode-skill-catalog-fixture.mjs';
import { limits } from '../plugins/aidrian/opencode/install.mjs';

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
    // A session id a mark can be filed under, as a real session of that host has: a caller with none is refused for its
    // identity whatever its host, which the case above this one covers.
    const code = runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge, runHost, session: 'session-1', unattended: () => false,
      out: { log: line => lines.push(line), error: assert.fail } });
    const result = JSON.parse(lines[0]);
    assert.equal(result.reason, allowed ? null : 'host', `${label}: ${result.why}`);
    assert.equal(result.effective, allowed, label);
    assert.equal(code, allowed ? 0 : 1, label);
  }
});

// R2-7: the missing-id case below removes the host as well, so it never covered a host that is recognised and declares
// the merge guard while the session id is missing. Claude Code's detection can succeed from a variable that carries no
// session id, and after R1-4 that combination reached the checks: `mergeHoldOf` gives the unprovable hold, the host
// capability passes, and R1-5 had stopped asking `heldElsewhere`, whose refusal used to stand in for an identity check.
// Nothing then established which repository the session is authorized to merge in. The identity refusal is now its own,
// and does not depend on the host being unrecognised.
test('a recognised host that delivers the guard is still refused when the session id is missing or malformed', (t) => {
  // process-proof: the gate is asked over a real project whose record, config and origin all pass, so the identity is the only thing left that can refuse the merge.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  for (const host of HOSTS.filter((each) => each.capabilities?.mergeGuard === true)) {
    for (const session of [null, undefined, '', 'not a session id', 'a'.repeat(200)]) {
      const label = `${host.id}: ${JSON.stringify(session)}`;
      const lines = [];
      const { forge } = cliForge(r.text);
      const code = runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge, runHost: host, session,
        out: { log: (line) => lines.push(line), error: assert.fail } });
      const result = JSON.parse(lines[0]);
      assert.deepEqual([code, result.effective, result.reason], [1, false, 'host'], `${label}: ${result.why}`);
      assert.match(result.why, /proves no session id/u, label);
      assert.equal(result.command, undefined, label);
    }
  }
  // The same host with a session id it can read is not refused for its identity.
  const named = [];
  assert.equal(runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge: cliForge(r.text).forge, runHost: HOSTS.find((each) => each.id === 'claude-code'), session: 'session-1', unattended: () => false,
    out: { log: (line) => named.push(line), error: assert.fail } }), 0, named[0]);
});

// The sentences of the `host` row, asserted by identity against the constants the gate builds them from
// (pr-auto-merge.mjs ANSWER_SCOPE, hostRefusalLine, identityRefusalLine). Five rounds of findings were answered by
// editing one sentence, and each round had to correct assertions written earlier that pinned a phrase the next round
// removed; docs/test-practice.md asks for the behaviour rather than the prose, so the behaviour here is: which refusal
// the answer gives, in which reading, and that it is the same sentence in all of them. The claims the sentence makes,
// and the ones earlier versions made and lost - that this row was the stop, that a field named it, that a named check
// had been skipped, that an omission meant a check had not run - are the gate's own contract, stated where the
// constants are built and asserted here by identity rather than by quotation.
test('the host row gives one sentence, the same in every reading, and the verdict names what stopped the merge', (t) => {
  // process-proof: each reading is taken from the command over a real project's committed config, record and origin, so the sentence is observed where a session reads it rather than where a stub arranged it.
  const r = repo(t);
  const gate = (argv, options = {}) => {
    const lines = [];
    const code = runAutoMergeCommand(argv, r.project, { forge: cliForge(r.text, options.forge).forge, ...options.gate, out: { log: (line) => lines.push(line), error: assert.fail } });
    return { code, lines, result: argv.includes('--json') ? JSON.parse(lines[0]) : null };
  };
  const UNKNOWN = hostRefusalLine(UNKNOWN_HOST);
  // 1. This row is the primary reason: the verdict's own sentence.
  const primary = gate(['7', '--check', '--json']);
  assert.deepEqual([primary.code, primary.result.effective, primary.result.reason], [1, false, 'host']);
  assert.equal(primary.result.why, UNKNOWN, 'the verdict carries the row\'s sentence, whole');
  assert.equal(primary.result.command, undefined, 'and no merge command');
  // 2. Another row is the primary reason, and the gate replaced it after this row refused (R4-9): the same sentence,
  //    among the others, while `reason` names the path refusal that stopped the merge.
  const secondary = gate(['7', '--check', '--json'], { forge: { files: ['.github/workflows/ci.yml'] } });
  assert.equal(secondary.result.reason, 'paths', `the path refusal is primary: ${secondary.result.why}`);
  assert.deepEqual((secondary.result.others ?? []).filter((each) => each.reason === 'host').map((each) => each.why), [UNKNOWN], 'one host row, the same sentence');
  // 3. The plain answer, which prints no field names (R5-10): it opens with the refusal that stopped the merge, and
  //    carries the same sentence.
  const plain = gate(['7', '--check']);
  assert.equal(plain.lines[0], `auto-merge off for #7: ${UNKNOWN}`, 'the plain answer opens with it');
  assert.match(plain.lines[1] ?? '', /^other refusals known so far, which may not be all: /u, 'and says of its list that it may not be all');
  // 4. A host that declares the guard and a caller with no readable id: the identity sentence, not the host one (R2-7).
  const claude = HOSTS.find((each) => each.id === 'claude-code');
  for (const session of [null, undefined, '', 'not a session id', 'a'.repeat(200)]) {
    const bad = gate(['7', '--check', '--json'], { gate: { runHost: claude, session } });
    assert.deepEqual([bad.code, bad.result.reason], [1, 'host'], `${JSON.stringify(session)}: ${bad.result.why}`);
    assert.equal(bad.result.why, identityRefusalLine(claude), JSON.stringify(session));
  }
  // 5. The same host with an id a mark can be filed under is not refused for its identity.
  const good = gate(['7', '--check', '--json'], { gate: { runHost: claude, session: 'session-1' } });
  assert.notEqual(good.result.reason, 'host', good.result.why);
  // 6. `others` reports refusals and not results (R6-12): the review record is the same check in both answers, listed
  //    only when it refuses, so an entry's absence is no evidence a check ran or did not.
  const reviews = (result) => (result.others ?? []).filter((each) => each.reason === 'review').length;
  assert.ok(reviews(primary.result) > 0, `no record: the review check refuses and is listed: ${JSON.stringify(primary.result.others)}`);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const recorded = gate(['7', '--check', '--json']);
  assert.equal(reviews(recorded.result), 0, `a passing record: the same check ran and is absent: ${JSON.stringify(recorded.result.others)}`);
  assert.equal(recorded.result.why, UNKNOWN, 'and the sentence is unchanged by what the list holds');
  assert.equal(recorded.result.othersComplete, false, 'the answer records that its list may be incomplete');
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
  // The flag changes the sentence and nothing else: the same refusal, built with `standalone` set, which drops the
  // clause telling a caller to pass the flag it already passed. The terminal-handoff rule is held by
  // test/no-terminal-handoff.test.mjs over the whole plugin tree, and the sentence itself by the constants above.
  assert.equal(flagged.result.why, hostRefusalLine(UNKNOWN_HOST, { standalone: true }), 'the flag only changes the sentence');
  assert.equal(stripped.result.why, hostRefusalLine(UNKNOWN_HOST), 'and without it the sentence names the flag once');
  assert.equal(flagged.result.othersComplete, false, 'the answer says its list may not be all');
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
    { forge: cliForge(r.text).forge, runHost: openCode, session: 'session-1', unattended: () => false, out: { log: (line) => lines.push(line), error: assert.fail } });
  assert.deepEqual([claimed, JSON.parse(lines[0]).reason], [1, 'host'], 'a claimed host keeps its own host refusal');
  // This host's guards are conditional, so its row is answered by its guard receipt rather than by a capability. The
  // suite's environment publishes no setup identifier (scripts/test-state.mjs), which is exactly what a default install
  // and a shell opened before the plugin's setup carry, so the record this session's reader looks for is backed by no
  // setup now running - and the flag lifts that no more than it lifted the capability.
  assert.equal(JSON.parse(lines[0]).why, receiptRefusalLine(openCode, { state: 'foreign', cause: 'no-setup' }));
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
    runAutoMergeCommand(['7', '--json'], r.project, { forge, runHost, session: 'session-1', unattended: () => false, out: { log: (line) => lines.push(line), error: assert.fail } });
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

// The catalog offers both merge skills on OpenCode so a session reads the correct refusal instead of improvising one.
// That is legibility, not authority, and the two facts must not drift apart: this case fails if either skill leaves the
// offered catalog, or if offering it ever coincides with a verdict other than the host refusal.
test('OpenCode offers both merge skills and the gate still refuses there, with no command', (t) => {
  // process-proof: the refusal must be the host capability alone, so the record, config and origin it is read over are a real project's.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const runHost = HOSTS.find((host) => host.id === 'opencode');
  assert.equal(runHost.capabilities?.mergeGuard, false, 'the host declares no merge guard');
  for (const id of ['pr-auto-merge', 'pr-merge-when-green']) {
    assert.ok(offeredSkills.includes(id), `${id} is offered on OpenCode`);
    assert.match(limits[id], /cannot merge on OpenCode and has no step that would/u, `${id} is offered with its limits notice`);
    for (const args of [['7', '--json'], ['7', '--check', '--json']]) {
      const lines = [];
      const { forge } = cliForge(r.text);
      const code = runAutoMergeCommand(args, r.project, { forge, runHost, session: 'session-1', unattended: () => false,
        out: { log: (line) => lines.push(line), error: assert.fail } });
      const result = JSON.parse(lines[0]);
      const label = `${id}: ${args.join(' ')}`;
      assert.deepEqual([code, result.effective, result.reason, result.command], [1, false, 'host', undefined], `${label}: ${result.why}`);
      // The row is answered by this host's guard receipt, and the suite's environment publishes no setup identifier, as
      // a default install does not: no judged call of this session is backed by any setup now running.
      assert.equal(result.why, receiptRefusalLine(runHost, { state: 'foreign', cause: 'no-setup' }), label);
    }
  }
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
