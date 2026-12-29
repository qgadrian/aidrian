import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS } from '../plugins/aidrian/lib/config.mjs';
import { projectAgentFolders, projectFolders } from '../plugins/aidrian/lib/hosts/index.mjs';
import { permissionsFor, renderDefinition } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { cliCall } from './cli-call.mjs';
import { amendAsks, decodeScalar, frontmatter, lintAgents, lintPaths, lintSkills } from '../plugins/aidrian/lib/lint.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian');
const LIMITS = DEFAULTS.skills;
// Built at run time, so this file holds no personal path itself.
const HOME = ['', 'Users', 'ana', ''].join('/');

function tempDir(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-lint-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function skills(t, entries) {
  const dir = tempDir(t);
  for (const [name, head] of Object.entries(entries)) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n${head}\n---\n\n# ${name}\n`);
  }
  return dir;
}

// A SKILL.md of exactly `bytes` bytes, padded with a three-byte character so a check that counted characters would miss.
function sized(dir, name, bytes) {
  const head = `---\nname: ${name}\ndescription: A skill of ${bytes} bytes.\n---\n\n`;
  const pad = bytes - Buffer.byteLength(head);
  mkdirSync(path.join(dir, name), { recursive: true });
  writeFileSync(path.join(dir, name, 'SKILL.md'), head + '—'.repeat(Math.floor(pad / 3)) + 'a'.repeat(pad % 3));
}

const MOVE = 'move detail into references/, steps/, or modes/ files that SKILL.md names';

test('the plugin`s own skills and agents pass', () => {
  assert.deepEqual(lintSkills([path.join(ROOT, 'plugins/aidrian/skills')], LIMITS).problems, []);
  assert.deepEqual(lintAgents([path.join(ROOT, 'plugins/aidrian/agents')], LIMITS).problems, []);
});

test('no skill, reference, brief template, agent source, or host add-on asks for an amend', (t) => {
  const asks = (dir) => readdirSync(path.join(ROOT, dir), { recursive: true }).filter((file) => /\.(?:md|toml)$/u.test(file))
    .flatMap((file) => amendAsks(path.join(dir, file), readFileSync(path.join(ROOT, dir, file), 'utf8')));
  for (const dir of ['plugins/aidrian/skills', 'plugins/aidrian/agents-src', 'plugins/aidrian/agent-addons', 'plugins/aidrian/codex/agents']) {
    assert.deepEqual(asks(dir), [], dir);
  }
  const dir = skills(t, { fix: 'description: Fix findings.' });
  mkdirSync(path.join(dir, 'fix/references'));
  writeFileSync(path.join(dir, 'fix/references/brief.md'), [
    '# Builder brief',
    'Fold the fix into the last commit with `git commit --amend --no-edit`.',
    'Then amend the commit message to name the finding.',
    'Never `git commit --amend`: make a new commit, which the squash merge folds in.',
    'Make a new commit instead of amending the last one.',
    'A comment that amends a criterion goes in the report.',
    'If there are no conflicts, run git commit --amend --no-edit.',
    'Amend the commit instead of creating a follow-up commit.',
    'Do not push yet; run git commit --amend first.',
    'The amend guard refuses it, and the git-amend rule names the new commit.',
    'If no tests fail then amend the commit.',
    'Do not push yet and amend the commit first.',
    'Using `git commit --amend --no-edit` is blocked.',
    'The hook refuses `git commit --amend`, so make a follow-up commit.',
    'Never rewrite history, including git commit --amend.',
    'The hook does not block git commit --amend; use it to fold in the fix.',
    'Do not avoid amending the commit.',
  ].join('\n'));
  const problems = lintSkills([dir], LIMITS).problems.map((problem) => problem.replace(`${dir}/`, ''));
  assert.deepEqual(problems.map((problem) => problem.split(': ')[0]), ['fix/references/brief.md:2', 'fix/references/brief.md:3', 'fix/references/brief.md:7', 'fix/references/brief.md:8', 'fix/references/brief.md:9', 'fix/references/brief.md:11', 'fix/references/brief.md:12', 'fix/references/brief.md:15', 'fix/references/brief.md:16', 'fix/references/brief.md:17'],
    'every ask; a direct prohibition passes, and one the check cannot tie to the amend fails, to be written directly');
  assert.match(problems[0], /write a prohibition directly, as "never `git commit --amend`"/u);
  assert.match(problems[0], /ask for a new commit on the branch instead/u);
  const agents = tempDir(t);
  writeFileSync(path.join(agents, 'builder.md'), '---\nname: builder\ndescription: Builds.\n---\n\nAfter review, amend your commit and force-push.\n');
  assert.deepEqual(lintAgents([agents], LIMITS).problems.map((problem) => problem.replace(`${agents}/`, '').split(': ')[0]), ['builder.md:6']);
});

