import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import fs, { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, truncateSync, writeFileSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib, { deflateSync } from 'node:zlib';

import { recoveryBudget, stableReader, RECOVERY_CAPS } from '../plugins/aidrian/lib/project-kept-budget.mjs';
import { classifyKept, recoveryEnvironment, recoveryIndex, recoveryPath, RECOVERY_PATH } from '../plugins/aidrian/lib/project-kept-classifier.mjs';
import { takeKeptFiles, fileOfferPrompt } from '../plugins/aidrian/lib/project-kept-files.mjs';
import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
const emptyPolicy = () => ({ body: Buffer.alloc(0), verify() {} });

test('one recovery budget charges repeated reads and writes and stops at the common boundaries', () => {
  assert.deepEqual(RECOVERY_CAPS, { entries: 2000, file: 8 * 1024 * 1024, bytes: 64 * 1024 * 1024, milliseconds: 20_000 });
  let now = 0;
  const budget = recoveryBudget(() => now);
  for (let n = 0; n < RECOVERY_CAPS.entries; n += 1) budget.entry();
  assert.throws(() => budget.entry(), /inspection budget/u);
  const bytes = recoveryBudget(() => now);
  for (let n = 0; n < 8; n += 1) bytes.bytes(RECOVERY_CAPS.file);
  assert.equal(bytes.remaining(), 0);
  assert.throws(() => bytes.bytes(1), /byte budget/u);
  assert.throws(() => recoveryBudget().file(RECOVERY_CAPS.file + 1), /file limit/u);
  const deadline = recoveryBudget(() => now);
  now = RECOVERY_CAPS.milliseconds - 1;
  assert.equal(deadline.time(), 1);
  now += 1;
  assert.throws(() => deadline.time(), /deadline/u);
});

test('captured source bytes require a single-link regular file and stable full-read identity', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'recovery-reader-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'file');
  writeFileSync(file, 'original');
  symlinkSync(file, path.join(root, 'link'));
  linkSync(file, path.join(root, 'hard'));
  const reader = stableReader(root, recoveryBudget());
  assert.throws(() => reader.read(path.join(root, 'link')), /read refused/u);
  assert.throws(() => reader.read(file), /single-link/u);
  rmSync(path.join(root, 'hard'));
  const clean = stableReader(root, recoveryBudget());
  assert.equal(clean.read(file).body.toString(), 'original');
  clean.verify();
  writeFileSync(file, 'modified');
  assert.throws(() => clean.verify(), /changed/u);
});

const hash = (body, format = 'sha1') => createHash(format).update(body).digest();
const objectId = (type, body, format = 'sha1') => hash(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]), format);
function indexBytes(entries, version = 2, format = 'sha1') {
  const width = format === 'sha256' ? 32 : 20;
  const header = Buffer.alloc(12);
  header.write('DIRC');
  header.writeUInt32BE(version, 4);
  header.writeUInt32BE(entries.length, 8);
  const records = entries.map(({ file, body = 'base', flags = 0, extended = 0, mode = 0o100644 }) => {
    const name = Buffer.from(file);
    const offset = 42 + width + (flags & 0x4000 ? 2 : 0);
    const record = Buffer.alloc(Math.ceil((offset + name.length + 1) / 8) * 8);
    record.writeUInt32BE(mode, 24);
    objectId('blob', Buffer.from(body), format).copy(record, 40);
    record.writeUInt16BE(Math.min(name.length, 0xfff) | flags, 40 + width);
    if (flags & 0x4000) record.writeUInt16BE(extended, 42 + width);
    name.copy(record, offset);
    return record;
  });
  const prefix = Buffer.concat([header, ...records]);
  return Buffer.concat([prefix, hash(prefix, format)]);
}

test('index framing refuses unsupported versions, stages, extensions, checksum and unsafe paths', () => {
  const good = indexBytes([{ file: 'a.js' }]);
  assert.deepEqual([...recoveryIndex(good, 'sha1', recoveryBudget()).entries.keys()], ['a.js']);
  const wrongHash = Buffer.from(good);
  wrongHash[wrongHash.length - 1] ^= 1;
  const extra = Buffer.from('UNTR\0\0\0\0', 'binary');
  const prefix = Buffer.concat([good.subarray(0, -20), extra]);
  for (const body of [wrongHash, indexBytes([{ file: 'a.js' }], 4), indexBytes([{ file: 'a.js', flags: 0x1000 }]),
    indexBytes([{ file: '../escape' }]), Buffer.concat([prefix, hash(prefix)])]) {
    assert.throws(() => recoveryIndex(body, 'sha1', recoveryBudget()));
  }
  for (const file of ['/x', '../x', 'a/../x', 'a/.git/x', 'a\\x', Buffer.from([255])]) assert.throws(() => recoveryPath(file));
});

test('only framed split-index replacements defer empty paths; ordinary unsafe names stay hard refusals', () => {
  const extend = (body, signature, payload, declared = payload.length) => {
    const header = Buffer.alloc(8);
    header.write(signature);
    header.writeUInt32BE(declared, 4);
    const prefix = Buffer.concat([body.subarray(0, -20), header, payload]);
    return Buffer.concat([prefix, hash(prefix)]);
  };
  const link = Buffer.alloc(20); // Only recognize unsupported framing; never follow its shared-index identifier.
  const unavailable = body => assert.throws(() => recoveryIndex(body, 'sha1', recoveryBudget()),
    error => error.constructor.name === 'UnavailableIndex');
  const unsafe = body => assert.throws(() => recoveryIndex(body, 'sha1', recoveryBudget()),
    error => ['Error', 'TypeError'].includes(error.constructor.name) && /unsafe|utf-8|collision|duplicate/u.test(error.message));
  const empty = indexBytes([{ file: '' }]);
  unavailable(extend(empty, 'link', link));
  unsafe(empty);
  unsafe(extend(empty, 'UNTR', Buffer.from('link')));
  for (const file of ['../escape', '/absolute', 'a\\b', Buffer.from([255])]) {
    unsafe(extend(indexBytes([{ file: '' }, { file }]), 'link', link));
  }
  unsafe(extend(indexBytes([{ file: '' }, { file: 'a' }, { file: 'a' }]), 'link', link));
  assert.ok(recoveryIndex(indexBytes([{ file: 'link' }]), 'sha1', recoveryBudget()).entries.has('link'));
  unavailable(extend(empty, 'link', link, link.length + 1));
  unavailable(extend(empty, 'link', Buffer.alloc(1)));
  const exhausted = recoveryBudget(() => 0);
  for (let n = 0; n < 2000; n += 1) exhausted.entry();
  assert.throws(() => recoveryIndex(extend(empty, 'link', link), 'sha1', exhausted),
    error => error.constructor.name === 'Error' && /budget exhausted/u.test(error.message));
});

