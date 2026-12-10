import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectHash } from '../plugins/aidrian/lib/review/from-projects.mjs';
import { cliCall } from './cli-call.mjs';

// `aidrian pr project-hash` (docs/config.md#a-hashed-fromprojects-entry): the hashed github.autoMerge.fromProjects
// entry for the checkout it runs in, from origin as a project run started there pins it, by the route's own code.

// The environment of each call: the runner's, with no git variable of its own but the config isolation
// scripts/test-state.mjs sets, so no developer's or system's git config reaches a call.
const KEEP = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/u.test(name) || KEEP.includes(name)));
assert.ok(KEEP.every((name) => ENV[name]), 'the test state isolates git config');
const NOTES = projectHash('github.com', 'acme/notes');

test('aidrian pr project-hash prints the entry of the repository origin pins, in any spelling a run pins the same', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-project-hash-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root], { env: ENV });
  const config = path.join(root, '.git', 'config');
  const base = readFileSync(config, 'utf8');
  const origin = (url) => writeFileSync(config, `${base}[remote "origin"]\n\turl = ${url}\n`);
  const run = () => cliCall(['pr', 'project-hash'], { cwd: root, env: ENV });
  for (const url of [
    'https://github.com/acme/notes.git',
    'git@GitHub.com:Acme/Notes.git',
    'https://user:secret@github.com/acme/notes/',
    'ssh://git@ssh.github.com:443/acme/notes.git',
    'https://github.com/acme/n%6ftes.git',
    'https://github.com/acme/Notes.GIT',
    'https://github.com/acme/notes.git.git',
  ]) {
    origin(url);
    assert.deepEqual(await run(), { status: 0, stdout: `${NOTES}\n`, stderr: '' }, url);
  }
  // Another host is another entry.
  origin('https://ghe.example.com/acme/notes.git');
  assert.equal((await run()).stdout, `${projectHash('ghe.example.com', 'acme/notes')}\n`);
  // A folder on disk names no forge repository, though its path reads as owner/name: no entry, exit 1.
  for (const url of ['acme/notes.git', '../acme/notes', '/srv/git/acme/notes.git', 'file://github.com/acme/notes.git']) {
    origin(url);
    const refused = await run();
    assert.deepEqual([refused.status, refused.stdout], [1, ''], url);
    assert.match(refused.stderr, /^aidrian pr project-hash: this folder is no main checkout whose own config sets origin to a repository on a forge/u, url);
  }
  // An origin the environment's config sets, or overrides over the checkout's own, is no checkout's origin: no entry.
  const env = (url) => ({ ...ENV, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: url });
  writeFileSync(config, base);
  for (const [local, override] of [[null, 'https://github.com/acme/notes.git'], ['https://github.com/acme/notes.git', 'https://github.com/acme/other.git'], ['https://github.com/acme/notes.git', 'acme/other.git']]) {
    if (local) origin(local);
    const overridden = await cliCall(['pr', 'project-hash'], { cwd: root, env: env(override) });
    assert.deepEqual([overridden.status, overridden.stdout], [1, ''], `${local} ${override}`);
  }
  // No origin at all: no entry.
  writeFileSync(config, base);
  const none = await run();
  assert.deepEqual([none.status, none.stdout], [1, '']);
  // An origin the checkout's config includes from another file is the checkout's own, as a run pins it.
  writeFileSync(path.join(root, '.git', 'origin.inc'), '[remote "origin"]\n\turl = https://github.com/acme/notes.git\n');
  writeFileSync(config, `${base}[include]\n\tpath = origin.inc\n`);
  assert.deepEqual(await run(), { status: 0, stdout: `${NOTES}\n`, stderr: '' }, 'an included origin');
  // A tab inside the quoted URL is the URL's, not a field break: a run pins it as the URL parser reads it.
  origin('"https://github.com/acme/not\\tes.git"');
  assert.deepEqual(await run(), { status: 0, stdout: `${projectHash('github.com', 'acme/notes')}\n`, stderr: '' }, 'a tab in the URL');
  // With worktree config on, origin in the checkout's config.worktree is the checkout's own too.
  writeFileSync(config, `${base}[extensions]\n\tworktreeConfig = true\n`);
  execFileSync('git', ['-C', root, 'config', '--worktree', 'remote.origin.url', 'https://github.com/acme/notes.git'], { env: ENV });
  assert.deepEqual(await run(), { status: 0, stdout: `${NOTES}\n`, stderr: '' }, 'origin in config.worktree');
  rmSync(path.join(root, '.git', 'config.worktree'));
  writeFileSync(config, base);
  // A linked worktree answers nothing, even with an origin of its own that differs from the main checkout's.
  origin('https://github.com/acme/notes.git');
  execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { env: ENV });
  const linked = path.join(root, 'linked');
  execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '--detach', linked], { env: ENV });
  writeFileSync(config, `${readFileSync(config, 'utf8')}[extensions]\n\tworktreeConfig = true\n`);
  execFileSync('git', ['-C', linked, 'config', '--worktree', 'remote.origin.url', 'https://github.com/acme/other.git'], { env: ENV });
  const fromLinked = await cliCall(['pr', 'project-hash'], { cwd: linked, env: ENV });
  assert.deepEqual([fromLinked.status, fromLinked.stdout], [1, ''], 'a linked worktree');
  assert.match(fromLinked.stderr, /not a linked worktree$/mu);
  writeFileSync(config, base);
  // Inside the `.git` folder there is no working tree: no entry.
  const inGit = await cliCall(['pr', 'project-hash'], { cwd: path.join(root, '.git'), env: ENV });
  assert.deepEqual([inGit.status, inGit.stdout], [1, '']);
  // Arguments are refused.
  origin('https://github.com/acme/notes.git');
  const extra = await cliCall(['pr', 'project-hash', 'acme/notes'], { cwd: root, env: ENV });
  assert.deepEqual([extra.status, extra.stdout], [1, '']);
  assert.match(extra.stderr, /^usage: aidrian pr project-hash\n/u);
});

