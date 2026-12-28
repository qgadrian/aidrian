// Kept checkouts are hostile data, never a Git cwd. Only a private repository parses validated snapshots.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, opendirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';

import { gateGit, isRefName } from './git.mjs';
import { protectedPaths } from './hosts/index.mjs';
import { workflowPaths } from './issue-push-checkout.mjs';
import { foldPath } from './project.mjs';
import { RECOVERY_CAPS, stableReader } from './project-kept-budget.mjs';

const decode = new TextDecoder('utf-8', { fatal: true });
const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const SETTINGS = ['core.attributesFile=/dev/null', 'core.excludesFile=/dev/null', 'core.autocrlf=false', 'gc.auto=0', 'maintenance.auto=false', 'protocol.allow=never'];
const digest = (body, format) => createHash(format).update(body).digest();
const framed = (type, body) => Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);

export function recoveryPath(bytes) {
  const file = typeof bytes === 'string' ? bytes : decode.decode(bytes);
  if (!file || file.includes('\\') || file.includes('\0') || file.startsWith('/') || /^[a-z]:/iu.test(file)
    || file.split('/').some((part) => !part || part === '.' || part === '..' || foldPath(part) === '.git')) throw new Error('unsafe recovery path');
  if (Buffer.from(file).toString() !== file) throw new Error('ambiguous recovery path encoding');
  return file;
}

function uniquePaths() {
  const names = new Map();
  const kinds = new Map();
  return (file, directory = false) => {
    const parts = file.split('/');
    for (let n = 1; n <= parts.length; n += 1) {
      const prefix = parts.slice(0, n).join('/');
      const key = foldPath(prefix.normalize('NFC'));
      if (names.has(key) && names.get(key) !== prefix) throw new Error('recovery path spelling collision');
      const kind = n < parts.length || directory ? 'directory' : 'file';
      if (kinds.has(key) && kinds.get(key) !== kind) throw new Error('recovery path kind collision');
      names.set(key, prefix);
      kinds.set(key, kind);
    }
  };
}

// Only v2/v3 framing and the ordinary cache-tree extension. No stat cache or index flag proves byte identity.
export function recoveryIndex(body, format, budget) {
  budget.file(body.length);
  const width = format === 'sha256' ? 32 : 20;
  const end = body.length - width;
  if (end < 12 || body.toString('ascii', 0, 4) !== 'DIRC' || ![2, 3].includes(body.readUInt32BE(4))
    || !digest(body.subarray(0, end), format).equals(body.subarray(end))) throw new Error('unsupported or malformed recovery index');
  const count = body.readUInt32BE(8);
  const entries = new Map();
  const spelling = uniquePaths();
  let previous = null;
  let at = 12;
  for (let n = 0; n < count; n += 1) {
    budget.entry();
    const start = at;
    if (at + 42 + width > end) throw new Error('short recovery index');
    const mode = body.readUInt32BE(at + 24);
    const oid = body.subarray(at + 40, at + 40 + width).toString('hex');
    const flags = body.readUInt16BE(at + 40 + width);
    at += 42 + width;
    let extended = 0;
    if (flags & 0x4000) {
      if (body.readUInt32BE(4) !== 3 || at + 2 > end) throw new Error('unsupported extended index flags');
      extended = body.readUInt16BE(at);
      if (extended & ~0x6000) throw new Error('unsupported extended index flags');
      at += 2;
    }
    if (flags & 0x3000) throw new Error('unmerged recovery index');
    if (![0o100644, 0o100755, 0o120000, 0o160000].includes(mode)) throw new Error('unsupported recovery index mode');
    const zero = body.indexOf(0, at);
    if (zero < at || zero >= end) throw new Error('unterminated recovery index path');
    if ((flags & 0xfff) !== Math.min(zero - at, 0xfff)) throw new Error('recovery index path length mismatch');
    const file = recoveryPath(body.subarray(at, zero));
    const name = body.subarray(at, zero);
    if (previous && Buffer.compare(previous, name) >= 0) throw new Error('unordered or duplicate recovery index path');
    previous = name;
    spelling(file);
    if (entries.has(file)) throw new Error('duplicate recovery index path');
    entries.set(file, { oid, mode, flags, extended });
    at = start + Math.ceil((zero + 1 - start) / 8) * 8;
    if (at > end || body.subarray(zero, at).some((byte) => byte !== 0)) throw new Error('invalid recovery index padding');
  }
  const entriesEnd = at;
  let tree = false;
  while (at < end) {
    budget.entry();
    if (at + 8 > end || tree || body.toString('ascii', at, at + 4) !== 'TREE') throw new Error('unsupported recovery index extension');
    const size = body.readUInt32BE(at + 4);
    at += 8;
    if (size > end - at) throw new Error('truncated recovery cache tree');
    validateCacheTree(body.subarray(at, at + size), width, budget);
    tree = true;
    at += size;
  }
  const prefix = body.subarray(0, entriesEnd);
  budget.bytes(prefix.length + width);
  return { entries, snapshot: Buffer.concat([prefix, digest(prefix, format)]) };
}

