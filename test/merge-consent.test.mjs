// The team's committed half of merge consent (lib/merge-consent.mjs): `github.autoMerge.unattendedGrant`, read from
// both branches as `allow` is, and the four states a surface reports it in.
//
// The case that earns the leaf is the pair of readings it must never confuse: an absent grant and a lapsed one. The
// design the key comes from rests on presence permitting and the expiry removing, so an absent, null or unreadable
// grant must remove nothing a session had, and no expiry path may turn an absent grant into a present one. The cases
// here pin each state's own sentence, because the failure the key exists to avoid lives in the sentence: a surface that
// printed `granted` without the branches, the lapse day and the machine half's unchanged scope would claim a boundary
// the harness does not establish.
//
// This file starts no child process: the leaf is a pure function of configs its caller read already, which is the whole
// point of it making no forge call of its own.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { configFromText } from '../plugins/aidrian/lib/config.mjs';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { SCHEMA } from '../plugins/aidrian/lib/config-schema.mjs';
import { CONSENT_STATES, grantUntil, mergeConsent } from '../plugins/aidrian/lib/merge-consent.mjs';
import { POLICY_PATHS } from '../plugins/aidrian/lib/project.mjs';
import { CEILING_KEYS, pathsProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';

// A branch's config as the forge's copy of it reads, with `until` set or unset.
const committed = (until, errors = []) => configFromText(JSON.stringify({ version: 1, github: { autoMerge: { ...(until === undefined ? {} : { unattendedGrant: { until } }) } } }), '.aidrian/config.json', errors);
// branchPolicies' answer for a pull request onto `base`, with each branch's `until`, as the gate spreads it.
const reads = (mainUntil, baseUntil, { base = 'feat/stack', repo = 'acme/notes' } = {}) => {
  const policyErrors = [];
  const baseErrors = [];
  const policy = committed(mainUntil, policyErrors);
  return { repo, main: 'main', base, policy, basePolicy: base === 'main' ? policy : committed(baseUntil, baseErrors), policyErrors, baseErrors: base === 'main' ? policyErrors : baseErrors };
};
// How every `unreadable` line opens, so a case names only the read that failed.
const GRANT_WAS_NOT_READ = 'github.autoMerge.unattendedGrant was not read: ';
// 2027-03-01, and the days either side of it, as this machine's clock.
const DAY = Date.parse('2027-03-01');
const before = { now: DAY - 1 };
const on = { now: DAY };

test('the committed grant has no default, and the key the ceiling registers is the one scalar the config holds', () => {
  assert.deepEqual(DEFAULTS.github.autoMerge.unattendedGrant, { until: null }, 'the key takes one field and grants nothing by default');
  assert.equal(grantUntil(DEFAULTS), null, 'an unset key is no grant');
  assert.equal(grantUntil(committed('2027-03-01')), '2027-03-01');
  assert.equal(grantUntil({}), null, 'a config with no github group');
  assert.equal(grantUntil(committed(null)), null, 'a committed null is no grant');
  assert.deepEqual([...CONSENT_STATES], ['unreadable', 'none', 'lapsed', 'granted'], 'a read that failed is decided before any value, and an absence before any lapse');
});

test('granted: both branches commit an unlapsed day, and the line names both branches, the lapse day, that it says who granted nothing, and the machine half\'s unchanged scope', () => {
  const answer = mergeConsent(reads('2027-03-01', '2027-03-01'), before);
  assert.deepEqual([answer.state, answer.until, answer.branches, answer.failedRead], ['granted', '2027-03-01', ['main', 'feat/stack'], null]);
  assert.equal(answer.why, 'github.autoMerge.unattendedGrant is committed on acme/notes main and on feat/stack, and lapses on 2027-03-01. '
    + 'Whoever granted it is read from the commit that added the line, not from here. '
    + 'The machine\'s switch is the other half, and it carries no issuer, no time, and no expiry.');
  const onMain = mergeConsent(reads('2027-03-01', undefined, { base: 'main' }), before);
  assert.deepEqual([onMain.state, onMain.branches], ['granted', ['main']], 'the base is the default branch: one branch, read once');
  assert.equal(onMain.why, 'github.autoMerge.unattendedGrant is committed on acme/notes main, and lapses on 2027-03-01. '
    + 'Whoever granted it is read from the commit that added the line, not from here. '
    + 'The machine\'s switch is the other half, and it carries no issuer, no time, and no expiry.');
  // The words the design refuses on every surface, held against the sentence that is most tempting to overclaim.
  for (const word of ['unforgeable', 'verifiable', 'verified', 'authentic', 'authenticated', 'attributable', 'proves', 'confirmed', 'forge\'s clock']) {
    for (const state of [answer, onMain]) assert.doesNotMatch(state.why, new RegExp(word, 'iu'), word);
  }
});

test('granted: the earlier until holds where the two branches differ, whichever branch names it', () => {
  for (const [mainUntil, baseUntil] of [['2027-03-01', '2027-09-09'], ['2027-09-09', '2027-03-01']]) {
    const answer = mergeConsent(reads(mainUntil, baseUntil), before);
    assert.deepEqual([answer.state, answer.until], ['granted', '2027-03-01'], `${mainUntil} and ${baseUntil}`);
    assert.match(answer.why, /lapses on 2027-03-01\./u, 'the line names the until that holds');
  }
  // The earlier day having passed is a lapse, even where the other branch's day is still ahead.
  const split = mergeConsent(reads('2027-03-01', '2027-09-09'), on);
  assert.deepEqual([split.state, split.until], ['lapsed', '2027-03-01'], 'the earlier day decides the expiry too');
});

test('none: a branch that commits no grant, and a null one, are not committed and are not a withdrawal', () => {
  for (const [name, mainUntil, baseUntil, without] of [
    ['neither branch', undefined, undefined, 'main and feat/stack'],
    ['the default branch only', '2027-03-01', undefined, 'feat/stack'],
    ['the base only', undefined, '2027-03-01', 'main'],
    ['a committed null on the base', '2027-03-01', null, 'feat/stack'],
  ]) {
    const answer = mergeConsent(reads(mainUntil, baseUntil), before);
    assert.deepEqual([answer.state, answer.until, answer.failedRead], ['none', null, null], name);
    assert.equal(answer.why, `github.autoMerge.unattendedGrant is not committed on acme/notes ${without}; that is not a withdrawal, which is the machine file's word.`, name);
    assert.doesNotMatch(answer.why, /withdraw(?!al, which is the machine)/u, name);
  }
  const alone = mergeConsent(reads(undefined, undefined, { base: 'main' }), before);
  assert.equal(alone.why, 'github.autoMerge.unattendedGrant is not committed on acme/notes main; that is not a withdrawal, which is the machine file\'s word.');
});

test('lapsed: this machine\'s clock reads the day as passed, and the line names whose clock it is', () => {
  const answer = mergeConsent(reads('2027-03-01', '2027-03-01'), on);
  assert.deepEqual([answer.state, answer.until], ['lapsed', '2027-03-01'], 'the start of the day it lapses on');
  assert.equal(answer.why, 'github.autoMerge.unattendedGrant, committed on acme/notes main and on feat/stack, sets until 2027-03-01; '
    + 'this machine\'s clock reads 2027-03-01T00:00:00.000Z, and so reads the grant as lapsed.');
  assert.match(mergeConsent(reads('2027-03-01', '2027-03-01'), { now: Date.parse('2030-01-01') }).why, /this machine's clock reads 2030-01-01T00:00:00\.000Z/u);
  assert.equal(mergeConsent(reads('2027-03-01', '2027-03-01'), before).state, 'granted', 'the millisecond before it: still granted');
  for (const word of ['expired on the forge', 'verified']) assert.doesNotMatch(answer.why, new RegExp(word, 'iu'), word);
});

test('unreadable: a config error that names the key is a read that failed, never none, and the line says which read it was', () => {
  const bad = (until) => JSON.stringify({ version: 1, github: { autoMerge: { unattendedGrant: { until } } } });
  const errorsOf = (text) => {
    const errors = [];
    configFromText(text, '.aidrian/config.json', errors);
    return errors;
  };
  const wrong = errorsOf(bad('2027-02-30'));
  assert.deepEqual(wrong, ['.aidrian/config.json: "github.autoMerge.unattendedGrant.until" must be a date as "YYYY-MM-DD", such as "2027-03-01", or null'], 'a day that is no real day');
  // The default branch's read, and the base's, each named in its own words.
  const onMain = mergeConsent({ ...reads('2027-03-01', '2027-03-01'), policyErrors: wrong }, before);
  assert.deepEqual([onMain.state, onMain.until, onMain.failedRead], ['unreadable', null, wrong[0]]);
  assert.equal(onMain.why, `github.autoMerge.unattendedGrant was not read: ${wrong[0]}.`);
  const onBase = mergeConsent({ ...reads('2027-03-01', '2027-03-01'), baseErrors: wrong }, before);
  assert.deepEqual([onBase.state, onBase.failedRead], ['unreadable', wrong[0]], 'the base branch\'s read');
  // An error of another key leaves this read intact: a reader that cannot read says which read failed, and no more.
  const elsewhere = errorsOf(JSON.stringify({ version: 1, github: { autoMerge: { allow: 'yes' } } }));
  assert.deepEqual(elsewhere, ['.aidrian/config.json: "github.autoMerge.allow" must be true or false']);
  assert.equal(mergeConsent({ ...reads('2027-03-01', '2027-03-01'), policyErrors: elsewhere }, before).state, 'granted', 'another key\'s error');
  // An unknown key under the grant names it too, so an older shape is a failed read rather than an absent grant.
  const unknown = errorsOf(JSON.stringify({ version: 1, github: { autoMerge: { unattendedGrant: { issuer: 'someone' } } } }));
  assert.deepEqual(unknown, ['.aidrian/config.json: unknown key "github.autoMerge.unattendedGrant.issuer"']);
  assert.equal(mergeConsent({ ...reads(undefined, undefined), policyErrors: unknown }, before).state, 'unreadable', 'a field the key does not take');
  // The base's errors are read only when the base is a branch of its own: branchPolicies gives one list for both there.
  assert.equal(mergeConsent({ ...reads('2027-03-01', undefined, { base: 'main' }), baseErrors: wrong }, before).state, 'granted', 'the base is the default branch');
});

test('unreadable: a branch whose whole config could not be read outranks every value, including a grant the other branch commits', () => {
  const said = '".aidrian/config.json" on acme/notes main does not parse as a config of this folder version, so no key of it was read';
  // Such a read gives the defaults with no error of its own, so every value below it reads as unset: the state must come
  // from the failure and not from what the defaults happen to say, whatever the other branch or the clock holds.
  for (const [name, input, clock] of [
    ['neither branch commits a grant', reads(undefined, undefined), before],
    ['the other branch commits one', reads(undefined, '2027-03-01'), before],
    ['both commit one', reads('2027-03-01', '2027-03-01'), before],
    ['the committed day has passed', reads('2020-01-01', '2020-01-01'), on],
  ]) {
    const answer = mergeConsent({ ...input, unread: said }, clock);
    assert.deepEqual([answer.state, answer.until, answer.failedRead], ['unreadable', null, said], name);
    assert.equal(answer.why, `${GRANT_WAS_NOT_READ}${said}.`, name);
    assert.doesNotMatch(answer.why, /not committed|lapsed/u, name);
  }
  // It outranks a config error that names the key too, since the error is about a key of a file that was read whole.
  const both = mergeConsent({ ...reads(undefined, undefined), unread: said, policyErrors: ['x: "github.autoMerge.unattendedGrant.until" must be a date'] }, before);
  assert.equal(both.failedRead, said, 'the whole file comes before one key of it');
});

test('no expiry path turns an absent grant into a present one, at any clock, and the machine half gains nothing', () => {
  for (const now of [0, DAY - 1, DAY, Date.parse('2099-01-01'), Date.now()]) {
    for (const [mainUntil, baseUntil] of [[undefined, undefined], ['2027-03-01', undefined], [undefined, '2027-03-01'], [null, null]]) {
      const answer = mergeConsent(reads(mainUntil, baseUntil), { now });
      assert.equal(answer.state, 'none', `${now} with ${mainUntil} and ${baseUntil}`);
      assert.equal(answer.until, null, 'an absent grant carries no until');
    }
  }
  // The states a surface may read as permission: exactly one, and it is the one that needs both branches.
  const states = [['granted', reads('2027-03-01', '2027-03-01')], ['none', reads(undefined, undefined)], ['lapsed', reads('2020-01-01', '2020-01-01')], ['unreadable', { ...reads(undefined, undefined), policyErrors: ['x: "github.autoMerge.unattendedGrant.until" must be a date'] }]];
  for (const [state, input] of states) assert.equal(mergeConsent(input, before).state, state, state);
  assert.deepEqual(states.map(([state]) => state).filter((state) => state === 'granted'), ['granted'], 'one state and no other says a grant is in force');
});

// A comment beside the ceiling entry said `until` is the only field the key takes. A second field added later would
// fall outside the ceiling key with nothing failing: the schema change would be reviewed, and the reviewer would have to
// remember. This is that rule as a script, so the comment stops being the only thing holding it.
test('every field the schema takes under the grant is registered as a ceiling key, each as a scalar', () => {
  const prefix = 'github.autoMerge.unattendedGrant.';
  const fields = Object.keys(SCHEMA.github.autoMerge.unattendedGrant);
  const registered = CEILING_KEYS.filter(([key]) => key.startsWith(prefix));
  assert.ok(fields.length > 0, 'the key takes at least one field, or there is nothing to hold');
  assert.deepEqual(registered.map(([key]) => key.slice(prefix.length)).sort(), [...fields].sort(),
    'a field that joins the key without joining the ceiling escapes it, and a head could then change it and merge itself');
  // Each is registered as the scalar it is, never as the object around it: the ceiling compares by JSON.stringify,
  // which reads two objects with the same fields in another key order as changed, and would wait for the Human with
  // nothing changed.
  assert.deepEqual(CEILING_KEYS.filter(([key]) => key === 'github.autoMerge.unattendedGrant').map(([key]) => key), [], 'the object itself is not registered');
  for (const [key, read] of registered) {
    const value = read(committed('2027-03-01'));
    assert.ok(value === null || typeof value !== 'object', `${key} reads a scalar, not an object`);
  }
});

// The leaf costs no forge call at any site that resolves consent, and it reads nothing the write path writes. Both are
// properties of what it may load at all, so the module's own source is what settles them: a pure function of the configs
// its caller read already cannot call a forge, and a leaf that imports no guard receipt cannot read one
// (lib/guard-receipt.mjs keeps the write path and the read path disjoint). The gate's side of the same claim is in
// test/pr-auto-merge.test.mjs, where the forge calls of a whole verdict are asserted as an exact list.
test('the read leaf imports nothing: no forge call at any consent site, and no receipt read', () => {
  const source = readFileSync(new URL('../plugins/aidrian/lib/merge-consent.mjs', import.meta.url), 'utf8');
  assert.deepEqual(source.match(/^\s*(?:import|export\s+\*|const\s+\w+\s*=\s*require)\b.*$/gmu), null, 'the leaf loads no module, so it reaches no forge, no store and no receipt');
});

// The lift-off half of the same design, as its own degradation test: with `github.autoMerge.includePolicyFiles` off,
// `.aidrian/config.json` never reaches the merge route at all, because the paths check refuses it as a policy file and
// `includeGuardedPaths` does not lift that refusal. The ceiling key covers the half where the lift is on; this covers
// the half where it is off. A relaxation of either breaks a test rather than quietly reducing the grant to nothing.
test('POLICY_PATHS still refuses .aidrian/config.json under includeGuardedPaths alone, which is what holds the grant with the lift off', () => {
  assert.ok(POLICY_PATHS.test('.aidrian/config.json'), 'the file the grant is committed in is a policy file');
  const changed = { files: [{ path: '.aidrian/config.json', changeType: 'MODIFIED' }], changedFiles: 1 };
  assert.equal(pathsProblem(changed, '', { includeGuardedPaths: true }),
    'it changes ".aidrian/config.json", a policy file of aidrian, which includeGuardedPaths never lets through');
  assert.equal(pathsProblem(changed, '', { includeGuardedPaths: true, includePolicyFiles: true }), null, 'only both keys together let it through, where the ceiling key holds it instead');
});
