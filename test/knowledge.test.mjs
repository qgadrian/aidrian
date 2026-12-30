import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { defaultDocProblems, defaultDocs, indexedAlways, indexedPaths, initBucket, listTags, loadKnowledge as loadKnowledgeOf, routeKnowledge, searchKnowledge, summaryRoom } from '../plugins/aidrian/lib/knowledge.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian-knowledge');
const REPOSITORY = JSON.parse(readFileSync(path.join(ROOT, 'plugins/aidrian/plugin.json'), 'utf8')).repository;

const loadKnowledge = (dir) => loadKnowledgeOf(findProject(dir));

test('the example consumer passes the check', () => {
  const { buckets, errors } = loadKnowledge(EXAMPLE);
  assert.deepEqual(errors, []);
  assert.deepEqual(buckets.map((bucket) => bucket.id), ['engineering', 'product']);
});

test('routing returns "always" docs first, then tagged docs, in bucket order and without repeats', () => {
  const { buckets } = loadKnowledge(EXAMPLE);
  const cases = [
    { tags: [], docs: ['docs/knowledge/engineering/working-agreement.md'] },
    {
      tags: ['testing', 'product_sensitive'],
      docs: [
        'docs/knowledge/engineering/working-agreement.md',
        'docs/knowledge/engineering/testing.md',
        'docs/knowledge/product/product-rules.md',
        'docs/knowledge/product/sharing.md',
      ],
    },
    { tags: ['testing', 'testing', 'not_a_tag'], docs: ['docs/knowledge/engineering/working-agreement.md', 'docs/knowledge/engineering/testing.md'] },
    { tags: ['backend'], docs: ['docs/knowledge/engineering/working-agreement.md', 'docs/knowledge/engineering/code-style.md'] },
    { tags: ['review'], docs: ['docs/knowledge/engineering/working-agreement.md', 'docs/knowledge/engineering/branches-and-reviews.md'] },
    // Names of inherited object properties are not tags.
    { tags: ['constructor', '__proto__', 'toString'], docs: ['docs/knowledge/engineering/working-agreement.md'] },
  ];
  for (const { tags, docs } of cases) assert.deepEqual(routeKnowledge(buckets, tags), docs, tags.join(','));
  assert.deepEqual(listTags(buckets).map(([tag]) => tag), ['backend', 'code_style', 'docs', 'issue_tracker', 'orchestration', 'product_sensitive', 'review', 'testing']);
});

const CODE_STYLE_DEFAULT = path.join(ROOT, 'plugins/aidrian/skills/knowledge/references/code-style.md');

function coverage(cwd, tags, input, exit, expected) {
  // process-proof: invalid stdin must exit 2 with fixed JSON on stdout and no input echoed to stderr.
  const result = spawnSync(CLI, ['coverage', ...tags], { cwd, input, encoding: 'utf8' });
  assert.equal(result.stderr, '');
  assert.equal(result.status, exit, result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), expected);
}

test('coverage compares literal declarations with the current checkout’s route, without source labels', (t) => {
  const first = validProject(t);
  const { source, label } = localSource(t, first);
  const personal = path.join(realpathSync(source), 'notes/habits.md');
  const tags = ['testing', 'testing', 'code_style'];
  const required = ['kb/rules.md', 'kb/sub/testing.md', personal, CODE_STYLE_DEFAULT];
  const grouped = ['kb/{rules,sub/testing}.md', 'testing', 'read kb/rules.md', `${personal}\t${label}`, './kb/sub/testing.md'];
  coverage(first, tags, JSON.stringify({ loaded_docs: grouped, deferred_refs: required }), 1, { status: 'missing', missing: required });
  const covered = { status: 'covered', missing: [] };
  coverage(first, tags, JSON.stringify({ loaded_docs: [...required, personal, 'extra.md'] }), 0, covered);
  coverage(first, [], '{"loaded_docs":[]}', 1, { status: 'missing', missing: ['kb/rules.md', personal] });

  const second = validProject(t);
  writeConfig(second, { version: 1, knowledge: { defaults: { codeStyle: false } } });
  bucket(second, { always: [], ...docs({ 'sub/testing.md': { summary: 'Dashboard.', tags: ['dashboard'] } }) });
  coverage(second, tags, '{"loaded_docs":[]}', 0, covered);
  coverage(second, ['dashboard'], '{"loaded_docs":[]}', 1, { status: 'missing', missing: ['kb/sub/testing.md'] });
});

test('coverage rejects malformed declarations, unknown tags and unresolved routes without echoing details', (t) => {
  const project = validProject(t);
  const error = { status: 'error', reason: 'invalid input or unresolved project' };
  for (const input of ['private{', 'null', '[]', '{}', '{"loaded_docs":"private"}', '{"loaded_docs":["private",1]}']) {
    coverage(project, [], input, 2, error);
  }
  const valid = '{"loaded_docs":[]}';
  for (const tag of ['private_tag', '--private']) coverage(project, [tag], valid, 2, error);
  coverage(tmpdir(), [], valid, 2, error);
  rmSync(path.join(project, 'kb/rules.md'));
  coverage(project, [], valid, 2, error);
});