function validateCacheTree(body, width, budget) {
  let at = 0;
  const stack = [{ left: 1, names: new Set(), root: true }];
  while (stack.length) {
    const parent = stack.at(-1);
    if (parent.left === 0) { stack.pop(); continue; }
    parent.left -= 1;
    budget.entry();
    const zero = body.indexOf(0, at);
    if (zero < at) throw new Error('invalid recovery cache tree name');
    const name = decode.decode(body.subarray(at, zero));
    if (parent.root) {
      if (name !== '') throw new Error('invalid recovery cache tree root');
    } else {
      recoveryPath(name);
      const key = foldPath(name.normalize('NFC'));
      if (name.includes('/') || parent.names.has(key)) throw new Error('invalid recovery cache tree child');
      parent.names.add(key);
    }
    const nl = body.indexOf(10, zero + 1);
    const header = nl < 0 ? null : /^(-1|0|[1-9][0-9]*) (0|[1-9][0-9]*)$/u.exec(body.toString('ascii', zero + 1, nl));
    if (!header) throw new Error('invalid recovery cache tree header');
    const children = Number(header[2]);
    if (!Number.isSafeInteger(children) || !Number.isSafeInteger(Number(header[1]))) throw new Error('invalid recovery cache tree count');
    at = nl + 1 + (header[1] === '-1' ? 0 : width);
    if (at > body.length) throw new Error('short recovery cache tree object');
    if (children) stack.push({ left: children, names: new Set(), root: false });
  }
  if (at !== body.length) throw new Error('trailing recovery cache tree data');
}