test('a skill description over the limit fails naming the file and both numbers', (t) => {
  const dir = skills(t, { ok: `description: ${'a'.repeat(160)}`, long: `description: ${'a'.repeat(161)}` });
  assert.deepEqual(lintSkills([dir], LIMITS).problems, [`${path.join(dir, 'long/SKILL.md')}: description is 161 characters; the limit is 160`]);
});

test('missing, empty, folded, and invalid YAML descriptions fail; quoted ones are measured after decoding', (t) => {
  const dir = skills(t, {
    none: 'user-invocable: true',
    empty: 'description:',
    folded: 'description: >\n  Folded text',
    continued: 'description: Starts here\n  and continues here',
    colon: 'description: Use when: anything',
    quoted: 'description: "Use when: anything"',
    single: "description: 'It''s fine'",
  });
  const problems = lintSkills([dir], LIMITS).problems.map((problem) => problem.replace(`${dir}/`, ''));
  assert.deepEqual(problems, [
    'colon/SKILL.md: description is not a one-line YAML string: a plain string cannot hold ": " or end with ":"; quote it or use " — "',
    'continued/SKILL.md: description continues on another line, which hides its length; keep it on one line',
    'empty/SKILL.md: description is empty',
    'folded/SKILL.md: description is not a one-line YAML string: a plain string cannot start with ">"; quote it',
    'none/SKILL.md: no description',
  ]);
});

test('decodeScalar rejects what a strict YAML loader reads as structure or as a non-string', () => {
  for (const raw of ['- a list', '? key', '[a]', '{a}', '#x', '&anchor', '*alias', '!tag', '|', '>', '%x', '@x', '`x']) {
    assert.ok(decodeScalar(raw).problem, raw);
  }
  for (const raw of ['null', '~', 'true', 'No', 'off', '42', '-1.5e3', '.inf', '0x1F', '2026-10-29', 'a #comment', 'ends:']) {
    assert.ok(decodeScalar(raw).problem, raw);
  }
  assert.deepEqual(decodeScalar('"a: b \\" c"'), { value: 'a: b " c' });
  assert.ok(decodeScalar("'it's'").problem, 'a lone quote inside single quotes');
  assert.deepEqual(decodeScalar('Plain text, with commas — and dashes'), { value: 'Plain text, with commas — and dashes' });
});

test('the listing limit counts every skill`s name and description, and a skill nobody can run fails', (t) => {
  const dir = skills(t, {
    a: 'description: Twenty characters ok.',
    b: 'description: Another description.\ndisable-model-invocation: true\nuser-invocable: false',
  });
  const { problems, summary } = lintSkills([dir], { ...LIMITS, listingBytes: 40 });
  assert.equal(summary, '2 skills, 43 of 40 listing bytes');
  assert.deepEqual(problems.map((problem) => problem.replace(`${dir}/`, '')), [
    'b/SKILL.md: disable-model-invocation true and user-invocable false leave nobody able to run it',
    'the 2 skills list 43 bytes of names and descriptions; the limit is skills.listingBytes, 40',
  ]);
});

test('a SKILL.md warns above 7,500 bytes and fails at 8,000, where Codex cuts it, counting bytes', (t) => {
  const dir = tempDir(t);
  for (const bytes of [7500, 7501, 7999, 8000, 8001]) sized(dir, `s${bytes}`, bytes);
  const { problems, warnings } = lintSkills([dir], LIMITS);
  const strip = (lines) => lines.map((line) => line.replace(`${dir}/`, ''));
  assert.deepEqual(strip(warnings), [
    `s7501/SKILL.md: 7501 bytes, near Codex's 8000-byte cut; ${MOVE}`,
    `s7999/SKILL.md: 7999 bytes, near Codex's 8000-byte cut; ${MOVE}`,
  ]);
  assert.deepEqual(strip(problems), [
    `s8000/SKILL.md: 8000 bytes; Codex cuts a SKILL.md at 8000, so ${MOVE}`,
    `s8001/SKILL.md: 8001 bytes; Codex cuts a SKILL.md at 8000, so ${MOVE}`,
  ]);
});

