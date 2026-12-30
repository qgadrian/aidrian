// Command line for knowledge.mjs. Users run it through bin/aidrian-knowledge. `aidrian check` validates the same data.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { defaultDocProblems, defaultDocs, indexRows, initBucket, listTags, loadKnowledge, pluginTags, routeKnowledge, searchKnowledge } from './knowledge.mjs';
import { findProject, noProjectMessage } from './project.mjs';

const USAGE = `usage: aidrian-knowledge <command> [--project DIR] [args]

  route TAG...     print the docs to read for these tags, "always" docs first, the plugin's defaults last
  coverage [TAG...] compare loaded_docs in JSON on stdin with the routed paths
  tags             print each tag and how many docs it loads
  search WORD...   print the best 8 docs whose tags, path, or summary hold these words; --all prints every match;
                   words after -- may start with -, such as -- --wrap
  index [--json]   print every doc: path, tags, and summary, separated by tabs; --json prints
                   {"root":"…","docs":["…"]} instead, for a reader that has to resolve those paths
  init FOLDER      draft a knowledge index for FOLDER, a folder of docs, in the project folder

The project is the nearest one at or above DIR, which defaults to the current folder.
FOLDER is relative to the project root. \`aidrian check\` validates the project folder and every index.
A doc from a local knowledge source prints its absolute path, and its source as the last column.`;

const args = process.argv.slice(2);
const command = args.shift();
if (['--help', '-h', 'help'].includes(command)) {
  console.log(USAGE);
  process.exit(0);
}
let start = process.cwd();
let all = false;
let asJson = false;
const rest = [];
while (args.length) {
  const arg = args.shift();
  if (arg === '--project') {
    start = args.shift();
    // An option's value never starts with "-": `--project --bogus` is a missing folder, not a folder named --bogus.
    if (!start || start.startsWith('-')) fail(`${USAGE}\n\n--project needs a folder.`);
  } else if (arg === '--all' && command === 'search') {
    all = true;
  } else if (arg === '--json' && command === 'index') {
    asJson = true;
  } else if (arg === '--') {
    // Every word after `--` is a word, so a search can look for an option's name, such as `-- --wrap`.
    rest.push(...args.splice(0));
  } else if (arg.startsWith('-')) {
    fail(`${USAGE}\n\nunknown option: ${arg}`);
  } else {
    rest.push(arg);
  }
}

if (!['route', 'coverage', 'tags', 'search', 'index', 'init'].includes(command)) fail(USAGE);
if (['tags', 'index'].includes(command) && rest.length) fail(`${USAGE}\n\nunexpected argument: ${rest[0]}`);
if (command === 'search' && !rest.length) fail(`${USAGE}\n\nsearch needs at least one word.`);
if (command === 'init' && rest.length !== 1) fail(`${USAGE}\n\ninit needs one folder.`);

if (command === 'coverage') {
  try {
    coverage();
  } catch {
    coverageError();
  }
} else {
  run();
}

function knowledge() {
  const project = findProject(start);
  if (!project) fail(noProjectMessage(path.resolve(start)));
  if (command === 'init') init(project, rest[0]);
  const result = loadKnowledge(project);
  if (result.errors.length) fail(result.errors.join('\n'));
  // `index --json` names the root its paths are numbered from, so a reader can resolve them.
  return { ...result, project };
}

function routed(buckets, config) {
  // Plugin tags can be unused in a project. Any other unknown tag is a typo.
  const known = [...new Set([...pluginTags(), ...listTags(buckets).map(([tag]) => tag)])].sort();
  const unknown = rest.filter((tag) => !known.includes(tag));
  if (unknown.length) fail(`unknown tag: ${unknown.join(', ')}\nknown tags: ${known.join(', ')}`);
  // A default doc this install cannot write one a line is a route this command cannot give: it refuses, rather than
  // printing the rest, since `coverage` would then call a session covered that never read the doc.
  const problems = defaultDocProblems(rest, config.knowledge.defaults);
  if (problems.length) fail(problems.join('\n'));
  return routeKnowledge(buckets, rest, config.knowledge.defaults);
}

function coverage() {
  const { buckets, config } = knowledge();
  const docs = routed(buckets, config);
  const paths = JSON.parse(readFileSync(0, 'utf8'))?.loaded_docs;
  if (!Array.isArray(paths) || !paths.every((entry) => typeof entry === 'string')) return coverageError();
  const declared = new Set(paths);
  const missing = docs.filter((doc) => !declared.has(doc));
  const status = missing.length ? 'missing' : 'covered';
  console.log(JSON.stringify({ status, missing }));
  process.exitCode = missing.length ? 1 : 0;
}

function coverageError() {
  console.log(JSON.stringify({ status: 'error', reason: 'invalid input or unresolved project' }));
  process.exit(2);
}

function run() {
  const { buckets, config, project } = knowledge();
  const sourceOf = new Map(indexRows(buckets).map((doc) => [doc.path, doc.source]));
  // One row a doc, in tab-separated fields, with every path as it is on disk, which a session opens and `coverage`
  // compares: a path that would split the row into lines is refused by the index instead (docPath in knowledge.mjs).
  const line = (doc, ...columns) => [doc, ...columns, ...(sourceOf.get(doc) ? [sourceOf.get(doc)] : [])].join('\t');

  if (command === 'route') {
    const docs = routed(buckets, config);
    for (const doc of docs) console.log(line(doc));
    // Keep diagnostics off the path stream. A plugin default counts as a tagged doc.
    const projectTagged = buckets.some((bucket) => rest.some((tag) => Object.hasOwn(bucket.tags, tag) && bucket.tags[tag].length > 0));
    const tagged = projectTagged || defaultDocs(rest, config.knowledge.defaults).length > 0;
    if (!tagged) console.error(`no docs tagged ${rest.join(', ')}${docs.length ? '; printed only the "always" docs' : ', and no "always" docs'}`);
  } else if (command === 'tags') {
    const tags = listTags(buckets);
    for (const [tag, count] of tags) console.log(`${tag}\t${count}`);
    if (!tags.length) console.error('no tags in use yet: add tags to the docs in the knowledge indexes');
  } else if (command === 'search') {
    const hits = searchKnowledge(buckets, rest, all ? Infinity : 8);
    if (!hits.length) fail('no match');
    for (const doc of hits) console.log(line(doc.path, doc.summary));
  } else if (asJson) {
    // One object, so a reader resolves each path against the root the docs are numbered from.
    console.log(JSON.stringify({ root: project.root, docs: indexRows(buckets).map((doc) => doc.path) }));
  } else {
    for (const doc of indexRows(buckets)) console.log(line(doc.path, doc.tags.join(','), doc.summary));
  }
}

function init(project, folder) {
  let result;
  try {
    result = initBucket(project, folder);
  } catch (error) {
    fail(error.message);
  }
  for (const warning of result.warnings) console.error(warning);
  console.log(`wrote ${result.file}: ${result.docs} doc${result.docs === 1 ? '' : 's'} in ${result.dir}, each with a drafted summary and no tags`);
  console.log('next: correct the summaries, add tags and "always" docs, then run aidrian check');
  process.exit(0);
}

function fail(message) {
  if (command === 'coverage') coverageError();
  console.error(message);
  process.exit(1);
}
