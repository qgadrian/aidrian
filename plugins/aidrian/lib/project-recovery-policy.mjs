// Only an attended already-open descriptor supplies bytes; later reads use a driver-derived snapshot.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { stableReader } from './project-kept-budget.mjs';
import { RECOVERY_REQUEST } from './project-recovery-choice.mjs';

const hash = body => createHash('sha256').update(body).digest('hex');
const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const inode = stat => `${stat.dev}:${stat.ino}`;
const regular = stat => stat.isFile() && stat.nlink === 1n;
const inspect = (file, budget) => { budget.entry(); return lstatSync(file, { bigint: true }); };
const absent = (file, budget) => {
  try { inspect(file, budget); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; }
};

export function readRecoveryInput(fd, budget) {
  budget.entry();
  const before = fstatSync(fd, { bigint: true });
  if (!regular(before)) throw new Error('recovery policy stdin must be a regular single-link file');
  const size = Number(before.size);
  budget.file(size);
  budget.bytes(size + 1);
  const body = Buffer.alloc(size), probe = Buffer.alloc(1);
  let at = 0;
  while (at < size) {
    budget.time();
    const count = readSync(fd, body, at, Math.min(64 * 1024, size - at), at);
    if (!count) throw new Error('recovery policy input became short');
    at += count;
  }
  budget.time();
  if (readSync(fd, probe, 0, 1, size) !== 0) throw new Error('recovery policy input grew');
  budget.entry();
  const after = fstatSync(fd, { bigint: true });
  if (!regular(after) || identity(before) !== identity(after)) throw new Error('recovery policy input changed');
  if (body.includes(0)) throw new Error('recovery policy contains unsupported NUL');
  return body;
}

function policyPath(folder, requestId) {
  if (!RECOVERY_REQUEST.test(requestId)) throw new Error('invalid recovery policy request');
  return path.join(folder, 'recovery-policies', `${requestId}.patterns`);
}

// Caller holds the run lock and has proved no answer/start references this request's data.
export function storeRecoveryPolicy({ state, folder, requestId, body, budget }) {
  const final = policyPath(folder, requestId), dir = path.dirname(final);
  const ancestors = stableReader(state, budget);
  ancestors.pin(path.dirname(folder));
  const run = inspect(folder, budget);
  if (!run.isDirectory()) throw new Error('recovery run is not a plain directory');
  if (absent(dir, budget)) { budget.entry(); mkdirSync(dir, { mode: 0o700 }); }
  ancestors.whole();
  if (inode(run) !== inode(inspect(folder, budget))) throw new Error('recovery run changed');
  const pins = stableReader(state, budget);
  pins.pin(folder);
  const parent = inspect(dir, budget);
  if (!parent.isDirectory()) throw new Error('recovery policy folder is not plain');
  const verifyParent = () => {
    pins.whole();
    if (inode(parent) !== inode(inspect(dir, budget))) throw new Error('recovery policy folder changed');
  };
  if (!absent(final, budget)) {
    const orphan = inspect(final, budget);
    if (!regular(orphan)) throw new Error('unreferenced recovery snapshot is not a plain single-link file');
    verifyParent();
    budget.entry();
    unlinkSync(final);
  }
  const temp = path.join(dir, `.${requestId}-${randomUUID()}.tmp`);
  let fd;
  try {
    budget.entry();
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    verifyParent();
    budget.bytes(body.length);
    for (let at = 0; at < body.length;) {
      budget.time();
      const count = writeSync(fd, body, at, Math.min(64 * 1024, body.length - at));
      if (!count) throw new Error('recovery policy snapshot write made no progress');
      at += count;
    }
    budget.time();
    fsyncSync(fd);
    budget.entry();
    const held = fstatSync(fd, { bigint: true });
    if (!regular(held) || Number(held.size) !== body.length) throw new Error('recovery policy snapshot changed');
    closeSync(fd); fd = undefined;
    verifyParent();
    if (identity(inspect(temp, budget)) !== identity(held)) throw new Error('recovery policy snapshot changed');
    if (!absent(final, budget)) throw new Error('recovery policy snapshot collision');
    budget.entry();
    renameSync(temp, final);
    verifyParent();
    budget.bytes(body.length);
    const descriptor = { version: 1, bytes: body.length, sha256: hash(body) };
    const read = loadRecoveryPolicy({ state, folder, requestId, descriptor, budget });
    read.verify();
    return descriptor;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (!absent(temp, budget)) {
      verifyParent();
      if (!regular(inspect(temp, budget))) throw new Error('recovery policy staging cleanup refused');
      budget.entry(); unlinkSync(temp);
    }
  }
}

export function loadRecoveryPolicy({ state, folder, requestId, descriptor, budget }) {
  if (!descriptor || descriptor.version !== 1 || !Number.isSafeInteger(descriptor.bytes)
    || descriptor.bytes < 0 || !/^[0-9a-f]{64}$/u.test(descriptor.sha256 ?? '')) throw new Error('invalid recovery policy descriptor');
  budget.file(descriptor.bytes);
  const reader = stableReader(state, budget);
  const read = reader.read(policyPath(folder, requestId));
  budget.bytes(read.body.length);
  if (read.body.length !== descriptor.bytes || hash(read.body) !== descriptor.sha256 || read.body.includes(0)) throw new Error('recovery policy snapshot does not match the attended answer');
  return { body: read.body, verify: () => reader.verify() };
}
