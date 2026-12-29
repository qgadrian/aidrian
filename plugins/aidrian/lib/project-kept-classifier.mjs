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

const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const RECOVERY_PATH = Object.freeze({ bytes: 4096, depth: 128 });
const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const SETTINGS = ['core.attributesFile=/dev/null', 'core.excludesFile=/dev/null', 'core.autocrlf=false', 'gc.auto=0', 'maintenance.auto=false', 'protocol.allow=never'];
const digest = (body, format) => createHash(format).update(body).digest();
const framed = (type, body) => Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
class UnavailableIndex extends Error {}

function pathDepth(value) {
  let depth = 1;
  for (let at = 0; at < value.length; at += 1) {
    if ((typeof value === 'string' ? value.charCodeAt(at) : value[at]) === 47) depth += 1;
    if (depth > RECOVERY_PATH.depth) throw new Error('recovery path depth limit exceeded');
  }
  return depth;
}

function pathText(bytes, budget) {
  const string = typeof bytes === 'string';
  const size = string ? Buffer.byteLength(bytes) : bytes.length;
  if (size > RECOVERY_PATH.bytes) throw new Error('recovery path length limit exceeded');
  pathDepth(bytes);
  // Conservatively account bounded decoding, validation and component folding before allocating them.
  budget?.bytes(64 * size);
  const file = string ? bytes : decode.decode(bytes);
  if (!string && !Buffer.from(file).equals(bytes)) throw new Error('ambiguous recovery path encoding');
  return file;
}

export function recoveryPath(bytes, budget) {
  const file = pathText(bytes, budget);
  if (!file || file.includes('\\') || file.includes('\0') || file.startsWith('/') || /^[a-z]:/iu.test(file)
    || file.split('/').some((part) => !part || part === '.' || part === '..' || foldPath(part) === '.git')) throw new Error('unsafe recovery path');
  if (Buffer.from(file).toString() !== file) throw new Error('ambiguous recovery path encoding');
  return file;
}

function uniquePaths(budget) {
  const names = new Map();
  const kinds = new Map();
  return (file, directory = false) => {
    recoveryPath(file, budget);
    for (let end = file.indexOf('/'); ; end = file.indexOf('/', end + 1)) {
      const last = end === -1;
      const length = last ? file.length : end;
      // Prefix, NFC/NFD and case-fold intermediates are bounded before construction. Charge repeated
      // validation too, even when the map already holds this prefix; no separate representation budget.
      budget.bytes(64 * length);
      const prefix = file.slice(0, length);
      const key = foldPath(prefix.normalize('NFC'));
      if (names.has(key) && names.get(key) !== prefix) throw new Error('recovery path spelling collision');
      const kind = !last || directory ? 'directory' : 'file';
      if (kinds.has(key) && kinds.get(key) !== kind) throw new Error('recovery path kind collision');
      names.set(key, prefix);
      kinds.set(key, kind);
      if (last) break;
    }
  };
}

function joinedPath(prefix, name, budget) {
  if (Buffer.byteLength(prefix) + Buffer.byteLength(name) > RECOVERY_PATH.bytes) throw new Error('recovery path length limit exceeded');
  if (pathDepth(prefix) + pathDepth(name) - 1 > RECOVERY_PATH.depth) throw new Error('recovery path depth limit exceeded');
  return recoveryPath(`${prefix}${name}`, budget);
}