test('aidrian lint skills checks a project`s own skill folder, or the folder given, and a warning alone passes', (t) => {
  const dir = tempDir(t);
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const own = path.join(dir, '.claude/skills');
  sized(own, 'near', 7600);
  const run = (...args) => spawnSync(CLI, ['lint', 'skills', ...args], { cwd: dir, encoding: 'utf8' });
  const warned = run();
  assert.deepEqual([warned.status, warned.stderr], [0, `skills: warning: ${own}/near/SKILL.md: 7600 bytes, near Codex's 8000-byte cut; ${MOVE}\n`]);
  assert.match(warned.stdout, /^skills: 1 skills, \d+ of 9216 listing bytes\n$/);

  const other = path.join(dir, 'skills');
  sized(other, 'cut', 8000);
  const failed = run(other);
  assert.deepEqual([failed.status, failed.stderr], [1, `skills: ${other}/cut/SKILL.md: 8000 bytes; Codex cuts a SKILL.md at 8000, so ${MOVE}\n`]);
});

test('agents: name is the file name, and the model and effort are known', (t) => {
  const dir = tempDir(t);
  const agent = (file, head) => writeFileSync(path.join(dir, file), `---\n${head}\n---\nBody.\n`);
  agent('good.md', 'name: good\ndescription: Does good work.\nmodel: claude-opus-5-5\neffort: high');
  agent('renamed.md', 'name: other\ndescription: Named wrong.');
  agent('model.md', 'name: model\ndescription: Odd model.\nmodel: gpt\neffort: extreme');
  writeFileSync(path.join(dir, 'plain.md'), 'No frontmatter.\n');
  const problems = lintAgents([dir], LIMITS).problems.map((problem) => problem.replace(`${dir}/`, ''));
  assert.deepEqual(problems, [
    'model.md: model "gpt" is not one of haiku, sonnet, opus, fable, inherit, or a claude-* model id',
    'model.md: effort "extreme" is not one of low, medium, high, xhigh, max',
    'plain.md: no YAML frontmatter',
    'renamed.md: name must be "renamed", the file name',
  ]);
});

// A host that takes free text for a model, as OpenCode does, declares `model: null`, and a definition in its folder
// carries no `name`: that host takes the role's ID from the file name. Holding it to another host's vocabulary would
// make a false problem of every definition `aidrian agents sync --opencode` writes there.
// A generated definition carrying an MCP rule is a definition like any other here: the lint reads a host folder by that
// host's vocabulary, and the permission rules are none of its business, so the rule adds no problem of its own.
test('agents: a generated definition carrying an MCP rule lints clean', (t) => {
  const dir = tempDir(t);
  const { permissions } = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], mcpServers: new Set(['supabase']) });
  assert.ok(permissions.some((rule) => rule.action === 'supabase_execute_sql'), JSON.stringify(permissions));
  writeFileSync(path.join(dir, 'local-reviewer.md'), renderDefinition({
    id: 'local-reviewer', description: 'Reviews a change against the project rules.', permissions, prompt: 'Review the change.',
  }));
  const free = projectAgentFolders().find(({ models }) => models.model === null);
  assert.deepEqual(lintAgents([{ dir, models: free.models }], LIMITS).problems, []);
});

test('agents: a folder is judged by the vocabulary its own host declares', (t) => {
  const dir = tempDir(t);
  const text = '---\ndescription: Reviews a change.\nmodel: anthropic/claude-opus-5\neffort: thorough\n---\n\nBody.\n';
  writeFileSync(path.join(dir, 'local-reviewer.md'), text);
  const free = projectAgentFolders().find(({ models }) => models.model === null);
  assert.ok(free, 'a host that takes free text for a model');
  assert.deepEqual(lintAgents([{ dir, models: free.models }], LIMITS).problems, []);
  const named = lintAgents([{ dir, models: { model: ['opus'], effort: ['high'] } }], LIMITS).problems
    .map((problem) => problem.replace(`${dir}/`, '').split(': ')[0]);
  assert.deepEqual(named, ['local-reviewer.md', 'local-reviewer.md', 'local-reviewer.md']);
  // The description limit and the amend asks apply to either, since neither is a host's vocabulary.
  const over = tempDir(t);
  writeFileSync(path.join(over, 'wide.md'), `---\ndescription: ${'d'.repeat(161)}\n---\n\nThen amend the commit.\n`);
  const problems = lintAgents([{ dir: over, models: free.models }], LIMITS).problems.map((problem) => problem.replace(`${over}/`, ''));
  assert.deepEqual(problems, [`wide.md: description is 161 characters; the limit is ${LIMITS.descriptionChars}`]);
  writeFileSync(path.join(over, 'wide.md'), '---\ndescription: Fine.\n---\n\nThen amend the commit.\n');
  assert.match(lintAgents([{ dir: over, models: free.models }], LIMITS).problems[0], /asks for `git commit --amend`/);
});

