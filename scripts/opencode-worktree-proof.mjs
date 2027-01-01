// Only discovery and a local plan. Neither the model nor the skill supplies shell arguments. `--cleanup` plans a cleanup
// the same way. `--ledger` creates one worktree and opens one pull request through a local `gh` recorder, in shell calls
// the installed plugin's Bash post-tool hook reads, and checks the pull request ledger row and the worktree link that
// hook wrote to the session folder (docs/hooks.md#session-ledger). Nothing leaves the machine.
import assert from 'node:assert/strict';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const branch = 'test/plan-probe';
const ledgerBranch = 'test/ledger-probe';
const pull = 'https://github.com/acme/notes/pull/7';

export function nextCall(body, step, expected) {
  const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results.length, step);
  if (step === 0) {
    assert.ok(JSON.stringify(body).includes('Create a task worktree with `aidrian worktree new`'));
    return ['skill', { id: 'worktree-new' }];
  }
  for (const instruction of ['# worktree-new', 'aidrian worktree new <branch> --plan', 'Ask before you create',
    'Proceed or Cancel', 'Ask Reuse, Choose another name, or Cancel', 'only when the caller already approved this exact plan',
    'Add `--reuse-existing` only after a reuse was approved']) {
    assert.ok(results[0].includes(instruction), instruction);
  }
  if (step === 1) return ['shell', { command: `aidrian worktree new ${branch} --plan` }];
  assert.equal(step, 2);
  assert.deepEqual(JSON.parse(results[1]), expected);
  return null;
}

export function cleanupCall(body, step, dir) {
  const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results.length, step);
  if (step === 0) {
    assert.ok(JSON.stringify(body).includes('Remove task worktrees whose work merged'));
    return ['skill', { id: 'worktree-cleanup' }];
  }
  for (const instruction of ['# worktree-cleanup', 'aidrian worktree cleanup plan', 'With `--dry-run`, stop here',
    'Delete, Keep, or Stop', 'Never infer a decision from the plan', 'only when the user invoked this skill with `--force`']) {
    assert.ok(results[0].includes(instruction), instruction);
  }
  if (step === 1) return ['shell', { command: 'aidrian worktree cleanup plan' }];
  assert.equal(step, 2);
  const { status, auto, confirm, skip } = JSON.parse(results[1]);
  assert.deepEqual({ status, auto, confirm, skip }, { status: 'planned', auto: [], confirm: [],
    skip: [{ bucket: 'skip', path: dir, branch: 'main', reason: 'main checkout' }] });
  return null;
}

// The `--ledger` run's calls: load the skill, create the worktree, then open a draft from it. `worktreeAt` is where the
// creation must put it.
export function ledgerCall(body, step, worktreeAt) {
  const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results.length, step);
  if (step === 0) {
    assert.ok(JSON.stringify(body).includes('Create a task worktree with `aidrian worktree new`'));
    return ['skill', { id: 'worktree-new' }];
  }
  assert.ok(results[0].includes('# worktree-new'));
  if (step === 1) return ['shell', { command: `aidrian worktree new ${ledgerBranch}` }];
  if (step === 2) {
    const created = JSON.parse(results[1].trim().split('\n').at(-1));
    assert.deepEqual([created.status, created.branch, created.worktree_path], ['created', ledgerBranch, worktreeAt]);
    return ['shell', { command: 'gh pr create --draft --title Probe --body Probe', workdir: worktreeAt }];
  }
  assert.equal(step, 3);
  assert.ok(results[2].includes(pull), 'the local recorder printed the pull request it opened');
  return null;
}

// The two rows the Bash post-tool hook wrote for the `--ledger` run, each file of the one session folder: `prs` the
// ledger's rows, `links` the link rows. Exactly one each, naming the pull request the recorder printed and the worktree
// the creation made, from that worktree's folder.
export function ledgerWritten({ prs, links }, worktreeAt) {
  assert.equal(prs.length, 1, 'one pull request ledger row');
  const { at, agentId, ...row } = prs[0];
  assert.ok(typeof at === 'string' && agentId === null);
  assert.deepEqual(row, { kind: 'created', forge: 'github', host: 'github.com', path: 'acme/notes', number: 7, branch: null, cwd: worktreeAt });
  assert.equal(links.length, 1, 'one worktree link row');
  const { at: linked, ...link } = links[0];
  assert.ok(typeof linked === 'string');
  assert.deepEqual(link, { kind: 'worktree', host: 'github.com', path: 'acme/notes', branch: ledgerBranch, cwd: worktreeAt });
}

