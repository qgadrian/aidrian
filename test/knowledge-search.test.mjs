import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadKnowledge as loadKnowledgeOf, searchKnowledge } from '../plugins/aidrian/lib/knowledge.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian-knowledge');

const AIDRIAN = path.join(ROOT, 'plugins/aidrian/bin/aidrian');

const run = (args, cwd = EXAMPLE) => spawnSync(CLI, args, { cwd, encoding: 'utf8' });
const loadKnowledge = (dir) => loadKnowledgeOf(findProject(dir));
const paths = (stdout) => stdout.trim().split('\n').map((line) => line.split('\t')[0]);

test('search ranks tag hits above path and summary hits, and keeps bucket order on a tie', () => {
  const { buckets } = loadKnowledge(EXAMPLE);
  // "product": tag (2) on both product docs, plus path (1) on both, plus summary (1) on branches-and-reviews.
  const hits = searchKnowledge(buckets, ['product']);
  assert.deepEqual(hits.map((hit) => [hit.path, hit.score]), [
    ['docs/knowledge/product/product-rules.md', 3],
    ['docs/knowledge/product/sharing.md', 3],
    ['docs/knowledge/engineering/branches-and-reviews.md', 1],
  ]);
  // Words are lowercased, and a quoted phrase counts word by word.
  assert.deepEqual(searchKnowledge(buckets, ['SHARING rules']).map((hit) => [hit.path, hit.score]), [
    ['docs/knowledge/product/sharing.md', 3],
    ['docs/knowledge/engineering/working-agreement.md', 1],
    ['docs/knowledge/product/product-rules.md', 1],
  ]);
});

test('search ranks a doc that matches every word above docs that match one word in more places', () => {
  const doc = (path, summary, tags = []) => ({ path, summary, tags });
  // Bucket order puts the one-word docs first; each scores 2 (path + summary), the all-words doc scores 2 too.
  const buckets = [
    { id: 'a', docs: [
      doc('docs/keys/api-keys.md', 'Rotating API keys.'),
      doc('docs/keys/ssh-keys.md', 'Where SSH keys live.'),
      doc('docs/translation/glossary.md', 'The translation glossary.'),
      doc('docs/keys/signing-keys.md', 'Signing keys for releases.'),
      doc('docs/keys/license-keys.md', 'License keys for customers.'),
    ] },
    { id: 'b', docs: [doc('docs/shared/i18n.md', 'Adding translation keys and namespaces.')] },
  ];
  const hits = searchKnowledge(buckets, ['translation keys']);
  assert.equal(hits[0].path, 'docs/shared/i18n.md');
  assert.deepEqual([hits[0].matched, hits[0].score], [2, 2]);
  // Below it, docs matching one word keep the weighted score, then bucket order.
  assert.deepEqual(hits.slice(1).map((hit) => [hit.path, hit.matched, hit.score]), [
    ['docs/keys/api-keys.md', 1, 2],
    ['docs/keys/ssh-keys.md', 1, 2],
    ['docs/translation/glossary.md', 1, 2],
    ['docs/keys/signing-keys.md', 1, 2],
    ['docs/keys/license-keys.md', 1, 2],
  ]);
  // A repeated word counts once toward the distinct words matched, and a tag hit still outweighs path and summary.
  const tagged = [{ id: 'c', docs: [doc('docs/x.md', 'About keys.'), doc('docs/y.md', 'Other.', ['keys'])] }];
  assert.deepEqual(searchKnowledge(tagged, ['keys', 'keys']).map((hit) => [hit.path, hit.matched, hit.score]), [
    ['docs/y.md', 1, 4],
    ['docs/x.md', 1, 2],
  ]);
});

test('search prints path and summary for the best 8, --all prints every hit, and no hit exits 1', () => {
  const top = run(['search', 'docs']);
  assert.equal(top.status, 0);
  assert.equal(top.stdout.trim().split('\n').length, 8);
  assert.equal(
    top.stdout.split('\n')[0],
    'docs/knowledge/engineering/docs-ownership.md\tWho owns each docs folder, and when docs change with the code.',
  );

  const limited = searchKnowledge(loadKnowledge(EXAMPLE).buckets, ['e'], 3);
  assert.equal(limited.length, 3);
  assert.equal(paths(run(['search', 'e', '--all']).stdout).length, 8);

  const none = run(['search', 'zebra']);
  assert.deepEqual([none.status, none.stdout, none.stderr], [1, '', 'no match\n']);

  // A word after `--` may start with "-", as an option's name does; before it, such a word is an unknown option.
  assert.deepEqual(paths(run(['search', '--', '-ownership']).stdout), ['docs/knowledge/engineering/docs-ownership.md']);
  assert.match(run(['search', '-ownership']).stderr, /unknown option: -ownership/u);
});

