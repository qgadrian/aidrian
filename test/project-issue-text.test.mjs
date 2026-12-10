// The text a project run keeps of each issue, read from the tracker's own answers (lib/project-issue-text.mjs), as
// Linear's MCP server gives them: `list_issues` cuts each description past 500 characters and ends it with a marker,
// and `get_issue` with relations nests each related issue's id and title. In process, no child process.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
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
const readsIn = (env) => path.join(env.XDG_STATE_HOME, 'aidrian', 'unattended', 'issue-reads', SESSION);
// What the reads of `answer` by Linear's tool `tool` record.
const readsOf = (answer, tool) => issueReadsOf([answer], READ, tool);

test('a list read whose description carries the tracker\'s cut marker is partial, a whole get_issue read is not, and no related issue is read as one', () => {
  const [listed] = readsOf(listAnswer(), 'list_issues');
  assert.deepEqual([listed.key, listed.text.partial, listed.text.descriptionCut], ['TAX-17', true, true]);
  const read = readsOf(getAnswer(), 'get_issue');
  assert.deepEqual(read.map(({ key }) => key), ['TAX-17'], 'the related issues nested under relations are no reads of their own');
  assert.deepEqual([read[0].text.description, Object.hasOwn(read[0].text, 'partial'), Object.hasOwn(read[0].text, 'descriptionCut')], [WHOLE, false, false]);
  // A get_issue whose field list leaves the description out, as the run's snapshot read once asked for it, holds none.
  assert.deepEqual(readsOf({ id: 'TAX-17', statusType: 'unstarted', relations: getAnswer().relations }, 'get_issue'), []);
  for (const tool of ['get_issue', 'list_issues']) {
    const [titled] = readsOf({ id: 'TAX-17', title: 'Build the shell', relations: getAnswer().relations }, tool);
    assert.equal(titled.text.partial, true, `${tool}: an answer with no description field is partial`);
  }
  assert.equal(readsOf({ id: 'TAX-17', title: 'No text', description: null }, 'get_issue')[0].text.partial, undefined, 'a description the tracker says is empty is whole');
  assert.equal(issueReadsOf([listAnswer()], { ...READ, truncated: undefined }, 'list_issues')[0].text.partial, undefined, 'the marker is the adapter\'s to name');
});

test('only the tool that cuts a description marks it cut, by its whole marker', () => {
  // An issue whose own description ends with the marker's words: whole from get_issue, which cuts nothing.
  const own = { id: 'TAX-17', title: 'Quote Linear', description: `Linear ends a cut text with${MARKER}` };
  assert.equal(readsOf(own, 'get_issue')[0].text.partial, undefined, 'get_issue answers the whole description');
  assert.equal(readsOf({ issues: [own] }, 'list_issues')[0].text.partial, true, 'list_issues cuts it');
  const bare = { id: 'TAX-17', title: 'Quote Linear', description: `Ends with ${MARKER.slice(2)}` };
  assert.equal(readsOf({ issues: [bare] }, 'list_issues')[0].text.partial, undefined, 'the words without the ellipsis are no marker');
  assert.equal(readsOf({ issues: [own] }, undefined)[0].text.partial, undefined, 'no tool named, nothing is cut');
});

test('of two objects of one issue in one answer, the better read is kept, the later of equals', () => {
  const titled = { id: 'TAX-17', title: 'Build the shell' };
  const cut = listAnswer().issues[0];
  for (const [objects, want] of [
    [[getAnswer(), titled], WHOLE], [[titled, getAnswer()], WHOLE], [[getAnswer(), { issues: [cut] }], WHOLE],
    [[{ issues: [cut] }, titled], cut.description], [[titled, { issues: [cut] }], cut.description],
    [[{ ...cut, title: 'first' }, { issues: [cut] }], cut.description],
  ]) {
    const reads = issueReadsOf(objects, READ, 'list_issues');
    assert.deepEqual([reads.length, reads[0].text.description], [1, want], JSON.stringify(objects).slice(0, 80));
  }
  assert.equal(issueReadsOf([{ ...cut, title: 'first' }, { issues: [cut] }], READ, 'list_issues')[0].text.title, 'Build the shell', 'the later of equals');
});

