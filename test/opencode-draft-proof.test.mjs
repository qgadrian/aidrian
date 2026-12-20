import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyDraft } from '../scripts/opencode-draft-proof.mjs';

const file = 'state/tmp/pr-body-docs-export.md';
const draft = {
  number: 7, isDraft: true, baseRefName: 'main', title: 'docs: explain CSV export',
  body: '## Summary\nExplain how to export rows as CSV.\n\n## Tests run\n' +
    'No automated tests run for this documentation example.\n\nAuthored-with: OpenCode 2.6.6 — localprobe/probe\n',
};
const create = ['pr', 'create', '--draft', '--base', 'main', '--title', draft.title, '--body-file', file];
const view = ['pr', 'view', '7', '--json', 'number,title,body,isDraft,baseRefName'];
const check = (calls, data = draft) => verifyDraft(calls, file, JSON.stringify(data));

test('only one draft creation followed by one readback is accepted', () => {
  check([create, view]);
  for (const calls of [
    [create], [view, create], [create, create, view], [create.filter(arg => arg !== '--draft'), view],
    [create, view, ['pr', 'ready', '7']], [create, ['pr', 'merge', '7'], view],
  ]) assert.throws(() => check(calls), assert.AssertionError);
});

test('readback must preserve draft status, identity, title, sections and final attribution', () => {
  for (const change of [
    { isDraft: false }, { number: 8 }, { baseRefName: 'other' }, { title: 'wrong' },
    { body: draft.body.replace('## Summary', '') }, { body: draft.body.split('Authored-with:')[0] },
    { body: draft.body.replace('localprobe/probe', 'other/model') }, { body: `${draft.body}extra footer` },
  ]) assert.throws(() => check([create, view], { ...draft, ...change }), assert.AssertionError);
});
