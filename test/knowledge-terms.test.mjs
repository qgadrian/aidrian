// A doc's summary is the only surface `aidrian-knowledge search` has: it matches a doc's tags, its path, and its
// summary, never the page's own text. Splitting a card into a card and a reference rewrites summaries, which is exactly
// when a term goes missing, and the doc then stays indexed, within budget, and valid while being unreachable by the
// name a session would use. One review found three such losses in three rounds, one query at a time.
// These are the terms the summaries of this repository's split pages must keep, and the queries that would lose a page
// without them. The example project's own search behaviour, ranking, limits, and `init` are in knowledge-search.test.mjs.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { loadKnowledge, searchKnowledge } from '../plugins/aidrian/lib/knowledge.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

// The production loader, so a doc's path is normalized as the command normalizes it and no spelling of `dir` can make
// this test disagree with the command. A developer's local source is left out: its docs carry `source`, and the terms
// below are this repository's own.
function ownBuckets() {
  const { buckets, errors } = loadKnowledge(findProject(ROOT));
  assert.deepEqual(errors, [], 'this repository\'s own knowledge indexes must be valid');
  return buckets.map((bucket) => ({ ...bucket, docs: bucket.docs.filter((doc) => !doc.source) }));
}

const summaryOf = (buckets, doc) => buckets.flatMap((bucket) => bucket.docs).find((each) => each.path === doc);

// The terms each page's summary must keep. Each one is a term a session searches by, and each was either lost once in
// review or names content this branch moved onto the page. A term is listed on its own, never as part of a longer
// phrase, so dropping one word cannot hide behind another still matching.
const KEPT = [
  ['docs/test-processes.md', [
    'child-process budget', 'per file', 'processor-time', 'deadlines', 'clock seams',
    'in-process', 'hooks', 'commands', 'hookCall', 'cliCall', 'runCli',
  ]],
  ['docs/releases.md', ['release workflow', 'tags', 'version files', 'first release', 'versions']],
  ['docs/contributing.md', [
    'npm run build and check', 'CI jobs', 'changed-test selection', 'quiet machine', 'skill evals', 'versions',
  ]],
];

// The queries a session asks, and the page that owns the answer. A query reaches a page only through the terms above,
// so these fail once one is dropped; `spawn limit per file` is the reviewer's own, and reaches the page on `per file`.
const ANSWERS = [
  ['spawn limit per file', 'docs/test-processes.md'],
  ['in-process hooks', 'docs/test-processes.md'],
  ['in-process commands', 'docs/test-processes.md'],
  ['hookCall', 'docs/test-processes.md'],
  ['cliCall', 'docs/test-processes.md'],
  ['runCli', 'docs/test-processes.md'],
  ['load-independent deadlines', 'docs/test-processes.md'],
  ['release workflow', 'docs/releases.md'],
  ['first release', 'docs/releases.md'],
  ['versions', 'docs/contributing.md'],
  ['changed-test selection', 'docs/contributing.md'],
  ['skill evals', 'docs/contributing.md'],
];

test('each split page keeps every term its summary is the only place to find', () => {
  const buckets = ownBuckets();
  const lost = [];
  for (const [doc, terms] of KEPT) {
    const entry = summaryOf(buckets, doc);
    if (!entry) {
      lost.push(`${doc}: no longer indexed`);
      continue;
    }
    // Where search looks: the tags, the path, and the summary.
    const surface = [entry.summary, entry.path, ...entry.tags].join(' ').toLowerCase();
    for (const term of terms) if (!surface.includes(term.toLowerCase())) lost.push(`${doc}: lost "${term}"`);
  }
  assert.deepEqual(lost, []);
});

test('every query a session asks reaches the page that owns the answer', () => {
  const buckets = ownBuckets();
  // The limit `aidrian-knowledge search --all` lifts: a page search ranks last is still found, and ranking is the
  // business of knowledge-search.test.mjs, not of this file.
  const indexed = buckets.reduce((total, bucket) => total + bucket.docs.length, 0);
  const unreachable = [];
  for (const [query, owner] of ANSWERS) {
    const hits = searchKnowledge(buckets, [query], indexed).map((hit) => hit.path);
    if (!hits.includes(owner)) unreachable.push(`${query}: ${owner} not among ${hits.length ? hits.join(', ') : 'no match'}`);
  }
  assert.deepEqual(unreachable, []);
});

test('each row names a page the buckets still index, so no row goes stale', () => {
  const buckets = ownBuckets();
  const paths = new Set(buckets.flatMap((bucket) => bucket.docs.map((doc) => doc.path)));
  const named = [...new Set([...KEPT.map(([doc]) => doc), ...ANSWERS.map(([, owner]) => owner)])];
  assert.deepEqual(named.filter((doc) => !paths.has(doc)), []);
});
