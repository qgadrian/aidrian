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
// appears only in the license attribution, the repository slug where needed for installation, and as the code owner of
// the paths `.github/CODEOWNERS` names, which GitHub reads as `@<account>` and in no other form for a user's repository.
// Private words (source projects, their tracker keys, people) are never written here, where they would be public:
// they live in the git-ignored `.banned-terms.local`, one case-insensitive regular expression per line, `#` for a comment.
// Without that file only the public patterns run (scripts/banned-terms.mjs). The owner comes from the manifest, so this
// file never names it.
function outsideCopyright(file, text, owner) {
  if (file !== 'LICENSE') return text;
  return text.replace(`\n   Copyright 2026-present ${owner}\n`, '\n');
}

// `text` with the code-owner entries of `file` left out: in `.github/CODEOWNERS` alone, and only where the owner is
// written as GitHub takes one, `@<account>`. The name on its own, anywhere else in that file or in any other, is a hit
// as before, so this covers the file's entries and nothing it says in prose.
function outsideCodeOwners(file, text, owner) {
  if (file !== '.github/CODEOWNERS') return text;
  return text.replaceAll(`@${owner}`, '');
}

test('only the single license attribution may name the repository owner', () => {
  const notice = '\n   Copyright 2026-present example\n';
  assert.equal(outsideCopyright('LICENSE', notice, 'example'), '\n');
  assert.equal(outsideCopyright('LICENSE', notice + notice, 'example'), '\n' + notice);
  assert.equal(outsideCopyright('README.md', notice, 'example'), notice);
  assert.equal(outsideCopyright('LICENSE', notice + 'example', 'example'), '\nexample');
});

test('only a code-owner entry of CODEOWNERS may name the repository owner there', () => {
  assert.equal(outsideCodeOwners('.github/CODEOWNERS', '/package.json @example\n', 'example'), '/package.json \n');
  assert.equal(outsideCodeOwners('.github/CODEOWNERS', '# example owns it\n', 'example'), '# example owns it\n', 'the name in prose is a hit');
  assert.equal(outsideCodeOwners('docs/CODEOWNERS', '/package.json @example\n', 'example'), '/package.json @example\n', 'in that one file alone');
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
    const outsideInstall = installFiles.includes(file) ? text.replaceAll(slug, '') : outsideCodeOwners(file, outsideCopyright(file, text, owner), owner);
    if (outsideInstall.toLowerCase().includes(owner.toLowerCase())) hits.push(`${file}: the owner's GitHub name`);
  }
  assert.deepEqual(hits, []);
});

