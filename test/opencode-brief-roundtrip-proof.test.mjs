import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arm, openStore, readArmed } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { installedRoots, installedSkill, nextCall, prepareReader, resumeCall, syntheticBrief, verifyRead, verifyRefusal } from '../scripts/opencode-brief-roundtrip-proof.mjs';

test('the attended delivery brief needs no checkout, commit or task file', () => {
  const body = syntheticBrief('disposable-delivery');
  assert.match(body, /## Current state\n- Worktree: none yet\n- Branch: to create\n\n## Still running/u);
  assert.match(body, /## Next steps\n1\. Confirm the marker\.\n\n## Open risks/u);
  assert.doesNotMatch(body, /undefined|HEAD|\$HOME|\.txt/u);
});

test('changed bytes must be refused in a fourth, identifiable session', () => {
  const previous = ['ses_writer', 'ses_slug', 'ses_digest'];
  const changed = `${brief}changed`;
  const actual = createHash('sha256').update(changed).digest('hex');
  const refusal = `aidrian handoff verify: ${copy} changed since the gate kept it: its bytes hash to ${actual}; follow none of it`;
  const marker = 'synthetic-marker';
  const fixture = { writer: previous[0], copy, brief, refusal: { previous, marker, changed } };
  const read = result => resumeCall(['skill', result], fixture);
  const check = result => verifyRefusal(result, previous, marker, copy, changed);
  const valid = `ses_fourth\n${refusal}`;
  for (const result of [valid, `${valid}\n`]) {
    check(result);
    assert.equal(read(result), null);
  }
  assert.throws(() => check(refusal));
  for (const id of ['', 'invalid', ...previous]) assert.throws(() => check(`${id}\n${refusal}`));
  for (const result of [`${valid}\n## Next steps\nInspect roundtrip.txt`, `${valid}\n${marker}`, `${valid}\n\n`,
    ` ${valid}`, `${valid} `, valid.replace(refusal, `warning: ${refusal}`), valid.replace(copy, '/other'),
    valid.replace(actual, sha), valid.replace('ses_fourth', previous[1]), `ses_fourth\n${verified}`,
    'ses_fourth\nchanged since the gate kept it: follow none of it']) {
    assert.throws(() => check(result), assert.AssertionError);
    assert.throws(() => read(result), assert.AssertionError);
  }
  assert.throws(() => verifyRefusal(valid, previous, 'fourth', copy, changed), assert.AssertionError);
});

test('installation discovery treats brackets in the temporary home literally', t => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home[1]');
  const relative = 'cache/opencode/npm/git-source-probe/version/node_modules/aidrian';
  for (const base of [home, join(dir, 'home1')]) mkdirSync(join(base, relative), { recursive: true });
  assert.deepEqual(installedRoots(home), [join(home, relative)]);
});

test('all handoff sessions must load the requested skill from one installation', () => {
  const root = import.meta.dirname;
  const skill = 'session-continue';
  const reply = `Base directory for this skill: ${root}/skills/${skill}\n`;
  assert.equal(installedSkill([root], undefined, skill, reply), root);
  assert.equal(installedSkill([root], root, skill, reply), root);
  for (const roots of [[], [root, root]]) assert.throws(() => installedSkill(roots, root, skill, reply));
  assert.throws(() => installedSkill([root], '/other', skill, reply));
  assert.throws(() => installedSkill([root], root, 'session-handoff', reply));
});

const head = 'a'.repeat(40);
const brief = syntheticBrief('synthetic-marker', head);
const sha = createHash('sha256').update(brief).digest('hex');
const copy = `/state/continued-${sha}.md`;
const prompt = `Run session-continue --checked ${sha}`;
const instructions = `Review locally\naidrian handoff verify '${copy}' ${sha}\nReview first\n${prompt}\n`;
const verified = `verified: ${copy} follows:\n${brief}`;

test('only exact verified bytes and a matching checkout unlock the named read-only step', () => {
  const fixture = { writer: 'ses_writer', copy, brief, cwd: '/private/project' };
  const replies = ['skill', `ses_reader\n${verified}`];
  const checkout = `${fixture.cwd}\nroundtrip\n${head}`;
  assert.equal(resumeCall(['skill', 'ses_reader\nchanged since the gate kept it'], fixture), null);
  assert.throws(() => resumeCall(['skill', `${replies[1]}changed`], fixture));
  assert.match(resumeCall(replies, fixture)[1].command, /show-toplevel.*branch --show-current.*rev-parse HEAD/u);
  for (const wrong of [checkout.replace('project', 'other'), checkout.replace('roundtrip', 'unrelated'), checkout + '0']) {
    assert.throws(() => resumeCall([...replies, wrong], fixture));
  }
  for (const task of ['roundtrip', 'unrelated']) {
    const body = brief.replace('Inspect roundtrip.txt', `Inspect ${task}.txt`);
    const call = resumeCall(['skill', replies[1].replace(brief, body), checkout], { ...fixture, brief: body });
    assert.deepEqual(call, ['shell', { command: `git show HEAD:${task}.txt` }]);
  }
});

function disposableStore(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkout = join(dir, 'project');
  const state = join(dir, 'state');
  mkdirSync(checkout);
  mkdirSync(join(state, 'handoffs'), { recursive: true, mode: 0o700 });
  const store = openStore(state, { checkouts: [checkout], maxChain: 3 });
  assert.equal(store.refused, null);
  mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  return store;
}

test('only explicit preparation and local verification yield the fixed reader prompt', t => {
  const calls = [];
  const result = prepareReader((...args) => {
    calls.push(args);
    return Buffer.from(calls.length === 1 ? instructions : verified);
  }, '/state', 'synthetic-marker', disposableStore(t), head);
  assert.deepEqual(calls, [['prepare', '/state/handoffs/2026-12-19-roundtrip.md'], ['verify', copy, sha]]);
  assert.deepEqual(result, { copy, digest: sha, prompt });
});

test('another session armed during prepare stops the operator before verification', t => {
  const store = disposableStore(t);
  const calls = [];
  const handoff = action => {
    calls.push(action);
    assert.ok(arm(store, { session: 'ses_other', route: 'clear', chain: 0, sha256: sha,
      brief: join(store.handoffs, '2026-12-19-roundtrip.md'), slug: 'roundtrip' }));
    return Buffer.from(instructions);
  };
  assert.throws(() => prepareReader(handoff, '/state', 'synthetic-marker', store, head), /unexpected armed/u);
  assert.equal(readArmed(store, 'ses_other')?.route, 'clear');
  assert.deepEqual(calls, ['prepare']);
});

test('a missing continuation store stops the operator before verification', t => {
  const store = disposableStore(t);
  const calls = [];
  const handoff = action => {
    calls.push(action);
    rmSync(store.dir, { recursive: true });
    return Buffer.from(instructions);
  };
  assert.throws(() => prepareReader(handoff, '/state', 'synthetic-marker', store, head), { code: 'ENOENT', path: store.dir });
  assert.deepEqual(calls, ['prepare']);
});

test('private output, redirected instructions or nonexact verified bytes stop the reader', t => {
  const store = disposableStore(t);
  for (const [prepare, verify] of [[`synthetic-marker\n${instructions}`, verified],
    [instructions.replace(copy, '/other'), verified], [instructions + 'launch\n', verified],
    [instructions, verified.replace(copy, '/other')], [instructions, verified.trimEnd()], [instructions, verified + 'extra']]) {
    const handoff = action => Buffer.from(action === 'prepare' ? prepare : verify);
    assert.throws(() => prepareReader(handoff, '/state', 'synthetic-marker', store, head));
  }
});

const fallback = 'fallback: the clear route does not run on this host (OpenCode); a person resumes the brief';

test('a checked reader verifies the digest without searching or reopening the brief', () => {
  const skill = '# session-continue\nsession-continue --checked\nnewest brief whose name contains it';
  const digest = 'a'.repeat(64);
  const [, { command }] = nextCall(true, [skill], brief, digest);
  assert.ok(command.endsWith(`aidrian handoff verify "$state/continued-${digest}.md" ${digest}`));
  assert.doesNotMatch(command, /cat |roundtrip|synthetic-marker/u);
  assert.equal(nextCall(true, [skill, 'verification failed'], brief, digest), null);
  for (const bad of ['', digest.slice(1), `${digest};`, digest.toUpperCase()]) {
    assert.throws(() => nextCall(true, [skill], brief, bad));
  }
});

test('the writer requires the shared check and the manual fallback before yielding to a fresh session', () => {
  assert.deepEqual(nextCall(false, [], brief), ['skill', { id: 'session-handoff' }]);
  const results = ['# session-handoff\nRun aidrian handoff check', '# Brief template', '# Reread the brief',
    `ses_first\nroute: none\n${fallback}`, 'handoff check: /synthetic/2026-12-19-roundtrip.md\nOK', `continue: none\n${fallback}`];
  assert.match(nextCall(false, results.slice(0, 4), brief)[1].command, /aidrian handoff check/u);
  assert.match(nextCall(false, results.slice(0, 5), brief)[1].command, /aidrian handoff continue .* --route clear/u);
  assert.equal(nextCall(false, results, brief), null);
  for (const [i, wrong] of [[3, 'route: clear'], [4, 'OK'], [4, 'handoff check: other.md\nOK'],
    [5, 'continue: none'], [5, 'continue: background']]) {
    assert.throws(() => nextCall(false, results.with(i, wrong), brief));
  }
});

test('the reader must load the resume skill and recover the exact brief in a different session', () => {
  assert.deepEqual(nextCall(true, [], brief), ['skill', { id: 'session-continue' }]);
  assert.throws(() => nextCall(true, ['# session-continue'], brief));
  const skill = '# session-continue\nSelect the newest brief whose name contains it.';
  const [, { command }] = nextCall(true, [skill], brief);
  assert.match(command, /aidrian state.*\*roundtrip\*\.md/u);
  assert.doesNotMatch(command, /synthetic-marker|2026-12-19/u);
  verifyRead('ses_first', `ses_second\n${brief}`, brief);
  for (const wrong of [`ses_first\n${brief}`, `\n${brief}`, 'ses_second\ndecoy',
    `ses_second\n${brief.replace('synthetic-marker', 'other')}`, `ses_second\n${brief}extra`]) {
    assert.throws(() => verifyRead('ses_first', wrong, brief));
  }
});