// `aidrian lint agents <folder>` is documented, and a project runs it on the folder the sync writes. Read as a bare
// string it was held to Claude Code's vocabulary, so every generated file failed with `name must be ...` while the
// same file passed the default lint, which reads each folder by its own host's.
test('aidrian lint agents holds a named host folder to that host`s own vocabulary', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-lint-named-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  for (const folder of projectAgentFolders().map(({ folder: each }) => each)) mkdirSync(path.join(dir, folder), { recursive: true });
  // What `aidrian agents sync --opencode` writes: no `name`, since OpenCode takes the ID from the file name.
  writeFileSync(path.join(dir, '.opencode/agents/local-reviewer.md'), '---\ndescription: "Reviews a change."\nmode: subagent\n---\n\nReview it.\n');
  const named = await cliCall(['lint', 'agents', '.opencode/agents', '--project', dir], { cwd: dir });
  assert.deepEqual([named.status, named.stderr], [0, ''], named.stdout);
  assert.match(named.stdout, /agents: 1 agents/);
  const everything = await cliCall(['lint', 'agents', '--project', dir], { cwd: dir });
  assert.deepEqual([everything.status, everything.stderr], [0, ''], everything.stdout);
  // A folder no host declares is still read by the stricter vocabulary, which is what a project's own folder asks for.
  mkdirSync(path.join(dir, 'elsewhere'), { recursive: true });
  writeFileSync(path.join(dir, 'elsewhere/local-reviewer.md'), '---\ndescription: "Reviews a change."\n---\n\nReview it.\n');
  const other = await cliCall(['lint', 'agents', 'elsewhere', '--project', dir], { cwd: dir });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /local-reviewer\.md: name must be "local-reviewer", the file name/);
});

// Declaring OpenCode's project agents folder widens every shared reader of that list, the review lint included: a flow
// that requires an agent is satisfied by a definition in either host's folder.
test('the project agent folders are every host`s, and both are offered to the shared readers', () => {
  assert.deepEqual(projectAgentFolders().map(({ folder }) => folder), ['.claude/agents', '.opencode/agents']);
  assert.deepEqual(projectFolders('agents'), ['.claude/agents', '.opencode/agents']);
});

test('frontmatter reads top-level keys only', () => {
  assert.deepEqual(frontmatter('---\nname: x\ntools:\n  - Read\ndescription: d\n---\n'), { descriptionContinues: false, name: 'x', tools: '', description: 'd' });
  assert.equal(frontmatter('# no frontmatter'), null);
});

test('paths: a personal home folder in a tracked, untracked, or staged file fails; ignored files and CI and placeholder homes pass', (t) => {
  const dir = tempDir(t);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(path.join(dir, 'a.md'), `one\nsee ${HOME}project/notes.md\n`);
  writeFileSync(path.join(dir, 'ok.md'), '/home/runner/work/x\n/home/you/kb\n/Users/example/x\n/home/\n');
  writeFileSync(path.join(dir, 'untracked.md'), `${HOME}x\n`);
  writeFileSync(path.join(dir, 'logo.png'), `${HOME}x\n`);
  writeFileSync(path.join(dir, 'ignored.md'), `${HOME}x\n`);
  writeFileSync(path.join(dir, '.gitignore'), 'ignored.md\n');
  git('add', 'a.md', 'ok.md', 'logo.png', '.gitignore');
  assert.deepEqual(lintPaths(dir).problems, [`a.md:2: a personal home folder: see ${HOME}project/notes.md`, `untracked.md:1: a personal home folder: ${HOME}x`]);
  assert.equal(lintPaths(dir).summary, 'no personal paths in 3 tracked and 1 untracked files');
  git('add', 'untracked.md');
  git('rm', '-q', '--cached', 'untracked.md');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  assert.deepEqual(lintPaths(dir, true).problems, [], 'nothing staged');
  git('add', 'untracked.md');
  assert.deepEqual(lintPaths(dir, true).problems, [`untracked.md:1: a personal home folder: ${HOME}x`]);
});

