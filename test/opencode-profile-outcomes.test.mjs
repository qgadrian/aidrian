import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { profileOutcomes, unpricedCost, usage } from '../plugins/aidrian-opencode-mod/profile-outcomes.mjs';
import { launchPlan } from '../plugins/aidrian/opencode/orchestration.mjs';

const model = { providerID: 'local', id: 'probe', variant: 'low' };
const tokens = { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 1 } };
test('session totals require all five safe counters and a safe sum', () => {
  assert.equal(usage({ tokens }).tokens, 21);
  for (const bad of [undefined, null, -1, 0.1, '1', Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(usage({ tokens: { ...tokens, reasoning: bad } }).tokens, null);
    assert.equal(usage({ tokens: { ...tokens, cache: { read: 1, write: bad } } }).tokens, null);
  }
});

// The host distinguishes a reported zero from an absent cost, and the reader keeps both shapes: the live counters proof
// (scripts/opencode-tui-history-proof.mjs verifyCounters) pins the zero its unpriced loopback model reported. What the
// host does not distinguish is that zero from a run that cost nothing, so `unpricedCost` marks it for every consumer.
test('the session counters keep a reported zero apart from an absent cost, and mark the zero unpriced', () => {
  assert.deepEqual(usage({ tokens, cost: 0 }), { tokens: 21, cost: 0 });
  assert.equal(usage({ tokens, cost: 0.02 }).cost, 0.02);
  for (const bad of [-1, undefined, null, NaN, Infinity, '0.02']) assert.equal(usage({ tokens, cost: bad }).cost, null, String(bad));
  assert.deepEqual([0, 0.02, null].map(unpricedCost), [true, false, false]);
});
const agent = 'aidrian-explorer';
const metadata = { coordinatorProfile: 'example', aidrianModels: { [agent]: { model: 'local/probe', effort: 'low' } } };
const session = { id: 'ses_root', agent: 'aidrian-coordinator', metadata, model, tokens, cost: 0, outcome: 'succeeded' };
const child = { id: 'ses_child', parentID: session.id, agent, outcome: 'interrupted', cost: 0.02 };
const reply = { id: 'm1', type: 'assistant', model, finish: 'stop', content: 'private message' };

test('named profiles group root outcomes separately from direct child observations and switches', () => {
  const { profiles: reports, routedRoots } = profileOutcomes([
    { session: child, messages: [reply, { ...reply, id: 'm2', model: { ...model, variant: 'high' } }] },
    { session, messages: [reply] },
    { session: { ...session, id: 'ses_failed', outcome: 'failed' } },
    { session: { ...session, id: 'ses_other', metadata: { coordinatorProfile: 'other' }, outcome: undefined }, messages: [reply] },
    { session: { ...session, id: 'ses_unprofiled', metadata: {} } },
    { session: { ...child, id: 'ses_nested', parentID: child.id } },
  ]);
  assert.deepEqual(reports.map(row => row.profile), ['example', 'other']);
  assert.equal(routedRoots, 0);
  assert.deepEqual(reports[0].outcomes, { succeeded: 1, failed: 1, interrupted: 0, unknown: 0 });
  assert.equal(reports[1].outcomes.unknown, 1);
  const { root, children } = reports[0].runs[0];
  assert.equal(children.length, 1);
  // The root reported cost 0: the figure stands, and `costPartial` says it is no amount, since the host reports zero
  // for an unpriced model too. A priced child carries the mark nowhere.
  assert.deepEqual([root.tokens, root.cost, children[0].tokens, children[0].cost], [21, 0, null, 0.02]);
  assert.deepEqual([root.costPartial, Object.hasOwn(children[0], 'costPartial')], [true, false]);
  assert.equal(children[0].outcome, 'interrupted');
  assert.deepEqual(children[0].requested, model);
  assert.deepEqual(children[0].observed, [
    { ...model, comparison: 'match', messages: 1 },
    { ...model, variant: 'high', comparison: 'different-variant', messages: 1 },
  ]);
  assert.equal(reports[0].runs[1].root.unidentified, null);
});

test('a fork inherits a profile but adds no run and still needs a unique ID', () => {
  const original = { session: { ...session, fork: null, revert: { messageID: 'cut' } } };
  const fork = { session: { ...session, id: 'ses_copy', fork: { sessionID: session.id } }, messages: [reply] };
  const records = [original, { session: child }];
  const expected = profileOutcomes(records);
  assert.equal(expected.profiles[0].runs[0].children.length, 1);
  assert.deepEqual(profileOutcomes([...records, fork]), expected);
  assert.throws(() => profileOutcomes([fork, fork]), /unique session IDs/u);
});

test('a session with a profile applied after launch adds no run', () => {
  const applied = { session: { ...session, metadata: { ...metadata, coordinatorProfileApplied: true } }, messages: [reply] };
  assert.deepEqual(profileOutcomes([applied, { session: child }]), { profiles: [], routedRoots: 0 });
});

// A routed root records the profile its specialists run at under `aidrianRouting`, which keys no group here, so the
// groups alone would read as the whole snapshot while the charges those specialists incurred appear in none of them
// (docs/providers/opencode.md#compare-profile-outcomes).
test('roots carrying a routing record are counted, apart from the roots left out for other reasons', () => {
  const recorded = { aidrianRouting: { profile: 'example', models: { [agent]: { model: 'local/probe' } } } };
  const routed = { session: { ...session, id: 'ses_routed', agent: 'build', metadata: recorded }, messages: [reply] };
  const descendant = { session: { ...child, id: 'ses_routed_child', parentID: routed.session.id } };
  // A root started from the configured default agent records no agent, and routes from the record under any default
  // but `aidrian-coordinator`; either way no group holds it.
  const unset = { session: { ...session, id: 'ses_unset', agent: undefined, metadata: recorded } };
  const { profiles, routedRoots } = profileOutcomes([{ session }, { session: child }, routed, descendant, unset]);
  assert.deepEqual(profiles.map(row => row.profile), ['example']);
  assert.deepEqual(profiles[0].runs.map(run => run.root.agent), [session.agent]);
  assert.equal(routedRoots, 2);
  const fork = { session: { ...routed.session, id: 'ses_fork', fork: { sessionID: routed.session.id } } };
  const applied = { session: { ...routed.session, id: 'ses_applied',
    metadata: { ...recorded, coordinatorProfileApplied: true } } };
  const plain = { session: { ...session, id: 'ses_plain', agent: 'build', metadata: {} } };
  assert.equal(profileOutcomes([fork, applied, plain, descendant]).routedRoots, 0);
});

test('missing evidence stays unknown, including unavailable revert boundaries', () => {
  const partial = { ...child, agent: 'other', revert: { messageID: 'cut' } };
  const messages = [{ ...reply, model: { providerID: 'local', id: 'probe' } }, { type: 'assistant' }, { id: 'cut' }, reply];
  const records = [{ session: { ...session, tokens: {}, cost: undefined } }, { session: partial, messages }];
  const { root, children: [row] } = profileOutcomes(records).profiles[0].runs[0];
  assert.deepEqual([root.tokens, root.cost, row.requested, row.unidentified], [null, null, null, 1]);
  assert.deepEqual(row.observed, [{ providerID: 'local', id: 'probe', variant: null, comparison: 'unknown', messages: 1 }]);
  partial.agent = agent;
  assert.equal(profileOutcomes(records).profiles[0].runs[0].children[0].observed[0].comparison, 'unknown-variant');
  messages[0].model.providerID = 'other';
  assert.equal(profileOutcomes(records).profiles[0].runs[0].children[0].observed[0].comparison, 'different-model');
  partial.revert.messageID = 'absent';
  assert.equal(profileOutcomes(records).profiles[0].runs[0].children[0].unidentified, null);
  assert.throws(() => profileOutcomes([...records, records[0]]), /unique/u);
});

function comparison(options, observed) {
  const root = { ...session, metadata: { ...metadata, ...options } };
  const records = [{ session: root }, { session: child, messages: [{ ...reply, model: observed }] }];
  return profileOutcomes(records).profiles[0].runs[0].children[0].observed[0].comparison;
}

test('future assignments supply the requested model only for children without an installed choice', () => {
  const aidrianFutureModels = { [agent]: { model: 'local/alternate' } };
  const observed = { ...model, id: 'alternate', variant: 'default' };
  assert.equal(comparison({ aidrianModels: { other: { model: 'local/probe' } }, aidrianFutureModels }, observed), 'match');
  assert.equal(comparison({ aidrianFutureModels }, model), 'match');
  assert.equal(comparison({ aidrianFutureModels }, observed), 'different-model');
});

test('future-only assignments stay fixed even when the snapshot lists extra options', () => {
  const future = { aidrianModels: { other: { model: 'local/probe' } }, aidrianFutureModels: metadata.aidrianModels };
  const high = { ...model, variant: 'high' };
  assert.equal(comparison({ ...future, aidrianEfforts: { [agent]: ['low', 'high'] } }, high), 'different-variant');
  const alternate = { ...high, id: 'alternate' };
  assert.equal(comparison({ ...future, modelAlternatives: { [agent]: 'local/alternate#high' } }, alternate), 'different-model');
});

test('native assignments report the fixed model without adaptive options', () => {
  const native = { aidrianModels: {}, aidrianNativeModels: metadata.aidrianModels };
  assert.equal(comparison(native, model), 'match');
  assert.equal(comparison({ ...native, aidrianEfforts: { [agent]: ['low', 'high'] } }, { ...model, variant: 'high' }), 'different-variant');
});

test('launch plans omit default child effort; only the observed variant can remain unknown', () => {
  const ref = { ...model, variant: 'default' };
  const roles = [{ id: session.agent, ref }, { id: agent, ref }];
  const plan = launchPlan({ roles, name: 'example' }, {}, [{ ...ref, variants: [] }]);
  assert.deepEqual(plan.metadata.aidrianModels[agent], { model: 'local/probe' });
  assert.equal(comparison(plan.metadata, ref), 'match');
  assert.equal(comparison(plan.metadata, model), 'different-variant');
  assert.equal(comparison(plan.metadata, { ...model, variant: undefined }), 'unknown-variant');
});

test('effort lists apply to the assigned provider, model and role only', () => {
  const high = { ...model, variant: 'high' };
  const options = { aidrianEfforts: { [agent]: ['low', 'high'] } };
  assert.equal(comparison(options, model), 'match');
  assert.equal(comparison(options, high), 'listed-variant');
  assert.equal(comparison(options, { ...high, providerID: 'other' }), 'different-model');
  assert.equal(comparison(options, { ...high, id: 'other' }), 'different-model');
  assert.equal(comparison(options, { ...high, variant: 'medium' }), 'different-variant');
  assert.equal(comparison({ aidrianEfforts: { other: ['low', 'high'] } }, high), 'different-variant');
  for (const variants of [['medium', 'high'], ['low', 'high', 'high'], ['low', 'high', 'bogus'], 'low,high']) {
    assert.equal(comparison({ aidrianEfforts: { [agent]: variants } }, high), 'different-variant');
  }
});

test('model alternatives match exact recorded names; missing variants give no authorization evidence', () => {
  const alternate = { providerID: 'second', id: 'group/probe', variant: 'high' };
  const options = { modelAlternatives: { [agent]: 'second/group/probe#high' } };
  assert.equal(comparison(options, alternate), 'listed-alternative');
  assert.equal(comparison(options, { ...alternate, variant: 'low' }), 'different-model');
  assert.equal(comparison(options, { ...alternate, providerID: 'local' }), 'different-model');
  assert.equal(comparison(options, { ...alternate, variant: undefined }), 'unknown-variant');
  assert.equal(comparison({ modelAlternatives: { other: 'second/group/probe#high' } }, alternate), 'different-model');
  const both = { ...options, aidrianEfforts: { [agent]: ['low', 'high'] } };
  assert.equal(comparison(both, alternate), 'different-model');
  assert.equal(comparison(both, { ...model, variant: 'high' }), 'different-variant');
  const bare = { modelAlternatives: { [agent]: 'second/group/probe' } };
  assert.equal(comparison(bare, { ...alternate, variant: 'default' }), 'listed-alternative');
  assert.equal(comparison(bare, { ...alternate, variant: undefined }), 'unknown-variant');
  assert.equal(comparison(bare, alternate), 'different-model');
});

test('snapshot command emits only projected evidence', () => {
  const input = JSON.stringify([{ session: { ...session, title: 'private title' }, messages: [reply] }]);
  const result = spawnSync(process.execPath, ['scripts/opencode-profile-outcomes.mjs'], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).profiles[0].profile, 'example');
  assert.doesNotMatch(result.stdout, /private|ses_root|m1/u);
});