test('search needs a word, and --all belongs to search only', () => {
  const cases = [
    [['search'], /search needs at least one word/],
    [['route', 'testing', '--all'], /unknown option: --all/],
  ];
  for (const [args, expected] of cases) {
    const { status, stderr } = run(args);
    assert.equal(status, 1, args.join(' '));
    assert.match(stderr, expected);
  }
});

test('index prints every doc as path, comma-separated tags, and summary', () => {
  const { status, stdout } = run(['index']);
  assert.equal(status, 0);
  const rows = stdout.trim().split('\n').map((line) => line.split('\t'));
  assert.equal(rows.length, 8);
  assert.ok(rows.every((row) => row.length === 3));
  assert.deepEqual(rows[0], [
    'docs/knowledge/engineering/working-agreement.md',
    '',
    'Rules for every agent and session: read before changing, keep changes small, ship tests and docs with behavior, no secrets.',
  ]);
  assert.deepEqual(rows[2].slice(0, 2), ['docs/knowledge/engineering/testing.md', 'testing']);

  // --json answers a reader that has to resolve those paths: the root they are numbered from, and
  // the same docs in the same order, without the tags, the summaries or a local source's column.
  // process-proof: only the command itself shows that the flag reaches the project it was given.
  const asJson = run(['index', '--json']);
  assert.equal(asJson.status, 0, asJson.stderr);
  const index = JSON.parse(asJson.stdout);
  assert.equal(index.root, EXAMPLE);
  assert.deepEqual(index.docs, rows.map((row) => row[0]));

  // The root is the project's, not the folder the command was pointed at: asked about a subfolder,
  // from outside the project, it still names the root its paths are numbered from.
  // process-proof: only the command itself resolves the project above the folder it was given.
  const below = run(['index', '--json', '--project', path.join(EXAMPLE, 'docs')], ROOT);
  assert.equal(below.status, 0, below.stderr);
  assert.deepEqual(JSON.parse(below.stdout), index);
});

test('init and check count one doc and one bucket in the singular', (t) => {
  const project = tempProject(t);
  const { stdout } = run(['init', 'other/guides'], project);
  assert.match(stdout, /^wrote \.aidrian\/knowledge\/guides\.json: 1 doc in other\/guides, each with/);
  const check = spawnSync(AIDRIAN, ['check'], { cwd: project, encoding: 'utf8' });
  assert.equal(check.stdout.split('\n')[0], 'ok: .aidrian (1 bucket, 1 doc)');
});

test('route and tags say so on stderr when no doc carries a tag yet, and still exit 0', (t) => {
  const project = tempProject(t);
  const empty = [run(['route', 'testing'], project), run(['tags'], project)];
  assert.deepEqual(empty.map(({ status, stdout, stderr }) => [status, stdout, stderr]), [
    [0, '', 'no docs tagged testing, and no "always" docs\n'],
    [0, '', 'no tags in use yet: add tags to the docs in the knowledge indexes\n'],
  ]);
  const always = run(['route', 'e2e']);
  assert.deepEqual([always.status, always.stdout, always.stderr], [0, 'docs/knowledge/engineering/working-agreement.md\n', 'no docs tagged e2e; printed only the "always" docs\n']);
  assert.equal(run(['route', 'testing']).stderr, '', 'a tag some doc carries prints no note');
});

