import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const bun = '@oven/bun-linux-aarch64';
const root = { name: 'aidrian-sdk-custody', dependencies: { '@opencode/sdk': '2.6.6' },
  optionalDependencies: { [bun]: '1.4.4' } };

function platform(pkg) {
  assert.deepEqual(pkg.os, ['linux']);
  assert.deepEqual(pkg.cpu, ['arm64']);
  assert.deepEqual(pkg.libc, ['glibc']);
}

function applicableToTarget(pkg) {
  return [['os', 'linux'], ['cpu', 'arm64'], ['libc', 'glibc']].every(([key, target]) => {
    const values = pkg[key] ?? [];
    assert.ok(Array.isArray(values) && values.every(v => typeof v === 'string'));
    return !values.includes(`!${target}`) && (values.every(v => v.startsWith('!')) || values.includes(target));
  });
}

export function closure(lock) {
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''], root);
  platform(lock.packages[`node_modules/${bun}`]);
  assert.equal(lock.packages[`node_modules/${bun}`].optional, true);
  for (const [name, version] of Object.entries({ ...root.dependencies, ...root.optionalDependencies }))
    assert.equal(lock.packages[`node_modules/${name}`]?.version, version);
  const entries = [];
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path) continue;
    for (const segment of path.split('/node_modules/').map((part, i) => i ? `node_modules/${part}` : part))
      assert.match(segment, /^node_modules\/(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/);
    const name = path.split('node_modules/').at(-1);
    assert.equal(pkg.name ?? name, name);
    assert.ok(!pkg.link && !pkg.inBundle);
    for (const group of [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies])
      for (const spec of Object.values(group ?? {})) assert.doesNotMatch(spec, /[:/\\]/);
    assert.match(pkg.version, /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/);
    assert.equal(pkg.resolved, `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${pkg.version}.tgz`);
    assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/);
    const applicable = applicableToTarget(pkg);
    if (name === '@opencode/sdk') assert.ok(applicable);
    assert.ok(applicable || pkg.optional === true, `unsupported required package ${name}`);
    entries.push({ path, name, version: pkg.version, resolved: pkg.resolved, integrity: pkg.integrity, applicable });
  }
  return entries;
}

// Also serialized into the receiver. No archive parser or extraction of links.
export function checkFrame(name, size, seen, total, dirs, directory = false) {
  if (!/^node_modules\/[^/]/.test(name) || name.length > 1024 ||
      name.split('/').some(s => !s || s === '.' || s === '..' || /[\\\x00-\x1f]/.test(s)) ||
      seen.has(name) || (!directory && dirs?.has(name)) || seen.size >= 60000 || !Number.isSafeInteger(size) ||
      size < 0 || size > 160 * 2 ** 20 || total > 512 * 2 ** 20) throw Error('invalid dependency frame');
  const parts = name.split('/');
  if (parts.length > 64 || parts.some(s => Buffer.byteLength(s) > 255)) throw Error('oversize path');
  if (directory) dirs.add(name);
  while (parts.length > 1) {
    parts.pop();
    const parent = parts.join('/');
    if (seen.has(parent)) throw Error('file used as directory');
    dirs?.add(parent);
    if (dirs?.size > 100000) throw Error('directory limit');
  }
  if (!directory) seen.add(name);
}

export function pack(output, entries) {
  assert.ok(Buffer.isBuffer(output) && output.length > 32 && output.length <= 512 * 2 ** 20 + 32);
  const input = output.subarray(0, -32);
  const fingerprint = sha256(input);
  assert.equal(output.subarray(-32).toString('hex'), fingerprint);
  const seen = new Set();
  const dirs = new Set();
  const allowed = new Map(entries.filter(e => e.applicable).map(e => [e.path, e]));
  let bytes = 0;
  while (bytes < input.length) {
    const end = input.indexOf(10, bytes);
    assert.ok(end >= bytes && end - bytes < 8192);
    const header = input.subarray(bytes, end);
    const [path, size] = JSON.parse(header);
    assert.ok(header.equals(Buffer.from(JSON.stringify([path, size]))));
    bytes = end + 1 + size;
    checkFrame(path, size, seen, bytes, dirs);
    assert.ok(bytes <= input.length);
    const owner = path.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0];
    assert.ok(allowed.has(owner) && !path.slice(owner.length).split('/').includes('node_modules'));
    const data = input.subarray(end + 1, bytes);
    if (path === `${owner}/package.json`) {
      assert.ok(size <= 2 ** 20);
      const pkg = JSON.parse(data);
      const { name, version } = pkg;
      assert.ok(applicableToTarget(pkg), `unsupported staged package ${name}`);
      if (name === bun) platform(pkg);
      assert.equal(name, allowed.get(owner).name);
      assert.equal(version, allowed.get(owner).version);
    }
    if (path === `node_modules/${bun}/bin/bun`) {
      assert.equal(data.readUInt32BE(), 0x7f454c46);
      assert.equal(data.readUInt16LE(18), 183); // ELF AArch64
    }
  }
  for (const path of allowed.keys()) assert.ok(seen.has(`${path}/package.json`), `missing manifest: ${path}`);
  assert.ok(seen.has('node_modules/@oven/bun-linux-aarch64/bin/bun'));
  return { input, record: { fingerprint, bytes, files: seen.size, entries } };
}

