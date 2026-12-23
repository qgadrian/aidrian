// Checks of every tracked file, which name none of the files they read, so no search for a changed file's name finds them.
// Keep this file fast: `aidrian test changed` can add it to every change (config.json `testing.changedAlso`).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { bannedPatterns } from '../scripts/banned-terms.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const json = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
// A file deleted and not yet staged is still in the index, and has no text to read.
// process-proof: git's own index says which files a push would publish, ignored and untracked ones left out.
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((file) => file && existsSync(path.join(ROOT, file)));

// The repository names no project it came from, no person, and no third-party skill. The owner's GitHub name
// appears only in the license attribution and the repository slug where needed for installation.
// Private words (source projects, their tracker keys, people) are never written here, where they would be public:
// they live in the git-ignored `.banned-terms.local`, one case-insensitive regular expression per line, `#` for a comment.
// Without that file only the public patterns run (scripts/banned-terms.mjs). The owner comes from the manifest, so this
// file never names it.
function outsideCopyright(file, text, owner) {
  if (file !== 'LICENSE') return text;
  return text.replace(`\n   Copyright 2026-present ${owner}\n`, '\n');
}

test('only the single license attribution may name the repository owner', () => {
  const notice = '\n   Copyright 2026-present example\n';
  assert.equal(outsideCopyright('LICENSE', notice, 'example'), '\n');
  assert.equal(outsideCopyright('LICENSE', notice + notice, 'example'), '\n' + notice);
  assert.equal(outsideCopyright('README.md', notice, 'example'), notice);
  assert.equal(outsideCopyright('LICENSE', notice + 'example', 'example'), '\nexample');
});

test('no tracked file names a source project, its tracker keys, a person, or a third-party skill', () => {
  const { repository } = json('plugins/aidrian/plugin.json');
  const slug = new URL(repository).pathname.replace(/^\/|\.git$/g, '');
  const owner = slug.split('/')[0];
  const installFiles = [
    'README.md', 'NOTICE', 'docs/adopting.md', 'examples/consumer/.claude/settings.json', 'plugins/aidrian/.claude-plugin/plugin.json',
    'plugins/aidrian/plugin.json', 'plugins/aidrian-claude-mod/.claude-plugin/plugin.json',
    'plugins/aidrian-typescript-lsp/.claude-plugin/plugin.json',
  ];
  const banned = bannedPatterns(ROOT);
  const hits = [];
  for (const file of tracked) {
    const text = `${file}\n${readFileSync(path.join(ROOT, file), 'utf8')}`;
    for (const pattern of banned) if (pattern.test(text)) hits.push(`${file}: ${pattern}`);
    const outsideInstall = installFiles.includes(file) ? text.replaceAll(slug, '') : outsideCopyright(file, text, owner);
    if (outsideInstall.toLowerCase().includes(owner.toLowerCase())) hits.push(`${file}: the owner's GitHub name`);
  }
  assert.deepEqual(hits, []);
});

test('only the repository root and the example name a file AGENTS.md or CLAUDE.md, in any case', () => {
  // On a case-insensitive disk Claude Code loads docs/agents.md as a nested AGENTS.md into every session that reads in docs/.
  const instructionFiles = ['AGENTS.md', 'CLAUDE.md', 'examples/consumer/AGENTS.md', 'examples/consumer/CLAUDE.md'];
  const named = tracked.filter((file) => /^(agents|claude)\.md$/i.test(path.basename(file)));
  assert.deepEqual(named.filter((file) => !instructionFiles.includes(file)), []);
});
