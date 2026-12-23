import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { anchorClones, MACHINE_FILE } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { runClosingContext } from '../plugins/aidrian/lib/closing-words.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { heldElsewhere } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { markFolder, markUnattended, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { cliForge, configOf, forged, HEAD, repo } from './merge-trust-fixture.mjs';
import { DRIVER, ISSUES } from './project-start-fixture.mjs';

// A project run's issue session on Claude Code, whose sandbox denies it the main checkout: its attempt clone under the
// run's folder, the ledger beside it, and its unattended mark, as a start leaves them, with the pull request's record and
// the forge of #7. `gate` runs the whole merge gate as that session, with the main checkout's folder unreadable.
function confinedSession(t) {
  // No `state.dir`, so the clone and the main checkout share the repository's own state folder, as a run's do.
  const r = repo(t, configOf({ state: undefined }));
  const session = 'abcd1234-0000-4000-8000-00000000c0f1';
  const home = path.join(r.root, 'home');
  const state = stateDir(r.project);
  const build = (root, repository = 'notes', main = r.dir) => {
    t.after(() => rmSync(path.join(root, 'runs'), { recursive: true, force: true }));
    const run = path.join(root, 'runs', 'launch');
    const folder = path.join(run, 'attempts', 'ENG-1.1');
    const work = path.join(folder, 'work');
    mkdirSync(path.join(work, '.aidrian'), { recursive: true });
    rmSync(path.join(folder, 'git'), { recursive: true, force: true });
    cpSync(path.join(r.dir, '.git'), path.join(folder, 'git'), { recursive: true });
    writeFileSync(path.join(work, '.git'), 'gitdir: ../git\n');
    cpSync(path.join(r.dir, '.aidrian/config.json'), path.join(work, '.aidrian/config.json'));
    const snapshot = JSON.stringify({ issues: ISSUES, outside: [], teams: ['ENG', 'OPS'] });
    writeFileSync(path.join(run, 'snapshot.json'), snapshot);
    const at = new Date().toISOString();
    const rows = [
      { event: 'init', run: 'launch', main, session: DRIVER, at, repository: { host: 'github.com', owner: 'acme', name: repository }, issues: ISSUES.length, sha256: createHash('sha256').update(snapshot).digest('hex') },
      { event: 'start', key: 'ENG-1', attempt: 1, session: DRIVER, cwd: work, machine: { autoMerge: 'on' }, outcome: 'started', at },
    ];
    writeFileSync(path.join(run, 'ledger.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    // The driver's machine file beside the ledger, which lowers the start row's switches (attempt-clone.mjs liveMachine).
    writeFileSync(path.join(run, MACHINE_FILE), JSON.stringify({ run: 'launch', at, seq: 1, autoMerge: 'on' }));
    return { folder, work };
  };
  const { folder, work } = build(state);
  const mark = (over = {}, tags = {}) => assert.ok(markUnattended(session, { root: r.dir, cwd: work, tags: { project: 'launch', issue: 'ENG-1', ...tags }, ...over }));
  mark();
  t.after(() => {
    rmSync(state, { recursive: true, force: true });
    rmSync(path.join(markFolder(), `${session}.json`), { force: true });
    anchorClones(null);
  });
  r.record(forged());
  const denied = (read) => {
    chmodSync(r.dir, 0o000);
    try {
      return read();
    } finally {
      chmodSync(r.dir, 0o755);
    }
  };
  const { forge } = cliForge(r.text);
  // A commit only a reader that knows the run's teams passes: `utf-8` is no issue of one.
  Object.assign(forge, { pull: () => ({ head: { sha: HEAD }, commits: 1 }), changeCommits: () => [{ sha: HEAD, commit: { message: 'fix: utf-8 BOM in the export' } }] });
  const gate = () => {
    const out = [];
    anchorClones({ session, env: process.env, home });
    const code = runAutoMerge(['7', '--json'], projectAt(work), { forge, session, home, runHost: DELIVERS, out: { log: (line) => out.push(line), error: (line) => out.push(JSON.stringify({ error: line })) } });
    return { code, ...JSON.parse(out[0]) };
  };
  // What the mark alone tells the gate: why #7 of acme/notes is another repository's, and the closing words' context.
  const held = () => heldElsewhere(readUnattendedMark(session, { home }), { repo: 'acme/notes', host: 'github.com' });
  const context = () => runClosingContext(session, { home });
  return { ...r, session, home, folder, work, state, build, mark, denied, gate, held, context };
}
const skipAsRoot = (t) => process.getuid?.() === 0 && (t.skip('root reads a folder whatever its mode'), true);

// The host a gate call runs under: the suite unsets every host variable (scripts/test-state.mjs), and the gate now
// refuses a caller that proves no host, so a case about anything else names one that delivers the merge guard.
const DELIVERS = { id: 'claude-code', name: 'claude-code', capabilities: { mergeGuard: true } };

test('the whole merge gate passes for an issue session denied the main checkout, on the repository its run pinned and no other', (t) => {
  if (skipAsRoot(t)) return;
  const fx = confinedSession(t);
  const outside = fx.gate();
  const inside = fx.denied(fx.gate);
  assert.deepEqual([outside.code, inside.code], [0, 0], `readable: ${outside.why} / denied: ${inside.why}`);
  // The closing words are held to the same issue and the same teams in the sandbox as outside it.
  const known = { own: 'ENG-1', prefixes: new Set(['ENG', 'OPS']) };
  assert.deepEqual([fx.context(), fx.denied(fx.context)], [known, known]);
  // The same session, once its run pinned another repository than the pull request's.
  fx.build(fx.state, 'widgets');
  const { code, reason, why } = fx.denied(fx.gate);
  assert.deepEqual([code, reason], [1, 'team']);
  assert.match(why, /it is a pull request of acme\/notes on github\.com, while this session works in acme\/widgets/u);
});

test('a main checkout that is gone, or a mark that is not of the attempt the ledger started, tells no repository', (t) => {
  if (skipAsRoot(t)) return;
  const fx = confinedSession(t);
  const refused = (label, result) => {
    assert.deepEqual([result.code, result.reason], [1, 'team'], label);
    assert.match(result.why, /the main checkout its hold names cannot be read, so the repository it works in cannot be told/u, label);
  };
  const away = path.join(fx.root, 'away');
  renameSync(fx.dir, away);
  refused('gone, not denied', fx.gate());
  // A project above the checkout, with a run of the same id on the same repository, is not the one the mark names: not
  // when the checkout is gone, emptied, or holds only leftover files.
  renameSync(away, fx.dir);
  mkdirSync(path.join(fx.root, '.aidrian'));
  writeFileSync(path.join(fx.root, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  fx.build(stateDir(projectAt(fx.root)), 'notes', fx.root);
  renameSync(fx.dir, away);
  const unknown = { own: 'ENG-1', prefixes: null };
  const enclosed = (label) => {
    assert.match(fx.held() ?? '', /the main checkout its hold names cannot be read/u, label);
    assert.deepEqual(fx.context(), unknown, label);
  };
  enclosed('gone');
  mkdirSync(fx.dir);
  enclosed('emptied');
  writeFileSync(path.join(fx.dir, 'leftover.txt'), 'x');
  enclosed('leftover files');
  rmSync(fx.dir, { recursive: true });
  renameSync(away, fx.dir);
  // The checkout is there, but the run of that id in its state folder was started in another one.
  fx.build(fx.state, 'notes', path.join(fx.root, 'other-clone'));
  assert.match(fx.held() ?? '', /the repository it works in cannot be told/u, 'another checkout`s run');
  assert.deepEqual(fx.context(), unknown, 'another checkout`s run');
  fx.build(fx.state);
  assert.deepEqual([fx.held(), fx.context().prefixes?.has('OPS')], [null, true]);
  for (const [label, over, tags] of [
    ['another issue', {}, { issue: 'ENG-2' }], ['another run', {}, { project: 'other' }],
    ['another start folder', { cwd: fx.root }], ['no start folder', { cwd: null }],
  ]) {
    fx.mark(over, tags);
    refused(label, fx.denied(fx.gate));
  }
  fx.mark();
  // A ledger of the session's own, in a folder it may write, reached through a link in the work folder's place.
  const made = fx.build(path.join(fx.root, 'tmp'));
  rmSync(fx.work, { recursive: true });
  symlinkSync(made.work, fx.work);
  refused('a link to a ledger the session made', fx.denied(fx.gate));
});

test('a session that reads the main checkout is told its run from a mark of a linked worktree, a link, or a project below the repository root', (t) => {
  const fx = confinedSession(t);
  const told = (label) => assert.deepEqual([fx.held(), fx.context()], [null, { own: 'ENG-1', prefixes: new Set(['ENG', 'OPS']) }], label);
  // A linked worktree as `git worktree add` leaves one.
  const tree = path.join(fx.root, 'tree');
  const admin = path.join(fx.dir, '.git/worktrees/tree');
  mkdirSync(admin, { recursive: true });
  for (const [name, text] of [['HEAD', 'ref: refs/heads/main'], ['commondir', '../..'], ['gitdir', path.join(tree, '.git')]]) writeFileSync(path.join(admin, name), `${text}\n`);
  cpSync(path.join(fx.dir, '.aidrian'), path.join(tree, '.aidrian'), { recursive: true });
  writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`);
  fx.mark({ root: tree });
  told('a linked worktree');
  const link = path.join(fx.root, 'link');
  symlinkSync(fx.dir, link);
  fx.mark({ root: link });
  told('a link to the checkout');
  const below = path.join(fx.dir, 'packages/app');
  cpSync(path.join(fx.dir, '.aidrian'), path.join(below, '.aidrian'), { recursive: true });
  fx.build(stateDir(projectAt(below)), 'notes', below);
  fx.mark({ root: below });
  told('a project below the repository root');
});