test('a code_style route ends with the plugin default code-style doc, after the project docs of the tag', () => {
  const { buckets } = loadKnowledge(EXAMPLE);
  const project = ['docs/knowledge/engineering/working-agreement.md', 'docs/knowledge/engineering/code-style.md'];
  assert.deepEqual(routeKnowledge(buckets, ['code_style']), [...project, CODE_STYLE_DEFAULT]);
  assert.deepEqual(routeKnowledge(buckets, ['backend', 'code_style'], { codeStyle: true }), [...project, CODE_STYLE_DEFAULT]);
  assert.deepEqual(routeKnowledge(buckets, ['code_style'], { codeStyle: false }), project, 'knowledge.defaults.codeStyle: false');
  for (const tags of [[], ['backend'], ['testing', 'review']]) {
    assert.equal(routeKnowledge(buckets, tags).includes(CODE_STYLE_DEFAULT), false, tags.join(','));
  }
  assert.ok(readFileSync(CODE_STYLE_DEFAULT, 'utf8').includes('`knowledge.defaults.codeStyle: false`'), 'the doc names its switch');
});

test('the command line routes code_style to the plugin default unless config turns it off', (t) => {
  const project = validProject(t);
  const route = () => spawnSync(CLI, ['route', 'code_style', '--project', project], { encoding: 'utf8' });
  // The project defines no code_style doc: the default still counts as a doc of the tag.
  assert.deepEqual([route().stdout, route().stderr], [`kb/rules.md\n${CODE_STYLE_DEFAULT}\n`, '']);
  writeConfig(project, { version: 1, knowledge: { defaults: { codeStyle: false } } });
  assert.deepEqual([route().stdout, route().stderr], ['kb/rules.md\n', 'no docs tagged code_style; printed only the "always" docs\n']);
});

test('nested buckets pass when path.relative returns "\\" separators, as on Windows', (t) => {
  const relative = path.relative;
  t.mock.method(path, 'relative', (from, to) => relative(from, to).replaceAll('/', '\\'));
  assert.deepEqual(loadKnowledge(EXAMPLE).errors, []);
});

test('the command line routes from a subfolder of the project', () => {
  const run = (...args) => execFileSync(CLI, args, { cwd: path.join(EXAMPLE, 'src'), encoding: 'utf8' });
  assert.equal(run('route', 'orchestration'), 'docs/knowledge/engineering/working-agreement.md\ndocs/knowledge/engineering/branches-and-reviews.md\n');
  // `e2e` is a plugin tag this project does not define: only the "always" docs.
  assert.equal(run('route', 'e2e'), 'docs/knowledge/engineering/working-agreement.md\n');
});

test('the command line rejects a tag neither the plugin nor the project defines, and lists the known ones', () => {
  const { status, stdout, stderr } = spawnSync(CLI, ['route', 'testing', 'testng'], { cwd: EXAMPLE, encoding: 'utf8' });
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /^unknown tag: testng\nknown tags: (?:.*, )?code_style, design_bundle, docs, e2e, .*\btesting\b/);
});

test('the command line fails on --project without a folder, an unknown option, and a stray argument', () => {
  const cases = [
    [['tags', '--project'], /--project needs a folder/],
    [['tags', '--project', ''], /--project needs a folder/],
    [['tags', '--project', '--bogus'], /--project needs a folder/],
    [['tags', '--projcet', EXAMPLE], /unknown option: --projcet/],
    [['tags', 'stray'], /unexpected argument: stray/],
    [['index', 'stray'], /unexpected argument: stray/],
    [['check'], /^usage: /],
  ];
  for (const [args, expected] of cases) {
    const { status, stdout, stderr } = spawnSync(CLI, args, { cwd: EXAMPLE, encoding: 'utf8' });
    assert.equal(status, 1, args.join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, /^usage: aidrian-knowledge/);
    assert.match(stderr, expected);
  }
});

