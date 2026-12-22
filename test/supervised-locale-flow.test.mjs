import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advance } from '../scripts/supervised-locales/flow.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'locale-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec = { source: 'en', targets: ['fr'], namespaces: ['news'], request: 'unique',
    cwd: '/checkout', generated: 'keys.d.ts', message: 'Add updates' };
  const files = new Map(['en', 'fr'].map(id => [`locales/${id}/news.json`, '{}\n']));
  const calls = [];
  const ops = {
    inspectWorkspace: () => new Map(files),
    clean: () => true,
    snapshot: () => JSON.stringify([...files]),
    applyMessages: (_, before, changes) => changes.forEach((value, path) => files.set(path, value)),
    runChecks: (_, stage) => calls.push(stage),
    reviewTree: () => ({ tree: 'tree', remoteHead: 'tip' }),
    commitReviewed: () => { calls.push('commit'); return 'sha'; },
    pushReviewed: () => calls.push('push'),
  };
  const run = (action, data) => advance(dir, spec, action, data, ops);
  const proposal = (phase, values) => ({ phase, entries: [{ namespace: 'news', key: ['updates'], values }] });
  const start = () => run('new-key', proposal('new-key', { en: 'Updates' }));
  const sync = () => run('sync', proposal('sync', { fr: 'Actualités' }));
  return { run, start, sync, files, calls, spec, ops, dir };
}

test('changed publication fields invalidate saved approvals', t => {
  const { dir, start, sync, run, calls } = fixture(t);
  start();
  const review = sync();
  const receipt = run('commit', review.digest);
  for (const field of ['tree', 'remoteHead', 'commit']) {
    writeFileSync(join(dir, 'committed.json'), JSON.stringify({ ...receipt, [field]: 'changed' }));
    assert.throws(() => run('push', receipt.digest), /receipt/);
  }
  assert.deepEqual(calls, ['baseline', 'final', 'commit']);
});

test('ordered translator proposals require separate review and publication decisions', t => {
  const { run, start, sync, calls } = fixture(t);
  assert.throws(sync);
  start();
  assert.throws(start);
  const review = sync();
  assert.throws(() => run('commit', 'wrong'));
  assert.throws(() => run('push', review.digest));
  const committed = run('commit', review.digest);
  assert.throws(() => run('commit', review.digest));
  assert.throws(() => run('push', review.digest));
  run('push', committed.digest);
  assert.equal(run('status').stage, 'published');
  assert.throws(() => run('push', committed.digest));
  assert.deepEqual(calls, ['baseline', 'final', 'commit', 'push']);
});

test('changed owner or source snapshot stops continuation', t => {
  const { start, sync, files, spec, run } = fixture(t);
  const source = 'locales/en/news.json';
  files.set(source, '{\n  "old": "Old"\n}\n');
  start();
  spec.owner = 'other';
  assert.throws(sync);
  delete spec.owner;
  assert.throws(() => run('sync', { phase: 'sync', entries: [
    { namespace: 'news', key: ['old'], values: { fr: 'Ancien' } },
  ] }), /different translation keys/);
  files.set(source, files.get(source).replace('Updates', 'Changed'));
  assert.throws(sync, /Changed workspace/);
  assert.equal(files.get('locales/fr/news.json'), '{}\n');
  assert.equal(run('status').stage, 'source-frozen');
});

test('conflicting target paths stop before source changes or checks', t => {
  const { files, calls, run } = fixture(t);
  files.set('locales/fr/news.json', '{\n  "updates": "Existing"\n}\n');
  for (const key of [['updates'], ['updates', 'title']]) {
    assert.throws(() => run('new-key', { phase: 'new-key', entries: [
      { namespace: 'news', key, values: { en: 'Updates' } },
    ] }));
    assert.equal(run('status').stage, 'initial');
    assert.equal(files.get('locales/en/news.json'), '{}\n');
    assert.deepEqual(calls, []);
  }
});

test('uncertain mutations stop automatic replay', t => {
  const { start, sync, run, ops } = fixture(t);
  start();
  const review = sync();
  ops.commitReviewed = () => { throw new Error('hook'); };
  assert.throws(() => run('commit', review.digest), /hook/);
  assert.equal(run('status').stage, 'committing');
  assert.throws(() => run('commit', review.digest));
});