export function recoveryEnvironment(scratch) {
  return {
    PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: path.join(scratch, 'home'), XDG_CONFIG_HOME: path.join(scratch, 'xdg'),
    TMPDIR: path.join(scratch, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '',
  };
}

function privateFiles(scratch, budget) {
  const made = new Set([scratch]);
  return {
    adopt(dir) { made.add(dir); },
    dir(dir) {
      if (made.has(dir)) return;
      this.dir(path.dirname(dir));
      budget.entry();
      mkdirSync(dir, { mode: 0o700 });
      made.add(dir);
    },
    write(file, body) {
      this.dir(path.dirname(file));
      budget.entry();
      budget.file(body.length);
      budget.bytes(body.length);
      writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
    },
  };
}

function initialize(gitDir, format, run, files, budget) {
  // Empty-template init has only these persistent outputs. Keep a conservative allowance for
  // repeated config.lock rewrites, HEAD.lock and filesystem probes, not just the final files.
  // Derivation and upstream sources: docs/hooks.md#recovery-initialization-budget.
  // This allowance is never refunded; inspecting the final tree cannot measure transient writes.
  const dirs = ['objects', 'objects/info', 'objects/pack', 'refs', 'refs/heads', 'refs/tags'];
  const names = ['HEAD', 'config'];
  for (let n = 0; n < 128; n += 1) budget.entry();
  budget.bytes(64 * 1024);
  const result = run(['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, gitDir]);
  if (result.status !== 0) throw new Error('isolated recovery initialization failed');
  for (const name of dirs) {
    const dir = path.join(gitDir, name);
    if (!lstatSync(dir).isDirectory()) throw new Error('unexpected recovery initialization directory');
    files.adopt(dir);
  }
  for (const name of names) {
    const file = path.join(gitDir, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) throw new Error('unexpected recovery initialization file');
    budget.file(stat.size);
  }
  // Validate generated outputs before any hostile snapshot enters this store.
  const allowed = new Set([...dirs, ...names]);
  const queue = [''];
  while (queue.length) {
    const prefix = queue.pop();
    const dir = opendirSync(path.join(gitDir, prefix));
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        budget.entry();
        const name = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (!allowed.delete(name)) throw new Error('unexpected recovery initialization output');
        if (entry.isDirectory()) queue.push(name);
        else {
          const file = path.join(gitDir, name);
          const size = lstatSync(file).size;
          budget.bytes(size);
          if (readFileSync(file).length !== size) throw new Error('changed recovery initialization output');
        }
      }
    } finally {
      dir.closeSync();
    }
  }
  if (allowed.size) throw new Error('incomplete recovery initialization output');
}

function isolatedGit(scratch, budget) {
  const env = recoveryEnvironment(scratch);
  return (args, { gitDir, work, index, input } = {}) => {
    budget.time();
    if (input) budget.bytes(input.length);
    const cap = Math.min(RECOVERY_CAPS.file, Math.floor(budget.remaining() / 2));
    if (cap < 1) throw new Error('recovery byte budget exhausted');
    const settle = budget.reserve(cap * 2);
    const location = [...(gitDir ? [`--git-dir=${gitDir}`] : []), ...(work ? [`--work-tree=${work}`, '-c', 'core.bare=false'] : [])];
    const options = { env: { ...env, ...(index ? { GIT_INDEX_FILE: index } : {}) }, encoding: null, input, timeout: budget.time(), killSignal: 'SIGKILL', maxBuffer: cap };
    const result = gateGit(['--no-pager', ...SETTINGS.flatMap((each) => ['-c', each]), ...location, ...args], scratch, options);
    const stdout = result.stdout ?? Buffer.alloc(0);
    const stderr = result.stderr ?? Buffer.alloc(0);
    settle(stdout.length + stderr.length);
    budget.time();
    if (result.error || result.signal || ![0, 1].includes(result.status)) throw new Error('isolated recovery Git refused or exceeded its budget');
    return { ...result, stdout, stderr };
  };
}

function sourceHead(reader, git, branch, budget) {
  if (!isRefName(branch)) throw new Error('invalid recovery branch ref');
  const ref = `refs/heads/${recoveryPath(branch)}`;
  if (ref.includes('..') || /[\s~^:?*[\]@\\]/u.test(ref) || ref.endsWith('.lock')) throw new Error('invalid recovery branch ref');
  const head = decode.decode(reader.read(path.join(git, 'HEAD')).body).trim();
  if (head !== `ref: ${ref}` && !ID.test(head)) throw new Error('invalid recovery HEAD');
  let value = reader.read(path.join(git, ref), { optional: true });
  let oid = value ? decode.decode(value.body).trim() : null;
  if (!value) {
    const packed = reader.read(path.join(git, 'packed-refs'));
    let matches = 0;
    for (let at = 0; at < packed.body.length;) {
      budget.entry();
      const end = packed.body.indexOf(10, at);
      if (end < 0) throw new Error('incomplete recovery packed ref');
      const row = decode.decode(packed.body.subarray(at, end));
      at = end + 1;
      if (!row.endsWith(` ${ref}`)) continue;
      matches += 1;
      oid = row.slice(0, row.indexOf(' '));
    }
    if (matches !== 1) throw new Error('unavailable or ambiguous recovery branch');
  }
  if (!ID.test(oid) || (ID.test(head) && head !== oid)) throw new Error('recovery HEAD and branch disagree');
  return oid;
}

function objectReader({ reader, oldGit, baselineGit, gitDir, run, files, budget, format }) {
  const imported = new Map();
  const query = (oid, dir, wanted) => {
    const type = run(['cat-file', '-t', oid], { gitDir: dir });
    const size = run(['cat-file', '-s', oid], { gitDir: dir });
    if (type.status || size.status || type.stdout.toString() !== `${wanted}\n` || !/^(?:0|[1-9][0-9]*)\n$/u.test(size.stdout.toString())) throw new Error('unavailable recovery object');
    const length = Number(size.stdout.toString().trim());
    budget.file(length);
    const body = run(['cat-file', wanted, oid], { gitDir: dir });
    if (body.status || body.stdout.length !== length) throw new Error('short recovery object');
    return body.stdout;
  };
  return (oid, wanted) => {
    if (!ID.test(oid) || oid.length !== (format === 'sha256' ? 64 : 40)) throw new Error('invalid recovery object ID');
    if (imported.has(oid)) {
      const prior = imported.get(oid);
      if (prior.type !== wanted) throw new Error('recovery object type mismatch');
      return prior.body;
    }
    const loose = reader.read(path.join(oldGit, 'objects', oid.slice(0, 2), oid.slice(2)), { optional: true });
    let body;
    if (loose) {
      const cap = Math.min(RECOVERY_CAPS.file, budget.remaining());
      const settle = budget.reserve(cap);
      const inflated = inflateSync(loose.body, { maxOutputLength: cap, info: true });
      const expanded = inflated.buffer;
      settle(expanded.length);
      if (inflated.engine.bytesWritten !== loose.body.length) throw new Error('trailing recovery compressed object data');
      const zero = expanded.indexOf(0);
      if (zero < 0 || !digest(expanded, format).equals(Buffer.from(oid, 'hex'))) throw new Error('invalid recovery loose object identity');
      body = expanded.subarray(zero + 1);
      if (expanded.toString('ascii', 0, zero) !== `${wanted} ${body.length}`) throw new Error('invalid recovery loose object framing');
    } else {
      body = query(oid, baselineGit, wanted);
      budget.bytes(Buffer.byteLength(`${wanted} ${body.length}\0`) + body.length);
      if (digest(framed(wanted, body), format).toString('hex') !== oid) throw new Error('baseline recovery object identity mismatch');
    }
    budget.file(body.length);
    const frameSize = Buffer.byteLength(`${wanted} ${body.length}\0`) + body.length;
    budget.file(frameSize);
    budget.bytes(frameSize);
    const cap = Math.min(RECOVERY_CAPS.file, budget.remaining());
    const settle = budget.reserve(cap);
    const compressed = deflateSync(framed(wanted, body), { maxOutputLength: cap });
    settle(compressed.length);
    files.write(path.join(gitDir, 'objects', oid.slice(0, 2), oid.slice(2)), compressed);
    const checked = query(oid, gitDir, wanted);
    if (!checked.equals(body)) throw new Error('isolated recovery object mismatch');
    imported.set(oid, { body, type: wanted });
    return body;
  };
}

function headMembers(head, object, format, budget) {
  const commit = object(head, 'commit');
  const first = commit.subarray(0, commit.indexOf(10)).toString();
  const tree = /^tree ([0-9a-f]+)$/u.exec(first)?.[1];
  if (!tree) throw new Error('invalid recovery commit tree');
  const width = format === 'sha256' ? 32 : 20;
  const members = new Map();
  const spelling = uniquePaths();
  const queue = [{ oid: tree, prefix: '' }];
  while (queue.length) {
    const { oid, prefix } = queue.pop();
    const body = object(oid, 'tree');
    let at = 0;
    const local = new Set();
    while (at < body.length) {
      budget.entry();
      const space = body.indexOf(32, at);
      const zero = body.indexOf(0, space + 1);
      if (space < at || zero < space || zero + 1 + width > body.length) throw new Error('malformed recovery tree');
      const modeText = body.toString('ascii', at, space);
      if (!['40000', '100644', '100755', '120000', '160000'].includes(modeText)) throw new Error('unsupported recovery tree mode');
      const name = recoveryPath(body.subarray(space + 1, zero));
      if (name.includes('/') || local.has(name)) throw new Error('duplicate or invalid recovery tree component');
      local.add(name);
      const file = `${prefix}${name}`;
      spelling(file, modeText === '40000');
      const child = body.subarray(zero + 1, zero + 1 + width).toString('hex');
      at = zero + 1 + width;
      if (modeText === '40000') queue.push({ oid: child, prefix: `${file}/` });
      else members.set(file, { mode: Number.parseInt(modeText, 8), oid: child });
    }
  }
  return members;
}

// Each query is against a private, driver-generated store; old config, attributes, packs and alternates never enter it.
export function classifyKept({ candidate, scratch, baselineGit, guards, budget }) {
  if (!candidate.trustedRoot || !path.isAbsolute(candidate.trustedRoot)) throw new Error('recovery has no trusted state root');
  const reader = stableReader(candidate.trustedRoot, budget);
  const oldGit = path.join(candidate.folder, 'git');
  const work = path.join(candidate.folder, 'work');
  reader.pin(work);
  reader.pin(oldGit);
  const head = sourceHead(reader, oldGit, candidate.branch, budget);
  const format = head.length === 64 ? 'sha256' : 'sha1';
  const index = recoveryIndex(reader.read(path.join(oldGit, 'index')).body, format, budget);
  const files = privateFiles(scratch, budget);
  for (const name of ['home', 'xdg', 'tmp', 'ignore', 'repository']) files.dir(path.join(scratch, name));
  const gitDir = path.join(scratch, 'repository');
  const run = isolatedGit(scratch, budget);
  initialize(gitDir, format, run, files, budget);
  rmSync(path.join(gitDir, 'HEAD'));
  budget.bytes(Buffer.byteLength(head) + 1);
  files.write(path.join(gitDir, 'HEAD'), Buffer.from(`${head}\n`));
  const snapshot = path.join(gitDir, 'index');
  files.write(snapshot, index.snapshot);
  const listed = run(['ls-files', '--stage', '-z'], { gitDir, index: snapshot });
  const expectedSize = [...index.entries].reduce((size, [file, entry]) => size + Buffer.byteLength(file) + entry.mode.toString(8).length + entry.oid.length + 5, 0);
  budget.file(expectedSize);
  budget.bytes(expectedSize * 2);
  const expected = [...index.entries].map(([file, entry]) => `${entry.mode.toString(8)} ${entry.oid} 0\t${file}\0`).join('');
  if (listed.status || !listed.stdout.equals(Buffer.from(expected))) throw new Error('incomplete isolated recovery index output');
  const object = objectReader({ reader, oldGit, baselineGit, gitDir, run, files, budget, format });
  const members = headMembers(head, object, format, budget);
  return discover({ work, oldGit, reader, index: index.entries, members, files, run, gitDir, scratch, guards, budget, format });
}

function discover({ work, oldGit, reader, index, members, files, run, gitDir, scratch, guards, budget, format }) {
  const selected = [];
  const refused = [];
  const candidates = [];
  const spell = uniquePaths();
  for (const file of new Set([...index.keys(), ...members.keys()])) spell(file);
  const ignore = path.join(scratch, 'ignore');
  const workflows = workflowPaths();
  const protectedFile = (file) => guards(file) || workflows.counts(file) || protectedPaths().some((each) => foldPath(`${file}/`).startsWith(foldPath(`${each}/`)));
  const queue = [{ dir: work, prefix: '' }];
  while (queue.length) {
    const { dir, prefix } = queue.pop();
    reader.pin(dir);
    const open = opendirSync(dir, { encoding: 'buffer' });
    try {
      reader.whole();
      for (;;) {
        budget.time();
        const entry = open.readSync();
        if (!entry) break;
        budget.entry();
        const name = decode.decode(entry.name);
        const file = `${prefix}${name}`;
        if (foldPath(name) === '.git') { refused.push({ path: file, why: 'Git metadata' }); continue; }
        recoveryPath(file);
        spell(file, entry.isDirectory());
        if (protectedFile(file)) { refused.push({ path: file, why: 'protected path' }); continue; }
        if (entry.isDirectory()) { queue.push({ dir: path.join(work, file), prefix: `${file}/` }); continue; }
        if (!entry.isFile()) { refused.push({ path: file, why: 'not a regular file' }); continue; }
        let captured;
        try {
          captured = reader.read(path.join(work, file));
        } catch (error) {
          if (/budget|deadline|changed/u.test(error.message)) throw error;
          refused.push({ path: file, why: 'unavailable, linked or oversized file' });
          continue;
        }
        const prior = members.get(file);
        const staged = index.get(file);
        if ([prior, staged].some((each) => each && ![0o100644, 0o100755].includes(each.mode))) { refused.push({ path: file, why: 'tracked link or submodule' }); continue; }
        const mode = captured.mode & 0o111 ? 0o100755 : 0o100644;
        const header = Buffer.from(`blob ${captured.body.length}\0`);
        budget.bytes(header.length);
        const oid = createHash(format).update(header).update(captured.body).digest('hex');
        if (prior?.oid === oid && prior.mode === mode) continue;
        candidates.push({ path: file, body: captured.body, mode, tracked: Boolean(prior || staged) });
      }
    } finally {
      open.closeSync();
    }
  }
  // Only ignore files needed for untracked candidates are read, never attributes or config.
  const needed = new Set();
  for (const candidate of candidates.filter((each) => !each.tracked)) {
    for (let dir = path.posix.dirname(candidate.path); ; dir = path.posix.dirname(dir)) {
      needed.add(dir === '.' ? '.gitignore' : `${dir}/.gitignore`);
      if (dir === '.') break;
    }
  }
  for (const file of needed) {
    spell(file);
    const read = reader.read(path.join(work, file), { optional: true });
    if (read) files.write(path.join(ignore, file), read.body);
  }
  const exclude = reader.read(path.join(oldGit, 'info', 'exclude'), { optional: true });
  if (exclude) files.write(path.join(gitDir, 'info', 'exclude'), exclude.body);
  const untracked = candidates.filter((each) => !each.tracked).map((each) => each.path);
  const ignored = new Set();
  if (untracked.length) {
    budget.bytes(untracked.reduce((size, file) => size + Buffer.byteLength(file) + 1, 0));
    const input = Buffer.from(`${untracked.join('\0')}\0`);
    const answer = run(['check-ignore', '--no-index', '-z', '--stdin'], { gitDir, work: ignore, input });
    const text = decode.decode(answer.stdout);
    if (text && !text.endsWith('\0')) throw new Error('incomplete recovery ignore output');
    for (const file of text.split('\0').filter(Boolean)) {
      if (!untracked.includes(file) || ignored.has(file)) throw new Error('invalid recovery ignore output');
      ignored.add(file);
    }
    if ((answer.status === 1) !== (ignored.size === 0)) throw new Error('inconsistent recovery ignore answer');
  }
  for (const candidate of candidates) {
    if (ignored.has(candidate.path)) refused.push({ path: candidate.path, why: 'untracked ignored file' });
    else selected.push(candidate);
  }
  return { selected, refused, verify: () => reader.verify() };
}
