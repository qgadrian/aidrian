import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-profile-proof.mjs';

const frozen = 'localprobe/alternate';
const metadata = { coordinatorProfile: 'fixture', aidrianModels: { 'aidrian-explorer': { model: frozen } } };
const base = { tool: 'subagent', agent: 'aidrian-coordinator', storedAgent: 'aidrian-coordinator',
  sessionID: 'ses_root', metadata, target: 'aidrian-explorer' };
const read = { tool: 'read', agent: 'aidrian-explorer', sessionID: 'ses_child', parentID: 'ses_root',
  model: { providerID: 'localprobe', id: 'alternate', variant: 'default' } };
const resume = { ...base, resume: 'ses_child', resumeAfter: 'ses_child' };
const requests = Array(4).fill({ model: 'alternate', explorer: true });
const adaptive = { ...metadata, aidrianModels: { 'aidrian-explorer': { model: frozen, effort: 'medium' } },
  aidrianEfforts: { 'aidrian-explorer': ['medium', 'high'] } };

test('native proof requires inspected consent, the original child and zero requests on refusal', () => {
  const target = 'fixture-specialist';
  const inspection = { inspected: target, fingerprint: 'a'.repeat(64) };
  const snapshot = fingerprint => ({ ...metadata, aidrianNativeModels: { [target]: { model: frozen, fingerprint } } });
  const root = { ...base, target, metadata: snapshot(inspection.fingerprint) };
  const child = { ...read, agent: target };
  const events = [inspection, { ...root, after: frozen }, child, { ...root, resume: read.sessionID, resumeAfter: read.sessionID }, child];
  verify('native', events, requests);
  assert.throws(() => verify('native', events.slice(1), requests), assert.AssertionError);
  assert.throws(() => verify('native', [...events.slice(0, -1), read], requests), assert.AssertionError);
  const denied = { ...base, target, rejected: 'Outside profile: missing role fixture-specialist' };
  verify('unselected', [inspection, denied], []);
  verify('stale', [inspection, { ...denied, metadata: snapshot('0'.repeat(64)) }], []);
  assert.throws(() => verify('stale', [inspection, denied], []), assert.AssertionError);
  assert.throws(() => verify('unselected', [inspection, denied], requests), assert.AssertionError);
});

test('frozen profile reaches the same child and leaves the resume untouched', () => {
  const first = { ...base, after: frozen };
  const events = [first, read, resume, read];
  verify('default', events, requests);
  verify('matching', [{ ...first, before: frozen }, read, resume, read], requests);
  assert.throws(() => verify('matching', events, requests), assert.AssertionError);
  assert.throws(() => verify('default', events, requests.slice(1)), assert.AssertionError);
  assert.throws(() => verify('default', [first, read, { ...resume, after: frozen }, read], requests), assert.AssertionError);
  assert.throws(() => verify('default', [first, read, resume, { ...read, sessionID: 'ses_other' }], requests), assert.AssertionError);
});

test('an ordinary root routes from its record without a coordinator pair or authorization', () => {
  const routing = { aidrianRouting: { profile: 'fixture', models: { 'aidrian-explorer': { model: frozen } } } };
  const root = { ...base, agent: 'build', storedAgent: null, metadata: routing };
  const follow = { ...root, resume: read.sessionID, resumeAfter: read.sessionID };
  verify('routed', [{ ...root, after: frozen }, read, follow, read], requests);
  // The child left on the root's own model is the regression a reverted routing branch produces.
  const probe = { ...read, model: { ...read.model, id: 'probe' } };
  assert.throws(() => verify('routed', [root, probe, follow, probe], requests), assert.AssertionError);
  assert.throws(() => verify('routed', [{ ...base, after: frozen, metadata: routing }, read, resume, read], requests), assert.AssertionError);
  assert.throws(() => verify('routed', [{ ...root, after: frozen, metadata }, read, follow, read], requests), assert.AssertionError);
});

test('deferred dispatch requires the future assignment and preserves the child model on resume', () => {
  const snapshot = { coordinatorProfile: 'fixture', aidrianModels: { 'aidrian-code-reviewer': { model: 'localprobe/probe' } },
    aidrianFutureModels: metadata.aidrianModels };
  const events = [{ ...base, metadata: snapshot, after: frozen }, read, { ...resume, metadata: snapshot }, read];
  verify('deferred', events, requests);
  assert.throws(() => verify('default', events, requests), assert.AssertionError);
  assert.throws(() => verify('deferred', [...events.slice(0, 3), { ...read, model: { ...read.model, id: 'probe' } }], requests), assert.AssertionError);
});

test('a rejected model or effort cannot reach the child provider', () => {
  const denied = { ...base, before: 'localprobe/second', rejected: 'Model differs from the confirmed profile.' };
  verify('mismatch', [denied], []);
  verify('forbidden', [{ ...denied, metadata: adaptive, before: `${frozen}#low` }], []);
  assert.throws(() => verify('mismatch', [denied], [{ model: 'second', explorer: true }]), assert.AssertionError);
  assert.throws(() => verify('mismatch', [denied, { unexpectedRequest: true }], []), assert.AssertionError);
  assert.throws(() => verify('mismatch', [{ ...denied, rejected: 'unrelated error' }], []), assert.AssertionError);
});

test('allowed effort survives native dispatch and resume', () => {
  const model = `${frozen}#high`;
  const first = { ...base, metadata: adaptive, before: model, after: model };
  const child = { ...read, model: { ...read.model, variant: 'high' } };
  const follow = { ...resume, metadata: adaptive };
  verify('allowed', [first, child, follow, child], requests);
  assert.throws(() => verify('allowed', [first, child, follow, read], requests), assert.AssertionError);
});