test('the command line names the folder to start from when there is no project', (t) => {
  const outside = mkdtempSync(path.join(tmpdir(), 'aidrian-none-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const { status, stderr } = spawnSync(CLI, ['tags', '--project', outside], { encoding: 'utf8' });
  assert.deepEqual([status, stderr], [1, `no project folder at or above ${outside}; run aidrian init\n`]);
});

// Each case writes a one-bucket project, changes one thing, and expects one error.
const INDEX = '.aidrian/knowledge/kb.json';
const bucketCases = [
  // .aidrian.json marks the project root when the folder has no config.json.
  ['no config', (p) => { writeFileSync(path.join(p, '.aidrian.json'), '{"dir": ".aidrian"}'); rmSync(path.join(p, '.aidrian/config.json')); }, /^\.aidrian\/config\.json: not found$/],
  ['config of another version', (p) => writeConfig(p, { version: 2 }), /^\.aidrian\/config\.json: project folder version 2;/],
  ['unknown config key', (p) => writeConfig(p, { version: 1, extra: true }), /unknown key "extra"/],
  ['broken .aidrian.json', (p) => writeFileSync(path.join(p, '.aidrian.json'), '{'), /^\.aidrian\.json: invalid JSON/],
  ['invalid JSON', (p) => writeFileSync(path.join(p, INDEX), '{'), /^\.aidrian\/knowledge\/kb\.json: invalid JSON/],
  ['file name that is not an id', (p) => writeFileSync(path.join(p, '.aidrian/knowledge/Bad Id.json'), '{}'), /^\.aidrian\/knowledge\/Bad Id\.json: the file name is the bucket id/],
  ['no dir', (p) => bucket(p, { dir: undefined }), /kb\.json: "dir" must be a folder inside the project$/],
  ['dir outside the project', (p) => bucket(p, { dir: '../elsewhere' }), /kb\.json: "dir" must be a folder inside the project$/],
  ['dir that does not exist', (p) => bucket(p, { dir: 'nope' }), /kb\.json: "dir": "nope" does not exist \(relative to .*\)$/],
  ['dir that is a file', (p) => bucket(p, { dir: 'outside.md' }), /kb\.json: "dir" must be a folder inside the project$/],
  ['no description', (p) => bucket(p, { description: '' }), /"description" must/],
  ['unknown bucket key', (p) => bucket(p, { owner: 'x' }), /unknown key "owner"/],
  ['old "id" key', (p) => bucket(p, { id: 'kb' }), /kb\.json: unknown key "id"$/],
  ['old "tags" map', (p) => bucket(p, { tags: { testing: ['sub/testing.md'] } }), /unknown key "tags"/],
  ['missing doc', (p) => bucket(p, docs({ 'nope.md': { summary: 'Nope.' } })), /kb\/nope\.md does not exist/],
  ['doc outside the bucket', (p) => bucket(p, docs({ '../outside.md': { summary: 'Out.' } })), /relative \.md path inside the bucket/],
  ['not markdown', (p) => bucket(p, { always: ['rules.md', 'notes.txt'] }), /"always": "notes\.txt" must be a relative \.md path inside the bucket/],
  ['always doc listed twice', (p) => bucket(p, { always: ['rules.md', 'rules.md'] }), /"always": kb\/rules\.md is listed twice/],
  ['doc listed twice under two spellings', (p) => bucket(p, docs({ './rules.md': { summary: 'Again.' } })), /"docs": kb\/rules\.md is listed twice/],
  ['doc entry not an object', (p) => bucket(p, docs({ 'rules.md': 'The rules.' })), /"docs": kb\/rules\.md must be an object with "summary" and "tags"/],
  ['unknown doc entry key', (p) => bucket(p, docs({ 'rules.md': { summary: 'The rules.', owner: 'x' } })), /"docs": kb\/rules\.md: unknown key "owner"/],
  ['no summary', (p) => bucket(p, docs({ 'rules.md': { tags: [] } })), /kb\/rules\.md needs a one-line "summary"/],
  ['empty summary', (p) => bucket(p, docs({ 'rules.md': { summary: ' ' } })), /kb\/rules\.md needs a one-line "summary"/],
  ['summary on two lines', (p) => bucket(p, docs({ 'rules.md': { summary: 'The\nrules.' } })), /kb\/rules\.md needs a one-line "summary"/],
  ['summary with a tab', (p) => bucket(p, docs({ 'rules.md': { summary: 'The\trules.' } })), /kb\/rules\.md needs a one-line "summary"/],
  // Every field a command prints is one field of one line: an escape drives the terminal, and U+2028 is a line of its own.
  ['summary with a terminal escape', (p) => bucket(p, docs({ 'rules.md': { summary: 'The \u001b[2Krules.' } })), /kb\/rules\.md needs a one-line "summary"/],
  ['summary with a Unicode line separator', (p) => bucket(p, docs({ 'rules.md': { summary: 'The\u2028rules.' } })), /kb\/rules\.md needs a one-line "summary"/],
  ['summary over 160 characters', (p) => bucket(p, docs({ 'rules.md': { summary: 'x'.repeat(161) } })), /"summary" is 161 characters, over knowledge\.summaryChars \(160\): search matches a word of the path/],
  ['summary over a knowledge.summaryChars the project raised', (p) => { writeConfig(p, { version: 1, knowledge: { summaryChars: 200 } }); bucket(p, docs({ 'rules.md': { summary: 'x'.repeat(201) } })); }, /"summary" is 201 characters, over knowledge\.summaryChars \(200\)/],
  ['knowledge.summaryChars that is not a whole number above 0', (p) => writeConfig(p, { version: 1, knowledge: { summaryChars: 0 } }), /"knowledge\.summaryChars"/],
  ['tags not a list', (p) => bucket(p, docs({ 'rules.md': { summary: 'The rules.', tags: 'testing' } })), /kb\/rules\.md: "tags" must be a list of tags/],
  ['bad tag name', (p) => bucket(p, docs({ 'rules.md': { summary: 'The rules.', tags: ['Not-Snake'] } })), /tag "Not-Snake" must be snake_case/],
  ['"always" as a tag', (p) => bucket(p, docs({ 'rules.md': { summary: 'The rules.', tags: ['always'] } })), /tag "always" must be snake_case and not "always"/],
  ['always doc with no entry in "docs"', (p) => { writeFileSync(path.join(p, 'kb/README.md'), '# About\n'); bucket(p, { always: ['rules.md', 'README.md'] }); }, /"always": kb\/README\.md has no entry in "docs"/],
  ['doc with no entry', (p) => writeFileSync(path.join(p, 'kb/sub/orphan.md'), '# Orphan\n'), /^kb\/sub\/orphan\.md: has no entry in \.aidrian\/knowledge\/kb\.json; add it to "docs" with a summary, or delete it$/],
  // ROOT is this repository, outside the temporary project.
  ['bucket folder links outside', (p) => { symlinkSync(ROOT, path.join(p, 'ext')); bucket(p, { dir: 'ext' }); }, /kb\.json: "dir" must be a folder inside the project$/],
  ['doc in a folder that links outside', (p) => { symlinkSync(ROOT, path.join(p, 'kb/ext')); bucket(p, { always: ['rules.md', 'ext/README.md'] }); }, /"ext\/README\.md" must be a relative \.md path inside the bucket/],
  ['index file links outside', (p) => { rmSync(path.join(p, INDEX)); symlinkSync(path.join(ROOT, 'package.json'), path.join(p, INDEX)); }, /^\.aidrian\/knowledge\/kb\.json: links outside the project$/],
];

for (const [name, change, expected] of bucketCases) {
  test(`check fails: ${name}`, (t) => {
    const project = validProject(t);
    assert.deepEqual(loadKnowledge(project).errors, [], 'the base project is valid');
    change(project);
    const { errors } = loadKnowledge(project);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], expected);
  });
}

