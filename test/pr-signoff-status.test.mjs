import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { gateVerdict } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { runSignoffStatus } from '../plugins/aidrian/lib/pr-signoff-status.mjs';
import { commands } from '../plugins/aidrian/lib/pr.mjs';
import { openProject } from '../plugins/aidrian/lib/project.mjs';
import { runSignoff } from '../plugins/aidrian/lib/review-gate.mjs';
import { recordHumanSignoff, signoffFile } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { check as signoffRule, UNATTENDED_REASON } from '../plugins/aidrian/lib/rules/review-signoff.mjs';
import { CHECKS, cliForge, configOf, forged, HEAD, OLD, PAYMENTS, repo, trailOf } from './merge-trust-fixture.mjs';

const identity = { host: 'github.com', repo: 'acme/notes', pr: 7, head: HEAD, base: 'main' };
const argv = ['7', '--head', HEAD, '--json'];
const clear = { ...identity, signoffs: 'clear' };
const pending = { ...identity, signoffs: 'pending', flow: 'payments', unsigned: ['payments'], signoffClass: 'product' };

function requested(view, fields) {
  if (!view) return view;
  const names = fields.split(',');
  return Object.fromEntries(Object.entries(view).filter(([name]) => names.includes(name)));
}

// SHORTCUT: direct calls prove provenance, not CLI dispatch. A short head stops before the forge;
// proving dispatch would need a separate process through the command entry point.
function check(r, forge, code, { args = argv, held = () => null } = {}) {
  const lines = [];
  let reads = 0;
  const change = (ref, fields, options) => {
    reads++;
    return requested(forge.change(ref, fields, options), fields);
  };
  const exit = runSignoffStatus(args, r.project, { forge: { ...forge, change }, held, out: { log: (line) => lines.push(line) } });
  assert.equal(lines.length, 1);
  assert.equal(exit, code, lines[0]);
  if (code !== 3) assert.equal(reads, 2, 'both identity reads completed');
  if (args[2].length < HEAD.length) assert.equal(reads, 0);
  const answer = JSON.parse(lines[0]);
  assert.ok(!('effective' in answer || 'route' in answer));
  if (code === 3) assert.equal(answer.signoffs, 'unverified');
  return answer;
}

test('signoff-status as a literal unattended command is a read, not a sign-off', () => {
  const context = { input: { session_id: 's1' }, unattendedMark: () => ({ root: process.cwd() }), drives: () => false };
  assert.equal(signoffRule(`aidrian pr signoff-status 7 --head ${HEAD} --json`, context), null);
  assert.equal(signoffRule(`aidrian pr signoff 7 --flow payments --head ${HEAD}`, context), UNATTENDED_REASON);
});

test('signoff-status reads the store on a manual host and with both switches off, never the record as approval', (t) => {
  assert.match(commands.pr.usage, /signoff-status PR --head SHA --json/u);
  const r = repo(t);
  r.record(forged(['payments']));
  const { forge } = cliForge(r.text);
  const manual = { name: 'manual', capabilities: { mergeGuard: false } };
  assert.equal(gateVerdict(['7', '--check'], r.project, { forge, runHost: manual, unattended: () => false }).result.reason, 'host');
  assert.deepEqual(check(r, forge, 1), pending);
  const off = cliForge(JSON.stringify(configOf({ github: { ...CHECKS, autoMerge: { allow: false } } }))).forge;
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'off' } }));
  recordHumanSignoff({ ...identity, flow: 'payments', head: OLD, by: 'reviewer' });
  assert.deepEqual(check(r, off, 1), pending);
  recordHumanSignoff({ ...identity, flow: 'payments', by: 'reviewer' });
  const file = signoffFile(identity.repo, 7);
  const before = readFileSync(file, 'utf8');
  assert.deepEqual(check(r, off, 0), clear);
  assert.deepEqual(check(r, forge, 0, { held: () => ({ root: r.dir }) }), clear);
  assert.equal(readFileSync(file, 'utf8'), before);
  for (const text of ['{', JSON.stringify({ ...JSON.parse(before), flows: { payments: { head: HEAD } } })]) {
    writeFileSync(file, text);
    check(r, forge, 3);
  }
});

// R1-4: `signoff-status` is a read, and it reads the session's hold through the same helper the merge gate used to
// share. Once an unprovable session id held as an unreadable mark for the gate, this command answered `unverified` for
// every caller in a plain shell, where it had answered `clear` or `pending`, because `heldElsewhere` rejects a hold that
// names no checkout before the store is read. The helper above supplies its own hold reader, which hid that, so this
// case takes the command's own default instead.
test('signoff-status keeps its answer for a caller with no session id, reading the hold its own default reads', (t) => {
  // process-proof: the command's own hold reader is asked over a real checkout and sign-off store, which is the pair the regression needed: a stubbed hold reader is exactly what hid it.
  const r = repo(t);
  r.record(forged(['payments']));
  const { forge } = cliForge(r.text);
  const own = (expected) => {
    const lines = [];
    const exit = runSignoffStatus(argv, r.project, { forge, out: { log: (line) => lines.push(line) } });
    assert.equal(lines.length, 1);
    const answer = JSON.parse(lines[0]);
    assert.notEqual(answer.why, 'cannot confirm the pull request in this checkout and session', `the hold rejected a pull request of this checkout: ${lines[0]}`);
    assert.deepEqual([exit, answer], expected, lines[0]);
    return answer;
  };
  // The suite unsets every host variable, so the command's default hold reader is asked for a session it cannot name.
  own([1, pending]);
  recordHumanSignoff({ ...identity, flow: 'payments', by: 'reviewer' });
  own([0, clear]);
});