// Only v2/v3 framing and the ordinary cache-tree extension. No stat cache or index flag proves byte identity.
export function recoveryIndex(body, format, budget) {
  budget.file(body.length);
  const width = format === 'sha256' ? 32 : 20;
  const end = body.length - width;
  if (end < 12 || body.toString('ascii', 0, 4) !== 'DIRC' || ![2, 3].includes(body.readUInt32BE(4))
    || !digest(body.subarray(0, end), format).equals(body.subarray(end))) throw new UnavailableIndex('unsupported or malformed recovery index');
  const count = body.readUInt32BE(8);
  const entries = new Map();
  const spelling = uniquePaths(budget);
  let previous = null;
  let emptyName = false;
  let at = 12;
  for (let n = 0; n < count; n += 1) {
    budget.entry();
    const start = at;
    if (at + 42 + width > end) throw new UnavailableIndex('short recovery index');
    const mode = body.readUInt32BE(at + 24);
    const oid = body.subarray(at + 40, at + 40 + width).toString('hex');
    const flags = body.readUInt16BE(at + 40 + width);
    at += 42 + width;
    let extended = 0;
    if (flags & 0x4000) {
      if (body.readUInt32BE(4) !== 3 || at + 2 > end) throw new UnavailableIndex('unsupported extended index flags');
      extended = body.readUInt16BE(at);
      if (extended & ~0x6000) throw new UnavailableIndex('unsupported extended index flags');
      at += 2;
    }
    if (flags & 0x3000) throw new UnavailableIndex('unmerged recovery index');
    if (![0o100644, 0o100755, 0o120000, 0o160000].includes(mode)) throw new UnavailableIndex('unsupported recovery index mode');
    const zero = body.indexOf(0, at);
    if (zero < at || zero >= end) throw new UnavailableIndex('unterminated recovery index path');
    if ((flags & 0xfff) !== Math.min(zero - at, 0xfff)) throw new UnavailableIndex('recovery index path length mismatch');
    const name = body.subarray(at, zero);
    // Split replacements can omit names. Defer only empty-name interpretation; nonempty path validation
    // is unchanged. Later structural corruption can yield unavailable before the final empty-name refusal.
    if (name.length === 0) emptyName = true;
    else {
      const file = recoveryPath(name, budget);
      if (previous && Buffer.compare(previous, name) >= 0) throw new Error('unordered or duplicate recovery index path');
      previous = name;
      spelling(file);
      if (entries.has(file)) throw new Error('duplicate recovery index path');
      entries.set(file, { oid, mode, flags, extended });
    }
    at = start + Math.ceil((zero + 1 - start) / 8) * 8;
    if (at > end || body.subarray(zero, at).some((byte) => byte !== 0)) throw new UnavailableIndex('invalid recovery index padding');
  }
  const entriesEnd = at;
  let tree = false;
  // Recognition stops at unsupported extension ordering: IEOT before link can leave empty replacements
  // hard-blocked. Neither that limitation nor structural unavailability grants recover or publishes files.
  while (at < end) {
    budget.entry();
    if (at + 8 > end) throw new UnavailableIndex('truncated recovery index extension');
    const extension = body.toString('ascii', at, at + 4);
    const size = body.readUInt32BE(at + 4);
    at += 8;
    if (size > end - at) throw new UnavailableIndex('truncated recovery cache tree');
    if (extension === 'link') {
      if (size < width) throw new UnavailableIndex('short recovery split-index link');
      throw new UnavailableIndex('unsupported recovery split index');
    }
    if (tree || extension !== 'TREE') {
      if (emptyName) throw new Error('unsafe recovery path');
      throw new UnavailableIndex('unsupported recovery index extension');
    }
    validateCacheTree(body.subarray(at, at + size), width, budget);
    tree = true;
    at += size;
  }
  if (emptyName) throw new Error('unsafe recovery path');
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
    if (zero < at) throw new UnavailableIndex('invalid recovery cache tree name');
    const bytes = body.subarray(at, zero);
    if (parent.root && bytes.length !== 0) throw new UnavailableIndex('invalid recovery cache tree root');
    const name = parent.root ? '' : recoveryPath(bytes, budget);
    if (parent.root) {
      if (name !== '') throw new UnavailableIndex('invalid recovery cache tree root');
    } else {
      const key = foldPath(name.normalize('NFC'));
      if (name.includes('/') || parent.names.has(key)) throw new Error('invalid recovery cache tree child');
      parent.names.add(key);
    }
    const nl = body.indexOf(10, zero + 1);
    const header = nl < 0 ? null : /^(-1|0|[1-9][0-9]*) (0|[1-9][0-9]*)$/u.exec(body.toString('ascii', zero + 1, nl));
    if (!header) throw new UnavailableIndex('invalid recovery cache tree header');
    const children = Number(header[2]);
    if (!Number.isSafeInteger(children) || !Number.isSafeInteger(Number(header[1]))) throw new UnavailableIndex('invalid recovery cache tree count');
    at = nl + 1 + (header[1] === '-1' ? 0 : width);
    if (at > body.length) throw new UnavailableIndex('short recovery cache tree object');
    if (children) stack.push({ left: children, names: new Set(), root: false });
  }
  if (at !== body.length) throw new UnavailableIndex('trailing recovery cache tree data');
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

