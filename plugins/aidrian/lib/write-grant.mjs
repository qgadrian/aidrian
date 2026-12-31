// A single-use grant for a host service write that only a gate makes, checked at the write itself, so the helper that
// makes the write refuses however it is invoked. The handoff gate issues one once a route's own checks passed, bound to
// one session and the write's operation key (handoff-continue.mjs granter): the compact route's compact of the gate's
// own session (compactInPlace), and the background route's create and first prompts of the session it starts
// (startGranter) and its interrupt of that session alone. The key, in the `message` field, is the compaction's raw
// message id for compact, `prompt:<message id>` for a prompt, and the literals `create` and `interrupt` for those two
// (hosts/opencode-grants.mjs grantKey). The service module's call takes it before it reads the service record
// (hosts/opencode-service.mjs serviceCall).
//
// The grant is a random token. Its file, owner-only in an owner-only folder (`<state root>/grants/`, grantFolder), is
// named by the token's SHA-256 and holds the session, the operation key and when it expires, never the token itself. The
// token and the folder travel only in the environment of the one process that makes the write (GRANT_ENV,
// GRANT_FOLDER_ENV), never as an argument a process listing shows, and nothing here prints the token. Taking a grant
// renames its file away first, so only one taker can win it, and deletes it whatever the answer, so a token works
// once, matching or not. What remains: a process of the same account that reads the environment of the writing process
// in its short window could use the token, and one that writes a grant file of its own can make the write too
// (docs/handoff.md, The gate makes the call).
//
// A leaf of Node's built-ins, so a host adapter can load it (test/host-coupling.test.mjs).

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The variables the writing process reads the token and the grants folder from.
export const GRANT_ENV = 'AIDRIAN_WRITE_GRANT';
export const GRANT_FOLDER_ENV = 'AIDRIAN_WRITE_GRANTS';
// How long a grant lives: the write's own process start and its call, which hosts/opencode.mjs bounds at 20 seconds.
export const GRANT_MS = 60_000;
const TOKEN = /^[0-9a-f]{64}$/u;
const CAP = 4096;
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// The grants folder under the state root `root` (lib/state-root.mjs stateRoot).
export const grantFolder = (root) => path.join(root, 'grants');

const nameOf = (token) => createHash('sha256').update(token).digest('hex');
const uid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
// Whether `stat` is this account's alone: no group or other bit, and this user's.
const own = (stat) => (stat.mode & 0o077) === 0 && (!Number.isInteger(uid()) || stat.uid === uid());

// Issues a grant in `folder` for the write `message` of `session`: the token, or null when its file cannot be written.
// Grants past their expiry go first. The file is written under a `.writing` name no sweep reads and renamed into place
// whole, so a concurrent issuer's sweep never finds it empty and deletes it. Never throws.
export function issueGrant({ session, message, folder, now = Date.now() }) {
  if (typeof session !== 'string' || typeof message !== 'string' || typeof folder !== 'string' || !path.isAbsolute(folder)) return null;
  let writing;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || !own(stat)) return null;
    sweep(folder, now);
    const token = randomBytes(32).toString('hex');
    writing = path.join(folder, `${nameOf(token)}.writing`);
    writeFileSync(writing, JSON.stringify({ session, message, expires: now + GRANT_MS }), { flag: 'wx', mode: 0o600 });
    renameSync(writing, path.join(folder, `${nameOf(token)}.json`));
    return token;
  } catch {
    if (writing) remove(writing);
    return null;
  }
}

// Removes `file`, if it can: a cleanup that fails leaves the caller's answer as it was.
function remove(file) {
  try {
    rmSync(file, { force: true });
  } catch {
    // The file stays, unread: a sweep reads only `.json` names.
  }
}

// Whether `token` is an unexpired, unused grant in `folder`, this account's alone, for the write `message` of
// `session`, which it then uses up. Never throws.
export function takeGrant(token, { session, message, folder, now = Date.now() }) {
  if (typeof token !== 'string' || !TOKEN.test(token) || typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  let taken;
  try {
    const stat = lstatSync(folder);
    if (!stat.isDirectory() || !own(stat)) return false;
    taken = path.join(folder, `${nameOf(token)}.${randomBytes(8).toString('hex')}.taken`);
    renameSync(path.join(folder, `${nameOf(token)}.json`), taken);
  } catch {
    return false;
  }
  try {
    const grant = readGrant(taken, { owned: true });
    return grant?.session === session && grant?.message === message && Number.isFinite(grant?.expires) && now < grant.expires;
  } finally {
    remove(taken);
  }
}

// The grant object in the regular file `file`, of one link, read without following a link or waiting on a FIFO, or
// null; with `owned`, only a file this account holds alone.
function readGrant(file, { owned = false } = {}) {
  let fd;
  try {
    fd = openSync(file, READ);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > CAP || (owned && !own(stat))) return null;
    const buffer = Buffer.alloc(stat.size);
    const value = JSON.parse(buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Deletes the grants in `folder` that expired or cannot be read. A file another taker holds is no grant file any more.
function sweep(folder, now) {
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(folder, name);
    if (!(now < readGrant(file)?.expires)) rmSync(file, { force: true });
  }
}