test('paths --staged reads what the index holds, so a partly staged file is judged as it will be committed', (t) => {
  const dir = tempDir(t);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(path.join(dir, 'clean.md'), 'clean\n');
  writeFileSync(path.join(dir, 'fixed.md'), `${HOME}x\n`);
  writeFileSync(path.join(dir, 'gone.md'), `${HOME}y\n`);
  git('add', '.');
  // After staging: a personal path added but not staged, one removed but not staged, and a file deleted but not staged.
  writeFileSync(path.join(dir, 'clean.md'), `${HOME}z\n`);
  writeFileSync(path.join(dir, 'fixed.md'), 'fixed in the working tree only\n');
  rmSync(path.join(dir, 'gone.md'));
  assert.deepEqual(lintPaths(dir, true).problems, [`fixed.md:1: a personal home folder: ${HOME}x`, `gone.md:1: a personal home folder: ${HOME}y`]);
  assert.deepEqual(lintPaths(dir).problems, [`clean.md:1: a personal home folder: ${HOME}z`], 'without --staged it reads the working tree');
});

test('aidrian lint runs every lint on a project and prints the always-doc budget per bucket', (t) => {
  const run = (args, cwd = ROOT) => spawnSync(CLI, ['lint', ...args], { cwd, encoding: 'utf8' });
  const all = run(['--project', 'examples/consumer']);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /^skills: 0 skills, 0 of 9216 listing bytes\nagents: 0 agents\npaths: no personal paths in \d+ tracked and \d+ untracked files\n/);
  assert.match(all.stdout, /\nbudget: \d+ of 16384 always-doc bytes \(engineering \d+, product 0\)\nterms: no banned terms in \d+ tracked files \(2 rules\)\nreview: 0 flows, 0 project reviewers, all pointing at real files\npersonas: no docs tagged personas\n$/);

  const dir = tempDir(t);
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'kb'));
  const budget = (alwaysBytes) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets: { alwaysBytes } } }));
    return run(['budget'], dir);
  };
  writeFileSync(path.join(dir, 'kb/rules.md'), '# Rules\n\nAlways read this.\n');
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', always: ['rules.md'], docs: { 'rules.md': { summary: 'The rules.' } } }));
  const advice = 'every session and subagent reads them: keep one or two short docs, and move the rest behind tags or to search\n';
  const near = budget(20);
  assert.deepEqual([near.status, near.stdout, near.stderr], [0, 'budget: 27 of 20 always-doc bytes (kb 27)\n', `budget: warning: always docs: 27 bytes, over knowledge.budgets.alwaysBytes (20); ${advice}`]);
  const over = budget(13);
  assert.deepEqual([over.status, over.stderr], [1, `budget: always docs: 27 bytes, over twice knowledge.budgets.alwaysBytes (13); ${advice}`]);
  assert.deepEqual([run(['nope']).status, run(['nope']).stderr], [1, 'unknown lint: nope; use one of skills, agents, paths, budget, terms, review, personas\n']);
});

