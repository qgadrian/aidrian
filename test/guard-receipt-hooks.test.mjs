// The firing half of the guard receipt: the two guard hooks a merge passes through refresh the record when they judged
// a call, and nothing else about it changes. The write carries the setup's identifier and the time, and the hook never
// fails for it: a receipt that cannot be written leaves the call exactly as it would be without one.
//
// The guard writes and never reads. A guard that read a receipt to decide whether to enforce would be an off switch
// for itself, so nothing here gives either hook a record to find.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { GUARD_CLAIM_VAR, GUARD_SETUP_VAR, INSTALL_BASE, MERGE_GUARD_SCRIPTS, readGuardReceipt, receiptFolder } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { hookCall } from './hook-call.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const WITHOUT_POSIX = process.platform === 'win32' && `${SKIP_REQUIRES}POSIX file modes and links`;
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-receipt-hooks-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const WORK = path.join(ROOT, 'work');
mkdirSync(WORK, { recursive: true });
const BASH = path.join(INSTALL_BASE, 'scripts/hook-bash.mjs');
const GITHUB = path.join(INSTALL_BASE, 'scripts/hook-mcp-github.mjs');
const SETUP = 'c'.repeat(32);
const digestOf = (name) => createHash('sha256').update(readFileSync(path.join(INSTALL_BASE, 'scripts', name))).digest('hex');
const CLAIM = JSON.stringify({ host: '2.6.6', scripts: Object.fromEntries(MERGE_GUARD_SCRIPTS.map((name) => [name, digestOf(name)])) });

// An environment as a bridge runs a guard with: its own state root, this setup's identifier, and this setup's claim.
function guardEnv(name, { setup = SETUP, claim = CLAIM } = {}) {
  const env = { PATH: process.env.PATH, HOME: ROOT, XDG_STATE_HOME: path.join(ROOT, `state-${name}`) };
  if (setup !== null) env[GUARD_SETUP_VAR] = setup;
  if (claim !== null) env[GUARD_CLAIM_VAR] = claim;
  return env;
}

const bashCall = (fields = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'ses_root', cwd: WORK,
  tool_name: 'Bash', tool_input: { command: 'git status --short' }, ...fields });
const githubCall = (fields = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'ses_root', cwd: WORK,
  tool_name: 'mcp__github__merge_pull_request', tool_input: { owner: 'acme', repo: 'widgets', pullNumber: 7 }, ...fields });

test('a judged Bash call refreshes the root session`s receipt, and a call the guard does not judge writes none', { skip: WITHOUT_POSIX }, async () => {
  const env = guardEnv('bash');
  const before = Date.now();
  const judged = await hookCall(BASH, { input: bashCall(), cwd: WORK, env });
  assert.equal(judged.status, 0, 'the call runs: the receipt is no verdict');
  const receipt = readGuardReceipt('ses_root', { env });
  assert.equal(receipt.state, 'live');
  assert.ok(receipt.at >= before && receipt.at <= Date.now(), 'the time the guard judged the call');
  assert.deepEqual(readdirSync(receiptFolder(env)), ['ses_root.json']);
  // A subagent's call files under the root, which is what `session_id` carries on every host.
  await hookCall(BASH, { input: bashCall({ session_id: 'ses_root', agent_id: 'ses_child' }), cwd: WORK, env });
  assert.deepEqual(readdirSync(receiptFolder(env)), ['ses_root.json'], 'the descendant`s call refreshed the root`s record');
  const other = guardEnv('bash-unjudged');
  for (const input of [bashCall({ tool_name: 'Read', tool_input: { file_path: '/etc/hosts' } }), bashCall({ tool_input: { command: '' } }), bashCall({ session_id: 7 })]) {
    assert.equal((await hookCall(BASH, { input, cwd: WORK, env: other })).status, 0);
  }
  assert.equal(existsSync(receiptFolder(other)), false, 'a call this guard judged nothing of leaves no receipt');
});

test('a judged GitHub connector call refreshes the receipt, and a tool this guard holds no rule for writes none', { skip: WITHOUT_POSIX }, async () => {
  const env = guardEnv('github');
  const merge = await hookCall(GITHUB, { input: githubCall(), cwd: WORK, env });
  assert.equal(readGuardReceipt('ses_root', { env }).state, 'live', `the merge call was judged (exit ${merge.status})`);
  const ready = guardEnv('github-ready');
  await hookCall(GITHUB, { input: githubCall({ tool_name: 'mcp__github__update_pull_request', tool_input: { owner: 'acme', repo: 'widgets', pullNumber: 7, draft: false } }), cwd: WORK, env: ready });
  assert.equal(readGuardReceipt('ses_root', { env: ready }).state, 'live', 'so was the call that would mark it ready');
  const other = guardEnv('github-unjudged');
  const unheld = await hookCall(GITHUB, { input: githubCall({ tool_name: 'mcp__github__get_pull_request', tool_input: { owner: 'acme', repo: 'widgets', pullNumber: 7 } }), cwd: WORK, env: other });
  assert.equal(unheld.status, 0);
  assert.equal(existsSync(receiptFolder(other)), false, 'a read this guard holds no rule for is no judged call');
});

test('a guard whose setup published nothing writes no receipt, and pays nothing for one', { skip: WITHOUT_POSIX }, async () => {
  // A host whose guards are unconditional, such as Claude Code or Codex, publishes no setup at all: its adapter says so
  // with an affirmative capability, and nothing reads a receipt there.
  for (const [name, published] of [['no-setup', { setup: null }], ['no-claim', { claim: null }]]) {
    const env = guardEnv(name, published);
    for (const [script, input] of [[BASH, bashCall()], [GITHUB, githubCall()]]) {
      await hookCall(script, { input, cwd: WORK, env });
    }
    assert.equal(existsSync(receiptFolder(env)), false, name);
  }
});

test('a receipt that cannot be written leaves the call exactly as it would be without one', { skip: WITHOUT_POSIX }, async () => {
  const env = guardEnv('unwritable');
  const elsewhere = path.join(ROOT, 'elsewhere');
  mkdirSync(elsewhere);
  mkdirSync(path.dirname(receiptFolder(env)), { recursive: true });
  symlinkSync(elsewhere, receiptFolder(env));
  const judged = await hookCall(BASH, { input: bashCall(), cwd: WORK, env });
  assert.equal(judged.status, 0, 'the hook did not fail for its own record');
  assert.deepEqual(readdirSync(elsewhere), [], 'and wrote nothing through the link');
  // A command the rules refuse is still refused, with its own reason, and the unwritable record changes neither.
  writeFileSync(path.join(ROOT, 'note.txt'), 'x\n');
  const refused = await hookCall(BASH, { input: bashCall({ tool_input: { command: 'git commit --amend -m x' } }), cwd: WORK, env });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /amend/u);
});
