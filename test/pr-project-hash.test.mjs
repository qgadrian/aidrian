import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectHash } from '../plugins/aidrian/lib/review/from-projects.mjs';
import { cliCall } from './cli-call.mjs';

// `aidrian pr project-hash` (docs/config.md#a-hashed-fromprojects-entry): the hashed github.autoMerge.fromProjects
// entry for the checkout it runs in, from origin as a project run started there pins it, by the route's own code.

// The environment of each call, with no git location or config variable of the runner's own.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/u.test(name)));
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
    assert.match(refused.stderr, /^aidrian pr project-hash: this folder is no git checkout whose own config sets origin to a repository on a forge/u, url);
  }
  // No origin in the checkout's own config, even with one in the environment's: no entry.
  writeFileSync(config, base);
  const env = { ...ENV, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: 'https://github.com/acme/notes.git' };
  assert.deepEqual([(await cliCall(['pr', 'project-hash'], { cwd: root, env })).status, (await run()).status], [1, 1]);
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
});