test('init drafts an index for a folder of docs in the project folder, and the result passes check', (t) => {
  const project = tempProject(t);
  const { status, stdout } = run(['init', 'docs/'], path.join(project, 'docs/guides'));
  assert.equal(status, 0);
  assert.equal(
    stdout,
    'wrote .aidrian/knowledge/docs.json: 4 docs in docs, each with a drafted summary and no tags\n' +
      'next: correct the summaries, add tags and "always" docs, then run aidrian check\n',
  );
  assert.deepEqual(JSON.parse(readFileSync(path.join(project, '.aidrian/knowledge/docs.json'), 'utf8')), {
    dir: 'docs',
    description: 'Docs in docs.',
    always: [],
    docs: {
      'README.md': { summary: 'Getting started: Install the app with `npm ci`.', tags: [] },
      'guides/deploys.md': { summary: 'Deploys: Every deploy goes through CI.', tags: [] },
      // Cut to 160 characters, the last one an ellipsis.
      'guides/long.md': { summary: `${'word '.repeat(31)}word…`, tags: [] },
      'guides/untitled.md': { summary: 'untitled', tags: [] },
    },
  });
  const check = spawnSync(AIDRIAN, ['check'], { cwd: project, encoding: 'utf8' });
  // The draft passes, and check names what is left to write: the description and the tags.
  assert.deepEqual([check.status, check.stdout.split('\n')[0], check.stderr], [0, 'ok: .aidrian (1 bucket, 4 docs)', [
    'warning: .aidrian/knowledge/docs.json: "description" is still the placeholder "Docs in docs."; say what the bucket covers',
    'note: 4 of 4 docs have no tags; no agent routes to them',
    '',
  ].join('\n')]);
});

test('init names the index after the folder, and never overwrites one', (t) => {
  const project = tempProject(t);
  assert.equal(run(['init', 'docs/guides'], project).status, 0);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(project, '.aidrian/knowledge/guides.json'), 'utf8')).docs), [
    'deploys.md',
    'long.md',
    'untitled.md',
  ]);
  const again = run(['init', 'other/guides'], project);
  assert.deepEqual([again.status, again.stderr], [1, '.aidrian/knowledge/guides.json already exists; edit it instead\n']);
});

test('init writes no index through a knowledge folder that links outside the project', (t) => {
  const project = tempProject(t);
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  rmSync(path.join(project, '.aidrian/knowledge'), { recursive: true });
  symlinkSync(outside, path.join(project, '.aidrian/knowledge'));
  const { status, stderr } = run(['init', 'docs'], project);
  assert.deepEqual([status, stderr], [1, '.aidrian/knowledge/docs.json: links outside the project; nothing was written\n']);
  assert.deepEqual(readdirSync(outside), []);
});

test('init never reads a doc that links outside the folder: it leaves the doc out and names it', (t) => {
  const project = tempProject(t);
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, 'secret.md'), '# Secret\n\nThe token is hunter2.\n');
  symlinkSync(path.join(outside, 'secret.md'), path.join(project, 'docs/guides/secret.md'));
  // Inside the project, but outside the folder: still not the bucket's to read.
  symlinkSync('../../other/guides/more.md', path.join(project, 'docs/guides/more.md'));
  symlinkSync('missing.md', path.join(project, 'docs/guides/broken.md'));
  symlinkSync('deploys.md', path.join(project, 'docs/guides/deploys-link.md'));
  const { status, stdout, stderr } = run(['init', 'docs/guides'], project);
  assert.equal(status, 0);
  assert.equal(stderr, [
    'docs/guides/broken.md: links outside docs/guides; left out',
    'docs/guides/more.md: links outside docs/guides; left out',
    'docs/guides/secret.md: links outside docs/guides; left out',
    '',
  ].join('\n'));
  assert.match(stdout, /^wrote \.aidrian\/knowledge\/guides\.json: 4 docs in docs\/guides,/);
  const index = readFileSync(path.join(project, '.aidrian/knowledge/guides.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(index).docs), ['deploys-link.md', 'deploys.md', 'long.md', 'untitled.md'], 'a link inside the folder stays');
  assert.doesNotMatch(index, /hunter2|Secret|More/);

  mkdirSync(path.join(project, 'linked'));
  symlinkSync(path.join(outside, 'secret.md'), path.join(project, 'linked/secret.md'));
  const none = run(['init', 'linked'], project);
  assert.deepEqual([none.status, none.stderr], [1, 'linked/secret.md: links outside linked; left out\nlinked: has no .md files\n']);
  assert.deepEqual(readdirSync(path.join(project, '.aidrian/knowledge')), ['guides.json']);
});

