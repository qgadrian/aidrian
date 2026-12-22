import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepare, verifyDraft } from '../scripts/opencode-draft-proof.mjs';

const file = 'state/tmp/pr-body-docs-export.md';
const draft = {
  number: 7, isDraft: true, baseRefName: 'main', title: 'docs: explain CSV export',
  body: '## Summary\nExplain how to export rows as CSV.\n\n## Tests run\n' +
    'No automated tests run for this documentation example.\n\nAuthored-with: OpenCode 2.6.6 — localprobe/probe\n',
};
const create = ['pr', 'create', '--draft', '--base', 'main', '--title', draft.title, '--body-file', file];
const view = ['pr', 'view', '7', '--json', 'number,title,body,isDraft,baseRefName'];
const check = (calls, data = draft) => verifyDraft(calls, file, JSON.stringify(data));

test('successful draft readback reports the release observed during installation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = name => join(dir, name);
  for (const folder of ['bin', '.aidrian']) mkdirSync(path(folder));
  writeFileSync(path('opencode.json'), '{}');
  const proof = prepare({ dir, file: path, binary: 'opencode',
    run: (command, flag) => command === 'opencode' && flag === '--version' ? 'opencode v2.14.3\n' : '' });
  const args = create.with(-1, path('probe-state/tmp/pr-body-docs-export.md'));
  writeFileSync(path('calls'), [args, view].map(row => JSON.stringify(row)).join('\n'));
  const messages = [1, 2, 3].map(step => ({ role: 'tool', tool_call_id: `call_${step}`, content: JSON.stringify(draft) }));
  proof.call({ messages }, 3);
  const log = t.mock.method(console, 'log', () => {});
  proof.verify();
  assert.match(log.mock.calls[0].arguments[0], /^OpenCode 2\.14\.3 loaded pr-write/u);
});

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
