// A doc's summary is its only search surface: `aidrian-knowledge search` matches a doc's tags, its path, and its
// summary, never the page's own text. So a wording edit that drops a term retires the page for anyone who looks for it
// by that name, and the doc stays indexed, within budget, and valid while being unreachable. Splitting a card into a
// card and a reference rewrites summaries, which is exactly when terms go missing: one review caught three such losses
// in three rounds, one query at a time. These are the queries a session asks for content this repository moved between
// pages; each must still reach the page that now owns the answer.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { searchKnowledge } from '../plugins/aidrian/lib/knowledge.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const INDEXES = path.join(ROOT, '.aidrian', 'knowledge');

// The committed buckets alone, in file-name order, with no local source, so the answer is this repository's own and no
// developer's `.aidrian.local.json` can change it. Only the fields search reads.
const buckets = readdirSync(INDEXES)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => {
    const index = JSON.parse(readFileSync(path.join(INDEXES, name), 'utf8'));
    const docs = Object.entries(index.docs).map(([doc, entry]) => ({
      path: `${index.dir}/${doc}`,
      summary: entry.summary,
      tags: entry.tags ?? [],
    }));
    return { docs };
  });

const indexed = buckets.reduce((total, bucket) => total + bucket.docs.length, 0);

// Each query, and the doc that owns its answer. A query reaches a doc through the summary, so each row here is a term
// the owning doc's summary must keep. The content each names lives in a section of that page.
const ANSWERS = [
  // The test-process reference: the per-file child-process budget, the clock seams, and the in-process helpers.
  ['spawn limit per file', 'docs/test-processes.md'],
  ['child-process budget', 'docs/test-processes.md'],
  ['in-process hooks', 'docs/test-processes.md'],
  ['in-process commands', 'docs/test-processes.md'],
  ['hookCall', 'docs/test-processes.md'],
  ['cliCall', 'docs/test-processes.md'],
  ['runCli', 'docs/test-processes.md'],
  ['load-independent deadlines', 'docs/test-processes.md'],
  ['clock seams', 'docs/test-processes.md'],
  ['processor-time constants', 'docs/test-processes.md'],
  // The release reference, and the version rule that stayed in the contributing card.
  ['release workflow', 'docs/releases.md'],
  ['first release', 'docs/releases.md'],
  ['version files', 'docs/releases.md'],
  ['versions', 'docs/contributing.md'],
  // The contributing card itself: the commands and the rules a change keeps.
  ['npm run build and check', 'docs/contributing.md'],
  ['changed-test selection', 'docs/contributing.md'],
  ['quiet machine', 'docs/contributing.md'],
  ['skill evals', 'docs/contributing.md'],
];

test('every query a session asks reaches the doc that owns the answer', () => {
  // The limit `aidrian-knowledge search --all` lifts: a doc search ranks last is still found, and ranking is not the
  // claim here. A query that reaches no doc at all and one that reaches the wrong docs both read as the same loss.
  const lost = [];
  for (const [query, owner] of ANSWERS) {
    const hits = searchKnowledge(buckets, [query], indexed).map((hit) => hit.path);
    if (!hits.includes(owner)) lost.push(`${query}: ${owner} not among ${hits.length ? hits.join(', ') : 'no match'}`);
  }
  assert.deepEqual(lost, []);
});

test('each query names a doc the buckets index, so no row of the table goes stale', () => {
  const paths = new Set(buckets.flatMap((bucket) => bucket.docs.map((doc) => doc.path)));
  const missing = [...new Set(ANSWERS.map(([, owner]) => owner))].filter((owner) => !paths.has(owner));
  assert.deepEqual(missing, []);
});
