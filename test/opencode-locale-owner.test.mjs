import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readProposal } from '../scripts/supervised-locales/opencode.mjs';

const spec = { owner: 'translator', parent: 'ses_root', session: 'ses_child', directory: '/fixture', request: 'unique' };
const entries = [{ namespace: 'news', key: ['updates'], values: { en: 'Updates' } }];
const text = JSON.stringify({ request: spec.request, phase: 'new-key', entries });

function fixture() {
  const root = { id: spec.parent, projectID: 'global', location: { directory: spec.directory } };
  const child = { ...root, id: spec.session, parentID: root.id, agent: spec.owner };
  const message = { id: 'msg_exact', type: 'assistant', agent: spec.owner, finish: 'stop',
    time: { created: 1, completed: 2 }, content: [{ type: 'text', text }] };
  const paths = [];
  function transport(path, directory) {
    assert.equal(directory, spec.directory);
    paths.push(path);
    return { data: [root, child, message][paths.length - 1] };
  }
  return { root, child, message, paths, transport };
}

test('only the pinned root, child and exact assistant are read', async () => {
  const { paths, transport } = fixture();
  assert.deepEqual(await readProposal(spec, 'msg_exact', transport), { phase: 'new-key', entries });
  assert.deepEqual(paths, ['/api/session/ses_root', '/api/session/ses_child', '/api/session/ses_child/message/msg_exact']);
});

test('rejects identity and lineage drift before reading any answer', async () => {
  for (const [target, patch] of [
    ['root', { parentID: 'ses_other' }], ['root', { id: 'ses_other' }], ['root', { fork: {} }],
    ['root', { revert: {} }], ['root', { location: {} }], ['child', { parentID: 'ses_other' }],
    ['child', { agent: 'scout' }], ['child', { id: 'ses_other' }], ['child', { projectID: 'other' }],
    ['child', { location: { directory: '/other' } }], ['child', { fork: {} }], ['child', { revert: {} }],
  ]) {
    const data = fixture();
    Object.assign(data[target], patch);
    await assert.rejects(readProposal(spec, 'msg_exact', data.transport));
    assert.ok(data.paths.length < 3);
  }
  const { paths, transport } = fixture();
  await assert.rejects(readProposal(spec, 'msg_a/..', transport));
  assert.deepEqual(paths, []);
});

test('rejects incomplete, ambiguous or mismatched proposals without quoting contents', async () => {
  const part = { type: 'text', text };
  const invalid = ['private', text + text, text.replace('unique', 'stale'), text.replace('new-key', 'other'),
    text.replace('Updates', 'é'.repeat(33000)), text.replace('{', '{"request":"other",'),
    text.replace('"namespace"', '"path":"private","namespace"')];
  for (const patch of [
    { type: 'user' }, { agent: 'scout' }, { id: 'msg_old' }, { time: { created: 1 } }, { finish: 'length' },
    { error: {} }, { retry: {} }, { content: [part, part] }, { content: [{ ...part, type: 'reasoning' }] },
    ...invalid.map(value => ({ content: [{ type: 'text', text: value }] })),
  ]) {
    const { message, transport } = fixture();
    Object.assign(message, patch);
    await assert.rejects(readProposal(spec, 'msg_exact', transport), { message: 'Cannot verify OpenCode locale proposal' });
  }
});