test('init needs a project, and refuses a folder outside it, a missing folder, a folder with no docs, and a wrong argument count', (t) => {
  const project = tempProject(t);
  mkdirSync(path.join(project, 'empty'));
  const cases = [
    [['init', '../elsewhere'], /^\.\.\/elsewhere: must be a folder inside the project\n$/],
    [['init', 'nope'], /^nope: no such folder in the project; create it and add your docs \(mkdir nope\), or pass the folder that holds them\n$/],
    [['init', 'docs/README.md'], /^docs\/README\.md: must be a folder inside the project\n$/],
    [['init', 'empty'], /^empty: has no \.md files\n$/],
    [['init'], /init needs one folder/],
    [['init', 'docs', 'more'], /init needs one folder/],
  ];
  for (const [args, expected] of cases) {
    const { status, stderr } = run(args, project);
    assert.equal(status, 1, args.join(' '));
    assert.match(stderr, expected);
  }
  rmSync(path.join(project, '.aidrian'), { recursive: true });
  const none = run(['init', 'docs'], project);
  assert.deepEqual([none.status, none.stderr], [1, `no project folder at or above ${project}; run aidrian init\n`]);
});

test('a doc from a local source prints its absolute path and, last, its source; check counts each source', (t) => {
  const project = tempProject(t);
  assert.equal(run(['init', 'docs'], project).status, 0);
  const source = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-source-')));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  mkdirSync(path.join(source, 'knowledge'));
  mkdirSync(path.join(source, 'notes'));
  writeFileSync(path.join(source, 'notes/deploy-habits.md'), '# Deploy habits\n');
  const docs = { 'deploy-habits.md': { summary: 'How I check a deploy.', tags: ['testing'] } };
  writeFileSync(path.join(source, 'knowledge/personal.json'), JSON.stringify({ dir: 'notes', description: 'Mine.', always: [], docs }));
  writeFileSync(path.join(project, '.aidrian.local.json'), JSON.stringify({ sources: [source] }));
  const habits = path.join(source, 'notes/deploy-habits.md');

  assert.equal(run(['route', 'testing'], project).stdout, `${habits}\t${source}\n`);
  assert.equal(run(['search', 'deploy'], project).stdout, `docs/guides/deploys.md\tDeploys: Every deploy goes through CI.\n${habits}\tHow I check a deploy.\t${source}\n`);
  assert.equal(run(['index'], project).stdout.trim().split('\n').at(-1), `${habits}\ttesting\tHow I check a deploy.\t${source}`);
  const check = spawnSync(AIDRIAN, ['check'], { cwd: project, encoding: 'utf8' });
  assert.deepEqual([check.status, check.stdout.split('\n')[0]], [0, `ok: .aidrian (1 bucket, 4 docs), ${source} (1 bucket, 1 doc)`]);

  renameSync(path.join(source, 'knowledge/personal.json'), path.join(source, 'knowledge/docs.json'));
  const clash = spawnSync(AIDRIAN, ['check'], { cwd: project, encoding: 'utf8' });
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, new RegExp(`\n${source}/knowledge/docs\\.json: bucket "docs" is already defined by \\.aidrian/knowledge/docs\\.json\n$`));
  assert.equal(run(['route', 'testing'], project).status, 1);
});

test('no index names a doc whose file name holds a tab or a line break, so every row of route, search and index is one line', (t) => {
  const project = tempProject(t);
  // Such a name is what would split one doc's row into fields and rows a reader cannot tell from real ones, and a
  // session opens the path it reads there, so the index refuses the name rather than the output disguising it.
  const index = path.join(project, '.aidrian/knowledge/docs.json');
  const entry = (summary) => ({ summary, tags: ['testing'] });
  const raw = { dir: 'docs', description: 'The docs.', always: [], docs: { 'guides/deploys.md': entry('Deploys.'), 'guides/long.md': entry('Long.'), 'guides/untitled.md': entry('Untitled.') } };
  writeFileSync(index, JSON.stringify(raw));
  // process-proof: the rows a session reads are this command's own stdout, one line a doc.
  const rows = (args) => run(args, project).stdout.trim().split('\n').filter(Boolean);
  const before = { route: rows(['route', 'testing']), index: rows(['index']) };
  assert.equal(before.route.length, 3, 'the project starts with three docs no name can split');
  writeFileSync(path.join(project, 'docs/guides/a\tb\nc.md'), '# Habits\n');
  raw.docs['guides/a\tb\nc.md'] = { summary: 'Habits.', tags: ['testing'] };
  writeFileSync(index, JSON.stringify(raw));
  // process-proof: the refusal a session meets is this command's own exit code and stderr.
  const refused = run(['route', 'testing'], project);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /docs\.json: "docs": "docs\/guides\/a\\tb\\nc\.md" has a control character in its name, which every command that lists docs would write into a line of its own: rename the file/u);
  assert.equal(refused.stdout, '', 'and it prints no row at all');
  // Renaming the file is the way on, and every row is then one line again, as it was.
  renameSync(path.join(project, 'docs/guides/a\tb\nc.md'), path.join(project, 'docs/guides/abc.md'));
  raw.docs['guides/abc.md'] = raw.docs['guides/a\tb\nc.md'];
  delete raw.docs['guides/a\tb\nc.md'];
  writeFileSync(index, JSON.stringify(raw));
  assert.deepEqual(rows(['route', 'testing']), [...before.route, 'docs/guides/abc.md'], 'one line a doc');
  assert.deepEqual(rows(['index']).length, before.index.length + 1);
  assert.equal(readFileSync(path.join(project, rows(['route', 'testing']).at(-1)), 'utf8'), '# Habits\n', 'and the routed path opens the file');
});