test('signoff-status never counts legacy or other-host approvals for identical owner, number and SHA', (t) => {
  const r = repo(t);
  const { forge } = cliForge(r.text);
  const entry = { repo: identity.repo, pr: 7, head: HEAD, flow: 'payments', by: 'reviewer' };
  r.record(forged(['payments', 'shipping']));
  recordHumanSignoff({ ...entry, head: OLD });
  recordHumanSignoff({ ...entry, head: OLD, flow: 'shipping', host: 'other.example' });
  assert.deepEqual(check(r, forge, 1), { ...pending, unsigned: ['payments', 'shipping'] },
    'neither a legacy nor a foreign approval on an older head makes the current request ambiguous');
  r.record(forged(['payments']));
  recordHumanSignoff(entry);
  check(r, forge, 3);
  const file = signoffFile(identity.repo, 7);
  const legacy = JSON.parse(readFileSync(file, 'utf8'));
  legacy.flows.payments.head = HEAD.toUpperCase();
  writeFileSync(file, JSON.stringify(legacy));
  assert.match(check(r, forge, 3).why, /unknown or different forge host/u);
  legacy.flows.payments.host = identity.host;
  writeFileSync(file, JSON.stringify(legacy));
  assert.deepEqual(check(r, forge, 0), clear, 'a matching forge host and uppercase full SHA identify the same approval');
  recordHumanSignoff({ ...entry, host: 'github.com' });
  assert.deepEqual(check(r, forge, 0), clear);
  r.git('remote', 'set-url', 'origin', 'git@other.example:acme/notes.git');
  const other = { ...forge, change: () => ({ ...forge.change(), url: 'https://other.example/acme/notes/pull/7' }) };
  assert.match(check(r, other, 3).why, /different forge host/u);
  recordHumanSignoff({ ...entry, host: 'other.example' });
  assert.deepEqual(check(r, other, 0), { ...clear, host: 'other.example' });
});

test('signoff-status discards pending and clear results when the final forge read moves, retargets or fails', (t) => {
  const r = repo(t);
  const { forge } = cliForge(r.text);
  for (const required of [['payments'], []]) {
    r.record(forged(required));
    for (const change of [{ headRefOid: OLD }, { baseRefName: 'release' }, { number: 8 },
      { url: 'https://other.example/acme/notes/pull/7' }, { baseRefOid: OLD }, null]) {
      let reads = 0;
      const moving = { ...forge, change: () => (++reads === 1 ? forge.change() : change && { ...forge.change(), ...change }) };
      assert.match(check(r, moving, 3).why, /changed or became unavailable/u);
      assert.equal(reads, 2);
    }
  }
});