test('aidrian pr project-hash prints nothing outside a git checkout, whatever origin the environment sets', async (t) => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-project-hash-out-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(path.join(outside, 'sub'));
  const env = { ...ENV, GIT_CEILING_DIRECTORIES: outside, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: 'https://github.com/acme/notes.git' };
  const result = await cliCall(['pr', 'project-hash'], { cwd: path.join(outside, 'sub'), env });
  assert.deepEqual([result.status, result.stdout], [1, '']);
  // GIT_DIR and GIT_WORK_TREE pointing at another checkout, this test's own, never move the read there.
  const other = path.join(outside, 'other');
  execFileSync('git', ['init', '-q', other], { env: ENV });
  execFileSync('git', ['-C', other, 'config', 'remote.origin.url', 'https://github.com/acme/notes.git'], { env: ENV });
  const redirected = await cliCall(['pr', 'project-hash'], { cwd: path.join(outside, 'sub'), env: { ...ENV, GIT_CEILING_DIRECTORIES: outside, GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other } });
  assert.deepEqual([redirected.status, redirected.stdout], [1, '']);
});

// The one run of the shipped executable (docs/test-processes.md): its exit code and its streams, on success and refusal.
test('bin/aidrian pr project-hash exits 0 with the entry alone on stdout, and 1 with nothing on stdout when it has none', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-project-hash-bin-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root], { env: ENV });
  const bin = path.join(import.meta.dirname, '..', 'plugins', 'aidrian', 'bin', 'aidrian');
  const run = () => spawnSync(bin, ['pr', 'project-hash'], { cwd: root, env: ENV, encoding: 'utf8' });
  const none = run();
  assert.deepEqual([none.status, none.stdout], [1, '']);
  assert.match(none.stderr, /^aidrian pr project-hash: /u);
  writeFileSync(path.join(root, '.git', 'config'), `${readFileSync(path.join(root, '.git', 'config'), 'utf8')}[remote "origin"]\n\turl = git@github.com:acme/notes.git\n`);
  const listed = run();
  assert.deepEqual([listed.status, listed.stdout, listed.stderr], [0, `${NOTES}\n`, '']);
});