test('a bucket without a "docs" map fails, and so does every doc it then leaves out', (t) => {
  for (const value of [undefined, [], {}]) {
    const project = validProject(t);
    bucket(project, { docs: value, always: [] });
    const missing = Array.isArray(value) || value === undefined ? `${INDEX}: "docs" must map each doc to its summary and tags` : `${INDEX}: "docs" lists no docs`;
    assert.deepEqual(loadKnowledge(project).errors, [
      missing,
      `kb/rules.md: has no entry in ${INDEX}; add it to "docs" with a summary, or delete it`,
      `kb/sub/testing.md: has no entry in ${INDEX}; add it to "docs" with a summary, or delete it`,
    ]);
  }
});

test('a doc may have no tags, and its tags are read in "docs" order', (t) => {
  const project = validProject(t);
  writeFileSync(path.join(project, 'kb/sub/more.md'), '# More\n');
  bucket(project, docs({ 'sub/more.md': { summary: 'More testing.', tags: ['testing', 'testing'] }, 'rules.md': { summary: 'The rules.' } }));
  const { buckets, errors } = loadKnowledge(project);
  assert.deepEqual(errors, []);
  assert.deepEqual(buckets[0].docs.map((doc) => [doc.path, doc.tags]), [['kb/rules.md', []], ['kb/sub/testing.md', ['testing']], ['kb/sub/more.md', ['testing']]]);
  assert.deepEqual(routeKnowledge(buckets, ['testing']), ['kb/rules.md', 'kb/sub/testing.md', 'kb/sub/more.md']);
});

test('buckets load in file-name order, the file name is the id, and a README in the bucket root needs no entry', (t) => {
  const project = validProject(t);
  writeFileSync(path.join(project, 'kb/README.md'), '# About this bucket\n');
  mkdirSync(path.join(project, 'kb2'));
  writeFileSync(path.join(project, 'kb2/a.md'), '# A\n');
  const second = { dir: 'kb2', description: 'Second.', always: ['a.md'], docs: { 'a.md': { summary: 'A.' } } };
  writeFileSync(path.join(project, '.aidrian/knowledge/00-first.json'), JSON.stringify(second));
  // Neither a folder nor a file of another type is an index.
  mkdirSync(path.join(project, '.aidrian/knowledge/drafts.json'));
  writeFileSync(path.join(project, '.aidrian/knowledge/README.md'), '# Indexes\n');
  const { buckets, errors } = loadKnowledge(project);
  assert.deepEqual(errors, []);
  assert.deepEqual(buckets.map((each) => [each.id, each.dir]), [['00-first', 'kb2'], ['kb', 'kb']]);
  assert.deepEqual(routeKnowledge(buckets, []), ['kb2/a.md', 'kb/rules.md']);
});

test('a project with no knowledge folder has no buckets and no errors', (t) => {
  const project = validProject(t);
  rmSync(path.join(project, '.aidrian/knowledge'), { recursive: true });
  assert.deepEqual(loadKnowledge(project), { config: loadKnowledge(project).config, buckets: [], errors: [], indexErrors: [], indexed: true, warnings: [] });
});

test('the folder named by .aidrian.json holds config.json and the indexes', (t) => {
  const project = validProject(t);
  mkdirSync(path.join(project, 'tools'));
  renameSync(path.join(project, '.aidrian'), path.join(project, 'tools/harness'));
  writeFileSync(path.join(project, '.aidrian.json'), JSON.stringify({ dir: 'tools/harness' }));
  const { buckets, errors } = loadKnowledge(path.join(project, 'kb'));
  assert.deepEqual(errors, []);
  assert.deepEqual(routeKnowledge(buckets, ['testing']), ['kb/rules.md', 'kb/sub/testing.md']);
  writeFileSync(path.join(project, 'tools/harness/knowledge/kb.json'), '{');
  assert.match(loadKnowledge(project).errors[0], /^tools\/harness\/knowledge\/kb\.json: invalid JSON/);
});

test('a doc that links outside its bucket fails, and a link that stays inside passes', (t) => {
  const project = validProject(t);
  symlinkSync(path.join(ROOT, 'README.md'), path.join(project, 'kb/outside.md'));
  // Stays inside the project but leaves the bucket.
  symlinkSync('../outside.md', path.join(project, 'kb/injected.md'));
  symlinkSync(path.join(project, 'kb/rules.md'), path.join(project, 'kb/sub/rules-link.md'));
  bucket(project, docs({ 'outside.md': { summary: 'Out.' }, 'injected.md': { summary: 'In.' }, 'sub/rules-link.md': { summary: 'Link.' } }));
  assert.deepEqual(loadKnowledge(project).errors, [
    `${INDEX}: "docs": "outside.md" must be a relative .md path inside the bucket`,
    `${INDEX}: "docs": "injected.md" must be a relative .md path inside the bucket`,
    `kb/injected.md: has no entry in ${INDEX}; add it to "docs" with a summary, or delete it`,
    `kb/outside.md: has no entry in ${INDEX}; add it to "docs" with a summary, or delete it`,
  ]);
});

