import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, linkSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import test from 'node:test';
import { repo } from './review-run-fixture.mjs';
import { applyMessages, inspectWorkspace, localePaths, runChecks } from '../scripts/supervised-locales/workspace.mjs';

const scope = { source: 'en', targets: ['fr'], namespaces: ['common'], generated: 'src/keys.d.ts' };
const source = 'locales/en/common.json';
const target = 'locales/fr/common.json';

test('only literal, distinct project paths enter the operator scope', () => {
  assert.deepEqual(localePaths(scope), [source, target, scope.generated]);
  for (const bad of [{ targets: ['EN'] }, { source: '..' }, { namespaces: ['*'] },
    { generated: '../other.d.ts' }, { generated: target }]) {
    assert.throws(() => localePaths({ ...scope, ...bad }));
  }
});

test('exclusive checkout validates every proposed write and every check boundary', t => {
  // process-proof: the operator must compare the actual branch, index and tracked files with a committed tree.
  const { dir, git, write } = repo(t, { change(write, dir) {
    for (const file of localePaths(scope)) write(file, '{}');
    write('scripts/i18n-audit.mjs', `
      import fs from 'node:fs';
      fs.appendFileSync('.git/order', process.argv.slice(2).join(' ') + '\\n');
      if (fs.existsSync('.git/mutate')) fs.writeFileSync(fs.readFileSync('.git/mutate', 'utf8'), 'unexpected');
      console.log('{}');
    `);
    write('bin/npm', `#!/bin/sh
echo "$*" >> .git/order
if [ "$2" = i18n:gen-keys ]; then echo generated > src/keys.d.ts; fi
`);
    chmodSync(`${dir}/bin/npm`, 0o755);
  } });
  // process-proof: pin checks to the fixture's exact commit, not a moving symbolic name.
  const base = git('rev-parse', 'HEAD');
  const spec = { ...scope, cwd: dir, branch: 'feat', base };
  const read = file => readFileSync(`${dir}/${file}`, 'utf8');
  const env = process.env;
  process.env = { ...env, PATH: `${dir}/bin:${env.PATH}` };
  t.after(() => { process.env = env; });
  for (const bad of [{ branch: 'other' }, { base: '0'.repeat(40) }, { cwd: `${dir}/src` }]) {
    assert.throws(() => inspectWorkspace({ ...spec, ...bad }));
  }
  const before = inspectWorkspace(spec);
  assert.deepEqual(before, new Map([[source, '{}'], [target, '{}']]));
  for (const file of [scope.generated, 'src/app.js']) {
    assert.throws(() => applyMessages(spec, before, new Map([[source, 'changed'], [file, 'oops']])));
    assert.equal(read(source), '{}');
  }
  write(target, 'stale');
  assert.throws(() => applyMessages(spec, before, new Map([[source, 'changed']])));
  assert.equal(read(source), '{}');
  write(target, '{}');
  applyMessages(spec, before, new Map([[target, '{"x":"été"}']]));
  assert.equal(read(target), '{"x":"été"}');
  assert.throws(() => runChecks(spec, 'other'));
  runChecks(spec, 'baseline');
  runChecks(spec, 'final');
  assert.equal(read('.git/order'), '--json\nrun i18n:gen-keys\n--json\nrun i18n:audit\nrun check:i18n-keys\nrun typecheck\nrun lint\n');
  assert.equal(read(scope.generated), 'generated\n');
  for (const file of [target, scope.generated, 'stray']) {
    write('.git/mutate', file);
    assert.throws(() => runChecks(spec, 'baseline'));
    assert.equal(read(file), 'unexpected');
  }
  unlinkSync(`${dir}/stray`);
  linkSync(`${dir}/${target}`, `${dir}/.git/alias`);
  assert.throws(() => inspectWorkspace(spec));
  unlinkSync(`${dir}/${target}`);
  symlinkSync(`${dir}/${source}`, `${dir}/${target}`);
  assert.throws(() => inspectWorkspace(spec));
  unlinkSync(`${dir}/${target}`);
  write(target, 'staged');
  // process-proof: a staged change inside the path allowlist must still block the operator.
  git('add', target);
  assert.throws(() => inspectWorkspace(spec));
});