test('path length, depth and cumulative representation refuse before expansive prefix work', () => {
  for (const file of ['x'.repeat(RECOVERY_PATH.bytes + 1), `${'a/'.repeat(RECOVERY_PATH.depth)}z`]) {
    assert.throws(() => recoveryPath(Buffer.from(file)), /path .* limit/u);
    assert.throws(() => recoveryIndex(indexBytes([{ file }]), 'sha1', recoveryBudget()), /path .* limit/u);
  }
  const file = `${'a/'.repeat(RECOVERY_PATH.depth - 1)}z`;
  const body = indexBytes([{ file }]);
  const budget = recoveryBudget(() => 0);
  budget.bytes(RECOVERY_CAPS.bytes - 100_000);
  assert.throws(() => recoveryIndex(body, 'sha1', budget), /byte budget/u);
  assert.equal(recoveryPath(Buffer.from('é/normal.js')), 'é/normal.js');
  assert.equal(recoveryPath('a/'.repeat(RECOVERY_PATH.depth - 1) + 'z'), file);
});

test('filename bytes preserve leading BOMs and reject invalid UTF-8 rather than reading a sibling', (t) => {
  assert.equal(recoveryPath(Buffer.from('\ufeffname.js')), '\ufeffname.js');
  assert.throws(() => recoveryPath(Buffer.from([0xc0, 0xaf])), /encoded data/u);
  const fx = offerFixture(t);
  writeFileSync(path.join(fx.work, '\ufeffname.js'), 'BOM-named content');
  writeFileSync(path.join(fx.work, 'name.js'), 'ordinary content');
  writeFileSync(path.join(fx.work, '.gitignore'), '*.ignored\n\ufeffomit.js\n');
  writeFileSync(path.join(fx.work, '\ufeffomit.js'), 'excluded content');
  const before = dataTree(fx.folder);
  const offered = takeKeptFiles(fx.options);
  assert.ok(offered.manifest, JSON.stringify(offered));
  const manifest = JSON.parse(readFileSync(offered.manifest));
  for (const [name, content] of [['\ufeffname.js', 'BOM-named content'], ['name.js', 'ordinary content']]) {
    const entry = manifest.files.find(file => file.path === name);
    assert.ok(entry, name);
    assert.equal(readFileSync(path.join(path.dirname(offered.manifest), entry.payload), 'utf8'), content);
  }
  assert.ok(manifest.refused.some(file => file.path === '\ufeffomit.js' && file.why === 'untracked ignored file'));
  assert.deepEqual(dataTree(fx.folder), before);
});