function isolatedGit(scratch, budget, policyFile) {
  const env = recoveryEnvironment(scratch);
  return (args, { gitDir, work, index, input } = {}) => {
    budget.time();
    if (input) budget.bytes(input.length);
    const cap = Math.min(RECOVERY_CAPS.file, Math.floor(budget.remaining() / 2));
    if (cap < 1) throw new Error('recovery byte budget exhausted');
    const settle = budget.reserve(cap * 2);
    const location = [...(gitDir ? [`--git-dir=${gitDir}`] : []), ...(work ? [`--work-tree=${work}`, '-c', 'core.bare=false'] : [])];
    const options = { env: { ...env, ...(index ? { GIT_INDEX_FILE: index } : {}) }, encoding: null, input, timeout: budget.time(), killSignal: 'SIGKILL', maxBuffer: cap };
    const settings = SETTINGS.map(each => policyFile && each === 'core.excludesFile=/dev/null' ? `core.excludesFile=${policyFile}` : each);
    const result = gateGit(['--no-pager', ...settings.flatMap((each) => ['-c', each]), ...location, ...args], scratch, options);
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
  const spelling = uniquePaths(budget);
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
      const name = recoveryPath(body.subarray(space + 1, zero), budget);
      if (name.includes('/') || local.has(name)) throw new Error('duplicate or invalid recovery tree component');
      local.add(name);
      const file = joinedPath(prefix, name, budget);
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
export function classifyKept({ candidate, scratch, baselineGit, guards, budget, policy }) {
  if (!candidate.trustedRoot || !path.isAbsolute(candidate.trustedRoot)) throw new Error('recovery has no trusted state root');
  const reader = stableReader(candidate.trustedRoot, budget);
  const oldGit = path.join(candidate.folder, 'git');
  const work = path.join(candidate.folder, 'work');
  reader.pin(work);
  reader.pin(oldGit);
  const head = sourceHead(reader, oldGit, candidate.branch, budget);
  const format = head.length === 64 ? 'sha256' : 'sha1';
  let index;
  try {
    index = recoveryIndex(reader.read(path.join(oldGit, 'index')).body, format, budget);
  } catch (error) {
    if (!(error instanceof UnavailableIndex)) throw error;
    // Eligibility is data unavailability, never a filesystem/resource failure or a partial verification.
    reader.verify();
    return { unavailableIndex: true, why: error.message };
  }
  const files = privateFiles(scratch, budget);
  for (const name of ['home', 'xdg', 'tmp', 'ignore', 'repository']) files.dir(path.join(scratch, name));
  const gitDir = path.join(scratch, 'repository');
  const policyFile = policy ? path.join(scratch, 'exclusions.patterns') : null;
  if (policy) {
    if (!Buffer.isBuffer(policy.body) || typeof policy.verify !== 'function') throw new Error('invalid recovery policy input');
    budget.file(policy.body.length);
    files.write(policyFile, policy.body);
  }
  const run = isolatedGit(scratch, budget, policyFile);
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
  return discover({ work, oldGit, reader, index: index.entries, members, files, run, gitDir, scratch, guards, budget, format, policy });
}

function discover({ work, oldGit, reader, index, members, files, run, gitDir, scratch, guards, budget, format, policy }) {
  const selected = [];
  const refused = [];
  const candidates = [];
  const spell = uniquePaths(budget);
  const tracked = new Set([...index.keys(), ...members.keys()]);
  const gitlinks = new Set([...index, ...members].filter(([, entry]) => entry.mode === 0o160000).map(([file]) => file));
  const trackedParents = new Set();
  for (const file of tracked) {
    spell(file, gitlinks.has(file));
    for (let at = file.indexOf('/'); at !== -1; at = file.indexOf('/', at + 1)) {
      budget.bytes(2 * at);
      trackedParents.add(file.slice(0, at));
    }
  }
  const ignore = path.join(scratch, 'ignore');
  const ignoredPaths = ignoreReader({ work, oldGit, reader, files, run, gitDir, ignore, spell, budget });
  const workflows = workflowPaths();
  const protectedFile = (file) => guards(file) || workflows.counts(file) || protectedPaths().some((each) => foldPath(`${file}/`).startsWith(foldPath(`${each}/`)));
  const queue = [{ dir: work, prefix: '' }];
  while (queue.length) {
    const { dir, prefix } = queue.pop();
    reader.pin(dir);
    const open = opendirSync(dir, { encoding: 'buffer' });
    try {
      reader.whole(dir);
      for (;;) {
        budget.time();
        const entry = open.readSync();
        if (!entry) break;
        budget.entry();
        const name = pathText(entry.name, budget);
        if (foldPath(name) === '.git') { refused.push({ path: `${prefix}${name}`, why: 'Git metadata' }); continue; }
        const file = joinedPath(prefix, name, budget);
        spell(file, gitlinks.has(file) || entry.isDirectory());
        if (protectedFile(file)) { refused.push({ path: file, why: 'protected path' }); continue; }
        if (gitlinks.has(file)) { refused.push({ path: file, why: 'tracked link or submodule' }); continue; }
        if (entry.isDirectory()) {
          // Only a positive repository-ignore answer and no tracked descendant permit skipping this tree.
          if (!trackedParents.has(file) && !tracked.has(file) && ignoredPaths([`${file}/`]).has(`${file}/`)) {
            refused.push({ path: file, why: 'untracked ignored directory' });
          } else queue.push({ dir: path.join(work, file), prefix: `${file}/` });
          continue;
        }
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
  const untracked = candidates.filter((each) => !each.tracked).map((each) => each.path);
  const ignored = ignoredPaths(untracked);
  for (const candidate of candidates) {
    if (ignored.has(candidate.path)) refused.push({ path: candidate.path, why: 'untracked ignored file' });
    else selected.push(candidate);
  }
  const verify = () => { reader.verify(); policy?.verify(); };
  if (!policy && selected.some(file => !tracked.has(file.path))) {
    verify();
    return { needsPolicy: true };
  }
  return { selected, refused, verify };
}

// Snapshot only repository ignore inputs needed by a query. An excluded directory needs its ancestors'
// patterns, not its own contents. No negative answer establishes anything about external/global excludes.
function ignoreReader({ work, oldGit, reader, files, run, gitDir, ignore, spell, budget }) {
  const loaded = new Set();
  let excluded = false;
  return (paths) => {
    const ignored = new Set();
    if (!paths.length) return ignored;
    for (const name of paths) {
      const file = name.endsWith('/') ? name.slice(0, -1) : name;
      for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
        const input = dir === '.' ? '.gitignore' : joinedPath(`${dir}/`, '.gitignore', budget);
        if (!loaded.has(input)) {
          spell(input);
          const read = reader.read(path.join(work, input), { optional: true });
          if (read) files.write(path.join(ignore, input), read.body);
          loaded.add(input);
        }
        if (dir === '.') break;
      }
    }
    if (!excluded) {
      const read = reader.read(path.join(oldGit, 'info', 'exclude'), { optional: true });
      if (read) files.write(path.join(gitDir, 'info', 'exclude'), read.body);
      excluded = true;
    }
    // check-ignore interprets leading colons even on stdin. Query literal relative spellings,
    // retaining an exact echo map for directories as well as files; canonical names never change.
    budget.bytes(paths.reduce((size, file) => size + Buffer.byteLength(file) + 2, 0));
    const queries = new Map(paths.map(file => [`./${file}`, file]));
    budget.bytes(paths.reduce((size, file) => size + Buffer.byteLength(file) + 3, 0));
    const input = Buffer.from(`${[...queries.keys()].join('\0')}\0`);
    const answer = run(['check-ignore', '--no-index', '-z', '--stdin'], { gitDir, work: ignore, input });
    if (answer.stdout.length && answer.stdout.at(-1) !== 0) throw new Error('incomplete recovery ignore output');
    let at = 0;
    while (at < answer.stdout.length) {
      const end = answer.stdout.indexOf(0, at);
      const bytes = answer.stdout.subarray(at, end);
      if (bytes[0] !== 46 || bytes[1] !== 47) throw new Error('invalid recovery ignore output');
      const directory = bytes.at(-1) === 47;
      const file = recoveryPath(directory ? bytes.subarray(2, -1) : bytes.subarray(2), budget) + (directory ? '/' : '');
      if (queries.get(`./${file}`) !== file || ignored.has(file)) throw new Error('invalid recovery ignore output');
      ignored.add(file);
      at = end + 1;
    }
    if ((answer.status === 1) !== (ignored.size === 0)) throw new Error('inconsistent recovery ignore answer');
    return ignored;
  };
}
