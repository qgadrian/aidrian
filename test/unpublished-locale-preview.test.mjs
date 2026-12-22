import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspectWorkspace, localePaths } from '../scripts/supervised-locales/workspace.mjs';
import { preparePreview } from '../scripts/supervised-locales/unpublished-locale-preview.mjs';

const targets = 'de es fr it ja ko nl pl pt sv tr uk'.split(' ');
const scope = { source: 'en', targets, namespaces: ['news', 'shop'], generated: 'keys.d.ts' };
const paths = localePaths(scope);
const json = JSON.stringify;
const encode = tree => json(tree, null, 2) + '\n';
const declaration = 'export type Key = "news.old" | "shop.old";\n';
const initial = Object.fromEntries(paths.map(path => {
  const tree = { old: path };
  if (path === 'locales/uk/shop.json') tree.local = 'existing target only';
  const text = path === scope.generated ? declaration : encode(tree);
  return [path, { mode: 0o644, text }];
}));

function input(shopKey = ['new']) {
  const location = { directory: '/synthetic' };
  const root = { id: 'ses_root', projectID: 'preview', location };
  const child = { ...root, id: 'ses_child', parentID: root.id, agent: 'translator' };
  function answer(id, phase, locales, created) {
    const entries = scope.namespaces.map(namespace => ({ namespace, key: namespace === 'shop' ? shopKey : ['new'],
      values: Object.fromEntries(locales.map(locale => [locale, `${namespace}-${locale}`])) }));
    const text = json({ request: 'trial', phase, entries });
    return { id, sessionID: child.id, type: 'assistant', agent: child.agent, finish: 'stop',
      time: { created, completed: created + 1 }, content: [{ type: 'text', text }] };
  }
  const messages = [answer('msg_source', 'new-key', ['en'], 1), answer('msg_targets', 'sync', targets, 3)];
  return { root, child, messages, baseline: structuredClone(initial) };
}

test('matching proposals cannot replace an existing source value', async () => {
  const collision = input();
  for (const { content } of collision.messages) content[0].text = content[0].text.replaceAll('"new"', '"old"');
  await assert.rejects(preparePreview(json(collision)), /Message already exists: old/);
});

test('only two ordered, completed answers at the pinned addresses can yield source bytes', async () => {
  const conflict = input();
  for (const { content } of conflict.messages) content[0].text = content[0].text.replaceAll('"new"', '"local"');
  await assert.rejects(preparePreview(json(conflict)), /Message already exists: local/);
  for (const change of [
    x => x.messages.pop(), x => x.messages.reverse(), x => x.messages.push(x.messages[0]),
    x => { x.root.projectID = x.child.projectID = 'other'; },
    x => { x.child.agent = 'scout'; }, x => { x.messages[1].sessionID = 'ses_other'; },
    x => { x.messages[0].id = 'msg_else'; }, x => { x.messages[1].id = 'msg_source'; },
    x => { delete x.messages[0].time.completed; }, x => { x.messages[1].time.created = 1; },
    x => { x.approved = true; }, x => { x.messages[1].approval = true; },
    x => { delete x.baseline[scope.generated]; },
    x => { x.baseline[paths.at(-2)].text = encode({ new: 'conflict' }); },
    ...[['trial', 'other'], ['sync', 'new-key'], ['"new"', '"old"'], ['"new"', '"different"'],
      ['"de"', '"en"'], ['"new"', '"__proto__"']].map(([from, to]) => x => {
      x.messages[1].content[0].text = x.messages[1].content[0].text.replace(from, to);
    }),
  ]) {
    const data = input();
    change(data);
    await assert.rejects(preparePreview(json(data)));
  }
});

function stringKeys(tree, prefix) {
  if (typeof tree === 'string') return [prefix];
  return Object.entries(tree).flatMap(([key, value]) => stringKeys(value, `${prefix}.${key}`));
}