// No tracked file states, of this host, that it lacks a tool guard. The claim is false: `sessionGuards: true` admits
// `SESSION_GUARDS` in `opencode/routes.mjs`, whose Bash guard judges a merge, so only "off until the install turns
// them on" is true. It was written at five sites and corrected by hand in two rounds, the last of them in
// `plugins/aidrian/opencode/install.mjs` and in the header of the test that pins the body replacement, so the
// assertion is checked here instead of reread. The test below pins all five wordings.
// The pattern reads the grammar of a host-level claim: a host subject and an absence of tool guards, in either order,
// inside one sentence. The absence-first order needs a connector before the host, which is what leaves the README's
// "holds an OpenCode session" alone; dropping the requirement flags that sentence and both of its pins. It needs no exemption, and a site it flags is rewritten rather than exempted, since an
// exemption list here would be the drift it exists to stop. Three legitimate kinds pass on their own wording:
// a run reporting itself ("No tool guard runs.", "No tool guard ran."), a default whose sentence names no host
// ("so no tool guard runs by default", docs/architecture.md), and the README's condition, where the guard is the
// subject ("No aidrian tool guard holds an OpenCode session until ..."), whose pin in
// test/opencode-bridge.test.mjs quotes only the prefix and passes too. `tool` is required, so a sentence about the
// hook timeout ("the host runs the call with no guard") is not a host claim; `OpenCode` is matched in its prose
// spelling, so a lowercase path such as `scripts/opencode-move-proof.mjs` is not a subject.
// What it does not see, each measured rather than reasoned:
//   - a verb outside `LACKS` with the host as subject and `tool` present: "OpenCode registers no tool guard.",
//     "OpenCode enforces no tool guard.", "This host applies no tool guard to a merge." `LACKS` stays closed for two
//     reasons: an open class would read "and no tool guard" in a probe line as a claim, and extending the closed one
//     with these three verbs makes this list a flagged site, since a comment cannot split its examples the way the
//     assertions below do with `words(...)`. The second pattern's connectors are not in that bind, so they are wide.
//   - any period inside the clause, which `[^.]` forbids: "OpenCode 2.6.4 has no tool guard." and "OpenCode 2.4.1
//     ships no tool guard." both pass, and a version or an `*.mjs` path mid-sentence is this repository's habit.
//   - a clause longer than the 80 and 40 character caps: one sentence measured at 62 characters from the host to the
//     verb flags, and the same sentence at 91 passes. The caps are what keeps a far clause from excusing a claim.
//   - the absence moved into another construction: "tool guards are absent on this host", "this host does not guard
//     tool calls", or stated of a named part: "the OpenCode plugin installs none of the tool guards".
//   - a claim spread over two sentences: "OpenCode installs three hooks. None of them guards a tool call."
// A probe line stays host-free rather than exempted: "No tool guard runs on <host> 2.6.4." is run-scoped and still
// flagged, since nothing here reads scope. That is the residual of this check — the probe lines in
// docs/providers/opencode.md and scripts/opencode-install-proof.mjs pass by their wording, not by where they sit,
// so an edit that keeps the wording but names the host in the same sentence flips the verdict.
const HOST = String.raw`(?:[Tt]his host|[Tt]hat host|[Tt]he host|[Aa] host|OpenCode)`;
const NO_GUARD = String.raw`[Nn]o\s+(?:aidrian\s+)?tool\s+guards?`;
const LACKS = String.raw`(?:has|have|had|is|are|ships|runs|ran|carries|offers|provides|delivers|with|without)`;
const GUARD_CLAIMS = [
  new RegExp(String.raw`${HOST}[^.]{0,80}?\b${LACKS}\s+${NO_GUARD}`, 'u'),
  new RegExp(String.raw`${NO_GUARD}\b[^.]{0,40}?\b(?:on|for|in|of|to|from|by|under|with)\s+${HOST}`, 'u'),
];
const claimsNoGuard = (text) => GUARD_CLAIMS.some((pattern) => pattern.test(text));

test('an unqualified host claim about tool guards is read apart from a run, a default, and a condition', () => {
  // Every wording this check was added for, read from the five sites at the merge base cf1fae09a, in parts: joined
  // they are what each file said, and split at a point the pattern cannot bridge they are not a site the scan below
  // would flag in this file. The fifth, docs/agents-and-skills.md, is why `[Tt]hat host` is in `HOST`: the first
  // pattern knew only `this host`, `the host` and `OpenCode`, so the one site of the five that no routed list named
  // went unread by the check written to replace the reread.
  const words = (...parts) => parts.join(' ');
  assert.ok(claimsNoGuard(words('merge command handed over, since that host has no', 'tool guard that would stop one and neither body establishes')));
  assert.ok(claimsNoGuard(words('The root Stop hook can request another turn. No tool guard enforces attribution on', 'OpenCode.')));
  assert.ok(claimsNoGuard(words('a merge, and this host has no', 'tool guard that would stop one, so OpenCode receives a replaced body instead of')));
  assert.ok(claimsNoGuard(words('left the executable workflow in the delivered text, with no tool guard on', 'this host to stop the forge call')));
  assert.ok(claimsNoGuard(words('the text OpenCode receives, and this host has no', 'tool guard to stop the forge call that text describes.')));
  assert.ok(claimsNoGuard(words('An OpenCode session has no', 'tool guard.')));
  assert.ok(claimsNoGuard(words('There is no tool guard on', 'this host, so the body is replaced.')));
  // A plain absence-then-host claim, which the second pattern read only through `on|for|in` until the connector set
  // was widened: "applies to", "ships with", "is delivered by" and "runs under" are the same claim.
  assert.ok(claimsNoGuard(words('No tool guard applies to', 'OpenCode.')));
  // Flagged on purpose, though each is true: the check reads a sentence shape, not a truth value, and this shape was
  // wrong at five sites in one night, each a dropped clause away from one of these. Widening the pattern to admit
  // them fails here, where the intent is written down, rather than looking like a bug to whoever it first inconveniences.
  // The remedy is the README's: make the guard the subject and attach the condition, which passes below.
  assert.ok(claimsNoGuard(words('OpenCode has no', 'tool guard until `sessionGuards: true` adds them')));
  assert.ok(claimsNoGuard(words('OpenCode runs no', 'tool guard by default.')));
  assert.ok(claimsNoGuard(words('No tool guard runs on', 'OpenCode by default.')));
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
