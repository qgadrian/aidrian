// Which Claude account a profile of Claude Code is signed in to, as a one-way key: the limits exchange files every
// Claude reading under it (subscription-cache.mjs), so a reader shows only the reading of its own account and never
// another's. The account is the `oauthAccount` of the profile's `.claude.json`, the record trustFile names; neither of
// its ids, nor the email beside them, is ever written or printed, only the key, which is a digest of the two.
//
// `.claude.json` may be a link, as a dotfile manager makes it: the link is resolved, and its target read without
// following another, and only when it is a regular file of this user's, of one link, and at most 8 MiB.

import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';

import { foreignFile, NO_FOLLOW, processUid } from '../fs.mjs';
import { trustFile } from './claude-code-trust.mjs';

const CAP = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// The domain of the digest, so the key answers for this use and no other.
const DOMAIN = 'aidrian-limits-account-v1\0';

const unread = (why) => ({ problem: `The signed-in Claude account cannot be read: ${why}` });

// The last answer of this process, with the stat of the file it came from: a cockpit polls every two minutes, and
// parses its half-megabyte `.claude.json` again only once the file changed.
let cached = null;

// Every field is a BigInt of a `{ bigint: true }` stat: a Number holds no 64-bit inode whole, and two files of one device
// could round to one, and the nanosecond time tells apart two writes in one millisecond.
const sameFile = (a, b) => a.path === b.path && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

// The key of a parsed `.claude.json`, or the problem with it.
function keyOf(record) {
  const account = record?.oauthAccount;
  if (account === null || typeof account !== 'object') return unread('.claude.json names no signed-in account');
  const { accountUuid, organizationUuid } = account;
  if (!UUID.test(accountUuid ?? '') || !UUID.test(organizationUuid ?? '')) return unread('.claude.json names no account and organization id');
  const digest = createHash('sha256').update(`${DOMAIN}${accountUuid.toLowerCase()}\0${organizationUuid.toLowerCase()}`).digest('hex');
  return { key: digest.slice(0, 16) };
}

// { key } for the account of the profile `env` names, or { problem } naming the read that failed. `home` stands in
// for the home folder as trustFile takes it; `parse` is the JSON parser, a seam for the test that counts its calls.
export function accountKey(env = process.env, { home, parse = JSON.parse } = {}) {
  let path;
  try {
    path = realpathSync(trustFile(env, home));
  } catch (error) {
    return unread(error.code === 'ENOENT' ? '.claude.json is missing' : '.claude.json cannot be resolved');
  }
  let fd;
  try {
    fd = openSync(path, NO_FOLLOW);
  } catch {
    return unread('.claude.json target cannot be opened');
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) return unread('.claude.json target is not a regular file');
    if (foreignFile({ uid: Number(stat.uid) }, processUid())) return unread('.claude.json target is another user\'s');
    if (stat.nlink !== 1n) return unread('.claude.json target has more than one link');
    if (stat.size > BigInt(CAP)) return unread('.claude.json target is over 8 MiB');
    const seen = { path, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs };
    if (cached && sameFile(cached.seen, seen)) return cached.answer;
    const bytes = Buffer.alloc(Number(stat.size));
    let read = 0;
    for (let n = 1; n > 0 && read < bytes.length; read += n) n = readSync(fd, bytes, read, bytes.length - read, read);
    let answer;
    try {
      answer = keyOf(parse(bytes.subarray(0, read).toString('utf8')));
    } catch {
      answer = unread('.claude.json is not JSON');
    }
    cached = { seen, answer };
    return answer;
  } catch {
    return unread('.claude.json target cannot be read');
  } finally {
    closeSync(fd);
  }
}

// The profile a publisher names by its config folder: null for the default profile, else the folder, which the caller
// has checked is an absolute path. As an environment accountKey reads, so the rule of which file that is stays one.
export const profileEnv = (folder) => (folder === null ? {} : { CLAUDE_CONFIG_DIR: folder });
