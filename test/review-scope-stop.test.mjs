// § Proportion's stop (plugins/aidrian/lib/review/scope-stop.mjs): a round that would be `fix_required` while the
// round history says the review is looping or bloating returns `scope_decision` instead, until the scope decision is
// on record. Temporary repositories come from the review-run fixture.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { commands as decisionCommands } from '../plugins/aidrian/lib/decisions-cli.mjs';
import { EXIT } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState, stateFromComment } from '../plugins/aidrian/lib/review/state.mjs';
import { SCOPE_RESOLVE, returnedLoops, scopeDecision } from '../plugins/aidrian/lib/review/scope-stop.mjs';
import { repo, finding, scripted, found, summaryOf } from './review-run-fixture.mjs';

const github = { maxReviewRounds: 6, extraRounds: 'off' };
// A team that lets an agent settle a reversible decision: `aidrian decisions resolve` then answers `decide` for
// § Proportion's question and logs the `decision_made` row the stop clears on. The default, `"ask"`, keeps it with the
// Human, which the last test holds.
const decisions = { mode: 'decide-reversible', maxMode: 'decide-reversible' };
const base = (extra = {}) => ({ version: 1, github, decisions, ...extra });

// The reviewed file, padded so a second finding sits far from the first (findings.mjs NEAR_LINES), and each round's
// fix changes one line of it.
const src = (n) => `export const app = ${n};\n${'// pad\n'.repeat(29)}`;
// Another blocking finding in the same file, so a round can leave the first one fixed and the review still go on
// without drifting outside the files the pull request first changed.
const other = { file: 'src/app.js', line: 20, title: 'the name reads as a number', body: 'x', severity: 'high' };
const changed = (write) => write('src/app.js', src(2));

// Three rounds, each pushed as its own head: `finding`, then `other`, then `finding` again, which is a finding back at
// a spot round 2 found fixed. Returns the step's results in order.
const looped = async (r) => {
  const seen = scripted(found(finding), found(other), found(finding), found(finding), found(finding));
  const out = [];
  for (const round of [1, 2, 3]) {
    if (round > 1) {
      r.write('src/app.js', src(100 + round));
      r.commit();
    }
    out.push(await r.step({ exec: seen.exec }));
  }
  return { out, seen };
};

// `aidrian decisions resolve` for § Proportion's question, in the project, which logs its `decision_made` row.
const resolve = (r) => {
  const log = console.log;
  console.log = () => {};
  try {
    return decisionCommands.decisions.run([...SCOPE_RESOLVE.split(' ').slice(2), '--project', r.dir]);
  } finally {
    console.log = log;
  }
};

test('a finding back at a spot already fixed stops the round as scope_decision, and only a recorded decision clears it', async (t) => {
  // process-proof: looping is read from three pushed round heads, and the stop clears on a row resolve logs in the project.
  const r = repo(t, { baseConfig: base(), change: changed });
  const { out: [first, second, third], seen } = await looped(r);
  assert.deepEqual([first.status, first.round, first.proportion], ['fix_required', 1, undefined], 'one round is nothing to judge');
  assert.deepEqual([second.status, second.proportion.stopping], ['fix_required', []], 'round 2 found the spot fixed');

  assert.equal(third.status, 'scope_decision', 'and round 3 found the finding back');
  assert.equal(EXIT.scope_decision, 12);
  assert.deepEqual(third.proportion.stopping, ['looping']);
  assert.equal(third.proportion.signals.looping, true);
  assert.ok(third.proportion.reasons.some((reason) => reason.startsWith('looping: ')), third.proportion.reasons.join('; '));
  assert.deepEqual(third.proportion.evidence.returned.map((each) => [each.round, each.earlier_round, each.file]), [[3, 1, 'src/app.js']]);
  assert.equal(third.proportion.record, SCOPE_RESOLVE);
  assert.equal(third.proportion.then, 'aidrian pr review 7');
  assert.ok(Array.isArray(third.open) && third.open.length, 'the findings to fix are still named');
  assert.equal(readLocalState(r.project, 7).scope.at, third.proportion.at, 'the stop is on the record, so the decision is matched to it');
  // The stop is this machine's note: the posted copy carries none of it.
  assert.equal(stateFromComment(summaryOf(r), 7).scope, undefined);
  assert.match(summaryOf(r), /### ⏸️ Review: scope_decision/u);

  const again = await r.step({ exec: seen.exec });
  assert.equal(again.status, 'scope_decision', 'calling again does not clear the stop');
  assert.equal(again.proportion.at, third.proportion.at, 'and does not restart it');

  assert.equal(resolve(r), 0);
  const cleared = await r.step({ exec: seen.exec });
  assert.equal(cleared.status, 'fix_required', 'the recorded decision clears the stop');
  assert.equal(typeof cleared.proportion.cleared.ts, 'string');
  assert.equal(cleared.proportion.signals.looping, true, 'the signal is still reported');
});

test('a finding no round found fixed is reported as looping and stops nothing', async (t) => {
  // process-proof: two pushed heads where the same finding never leaves, so the signal fires and no spot reads as fixed.
  const r = repo(t, { baseConfig: base(), change: changed });
  const seen = scripted(found(finding), found(finding), found(finding));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', src(3));
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.signals.looping, second.proportion.stopping], ['fix_required', true, []]);
  assert.equal(second.proportion.evidence.returned, undefined, 'it never left: no spot was fixed');
});

