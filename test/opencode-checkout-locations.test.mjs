// Criterion 16 of the OpenCode parity plan: what the plugin answers at the repository root, a subdirectory of it, a
// linked worktree, a project folder the pointer moves, a project below the root, an unrelated checkout and a worktree
// removed under a running session. Each answer is read where it is consumed: the project default through
// aidrian-opencode-mod/profiles.mjs selection, which settings.mjs keys by the identity its project helper prints, and
// the ledger and branch through lib/session-snapshot.mjs, which the cockpit renders through
// aidrian-opencode-mod/rows.mjs.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { findProject, projectId } from '../plugins/aidrian/lib/project.mjs';
import { SECTIONS, snapshot } from '../plugins/aidrian/lib/session-snapshot.mjs';
import { rows } from '../plugins/aidrian-opencode-mod/rows.mjs';
import { selection } from '../plugins/aidrian-opencode-mod/profiles.mjs';

const HELPER = path.resolve(import.meta.dirname, '../plugins/aidrian-opencode-mod/project.mjs');
const CONFIG = JSON.stringify({ version: 1 });
// No global or system git config: a developer's own, such as a url.<base>.insteadOf rewrite, would change what origin names.
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const GIT_WHO = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

// One repository with every location criterion 16 names, and one unrelated checkout beside it.
function places(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-locations-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'notes');
  const linked = path.join(root, '.worktrees', 'task');
  const unrelated = path.join(base, 'other');
  for (const dir of ['.aidrian', 'sub', 'tools/aidrian', 'pkg/.aidrian']) mkdirSync(path.join(root, dir), { recursive: true });
  mkdirSync(path.join(unrelated, '.aidrian'), { recursive: true });
  for (const file of [`${root}/.aidrian`, `${root}/tools/aidrian`, `${root}/pkg/.aidrian`, `${unrelated}/.aidrian`]) {
    writeFileSync(path.join(file, 'config.json'), CONFIG);
  }
  for (const [cwd, ...args] of [
    [root, 'init', '-q', '-b', 'main'], [root, 'remote', 'add', 'origin', 'https://github.com/acme/notes.git'],
    [root, 'add', '.'], [root, 'commit', '-q', '-m', 'start'], [root, 'worktree', 'add', '-q', '-b', 'task', linked],
    [unrelated, 'init', '-q', '-b', 'main'], [unrelated, 'remote', 'add', 'origin', 'https://github.com/acme/other.git'],
    [unrelated, 'add', '.'], [unrelated, 'commit', '-q', '-m', 'start'],
  ]) {
    // process-proof: only git makes the linked worktree and the origin URLs whose identities these cases read.
    const made = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, ...GIT_WHO } });
    assert.equal(made.status, 0, `git ${args.join(' ')}: ${made.stderr}`);
  }
  const pointer = (text) => writeFileSync(path.join(root, '.aidrian.json'), text);
  return { base, root, sub: path.join(root, 'sub'), linked, nested: path.join(root, 'pkg'), unrelated, pointer };
}

// The identity settings.mjs changeDefault recomputes before it writes a project default, for a session at `dir`.
const identityAt = (dir) => {
  const project = findProject(dir);
  return project ? projectId(project) : dir;
};

