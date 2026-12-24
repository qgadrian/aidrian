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

// R4-9: this row's sentence is shared, and it is not always the row that stopped the merge. The gate declines for
// `team` before the host decision is taken at all, and after a host refusal it still runs the checkout and path checks,
// which replace the primary reason with `checks` or `paths` (pr-auto-merge.mjs, the `reason !== 'team'` block). An
// operator then reads a path refusal beside a sentence that claimed the gate stopped at the host row. The sentence now
// states which verification was skipped and leaves `reason` to name what stopped the merge.
test('the host row\'s sentence never claims to be what stopped the merge, and points at the refusal the answer opens with', (t) => {
  // process-proof: the reason the gate lands on is read over a real project's committed config and origin, so a secondary sentence is observed where a session would see it rather than where a stub arranged it.
  const r = repo(t);
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const gate = (options) => {
    const lines = [];
    const code = runAutoMergeCommand(['7', '--check', '--json'], r.project, { ...options, out: { log: (line) => lines.push(line), error: assert.fail } });
    return { code, result: JSON.parse(lines[0]) };
  };
  // A changed workflow with no host: the host row refuses first and the paths check then replaces the primary reason.
  const secondary = gate({ forge: cliForge(r.text, { files: ['.github/workflows/ci.yml'] }).forge });
  assert.equal(secondary.result.reason, 'paths', `the path refusal is primary: ${secondary.result.why}`);
  const hostWhy = (secondary.result.others ?? []).filter((each) => each.reason === 'host').map((each) => each.why);
  assert.equal(hostWhy.length, 1, `the host row is listed among the others: ${JSON.stringify(secondary.result.others)}`);
  for (const why of [...hostWhy, secondary.result.why]) {
    assert.doesNotMatch(why, /stopped at this row|stopped here|the gate stopped/u, `no sentence claims to be the stop: ${why}`);
  }
  // It points at the refusal the answer opens with, which is the stop in either reading, and names no check as skipped:
  // R5-11 showed the same answer can report a refusal read from the review record.
  assert.match(hostWhy[0], /the refusal this answer opens with is the one that stopped the merge/u, 'the sentence points at the opening refusal');
  assert.match(hostWhy[0], /the additional refusals it lists are refusals and not results/u, 'and scopes that to the list of additional refusals (R7-14), claiming nothing about what ran');
  assert.doesNotMatch(hostWhy[0], /did not run/u, 'and names no check as not run');
  // And the same sentence reads the same way when this row is the primary one.
  const primary = gate({ forge: cliForge(r.text).forge });
  assert.equal(primary.result.reason, 'host', primary.result.why);
  assert.match(primary.result.why, /the refusal this answer opens with is the one that stopped the merge/u, 'one sentence, true either way');
});

// R5-10 and R5-11: the same self-contradiction class as R4-9. The sentence pointed at `reason`, a field the plain answer
// never prints - it opens with the refusal itself and lists the others as `- <reason>: <why>` - and it said the review
// record did not run, while `otherRefusals` reports refusals read from that very record in the same answer. Both claims
// are gone, and what replaced them was narrowed again in R6-12, which removed reading an omission as proof a check did
// not run, and in R7-14, which scoped what is left to the list of additional refusals. This case asserts the sentence
// as it stands, in both outputs.
test('the host row\'s sentence names no field the plain answer lacks, and claims nothing the same answer disproves', (t) => {
  // process-proof: the plain and JSON answers are taken from the command over one real project, so what the sentence points at is what an operator actually reads.
  const r = repo(t);
  // No review record at all, so the answer reports a review refusal read from the record beside this row's sentence.
  const plain = [];
  const code = runAutoMergeCommand(['7', '--check'], r.project, { forge: cliForge(r.text).forge, out: { log: (line) => plain.push(line), error: assert.fail } });
  assert.equal(code, 1, plain.join(' | '));
  const printed = plain.join('\n');
  // R5-10: nothing in the plain answer points at a field the plain answer does not carry.
  assert.doesNotMatch(printed, /`reason`/u, `the plain answer names no JSON field: ${printed}`);
  assert.match(plain[0], /^auto-merge off for #7: /u, 'the plain answer opens with the refusal that stopped the merge');
  assert.match(printed, /the refusal this answer opens with is the one that stopped the merge/u, 'and the sentence points at that, not at a field');
  // R5-11: the same answer reports a refusal read from the review record, so no sentence in it may say that check did
  // not run - and after R6-12 none says anything about what ran.
  const json = [];
  runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge: cliForge(r.text).forge, out: { log: (line) => json.push(line), error: assert.fail } });
  const result = JSON.parse(json[0]);
  const reviewWhy = (result.others ?? []).filter((each) => each.reason === 'review');
  assert.ok(reviewWhy.length > 0, `the answer reports from the review record: ${JSON.stringify(result.others)}`);
  for (const why of [result.why, ...(result.others ?? []).map((each) => each.why)]) {
    assert.doesNotMatch(why, /the review record among them, did not run|the review record.{0,40}did not run/u, `no sentence says the review record did not run: ${why}`);
  }
  // What it says instead holds whatever the answer reports: the additional refusals it lists are refusals and not
  // results, so neither their presence nor their absence says a check ran, and the list says of itself it may not be all.
  assert.match(result.why, /the additional refusals it lists are refusals and not results/u);
  assert.match(result.why, /no clearance to merge/u);
});