test('returnedLoops needs an itemized round in between that found the spot fixed', () => {
  const loop = { round: 3, earlier_round: 1, file: 'src/app.js', line: 1, title: 'off by one' };
  const at = (round, findings) => ({ round, findings });
  const twin = { file: 'src/app.js', line: 1, title: 'off by one' };
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [{ title: 'other', file: 'src/app.js', line: 9 }]), at(3, [twin])], [loop]), [loop]);
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [twin]), at(3, [twin])], [loop]), [], 'it never left');
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, null), at(3, [twin])], [loop]), [], 'a round with no list cannot say');
  assert.deepEqual(returnedLoops([at(1, [twin]), at(2, [twin])], [{ ...loop, round: 2 }]), [], 'no round sits between them');
});

test('a cleared stop stays cleared for the pull request: a later returning round goes on as fix_required', async (t) => {
  // process-proof: a fourth pushed head after the clear must read the kept decision from this pull request's record.
  const r = repo(t, { baseConfig: base(), change: changed });
  const { seen } = await looped(r);
  assert.equal(resolve(r), 0);
  assert.equal((await r.step({ exec: seen.exec })).status, 'fix_required');
  r.write('src/app.js', src(200));
  r.commit();
  const later = await r.step({ exec: seen.exec });
  assert.deepEqual([later.status, later.round, later.proportion.signals.looping], ['fix_required', 4, true], 'one decision covers the rest of the review');
  assert.ok(later.proportion.cleared, 'and the result says which decision cleared it');
});

test('fixes that outgrow the change stop the round too, and drifting and converging only report', async (t) => {
  // process-proof: bloating compares the lines a fix commit added with the lines the change first added, from git.
  const r = repo(t, { baseConfig: base(), change: changed });
  const later = { file: 'src/app.js', line: 50, title: 'the loop never ends', body: 'x', severity: 'high' };
  const seen = scripted(found(finding), found(later));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', `export const app = 2;\n${[...Array(60).keys()].map((i) => `export const n${i} = ${i};`).join('\n')}\n`);
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.stopping], ['scope_decision', ['bloating']], JSON.stringify(second.proportion.reasons));
  assert.equal(second.proportion.signals.looping, false, 'no finding came back');
  assert.ok(second.proportion.evidence.bloating.fix_added > second.proportion.evidence.bloating.limit);
});

test('a finding outside the files the pull request first changed is reported, never a stop', async (t) => {
  // process-proof: drifting reads which files the pull request first changed from its base commit.
  const r = repo(t, { baseConfig: base(), change: changed });
  const outside = { file: 'docs/flows/booking.md', line: 1, title: 'the doc says nothing', body: 'x', severity: 'high' };
  const seen = scripted(found(finding), found(outside));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', src(3));
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.stopping], ['fix_required', []]);
  assert.equal(second.proportion.signals.drifting, true, 'drifting is carried for the session to see');
  assert.equal(second.proportion.signals.converging, false, 'and so is converging');
});

test('with telemetry off no row can clear the stop, so the round goes on and says why', async (t) => {
  // process-proof: the same three-head loop under telemetry off must go on and leave no stop on the record.
  const r = repo(t, { baseConfig: base({ telemetry: { enabled: false } }), change: changed });
  const { out } = await looped(r);
  const third = out.at(-1);
  assert.deepEqual([third.status, third.proportion.stopping], ['fix_required', ['looping']]);
  assert.match(third.proportion.not_enforced, /telemetry\.enabled/u);
  assert.equal(readLocalState(r.project, 7).scope, undefined, 'and no stop is raised to clear');
});

// scopeDecision reads the log only through `log`, so these cases need no project on disk.
const project = '/nonexistent/project';
const config = base();

test('a dispatch log that cannot be read keeps the stop, and says which read failed', () => {
  const broken = () => {
    throw new Error('EACCES: dispatch-log.jsonl');
  };
  const read = scopeDecision(project, config, '2026-01-01T00:00:00.000Z', { log: broken });
  assert.equal(read.made, null);
  assert.match(read.unread, /dispatch log could not be read/u);
});

test('under the default decisions mode the question escalates, and the escalation leaves the stop standing', async (t) => {
  // process-proof: resolve under the default mode must log only an escalation in the project, which the next round reads.
  const r = repo(t, { baseConfig: { version: 1, github }, change: changed });
  const { out, seen } = await looped(r);
  assert.equal(out.at(-1).status, 'scope_decision');
  assert.equal(resolve(r), 0, 'resolve answers `ask`, which logs decision_escalated');
  const after = await r.step({ exec: seen.exec });
  assert.deepEqual([after.status, after.proportion.cleared], ['scope_decision', undefined], 'the Human decides; no row made the decision');
});

test('only a decision_made row of this question, logged after the stop, counts', () => {
  const at = '2026-01-02T00:00:00.000Z';
  const rows = (...each) => ({ rows: each });
  const row = (over = {}) => ({ event: 'decision_made', domain: 'backlog', class: 'backlog-rank', ts: at, session_id: 's1', key: 'k', ...over });
  assert.equal(scopeDecision(project, config, at, { log: () => rows(row()) }).made.ts, at, 'the same instant counts');
  assert.equal(scopeDecision(project, config, at, { log: () => rows(row({ ts: '2026-01-01T00:00:00.000Z' })) }).made, null, 'a decision before the stop does not');
  assert.equal(scopeDecision(project, config, at, { log: () => rows(row({ event: 'decision_escalated' })) }).made, null, 'an escalation is no decision');
  assert.equal(scopeDecision(project, config, at, { log: () => rows(row({ class: 'copy' })) }).made, null, 'another question is not this one');
  assert.equal(scopeDecision(project, config, at, { log: () => rows(row({ domain: 'ux' })) }).made, null, 'nor another domain');
});