test('a checked-out index gitlink is refused without losing ordinary siblings or traversing it', (t) => {
  const fx = offerFixture(t);
  writeFileSync(path.join(fx.git, 'index'), indexBytes([
    { file: '.gitignore', body: '*.ignored\n' },
    { file: 'staged.ignored', body: 'added' },
    { file: 'sub', mode: 0o160000 },
    { file: 'tracked.ignored', body: 'base' },
  ]));
  mkdirSync(path.join(fx.work, 'sub'));
  writeFileSync(path.join(fx.work, 'sub', 'private'), 'not a payload');
  const open = fs.opendirSync;
  t.mock.method(fs, 'opendirSync', (dir, ...args) => {
    assert.notEqual(dir, path.join(fx.work, 'sub'));
    return open(dir, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const offered = takeKeptFiles(fx.options);
  assert.ok(offered.manifest, JSON.stringify(offered));
  const manifest = JSON.parse(readFileSync(offered.manifest));
  assert.ok(manifest.files.some(file => file.path === 'new.js'));
  assert.ok(manifest.refused.some(file => file.path === 'sub' && file.why === 'tracked link or submodule'));
  assert.ok(!manifest.files.some(file => file.path.startsWith('sub/')));
});

test('positive repository ignores prune untracked trees but never tracked descendants', (t) => {
  const fx = offerFixture(t);
  writeFileSync(path.join(fx.work, '.gitignore'), 'deps/\ntracked-dir/\n*.ignored\n');
  mkdirSync(path.join(fx.work, 'deps'));
  for (let n = 0; n < 150; n += 1) writeFileSync(path.join(fx.work, 'deps', `${n}.js`), 'ignored');
  mkdirSync(path.join(fx.work, 'tracked-dir'));
  writeFileSync(path.join(fx.work, 'tracked-dir', 'added.js'), 'tracked addition');
  writeFileSync(path.join(fx.git, 'index'), indexBytes([
    { file: '.gitignore', body: '*.ignored\n' }, { file: 'staged.ignored', body: 'added' },
    { file: 'tracked-dir/added.js', body: 'tracked addition' }, { file: 'tracked.ignored', body: 'base' },
  ]));
  const open = fs.opendirSync;
  t.mock.method(fs, 'opendirSync', (dir, ...args) => {
    assert.notEqual(dir, path.join(fx.work, 'deps'), 'ignored directory is never enumerated');
    return open(dir, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const budget = recoveryBudget();
  const offered = takeKeptFiles({ ...fx.options, budget });
  assert.ok(offered.manifest, JSON.stringify(offered));
  const manifest = JSON.parse(readFileSync(offered.manifest));
  assert.ok(manifest.files.some(file => file.path === 'tracked-dir/added.js'));
  assert.ok(manifest.files.some(file => file.path === 'new.js'));
  assert.ok(manifest.refused.some(file => file.path === 'deps' && file.why === 'untracked ignored directory'));
  assert.ok(budget.counts().entries < RECOVERY_CAPS.entries);
});

test('per-read checks use the relevant ancestor chain but publication rechecks earlier siblings', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'recovery-chains-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['a', 'b', 'c']) {
    mkdirSync(path.join(root, dir));
    writeFileSync(path.join(root, dir, 'file'), 'content');
  }
  const budget = recoveryBudget(() => 0), reader = stableReader(root, budget);
  reader.read(path.join(root, 'a', 'file'));
  let before = budget.counts().entries;
  reader.read(path.join(root, 'a', 'file'));
  const one = budget.counts().entries - before;
  reader.pin(path.join(root, 'b'));
  reader.pin(path.join(root, 'c'));
  before = budget.counts().entries;
  reader.read(path.join(root, 'a', 'file'));
  assert.equal(budget.counts().entries - before, one);
  assert.equal(one, 5, 'one two-parent check and open/two descriptor inspections are charged');
  writeFileSync(path.join(root, 'a', 'file'), 'changed');
  reader.read(path.join(root, 'b', 'file'));
  assert.throws(() => reader.verify(), /captured file changed/u);
});

test('six pinned ancestors cost nine actual inspections per full read, followed by full final verification', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'recovery-six-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'a/b/c/d/e');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'file');
  writeFileSync(file, 'original');
  const budget = recoveryBudget(() => 0), reader = stableReader(root, budget);
  reader.pin(dir);
  let probes = 0, reads = 0;
  for (const name of ['lstatSync', 'openSync', 'fstatSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => { probes += 1; return original(...args); });
  }
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => { reads += 1; return read(...args); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const before = budget.counts().entries;
  assert.equal(reader.read(file).body.toString(), 'original');
  assert.equal(probes, 9);
  assert.equal(budget.counts().entries - before, probes);
  assert.equal(reads, 1, 'unchanged content is read in full');
  reader.verify();
  assert.equal(probes, 16, 'all six original parents and the captured leaf are inspected again');
  assert.equal(budget.counts().entries - before, probes);
});

for (const boundary of ['before-open', 'after-open', 'during-read', 'before-verify', 'optional-absent']) {
  test(`original ancestry rejects replacement at ${boundary}`, t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'recovery-race-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'parent'), moved = path.join(root, 'moved');
    mkdirSync(dir);
    const file = path.join(dir, 'file');
    writeFileSync(file, 'original');
    const reader = stableReader(root, recoveryBudget(() => 0));
    reader.pin(dir);
    let replaced = false;
    const replace = () => {
      if (replaced) return;
      replaced = true;
      renameSync(dir, moved);
      mkdirSync(dir);
      if (boundary !== 'optional-absent') writeFileSync(file, 'original');
    };
    if (boundary === 'after-open' || boundary === 'during-read') {
      const name = boundary === 'after-open' ? 'openSync' : 'readSync';
      const original = fs[name];
      t.mock.method(fs, name, (...args) => {
        const result = original(...args);
        replace();
        return result;
      });
      syncBuiltinESMExports();
      t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    }
    if (boundary === 'optional-absent') replace();
    const check = () => {
      reader.read(file, { optional: boundary === 'optional-absent', before: boundary === 'before-open' ? replace : () => {} });
      if (boundary === 'before-verify') replace();
      reader.verify();
    };
    assert.throws(check, /parent changed/u);
    assert.equal(replaced, true);
  });
}

function classifierFixture(t, format = 'sha1') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'recovery-classifier-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'old');
  const work = path.join(folder, 'work');
  const git = path.join(folder, 'git');
  const scratch = path.join(root, 'scratch');
  for (const dir of [work, scratch, path.join(git, 'refs', 'heads'), path.join(git, 'objects'), path.join(git, 'info')]) mkdirSync(dir, { recursive: true });
  const putObject = (type, body) => {
    const framed = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const oid = hash(framed, format).toString('hex');
    const file = path.join(git, 'objects', oid.slice(0, 2), oid.slice(2));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, deflateSync(framed));
    return oid;
  };
  const ignored = '*.ignored\n';
  const baseline = [{ file: '.gitignore', body: ignored }, { file: 'deleted.ignored', body: 'base' }, { file: 'tracked.ignored', body: 'base' }];
  const tree = Buffer.concat(baseline.map(({ file, body }) => Buffer.concat([Buffer.from(`100644 ${file}\0`), objectId('blob', Buffer.from(body), format)])));
  const treeId = putObject('tree', tree);
  const head = putObject('commit', Buffer.from(`tree ${treeId}\nauthor Test <test@example.invalid> 1 +0000\ncommitter Test <test@example.invalid> 1 +0000\n\nbase\n`));
  writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/task\n');
  writeFileSync(path.join(git, 'refs', 'heads', 'task'), `${head}\n`);
  const indexed = [baseline[0], { file: 'staged.ignored', body: 'added' }, baseline[2]];
  writeFileSync(path.join(git, 'index'), indexBytes(indexed, 2, format));
  writeFileSync(path.join(git, 'config'), '[core]\nfsmonitor = touch forbidden\n[include]\npath = /outside\n');
  writeFileSync(path.join(work, '.gitignore'), ignored);
  for (const [file, body] of Object.entries({ 'tracked.ignored': 'changed', 'deleted.ignored': 'changed deletion destination', 'staged.ignored': 'added', 'untracked.ignored': 'excluded', 'new.js': 'new', 'AGENTS.md': 'protected', '.gitattributes': '* filter=evil' })) writeFileSync(path.join(work, file), body);
  const baselineGit = path.join(root, 'baseline.git');
  mkdirSync(baselineGit);
  return { root, folder, work, git, scratch, baselineGit };
}

test('real isolated classifier distinguishes HEAD, index-only and ignored membership without executing old config', (t) => {
  const fx = classifierFixture(t);
  const before = ['HEAD', 'index', 'config', 'refs/heads/task'].map((file) => readFileSync(path.join(fx.git, file)));
  const result = classifyKept({ candidate: { folder: fx.folder, branch: 'task', trustedRoot: fx.root }, scratch: fx.scratch, baselineGit: fx.baselineGit, guards: (file) => ['AGENTS.md', '.gitattributes'].includes(file), budget: recoveryBudget(), policy: emptyPolicy() });
  assert.deepEqual(result.selected.map((file) => file.path).sort(), ['deleted.ignored', 'new.js', 'staged.ignored', 'tracked.ignored']);
  assert.deepEqual(result.refused.map((file) => file.path).sort(), ['.gitattributes', 'AGENTS.md', 'untracked.ignored']);
  result.verify();
  assert.deepEqual(['HEAD', 'index', 'config', 'refs/heads/task'].map((file) => readFileSync(path.join(fx.git, file))), before);
  assert.equal(recoveryEnvironment(fx.scratch).GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(recoveryEnvironment(fx.scratch).PATH, '/usr/bin:/bin');
});

function extension(index, name, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(8);
  header.write(name);
  header.writeUInt32BE(data.length, 4);
  const body = Buffer.concat([index.subarray(0, -20), header, data]);
  return Buffer.concat([body, hash(body)]);
}

test('complete index metadata rejects split, sparse, unknown, trailing, duplicate and colliding paths', () => {
  const good = indexBytes([{ file: 'a.js' }]);
  const cache = Buffer.concat([Buffer.from('\0' + '1 0\n'), Buffer.alloc(20)]);
  assert.deepEqual(recoveryIndex(extension(good, 'TREE', cache), 'sha1', recoveryBudget()).snapshot, good);
  const invalid = [
    ...['link', 'sdir', 'FSMN', 'UNTR', 'ABCD'].map((name) => extension(good, name)),
    extension(good, 'TREE', Buffer.from('\0' + '1 1\n')), extension(good, 'TREE', Buffer.concat([cache, Buffer.from('extra')])),
    indexBytes([{ file: 'a.js' }, { file: 'a.js' }]),
    indexBytes([{ file: 'a.js' }, { file: 'A.js' }]),
    indexBytes([{ file: 'a' }, { file: 'a/b' }]),
    indexBytes([{ file: 'é' }, { file: 'e\u0301' }]),
    indexBytes([{ file: 'dir', mode: 0o040000 }]),
    indexBytes([{ file: 'a', flags: 0x4000, extended: 1 }], 3),
    Buffer.concat([good, Buffer.from('trailing')]),
  ];
  for (const body of invalid) assert.throws(() => recoveryIndex(body, 'sha1', recoveryBudget()));
  const flagged = recoveryIndex(indexBytes([{ file: 'a', flags: 0xc000, extended: 0x6000 }], 3), 'sha1', recoveryBudget());
  assert.equal(flagged.entries.get('a').extended, 0x6000);
});

test('stable reader detects parent swap-back and in-read mutation before publication', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'recovery-race-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'parent');
  mkdirSync(dir);
  const file = path.join(dir, 'file');
  writeFileSync(file, 'original');
  const reader = stableReader(root, recoveryBudget());
  reader.read(file);
  renameSync(dir, `${dir}.held`);
  mkdirSync(dir);
  rmSync(dir, { recursive: true });
  renameSync(`${dir}.held`, dir);
  assert.throws(() => reader.verify(), /parent changed/u);
  const next = stableReader(root, recoveryBudget());
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => {
    const length = read(...args);
    writeFileSync(file, 'mutation');
    return length;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => next.read(file), /changed during full read/u);
});

test('classifier children use isolated environment and allowlisted reads; flags cannot hide bytes or modes', (t) => {
  const fx = classifierFixture(t);
  const index = indexBytes([
    { file: '.gitignore', body: '*.ignored\n' },
    { file: 'staged.ignored', body: 'added', flags: 0x4000, extended: 0x2000 },
    { file: 'tracked.ignored', body: 'base', flags: 0xc000, extended: 0x4000 },
  ], 3);
  writeFileSync(path.join(fx.git, 'index'), index);
  writeFileSync(path.join(fx.work, 'tracked.ignored'), 'base\r\n');
  writeFileSync(path.join(fx.work, 'deleted.ignored'), 'base');
  chmodSync(path.join(fx.work, 'deleted.ignored'), 0o755);
  const forbidden = path.join(fx.root, 'executed');
  writeFileSync(path.join(fx.git, 'config'), `[core]\nfsmonitor = touch ${forbidden}\nhooksPath = ${fx.git}\n[filter "evil"]\nclean = touch ${forbidden}\nsmudge = touch ${forbidden}\n[diff "evil"]\ntextconv = touch ${forbidden}\n[include]\npath = ${forbidden}\n`);
  const saved = { ...process.env };
  Object.assign(process.env, {
    GIT_CONFIG_PARAMETERS: `'core.fsmonitor=touch ${forbidden}'`, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: fx.git, GIT_TRACE: forbidden,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: fx.git, GIT_TEMPLATE_DIR: fx.git, GIT_SSH_COMMAND: `touch ${forbidden}`,
    LD_PRELOAD: forbidden, DYLD_INSERT_LIBRARIES: forbidden,
  });
  const seen = [];
  const unchanged = [dataTree(fx.folder), dataTree(fx.baselineGit)];
  stubGitSpawn((program, args, options) => {
    seen.push({ args, options });
    assert.equal(program, 'git');
    assertPrivateCall(args, options, fx.scratch);
    assert.equal(options.cwd, fx.scratch);
    assert.ok(args.every((arg) => !arg.includes(fx.folder)));
    assert.equal(options.env.GIT_TRACE, undefined);
    assert.equal(options.env.GIT_CONFIG_PARAMETERS, undefined);
    assert.equal(options.env.GIT_CONFIG_COUNT, '0');
    assert.equal(options.env.LD_PRELOAD, undefined);
    assert.equal(options.env.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(options.env.GIT_ALLOW_PROTOCOL, '');
    assert.equal(options.killSignal, 'SIGKILL');
    assert.ok(options.timeout > 0 && options.timeout <= 20_000);
    assert.ok(args.some((arg) => ['init', 'ls-files', 'cat-file', 'check-ignore'].includes(arg)));
    // process-proof: recorded invocations still use real Git to prove hostile metadata never becomes executable configuration.
    return childProcess.spawnSync(program, args, options);
  });
  try {
    const result = classifyKept({ candidate: { folder: fx.folder, branch: 'task', trustedRoot: fx.root }, scratch: fx.scratch, baselineGit: fx.baselineGit, guards: (file) => ['AGENTS.md', '.gitattributes'].includes(file), budget: recoveryBudget(), policy: emptyPolicy() });
    assert.deepEqual(result.selected.map((file) => file.path).sort(), ['deleted.ignored', 'new.js', 'staged.ignored', 'tracked.ignored']);
    result.verify();
    assert.ok(seen.length > 0);
    assert.equal(existsSync(forbidden), false);
    assert.deepEqual(readFileSync(path.join(fx.git, 'index')), index);
    assert.equal(readFileSync(path.join(fx.work, 'tracked.ignored'), 'utf8'), 'base\r\n');
    assert.deepEqual([dataTree(fx.folder), dataTree(fx.baselineGit)], unchanged);
  } finally {
    stubGitSpawn();
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

function assertPrivateCall(args, options, scratch) {
  const gitDir = path.join(scratch, 'repository');
  const fixed = [
    'core.fsmonitor=false', 'core.hooksPath=/dev/null', 'submodule.recurse=false',
    'diff.ignoreSubmodules=dirty', 'protocol.ext.allow=never', 'log.showSignature=false', 'core.useReplaceRefs=false',
  ].flatMap((value) => ['-c', value]);
  fixed.push('--no-pager', ...[
    'core.attributesFile=/dev/null', `core.excludesFile=${path.join(scratch, 'exclusions.patterns')}`, 'core.autocrlf=false',
    'gc.auto=0', 'maintenance.auto=false', 'protocol.allow=never',
  ].flatMap((value) => ['-c', value]));
  assert.deepEqual(args.slice(0, fixed.length), fixed);
  const tail = args.slice(fixed.length);
  const indexed = tail.includes('ls-files');
  const expectedEnv = {
    PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: path.join(scratch, 'home'), XDG_CONFIG_HOME: path.join(scratch, 'xdg'),
    TMPDIR: path.join(scratch, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '',
    ...(indexed ? { GIT_INDEX_FILE: path.join(gitDir, 'index') } : {}),
  };
  assert.deepEqual(options.env, expectedEnv, 'no inherited or extra environment keys');
  assert.equal(options.cwd, scratch);
  assert.equal(options.encoding, null);
  assert.equal(options.killSignal, 'SIGKILL');
  assert.ok(options.timeout > 0 && options.timeout <= 20_000);
  assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 8 * 1024 * 1024);
  if (tail[0] === 'init') {
    assert.deepEqual(tail, ['init', '--quiet', '--bare', '--template=', '--object-format=sha1', gitDir]);
  } else if (indexed) {
    assert.deepEqual(tail, [`--git-dir=${gitDir}`, 'ls-files', '--stage', '-z']);
  } else if (tail.includes('check-ignore')) {
    assert.deepEqual(tail, [`--git-dir=${gitDir}`, `--work-tree=${path.join(scratch, 'ignore')}`, '-c', 'core.bare=false', 'check-ignore', '--no-index', '-z', '--stdin']);
    assert.ok(Buffer.isBuffer(options.input) && options.input.at(-1) === 0);
  } else {
    assert.equal(tail.length, 4);
    assert.equal(tail[0], `--git-dir=${gitDir}`);
    assert.equal(tail[1], 'cat-file');
    assert.ok(['-t', '-s', 'commit', 'tree'].includes(tail[2]));
    assert.match(tail[3], /^[0-9a-f]{40}$/u);
  }
}

function offerFixture(t, format = 'sha1') {
  const fx = classifierFixture(t, format);
  const cache = path.join(fx.root, 'cache');
  mkdirSync(cache);
  return {
    ...fx, cache,
    options: { candidate: { folder: fx.folder, branch: 'task', trustedRoot: fx.root, attempt: 1 }, cache, baselineGit: fx.baselineGit, guards: (file) => ['AGENTS.md', '.gitattributes'].includes(file), policy: emptyPolicy() },
  };
}

test('literal ignore queries preserve magic-looking names and reject nonexact echoes', t => {
  const fx = offerFixture(t);
  writeFileSync(path.join(fx.work, ':(glob)private'), 'excluded');
  writeFileSync(path.join(fx.work, ':(literal)allowed'), 'allowed');
  const policy = { body: Buffer.from('/:(glob)private\n'), verify() {} };
  const offer = takeKeptFiles({ ...fx.options, policy });
  assert.ok(offer.manifest, JSON.stringify(offer));
  const manifest = JSON.parse(readFileSync(offer.manifest));
  assert.ok(manifest.files.some(file => file.path === ':(literal)allowed'));
  assert.ok(!manifest.files.some(file => file.path === ':(glob)private'));
  assert.ok(manifest.refused.some(file => file.path === ':(glob)private'));
  rmSync(path.dirname(offer.manifest), { recursive: true });
  for (const output of ['untracked.ignored\0', './unknown\0', './untracked.ignored\0./untracked.ignored\0', './untracked.ignored']) {
    stubGitSpawn((program, args, options) => {
      if (args.includes('check-ignore')) return { status: 0, stdout: Buffer.from(output), stderr: Buffer.alloc(0) };
      // process-proof: real classifier setup precedes each malformed ignore echo; refusal must leave no publication.
      return childProcess.spawnSync(program, args, options);
    });
    try {
      assert.match(takeKeptFiles({ ...fx.options, policy }).why, /ignore output/u);
      assert.deepEqual(fs.readdirSync(fx.cache), []);
    } finally { stubGitSpawn(); }
  }
});

test('missing policy is unknown, while explicit recovery policy uses real repository precedence and final verification', t => {
  const fx = offerFixture(t);
  fs.writeFileSync(path.join(fx.work, 'credential.secret'), 'sensitive');
  fs.writeFileSync(path.join(fx.work, 'keep.secret'), 'allowed');
  fs.writeFileSync(path.join(fx.work, '.gitignore'), '*.ignored\n!keep.secret\n');
  const missing = takeKeptFiles({ ...fx.options, policy: null });
  assert.equal(missing.needsPolicy, true);
  assert.deepEqual(fs.readdirSync(fx.cache), [], 'no partial tracked sibling publication');
  let verified = 0;
  const policy = { body: Buffer.from('*.secret\ntracked.ignored\n'), verify: () => { verified += 1; } };
  const offer = takeKeptFiles({ ...fx.options, policy });
  assert.ok(offer.manifest, JSON.stringify(offer));
  const manifest = JSON.parse(readFileSync(offer.manifest));
  assert.ok(manifest.files.some(file => file.path === 'keep.secret'));
  assert.ok(manifest.files.some(file => file.path === 'tracked.ignored'));
  assert.ok(manifest.refused.some(file => file.path === 'credential.secret'));
  assert.ok(verified > 0);
  assert.ok(!JSON.stringify(manifest).includes('sensitive'));
  rmSync(path.dirname(offer.manifest), { recursive: true });
  const changed = takeKeptFiles({ ...fx.options, policy: { body: policy.body, verify: () => { throw new Error('policy changed before publication'); } } });
  assert.match(changed.problem, /policy changed/u);
  assert.deepEqual(fs.readdirSync(fx.cache), []);
});

for (const staged of [false, true]) test(`${staged ? 'staged' : 'unstaged'} move offers destination snapshot only, without replay or mutation`, (t) => {
  const fx = offerFixture(t);
  renameSync(path.join(fx.work, 'tracked.ignored'), path.join(fx.work, 'moved.js'));
  if (staged) writeFileSync(path.join(fx.git, 'index'), indexBytes([
    { file: '.gitignore', body: '*.ignored\n' }, { file: 'moved.js', body: 'changed' },
    { file: 'staged.ignored', body: 'added' },
  ]));
  const before = dataTree(fx.folder), baseline = dataTree(fx.baselineGit);
  const offer = takeKeptFiles(fx.options);
  assert.ok(offer.manifest, JSON.stringify(offer));
  const manifest = JSON.parse(readFileSync(offer.manifest));
  const destination = manifest.files.find(file => file.path === 'moved.js');
  assert.ok(destination);
  assert.equal(readFileSync(path.join(path.dirname(offer.manifest), destination.payload), 'utf8'), 'changed');
  assert.ok(!manifest.files.some(file => file.path === 'tracked.ignored'));
  assert.doesNotMatch(JSON.stringify(manifest), /"rename"|"delete"|"from"|"operation"/u);
  assert.doesNotMatch(fileOfferPrompt(offer).join('\n'), /\bgit (mv|rm)\b|\b(rename|delete) tracked/u);
  assert.match(fileOfferPrompt(offer).join('\n'), /do not replay deletions or renames/u);
  assert.deepEqual(dataTree(fx.folder), before);
  assert.deepEqual(dataTree(fx.baselineGit), baseline);
});

function dataTree(root) {
  const result = [];
  const visit = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      let bytes = null;
      if (stat.isFile()) bytes = readFileSync(file).toString('base64');
      if (stat.isSymbolicLink()) bytes = fs.readlinkSync(file);
      result.push({ path: path.relative(root, file), mode: stat.mode, links: stat.nlink, ino: stat.ino, bytes });
      if (stat.isDirectory()) visit(file);
    }
  };
  visit(root);
  return result;
}

function assertNoOffer(fx) {
  assert.deepEqual(fs.readdirSync(fx.cache), []);
  assert.equal(readFileSync(path.join(fx.work, 'new.js'), 'utf8'), 'new');
}

test('real init for both object formats keeps its transient allowance and refuses before an underfunded child', (t) => {
  for (const format of ['sha1', 'sha256']) {
    const fx = offerFixture(t, format);
    const budget = recoveryBudget(() => 0);
    let init = false;
    stubGitSpawn((program, args, options) => {
      if (args.includes('init')) {
        init = true;
        assert.ok(budget.counts().entries >= 128);
        assert.ok(budget.counts().bytes >= 64 * 1024 + 2 * options.maxBuffer);
        assert.ok(args.includes(`--object-format=${format}`));
      }
      // process-proof: both supported hash formats must initialize and classify with the actual system Git.
      return childProcess.spawnSync(program, args, options);
    });
    try {
      const offered = takeKeptFiles({ ...fx.options, budget });
      assert.ok(offered.manifest, JSON.stringify(offered));
      assert.equal(init, true);
      assert.ok(budget.counts().bytes >= 64 * 1024, 'transient allowance is not refunded');
      rmSync(path.dirname(offered.manifest), { recursive: true });
    } finally { stubGitSpawn(); }
    const short = recoveryBudget(() => 0);
    short.bytes(RECOVERY_CAPS.bytes - 64 * 1024 + 1);
    stubGitSpawn(() => assert.fail('underfunded init must not start'));
    try {
      assert.match(takeKeptFiles({ ...fx.options, budget: short }).why, /byte budget/u);
      assertNoOffer(fx);
    } finally { stubGitSpawn(); }
  }
});

test('the actual offer refuses FIFO and outside hardlinks while retaining ordinary eligible bytes', (t) => {
  const fx = offerFixture(t);
  const outside = path.join(fx.root, 'outside');
  const hard = path.join(fx.work, 'hard.js');
  const fifo = path.join(fx.work, 'fifo.js');
  writeFileSync(outside, 'outside sentinel');
  linkSync(outside, hard);
  // process-proof: the offer must encounter a genuine FIFO without opening it for a byte read.
  childProcess.execFileSync('mkfifo', [fifo]);
  const original = fs.lstatSync(outside, { bigint: true });
  const unchanged = [dataTree(fx.folder), dataTree(fx.baselineGit)];
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    assert.notEqual(file, fifo, 'FIFO never reaches the byte reader');
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const offer = takeKeptFiles(fx.options);
  assert.ok(offer.manifest, JSON.stringify(offer));
  const data = JSON.parse(readFileSync(offer.manifest));
  assert.deepEqual(data.files.map((file) => file.path).sort(), ['deleted.ignored', 'new.js', 'staged.ignored', 'tracked.ignored']);
  assert.deepEqual(data.refused.map((file) => file.path).sort(), ['.gitattributes', 'AGENTS.md', 'fifo.js', 'hard.js', 'untracked.ignored']);
  assert.equal(readFileSync(outside, 'utf8'), 'outside sentinel');
  const after = fs.lstatSync(outside, { bigint: true });
  assert.deepEqual([after.dev, after.ino, after.nlink, after.ctimeNs], [original.dev, original.ino, original.nlink, original.ctimeNs]);
  assert.equal(fs.lstatSync(hard).ino, Number(original.ino));
  assert.deepEqual([dataTree(fx.folder), dataTree(fx.baselineGit)], unchanged);
});

test('partial payload, partial manifest and final rename failures remove every private artifact', (t) => {
  const fx = offerFixture(t);
  const source = ['HEAD', 'index', 'config', 'refs/heads/task'].map((file) => readFileSync(path.join(fx.git, file)));
  const unchanged = [dataTree(fx.folder), dataTree(fx.baselineGit)];
  const write = fs.writeFileSync;
  const rename = fs.renameSync;
  for (const point of ['payload-2', 'manifest.json', 'rename']) {
    let hit = false;
    t.mock.method(fs, 'writeFileSync', (file, body, options) => {
      if (String(file).endsWith(`/.recovery-stage/${point}`)) {
        assert.ok(existsSync(path.join(fx.cache, '.recovery-stage', 'payload-1')));
        write(file, Buffer.from(body).subarray(0, 1), options);
        hit = true;
        throw Object.assign(new Error('partial write'), { code: 'ENOSPC' });
      }
      return write(file, body, options);
    });
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (point === 'rename' && to === path.join(fx.cache, 'unfinished-files')) {
        assert.ok(existsSync(path.join(from, 'manifest.json')));
        hit = true;
        throw Object.assign(new Error('publication refused'), { code: 'EACCES' });
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      const offer = takeKeptFiles(fx.options);
      assert.equal(hit, true, point);
      assert.ok(offer.why && !offer.manifest && !offer.problem, point);
      assertNoOffer(fx);
      assert.deepEqual(['HEAD', 'index', 'config', 'refs/heads/task'].map((file) => readFileSync(path.join(fx.git, file))), source);
      assert.deepEqual(fs.readdirSync(fx.baselineGit), []);
      assert.deepEqual([dataTree(fx.folder), dataTree(fx.baselineGit)], unchanged);
    } finally {
      fs.writeFileSync.mock.restore();
      fs.renameSync.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test('eight MiB payload is offered, one byte over is refused without hiding an eligible sibling', (t) => {
  const fx = offerFixture(t);
  const exact = Buffer.alloc(8 * 1024 * 1024, 97);
  writeFileSync(path.join(fx.work, 'at-limit'), exact);
  writeFileSync(path.join(fx.work, 'over-limit'), Buffer.alloc(exact.length + 1, 98));
  const offer = takeKeptFiles(fx.options);
  assert.ok(offer.manifest, JSON.stringify(offer));
  const data = JSON.parse(readFileSync(offer.manifest));
  assert.deepEqual(data.files.map((file) => file.path).sort(), ['at-limit', 'deleted.ignored', 'new.js', 'staged.ignored', 'tracked.ignored']);
  assert.ok(data.refused.some((file) => file.path === 'over-limit'));
  const payload = data.files.find((file) => file.path === 'at-limit');
  assert.deepEqual(readFileSync(path.join(path.dirname(offer.manifest), payload.payload)), exact);
});

test('one offer accounts observable IO before effects and shares exact preconsumed headroom through publication', (t) => {
  const fx = offerFixture(t);
  mkdirSync(path.join(fx.work, 'nested'));
  writeFileSync(path.join(fx.work, 'nested', '.gitignore'), '*.ignored\n');
  writeFileSync(path.join(fx.work, 'nested', 'extra.js'), 'nested');
  writeFileSync(path.join(fx.work, 'line\n"quoted".js'), 'escaped');
  const native = Object.fromEntries(['readSync', 'readFileSync', 'writeFileSync', 'lstatSync', 'fstatSync'].map((name) => [name, fs[name]]));
  const inflate = zlib.inflateSync;
  const deflate = zlib.deflateSync;
  const budget = recoveryBudget(() => 0);
  const events = [];
  const effects = [];
  let charged = 0;
  let entries = 0;
  let peak = 0;
  let observed = 0;
  const effect = (kind, size) => {
    observed += size;
    assert.ok(charged >= observed, `${kind}: effect preceded its shared charge`);
    effects.push({ kind, size });
  };
  const audited = {
    ...budget,
    entry() { budget.entry(); entries += 1; events.push({ kind: 'entry' }); },
    bytes(size) { budget.bytes(size); charged += size; peak = Math.max(peak, charged); events.push({ kind: 'bytes', size }); },
    reserve(size) {
      const settle = budget.reserve(size);
      charged += size;
      peak = Math.max(peak, charged);
      events.push({ kind: 'reserve', size });
      return (used) => { settle(used); charged -= size - used; events.push({ kind: 'settle', size: used }); };
    },
  };
  for (const name of ['lstatSync', 'fstatSync']) {
    t.mock.method(fs, name, (...args) => {
      assert.ok(entries > 0, 'inspection has the common budget');
      effects.push({ kind: 'probe', path: String(args[0]) });
      return native[name](...args);
    });
  }
  t.mock.method(fs, 'readSync', (...args) => {
    const length = args[3];
    assert.ok(events.some((event) => event.kind === 'bytes' && event.size === length), 'source extent reserved before read');
    effect('source read', length);
    return native.readSync(...args);
  });
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    const size = native.lstatSync(file).size;
    assert.deepEqual(events.at(-1), { kind: 'bytes', size }, 'init validation read precharged');
    effect('init validation', size);
    return native.readFileSync(file, ...args);
  });
  t.mock.method(fs, 'writeFileSync', (file, body, ...args) => {
    const size = Buffer.byteLength(body);
    assert.deepEqual(events.at(-1), { kind: 'bytes', size }, 'exclusive write precharged');
    if (String(file).endsWith('/manifest.json')) {
      assert.deepEqual(events.slice(-3), [{ kind: 'bytes', size }, { kind: 'entry' }, { kind: 'bytes', size }]);
      effect('manifest allocation', size);
    }
    effect(String(file).includes('/.recovery-stage/') ? 'publication write' : 'scratch write', size);
    return native.writeFileSync(file, body, ...args);
  });
  t.mock.method(zlib, 'inflateSync', (body, options) => {
    assert.deepEqual(events.at(-1), { kind: 'reserve', size: options.maxOutputLength });
    const result = inflate(body, options);
    effect('inflated object', result.buffer.length);
    return result;
  });
  t.mock.method(zlib, 'deflateSync', (body, options) => {
    assert.deepEqual(events.slice(-2), [{ kind: 'bytes', size: body.length }, { kind: 'reserve', size: options.maxOutputLength }]);
    effect('generated object frame', body.length);
    const result = deflate(body, options);
    effect('compressed object', result.length);
    return result;
  });
  stubGitSpawn((program, args, options) => {
    assert.deepEqual(events.at(-1), { kind: 'reserve', size: 2 * options.maxBuffer });
    if (options.input) {
      assert.deepEqual(events.at(-2), { kind: 'bytes', size: options.input.length });
      effect('child input', options.input.length);
    }
    if (args.includes('init')) effect('implicit init envelope', 64 * 1024);
    // process-proof: the accounting ledger observes actual bounded Git input and output, not synthetic parser answers.
    const result = childProcess.spawnSync(program, args, options);
    effect('child output', result.stdout.length + result.stderr.length);
    return result;
  });
  syncBuiltinESMExports();
  let first;
  try { first = takeKeptFiles({ ...fx.options, budget: audited }); } finally {
    stubGitSpawn();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(first.manifest, JSON.stringify(first));
  const selected = JSON.parse(readFileSync(first.manifest)).files.map((file) => file.path).sort();
  assert.deepEqual(selected, ['deleted.ignored', 'line\n"quoted".js', 'nested/.gitignore', 'nested/extra.js', 'new.js', 'staged.ignored', 'tracked.ignored']);
  assert.ok(peak >= charged && peak <= RECOVERY_CAPS.bytes, 'outstanding reservations counted, not just settled totals');
  assert.ok(effects.filter((effect) => effect.kind === 'probe').length > 100, 'repeated parent probes observed');
  for (const kind of ['source read', 'init validation', 'scratch write', 'inflated object', 'generated object frame', 'compressed object', 'child input', 'child output', 'manifest allocation', 'publication write']) {
    assert.ok(effects.some((effect) => effect.kind === kind && effect.size > 0), kind);
  }
  rmSync(path.dirname(first.manifest), { recursive: true });
  // This is headroom wiring evidence, not a naturally full 64 MiB/2000-file workload.
  // Child reservations shrink with remaining headroom; both output streams must still fit together.
  for (const kind of ['entries', 'bytes']) {
    for (const short of [0, 1]) {
      const constrained = recoveryBudget(() => 0);
      if (kind === 'entries') for (let n = 0; n < RECOVERY_CAPS.entries - entries + short; n += 1) constrained.entry();
      else constrained.bytes(RECOVERY_CAPS.bytes - charged + short);
      const answer = takeKeptFiles({ ...fx.options, budget: constrained });
      if (short) {
        assert.match(answer.why, /recovery (?:inspection|byte) budget exhausted/u);
        assertNoOffer(fx);
      } else {
        assert.ok(answer.manifest, `${kind}: ${JSON.stringify(answer)}`);
        assert.deepEqual(JSON.parse(readFileSync(answer.manifest)).files.map((file) => file.path).sort(), selected);
        rmSync(path.dirname(answer.manifest), { recursive: true });
      }
    }
  }
});

test('only verified index-content refusal survives inspection cleanup as unavailable', t => {
  const fx = offerFixture(t);
  const index = path.join(fx.git, 'index');
  const original = readFileSync(index);
  for (const kind of ['checksum', 'unsupported']) {
    const bytes = Buffer.from(original);
    if (kind === 'checksum') bytes[bytes.length - 1] ^= 1;
    else bytes.writeUInt32BE(4, 4);
    writeFileSync(index, bytes);
    const offered = takeKeptFiles({ ...fx.options, inspectOnly: true });
    assert.equal(offered.unavailableIndex, true, JSON.stringify(offered));
    assert.equal(offered.manifest, undefined);
    assert.deepEqual(readFileSync(index), bytes);
    assert.equal(existsSync(path.join(fx.options.cache, '.recovery-classifier')), false);
    assert.equal(existsSync(path.join(fx.options.cache, '.recovery-stage')), false);
    assert.equal(takeKeptFiles(fx.options).unavailableIndex, undefined, 'post-answer failure is never a new attended opportunity');
  }
  const failed = takeKeptFiles({ ...fx.options, inspectOnly: true, remove() { throw new Error('cleanup failed'); } });
  assert.ok(failed.problem);
  assert.equal(failed.unavailableIndex, undefined);
  for (const dir of ['.recovery-classifier', '.recovery-stage']) rmSync(path.join(fx.options.cache, dir), { recursive: true, force: true });
  let now = 0;
  const expired = takeKeptFiles({ ...fx.options, inspectOnly: true, budget: recoveryBudget(() => now),
    remove(...args) { rmSync(...args); now = 20_000; } });
  assert.equal(expired.unavailableIndex, undefined);
  assert.match(expired.why, /deadline/u);
  const stat = fs.lstatSync;
  let indexChecks = 0;
  t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (file === index && ++indexChecks === 1) writeFileSync(index, 'changed during failure verification');
    return stat(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const changed = takeKeptFiles({ ...fx.options, inspectOnly: true });
  assert.equal(changed.unavailableIndex, undefined);
  assert.match(changed.why, /captured file changed/u);
});

test('metadata, budget and cleanup refusals publish nothing and retain the source', (t) => {
  const fx = classifierFixture(t);
  const cache = path.join(fx.root, 'cache');
  mkdirSync(cache);
  const indexFile = path.join(fx.git, 'index');
  const originalIndex = readFileSync(indexFile);
  const options = { candidate: { folder: fx.folder, branch: 'task', trustedRoot: fx.root, attempt: 1 }, cache, baselineGit: fx.baselineGit, guards: (file) => ['AGENTS.md', '.gitattributes'].includes(file), policy: emptyPolicy() };
  const absent = () => {
    for (const file of ['unfinished-files', '.recovery-classifier', '.recovery-stage']) assert.equal(existsSync(path.join(cache, file)), false, file);
    assert.equal(readFileSync(path.join(fx.work, 'new.js'), 'utf8'), 'new');
  };
  for (const bad of [indexBytes([{ file: 'bad' }], 4), extension(originalIndex, 'link'), indexBytes([{ file: 'bad', flags: 0x1000 }])]) {
    writeFileSync(indexFile, bad);
    assert.ok(takeKeptFiles(options).why);
    absent();
    assert.deepEqual(readFileSync(indexFile), bad);
  }
  writeFileSync(indexFile, originalIndex);
  const headFile = path.join(fx.git, 'HEAD');
  const head = readFileSync(headFile);
  for (const kind of ['symlink', 'hardlink']) {
    rmSync(headFile);
    if (kind === 'symlink') symlinkSync(indexFile, headFile);
    else linkSync(indexFile, headFile);
    assert.ok(takeKeptFiles(options).why, kind);
    absent();
  }
  rmSync(headFile);
  // process-proof: a genuine FIFO must be refused without a blocking read or any published recovery.
  childProcess.execFileSync('mkfifo', [headFile]);
  assert.ok(takeKeptFiles(options).why);
  absent();
  rmSync(headFile);
  writeFileSync(headFile, head);
  truncateSync(indexFile, RECOVERY_CAPS.file + 1);
  assert.match(takeKeptFiles(options).why, /file limit/u);
  absent();
  writeFileSync(indexFile, originalIndex);
  writeFileSync(indexFile, indexBytes([{ file: 'new.js/deep' }]));
  assert.match(takeKeptFiles(options).why, /collision/u);
  absent();
  writeFileSync(indexFile, originalIndex);
  const refs = path.join(fx.git, 'refs', 'heads', 'task');
  const ref = readFileSync(refs);
  writeFileSync(refs, `${'f'.repeat(40)}\n`);
  assert.ok(takeKeptFiles(options).why, 'missing object is not empty HEAD');
  absent();
  writeFileSync(refs, ref);
  const headId = ref.toString().trim();
  const loose = path.join(fx.git, 'objects', headId.slice(0, 2), headId.slice(2));
  const heldObject = readFileSync(loose);
  mkdirSync(path.join(fx.git, 'objects', 'pack'));
  renameSync(loose, path.join(fx.git, 'objects', 'pack', 'old-only.pack'));
  assert.ok(takeKeptFiles(options).why, 'old packed-only data is not imported');
  absent();
  writeFileSync(loose, heldObject);
  const huge = Buffer.alloc(RECOVERY_CAPS.file + 1, 120);
  const frame = Buffer.concat([Buffer.from(`commit ${huge.length}\0`), huge]);
  const hugeId = hash(frame).toString('hex');
  const hugeFile = path.join(fx.git, 'objects', hugeId.slice(0, 2), hugeId.slice(2));
  mkdirSync(path.dirname(hugeFile), { recursive: true });
  writeFileSync(hugeFile, deflateSync(frame));
  writeFileSync(refs, `${hugeId}\n`);
  assert.ok(takeKeptFiles(options).why, 'compressed input cannot expand past the common file cap');
  absent();
  writeFileSync(refs, ref);
  const budgets = [
    (() => { const budget = recoveryBudget(); budget.bytes(RECOVERY_CAPS.bytes); return budget; })(),
    (() => { const budget = recoveryBudget(); for (let i = 0; i < RECOVERY_CAPS.entries; i += 1) budget.entry(); return budget; })(),
    (() => { let now = 0; const budget = recoveryBudget(() => now); now = 20_000; return budget; })(),
  ];
  for (const budget of budgets) {
    assert.match(takeKeptFiles({ ...options, budget }).why, /budget|deadline/u);
    absent();
  }
  const run = childProcess.spawnSync;
  stubGitSpawn((program, args, settings) => {
    if (args.includes('ls-files')) return { status: 0, stdout: Buffer.from('partial'), stderr: Buffer.alloc(0), error: { code: 'ENOBUFS' } };
    // process-proof: real initialization precedes a simulated truncated parser answer, which must publish no partial list.
    return run(program, args, settings);
  });
  try { assert.match(takeKeptFiles(options).why, /refused|budget/u); absent(); } finally { stubGitSpawn(); }
  let now = 0;
  const deadline = recoveryBudget(() => now);
  stubGitSpawn((program, args, settings) => {
    now += 11_000;
    // process-proof: actual classifier output still cannot extend the one deadline when a later child consumes it.
    return run(program, args, settings);
  });
  try { assert.match(takeKeptFiles({ ...options, budget: deadline }).why, /deadline/u); absent(); } finally { stubGitSpawn(); }
  let first = true;
  const failed = takeKeptFiles({ ...options, remove: (file, settings) => {
    if (first) { first = false; throw new Error('cleanup failed once'); }
    rmSync(file, settings);
  } });
  assert.match(failed.problem, /no issue session may start/u, 'even a later successful cleanup cannot conceal the failed cleanup');
  absent();
});

test('trusted baseline fallback is read-only and escaped payload names never become destination paths', (t) => {
  const fx = classifierFixture(t);
  cpSync(path.join(fx.git, 'objects'), path.join(fx.baselineGit, 'objects'), { recursive: true });
  mkdirSync(path.join(fx.baselineGit, 'refs'));
  writeFileSync(path.join(fx.baselineGit, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path.join(fx.baselineGit, 'config'), '[core]\nrepositoryformatversion = 0\nbare = true\n');
  const head = readFileSync(path.join(fx.git, 'refs/heads/task'), 'utf8').trim();
  rmSync(path.join(fx.git, 'objects', head.slice(0, 2), head.slice(2)));
  const hostile = 'line\n"quoted".js';
  writeFileSync(path.join(fx.work, hostile), 'untrusted payload');
  const outside = path.join(fx.root, 'outside');
  writeFileSync(outside, 'must not copy');
  symlinkSync(outside, path.join(fx.work, 'linked.js'));
  const cache = path.join(fx.root, 'cache');
  mkdirSync(cache);
  const config = readFileSync(path.join(fx.baselineGit, 'config'));
  const unchanged = [dataTree(fx.folder), dataTree(fx.baselineGit)];
  const offer = takeKeptFiles({ candidate: { folder: fx.folder, branch: 'task', trustedRoot: fx.root, attempt: 1 }, cache, baselineGit: fx.baselineGit, guards: (file) => ['AGENTS.md', '.gitattributes'].includes(file), policy: emptyPolicy() });
  assert.ok(offer.manifest, JSON.stringify(offer));
  const text = readFileSync(offer.manifest, 'utf8');
  assert.ok(text.includes('line\\n\\"quoted\\".js'));
  const data = JSON.parse(text);
  assert.deepEqual(data.files.map((file) => file.path).sort(), ['deleted.ignored', hostile, 'new.js', 'staged.ignored', 'tracked.ignored'].sort());
  assert.ok(data.refused.some((file) => file.path === 'linked.js'));
  for (const file of data.files) assert.match(file.payload, /^payload-[1-9][0-9]*$/u);
  assert.equal(existsSync(path.join(cache, 'unfinished-files', hostile)), false);
  assert.equal(readFileSync(outside, 'utf8'), 'must not copy');
  assert.deepEqual(readFileSync(path.join(fx.baselineGit, 'config')), config);
  assert.equal(readFileSync(path.join(fx.baselineGit, 'HEAD'), 'utf8'), 'ref: refs/heads/main\n');
  assert.equal(existsSync(path.join(cache, '.recovery-classifier')), false);
  assert.deepEqual([dataTree(fx.folder), dataTree(fx.baselineGit)], unchanged);
});