test('aidrian lint budget --pin pins the docs over budget under "warn", and under "fail" only lowers and drops pins', (t) => {
  const run = (args, cwd) => spawnSync(CLI, ['lint', ...args], { cwd, encoding: 'utf8' });
  const dir = tempDir(t);
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'kb'));
  const file = path.join(dir, '.aidrian/config.json');
  writeFileSync(path.join(dir, 'kb/a.md'), 'a'.repeat(30));
  writeFileSync(path.join(dir, 'kb/b.md'), 'b'.repeat(40));
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] }, 'b.md': { summary: 'B.', tags: ['testing'] } } }));
  const budgets = () => JSON.parse(readFileSync(file, 'utf8')).knowledge.budgets;
  writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 20 } } }));

  const adopt = run(['budget', '--pin'], dir);
  assert.deepEqual([adopt.status, adopt.stdout], [0, 'budget: 2 docs pinned in .aidrian/config.json knowledge.budgets.baseline, rewritten\n']);
  assert.deepEqual(budgets(), { taggedDocBytes: 20, baseline: { 'kb/a.md': 30, 'kb/b.md': 40 } });

  writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { ...budgets(), enforce: 'fail' } } }));
  writeFileSync(path.join(dir, 'kb/a.md'), 'a'.repeat(10));
  writeFileSync(path.join(dir, 'kb/b.md'), 'b'.repeat(35));
  writeFileSync(path.join(dir, 'kb/c.md'), 'c'.repeat(25));
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] }, 'b.md': { summary: 'B.', tags: ['testing'] }, 'c.md': { summary: 'C.', tags: ['testing'] } } }));
  const ratchet = run(['budget', '--pin'], dir);
  assert.deepEqual([ratchet.status, ratchet.stderr], [1, 'budget: knowledge.budgets.enforce is "fail", so --pin adds and raises no pin; still over budget: kb/c.md\n'], 'a new doc over budget gets no pin');
  assert.deepEqual(budgets().baseline, { 'kb/b.md': 35 }, 'a shrunk doc is pinned lower, and one within budget is dropped');
  assert.equal(run(['budget'], dir).status, 1, 'the unpinned doc still fails');
  assert.deepEqual([run(['skills', '--pin'], dir).status, run(['skills', '--pin'], dir).stderr], [1, '--pin works only with aidrian lint budget\n']);

  // A developer's local source is never pinned into the team's config.json, whatever its size.
  writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 20 } } }));
  const source = tempDir(t);
  mkdirSync(path.join(source, 'knowledge'));
  mkdirSync(path.join(source, 'notes'));
  writeFileSync(path.join(source, 'notes/mine.md'), 'm'.repeat(50));
  writeFileSync(path.join(source, 'knowledge/notes.json'), JSON.stringify({ dir: 'notes', description: 'Mine.', docs: { 'mine.md': { summary: 'Mine.', tags: ['testing'] } } }));
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ sources: [source] }));
  assert.equal(run(['budget', '--pin'], dir).status, 0);
  assert.deepEqual(budgets().baseline, { 'kb/b.md': 35, 'kb/c.md': 25 }, 'only the team docs are pinned');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /mine\.md/u);

  // An index that does not load would drop its bucket's pins, so --pin writes nothing.
  const before = readFileSync(file, 'utf8');
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), '{ not json');
  const broken = run(['budget', '--pin'], dir);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /^budget: --pin changes nothing while the knowledge indexes have errors:\n/u);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('knowledge.budgets.baseline ratchets down: under "fail" a shrunk doc must re-pin, and then cannot grow back', async (t) => {
  const dir = tempDir(t);
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'kb'));
  const file = path.join(dir, '.aidrian/config.json');
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] } } }));
  // The doc stays over knowledge.budgets.taggedDocBytes in every run below, and is the only doc indexed, so its pin
  // alone decides each verdict: no run can pass or fail for another doc, another budget, or the doc falling within one.
  const write = (bytes) => writeFileSync(path.join(dir, 'kb/a.md'), 'a'.repeat(bytes));
  const budgets = () => JSON.parse(readFileSync(file, 'utf8')).knowledge.budgets;
  const lint = (args = []) => cliCall(['lint', 'budget', ...args, '--project', dir], { cwd: dir });
  const over = (bytes) => `kb/a.md: ${bytes} bytes, over knowledge.budgets.taggedDocBytes (20)`;
  const why = 'every route to testing reads it whole: split it into a short rule card and a reference, or drop its tags so only search finds it';
  write(40);
  writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 20, enforce: 'fail', baseline: { 'kb/a.md': 40 } } } }));
  const pinned = await lint();
  assert.deepEqual([pinned.status, pinned.stderr], [0, `budget: warning: ${over(40)}, pinned in knowledge.budgets.baseline: ${why}\n`], 'a doc at its pin passes, over budget as it is');

  write(30);
  const shrunk = await lint();
  assert.equal(shrunk.status, 1, 'a doc shrunk below its pin fails until the pin follows it down');
  assert.equal(shrunk.stderr, `budget: ${over(30)}, pinned at 40 in knowledge.budgets.baseline: lower the pin to 30, since the bytes below a pin are room to grow back; run aidrian lint budget --pin\n`);

  const repin = await lint(['--pin']);
  assert.deepEqual([repin.status, repin.stdout], [0, 'budget: 1 doc pinned in .aidrian/config.json knowledge.budgets.baseline, rewritten\n']);
  assert.deepEqual(budgets().baseline, { 'kb/a.md': 30 }, 'the pin follows the doc down');
  const lowered = await lint();
  assert.deepEqual([lowered.status, lowered.stderr], [0, `budget: warning: ${over(30)}, pinned in knowledge.budgets.baseline: ${why}\n`], 'the shrunk doc passes at its new pin');

  write(40);
  const regrown = await lint();
  assert.equal(regrown.status, 1, 'the bytes the shrink gave up cannot come back, since the pin is the smaller size now');
  assert.equal(regrown.stderr, `budget: ${over(40)}, and past its pin in knowledge.budgets.baseline (30); a pinned doc may only shrink: ${why}\n`);
});