test('a copy of this plugin under a folder whose name holds a tab routes no default doc: route and coverage both refuse', (t) => {
  const project = tempProject(t);
  const entry = (summary, tags = []) => ({ summary, tags });
  const docs = { 'guides/deploys.md': entry('Deploys.', ['code_style']), 'guides/long.md': entry('Long.'), 'guides/untitled.md': entry('Untitled.'), 'README.md': entry('Start.') };
  writeFileSync(path.join(project, '.aidrian/knowledge/docs.json'), JSON.stringify({ dir: 'docs', description: 'The docs.', always: [], docs }));
  // The path of the plugin's own code-style doc comes from where the plugin is installed, which a run cannot change, so
  // the case installs a copy of what the commands read under such a folder: only that folder differs from this one.
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-install-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const installed = path.join(home, 'plug\tin');
  for (const rel of ['bin', 'lib', 'skills/knowledge']) {
    mkdirSync(path.join(installed, path.dirname(rel)), { recursive: true });
    cpSync(path.join(ROOT, 'plugins/aidrian', rel), path.join(installed, rel), { recursive: true });
  }
  // process-proof: the install the commands read is resolved from the binary's own folder, so only this copy's binary has it.
  const copied = (args) => spawnSync(path.join(installed, 'bin/aidrian-knowledge'), args, { cwd: project, encoding: 'utf8', input: '{"loaded_docs":[]}' });
  // process-proof: route's own exit code, and that its path stream stays empty, are read from the copy under that folder.
  const routed = copied(['route', 'code_style']);
  assert.equal(routed.status, 1, routed.stdout);
  assert.match(routed.stderr, /this plugin's own code_style doc is left out: it is installed at "[^"]*plug\\tin[^"]*code-style\.md", whose name has a control character/u);
  assert.equal(routed.stdout, '', 'and it prints no part of the route');
  // process-proof: the JSON a session's reader parses is what the same copy writes on stdout for coverage.
  const covered = copied(['coverage', 'code_style']);
  assert.deepEqual([covered.status, JSON.parse(covered.stdout)], [2, { status: 'error', reason: 'invalid input or unresolved project' }], 'coverage says error, never covered');
});

// A project with a docs folder, an empty project folder, and the .gitignore lines `aidrian init` writes.
function tempProject(t) {
  const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-init-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  assert.equal(spawnSync(AIDRIAN, ['init'], { cwd: project }).status, 0);
  mkdirSync(path.join(project, 'docs/guides'), { recursive: true });
  mkdirSync(path.join(project, 'other/guides'), { recursive: true });
  writeFileSync(path.join(project, 'docs/README.md'), '---\ntitle: Start\n---\n# Getting started\n\nInstall the app with `npm ci`. Then run it.\n');
  writeFileSync(path.join(project, 'docs/guides/deploys.md'), '# Deploys\n\n```sh\nmake deploy\n```\n\n- Every deploy goes through CI. Never by hand.\n');
  writeFileSync(path.join(project, 'docs/guides/long.md'), 'word '.repeat(60));
  writeFileSync(path.join(project, 'docs/guides/untitled.md'), '\n');
  writeFileSync(path.join(project, 'other/guides/more.md'), '# More\n');
  return project;
}