test('a read an earlier plugin version recorded, with no whole mark, reads as partial', () => {
  const { env, home } = folders();
  mkdirSync(readsIn(env), { recursive: true, mode: 0o700 });
  // The record the previous version wrote of a list_issues read: in `<KEY>.json`, with no partial or whole field.
  writeFileSync(path.join(readsIn(env), 'TAX-17.json'), JSON.stringify({ key: 'TAX-17', title: 'Build the shell', description: listAnswer().issues[0].description, criteria: '', labels: [], at: new Date().toISOString() }), { mode: 0o600 });
  const texts = recordedTexts(SESSION, ['TAX-17'], { env, home });
  assert.deepEqual([texts['TAX-17'].partial, partialKeys(texts, ['TAX-17'])], [true, ['TAX-17']]);
  // A whole read made since replaces it, and says so.
  recordIssueReads(SESSION, readsOf(getAnswer(), 'get_issue'), { env });
  assert.equal(recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'].partial, undefined);
});

test('a whole read in a later marks folder wins over a partial one in the first', () => {
  for (const partial of ['list', 'titled']) {
    const { env, home } = folders();
    recordIssueReads(SESSION, partial === 'list' ? readsOf(listAnswer(), 'list_issues') : readsOf({ id: 'TAX-17', title: 'Build the shell' }, 'get_issue'), { env });
    recordIssueReads(SESSION, readsOf(getAnswer(), 'get_issue'), { env: { XDG_STATE_HOME: path.join(home, '.local', 'state') } });
    const texts = recordedTexts(SESSION, ['TAX-17'], { env, home });
    assert.deepEqual([texts['TAX-17'].description, texts['TAX-17'].partial], [WHOLE, undefined], partial);
  }
  // Two partial reads across the folders: the cut description in the later one says more than none in the first.
  const { env, home } = folders();
  recordIssueReads(SESSION, readsOf({ id: 'TAX-17', title: 'Build the shell' }, 'get_issue'), { env });
  recordIssueReads(SESSION, readsOf(listAnswer(), 'list_issues'), { env: { XDG_STATE_HOME: path.join(home, '.local', 'state') } });
  assert.equal(recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'].description.endsWith(MARKER), true);
});

test('a recorded file that fails a check is skipped, never erasing a valid read beside it or in a later folder', () => {
  const titledRead = { key: 'TAX-17', title: 'Build the shell', criteria: '', labels: [] };
  for (const bad of ['not json', 'another key', 'a symlink']) {
    const { env, home } = folders();
    recordIssueReads(SESSION, readsOf(listAnswer(), 'list_issues'), { env });
    const file = path.join(readsIn(env), 'TAX-17.part.json');
    if (bad === 'a symlink') symlinkSync(path.join(readsIn(env), 'TAX-17.cut.json'), file);
    else writeFileSync(file, bad === 'not json' ? '{' : JSON.stringify({ ...titledRead, key: 'TAX-18' }), { mode: 0o600 });
    const text = recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'];
    assert.deepEqual([text?.partial, text?.description.endsWith(MARKER)], [true, true], `a cut read beside ${bad}`);
  }
  // A file that is no JSON in the first folder, and the only read in the later one.
  const { env, home } = folders();
  mkdirSync(readsIn(env), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(readsIn(env), 'TAX-17.json'), '{', { mode: 0o600 });
  recordIssueReads(SESSION, readsOf(listAnswer(), 'list_issues'), { env: { XDG_STATE_HOME: path.join(home, '.local', 'state') } });
  assert.equal(recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17']?.partial, true, 'the later folder\'s read');
});

test('of the reads of the best kind, the latest wins, whatever folder holds it', () => {
  const [older, newer] = [Date.parse('2026-12-01T10:00:00Z'), Date.parse('2026-12-01T11:00:00Z')];
  const whole = (title) => readsOf({ ...getAnswer(), title }, 'get_issue');
  for (const [first, later, want] of [[older, newer, 'later'], [newer, older, 'first'], [older, older, 'first']]) {
    const { env, home } = folders();
    recordIssueReads(SESSION, whole('first'), { env, now: first });
    recordIssueReads(SESSION, whole('later'), { env: { XDG_STATE_HOME: path.join(home, '.local', 'state') }, now: later });
    assert.equal(recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'].title, want);
  }
  // A record an earlier plugin version wrote, with no whole mark, against a cut read: the newer one, whichever it is, and
  // a record with no time is the older.
  for (const [legacy, cut, want] of [[older, newer, 'cut'], [newer, older, 'legacy'], [undefined, older, 'cut']]) {
    const { env, home } = folders();
    recordIssueReads(SESSION, readsOf({ issues: [{ ...listAnswer().issues[0], title: 'cut' }] }, 'list_issues'), { env, now: cut });
    writeFileSync(path.join(readsIn(env), 'TAX-17.json'), JSON.stringify({ key: 'TAX-17', title: 'legacy', description: 'Rows.', criteria: '', labels: [], ...(legacy ? { at: new Date(legacy).toISOString() } : {}) }), { mode: 0o600 });
    const text = recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'];
    assert.deepEqual([text.title, text.partial], [want, true]);
  }
});

test('a time that is no date string counts as the oldest, never throwing, and the epoch is a time', () => {
  // A whole read in the first folder with the given `at`, and one in the later folder at `later`, or with no `at`.
  const timed = (at, later) => {
    const { env, home } = folders();
    mkdirSync(readsIn(env), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(readsIn(env), 'TAX-17.json'), JSON.stringify({ key: 'TAX-17', title: 'first', description: 'Rows.', criteria: '', labels: [], whole: true, ...(at === undefined ? {} : { at }) }), { mode: 0o600 });
    const home2 = { XDG_STATE_HOME: path.join(home, '.local', 'state') };
    mkdirSync(readsIn(home2), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(readsIn(home2), 'TAX-17.json'), JSON.stringify({ key: 'TAX-17', title: 'later', description: 'Rows.', criteria: '', labels: [], whole: true, ...(later === undefined ? {} : { at: later }) }), { mode: 0o600 });
    return recordedTexts(SESSION, ['TAX-17'], { env, home })['TAX-17'].title;
  };
  // 99999 reads as a far year to Date.parse, so a number taken for a time would win.
  for (const at of [99999, null, 'not a date', { toString: 1 }, { toString: 1, valueOf: 1 }]) {
    assert.equal(timed(at, '2026-12-01T10:00:00Z'), 'later', JSON.stringify(at));
  }
  assert.equal(timed(undefined, new Date(0).toISOString()), 'later', 'the epoch is newer than no time');
  assert.equal(timed(new Date(0).toISOString(), undefined), 'first', 'and stays so in the first folder');
});

test('a whole read wins over a partial one of the same issue, whichever was recorded last', () => {
  for (const order of [['list', 'get'], ['get', 'list'], ['titled', 'list'], ['list', 'titled']]) {
    const { env, home } = folders();
    const answers = { list: [listAnswer(), 'list_issues'], get: [getAnswer(), 'get_issue'], titled: [{ id: 'TAX-17', title: 'Build the shell' }, 'get_issue'] };
    for (const each of order) recordIssueReads(SESSION, readsOf(...answers[each]), { env });
    const texts = recordedTexts(SESSION, ['TAX-17'], { env, home });
    const files = readdirSync(readsIn(env)).sort();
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
  recordIssueReads(SESSION, [...readsOf(listAnswer('TAX-2'), 'list_issues'), ...readsOf(getAnswer('TAX-1'), 'get_issue'), ...readsOf(listAnswer('TAX-3'), 'list_issues')], { env });
  const texts = recordedTexts(SESSION, ['TAX-1', 'TAX-2', 'TAX-3', 'TAX-4'], { env, home });
  assert.deepEqual(partialKeys(texts, ['TAX-3', 'TAX-1', 'TAX-2', 'TAX-4']), ['TAX-3', 'TAX-2']);
});
