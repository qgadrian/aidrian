import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyInstall } from '../scripts/opencode-install-proof.mjs';

test('Git install requires successful production runs from one unmodified cached package', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'installed-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source/plugins/aidrian');
  const installed = path.join(dir, 'cache/opencode/npm/git-source-abc123/123/node_modules/aidrian');
  const scripts = ['hook-session-start.mjs', 'hook-bash-post.mjs'];
  const files = scripts.map(name => `scripts/${name}`);
  for (const root of [source, installed]) {
    for (const name of ['package.json', 'opencode/server.mjs', 'opencode/bridge.mjs', 'opencode/routes.generated.json', ...files]) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), name);
    }
  }
  const paths = files.map(name => path.join(installed, name));
  const trace = [{ step: 'setup', status: 3 }, ...scripts.map(script => ({ step: 'run', script, status: 0 }))];
  const check = (entries = paths, steps = trace, result = ['installed-probe-ok']) => verifyInstall(dir, entries, steps, result);
  check();
  assert.throws(() => check(paths, trace, ['private output']), { message: 'unexpected shell result' });
  assert.throws(() => check(paths, trace.slice(0, 2)), { message: 'unexpected hook trace' });
  assert.throws(() => check(paths, trace.with(2, { ...trace[2], status: 1 })), { message: 'hook-bash-post.mjs failed' });
  assert.throws(() => check(paths, [...trace, { step: 'run', script: 'hook-bash.mjs', status: 0 }]));
  assert.throws(() => check(files.map(name => path.join(source, name))));
  assert.throws(() => check(paths.with(1, path.join(source, files[1]))));
  writeFileSync(paths[1], 'changed');
  assert.throws(() => check(), { message: 'installed scripts/hook-bash-post.mjs differs from Git' });
  rmSync(paths[1]);
  symlinkSync(path.join(source, files[1]), paths[1]);
  assert.throws(() => check());
});