function fixture(t, { interruptSource = false } = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'locale-preview-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = path => join(cwd, path);
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z' };
  function git(...args) {
    // process-proof: only the disposable checkout can establish the actual commit and index identity.
    return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args],
      { cwd, env, encoding: 'utf8' }).trim();
  }
  // process-proof: create an independent branch without a receiver or inherited remotes.
  git('init', '-q', '-b', 'preview');
  for (const [path, { text, mode }] of Object.entries(initial)) {
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(file(path), text);
    chmodSync(file(path), mode);
  }
  // process-proof: all 27 regular files must be tracked for the initial inspection.
  git('add', '--', ...paths);
  // process-proof: establish a clean tree before the preview can change any bytes.
  git('commit', '-qm', 'fixture');
  // process-proof: prove this repository has no origin.
  assert.equal(git('remote'), '');
  // process-proof: compare later reads to the actual fixture HEAD.
  const base = git('rev-parse', 'HEAD');
  const inspected = inspectWorkspace({ ...scope, cwd, base, branch: 'preview' });
  assert.equal(inspected.size, 26);
  const index = readFileSync(file('.git/index'));
  function snapshot() {
    assert.ok(index.equals(readFileSync(file('.git/index'))), 'index changed');
    // process-proof: detect branch or commit drift without refreshing the pinned index.
    const status = git('status', '--porcelain=v2', '--branch', '--untracked-files=all', '--ignored');
    assert.deepEqual(status.split('\n').slice(0, 2), [`# branch.oid ${base}`, '# branch.head preview'], 'HEAD changed');
    const files = {};
    function walk(dir) {
      for (const name of readdirSync(file(dir))) {
        const path = join(dir, name);
        if (path === '.git') continue;
        const stat = lstatSync(file(path));
        if (stat.isDirectory()) {
          assert.ok(paths.some(p => p.startsWith(`${path}/`)), 'extra directory');
          walk(path);
          continue;
        }
        assert.ok(paths.includes(path) && stat.isFile() && stat.nlink === 1, 'unsafe or extra file');
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file(path)));
        files[path] = { mode: stat.mode & 0o7777, text };
      }
    }
    walk('');
    assert.ok(index.equals(readFileSync(file('.git/index'))), 'index changed');
    return files;
  }
  let expected = snapshot();
  assert.deepEqual(expected, initial);
  function regenerate() {
    const keys = scope.namespaces.flatMap(ns => {
      const source = JSON.parse(readFileSync(file(`locales/en/${ns}.json`), 'utf8'));
      return stringKeys(source, ns);
    }).sort();
    writeFileSync(file(scope.generated), `export type Key = ${keys.map(key => json(key)).join(' | ')};\n`);
  }
  const stages = ['source', 'targets', 'generation', 'typecheck'];
  let next = 0;
  let pending;
  function write(step) {
    assert.ok(next < stages.length && (!next || step === pending), 'fixture attempt spent');
    const index = next;
    const stage = stages[index];
    next = stages.length;
    try {
      assert.deepEqual(snapshot(), expected, 'workspace drift before mutation');
      for (const [path, text] of Object.entries(step.changes)) {
        assert.ok(paths.includes(path));
        writeFileSync(file(path), text);
        // Fault after a real first write, not a dirty preflight.
        if (interruptSource && path === paths[0]) {
          unlinkSync(file(paths[1]));
          mkdirSync(file(paths[1]));
        }
      }
      if (stage === 'generation' || stage === 'typecheck') regenerate();
      const files = snapshot();
      const continuation = observe(step, stage, files);
      expected = structuredClone(files);
      pending = continuation;
      next = index + 1;
      return { files, continuation };
    } catch (error) {
      // Missing evidence spends the observation too, even if the disk is later repaired.
      assert.throws(() => step.observe(), /evidence/);
      throw error;
    }
  }
  return { file, git, snapshot, write };
}

function observe(step, stage, files) {
  return step.observe(json({ stage, pin: step.pin, files }));
}

test('a partial write before observation permanently stops the fixture attempt', async t => {
  const { file, snapshot, write } = fixture(t, { interruptSource: true });
  const step = await preparePreview(json(input()));
  const second = file(paths[1]);
  assert.throws(() => write(step), { code: 'EISDIR' });
  assert.equal(readFileSync(file(paths[0]), 'utf8'), step.changes[paths[0]]);
  rmSync(second, { recursive: true });
  writeFileSync(second, step.changes[paths[1]]);
  const repaired = snapshot();
  assert.throws(() => observe(step, 'source', repaired), /evidence/);
  assert.throws(() => write(step), /spent/);
  const fresh = await preparePreview(json(input()));
  assert.throws(() => write(fresh), /spent/);
  assert.deepEqual(snapshot(), repaired);
});

test('an intervening target edit survives and stops the entire target batch', async t => {
  const { file, snapshot, write } = fixture(t);
  const source = await preparePreview(json(input()));
  const { files, continuation } = write(source);
  const last = paths.at(-2);
  const edit = encode({ ...JSON.parse(files[last].text), local: 'intervening edit' });
  writeFileSync(file(last), edit);
  const before = snapshot();
  assert.throws(() => write(continuation), /workspace drift/);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => write(continuation), /spent/);
  for (const [path, text] of Object.entries(continuation.changes)) files[path].text = text;
  assert.throws(() => observe(continuation, 'targets', files), /evidence/);
});

test('an edit to the generated declaration survives simulated typecheck', async t => {
  const { file, snapshot, write } = fixture(t);
  let step = await preparePreview(json(input()));
  for (let i = 0; i < 3; i++) step = write(step).continuation;
  writeFileSync(file(scope.generated), 'intervening declaration\n');
  const before = snapshot();
  assert.throws(() => write(step), /workspace drift/);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => write(step), /spent/);
});

