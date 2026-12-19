import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { selectFeedback } from '../scripts/local-feedback.mjs';

test('Node test discovery skips command scripts and only picks up the test state preload', () => {
  const files = readdirSync(new URL('../scripts/', import.meta.url), { recursive: true });
  // Node's test, test/**/*, test-* and *[._-]test patterns, including versions with type stripping.
  const discovered = /(?:^|\/)(?:test|test\/.*|test-[^/]*|[^/]*[._-]test)\.[cm]?[jt]s$/u;
  assert.deepEqual(files.filter((file) => !file.split('/').includes('node_modules') && discovered.test(file)), ['test-state.mjs']);
});

const host = 'plugins/aidrian/lib/hosts/example.mjs';
const other = 'plugins/aidrian/opencode/example.mjs';
const unused = 'plugins/aidrian/scripts/unused.mjs';
const suite = 'test/host.test.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-feedback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [host, other, unused, suite]) mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  for (const file of [host, other, unused]) writeFileSync(path.join(root, file), '');
  writeFileSync(path.join(root, suite), `import { example } from '../${host}';\n`);
  writeFileSync(path.join(root, 'test/other.test.mjs'), `import '../${other}';\n`);
  return root;
}

test('feedback resolves equal basenames by path and deduplicates directly requested tests', (t) => {
  const root = fixture(t);
  assert.deepEqual(selectFeedback(root, [host]), { targets: [suite] });
  assert.deepEqual(selectFeedback(root, [other]), { targets: ['test/other.test.mjs'] });
  assert.deepEqual(selectFeedback(root, [other, host, suite, host]), { targets: [suite, 'test/other.test.mjs'] });
});

test('feedback matches import lines as text, including examples in comments and templates', (t) => {
  const root = fixture(t);
  const line = `import { example } from '../${host}';`;
  for (const text of [`  ${line} // used here`, `/*\n${line}\n*/`, `const example = \`\n${line}\n\`;`]) {
    writeFileSync(path.join(root, suite), text);
    assert.deepEqual(selectFeedback(root, [host]), { targets: [suite] });
  }
  writeFileSync(path.join(root, suite), `${line} /* trailing block */`);
  assert.ok(selectFeedback(root, [host]).error);
});

test('feedback rejects the whole request on missing, unmatched, noncanonical or linked inputs', (t) => {
  const root = fixture(t);
  symlinkSync('hosts', path.join(root, 'plugins/aidrian/lib/link'));
  symlinkSync('example.mjs', path.join(root, 'plugins/aidrian/lib/hosts/link.mjs'));
  symlinkSync('host.test.mjs', path.join(root, 'test/link.test.mjs'));
  const linked = [host.replace('hosts', 'link'), host.replace('example', 'link'), host.replace('hosts', 'HOSTS')];
  writeFileSync(path.join(root, suite), linked.map((file) => `import '../${file}';`).join('\n'));
  assert.ok(selectFeedback(root, []).error);
  for (const file of [unused, 'plugins/aidrian/missing.mjs', '--watch', path.join(root, host), `./${host}`,
    'test/../test/host.test.mjs', 'test/link.test.mjs', ...linked,
    host.replace('hosts', './hosts'), host.replace('hosts', '../lib/hosts'), host.replace('hosts', '/hosts')]) {
    const result = selectFeedback(root, [suite, file]);
    assert.ok(result.error, file);
    assert.equal(result.targets, undefined, file);
  }
});

test('the advisory preview lists files without running them', () => {
  const file = 'test/test-feedback.test.mjs';
  const result = spawnSync(process.execPath, ['scripts/local-feedback.mjs', '--list', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), file);
  assert.match(result.stderr, /Advisory only/u);
  assert.match(result.stderr, /Nothing ran/u);
});