// A knowledge source in its own temporary folder, outside the project, listed in the project's .aidrian.local.json by its
// path relative to the project. Its bucket "personal" indexes notes/habits.md.
function localSource(t, project) {
  const source = mkdtempSync(path.join(tmpdir(), 'aidrian-source-'));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  mkdirSync(path.join(source, 'knowledge'));
  mkdirSync(path.join(source, 'notes'));
  writeFileSync(path.join(source, 'notes/habits.md'), '# Habits\n');
  writeFileSync(path.join(source, 'outside.md'), '# Outside\n');
  const index = { dir: 'notes', description: 'My notes.', always: ['habits.md'], docs: { 'habits.md': { summary: 'My testing habits.', tags: ['testing'] } } };
  writeFileSync(path.join(source, 'knowledge/personal.json'), JSON.stringify(index));
  const label = path.relative(project, source);
  writeFileSync(path.join(project, '.aidrian.local.json'), JSON.stringify({ sources: [label] }));
  return { source, label, index };
}

test('a local source loads after the project folder, with absolute doc paths and its source', (t) => {
  const project = validProject(t);
  const { source, label } = localSource(t, project);
  const { buckets, errors } = loadKnowledge(project);
  assert.deepEqual(errors, []);
  assert.deepEqual(buckets.map((bucket) => [bucket.id, bucket.source, bucket.dir]), [['kb', null, 'kb'], ['personal', label, path.join(source, 'notes')]]);
  assert.deepEqual(buckets[1].docs, [{ path: path.join(source, 'notes/habits.md'), summary: 'My testing habits.', tags: ['testing'], source: label }]);
  assert.deepEqual(routeKnowledge(buckets, ['testing']), ['kb/rules.md', 'kb/sub/testing.md', path.join(source, 'notes/habits.md')]);
});

// Each case changes the local source and expects one error, which starts with the source.
const sourceCases = [
  ['a bucket id the project folder defines', (s) => renameSync(path.join(s, 'knowledge/personal.json'), path.join(s, 'knowledge/kb.json')),
    (label) => `${label}/knowledge/kb.json: bucket "kb" is already defined by .aidrian/knowledge/kb.json`],
  ['dir outside the source', (s, index) => writeIndex(s, { ...index, dir: '..' }), (label) => `${label}: knowledge/personal.json: "dir" must be a folder inside its source`],
  ['dir that links outside the source', (s, index) => { symlinkSync(ROOT, path.join(s, 'ext')); writeIndex(s, { ...index, dir: 'ext' }); },
    (label) => `${label}: knowledge/personal.json: "dir" must be a folder inside its source`],
  ['doc outside its bucket', (s, index) => writeIndex(s, { ...index, docs: { ...index.docs, '../outside.md': { summary: 'Out.' } } }),
    (label) => `${label}: knowledge/personal.json: "docs": "../outside.md" must be a relative .md path inside the bucket`],
  ['index that links outside the source', (s) => { rmSync(path.join(s, 'knowledge/personal.json')); symlinkSync(path.join(ROOT, 'package.json'), path.join(s, 'knowledge/personal.json')); },
    (label) => `${label}: knowledge/personal.json: links outside its source`],
  ['doc with no entry', (s) => writeFileSync(path.join(s, 'notes/more.md'), '# More\n'),
    (label) => `${label}: notes/more.md: has no entry in knowledge/personal.json; add it to "docs" with a summary, or delete it`],
  ['config.json of another version', (s) => writeFileSync(path.join(s, 'config.json'), '{"version": 2}'),
    (label) => `${label}: config.json: project folder version 2; this plugin reads version 1; see ${REPOSITORY}/blob/main/docs/project-folder.md#migrating`],
  ['config.json with another key', (s) => writeFileSync(path.join(s, 'config.json'), '{"version": 1, "defaultBranch": "main"}'),
    (label) => `${label}: config.json: unknown key "defaultBranch"`],
];

for (const [name, change, expected] of sourceCases) {
  test(`a local source fails: ${name}`, (t) => {
    const project = validProject(t);
    const { source, label, index } = localSource(t, project);
    writeFileSync(path.join(source, 'config.json'), '{"version": 1}');
    assert.deepEqual(loadKnowledge(project).errors, [], 'the base source is valid');
    change(source, index);
    const { buckets, errors } = loadKnowledge(project);
    assert.deepEqual(errors, [expected(label)]);
    assert.equal(buckets[0].id, 'kb', 'the project bucket still loads first');
  });
}

test('a local source whose folder name holds a control character adds no bucket: its docs leave with that folder in front', (t) => {
  const project = validProject(t);
  const { source, label } = localSource(t, project);
  // The project's own index cannot see this half of the path, and it is what route, search and index write and a
  // session opens: only the source folder differs from the source the case above loads.
  const moved = path.join(path.dirname(source), `${path.basename(source)}-a\tb`);
  renameSync(source, moved);
  t.after(() => rmSync(moved, { recursive: true, force: true }));
  writeFileSync(path.join(project, '.aidrian.local.json'), JSON.stringify({ sources: [moved] }));
  const { buckets, errors, indexErrors, indexed } = loadKnowledge(project);
  const quoted = JSON.stringify(moved);
  assert.deepEqual(errors, [`${quoted}: the source folder, ${quoted}, has a control character in its name, which every command that lists docs would write into a line of its own: move it, and name the new folder where this source is listed`]);
  assert.equal(errors[0].includes('\t'), false, 'the line carries no control character of its own');
  // The buckets of that source are left out, so the index this call gives is partial, and says so: a caller that judges
  // the docs must not read every doc of the source as a doc that is gone.
  assert.deepEqual([indexErrors, indexed], [errors, false], 'the refusal is an index error, and the index is incomplete');
  assert.deepEqual(buckets.map((bucket) => bucket.id), ['kb'], 'and the project bucket still loads');
  // The folder is judged before any index of it is read, so a source with no index at all is judged too.
  rmSync(path.join(moved, 'knowledge'), { recursive: true, force: true });
  assert.equal(loadKnowledge(project).errors.length, 1, 'a source with no index is judged as well');
  assert.equal(label.length > 0, true);
});