test('moving HEAD alone invalidates the pinned checkout', t => {
  const { git, snapshot } = fixture(t);
  // process-proof: make a different commit with exactly the original tree and index bytes.
  const moved = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'moved');
  // process-proof: move only the disposable branch, without touching the worktree or refreshing the index.
  git('update-ref', 'HEAD', moved);
  assert.throws(snapshot, /HEAD changed/);
});

test('fixture alone writes 2 then 24 additions and simulates generation and typecheck', async t => {
  const { file, snapshot, git, write } = fixture(t);
  const data = input(['cart', 'item', 'title']);
  data.baseline = snapshot();
  const start = () => preparePreview(json(data));
  const source = await start();
  assert.deepEqual(Object.keys(source.changes), paths.slice(0, 2));
  const { files: frozen, continuation: targetsStep } = write(source);
  assert.throws(() => write(source), /spent/);
  assert.throws(() => observe(source, 'source', frozen));
  assert.equal(Object.keys(targetsStep.changes).length, 24);
  for (const corrupt of [
    files => { files[paths[0]].text += ' '; }, files => { files[paths[1]].mode = 0o755; },
    files => { files.extra = files[paths[1]]; }, files => { delete files[paths[2]]; },
    files => { files[paths[2]].text = 'changed'; },
  ]) {
    const files = structuredClone(frozen);
    corrupt(files);
    const step = await start();
    assert.throws(() => observe(step, 'source', files));
    assert.throws(() => observe(step, 'source', frozen));
  }
  assert.deepEqual(snapshot(), frozen);
  const { files: translated, continuation: generation } = write(targetsStep);
  for (const path of paths.slice(0, -1)) {
    const [, locale, name] = path.split('/');
    const addition = name === 'shop.json' ? { cart: { item: { title: `shop-${locale}` } } } : { new: `news-${locale}` };
    assert.equal(translated[path].text, encode({ ...JSON.parse(initial[path].text), ...addition }));
  }
  const { files: generated, continuation: typecheck } = write(generation);
  assert.equal(generated[scope.generated].text,
    'export type Key = "news.new" | "news.old" | "shop.cart.item.title" | "shop.old";\n');
  utimesSync(file(scope.generated), 1, 1);
  const { files: regenerated, continuation: result } = write(typecheck);
  assert.notEqual(lstatSync(file(scope.generated)).mtimeMs, 1000);
  assert.deepEqual(regenerated, generated);
  assert.throws(() => write(typecheck), /spent/);
  assert.equal(result.status, 'blocked');
  assert.equal(result.published, false);
  const { digest, ...body } = result;
  assert.equal(digest, createHash('sha256').update(json(body)).digest('hex'));
  assert.deepEqual(result.source.keys, [['news', 'new'], ['shop', 'cart', 'item', 'title']]);
  assert.deepEqual(result.provenance.messages, data.messages);
  assert.deepEqual(result.manifests, { baseline: initial, frozen, translated, generated });
  assert.ok(result.outstanding.includes('independent reviews'));
  assert.throws(() => { result.assignment.targets.pop(); });
  assert.throws(() => { result.source.files[paths[0]] = ''; });
  assert.throws(() => observe(typecheck, 'typecheck', generated));

  async function replay() {
    const first = await start();
    assert.throws(() => { first.changes[paths[0]] = 'wrong'; });
    return observe(observe(first, 'source', frozen), 'targets', translated);
  }
  const interrupted = await replay();
  assert.throws(interrupted.observe, /evidence/);
  assert.throws(() => observe(interrupted, 'generation', generated));
  const stale = structuredClone(generated);
  stale[scope.generated].text += ' ';
  for (const files of [translated, stale]) {
    const step = await replay();
    assert.throws(() => observe(step, 'generation', files));
  }
  const checked = async () => observe(await replay(), 'generation', generated);
  for (const evidence of [{ stage: 'generation', files: generated }, { stage: 'typecheck', files: stale },
    { stage: 'typecheck', files: generated, approved: true }]) {
    const step = await checked();
    assert.throws(() => step.observe(json({ pin: step.pin, ...evidence })));
  }
  const finish = async () => observe(await checked(), 'typecheck', generated);
  assert.deepEqual(await finish(), result);
  data.messages[1].time.completed++;
  const changed = await checked();
  assert.throws(() => changed.observe(json({ stage: 'typecheck', pin: typecheck.pin, files: generated })));
  assert.notEqual((await finish()).digest, result.digest);

  const extra = file('extra');
  writeFileSync(extra, 'untracked');
  assert.throws(snapshot, /extra/);
  unlinkSync(extra);
  const path = file(paths[2]);
  unlinkSync(path);
  symlinkSync(file(paths[0]), path);
  assert.throws(snapshot, /unsafe/);
  unlinkSync(path);
  linkSync(file(paths[0]), path);
  assert.throws(snapshot, /unsafe/);
  unlinkSync(path);
  writeFileSync(path, translated[paths[2]].text);
  // process-proof: even staging the exact predicted target invalidates the raw index pin.
  git('add', paths[2]);
  assert.throws(snapshot, /index changed/);
});