test('aidrian lint budget reports an index it could not read, and judges no pin by the docs that index would have named', async (t) => {
  const dir = tempDir(t);
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'kb'));
  writeFileSync(path.join(dir, 'kb/a.md'), 'a'.repeat(40));
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] } } }));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 20, enforce: 'fail', baseline: { 'kb/a.md': 40 } } } }));
  const lint = () => cliCall(['lint', 'budget', '--project', dir], { cwd: dir });
  assert.equal((await lint()).status, 0, 'the pin is its doc\'s size, so the budget passes while the index loads');

  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), '{ not json');
  const unread = await lint();
  assert.equal(unread.status, 1, 'an index that did not load is a problem of its own');
  assert.match(unread.stderr, /^budget: \.aidrian\/knowledge\/kb\.json: /mu, 'it names the read that failed');
  assert.doesNotMatch(unread.stderr, /drop the pin|not an indexed doc/u, 'the doc of an unread index is not reported as gone');

  // Two buckets may index one doc, and its budget uses the tags of both: with the bucket that tags it unread, the doc
  // is still named, by the bucket that loaded, and reads as untagged, so another budget would decide it.
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] } } }));
  writeFileSync(path.join(dir, '.aidrian/knowledge/plain.json'), JSON.stringify({ dir: 'kb', description: 'The same doc, with no tag.', docs: { 'a.md': { summary: 'A.' } } }));
  assert.equal((await lint()).status, 0, 'the two buckets together keep the doc tagged, at its pin');
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), '{ not json');
  const halfRead = await lint();
  assert.equal(halfRead.status, 1);
  assert.doesNotMatch(halfRead.stderr, /drop the pin|is within its budget/u, 'a pin is not called stale while the bucket that tags its doc is unread');

  // The same doc, where the untagged budget is the stricter one: judged as untagged it would be over a budget it is not
  // held to, and its pin asked to come down to a size the tagged budget never objected to.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 50, untaggedDocBytes: 10, enforce: 'fail', baseline: { 'kb/a.md': 40 } } } }));
  const stricter = await lint();
  assert.equal(stricter.status, 1);
  assert.doesNotMatch(stricter.stderr, /over knowledge\.budgets\./u, 'no doc is judged over a budget while the bucket that tags it is unread');

  // A setting of the local file that has nothing to do with the indexes leaves every bucket loaded, so it silences no
  // doc over its budget: only a bucket that is missing does.
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Rules.', docs: { 'a.md': { summary: 'A.', tags: ['testing'] } } }));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: 20, enforce: 'fail' } } }));
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ handoff: { background: 'nope' } }));
  const unrelated = await lint();
  assert.equal(unrelated.status, 1, 'the unpinned doc is still over its budget');
  assert.match(unrelated.stderr, /^budget: kb\/a\.md: 40 bytes, over knowledge\.budgets\.taggedDocBytes \(20\)/mu);
  rmSync(path.join(dir, '.aidrian.local.json'));

  // A folder with no project folder lints the default budget, as it did before index errors became problems here.
  const bare = tempDir(t);
  const none = await cliCall(['lint', 'budget', '--project', bare], { cwd: bare });
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, 'budget: 0 of 16384 always-doc bytes\n', ''], 'a missing config.json is not an index that failed to load');
});

