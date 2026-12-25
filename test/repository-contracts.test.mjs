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

// No tracked file states, of this host, that it lacks a tool guard. The claim is false: `sessionGuards: true` admits
// `SESSION_GUARDS` in `opencode/routes.mjs`, whose Bash guard judges a merge, so only "off until the install turns
// them on" is true. Prose was corrected for it twice, the second round finding it in `plugins/aidrian/opencode/install.mjs`
// and in the header of the test that pins the body replacement, so the assertion is checked here instead of reread.
// The pattern reads the grammar of a host-level claim: a host subject and an absence of tool guards, in either order,
// inside one sentence. It needs no exemption, and a site it flags is rewritten rather than exempted, since an
// exemption list here would be the drift it exists to stop. Three legitimate kinds pass on their own wording:
// a run reporting itself ("No tool guard runs.", "No tool guard ran."), a default ("no tool guard runs by default"),
// and the README's condition ("No aidrian tool guard holds an OpenCode session until ..."), whose pin in
// test/opencode-bridge.test.mjs quotes only the prefix and passes too. `tool` is required, so a sentence about the
// hook timeout ("the host runs the call with no guard") is not a host claim; `OpenCode` is matched in its prose
// spelling, so a lowercase path such as `scripts/opencode-move-proof.mjs` is not a subject.
const HOST = String.raw`(?:[Tt]his host|[Tt]he host|OpenCode)`;
const NO_GUARD = String.raw`[Nn]o\s+(?:aidrian\s+)?tool\s+guards?`;
const LACKS = String.raw`(?:has|have|had|is|are|ships|runs|ran|carries|offers|provides|delivers|with|without)`;
const GUARD_CLAIMS = [
  new RegExp(String.raw`${HOST}[^.]{0,80}?\b${LACKS}\s+${NO_GUARD}`, 'u'),
  new RegExp(String.raw`${NO_GUARD}\b[^.]{0,40}?\b(?:on|for|in)\s+${HOST}`, 'u'),
];
const claimsNoGuard = (text) => GUARD_CLAIMS.some((pattern) => pattern.test(text));

test('an unqualified host claim about tool guards is read apart from a run, a default, and a condition', () => {
  // The two wordings this check was added for, in parts: joined they are what the files said, and split at a point
  // the pattern cannot bridge they are not a site the scan below would flag in this file.
  const words = (...parts) => parts.join(' ');
  assert.ok(claimsNoGuard(words('left the executable workflow in the delivered text, with no tool guard on', 'this host to stop the forge call')));
  assert.ok(claimsNoGuard(words('the text OpenCode receives, and this host has no', 'tool guard to stop the forge call that text describes.')));
  assert.ok(claimsNoGuard(words('An OpenCode session has no', 'tool guard.')));
  assert.ok(claimsNoGuard(words('There is no tool guard on', 'this host, so the body is replaced.')));
  assert.ok(!claimsNoGuard('No aidrian tool guard holds an OpenCode session until the plugin option `sessionGuards: true` adds them'));
  assert.ok(!claimsNoGuard('assert.match(flat, /No aidrian tool guard holds an OpenCode session/u);'));
  assert.ok(!claimsNoGuard('On OpenCode 2.6.4 the production bridge runs three scripts. No tool guard runs.'));
  assert.ok(!claimsNoGuard('Git install verified: session start, Bash post and Stop exited 0. No tool guard ran.'));
  assert.ok(!claimsNoGuard('`GUARDS` in `opencode/routes.mjs` admits root Stop alone, so no tool guard runs by default'));
  assert.ok(!claimsNoGuard("hold them past the host's hook timeout, where the host runs the call with no guard"));
  assert.ok(!claimsNoGuard('On this host a tool guard stops the forge call only where the install turned tool guards on'));
});

test('no tracked file states that this host lacks a tool guard', () => {
  const hits = [];
  for (const file of tracked) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    for (const pattern of GUARD_CLAIMS) {
      const found = text.match(pattern);
      if (found) hits.push(`${file}: ${found[0]}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('only the repository root and the example name a file AGENTS.md or CLAUDE.md, in any case', () => {
  // On a case-insensitive disk Claude Code loads docs/agents.md as a nested AGENTS.md into every session that reads in docs/.
  const instructionFiles = ['AGENTS.md', 'CLAUDE.md', 'examples/consumer/AGENTS.md', 'examples/consumer/CLAUDE.md'];
  const named = tracked.filter((file) => /^(agents|claude)\.md$/i.test(path.basename(file)));
  assert.deepEqual(named.filter((file) => !instructionFiles.includes(file)), []);
});