test('a local source of another version adds none of its buckets', (t) => {
  const project = validProject(t);
  const { source } = localSource(t, project);
  writeFileSync(path.join(source, 'config.json'), '{"version": 2}');
  assert.deepEqual(loadKnowledge(project).buckets.map((bucket) => bucket.id), ['kb']);
});

function writeIndex(source, value) {
  writeFileSync(path.join(source, 'knowledge/personal.json'), JSON.stringify(value));
}

function validProject(t) {
  const project = mkdtempSync(path.join(tmpdir(), 'aidrian-knowledge-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(path.join(project, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(project, 'kb/sub'), { recursive: true });
  writeFileSync(path.join(project, 'outside.md'), '# Outside\n');
  writeFileSync(path.join(project, 'notes.txt'), 'Notes.\n');
  writeFileSync(path.join(project, 'kb/rules.md'), '# Rules\n');
  writeFileSync(path.join(project, 'kb/notes.txt'), 'Notes.\n');
  writeFileSync(path.join(project, 'kb/sub/testing.md'), '# Testing\n');
  writeConfig(project, { version: 1 });
  bucket(project, {});
  return project;
}

test('the summary limit is knowledge.summaryChars: the limit itself passes, one character past it fails, and a project may raise it', (t) => {
  const project = validProject(t);
  // Only the summary's length changes between these runs: the doc, its path, its tags, and every other entry stay as
  // they are, so nothing but the limit can decide any of them.
  const at = (length, summaryChars) => {
    writeConfig(project, { version: 1, ...(summaryChars === undefined ? {} : { knowledge: { summaryChars } }) });
    bucket(project, docs({ 'rules.md': { summary: 'x'.repeat(length), tags: [] } }));
    return loadKnowledge(project).errors;
  };
  assert.deepEqual(at(160), [], '160 characters, the default limit, is valid');
  assert.deepEqual(at(161), ['.aidrian/knowledge/kb.json: "docs": kb/rules.md: "summary" is 161 characters, over knowledge.summaryChars (160): search matches a word of the path and of a tag as it matches one of the summary, so a word already in either still matches without it, a point lower, which can drop it from the eight hits search gives by default, though search --all still lists it']);
  assert.deepEqual(at(161, 161), [], 'a project that needs the room raises the limit, in one line a reviewer sees');
  assert.equal(at(162, 161).length, 1, 'and the raised limit is a limit in turn');
  // The way out the error names, read off the search it is about: one doc, whose path holds the word, with and without
  // that word in its summary.
  const indexed = (summary) => [{ docs: [{ path: 'kb/sub/testing.md', summary, tags: [] }] }];
  assert.equal(searchKnowledge(indexed('Testing: how to run them.'), ['testing'])[0].score, 2, 'the path and the summary each score a point');
  assert.equal(searchKnowledge(indexed('How to run them.'), ['testing'])[0].score, 1, 'and the path alone still matches, a point lower');
  // What that point costs, as the transition it is: one doc competing on a tag, and one slot. The doc keeps the slot
  // while its summary carries the word, and loses it to the tag once the word comes out.
  const crowd = (summary) => [{ docs: [{ path: 'kb/sub/testing.md', summary, tags: [] }, { path: 'kb/a.md', summary: 'A rule.', tags: ['testing'] }] }];
  assert.deepEqual(searchKnowledge(crowd('Testing: how to run them.'), ['testing'], 1).map((hit) => hit.path), ['kb/sub/testing.md'], 'with the word in its summary it holds the one slot');
  assert.deepEqual(searchKnowledge(crowd('How to run them.'), ['testing'], 1).map((hit) => hit.path), ['kb/a.md'], 'and without it the doc is out of the default results');
});

test('aidrian check reports the room left under knowledge.summaryChars, for the longest summary across all buckets', (t) => {
  const project = validProject(t);
  const room = (summaryChars) => {
    const { buckets, config } = loadKnowledge(project);
    return summaryRoom(buckets, summaryChars ?? config.knowledge.summaryChars);
  };
  assert.equal(room(), 'longest 12 of 160 characters ("kb/sub/testing.md", 148 characters left)');
  bucket(project, docs({ 'rules.md': { summary: 'x'.repeat(160), tags: [] } }));
  assert.equal(room(), 'longest 160 of 160 characters ("kb/rules.md", 0 characters left)', 'at the limit the line says there is no room left');
  bucket(project, docs({ 'rules.md': { summary: 'x'.repeat(159), tags: [] } }));
  assert.equal(room(), 'longest 159 of 160 characters ("kb/rules.md", 1 character left)');
  assert.equal(room(300), 'longest 159 of 300 characters ("kb/rules.md", 141 characters left)', 'the room is measured against the limit the project set');
});

function writeConfig(project, value) {
  writeFileSync(path.join(project, '.aidrian/config.json'), JSON.stringify(value));
}

const BASE_DOCS = { 'rules.md': { summary: 'The rules.', tags: [] }, 'sub/testing.md': { summary: 'How to test.', tags: ['testing'] } };

// The base docs with `changes` applied: a changed entry keeps its place, a new one goes last.
function docs(changes) {
  return { docs: { ...BASE_DOCS, ...changes } };
}

function bucket(project, overrides) {
  const value = { dir: 'kb', description: 'Test rules.', always: ['rules.md'], docs: BASE_DOCS, ...overrides };
  writeFileSync(path.join(project, INDEX), JSON.stringify(value));
}

test('initBucket drafts a summary past CRLF frontmatter', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-kb-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, 'notes'));
  writeFileSync(path.join(dir, 'notes/a.md'), '---\r\ntitle: hidden\r\n---\r\n# Rules\r\nKeep it short.\r\n');
  const { file } = initBucket(findProject(dir), 'notes');
  assert.equal(JSON.parse(readFileSync(path.join(dir, file), 'utf8')).docs['a.md'].summary, 'Rules: Keep it short.');
});

