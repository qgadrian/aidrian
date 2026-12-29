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

// The production loader, so a doc's path is normalized as the command normalizes it and no spelling of a bucket's `dir`
// can make this test disagree with the command. Only the repository's own source is passed, never a developer's
// `.aidrian.local.json` one, so its docs never reach the terms below.
// Index validity is `aidrian check`'s, which `npm run check:static` runs; this file judges terms alone and asserts
// nothing about `errors`, because those also carry the local file's own problems, which no committed index can fix.
// A committed index this cannot read loses the pages the rows name, which the last case reports.
function ownBuckets() {
  const project = findProject(ROOT);
  const own = project.sources.filter((source) => !source.local);
  return loadKnowledge({ ...project, sources: own }).buckets;
}

const docsOf = (buckets) => buckets.flatMap((bucket) => bucket.docs);

// The terms each page's summary must keep. Each was either lost once in review or names content this branch moved onto
// the page. A term is listed on its own, never inside a longer phrase, so dropping one word cannot hide behind another
// that still matches.
const KEPT = [
  ['docs/test-processes.md', [
    'child-process budget', 'per file', 'processor-time', 'load-independent', 'deadlines', 'clock seams',
    'in-process', 'hooks', 'commands', 'hookCall', 'cliCall', 'runCli',
  ]],
  ['docs/releases.md', ['release workflow', 'tags', 'version files', 'first release', 'versions']],
  ['docs/contributing.md', [
    'npm run build and check', 'CI jobs', 'changed-test selection', 'quiet machine', 'skill evals', 'versions',
  ]],
];

// The queries a session asks, and the page that owns the answer. `spawn limit per file` is the reviewer's own, and
// reaches the page on `per file`.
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

// Whether `doc` is what search reaches for `query`, by search's own rules rather than by a phrase match of this file's
// own: a reword that keeps every word still finds the page, and `aidrian-knowledge search --all` lifts the limit, so a
// page search ranks last counts as reached. Ranking is the business of knowledge-search.test.mjs, not of this file.
const reaches = (buckets, query, doc) =>
  searchKnowledge(buckets, [query], docsOf(buckets).length).some((hit) => hit.path === doc);

test('each split page keeps every term its summary is the only place to find', () => {
  const buckets = ownBuckets();
  const lost = [];
  for (const [doc, terms] of KEPT) {
    for (const term of terms) {
      // Search splits a query on whitespace and scores each word on its own, so a term is kept when the page still
      // matches every word of it. A phrase match would fail a reword that keeps the words and the discovery.
      const missing = term.split(/\s+/).filter((word) => !reaches(buckets, word, doc));
      if (missing.length) lost.push(`${doc}: lost "${term}" (no match for ${missing.join(', ')})`);
    }
  }
  assert.deepEqual(lost, []);
});

test('every query a session asks reaches the page that owns the answer', () => {
  const buckets = ownBuckets();
  const unreachable = ANSWERS.filter(([query, owner]) => !reaches(buckets, query, owner))
    .map(([query, owner]) => `${query}: ${owner} not reached`);
  assert.deepEqual(unreachable, []);
});

test('each row names a page the buckets still index, so no row goes stale', () => {
  const buckets = ownBuckets();
  const paths = new Set(docsOf(buckets).map((doc) => doc.path));
  const named = [...new Set([...KEPT.map(([doc]) => doc), ...ANSWERS.map(([, owner]) => owner)])];
  assert.deepEqual(named.filter((doc) => !paths.has(doc)), []);
});