test('signoff-status rejects uncertain identity, moved heads, incomplete records, policies and paths', (t) => {
  const r = repo(t);
  const { forge } = cliForge(r.text);
  const view = (over) => ({ ...forge, change: () => ({ ...forge.change(), ...over }) });
  check(r, forge, 3);
  r.record((state) => { state.signoffable = { head: OLD, flows: [] }; });
  check(r, forge, 3);
  r.record((state) => { state.signoffable = { head: HEAD, flows: [null] }; });
  check(r, forge, 3);
  r.record(forged([]));
  assert.deepEqual(check(r, forge, 0), clear);
  check(r, forge, 3, { args: ['7', '--head', HEAD.slice(0, 7), '--json'] });
  check(r, forge, 3, { held: () => ({ root: r.dir, project: 'unknown-run' }) });
  for (const over of [
    { number: 8 }, { headRefOid: OLD }, { url: 'https://github.com/acme/other/pull/7' },
    { url: 'https://other.example/acme/notes/pull/7' }, { url: 'https://github.com/acme/notes/pull/8' },
    { changedFiles: 2 }, { files: [{ path: 'src/app.js' }] }, { files: [{ path: '../outside', changeType: 'ADDED' }] },
  ]) check(r, view(over), 3);
  for (const text of ['{', '{"version":42}', '{"version":1,"review":{"flows":false}}']) check(r, cliForge(text).forge, 3);
  check(r, { ...forge, contents: () => { throw new Error('unavailable'); } }, 3);
  const missing = () => { throw new Error('HTTP 404'); };
  check(r, { ...forge, contents: missing }, 3);
  check(r, { ...forge, contents: (name, file, ref) => forge.contents(name, file === '.aidrian.json' ? '.aidrian/config.json' : file, ref) }, 3);
  const dir = path.join(r.dir, 'nested');
  mkdirSync(dir);
  const nested = { ...r, project: openProject(dir) };
  const scoped = { ...forge, contents: (name, file, ref) => forge.contents(name, file.replace(/^nested\//u, ''), ref) };
  assert.match(check(nested, scoped, 3).why, /out-of-project/u);
});

test('signoff-status includes the base policy and both sides of a rename, rejecting an incomplete or moving comparison', (t) => {
  // process-proof: the rename must resolve against the pinned checkout and its own review record.
  const r = repo(t);
  r.record(forged([]));
  const { forge } = cliForge(r.text);
  const base = cliForge(JSON.stringify(configOf({ review: { flows: { payments: PAYMENTS } } }))).forge;
  const change = () => ({ ...forge.change(), baseRefName: 'release', files: [{ path: 'src/new.js', changeType: 'RENAMED' }] });
  const renamed = {
    ...forge, change,
    contents: (repoName, file, ref) => (ref === 'refs/heads/release' ? base : forge).contents(repoName, file, ref),
    compareFiles: () => [{ filename: 'src/new.js', status: 'renamed', previous_filename: 'src/pay/old.js' }],
    pull: () => ({ head: { sha: HEAD }, base: { ref: 'release', sha: change().baseRefOid } }),
  };
  assert.deepEqual(check(r, renamed, 1), { ...pending, base: 'release' });
  check(r, { ...renamed, compareFiles: () => [{ filename: 'src/new.js', status: 'renamed' }] }, 3);
  check(r, { ...renamed, pull: () => ({ ...renamed.pull(), head: { sha: OLD } }) }, 3);
});

// Keep custom seeds after the default copies: repo retains only the last pristine configuration.
test('signoff-status treats a security reviewer required only on the target branch as a security decision', (t) => {
  // process-proof: compare the checkout's committed product policy with the target's security requirement.
  const r = repo(t, configOf({ review: { flows: { payments: PAYMENTS } } }));
  r.record(forged([]));
  const { forge } = cliForge(r.text, { files: ['src/pay/charge.js'] });
  assert.deepEqual(check(r, forge, 1), pending);
  const payments = { ...PAYMENTS, require: ['agent:security-engineer'] };
  const target = cliForge(JSON.stringify(configOf({ review: { flows: { payments } } }))).forge;
  const release = {
    ...forge,
    change: () => ({ ...forge.change(), baseRefName: 'release' }),
    contents: (name, file, ref) => (ref === 'refs/heads/release' ? target : forge).contents(name, file, ref),
  };
  assert.deepEqual(check(r, release, 1), { ...pending, base: 'release', signoffClass: 'security' });
});

test('signoff-status provenance comes only from the forge URL for the signed pull request and full head', async (t) => {
  // process-proof: the typed head must resolve to a local commit in the repository whose approval is stored.
  const r = repo(t, configOf({ review: { record: 'local', flows: { payments: PAYMENTS } } }));
  // process-proof: sign-off reads the named base policy from the remote-tracking ref.
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  t.mock.method(console, 'log', () => {});
  const { config } = loadConfig(r.project);
  const sign = async (over, last = false, flows = ['payments']) => {
    r.record((state) => {
      state.signoffable = { head: r.commit, flows };
      state.outcome = { status: 'human_required', head: r.commit, at: 'x' };
    });
    const trail = trailOf(r.text, { head: r.commit, ...over });
    const view = { url: trail.url, headRefOid: trail.head, baseRefName: 'main' };
    const forge = { change: (_, fields) => requested(view, fields), reviewTrail: () => trail };
    const flags = last ? ['--last'] : ['--flow', 'payments', '--head', r.commit];
    assert.equal(await runSignoff(['7', '--repo', identity.repo, ...flags], r.project, config, { forge, session: null }), 0);
    return JSON.parse(readFileSync(signoffFile(identity.repo, 7), 'utf8')).flows.payments.host;
  };
  assert.equal(await sign({}), 'github.com');
  assert.equal(await sign({ head: OLD }), undefined);
  const alternate = { name: 'main', pointer: JSON.stringify({ dir: 'alternate' }), config: null };
  const branches = { default: alternate, base: alternate };
  assert.equal(await sign({ branches }), 'github.com', 'an alternate policy folder does not hide the matching forge URL');
  assert.equal(await sign({ branches, head: OLD }), undefined, 'a stale trail still binds no host');
  await assert.rejects(sign({ branches, files: [{ path: 'src/pay/charge.js', changeType: 'MODIFIED' }] }, false, []),
    /flow payments takes no Human sign-off/u, 'the URL alone cannot make a flow eligible');
  assert.equal(await sign({ url: 'https://github.com/acme/other/pull/7' }), undefined);
  assert.equal(await sign({ url: 'https://github.com/acme/notes/pull/8' }, true), undefined);
  assert.equal(await sign({}, true), 'github.com');
});
