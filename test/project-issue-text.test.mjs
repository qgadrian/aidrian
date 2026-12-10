// The text a project run keeps of each issue, read from the tracker's own answers (lib/project-issue-text.mjs), as
// Linear's MCP server gives them: `list_issues` cuts each description past 500 characters and ends it with a marker,
// and `get_issue` with relations nests each related issue's id and title. In process, no child process.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { issueReadsOf, partialKeys, recordedTexts, recordIssueReads } from '../plugins/aidrian/lib/project-issue-text.mjs';
import linear from '../plugins/aidrian/lib/trackers/linear.mjs';

const READ = linear.run.textRead;
const SESSION = 'c0ffee00-0000-4000-8000-0000000000aa';
const WHOLE = `## Context\n\n${'Secure inputs in the MVP. '.repeat(40)}\n\n## Acceptance criteria\n\n- [ ] Done.`;
const MARKER = '… (truncated, use `get_issue` for full description)';
// Linear's list_issues answer: the description cut to 500 characters, its marker included.
const listAnswer = (key = 'TAX-17') => ({ issues: [{ id: key, title: 'Build the shell', description: `${WHOLE.slice(0, 500 - MARKER.length)}${MARKER}`, labels: [], statusType: 'unstarted' }], hasNextPage: false });
// Linear's get_issue answer with relations and no field list: the whole description, and each related issue by id and
// title alone.
const getAnswer = (key = 'TAX-17') => ({
  id: key, title: 'Build the shell', description: WHOLE, labels: [{ name: 'frontend' }], statusType: 'unstarted',
  relations: { blocks: [{ id: 'TAX-88', title: 'Build the security screen' }], blockedBy: [{ id: 'TAX-12', title: 'Let taxpayers manage their NIFs' }], relatedTo: [], duplicateOf: null },
});

function folders() {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-text-'));
  return { env: { XDG_STATE_HOME: path.join(root, 'state') }, home: path.join(root, 'home') };
}

test('a list read whose description carries the tracker\'s cut marker is partial, a whole get_issue read is not, and no related issue is read as one', () => {
  const [listed] = issueReadsOf([listAnswer()], READ);
  assert.deepEqual([listed.key, listed.text.partial, listed.text.descriptionCut], ['TAX-17', true, true]);
  const read = issueReadsOf([getAnswer()], READ);
  assert.deepEqual(read.map(({ key }) => key), ['TAX-17'], 'the related issues nested under relations are no reads of their own');
  assert.deepEqual([read[0].text.description, Object.hasOwn(read[0].text, 'partial'), Object.hasOwn(read[0].text, 'descriptionCut')], [WHOLE, false, false]);
  // A get_issue whose field list leaves the description out, as the run's snapshot read once asked for it, holds none.
  assert.deepEqual(issueReadsOf([{ id: 'TAX-17', statusType: 'unstarted', relations: getAnswer().relations }], READ), []);
  const [titled] = issueReadsOf([{ id: 'TAX-17', title: 'Build the shell', relations: getAnswer().relations }], READ);
  assert.equal(titled.text.partial, true, 'an answer with no description field is partial');
  assert.equal(issueReadsOf([{ id: 'TAX-17', title: 'No text', description: null }], READ)[0].text.partial, undefined, 'a description the tracker says is empty is whole');
  assert.equal(issueReadsOf([listAnswer()], { ...READ, truncated: undefined })[0].text.partial, undefined, 'the marker is the adapter\'s to name');
});

test('a whole read wins over a partial one of the same issue, whichever was recorded last', () => {
  for (const order of [['list', 'get'], ['get', 'list'], ['titled', 'list'], ['list', 'titled']]) {
    const { env, home } = folders();
    const answers = { list: listAnswer(), get: getAnswer(), titled: { id: 'TAX-17', title: 'Build the shell' } };
    for (const each of order) recordIssueReads(SESSION, issueReadsOf([answers[each]], READ), { env });
    const texts = recordedTexts(SESSION, ['TAX-17'], { env, home });
    const files = readdirSync(path.join(env.XDG_STATE_HOME, 'aidrian', 'unattended', 'issue-reads', SESSION)).sort();
    if (order.includes('get')) {
      assert.deepEqual([texts['TAX-17'].description, texts['TAX-17'].partial, files], [WHOLE, undefined, ['TAX-17.cut.json', 'TAX-17.json']], order.join(' then '));
    } else {
      // Two partial reads: the cut description says more than none, so it is the one read back.
      assert.deepEqual([texts['TAX-17'].description.endsWith(MARKER), texts['TAX-17'].partial, files], [true, true, ['TAX-17.cut.json', 'TAX-17.part.json']], order.join(' then '));
    }
  }
});

test('partialKeys names each issue whose kept text no whole read gave, in the order asked', () => {
  const { env, home } = folders();
  recordIssueReads(SESSION, issueReadsOf([listAnswer('TAX-2'), getAnswer('TAX-1'), listAnswer('TAX-3')], READ), { env });
  const texts = recordedTexts(SESSION, ['TAX-1', 'TAX-2', 'TAX-3', 'TAX-4'], { env, home });
  assert.deepEqual(partialKeys(texts, ['TAX-3', 'TAX-1', 'TAX-2', 'TAX-4']), ['TAX-3', 'TAX-2']);
});
