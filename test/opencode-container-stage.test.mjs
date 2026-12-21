import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { acquire, checkFrame, closure, pack, resolveOnly, stage } from '../scripts/opencode-container-stage.mjs';
import { diagnostic as parseDiagnostic, extractionProgram, unpack } from '../scripts/opencode-container-extract.mjs';
import { exercise, readerCheck, readFrames } from '../scripts/opencode-container-reader.mjs';

const dependencies = { '@opencode/sdk': '2.6.6', '@oven/bun-linux-aarch64': '1.4.4' };
const lock = { lockfileVersion: 3, packages: { '': { name: 'aidrian-sdk-custody',
  dependencies: { '@opencode/sdk': '2.6.6' }, optionalDependencies: { '@oven/bun-linux-aarch64': '1.4.4' } } } };
for (const [name, version] of Object.entries(dependencies)) {
  lock.packages[`node_modules/${name}`] = { version, integrity: `sha512-${createHash('sha512').update(name).digest('base64')}`,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split('/')[1]}-${version}.tgz` };
}
const platform = { os: ['linux'], cpu: ['arm64'], libc: ['glibc'] };
Object.assign(lock.packages['node_modules/@oven/bun-linux-aarch64'], platform, { optional: true });
const pin = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const config = { registry: 'https://registry.npmjs.org/', 'ignore-scripts': true,
  'allow-git': 'none', 'allow-directory': 'none', 'allow-file': 'none', 'allow-remote': 'none' };

function frames() {
  const parts = [];
  function add(name, data) {
    parts.push(Buffer.from(JSON.stringify([name, data.length]) + '\n'), data);
  }
  for (const [name, version] of Object.entries(dependencies))
    add(`node_modules/${name}/package.json`, Buffer.from(JSON.stringify({ name, version, ...platform })));
  const elf = Buffer.alloc(20);
  elf.writeUInt32BE(0x7f454c46);
  elf.writeUInt16LE(183, 18);
  add('node_modules/@oven/bun-linux-aarch64/bin/bun', elf);
  const input = Buffer.concat(parts);
  return Buffer.concat([input, createHash('sha256').update(input).digest()]);
}

function response(data, statusCode = 200) {
  return Object.assign(Readable.from([Buffer.from(data)]), { statusCode, complete: true });
}

test('npm only resolves the lock; opaque archives and verified frames stay in memory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const path = join(dir, 'approved.json');
  const fake = (cmd, [cli, ...args], { env, cwd }) => {
    assert.equal(cmd, process.execPath);
    assert.equal(cli, join(dirname(cmd), '../lib/node_modules/npm/bin/npm-cli.js'));
    assert.deepEqual(env, { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd });
    assert.ok(args.includes('--ignore-scripts') && args.includes('--no-bin-links'));
    for (const key of Object.keys(config).filter(k => k.startsWith('allow-'))) assert.ok(args.includes(`--${key}=none`));
    if (args[0] === '--version') return '11.19.0';
    if (args[0] === 'config') return JSON.stringify(config);
    calls.push(args[0]);
    if (args.includes('--package-lock-only')) return writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock));
    assert.fail('unexpected npm operation');
  };
  assert.equal(resolveOnly(path, fake).sha256, pin(lock));
  assert.deepEqual(calls, ['install']);
  const fetchBytes = url => response(closure(lock).find(e => e.resolved === url.href).name);
  const { record } = await stage(frames, path, pin(lock), fetchBytes);
  assert.deepEqual(calls, ['install']);
  assert.match(record.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual({ ...pack(frames(), closure(lock)).record, lockSha256: pin(lock) }, record);
  assert.throws(() => pack(frames(), [...closure(lock), { path: 'node_modules/missing', applicable: true }]), /missing manifest/);
  assert.throws(() => pack(frames(), closure(lock).slice(1)));
  assert.throws(() => pack(frames().subarray(1), closure(lock)));
  const mutable = join(dir, 'mutable');
  writeFileSync(mutable, JSON.stringify(lock));
  await assert.rejects(stage(() => {
    writeFileSync(mutable, '{}');
    return frames();
  }, mutable, pin(lock), fetchBytes));
});

test('no download sees an unapproved transitive version, integrity or extra package', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const approved = structuredClone(lock);
  const pkg = { version: '1.0.0', integrity: `sha512-${'A'.repeat(86)}==`,
    resolved: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz' };
  approved.packages['node_modules/foo'] = pkg;
  const path = join(dir, 'reviewed');
  let calls = 0;
  for (const change of [
    p => { p['node_modules/foo'].version = '1.0.1'; p['node_modules/foo'].resolved = pkg.resolved.replace('1.0.0', '1.0.1'); },
    p => { p['node_modules/foo'].integrity = pkg.integrity.replace('-A', '-B'); },
    p => { p['node_modules/bar'] = { ...pkg, resolved: pkg.resolved.replaceAll('foo', 'bar') }; },
  ]) {
    const changed = structuredClone(approved);
    change(changed.packages);
    closure(changed);
    writeFileSync(path, JSON.stringify(changed));
    await assert.rejects(stage(frames, path, pin(approved), () => calls++), /unapproved lock/);
    await assert.rejects(stage(frames, path, undefined, () => calls++));
  }
  assert.equal(calls, 0);
});

test('wrong npm or missing source restriction prevents lock resolution', t => {
  for (const failure of ['version', 'allow-file', 'allow-directory', 'allow-git', 'allow-remote']) {
    const dir = mkdtempSync(join(tmpdir(), 'client-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'reviewed');
    let installed = false;
    assert.throws(() => resolveOnly(path, (_, [, cmd]) => {
      if (cmd === '--version') return failure === 'version' ? '11.18.0' : '11.19.0';
      if (cmd === 'config') return JSON.stringify({ ...config, [failure]: undefined });
      installed = true;
    }), { code: 'ERR_ASSERTION' });
    assert.equal(installed, false);
  }
});

test('only applicable public archives; reject redirect, bad integrity, truncation and excessive count', async () => {
  const [entry, other] = closure(lock);
  let requests = 0;
  await acquire([entry, { ...other, applicable: false }], (url, signal) => {
    requests++;
    assert.equal(url.href, entry.resolved);
    assert.equal(signal.aborted, false);
    return response(entry.name);
  });
  assert.equal(requests, 1);
  for (const resolved of ['http://registry.npmjs.org/a', 'https://other.invalid/', 'https://user@registry.npmjs.org/'])
    await assert.rejects(acquire([{ ...entry, resolved }], () => requests++));
  await assert.rejects(acquire(Array(513).fill(entry), () => requests++));
  assert.equal(requests, 1);
  for (const result of [response(entry.name, 302), response('bad'), Object.assign(response(entry.name), { complete: false })])
    await assert.rejects(acquire([entry], () => result));
});

function member(name = 'package/a', type = '0', change = () => {}) {
  const block = Buffer.alloc(1024);
  block.write(name);
  for (const start of [100, 108, 116]) block.write('0000000\0', start);
  block.write('00000000001\0', 124);
  block.write('00000000000\0', 136);
  block.fill(32, 148, 156);
  block.write(type, 156);
  block.write('ustar\0' + '00', 257);
  block[512] = 97;
  change(block);
  const checksum = block.subarray(0, 512).reduce((a, b) => a + b, 0);
  block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

test('reader acquisition pins the only URL, compressed limit and integrity before scanning', async () => {
  let scanned = false;
  for (const bytes of [Buffer.alloc(1), Buffer.alloc(2 ** 20)]) {
    await assert.rejects(readerCheck(() => { scanned = true; }, url => {
      assert.equal(url.href, 'https://registry.npmjs.org/tar/-/tar-8.1.12.tgz');
      return response(bytes);
    }), bytes.length === 1 ? /sha512-/ : /archive limit/);
  }
  assert.equal(scanned, false);
});

test('synthetic reader corpus accepts directories and a local long path; rejects incomplete events', () => {
  // Event double only. The actual reader is never loaded by a host test.
  const entry = (offset, path, type = 'File', size = 1) => [
    { type: 'entry', offset, entry: { path, type, size } },
    ...(size ? [{ type: 'body', length: size }] : []), { type: 'entryEnd' },
  ];
  const end = { type: 'end' };
  const long = `package/d/${'b'.repeat(120)}`;
  const paths = new Map([[`140 path=${long}\n`, long], ['21 path=package/../a\n', 'package/../a']]);
  exercise(archive => {
    const events = [];
    let override;
    unpack(archive, null, null, { entry: 0 }, (type, path, body, offset) => {
      if (type === 120) {
        override = paths.get(body.toString());
        return;
      }
      const directory = type === 53 || path.endsWith('/');
      events.push(...entry(offset, override ?? path, directory ? 'Directory' : 'File', directory ? 0 : body.length));
      override = undefined;
    });
    events.push(end);
    return () => events.shift();
  });
  // Replay complete matching sequences independently of the corpus double.
  // A valid first file must stay buffered when a later member is refused.
  function replay(blocks, sequence, expected) {
    const archive = Buffer.concat([member(), ...blocks, Buffer.alloc(1024)]);
    const events = [...entry(512, 'package/a'), ...sequence, end];
    const frames = [];
    const read = () => readFrames(archive, () => events.shift(), name => frames.push(name));
    if (expected instanceof RegExp) {
      assert.throws(read, expected);
      assert.deepEqual(frames, []);
      assert.deepEqual(events, [...sequence.slice(sequence.findLastIndex(event => event.type === 'entry') + 1), end]);
    } else {
      read();
      assert.deepEqual(frames, ['node_modules/fixture/a', expected]);
      assert.deepEqual(events, []);
    }
  }
  function pax(record) {
    return member('PaxHeader', 'x', block => {
      block.write(Buffer.byteLength(record).toString(8).padStart(11, '0') + '\0', 124);
      block.write(record, 512);
    });
  }
  replay([pax('19 path=package/bb\n'), member('package/b')], entry(2560, 'package/bb'), 'node_modules/fixture/bb');
  replay([pax('21 path=package/../a\n'), member('package/b')], entry(2560, 'package/../a'), /invalid dependency frame/);
  replay([pax('9 size=1\n'), member('package/b')], entry(2560, 'package/b'), /reader check failed/);
  const emptyDir = path => member(path, '5', block => block.write('00000000000\0', 124)).subarray(0, 512);
  const dir = emptyDir('package/d/');
  const directory = entry(1536, 'package/d/', 'Directory', 0);
  replay([dir, member('package/d/b')], [...directory, ...entry(2048, 'package/d/b')], 'node_modules/fixture/d/b');
  replay([dir, member('package/d')], [...directory, ...entry(2048, 'package/d')], /invalid dependency frame/);
  replay([emptyDir('package/a/')], entry(1536, 'package/a/', 'Directory', 0), /invalid dependency frame/);
  replay([dir, dir], [...directory, ...entry(2048, 'package/d/', 'Directory', 0)], /reader check failed/);
  const raw = Buffer.concat([member(), Buffer.alloc(1024)]);
  const valid = () => [...entry(512, 'package/a'), end];
  const corrupt = Buffer.from(raw);
  corrupt[0] ^= 1;
  const padded = Buffer.from(raw);
  padded[513] = 1;
  for (const archive of [corrupt, padded, raw.subarray(0, -512), Buffer.concat([raw, member()])]) {
    const events = valid();
    assert.throws(() => readFrames(archive, () => events.shift(), () => {}));
  }
  for (const path of ['package/a', 'package/a/b', 'package/node_modules/b', 'package/../b']) {
    const events = [...entry(512, 'package/a'), ...entry(1536, path), end];
    const archive = Buffer.concat([member(), member(path), Buffer.alloc(1024)]);
    assert.throws(() => readFrames(archive, () => events.shift(), () => {}));
  }
  for (const change of [{ ignore: true }, { invalid: true }, { size: 2 }, { path: '/a' }, { type: 'Link' }, null]) {
    const events = entry(512, 'package/a');
    if (change) {
      Object.assign(events[0].entry, change);
      events.push(end);
    }
    const frames = [];
    assert.throws(() => readFrames(raw, () => events.shift(), name => frames.push(name)));
    assert.deepEqual(frames, []);
  }
});

test('only UID and GID may omit their numeric value with eight NUL bytes', () => {
  function parse(block) {
    const files = [];
    unpack(Buffer.concat([block, Buffer.alloc(1024)]), 'node_modules/foo',
      (path, data) => files.push([path, data.toString()]));
    return files;
  }
  for (const [start, end] of [[108, 116], [116, 124], [108, 124]]) {
    assert.deepEqual(parse(member('package/a', '0', h => h.fill(0, start, end))), [['node_modules/foo/a', 'a']]);
  }
  for (const start of [108, 116]) {
    for (const bad of ['\0'.repeat(7) + '1', '1' + '\0'.repeat(7), ' '.repeat(8), '00000\0\0\0'])
      assert.throws(() => parse(member('package/a', '0', h => h.write(bad, start))), /invalid octal/);
  }
  for (const [start, end] of [[100, 108], [124, 136], [136, 148]])
    assert.throws(() => parse(member('package/a', '0', h => h.fill(0, start, end))), /invalid octal/);
  assert.throws(() => parse(member().fill(0, 148, 156)), /invalid octal/);
});

test('ustar accepts a single space then NUL on octal fields, not malformed padding', () => {
  const parse = mode => {
    const block = member('package/a', '0', header => {
      header.write(mode, 100);
      header.write('000000 \0', 108);
      header.write('000000 \0', 116);
    });
    const files = [];
    unpack(Buffer.concat([block, Buffer.alloc(1024)]), 'node_modules/foo', path => files.push(path));
    return files;
  };
  assert.deepEqual(parse('000644 \0'), ['node_modules/foo/a']);
  for (const mode of ['00644  \0', '00644 \0 ', '000644\0\0', '000644\t\0', '000648 \0'])
    assert.throws(() => parse(mode), /invalid octal/);
});

test('strict regular ustar rejects links, extensions, unsafe paths, conflicts and corrupt records', () => {
  const end = Buffer.alloc(1024);
  function parse(...blocks) {
    const seen = new Set();
    const dirs = new Set();
    unpack(Buffer.concat(blocks), 'node_modules/foo', (path, data) => {
      checkFrame(path, data.length, seen, data.length, dirs);
      assert.equal(data.toString(), 'a');
    });
    return [...seen];
  }
  assert.deepEqual(parse(member(), end), ['node_modules/foo/a']);
  for (const type of '1234567xgLKSD') assert.throws(() => parse(member('package/a', type), end));
  for (const path of ['package/../a', 'package/a//b', '/package/a', 'package/./x', 'package/node_modules/a'])
    assert.throws(() => parse(member(path), end));
  for (const change of [b => b[124] = 56, b => b[157] = 1, b => b[257] = 0, b => b[264] = 49,
    b => b[511] = 1, b => b[513] = 1, b => b[100] = 128, b => b[130] = 55])
    assert.throws(() => parse(member('package/a', '0', change), end));
  const bad = member();
  bad[0]++;
  assert.throws(() => parse(bad, end));
  assert.throws(() => parse(member(), end.subarray(512)));
  assert.throws(() => parse(member(), end.subarray(1)));
  assert.throws(() => parse(member(), end, member()));
  assert.throws(() => parse(member(), member(), end));
  assert.throws(() => parse(member(), member('package/a/b'), end));
  assert.throws(() => parse(member('package/a/b'), member(), end));
});

test('serialized offline reader verifies archive integrity before bounded inflation and seals frames', () => {
  const program = new Function('require', 'process', extractionProgram());
  function run(opaque, failure) {
    const digest = 'sha512-' + createHash('sha512').update('ok').digest('base64');
    const input = Buffer.from(JSON.stringify(['node_modules/foo', 2, digest]) + '\n' + opaque);
    let offset = 0;
    let diagnostic;
    const output = [];
    const fs = {
      readSync(fd, buf, start = 0, size = buf.length) {
        assert.equal(fd, 0);
        const n = input.copy(buf, start, offset, offset + Math.min(size, 3));
        offset += n;
        return n;
      },
      writeSync(fd, data, start, size) {
        if (fd === 2) {
          diagnostic = data;
          return data.length;
        }
        assert.equal(fd, 1);
        output.push(data.subarray(start, start + size));
        return size;
      },
    };
    const modules = { 'node:fs': fs, 'node:crypto': { createHash }, 'node:assert/strict': assert,
      'node:zlib': { gunzipSync(data, options) {
        assert.equal(data.toString(), 'ok');
        assert.equal(options.maxOutputLength, 256 * 2 ** 20);
        if (failure === 'header') return Buffer.concat([member(), member('package/private-data', 'x'), Buffer.alloc(1024)]);
        if (failure === 'inflate') throw Error('private-data');
        if (Buffer.isBuffer(failure)) return Buffer.concat([failure, Buffer.alloc(1024)]);
        return Buffer.concat([member(), Buffer.alloc(1024)]);
      } } };
    const proc = { getuid: () => 65534, arch: 'arm64', argv: ['node', String(input.length)] };
    program(name => modules[name], proc);
    assert.equal(offset, input.length);
    if (failure) {
      assert.equal(proc.exitCode, 1);
      return diagnostic;
    }
    assert.equal(proc.exitCode, undefined);
    return Buffer.concat(output);
  }
  const frames = run('ok');
  assert.equal(frames.subarray(0, -32).toString(), '["node_modules/foo/a",1]\na');
  assert.deepEqual(frames.subarray(-32), createHash('sha256').update(frames.subarray(0, -32)).digest());
  assert.equal(run('no-private-data', 'integrity'), 'SHA512 1 0 -1\n');
  assert.equal(run('ok-private-data', 'header'), 'HEADER 1 2 120\n');
  assert.equal(run('ok-private-data', 'inflate'), 'INFLATE 1 0 -1\n');
  for (const [start, value, code] of [
    [100, '000644\0\0', 'MODE_PADDED'], [100, '\0'.repeat(8), 'MODE_NUL'], [116, '\0' + '0000000', 'GID_LEADING'],
    [116, ' '.repeat(8), 'GID_SPACE'], [108, '\x80', 'UID_BINARY'],
    [136, '8', 'MTIME_NONOCTAL'], [124, '000000000001', 'SIZE_OTHER'], [329, '9', 'DEVICE_NONOCTAL'],
    [148, '8', 'CHECKSUM_NONOCTAL'],
  ]) {
    const block = member('package/private-data', '0', h => h.write(value, start, 'latin1'));
    if (start === 148) block.write(value, start);
    const line = run('ok-private-data', block);
    assert.equal(line, `OCTAL_${code} 1 1 48\n`);
    assert.equal(parseDiagnostic({ stderr: Buffer.from(line) }), `OCTAL_${code} archive=1 entry=1 type=48`);
  }
  const twoInvalid = member('package/private-data', '0', h => h.fill(32, 108, 124));
  assert.equal(run('ok', twoInvalid), 'OCTAL_UID_SPACE 1 1 48\n');
  for (const code of ['OCTAL_PRIVATE_NUL', 'OCTAL_UID_PRIVATE'])
    assert.equal(parseDiagnostic({ stderr: Buffer.from(`${code} 1 1 48\n`) }), 'FAILED');
});

test('reject foreign sources, changed identities, links, duplicate and oversized frames', () => {
  for (const change of [{ resolved: 'file:foo' }, { integrity: '' }, { name: 'other' }, { version: '3' }, { link: true },
    { dependencies: { foo: 'npm:other@1' } }, { os: ['darwin'] }]) {
    const bad = structuredClone(lock);
    Object.assign(bad.packages['node_modules/@opencode/sdk'], change);
    assert.throws(() => closure(bad));
  }
  for (const change of [{ cpu: ['x64'] }, { os: ['darwin'] }, { libc: ['musl'] }, { version: '1.4.5' }]) {
    const bad = structuredClone(lock);
    Object.assign(bad.packages['node_modules/@oven/bun-linux-aarch64'], change);
    assert.throws(() => closure(bad));
  }
  const seen = new Set();
  checkFrame('node_modules/a', 1, seen, 1);
  for (const name of ['node_modules/a', 'node_modules/../x', '/tmp/x', 'node_modules/a\\b'])
    assert.throws(() => checkFrame(name, 1, seen, 1));
  assert.throws(() => checkFrame('node_modules/b', 2 ** 30, seen, 1));
  assert.throws(() => checkFrame('node_modules/b', 1, seen, 2 ** 30));
});