test('initBucket reads the folder once, so no name can change between the names it refuses and the drafts it writes', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-kb-walk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, 'notes/sub'), { recursive: true });
  writeFileSync(path.join(dir, 'notes/rules.md'), '# Rules\n');
  writeFileSync(path.join(dir, 'notes/sub/more.md'), '# More\n');
  // A second walk is a second chance for a rename to put a name no index may hold into the index this writes, so the
  // folders are counted: each is read once, whatever the files in it.
  const reads = [];
  const original = fs.readdirSync;
  fs.readdirSync = function readdirSync(where, ...rest) {
    reads.push(String(where));
    return original.call(this, where, ...rest);
  };
  syncBuiltinESMExports();
  try {
    initBucket(findProject(dir), 'notes');
  } finally {
    fs.readdirSync = original;
    syncBuiltinESMExports();
  }
  const own = reads.filter((where) => where.startsWith(path.join(dir, 'notes')));
  assert.deepEqual(own.toSorted(), [path.join(dir, 'notes'), path.join(dir, 'notes/sub')], 'each folder of the bucket, once');
});

test('initBucket drafts within the project\'s knowledge.summaryChars, the file name it falls back to included, and refuses a config it cannot read whole', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-kb-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  mkdirSync(path.join(dir, 'notes'));
  // One doc with text to draft from, and one with none, whose file name is the draft. Both are over the limit below,
  // so each run shows what the limit did to it and nothing else.
  writeFileSync(path.join(dir, 'notes/rules.md'), `# Rules\n${'word '.repeat(20)}end.\n`);
  writeFileSync(path.join(dir, `notes/${'n'.repeat(40)}.md`), '');
  const draft = (knowledge) => {
    rmSync(path.join(dir, '.aidrian/knowledge'), { recursive: true, force: true });
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...(knowledge ? { knowledge } : {}) }));
    const { file } = initBucket(findProject(dir), 'notes');
    const { docs } = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
    return Object.fromEntries(Object.entries(docs).map(([name, entry]) => [name, entry.summary.length]));
  };
  assert.deepEqual(draft(), { 'rules.md': 111, [`${'n'.repeat(40)}.md`]: 40 }, 'both drafts are within the default 160');
  assert.deepEqual(draft({ summaryChars: 24 }), { 'rules.md': 24, [`${'n'.repeat(40)}.md`]: 24 }, 'a lower limit cuts the drafted text and the file name alike');
  // A file name may hold spaces, and a cut may land inside a character; a name holding a tab or a line break is no doc
  // any index may name, so it is left out with a warning instead of drafted into one the check would then refuse.
  writeFileSync(path.join(dir, 'notes/ a  spaced  name .md'), '');
  writeFileSync(path.join(dir, 'notes/a\tb\nc.md'), '');
  writeFileSync(path.join(dir, 'notes/wide.md'), `# ${'w'.repeat(22)}\u{1f600} and more text to cut\n`);
  // A doc's own text may hold an escape or a C1 control, which no summary may have and no run of whitespace covers.
  writeFileSync(path.join(dir, 'notes/escaped.md'), '# Rules \u001b[2K\u0085done\n');
  rmSync(path.join(dir, '.aidrian/knowledge'), { recursive: true, force: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { summaryChars: 24 } }));
  // No index may name that file, so an index written without it would stop every knowledge command until it is renamed,
  // and this command could not be run again: it writes nothing and says which file to rename.
  assert.throws(() => initBucket(findProject(dir), 'notes'), /^Error: "notes\/a\\tb\\nc\.md": has a control character in its name, which no index may name: rename it\nnothing was written: rename those files and run this again$/u);
  assert.equal(existsSync(path.join(dir, '.aidrian/knowledge')), false, 'and it wrote nothing');
  renameSync(path.join(dir, 'notes/a\tb\nc.md'), path.join(dir, 'notes/abc.md'));
  const { warnings } = initBucket(findProject(dir), 'notes');
  assert.deepEqual(warnings, [], 'the same command then writes the index');
  const written = JSON.parse(readFileSync(path.join(dir, '.aidrian/knowledge/notes.json'), 'utf8')).docs;
  assert.equal(written['abc.md'].summary, 'abc', 'the renamed doc among them');
  assert.equal(written[' a  spaced  name .md'].summary, 'a spaced name', 'a run of spaces in a file name becomes one, as in the drafted prose');
  assert.equal(written['wide.md'].summary, `${'w'.repeat(22)}…`, 'the cut leaves no half of a character before the ellipsis');
  assert.equal([...written['wide.md'].summary].length, 23, 'every code unit of it is a whole character');
  assert.equal(written['escaped.md'].summary, 'Rules [2Kdone', 'a control character of the doc\'s own text is not drafted into a summary');
  assert.deepEqual(loadKnowledge(dir).errors, [], 'and the index it wrote passes the check that reads it');
  // A file renamed back, or written by hand, is named by the check with the one thing that can be done about it.
  renameSync(path.join(dir, 'notes/abc.md'), path.join(dir, 'notes/a\tb\nc.md'));
  assert.deepEqual(loadKnowledge(dir).errors, [
    '.aidrian/knowledge/notes.json: "docs": notes/abc.md does not exist',
    '"notes/a\\tb\\nc.md": has a control character in its name, which no entry in .aidrian/knowledge/notes.json may name: rename the file, or delete it',
  ]);
  // A config this call cannot read whole would draft against the default and write an index the project's own check rejects.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { summaryChars: 0 } }));
  rmSync(path.join(dir, '.aidrian/knowledge'), { recursive: true, force: true });
  assert.throws(() => initBucket(findProject(dir), 'notes'), /"knowledge\.summaryChars"[\s\S]*nothing was written: run aidrian check/u);
  assert.equal(existsSync(path.join(dir, '.aidrian/knowledge')), false, 'and it wrote nothing');
});

