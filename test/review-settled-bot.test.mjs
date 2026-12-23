import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { countedFor, humanMerge } from '../plugins/aidrian/lib/review/settled-bot.mjs';
import { cliForge, forged, HEAD, OLD, repo } from './merge-trust-fixture.mjs';

const PASS = 'engine:pr-bot';
const MIDDLE = 'c'.repeat(40);
const CLEAN = { kind: 'comment', review_id: null };
const SETTLED = { ...CLEAN, settled_finding: true };
const passes = (head, bot = SETTLED) => ({ [PASS]: { head, reviewer: 'pr-bot', findings: 0, open: 0, bot } });

test('the settled bot answer that counts for a head is found from the record alone, through every way a pass carries to it', () => {
  const plan = (head, current) => ({ head, current, passes: {}, pairs: [] });
  const line = (outcome, on, planNote = null, bot = SETTLED) => humanMerge(countedFor({ outcome: { status: 'received', head: HEAD, ...outcome }, passes: passes(on, bot), ...(planNote ? { planNote } : {}) }, HEAD));
  const NAMES = (sha) => new RegExp(`status card of ${sha.slice(0, 7)} .*so the Human merges$`, 'u');
  assert.match(line({}, HEAD), NAMES(HEAD));
  assert.match(line({}, HEAD, plan(HEAD, [])), NAMES(HEAD), 'a later step on the head left the bot out');
  assert.match(line({ status: 'round_limit' }, HEAD), NAMES(HEAD), 'at the round cap');
  assert.match(line({ carried_from: OLD }, OLD, plan(OLD, [])), NAMES(OLD), 'a clean base merge carried it');
  assert.match(line({ carried_from: MIDDLE }, OLD, plan(OLD, [PASS])), NAMES(OLD), 'a second one carried it on');
  const reused = (head) => ({ ...SETTLED, counts_for: head });
  assert.match(line({}, OLD, plan(HEAD, []), reused(HEAD)), NAMES(OLD), 'a step on the head found it still counts, its plan with no bot');
  assert.match(line({ carried_from: MIDDLE }, OLD, plan(MIDDLE, []), reused(MIDDLE)), NAMES(OLD), 'a clean base merge after that step');
  assert.equal(line({}, OLD, plan(HEAD, [PASS]), reused(MIDDLE)), null, 'it counted for an earlier head only: the change since touches it');
  assert.equal(line({ head: OLD, carried_from: MIDDLE }, MIDDLE, plan(OLD, [PASS])), null, 'an outcome of another head carries nothing to this one');
  assert.equal(humanMerge(countedFor({ outcome: { status: 'received', head: HEAD } }, HEAD)), null, 'no pass on record');
});

test('auto-merge refuses a head whose bot pass on record is a settled answer, attended or not, a carried one included', (t) => {
  // process-proof: the gate reads the config and this machine's switch from a checkout before it reads the record.
  const r = repo(t);
  // The review trail passes the bot, so only the record can refuse.
  const gate = ({ bot = SETTLED, on = HEAD, outcome = {}, unattended = false } = {}) => {
    r.record((state) => {
      forged()(state);
      Object.assign(state.outcome, outcome);
      state.passes = passes(on, bot);
    });
    const { forge, calls } = cliForge(r.text);
    const out = [];
    // The host is named: the suite unsets every host variable, and the gate refuses a caller that proves no host.
    const code = runAutoMerge(['7', '--json'], r.project, { forge, unattended: () => unattended, held: () => (unattended ? { root: r.dir } : null), source: () => null, runIssue: () => undefined, runHost: { id: 'claude-code', name: 'claude-code', capabilities: { mergeGuard: true } }, out: { log: (line) => out.push(line), error: (line) => out.push(line) } });
    const result = JSON.parse(out[0]);
    return { verdict: [code, result.reason, result.trust], result, trail: calls.some(([name]) => name === 'reviewTrail') };
  };
  const REFUSED = [1, 'trust', 'bot'];
  const attended = gate();
  assert.deepEqual([attended.verdict, attended.trail], [REFUSED, false], 'attended, with no read of the trail');
  assert.match(attended.result.why, /so the Human merges$/u);
  assert.deepEqual(gate({ on: OLD, outcome: { carried_from: OLD } }).verdict, REFUSED, 'attended, after a carried base merge');
  assert.deepEqual(gate({ unattended: true }).verdict, REFUSED, 'no Human attends, and the trail passes the bot');
  assert.deepEqual(gate({ bot: CLEAN }).verdict, [0, null, undefined], 'attended, both flags false');
  const unfinished = gate({ outcome: { status: 'fix_required' } }).result;
  assert.deepEqual([unfinished.reason, unfinished.others.map((each) => each.reason)], ['review', ['trust']], 'listed beside another refusal');
});
