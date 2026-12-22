import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { gateVerdict } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { runSignoffStatus } from '../plugins/aidrian/lib/pr-signoff-status.mjs';
import { commands } from '../plugins/aidrian/lib/pr.mjs';
import { openProject } from '../plugins/aidrian/lib/project.mjs';
import { recordHumanSignoff, signoffFile } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { check as signoffRule, UNATTENDED_REASON } from '../plugins/aidrian/lib/rules/review-signoff.mjs';
import { CHECKS, cliForge, configOf, forged, HEAD, OLD, PAYMENTS, repo } from './merge-trust-fixture.mjs';

const identity = { repo: 'acme/notes', pr: 7, head: HEAD, base: 'main' };
const argv = ['7', '--head', HEAD, '--json'];
const clear = { ...identity, signoffs: 'clear' };
const pending = { ...identity, signoffs: 'pending', flow: 'payments', unsigned: ['payments'], signoffClass: 'product' };

function check(r, forge, code, { args = argv, held = () => null } = {}) {
  const lines = [];
  const exit = runSignoffStatus(args, r.project, { forge, held, out: { log: (line) => lines.push(line) } });
  assert.equal(lines.length, 1);
  assert.equal(exit, code, lines[0]);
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

test('signoff-status treats a security reviewer required only on the target branch as a security decision', (t) => {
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

test('signoff-status includes the base policy and both sides of a rename, rejecting an incomplete or moving comparison', (t) => {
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
