import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ops } from '../scripts/opencode-supervised-locales.mjs';
import { advance } from '../scripts/supervised-locales/flow.mjs';
import { repo } from './review-run-fixture.mjs';

test('one approved two-namespace translation reaches the local receiver once across proposal retries', async t => {
  const source = 'en';
  const targets = ['ar', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'sv', 'zh'];
  const namespaces = ['common', 'settings'];
  const scope = { source, targets, namespaces, generated: 'src/keys.d.ts' };
  const paths = ops.localePaths(scope);
  const original = '{\n  "existing": "keep"\n}\n';
  // process-proof: the same committed checkout must survive both proposal phases and publication through real hooks.
  const { dir: cwd, git, write } = repo(t, { change(write, dir) {
    for (const path of paths) write(path, path === scope.generated ? 'old\n' : original);
    write('scripts/i18n-audit.mjs', `
      import { appendFileSync, readFileSync } from 'node:fs';
      const count = ${JSON.stringify(paths.slice(0, -1))}.filter(path =>
        JSON.parse(readFileSync(path, 'utf8')).added).length;
      appendFileSync('.git/events', process.argv[2] + ':' + count + '\\n');
      console.log('{}');
    `);
    write('bin/npm', `#!/bin/sh
echo "$*" >> .git/events
if [ "$2" = i18n:gen-keys ]; then echo generated > src/keys.d.ts; fi
`);
    chmodSync(join(dir, 'bin/npm'), 0o755);
  } });
  const remote = join(cwd, '..', 'receiver');
  const dir = join(cwd, '..', 'operator');
  mkdirSync(dir, { mode: 0o700 });
  const branch = 'feat';
  // process-proof: the receiving branch must be distinct from the bare repository's default.
  git('init', '--bare', '-b', 'main', remote);
  // process-proof: production checks resolve the configured push URL before accepting review.
  git('remote', 'add', 'origin', remote);
  // process-proof: establish the receiving predecessor before the operator prepares a tree.
  git('push', '-q', 'origin', branch);
  // process-proof: the receiver's eventual commit must directly descend from the fixture's starting tip.
  const base = git('rev-parse', 'HEAD');
  const spec = { ...scope, paths, cwd, branch, remote, base, message: 'Add synthetic messages' };
  for (const hook of ['pre-commit', 'pre-push']) {
    write(`.git/hooks/${hook}`, `#!/bin/sh\necho ${hook} >> .git/events\n`);
    chmodSync(join(cwd, '.git/hooks', hook), 0o755);
  }
  const step = (action, data) => advance(dir, spec, action, data, ops);
  const proposal = (phase, locales) => ({
    phase,
    entries: namespaces.map(namespace => ({
      namespace, key: ['added', 'title'],
      values: Object.fromEntries(locales.map(locale => [locale, `${namespace}:${locale}`])),
    })),
  });
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const proposals = [proposal('new-key', [source]), proposal('sync', targets)];
  const [additions, translations] = process.env.AIDRIAN_LOCALE_TRIAL === '1'
    ? await (await import('../scripts/opencode-locale-owner-proof.mjs')).trial(proposals) : proposals;
  const path = process.env.PATH;
  process.env.PATH = `${cwd}/bin:${path}`;
  t.after(() => { process.env.PATH = path; });
  const frozen = step('new-key', additions);
  assert.equal(frozen.stage, 'source-frozen');
  assert.throws(() => step('new-key', additions));
  assert.equal(read('locales/fr/common.json'), original);
  const review = step('sync', translations);
  assert.equal(review.stage, 'review');
  assert.throws(() => step('sync', translations));
  for (const locale of [source, ...targets]) {
    for (const namespace of namespaces) {
      assert.deepEqual(JSON.parse(read(`locales/${locale}/${namespace}.json`)), {
        existing: 'keep', added: { title: `${namespace}:${locale}` },
      });
    }
  }
  assert.equal(read(scope.generated), 'generated\n');
  assert.throws(() => step('commit', frozen.digest), /Approval/);
  assert.equal(existsSync(join(dir, 'committing.json')), false);
  const committed = step('commit', review.digest);
  assert.throws(() => step('commit', review.digest));
  assert.throws(() => step('push', review.digest), /Approval/);
  assert.equal(existsSync(join(dir, 'pushing.json')), false);
  const published = step('push', committed.digest);
  assert.equal(published.stage, 'published');
  assert.throws(() => step('push', committed.digest));
  assert.deepEqual(step('status'), published);
  assert.equal(read('.git/events'), [
    '--json:0', 'run i18n:gen-keys', '--json:26', 'run i18n:audit', 'run check:i18n-keys',
    'run typecheck', 'run lint', 'pre-commit', 'pre-push', '',
  ].join('\n'));
  // process-proof: inspect all received commits since the base for exactly one approved tree and parent.
  const received = git('--git-dir', remote, 'log', '--format=%H %T %P', `${base}..${branch}`);
  assert.equal(received, `${committed.commit} ${review.tree} ${base}`);
});