test('one project default reaches every location of its own project and no other', (t) => {
  const { root, sub, linked, nested, unrelated, pointer } = places(t);
  const own = identityAt(root);
  // What the cockpit stores: the project default under the identity, the model assignments and the cockpit's own
  // settings under the launch directory.
  const state = { personal: 'openai-low', selections: { [own]: 'openai' },
    projects: { [root]: { exploration: { model: 'openai/gpt-6.3-astra' } } }, cockpit: { prs: false } };
  // The root, a subdirectory of it and a linked worktree are one project, so the saved default is in force in each,
  // even though the worktree is a folder of its own.
  assert.notEqual(linked, root);
  for (const dir of [root, sub, linked]) {
    assert.equal(identityAt(dir), own, dir);
    assert.equal(selection(state, identityAt(dir)), 'openai', dir);
  }
  // Moving the project folder inside the same root keeps the identity, so the default survives the move.
  pointer(JSON.stringify({ dir: 'tools/aidrian' }));
  assert.equal(findProject(root).dir, 'tools/aidrian');
  assert.equal(selection(state, identityAt(root)), 'openai');
  pointer(JSON.stringify({ dir: '.aidrian' }));
  // A project below the root and an unrelated checkout are other projects, so each falls back to the personal default.
  for (const dir of [nested, unrelated]) {
    assert.notEqual(identityAt(dir), own, dir);
    assert.equal(selection(state, identityAt(dir)), 'openai-low', dir);
  }
  // Terminal overrides stay with the folder the terminal was launched in: the linked worktree inherits neither the
  // root's model assignments nor its cockpit settings, which no identity keys.
  assert.deepEqual(state.projects[linked], undefined);
  assert.deepEqual(Object.keys(state.projects), [root]);
});

test('the identity a project default is saved under refuses when the project files are there but unread', (t) => {
  const { root, pointer } = places(t);
  const seen = [];
  for (const text of [null, '{"dir":"tools/aidrian",', '{"dir":"../outside"}', '{"folder":"tools/aidrian"}']) {
    if (text !== null) pointer(text);
    // process-proof: settings.mjs localIdentity reads this helper's own exit status, which only its process gives.
    const read = spawnSync(process.execPath, [HELPER, '--identity'],
      { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
    seen.push([text, read.status, read.stdout]);
  }
  assert.deepEqual(seen, [[null, 0, `${JSON.stringify({ identity: identityAt(root) })}\n`],
    ['{"dir":"tools/aidrian",', 1, ''], ['{"dir":"../outside"}', 1, ''], ['{"folder":"tools/aidrian"}', 1, '']]);
});

test('a location whose project is not its own shows the ledger and branch as unavailable', (t) => {
  const { root, linked, pointer } = places(t);
  const session = 'ses_d4c7location';
  const whole = snapshot({ cwd: root, session });
  // The project's own numbers, each read from the folder it chose. `worktrees` needs the forge this fixture has none
  // of, so it may name itself; what must never happen is every section naming itself at a location that has a project.
  for (const name of ['lessons', 'decisions', 'audits', 'tickets']) {
    assert.notEqual(whole[name], null, `${name}: ${JSON.stringify(whole)}`);
    assert.ok(!whole.errors.includes(name), `${name}: ${JSON.stringify(whole.errors)}`);
  }
  assert.equal(whole.worktrees?.owned, 1, JSON.stringify(whole.worktrees));
  // A pointer that is there but could not be read leaves the default folder in its place, which may name another state
  // folder, and so another ledger: the sections it would fill are unavailable instead.
  pointer('{"dir":"tools/aidrian",');
  const unread = snapshot({ cwd: root, session });
  assert.deepEqual(unread.errors, [...SECTIONS]);
  assert.deepEqual(SECTIONS.map((name) => unread[name]), SECTIONS.map(() => null));
  assert.equal(unread.session.cwd, root, 'the folder itself is still reported');
  assert.deepEqual(rows(unread)[0], [{ text: `Unavailable or partial: ${SECTIONS.join(', ')}`, tone: 'warning', bold: false }]);
  pointer(JSON.stringify({ dir: '.aidrian' }));
  // A worktree removed under a running session holds no project of its own: the parent checkout's is not its answer.
  rmSync(linked, { recursive: true, force: true });
  const gone = snapshot({ cwd: linked, session });
  assert.deepEqual(gone.errors, [...SECTIONS]);
  assert.deepEqual(SECTIONS.map((name) => gone[name]), SECTIONS.map(() => null));
  assert.deepEqual(rows(gone)[0], [{ text: `Unavailable or partial: ${SECTIONS.join(', ')}`, tone: 'warning', bold: false }]);
  // A folder that never held a project still reports no project rather than an unavailable one.
  assert.deepEqual(snapshot({ cwd: path.dirname(root), session }).errors, []);
});