const sources = ['git', 'remote', 'directory', 'file'].map(name => `allow-${name}`);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function client(dir, exec) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...root, private: true }), { flag: 'wx' });
  const cli = join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js');
  const npm = (...args) => exec(process.execPath, [cli, ...args, '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org/', '--os=linux', '--cpu=arm64', '--libc=glibc',
    '--userconfig=/dev/null', `--globalconfig=${join(dir, 'empty-global.npmrc')}`,
    ...sources.map(key => `--${key}=none`)], {
    cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir }, encoding: 'utf8',
    stdio: 'pipe', timeout: 180000, killSignal: 'SIGKILL',
  });
  assert.equal(npm('--version').trim(), '11.19.0');
  const config = JSON.parse(npm('config', 'list', '--json'));
  for (const key of sources) assert.equal(config[key], 'none', key);
  assert.equal(config['ignore-scripts'], true);
  assert.equal(config.registry, 'https://registry.npmjs.org/');
  return npm;
}

function snapshotOf(path) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.size <= 16 * 2 ** 20);
  return readFileSync(path);
}

export function resolveOnly(output, exec = execFileSync) {
  const dir = mkdtempSync(join(tmpdir(), 'custody-lock-'));
  try {
    client(dir, exec)('install', '--package-lock-only');
    const snapshot = snapshotOf(join(dir, 'package-lock.json'));
    const entries = closure(JSON.parse(snapshot));
    writeFileSync(output, snapshot, { flag: 'wx', mode: 0o400 });
    return { sha256: sha256(snapshot), entries };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.ok(process.argv.length === 4 && process.argv[2] === '--lock-only', 'expected --lock-only <new path>');
  console.log(JSON.stringify(resolveOnly(process.argv[3]), null, 2));
}

export function approved(path, pin) {
  assert.match(pin, /^[a-f0-9]{64}$/);
  const snapshot = snapshotOf(path);
  assert.equal(sha256(snapshot), pin, 'unapproved lock');
  return closure(JSON.parse(snapshot));
}

function request(url, signal) {
  return new Promise((resolve, reject) => {
    get(url, { signal, agent: false, rejectUnauthorized: true, maxHeaderSize: 16384 }, resolve).on('error', reject);
  });
}

export async function acquire(entries, fetchBytes = request, maxSize = 96 * 2 ** 20) {
  const targets = entries.filter(e => e.applicable);
  assert.ok(targets.length > 0 && targets.length <= 512);
  const archives = [];
  const deadline = AbortSignal.timeout(240000);
  const end = performance.now() + 240000;
  let total = 0;
  for (const entry of targets) {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(30000)]);
    const until = Math.min(end, performance.now() + 30000);
    signal.throwIfAborted();
    const url = new URL(entry.resolved);
    assert.equal(url.origin, 'https://registry.npmjs.org');
    assert.ok(!url.username && !url.password && !url.search && !url.hash);
    const response = await fetchBytes(url, signal);
    const chunks = [];
    let size = 0;
    try {
      assert.equal(response.statusCode, 200);
      for await (const chunk of response) {
        signal.throwIfAborted();
        total += chunk.length;
        size += chunk.length;
        assert.ok(size <= maxSize && total <= 256 * 2 ** 20 && chunks.length < 65536, 'archive limit');
        chunks.push(chunk);
      }
      assert.ok(response.complete && size > 0);
    } finally {
      response.destroy();
    }
    const data = Buffer.concat(chunks);
    assert.equal('sha512-' + createHash('sha512').update(data).digest('base64'), entry.integrity);
    signal.throwIfAborted();
    assert.ok(performance.now() < until, 'download deadline');
    archives.push(Buffer.from(JSON.stringify([entry.path, size, entry.integrity]) + '\n'), data);
  }
  const result = Buffer.concat(archives);
  assert.ok(performance.now() < end, 'acquisition deadline');
  return result;
}

export async function stage(extract, path, pin, fetchBytes) {
  const entries = approved(path, pin);
  const archives = await acquire(entries, fetchBytes);
  assert.equal(sha256(snapshotOf(path)), pin);
  const bundle = pack(extract(archives), entries);
  assert.equal(sha256(snapshotOf(path)), pin);
  bundle.record.lockSha256 = pin;
  return bundle;
}