function ledger({ file, run, dir, env }) {
  const git = (...args) => run('git', ...args).trim();
  writeFileSync(file('.gitignore'), '.worktrees/\n');
  git('add', '.gitignore', '.aidrian/config.json');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  // Origin is the GitHub repository by its configured URL, which is what the ledger and the link read, and a local bare
  // repository to every git transport, by `insteadOf`, so the creation's remote check reaches no network.
  const origin = 'https://github.com/acme/notes.git';
  git('init', '-q', '--bare', file('origin.git'));
  git('remote', 'add', 'origin', origin);
  git('config', `url.file://${file('origin.git')}.insteadOf`, origin);
  git('push', '-q', 'origin', 'main');
  // The only forge: a local recorder that prints the pull request a real `gh pr create` would.
  writeFileSync(file('bin/gh'), `#!/bin/sh\ncase "$1 $2" in\n  "pr create") echo ${pull} ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o700 });
  const worktreeAt = file('.worktrees/ledger-probe');
  // The session folders are written only to a state folder outside every checkout (lib/session-folder.mjs), so this run
  // keeps its state beside the checkout rather than in it.
  const state = path.join(path.dirname(dir), 'state');
  // A request after the last call carries no new result: the Stop route may send the turn back, as the review-loop
  // check does for a draft opened in it, and the model then only answers. Those are read as the last step again.
  let steps = 0;
  return {
    env: { ...env, XDG_STATE_HOME: state },
    expectedSteps: 4,
    leafSteps: () => steps,
    call: (body, step) => {
      steps = Math.max(steps, Math.min(step, 3) + 1);
      return ledgerCall(body, Math.min(step, 3), worktreeAt);
    },
    verify() {
      const projects = path.join(state, 'aidrian', 'projects');
      const folders = readdirSync(projects).map(name => path.join(projects, name, 'sessions'));
      assert.equal(folders.length, 1, 'one project state folder');
      const names = readdirSync(folders[0]);
      assert.equal(names.length, 1, 'one session folder');
      const rows = name => readFileSync(path.join(folders[0], names[0], name), 'utf8').trim().split('\n').map(JSON.parse);
      ledgerWritten({ prs: rows('prs.jsonl'), links: rows('links.jsonl') }, worktreeAt);
      assert.equal(git('-C', worktreeAt, 'branch', '--show-current'), ledgerBranch);
      console.log('OpenCode ran the Bash post-tool hook: one pull request ledger row and one worktree link in the session folder.');
    },
  };
}

function worktree({ file, run, dir }) {
  const cleanup = process.argv.includes('--cleanup');
  const git = (...args) => run('git', ...args).trim();
  writeFileSync(file('.gitignore'), '.worktrees/\n');
  git('add', '.gitignore', '.aidrian/config.json');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  assert.equal(git('remote'), '');
  const expected = { status: 'planned', branch, branch_mode: 'new', base: 'main', base_sha: git('rev-parse', 'HEAD'),
    worktree_path: file('.worktrees/plan-probe'), bootstrap: null };
  const snapshot = () => [git('show-ref'), git('worktree', 'list', '--porcelain'), git('remote')];
  const before = snapshot();
  return {
    call: (body, step) => cleanup ? cleanupCall(body, step, dir) : nextCall(body, step, expected),
    verify() {
      assert.deepEqual(snapshot(), before);
      assert.equal(lstatSync(file('.worktrees'), { throwIfNoEntry: false }), undefined);
      console.log(`OpenCode loaded ${cleanup ? 'worktree-cleanup' : 'worktree-new'} and planned without changing refs or worktrees.`);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ledgerMode = process.argv.includes('--ledger');
  await runSkillProof(ledgerMode ? ledger : worktree, { separateCheckout: ledgerMode });
}
