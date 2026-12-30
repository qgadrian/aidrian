// Reads and checks a project's knowledge buckets: one index file per bucket in the project folder's knowledge/.
// The format is described in docs/knowledge.md. No dependencies: this file runs from the installed plugin.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { DEFAULTS, loadConfig, VERSION, versionProblem } from './config.mjs';
import { fileBytes, insidePath, isDirectory, isFile, isObject, joinedInside, linksOutside, readJson } from './fs.mjs';

const BUCKET_ID = /^[a-z0-9][a-z0-9-]*$/;
const TAG = /^[a-z][a-z0-9_]*$/;
// What to do instead of cutting a word out of a summary, since search reads the path and the tags as well (searchKnowledge).
// It still matches without the word in the summary, a point lower: `search` gives the best eight by default, so a doc
// that matched on its summary as well can drop out of that list once the word comes out, which this says rather than
// promising the word costs nothing. `search --all` lists every match either way.
const ROOM = 'search matches a word of the path and of a tag as it matches one of the summary, so a word already in either still matches without it, a point lower, which can drop it from the eight hits search gives by default, though search --all still lists it';
// The characters no doc path may hold: they would split one path a line into lines, or drive a terminal.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
// A path as a diagnostic names it, quoted as JSON and with the characters JSON leaves raw escaped (screen-check.mjs).
const quotedPath = (file) => JSON.stringify(file).replace(/[\u007f-\u009f\u2028\u2029]/gu, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

// Returns { config, buckets, errors, indexErrors, indexed, warnings } for a project from lib/project.mjs, reading every
// knowledge source in order. `errors` also holds the problems of the root files and of config.json, so one call checks
// everything an agent reads, and `warnings` each key of the local file the plugin does not read.
// `indexErrors` are the errors of `errors` that left a bucket out: an index file that could not be read, and one whose
// bucket id another file already defined. `indexed` is whether `buckets` is every bucket these sources define: false for
// one of those errors, and for a folder of another version, whose indexes were not read at all.
// A caller that judges the docs reports `indexErrors` and judges nothing unless `indexed`, so neither a project that is
// not set up, whose `errors` say so and whose index holds nothing to miss, nor a setting of the local file that has
// nothing to do with the indexes, passes as docs that are gone or as a verdict this call cannot give.
// A project doc's path is relative to the project root; a local source's doc has its absolute path and its `source`.
export function loadKnowledge(project) {
  const { config, errors: configErrors, warnings: configWarnings, current } = loadConfig(project);
  const errors = [...project.errors, ...configErrors];
  const buckets = [];
  const indexErrors = [];
  const warnings = [...project.warnings, ...configWarnings];
  // A folder of another version may hold indexes of another shape; config.json already reports it.
  if (!current) return { config, buckets, errors, indexErrors, indexed: false, warnings };
  // The index file that defines each bucket id, as errors show it.
  const owners = new Map();
  for (const source of project.sources) {
    // Each error of a local source starts with the source, as the local sources file lists it.
    const own = [];
    const ownWarnings = [];
    // A local source's docs leave with its own folder in front, and its label goes in every line about it: judged here,
    // before an index of it is read, so no line carries the raw name and a source with no index is judged as well.
    // It goes to `indexErrors`, since the buckets of that source are left out: a caller that judges the docs must know
    // the index it has is partial, rather than reading every doc of this source as a doc that is gone.
    if (source.local && (CONTROL.test(source.base) || CONTROL.test(source.label))) {
      indexErrors.push(`${quotedPath(source.label)}: the source folder, ${quotedPath(source.base)}, has a control character in its name, which every command that lists docs would write into a line of its own: move it, and name the new folder where this source is listed`);
      continue;
    }
    if (!source.local || localVersion(source, own)) {
      for (const name of indexFiles(source, own)) {
        const bucket = loadBucket(source, name, own, ownWarnings, config.knowledge.summaryChars);
        if (!bucket) continue;
        const shown = source.local ? `${source.label}/${source.index}/${name}` : `${source.index}/${name}`;
        if (owners.has(bucket.id)) {
          indexErrors.push(`${shown}: bucket "${bucket.id}" is already defined by ${owners.get(bucket.id)}`);
          continue;
        }
        owners.set(bucket.id, shown);
        buckets.push(bucket);
      }
    }
    indexErrors.push(...own.map((error) => (source.local ? `${source.label}: ${error}` : error)));
    warnings.push(...ownWarnings.map((warning) => (source.local ? `${source.label}: ${warning}` : warning)));
  }
  errors.push(...indexErrors);
  return { config, buckets, errors, indexErrors, indexed: !indexErrors.length, warnings };
}

// A local source's optional config.json holds only `version`. Returns whether the source is of this plugin's version.
function localVersion(source, errors) {
  if (!isFile(path.join(source.base, 'config.json'))) return true;
  const raw = readJson(source.base, 'config.json', errors, 'its source');
  if (!raw) return false;
  checkKeys(raw, ['version'], 'config.json', errors);
  const problem = versionProblem('config.json', raw.version);
  if (problem) errors.push(problem);
  return raw.version === VERSION;
}

// The .json files in a source's knowledge folder, in file-name order: the bucket load order.
// A folder that is there but cannot be listed is an error, not an empty list: no index then says the project indexes
// nothing, and a throw here would cost a hook every line it had not printed yet.
function indexFiles(source, errors) {
  const dir = path.join(source.base, source.index);
  if (!isDirectory(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    errors.push(`${source.index}: the knowledge folder is there but cannot be read, so nothing says which buckets this project has`);
    return [];
  }
}

// Paths in errors are relative to the source; a local source's docs leave with absolute paths.
// `summaryChars` is the project's `knowledge.summaryChars`, which holds for a local source's docs as well: one session
// reads both in one search result.
function loadBucket(source, name, errors, warnings = [], summaryChars = DEFAULTS.knowledge.summaryChars) {
  const root = source.base;
  const scope = source.local ? 'its source' : 'the project';
  const file = `${source.index}/${name}`;
  const id = name.slice(0, -'.json'.length);
  if (!BUCKET_ID.test(id)) {
    errors.push(`${file}: the file name is the bucket id: use lowercase letters, digits, and "-"`);
    return null;
  }
  const raw = readJson(root, file, errors, scope);
  if (!raw) return null;
  checkKeys(raw, ['dir', 'description', 'always', 'docs'], file, errors);

  const dir = insidePath(root, '', raw.dir);
  if (dir && !existsSync(path.join(root, dir))) {
    errors.push(`${file}: "dir": ${JSON.stringify(raw.dir)} does not exist (relative to ${root})`);
    return null;
  }
  if (!dir || !isDirectory(path.join(root, dir))) {
    errors.push(`${file}: "dir" must be a folder inside ${scope}`);
    return null;
  }
  if (typeof raw.description !== 'string' || raw.description.trim() === '') {
    errors.push(`${file}: "description" must say what the bucket covers`);
  } else if (raw.description === `Docs in ${dir}.`) {
    warnings.push(`${file}: "description" is still the placeholder ${JSON.stringify(raw.description)}; say what the bucket covers`);
  }

  const docs = [];
  if (!isObject(raw.docs)) {
    errors.push(`${file}: "docs" must map each doc to its summary and tags`);
  } else {
    for (const [doc, entry] of Object.entries(raw.docs)) {
      const rel = docPath(root, dir, doc, `${file}: "docs"`, docs.map((known) => known.path), errors);
      if (rel) docs.push({ path: rel, ...docEntry(entry, `${file}: "docs": ${rel}`, errors, summaryChars) });
    }
    if (Object.keys(raw.docs).length === 0) errors.push(`${file}: "docs" lists no docs`);
  }

  const always = [];
  if (!Array.isArray(raw.always ?? [])) {
    errors.push(`${file}: "always" must be a list of doc paths`);
  } else {
    for (const doc of raw.always ?? []) {
      const rel = docPath(root, dir, doc, `${file}: "always"`, always, errors);
      if (!rel) continue;
      always.push(rel);
      if (!docs.some((known) => known.path === rel)) errors.push(`${file}: "always": ${rel} has no entry in "docs"`);
    }
  }

  for (const doc of markdownFiles(root, dir)) {
    if (doc !== `${dir}/README.md` && !docs.some((known) => known.path === doc)) {
      // A name no index may hold has no entry it could be given: the way on is the name, not the index.
      if (CONTROL.test(doc)) errors.push(`${quotedPath(doc)}: has a control character in its name, which no entry in ${file} may name: rename the file, or delete it`);
      else errors.push(`${doc}: has no entry in ${file}; add it to "docs" with a summary, or delete it`);
    }
  }

  const shown = (rel) => (source.local ? path.join(root, rel) : rel);
  const label = source.local ? source.label : null;
  const out = docs.map((doc) => ({ ...doc, path: shown(doc.path), source: label }));
  // The docs of each tag, in "docs" order.
  const tags = {};
  for (const doc of out) {
    for (const tag of doc.tags) {
      if (!Object.hasOwn(tags, tag)) tags[tag] = [];
      tags[tag].push(doc.path);
    }
  }
  return { id, source: label, dir: shown(dir), description: raw.description, always: always.map(shown), docs: out, tags };
}

// The tags the plugin's agents and skills ask for: the list under "## Tags" in the knowledge skill.
let vocabulary;
export function tagVocabulary() {
  const skill = () => readFileSync(path.join(import.meta.dirname, '../skills/knowledge/SKILL.md'), 'utf8');
  vocabulary ??= [...(/^## Tags\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(skill())?.[1] ?? '').matchAll(/^- `([a-z0-9_]+)`:/gm)].map(([, tag]) => tag);
  return vocabulary;
}

// Warnings for tags outside the vocabulary, with the closest tag within 2 edits, and a note on docs no route reaches:
// neither tagged nor "always". A project may route its own tags, so none of these fail the check.
export function tagWarnings(buckets, known = tagVocabulary()) {
  const warnings = [];
  let untagged = 0;
  const docs = buckets.flatMap((bucket) => bucket.docs.map((doc) => ({ doc, always: bucket.always.includes(doc.path) })));
  for (const { doc, always } of docs) {
    if (!doc.tags.length && !always) untagged += 1;
    for (const tag of doc.tags.filter((each) => !known.includes(each))) {
      const near = known.map((each) => [editDistance(tag, each), each]).sort((a, b) => a[0] - b[0])[0];
      const hint = near && near[0] <= 2 ? `did you mean ${JSON.stringify(near[1])}?` : 'only a skill or dispatch of your own routes to it';
      warnings.push(`${doc.path}: tag ${JSON.stringify(tag)} is not one the plugin asks for; ${hint}`);
    }
  }
  const notes = untagged ? [`${untagged} of ${docs.length} docs have no tags; no agent routes to them`] : [];
  return { warnings, notes };
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// A bucket's doc path as its folder joins it: the path from the project root, or null when it leaves the bucket or is no
// .md path. `joined` is insidePath's answer on a disk, or joinedInside's on a tree with none.
const bucketDoc = (joined) => (joined && joined.endsWith('.md') ? joined : null);
const notInBucket = (where, doc) => `${where}: ${JSON.stringify(doc)} must be a relative .md path inside the bucket`;

// The `always` docs of one index file, from its text alone, as paths from the project root: what the start hook names to
// every session. For a tree that is not checked out, such as the default branch on GitHub (pr-auto-merge.mjs startDocs):
// it checks no file on any disk. Throws, naming `file`, on text whose `dir` or `always` loadBucket would reject by path.
export function indexedAlways(text, file) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: invalid JSON (${error.message})`);
  }
  if (!isObject(raw)) throw new Error(`${file}: an index must be an object`);
  const dir = joinedInside('', raw.dir);
  if (!dir) throw new Error(`${file}: "dir" must be a folder inside the project`);
  if (!Array.isArray(raw.always ?? [])) throw new Error(`${file}: "always" must be a list of doc paths`);
  return (raw.always ?? []).map((doc) => {
    const rel = bucketDoc(joinedInside(dir, doc));
    if (!rel) throw new Error(notInBucket(`${file}: "always"`, doc));
    // The same name docPath refuses, so this reader and the check agree on which docs a session is held to.
    if (CONTROL.test(rel)) throw new Error(`${file}: "always": ${quotedPath(rel)} has a control character in its name: rename the file`);
    return rel;
  });
}

// Returns the path relative to the project, or null after adding the reason to `errors`.
function docPath(root, dir, doc, where, seen, errors) {
  const rel = bucketDoc(insidePath(root, dir, doc));
  if (!rel) {
    errors.push(notInBucket(where, doc));
  } else if (CONTROL.test(rel)) {
    // Every command that lists docs writes one path a line, in tab-separated fields, and a session opens what it reads
    // there: a name holding a tab or a line break would be a row of its own, so no index may name one.
    errors.push(`${where}: ${quotedPath(rel)} has a control character in its name, which every command that lists docs would write into a line of its own: rename the file`);
  } else if (!isFile(path.join(root, rel))) {
    errors.push(`${where}: ${rel} does not exist`);
  } else if (seen.includes(rel)) {
    errors.push(`${where}: ${rel} is listed twice`);
  } else {
    return rel;
  }
  return null;
}

// Returns { summary, tags }, with only the valid parts, after adding any problem to `errors`.
// `summaryChars` is config.json `knowledge.summaryChars`, the longest summary this project allows.
function docEntry(entry, where, errors, summaryChars) {
  if (!isObject(entry)) {
    errors.push(`${where} must be an object with "summary" and "tags"`);
    return { summary: '', tags: [] };
  }
  checkKeys(entry, ['summary', 'tags'], where, errors);
  let summary = entry.summary;
  if (typeof summary !== 'string' || summary.trim() === '' || CONTROL.test(summary)) {
    errors.push(`${where} needs a one-line "summary" of what the doc covers`);
    summary = '';
  } else if (summary.length > summaryChars) {
    errors.push(`${where}: "summary" is ${summary.length} characters, over knowledge.summaryChars (${summaryChars}): ${ROOM}`);
  }
  if (!Array.isArray(entry.tags ?? [])) {
    errors.push(`${where}: "tags" must be a list of tags`);
    return { summary, tags: [] };
  }
  const tags = [];
  for (const tag of entry.tags ?? []) {
    if (typeof tag !== 'string' || !TAG.test(tag) || tag === 'always') {
      errors.push(`${where}: tag ${JSON.stringify(tag)} must be snake_case and not "always"`);
    } else if (!tags.includes(tag)) {
      tags.push(tag);
    }
  }
  return { summary, tags };
}

// The docs this plugin ships beneath a project's own knowledge, keyed by their flag in config.json `knowledge.defaults`:
// the tag that routes to each, and its absolute path. A new shipped default is a new row here and in the config schema.
const DEFAULT_DOCS = {
  codeStyle: { tag: 'code_style', path: path.join(import.meta.dirname, '../skills/knowledge/references/code-style.md') },
};

// The absolute paths of the default docs `tags` route to, leaving out each one whose flag in `defaults` is false, and
// each whose path holds a control character: that path comes from where this plugin is installed, and a route writes one
// doc a line for a session to open, so such a path would be a row of its own. `defaultDocProblems` says which were left.
export function defaultDocs(tags, defaults = DEFAULTS.knowledge.defaults, shipped = DEFAULT_DOCS) {
  return routedDefaults(tags, defaults, shipped).filter((row) => !CONTROL.test(row.path)).map((row) => row.path);
}

// One line a default doc this install cannot route, for the command that routes them to print. `shipped` is the table
// above; a caller gives another only to read this rule over a path this install does not have.
export function defaultDocProblems(tags, defaults = DEFAULTS.knowledge.defaults, shipped = DEFAULT_DOCS) {
  return routedDefaults(tags, defaults, shipped).filter((row) => CONTROL.test(row.path)).map((row) =>
    `this plugin's own ${row.tag} doc is left out: it is installed at ${quotedPath(row.path)}, whose name has a control character, and a routed path is written one a line and opened as it is; install the plugin under a path without one`);
}

function routedDefaults(tags, defaults, shipped) {
  return Object.entries(shipped).filter(([name, row]) => tags.includes(row.tag) && defaults[name] !== false).map(([, row]) => row);
}

// The docs to read for `tags`, in bucket order: each bucket's "always" docs, then its docs per tag; then the plugin's
// default docs for those tags, last, since the project's docs win over them. `defaults` is config.json `knowledge.defaults`.
// Object.hasOwn: a tag named like an inherited property, such as `constructor`, must not read Object.prototype.
export function routeKnowledge(buckets, tags, defaults = DEFAULTS.knowledge.defaults) {
  const out = [];
  for (const bucket of buckets) {
    const tagged = tags.flatMap((tag) => (Object.hasOwn(bucket.tags, tag) ? bucket.tags[tag] : []));
    for (const doc of [...bucket.always, ...tagged]) {
      if (!out.includes(doc)) out.push(doc);
    }
  }
  return [...out, ...defaultDocs(tags, defaults)];
}

export function listTags(buckets) {
  const counts = new Map();
  for (const bucket of buckets) {
    for (const [tag, docs] of Object.entries(bucket.tags)) counts.set(tag, (counts.get(tag) ?? 0) + docs.length);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b));
}

// Every doc of every bucket, in bucket order: { path, summary, tags }.
export function indexRows(buckets) {
  return buckets.flatMap((bucket) => bucket.docs);
}

// Each doc path the buckets index, once, in index order. Two buckets may index one doc.
export function indexedPaths(buckets) {
  return [...new Set(indexRows(buckets).map((doc) => doc.path))];
}

// The knowledge budgets, config.json `knowledge.budgets`. Every session and subagent reads the `always` docs, so their
// total warns above `alwaysBytes` and fails above twice that. A route to a tag reads each of its docs whole, so a tagged
// doc above `taggedDocBytes` is over budget, and so is an untagged doc above `untaggedDocBytes` when that is set.
// `enforce` says what over budget does: "warn" prints a warning, and "fail" makes it an error, the `always` total above
// `alwaysBytes` included. `baseline` pins docs that were over budget when "fail" came on, each at a size: a pinned doc
// is a warning until it grows past its pin, which is an error under "fail". A pin above the doc's size, or on a doc
// within budget or no longer indexed, is an error under "fail" too, and a warning under "warn", so under "fail" every
// pin states its doc's size now: a pin left above its doc is headroom to grow back to the old pin, which is the ratchet
// going slack, and `lint budget --pin` lowers and drops pins to close it.
// `complete` is whether `buckets` is every bucket the project indexes: false when an index could not be read, and then
// only the `always` totals are reported, since the bucket that did not load may name a doc or carry the tags that decide
// which budget a doc is held to. The caller reports that read failure; this check judges no doc off a partial index.
// Returns { problems, warnings, summary, always, pins }: `always` is { bytes, budget, buckets: { <id>: bytes } }, for
// aidrian report docs, and `pins` the baseline that pins every doc over budget now, at its size, for `lint budget --pin`.
export function checkBudgets(root, buckets, { alwaysBytes, taggedDocBytes, untaggedDocBytes = null, enforce = 'warn', baseline = {} }, { complete = true } = {}) {
  const size = (doc) => fileBytes(path.resolve(root, doc)) ?? 0;
  const fail = enforce === 'fail';
  const perBucket = buckets.map((bucket) => [bucket.id, bucket.always.reduce((sum, doc) => sum + size(doc), 0)]);
  const total = perBucket.reduce((sum, [, bytes]) => sum + bytes, 0);
  const summary = `${total} of ${alwaysBytes} always-doc bytes${perBucket.length ? ` (${perBucket.map(([id, bytes]) => `${id} ${bytes}`).join(', ')})` : ''}`;
  const always = (over) =>
    `always docs: ${total} bytes, over ${over}; every session and subagent reads them: keep one or two short docs, and move the rest behind tags or to search`;
  const problems = [];
  const warnings = [];
  if (total > 2 * alwaysBytes) problems.push(always(`twice knowledge.budgets.alwaysBytes (${alwaysBytes})`));
  else if (total > alwaysBytes) (fail ? problems : warnings).push(always(`knowledge.budgets.alwaysBytes (${alwaysBytes})`));
  // Two buckets may index one doc: it is measured once, with the tags of both.
  const docs = new Map();
  for (const doc of indexRows(buckets)) docs.set(doc.path, [...new Set([...(docs.get(doc.path) ?? []), ...doc.tags])]);
  const pins = {};
  const pinned = new Set();
  const repin = 'run aidrian lint budget --pin';
  // While a bucket is missing, no doc and no pin below is judged. That bucket may name a doc, and it may carry the tags
  // that decide which budget a doc is held to, so every verdict here would be read off an index this check knows is
  // partial: a doc within its tagged budget would be judged against the untagged one, and a pin the project needs would
  // be named as one to drop. The caller reports the read that failed, which is the one thing to fix first.
  for (const [doc, tags] of complete ? docs : []) {
    const bytes = size(doc);
    const [key, limit, why] = tags.length
      ? ['taggedDocBytes', taggedDocBytes, `every route to ${tags.join(', ')} reads it whole: split it into a short rule card and a reference, or drop its tags so only search finds it`]
      : ['untaggedDocBytes', untaggedDocBytes, 'agents read it whole once search finds it: split it by topic'];
    if (limit === null || bytes <= limit) continue;
    pins[doc] = bytes;
    const over = `${doc}: ${bytes} bytes, over knowledge.budgets.${key} (${limit})`;
    const pin = Object.hasOwn(baseline, doc) ? baseline[doc] : null;
    if (pin === null) {
      (fail ? problems : warnings).push(`${over}; ${why}`);
      continue;
    }
    pinned.add(doc);
    if (bytes > pin) (fail ? problems : warnings).push(`${over}, and past its pin in knowledge.budgets.baseline (${pin}); a pinned doc may only shrink: ${why}`);
    // A pin above its doc holds the cap at the size the doc had when "fail" came on, so the bytes between them are
    // headroom to grow back into: under "fail" the shrink and the lower pin land together, or the check fails.
    else if (bytes < pin) (fail ? problems : warnings).push(`${over}, pinned at ${pin} in knowledge.budgets.baseline: lower the pin to ${bytes}, since the bytes below a pin are room to grow back; ${repin}`);
    else warnings.push(`${over}, pinned in knowledge.budgets.baseline: ${why}`);
  }
  // Same headroom, where the doc fell under its budget or left the index: the pin would cap it at the old size again.
  for (const doc of complete ? Object.keys(baseline).filter((each) => !pinned.has(each)) : []) {
    const state = docs.has(doc) ? 'is within its budget' : 'is not an indexed doc';
    (fail ? problems : warnings).push(`knowledge.budgets.baseline pins ${doc}, which ${state}: drop the pin; ${repin}`);
  }
  return { problems, warnings, summary, always: { bytes: total, budget: alwaysBytes, buckets: Object.fromEntries(perBucket) }, pins };
}

// The line `aidrian check` prints for config.json `knowledge.summaryChars`: the longest summary across all buckets, the
// limit, and the characters left. A summary is an index validity error once it passes the limit, with no warn mode and
// nothing pinned, so the room left is reported on every run: a summary is reworded whenever its doc gains a topic, often
// in a change that has nothing to do with the index, and this line is what tells that change the cliff is one word away.
export function summaryRoom(buckets, summaryChars) {
  const docs = indexRows(buckets);
  const longest = docs.reduce((most, doc) => (doc.summary.length > most.summary.length ? doc : most), { path: null, summary: '' });
  const left = summaryChars - longest.summary.length;
  // This line is printed on success, so the path is quoted as JSON, as the other commands name a path (screen-check.mjs):
  // a line break or an ESC in a doc's name cannot start a line of its own in the output of a check that passed.
  const where = longest.path === null ? 'no doc indexed' : `${quotedPath(longest.path)}, ${left} character${left === 1 ? '' : 's'} left`;
  return `longest ${longest.summary.length} of ${summaryChars} characters (${where})`;
}

// The docs that match `words`, best first. A doc that matches more of the distinct words ranks first, wherever each one
// matches, so a doc whose summary names every word beats one that names a single word in both path and summary. Among
// docs that match as many words, each word scores 2 when it is part of a tag, 1 when it is part of the path, and 1 when
// it is part of the summary; ties keep bucket order. Each hit carries `score` and `matched`, its count of distinct words.
export function searchKnowledge(buckets, words, limit = 8) {
  const terms = words.flatMap((word) => word.toLowerCase().split(/\s+/)).filter(Boolean);
  const hits = [];
  for (const doc of indexRows(buckets)) {
    let score = 0;
    const found = new Set();
    for (const term of terms) {
      const tag = doc.tags.some((each) => each.includes(term));
      const inPath = doc.path.toLowerCase().includes(term);
      const inSummary = doc.summary.toLowerCase().includes(term);
      score += (tag ? 2 : 0) + (inPath ? 1 : 0) + (inSummary ? 1 : 0);
      if (tag || inPath || inSummary) found.add(term);
    }
    if (score > 0) hits.push({ ...doc, score, matched: found.size });
  }
  return hits.sort((a, b) => b.matched - a.matched || b.score - a.score).slice(0, limit);
}

// Drafts a knowledge index for `folder`, a folder of docs: every .md file, a summary drafted from its first heading and
// first sentence, and no tags. The bucket id is the folder name. Returns { file, dir, docs, warnings }; throws when the
// folder is not usable or the index file exists. A doc that links outside the folder is never read, since its text
// would land in a committed index; it is left out, with a warning.
export function initBucket(project, folder) {
  const { root } = project;
  // The limit the drafts are cut to is the project's, so a config this call cannot read whole stops it: drafting against
  // the default would write summaries the project's own limit then rejects, or cut text the project had room for.
  const { config, errors } = loadConfig(project);
  if (errors.length) throw new Error([...errors, 'nothing was written: run aidrian check'].join('\n'));
  const { summaryChars } = config.knowledge;
  const rel = insidePath(root, '', folder);
  if (rel && !existsSync(path.join(root, rel))) {
    throw new Error(`${folder}: no such folder in the project; create it and add your docs (mkdir ${rel}), or pass the folder that holds them`);
  }
  if (!rel || !isDirectory(path.join(root, rel))) throw new Error(`${folder}: must be a folder inside the project`);
  const id = path.basename(rel).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'docs';
  const file = `${project.paths.knowledge}/${id}.json`;
  if (linksOutside(root, file)) throw new Error(`${file}: links outside the project; nothing was written`);
  if (existsSync(path.join(root, file))) throw new Error(`${file} already exists; edit it instead`);
  const docs = {};
  const warnings = [];
  // One list for both the names this refuses and the drafts it writes: read twice, a rename between the two walks would
  // leave a name in the index that no index may hold.
  const files = markdownFiles(root, rel);
  // Nothing is written while a file name holds a control character: no index may name it, so an index written without it
  // would stop every knowledge command until the file is renamed, and this command could not be run again.
  const unnameable = files.filter((doc) => CONTROL.test(doc));
  if (unnameable.length) {
    throw new Error([...unnameable.map((doc) => `${quotedPath(doc)}: has a control character in its name, which no index may name: rename it`), 'nothing was written: rename those files and run this again'].join('\n'));
  }
  for (const doc of files) {
    if (linksOutside(root, doc, rel)) {
      warnings.push(`${doc}: links outside ${rel}; left out`);
      continue;
    }
    // The limit and the one line hold for the file name a doc with no heading and no sentence falls back to, as they do
    // for a draft read from the doc: either way the index this writes must pass the check that reads it, and a file name
    // may be spaces alone. The name with its suffix is left then, which is never empty.
    const name = doc.slice(rel.length + 1);
    const drafted = draftSummary(readFileSync(path.join(root, doc), 'utf8'), summaryChars) || path.basename(doc, '.md');
    docs[name] = { summary: cutTo(oneLine(drafted) || oneLine(name), summaryChars), tags: [] };
  }
  if (Object.keys(docs).length === 0) throw new Error([...warnings, `${rel}: has no .md files`].join('\n'));

  mkdirSync(path.join(root, project.paths.knowledge), { recursive: true });
  writeJson(path.join(root, file), { dir: rel, description: `Docs in ${rel}.`, always: [], docs });
  return { file, dir: rel, docs: Object.keys(docs).length, warnings };
}

// "Heading: first sentence.", one line, cut to `summaryChars`. A draft for a person to correct.
function draftSummary(text, summaryChars) {
  let heading = '';
  let sentence = '';
  let fenced = false;
  for (const line of text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split('\n').map((each) => each.trim())) {
    if (/^(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || line === '' || /^(```|~~~|[|<!])/.test(line)) continue;
    const title = /^#{1,6}\s+(.*)$/.exec(line);
    if (title) {
      heading ||= title[1];
      continue;
    }
    const prose = line.replace(/^([-*+>]|\d+[.)])\s+/, '');
    sentence = /^.*?[.!?](?=\s|$)/.exec(prose)?.[0] ?? prose;
    break;
  }
  return cutTo(oneLine([heading, sentence].filter(Boolean).join(': ')), summaryChars);
}

// `text` as one field of one line: every run of whitespace, a tab or a line break included, becomes one space, every
// other control character goes, and the ends are trimmed. A drafted summary is read from a doc, whose text may hold an
// escape or a C1 control that no summary may have, and from a file name, which may hold the same.
const oneLine = (text) => text.replace(/\s+/gu, ' ').replace(new RegExp(CONTROL.source, 'gu'), '').trim();

// `text` within `summaryChars` characters, the last one an ellipsis where it was cut. The cut never splits a surrogate
// pair: half a character counts against the limit like any other code unit, and search would show it as a replacement.
function cutTo(text, summaryChars) {
  if (text.length <= summaryChars) return text;
  const end = /[\ud800-\udbff]$/u.test(text.slice(0, summaryChars - 1)) ? summaryChars - 2 : summaryChars - 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
}

// The tags the plugin's agents and skills ask for. The list in the knowledge skill is the single source for them.
export function pluginTags() {
  const skill = readFileSync(path.join(import.meta.dirname, '../skills/knowledge/SKILL.md'), 'utf8');
  return [...(skill.split('\n## Tags\n')[1] ?? '').matchAll(/^- `([a-z][a-z0-9_]*)`: /gm)].map((match) => match[1]);
}

function checkKeys(object, allowed, where, errors) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) errors.push(`${where}: unknown key "${key}"`);
  }
}

function markdownFiles(root, dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.md')) out.push(child);
    }
  };
  walk(dir);
  return out.sort();
}