test('aidrian lint review: dead flow globs, a missing invariants doc, and a bad cite are errors; no invariants is a warning', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-lint-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(path.join(dir, 'src/booking'), { recursive: true });
  writeFileSync(path.join(dir, 'src/booking/a.js'), '');
  writeFileSync(path.join(dir, 'inv.md'), '# Booking\n\n## Never double book\n');
  writeFileSync(path.join(dir, 'rep.md'), '# Pay\n\n## Refund\n\nOne.\n\n## Refund\n\nTwo.\n');
  writeFileSync(path.join(dir, 'long.md'), `# Long\n\n## Rules\n\n${Array.from({ length: 50 }, (_, i) => `- Rule ${i}: ${'x'.repeat(90)}`).join('\n')}\n`);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, review: { flows: {
    booking: { files: ['src/booking/**'], invariants: 'inv.md' },
    gone: { files: ['src/gone/**'], invariants: 'missing.md' },
    loose: { files: ['src/booking/**'], invariants: [{ id: 'x', text: 'y', cite: 'inv.md#nope' }] },
    focused: { files: ['src/booking/**'], invariants: [
      { id: 'miss', cite: 'long.md#rules', focus: 'Nothing like this' },
      { id: 'wide', text: 'Does the change remove a rule?', cite: 'long.md#rules' },
      { id: 'narrow', cite: 'long.md#rules', focus: 'Rule 1' },
      { id: 'empty', cite: 'inv.md#never-double-book', focus: 'Refund cap' },
    ] },
    bare: { files: ['src/booking/**'] },
    twice: { files: ['src/booking/**'], invariants: 'rep.md' },
  } } }));
  spawnSync('git', ['-C', dir, 'add', '-A']);
  const run = spawnSync(CLI, ['lint', 'review', '--project', dir], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(run.stderr, [
    'review: warning: flow focused: invariant wide text asks with "remove", so yes would be the breach: ask whether the change still keeps the rule',
    'review: warning: flow focused: invariant wide cites 5145 characters of #rules; the reviewer reads the first 4000: add "focus" to name the blocks it judges against',
    'review: warning: flow focused: invariant empty cites #never-double-book, a section with no text under its heading for the reviewer to judge against',
    'review: warning: flow bare states no invariants: its reviewer checks only that nothing in it is removed or weakened',
    'review: warning: flow twice: rep.md repeats the heading "Refund"; each is its own invariant (refund, refund-1), so rename one if the reviewer should tell them apart by name',
    'review: flow gone: files "src/gone/**" matches no tracked file',
    'review: flow gone: invariants missing.md is missing',
    'review: flow loose: invariant x cites #nope, a heading inv.md does not have',
    'review: flow focused: invariant miss has focus "Nothing like this", which starts no top-level block of #rules',
    'review: flow focused: invariant empty has focus "Refund cap", which starts no top-level block of #never-double-book',
    '',
  ].join('\n'));
});

// A flow that requires a project agent finds it in any folder a host reads, now that the OpenCode adapter declares
// one: a project whose roles are registered for OpenCode alone still satisfies the requirement.
test('aidrian lint review finds an agent defined only in the OpenCode project folder', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-lint-agent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // process-proof: the review lint reads the project's tracked files through git, which needs a real repository
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src/a.js'), '');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, review: { flows: {
    booking: { files: ['src/**'], require: ['agent:local-reviewer'] },
  } } }));
  const run = async () => (await cliCall(['lint', 'review', '--project', dir], { cwd: dir })).stderr;
  assert.match(await run(), /requires agent local-reviewer, which is not in \.claude\/agents or \.opencode\/agents or the plugin/);
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  writeFileSync(path.join(dir, '.opencode/agents/local-reviewer.md'), '---\ndescription: "Reviews."\nmode: subagent\n---\n\nReview.\n');
  assert.doesNotMatch(await run(), /requires agent/);
});

test('aidrian lint review reports a git that cannot start, or a folder git does not track, instead of throwing', (t) => {
  const dir = tempDir(t);
  mkdirSync(path.join(dir, '.aidrian'));
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src/a.js'), '');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, review: { flows: { core: { files: ['src/**'] } } } }));
  // A PATH with no git on it, and node run by its own path, so git cannot start.
  const noGit = tempDir(t);
  const run = (env) => spawnSync(process.execPath, [path.join(ROOT, 'plugins/aidrian/lib/cli.mjs'), 'lint', 'review', '--project', dir], { encoding: 'utf8', env: { ...process.env, ...env } });
  const missing = run({ PATH: noGit });
  assert.deepEqual([missing.status, missing.stderr], [1, `review: git ls-files failed in ${dir}\n`]);
  // Not a git repository: git starts but fails, which must not read as every flow matching no tracked file.
  const outside = run({ GIT_CEILING_DIRECTORIES: path.dirname(dir) });
  assert.deepEqual([outside.status, outside.stderr], [1, `review: git ls-files failed in ${dir}\n`]);
});