// R6-12: the sentence read an omission as proof that a check did not run, and a listing as proof that it was complete.
// Neither holds. `others` reports refusals, not results, so a check that ran and found nothing is absent from it - the
// review record is the same check in both answers below, listed only when it refuses - and the list says itself that it
// may not be all, since a check that cannot tell is left out. The sentence now says that the additional refusals it
// lists are refusals and not results, that they say nothing about which checks ran, and that the list says of itself it
// may not be all - each claim scoped to that list by R7-14, not to the answer, which also carries the strategy, the
// head and the paths a lift let through.
test('the host row\'s sentence reads an omission as no evidence either way, and promises no complete list', (t) => {
  // process-proof: both answers come from the command over one real project, before and after its review record is written, so the same check is observed reported and unreported.
  const r = repo(t);
  const gate = () => {
    const lines = [];
    runAutoMergeCommand(['7', '--check', '--json'], r.project, { forge: cliForge(r.text).forge, out: { log: (line) => lines.push(line), error: assert.fail } });
    return JSON.parse(lines[0]);
  };
  const unrecorded = gate();
  r.record((state) => {
    state.outcome = { status: 'received', head: HEAD, at: '2026-11-03T14:00:00.000Z' };
  });
  const recorded = gate();
  // The same check, read in both answers, listed only in the one where it refuses: an absence is no proof it did not run.
  const reviews = (result) => (result.others ?? []).filter((each) => each.reason === 'review');
  assert.equal(reviews(unrecorded).length > 0, true, `no record: the review check refuses and is listed: ${JSON.stringify(unrecorded.others)}`);
  assert.equal(reviews(recorded).length, 0, `a passing record: the same check ran and is absent: ${JSON.stringify(recorded.others)}`);
  for (const result of [unrecorded, recorded]) {
    const said = [result.why, ...(result.others ?? []).map((each) => each.why)];
    for (const why of said) {
      assert.doesNotMatch(why, /was not verified here|did not run/u, `no sentence reads an omission as unrun: ${why}`);
    }
    // What it says instead, true of either answer.
    assert.match(result.why, /the additional refusals it lists are refusals and not results/u, 'the list reports refusals, not results');
    assert.match(result.why, /say nothing about which checks ran/u, 'and claims nothing about what ran');
    assert.match(result.why, /may not be all/u, 'and leaves completeness to the list, which says so itself');
    assert.equal(result.othersComplete, false, 'as the answer records');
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
  // Round 3: the refusal carries no terminal handoff at all. test/no-terminal-handoff.test.mjs forbids plugin text that
  // sends the Human to a shell without the in-session question that makes the shell unnecessary, and this gate has no
  // such question to name, so it names no command either. That is checked here, at the call site, and not only by the
  // file-wide scan, so a command cannot come back inside one refusal while the file still reads as compliant.
  for (const why of [stripped.result.why, flagged.result.why]) {
    assert.doesNotMatch(why, /own shell|in a terminal|another terminal/u, `no terminal handoff: ${why}`);
    assert.doesNotMatch(why, /gh pr merge/u, `and no merge command: ${why}`);
  }
  // R2-8, as it stands after R5-11, R6-12 and R7-14: it is no clearance, and it asks for independent confirmation,
  // because every refusal it lists can be resolved while an outsider's comment is unread or the review of that head is
  // incomplete. It names no check as skipped and claims nothing about what ran; what it says is scoped to the list of
  // additional refusals, which reports refusals and not results and says of itself that it may not be all.
  assert.match(flagged.result.why, /no clearance to merge/u, 'the answer is not a remedy');
  assert.match(flagged.result.why, /the additional refusals it lists are refusals and not results/u, 'and scopes its claim to that list');
  assert.match(flagged.result.why, /may not be all/u, 'and leaves completeness to the list, which says so itself');
  assert.match(flagged.result.why, /confirms the merge's conditions, and the head, independently of it/u, 'and asks for independent confirmation, not a recheck of the SHA alone');
  assert.equal(flagged.result.othersComplete, false, 'and the answer says its list may not be all');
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
    { forge: cliForge(r.text).forge, runHost: openCode, session: 'session-1', unattended: () => false, out: { log: (line) => lines.push(line), error: assert.fail } });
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