test('the check line names a doc path as the other commands do, so a file name cannot forge a line of a check that passed', () => {
  const buckets = [{ docs: [{ path: 'docs/a\nnote: forged\n.md', summary: 'x'.repeat(20), tags: [] }] }];
  assert.equal(summaryRoom(buckets, 160), 'longest 20 of 160 characters ("docs/a\\nnote: forged\\n.md", 140 characters left)');
  assert.equal(summaryRoom([{ docs: [{ path: 'docs/a\u2028b.md', summary: 'x', tags: [] }] }], 160).includes('\u2028'), false, 'a Unicode line separator JSON leaves raw is escaped too');
});

test('a default doc this install cannot write one a line stops route and coverage, rather than being left out of either', () => {
  const tags = ['code_style'];
  assert.deepEqual(defaultDocs(tags).length, 1, 'this install routes its own code-style doc');
  assert.deepEqual(defaultDocProblems(tags), [], 'and says nothing about it');
  // The path comes from where the plugin is installed, which this run cannot change, so the rule is read over the table
  // those paths come from: an install under such a folder routes the doc nowhere and says so.
  const shipped = { codeStyle: { tag: 'code_style', path: '/opt/plug\tin/code-style.md' } };
  assert.deepEqual(defaultDocs(tags, undefined, shipped), [], 'no path a route prints holds a control character');
  assert.deepEqual(defaultDocProblems(tags, undefined, shipped), [
    'this plugin\'s own code_style doc is left out: it is installed at "/opt/plug\\tin/code-style.md", whose name has a control character, and a routed path is written one a line and opened as it is; install the plugin under a path without one',
  ]);
  assert.deepEqual(defaultDocs(tags, { codeStyle: false }, shipped), [], 'and a default the project turned off is simply off');
  assert.deepEqual(defaultDocProblems(tags, { codeStyle: false }, shipped), [], 'with nothing to say about it');
});

test('indexedPaths gives each doc path once, in index order, when two buckets index one doc', () => {
  const buckets = [{ docs: [{ path: 'docs/a.md' }, { path: 'docs/b.md' }] }, { docs: [{ path: 'docs/a.md' }, { path: 'docs/c.md' }] }, { docs: [] }];
  assert.deepEqual(indexedPaths(buckets), ['docs/a.md', 'docs/b.md', 'docs/c.md']);
  assert.deepEqual(indexedPaths([]), []);
});

test('indexedAlways: an index\'s always docs from its text alone, as paths from the project root, and a broken index throws', () => {
  const index = (raw) => JSON.stringify(raw);
  assert.deepEqual(indexedAlways(index({ dir: 'docs', always: ['rules.md', 'deep/a.md'], docs: {} }), 'k/10.json'), ['docs/rules.md', 'docs/deep/a.md']);
  assert.deepEqual(indexedAlways(index({ dir: 'docs', docs: {} }), 'k/10.json'), [], 'no always: none');
  assert.deepEqual(indexedAlways(index({ dir: './docs/', always: ['./a.md'] }), 'k/10.json'), ['docs/a.md'], 'a path is normalised as the reader does');
  for (const [text, why] of [
    ['{', /k\/10\.json: invalid JSON/u],
    [index([]), /k\/10\.json: .*an object/u],
    [index({ dir: '../out', always: [] }), /"dir" must be a folder inside the project/u],
    [index({ dir: 'docs', always: 'rules.md' }), /"always" must be a list of doc paths/u],
    [index({ dir: 'docs', always: ['../x.md'] }), /"always": "\.\.\/x\.md" must be a relative \.md path inside the bucket/u],
    [index({ dir: 'docs', always: ['rules.txt'] }), /must be a relative \.md path/u],
    // The same name docPath refuses: a reader of the index text alone must not count a doc the check will not have.
    [index({ dir: 'docs', always: ['a\tb.md'] }), /k\/10\.json: "always": "docs\/a\\tb\.md" has a control character in its name: rename the file/u],
  ]) assert.throws(() => indexedAlways(text, 'k/10.json'), why, text);
});
