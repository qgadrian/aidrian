// File and JSON helpers for every module that reads the project: config.mjs, project.mjs, knowledge.mjs, and the
// commands. Paths are relative to `root` where a function takes one. No dependencies: this file runs from the installed
// plugin, which has no node_modules.

import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';

// The largest JSON file readJson reads.
const JSON_CAP = 16 * 1024 * 1024;

// A session id as every host spells one, and the part of a store's file name built from it: lib/handoff-markers.mjs
// re-exports `SESSION_ID`, which is where most of the plugin asks for it.
export const SESSION_PART = String.raw`[\w-]{1,128}`;
export const SESSION_ID = new RegExp(`^${SESSION_PART}$`, 'u');

// No read follows a symlink, and none waits on a FIFO or a device that has no writer.
export const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// Whether a stat names a file of another user than `uid`; never where the system has no user ids.
export const foreignFile = (stat, uid) => Number.isInteger(uid) && stat.uid !== uid;

// The text of `file` and its stat, { text, stat }, or null when it is missing, a symlink, no regular file, owned by
// another user than `uid`, or larger than `cap` bytes. It is opened no-follow and non-blocking, so no read follows a
// symlink or waits on a FIFO, and at most the size fstat gave is read, so a file that grows meanwhile stays under the cap.
// It is how every store of the plugin's own records reads one of its files.
export function readOwnFile(file, { cap, uid = processUid() }) {
  let fd;
  try {
    if (!lstatSync(file).isFile()) return null;
    fd = openSync(file, NO_FOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || foreignFile(stat, uid) || stat.size > cap) return null;
    const bytes = Buffer.alloc(stat.size);
    let read = 0;
    for (let n = 1; n > 0 && read < bytes.length; read += n) n = readSync(fd, bytes, read, bytes.length - read, read);
    return { text: bytes.subarray(0, read).toString('utf8'), stat };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The parsed JSON object at `rel`, or null with the reason added to `errors`. `scope` names `root` in that reason. The
// file is read from one open that never waits, as on a FIFO, checked as a regular file through that open (readOnce): a
// session may swap the file between a check by path and a read by path.
export function readJson(root, rel, errors, scope = 'the project') {
  const file = path.join(root, rel);
  if (linksOutside(root, rel)) {
    errors.push(isFile(file) ? `${rel}: links outside ${scope}` : `${rel}: not found`);
    return null;
  }
  const read = readOnce(file, JSON_CAP);
  if (read.text === undefined) {
    errors.push(read.missing ? `${rel}: not found` : `${rel}: ${read.problem}`);
    return null;
  }
  try {
    const value = JSON.parse(read.text);
    if (isObject(value)) return value;
    errors.push(`${rel}: must be a JSON object`);
  } catch (error) {
    errors.push(`${rel}: invalid JSON (${error.message})`);
  }
  return null;
}

// The text of `file`, following a link as a plain read does, from one open that never waits, checked as a regular file
// of at most `cap` bytes through that open: { text, bytes }, { missing: true } when nothing, or no regular file, is there, or
// { problem }. Every hook read of a file under a folder a session may write goes through it or readSmallJson.
export function readOnce(file, cap = JSON_CAP) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? { missing: true } : { problem: `cannot be read (${error.code ?? 'no code'})` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { missing: true };
    if (stat.size > cap) return { problem: `is larger than ${cap} bytes` };
    // A file that reports no size, as one of /proc, is read to its end, up to the cap.
    const buffer = Buffer.alloc(stat.size > 0 ? stat.size : Math.min(cap, 64 * 1024));
    let read = 0;
    while (read < buffer.length) {
      const got = readSync(fd, buffer, read, buffer.length - read, null);
      if (got === 0) break;
      read += got;
    }
    const bytes = buffer.subarray(0, read);
    return { text: bytes.toString('utf8'), bytes };
  } catch (error) {
    return { problem: `cannot be read (${error.code ?? 'no code'})` };
  } finally {
    closeSync(fd);
  }
}

// True when `rel`, with symlinks resolved, lies outside the folder `within` (both relative to `root`; `within` is the
// project when empty). A path that does not exist yet is judged where a write would create it: below its nearest
// existing folder, with that folder's symlinks resolved. A broken symlink on the way counts as outside.
export function linksOutside(root, rel, within = '') {
  const real = resolvedPath(path.join(root, rel));
  const realWithin = resolvedPath(path.join(root, within));
  return real === null || realWithin === null || !isWithin(realWithin, real);
}

// A path as a disk that folds case compares it: in lower case on macOS and Windows, as it is elsewhere. A real path keeps
// the letter case it was spelled in, so two spellings of one file compare equal only folded.
const FOLDS = process.platform === 'darwin' || process.platform === 'win32';
export const foldCase = (file) => (FOLDS ? file.toLowerCase() : file);

// A path as a disk that ignores case and Unicode form names it, such as macOS's: two spellings with one fold may be one
// file there, as `ſkills`, `SKILLS`, and `skills` are, or `ﬁle` and `file`. It may fold two a disk keeps apart, so a guard
// that refuses equal folds only holds more; a check that lets equal paths through never compares folds. Lower case
// first, so two paths equal in lower case have one fold, the capital sharp s among them, whose upper case is itself.
export const foldPath = (file) => file.normalize('NFD').toLowerCase().toUpperCase().toLowerCase();

// Whether `file` is the folder `dir` or lies below it, by the paths as given: neither is resolved through symlinks.
// A path as a message shows it: one under this account's home folder written `~/…`, and any other unchanged. A refusal
// that names a file tells the session to report it onward, so the sentence should carry the file without carrying the
// account's name; `~/…` still names exactly one file, and every reader of it expands the prefix the same way. The home
// folder itself is `~`. It is display only: nothing reads a path back from a message.
export function shownPath(file) {
  if (typeof file !== 'string' || file === '') return file;
  const home = homedir();
  if (!home || home === path.parse(home).root) return file;
  return file === home || isWithin(home, file) ? path.join('~', path.relative(home, file)) : file;
}

// Whether `file` is the folder `dir` or lies below it, by the paths as given: neither is resolved through symlinks.
export function isWithin(dir, file) {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// Whether two paths name the same folder: the very same spelling, or two spellings the filesystem answers for with one
// existing folder (realDir). Where the spellings differ at all each is resolved as written, and the folders they land
// on are compared, so a spelling that reaches another folder, one no folder answers for, and one the filesystem cannot
// traverse each name another place. The disk is asked only where the spellings differ, so the common case stays a
// string comparison. Either value that is no string is no path and names nothing.
// Neither comparison folds case: this is a check that lets paths through, and foldCase takes the operating system for
// the volume's case rule, so on a case-sensitive volume under macOS or Windows it would let two distinct folders named
// `Task` and `task` through before either was resolved. The volume itself answers instead, once per differing
// spelling: realpathSync.native gives the path as the filesystem holds it, so one folder a case-folding volume answers
// for under both spellings resolves to one path, while a volume that keeps them apart answers for at most one of them.
export const samePlace = placeEquality(realDir);

// That verdict over the folder reader `folder`: the one definition both samePlace and placeIndex answer by, so a
// caller that resolves each spelling once decides exactly what a caller that resolves every pair decides.
function placeEquality(folder) {
  return (one, other) => {
    if (typeof one !== 'string' || typeof other !== 'string') return false;
    if (one === other) return true;
    const [first, second] = [folder(one), folder(other)];
    return first !== null && second !== null && first === second;
  };
}

// samePlace and the folder each spelling names, over one reader's own comparisons: { same, folderOf }, each spelling
// resolved at most once however many pairs are compared. For a caller comparing many paths against many others within
// one read, such as one snapshot matching every plan against every candidate checkout, where the pairwise form asks
// the disk for both sides of each differing pair: hundreds of plans against dozens of worktrees is tens of thousands of
// synchronous calls, and this is hundreds plus dozens.
// `folderOf` is realDir's own answer, so a caller may key an index by it and get what `same` compares. **It is a
// reader's own, never shared or kept:** every answer is the disk as it was at the first ask, so a long-lived one would
// decide by a layout that has since changed. samePlace stays unmemoized for every caller that compares one pair.
export function placeIndex() {
  const folders = new Map();
  const folderOf = (file) => {
    if (!folders.has(file)) folders.set(file, realDir(file));
    return folders.get(file);
  };
  return { same: placeEquality(folderOf), folderOf };
}

// The existing folder `file` names, as the system takes the path as written: realpathSync.native follows each link in
// turn, so a `..` is taken after the links before it, never folded away as text first, and a component that is not
// there is refused rather than erased. Null where no folder answers for the path, a file, a broken link, and a path
// the filesystem cannot traverse included. Unlike resolvedPath it invents nothing for a path that is not there: a
// comparison of two places asks where each one is, not where a write to it would land.
function realDir(file) {
  try {
    const real = realpathSync.native(file);
    return isDirectory(real) ? real : null;
  } catch {
    return null;
  }
}

// `file` with every symlink resolved: the real path of its nearest existing part, then the parts that do not exist yet.
// Null when that part is a broken symlink, whose target a write would create.
export function resolvedPath(file) {
  const tail = [];
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    try {
      return path.join(realpathSync(current), ...tail);
    } catch {
      if (isEntry(current) || path.dirname(current) === current) return null;
      tail.unshift(path.basename(current));
    }
  }
}

// The variables a guard reads in a target, from the hook's environment, which the session's shell starts with.
const EXPANDED = Object.freeze(['HOME', 'XDG_CONFIG_HOME', 'ZDOTDIR', 'TMPDIR']);

// `text` with each of EXPANDED expanded from `env`, an absolute value alone, unless the command `command` sets that
// variable itself; a leading `~` is the home folder `env` names, unless `home` is false, as for a word whose `~` the
// lexer marks quoted (shell-lex.mjs quotedTilde). The rest is kept as spelled.
export function expandKnown(text, env, command, { home = true } = {}) {
  const sets = (name) => new RegExp(String.raw`(?<![\w$])${name}\+?=|\b(?:export|unset|declare|typeset|local|readonly|read)\b[^;&|\n]*\b${name}\b`, 'u').test(command);
  const value = (name) => (EXPANDED.includes(name) && typeof env[name] === 'string' && path.isAbsolute(env[name]) && !sets(name) ? env[name] : null);
  const out = text.replace(/\$\{(\w+)\}|\$(\w+)/gu, (whole, braced, bare) => value(braced ?? bare) ?? whole);
  return home && /^~(?=\/|$)/u.test(out) && value('HOME') ? `${value('HOME')}${out.slice(1)}` : out;
}

// The path `text` from the folder `dir` as a command or a tool spells it, with no `..` folded away: `text` itself when it
// is absolute. Every guard that judges it folds it as text too (path.resolve, canonical) and, where it reads links,
// asks systemPath where the system lands.
export const joinSpelled = (dir, text) => (path.isAbsolute(text) ? text : `${dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`}${text}`);

// Where the system lands for the absolute path `file` as it is spelled, each `..` taken after the links before it, as
// the system takes it, never folded as text first: the real path of its longest leading part that resolves
// (realpathSync.native, which climbs from a link's target), then the parts below it that are not there yet, folded as
// text, since a `..` there names no folder. Null for a path that is not absolute, or whose lookup loops. A guard that
// judges a write target by its folded text (path.resolve) judges this spelling too, and refuses when either is refused:
// `<clone>/a/link/../../x` folds into the clone while the write may land wherever the link leads.
export function systemPath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
  const { root } = path.parse(file);
  const parts = file.slice(root.length).split(path.sep).filter(Boolean);
  for (let count = parts.length; count >= 0; count -= 1) {
    try {
      return path.join(realpathSync.native(`${root}${parts.slice(0, count).join(path.sep)}`), ...parts.slice(count));
    } catch (error) {
      if (error?.code === 'ELOOP') return null;
    }
  }
  return null;
}

// The first of `checkouts` whose real path holds the real path `real`, compared in the case the disk folds to, or
// undefined. The continuation store and the session folder refuse a state folder inside a checkout by it.
export function checkoutHolding(real, checkouts) {
  return checkouts.find((each) => {
    const root = resolvedPath(each);
    return root !== null && isWithin(foldCase(root), foldCase(real));
  });
}

// This process's user id, or null where the system has none, as on Windows.
export const processUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
// This process's group id, its user's primary group, or null where the system has none.
export const processGid = () => (typeof process.getgid === 'function' ? process.getgid() : null);

// `base` and `rel` joined as POSIX-style relative paths, or null when the text escapes `base`. It reads no disk, so it
// also checks a path in a tree that is not checked out, such as a base branch read through GitHub.
export function joinedInside(base, rel) {
  if (typeof rel !== 'string' || rel === '' || path.isAbsolute(rel) || rel.includes('\\')) return null;
  const joined = path.posix.normalize(path.posix.join(base || '.', rel)).replace(/\/$/, '');
  if (joined === '.' || joined.startsWith('../') || joined === '..') return null;
  if (base && !joined.startsWith(`${base}/`)) return null;
  return joined;
}

// `base` and `rel` are POSIX-style paths relative to `root`; returns the joined relative path, or null if it escapes,
// either as text or through a symlink.
export function insidePath(root, base, rel) {
  const joined = joinedInside(base, rel);
  if (joined === null) return null;
  // path.relative uses the platform separator, "\" on Windows; `rel` cannot hold one, so mapping it back is safe.
  if (path.relative(root, path.join(root, joined)).replaceAll('\\', '/') !== joined) return null;
  return linksOutside(root, joined, base) ? null : joined;
}

export function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// The text of `file`, or null when it is missing. It is opened non-blocking and read only when it is a regular file, so a
// named pipe there never makes the read wait: one, or any other entry that is no regular file, throws.
export function readRegularFile(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw Object.assign(new Error(`${file}: not a regular file`), { code: 'ENOTREG' });
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

// The size of `file` in bytes, or null when it is not a file.
export function fileBytes(file) {
  try {
    const stat = statSync(file);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

export function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// Whether `file` is there at all, a broken symlink included.
export function isEntry(file) {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

// Whether something is at `file`; a path that cannot be checked counts as there.
export function exists(file) {
  try {
    lstatSync(file);
    return true;
  } catch (error) {
    return error.code !== 'ENOENT' && error.code !== 'ENOTDIR';
  }
}

// Blocks this thread for `ms` milliseconds, at least 0: a pause between reads in code that runs synchronously, such as a
// lock's poll, a host listing's retry, or a project run's wait.
export const pauseSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
};

// Whether the process `pid` still runs, a zombie its parent has not reaped included. EPERM is a process of another user,
// which runs too.
export function pidRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Whether the lock at `lock` holds nothing any more. A holder of this host whose process is gone holds nothing, and no
// lock holds past `staleMs`, on any host: a home shared between machines can carry another's. The lock is read without
// following a link (readSmallJson), and its own `at` counts only when it is a number no later than now; a lock dated in
// the future, with no usable date, or that cannot be read at all is judged by its own lstat mtime instead, so none of
// them holds for ever. A lock gone since the create that found it is nothing to take over.
function lockStale(lock, now, staleMs) {
  let info;
  try {
    info = lstatSync(lock);
  } catch (error) {
    return error.code === 'ENOENT';
  }
  const holder = readSmallJson(lock);
  if (holder?.host === hostname() && Number.isSafeInteger(holder.pid) && holder.pid > 0 && !pidRuns(holder.pid)) return true;
  const at = Number.isFinite(holder?.at) && holder.at <= now ? holder.at : info.mtimeMs;
  return now - at >= staleMs;
}

const BUSY = Object.freeze({ status: 'busy', reason: 'another process on this machine holds the lock' });

// Takes a lock judged stale away under a name of this caller's own, so of two callers that judged the same lock stale
// only one rename finds it; the other moves whatever is there by then, a lock the first has just made, and judges that
// again: one that is not stale goes back to its name, never over a lock made since. Null to try the create again, or
// the answer when not.
function takeOver(lock, now, staleMs, token) {
  const aside = `${lock}.${token}`;
  try {
    renameSync(lock, aside);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { status: 'unavailable', reason: `a stale lock cannot be removed: ${error.code ?? error.message}` };
  }
  const stale = lockStale(aside, now, staleMs);
  // Accepted gap: between the rename and the link back the lock's name is free, so a third caller can create a lock
  // there and hold it beside the live holder just moved back; releaseLock has the same gap. No lock code closes it.
  if (!stale) {
    try {
      linkSync(aside, lock);
    } catch {
      // A lock made since the rename stands.
    }
  }
  rmSync(aside, { force: true });
  return stale ? null : BUSY;
}

// A lock file made with O_EXCL, directly rather than through openOwnFile, which answers null for every failure alike:
// only EEXIST is another holder. { token } once it is this process's, or { status, reason } for the answer when it is
// not: `busy` for another holder, `unavailable` for a lock that cannot be made. A stale lock is taken over once
// (takeOver). `judged` runs between the stale verdict and the takeover, the seam for a test of two callers at once.
export function takeLock(lock, now, { staleMs, judged = () => {} }) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') return { status: 'unavailable', reason: `the lock cannot be made: ${error.code ?? error.message}` };
      if (attempt === 0 && lockStale(lock, now, staleMs)) {
        judged();
        const refused = takeOver(lock, now, staleMs, token);
        if (refused) return refused;
        continue;
      }
      return BUSY;
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token, at: now }));
    } catch (error) {
      closeSync(fd);
      rmSync(lock, { force: true });
      return { status: 'unavailable', reason: `the lock cannot be written: ${error.code ?? error.message}` };
    }
    closeSync(fd);
    return { token };
  }
  return BUSY;
}

// Removes the lock only while it is still this process's own, judged after it is moved aside rather than before it is
// removed: one taken over meanwhile is its new holder's, and goes back to its name.
export function releaseLock(lock, token) {
  const aside = `${lock}.${token}.released`;
  try {
    renameSync(lock, aside);
  } catch {
    return;
  }
  if (readSmallJson(aside)?.token !== token) {
    try {
      linkSync(aside, lock);
    } catch {
      // A lock made since the rename stands.
    }
  }
  rmSync(aside, { force: true });
}

// The last `bytes` of the regular file `file`, or its first with `head`, as { text, start }, `start` the byte it begins at,
// read without following a link or waiting on a FIFO, or null when it cannot be read, or is not the file of user `uid`
// where one is given.
function readPart(file, bytes, uid, { head = false } = {}) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid)) return null;
    const start = head ? 0 : Math.max(0, stat.size - bytes);
    const buffer = Buffer.alloc(Math.min(bytes, stat.size - start));
    const read = readSync(fd, buffer, 0, buffer.length, start);
    return { text: buffer.subarray(0, read).toString('utf8'), start };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The text of the last `bytes` of the regular file `file` of user `uid`, whose first line may be cut, or null (readPart).
export const tailText = (file, bytes, uid) => readPart(file, bytes, uid)?.text ?? null;

// The text of the first `bytes` of the regular file `file` of user `uid`, whose last line may be cut, or null (readPart):
// the head a reader of a Markdown file's frontmatter needs, where the whole file is far larger than the block it reads.
export const headText = (file, bytes, uid) => readPart(file, bytes, uid, { head: true })?.text ?? null;

// The JSON objects of the last `bytes` of the regular file `file`, one a whole line, in order, read without following a
// link: a line cut at the start of the read, or that is no JSON object, is left out. null when it cannot be read, and,
// with `wholeEnd`, when any line after the cut one that is not blank is no JSON object, such as a row still being written
// or one cut short.
export function tailObjects(file, bytes, { wholeEnd = false } = {}) {
  const tail = readPart(file, bytes);
  if (tail === null) return null;
  const text = tail.start > 0 ? tail.text.slice(tail.text.indexOf('\n') + 1) : tail.text;
  const objects = text.split('\n').filter((line) => line.trim() !== '').map(objectOf);
  if (wholeEnd && objects.includes(null)) return null;
  return objects.filter(Boolean);
}

// The JSON objects of the first `bytes` of the regular file `file`, as tailObjects reads its last; null when it cannot be
// read. A line the read cuts is no JSON object.
export const headObjects = (file, bytes) => readPart(file, bytes, undefined, { head: true })?.text.split('\n').map(objectOf).filter(Boolean) ?? null;

// The JSON object `line` holds, or null.
function objectOf(line) {
  try {
    const value = JSON.parse(line);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

export function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// `name`, a key or value a file gave, as a quoted string for one line of output: JSON's quoting, which escapes C0
// controls, with DEL, the C1 controls and the line and paragraph separators escaped too, as `\uXXXX`, since JSON leaves them raw and a
// terminal may read them as a line break or a control sequence.
export function quoteName(name) {
  return (JSON.stringify(name) ?? String(name)).replace(/[\u007f-\u009f\u2028\u2029]/gu, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// The fields of the object `value`, at `at` in `file`, that `fields` names, as a new object. Each other field adds
// `<file>: unknown key "<at>.<field>"` to `errors`, which the local settings file reads as a warning and ignores
// (config-local.mjs splitUnknownKeys), so a field a newer release adds to a group fails no older plugin. The path is
// quoted (quoteName), so a name with a newline or a control character cannot write a line of its own into the output.
export function knownFields(value, fields, at, file, errors) {
  const kept = {};
  for (const [key, field] of Object.entries(value)) {
    if (fields.includes(key)) kept[key] = field;
    else errors.push(`${file}: unknown key ${quoteName(`${at}.${key}`)}`);
  }
  return kept;
}

// A glob as a regular expression over a `/`-separated relative path: `*` matches within one path segment, `**` across
// segments, and `**/` also matches no folder at all. A path is a file name, not a line, so both read every character:
// `.` leaves out a newline and the line separators, and `**` is the catch-all a project writes to match any path at all
// (docs/config.md#testing), including a name that holds one of them.
export function globPattern(glob) {
  let body = '';
  for (const part of glob.split(/(\*\*\/|\*\*|\*)/u)) {
    if (part === '**/') body += '(?:[\\s\\S]*/)?';
    else if (part === '**') body += '[\\s\\S]*';
    else if (part === '*') body += '[^/]*';
    else body += part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&');
  }
  return new RegExp(`^${body}$`, 'u');
}

// A glob target's parts: { head, pattern, folders }. `head` is its folder as written, `pattern` matches the path part
// right below it, and `folders` are `head` from each of `dirs`. `flags` adds to the pattern's, such as `i` on a disk
// that folds case. The pattern reads `*`, `?`, and a `[...]` class, `[!...]` or `[^...]` negated, with a `]` right after
// the opening as a member, as the shell does. A class it does not model, such as `[[:alpha:]]`, or cannot compile, such
// as the reversed range `[z-a]`, matches any one character: a guard that reads a glob, such as lib/config-guard.mjs
// and lib/handoff-guard.mjs, fails closed. It never throws. A command gives the glob, so `pattern` is no regular
// expression, which may take time exponential in its stars (globMatcher).
export function globParts(text, dirs = [], flags = '') {
  const parts = text.replace(/\/+$/u, '').split('/');
  const last = parts.pop();
  const head = parts.join('/') || (text.startsWith('/') ? '/' : '.');
  return { head, pattern: globMatcher(last, flags), folders: path.isAbsolute(head) ? [head] : dirs.map((dir) => path.resolve(dir, head)) };
}

// Whether glob path parts reach the path parts `reached`, from the same folder: each glob part matches the one at its
// depth (`matches`), and a part that is only stars, as zsh's `**`, matches any number of parts, none included. A glob that
// ends first names a folder that holds the path; `below` says whether one that goes on past the path's last part reaches
// it too, as a write into a folder does. It fills a table row by row and never recurses, so a glob of any number of parts
// costs its parts times the path's, and no command can run it out of stack.
export function partsReach(glob, reached, matches, below) {
  const many = glob.map((part) => /^\*{2,}$/u.test(part));
  let next = new Array(reached.length + 1).fill(true);
  for (let g = glob.length - 1; g >= 0; g -= 1) {
    const row = new Array(reached.length + 1);
    row[reached.length] = below || (many[g] && next[reached.length]);
    for (let r = reached.length - 1; r >= 0; r -= 1) row[r] = many[g] ? next[r] || row[r + 1] : next[r + 1] && matches(glob[g], reached[r]);
    next = row;
  }
  return next[0];
}

const STAR = Symbol('star');

// One glob path part as { test(name) }: `*` matches any run of characters, `?` and a class one each, and the rest itself.
// A run of `*` folds into one, and a failed match goes back only to the last `*` it passed, so a test takes at most the
// part's length times the name's in steps, whatever the part holds. A name shorter than the characters the part needs
// fails at once, so a test takes at most about twice the name's length squared in steps, however long the part.
// Each token keeps what it answered for each character, so its regular expression runs once a character.
// `flags` holds `i` to fold case.
function globMatcher(part, flags) {
  const tokens = [];
  const one = (source) => {
    let pattern;
    const known = new Map();
    return (char) => {
      if (!known.has(char)) {
        pattern ??= new RegExp(`^${source}$`, `u${flags}`);
        known.set(char, pattern.test(char));
      }
      return known.get(char);
    };
  };
  for (let i = 0; i < part.length; i += 1) {
    const close = part[i] === '[' ? classEnd(part, i) : -1;
    if (part[i] === '*') {
      if (tokens.at(-1) !== STAR) tokens.push(STAR);
    } else if (part[i] === '?') tokens.push(one('.'));
    else if (close !== -1) {
      tokens.push(one(classSource(part.slice(i + 1, close))));
      i = close;
    } else {
      const char = String.fromCodePoint(part.codePointAt(i));
      tokens.push(flags.includes('i') ? one(char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')) : (each) => each === char);
      i += char.length - 1;
    }
  }
  const needs = tokens.filter((token) => token !== STAR).length;
  const tail = tokens.includes(STAR) ? tokens.length - 1 - tokens.lastIndexOf(STAR) : 0;
  return {
    test: (name) => {
      const chars = Array.from(String(name));
      if (chars.length < needs) return false;
      // The tokens after the last `*` match the name's end one for one, and the ones before the first its start, which
      // matchTokens tries first: most names that fail, fail at one end at once.
      for (let i = 1; i <= tail; i += 1) if (!tokens[tokens.length - i](chars[chars.length - i])) return false;
      return matchTokens(tokens, chars);
    },
  };
}

// Whether `chars` match `tokens` whole: at a mismatch, the last `*` passed takes one more character, and none before it
// needs to change, since a `*` matches any run.
function matchTokens(tokens, chars) {
  let t = 0;
  let c = 0;
  let star = -1;
  let taken = 0;
  while (c < chars.length) {
    if (tokens[t] === STAR) {
      star = t;
      taken = c;
      t += 1;
    } else if (t < tokens.length && tokens[t](chars[c])) {
      t += 1;
      c += 1;
    } else if (star !== -1) {
      t = star + 1;
      taken += 1;
      c = taken;
    } else return false;
  }
  while (tokens[t] === STAR) t += 1;
  return t === tokens.length;
}

// The index of the `]` that closes the class opened at `start`, or -1 when none does and the `[` is a plain character.
// A `[:name:]`, `[.x.]`, or `[=x=]` inside the class holds a `]` that does not close it.
function classEnd(part, start) {
  let i = start + 1;
  if (part[i] === '!' || part[i] === '^') i += 1;
  if (part[i] === ']') i += 1;
  for (; i < part.length; i += 1) {
    if (part[i] === ']') return i;
    const inner = part[i] === '[' && ':.='.includes(part[i + 1] ?? 'x') ? part.indexOf(`${part[i + 1]}]`, i + 2) : -1;
    if (inner !== -1) i = inner + 1;
  }
  return -1;
}

// A class's body as a regular expression class, or `.` for a body it does not model or cannot compile.
function classSource(body) {
  if (/\[[:.=]/u.test(body)) return '.';
  const negated = body[0] === '!' || body[0] === '^';
  const members = (negated ? body.slice(1) : body).replace(/[\\\][^]/gu, '\\$&');
  const source = `[${negated ? '^' : ''}${members}]`;
  try {
    new RegExp(source, 'u');
    return source;
  } catch {
    return '.';
  }
}

const OWN_FLAGS = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// Makes `dir` and every folder above it that is missing, owner-only, and returns whether `dir` is then a plain folder of
// this process's user, not a link. Never throws.
export function ownFolderSync(dir) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    const uid = processUid();
    return stat.isDirectory() && !stat.isSymbolicLink() && (!Number.isInteger(uid) || stat.uid === uid);
  } catch {
    return false;
  }
}

// Whether `dir` is this user's own plain folder, no link, made if missing and then left owner-only. ownFolderSync
// applies its mode only to a folder it creates, so one that was already there open to the group or to anyone has those
// bits cleared here. The owner's own bits are kept, so a folder its owner made read-only stays so, and a write into it
// answers the error. Never throws.
export function ownOnlyFolder(dir) {
  if (!ownFolderSync(dir)) return false;
  try {
    chmodSync(dir, lstatSync(dir).mode & 0o700);
    return true;
  } catch {
    return false;
  }
}

// The text of this user's own regular file `file`, of one link and at most `cap` bytes, read without following a link
// or waiting on a FIFO: { text }, { missing: true } when nothing is at that path, or { refused } naming why it cannot be
// used. A reader that must tell a file it cannot use from no file at all reads it this way.
export function readOwnSmall(file, { cap = 64 * 1024, uid = processUid() } = {}) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | OWN_FLAGS);
  } catch (error) {
    return error.code === 'ENOENT' ? { missing: true } : { refused: error.code ?? 'cannot be opened' };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { refused: 'not a regular file' };
    if (foreignFile(stat, uid)) return { refused: 'another user\'s file' };
    if (stat.nlink !== 1) return { refused: 'more than one link' };
    if (stat.size > cap) return { refused: `over ${cap} bytes` };
    const bytes = Buffer.alloc(stat.size);
    return { text: bytes.subarray(0, readSync(fd, bytes, 0, stat.size, 0)).toString('utf8') };
  } catch (error) {
    return { refused: error.code ?? 'cannot be read' };
  } finally {
    closeSync(fd);
  }
}

// The JSON object in this user's own file `file`, read as readOwnSmall reads it, or null for anything else.
export function readOwnJson(file, options) {
  const { text } = readOwnSmall(file, options);
  if (text === undefined) return null;
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Opens `file` with `flags` (and O_CREAT's `mode`), never following a link and never waiting, as on a FIFO: the file
// descriptor when it is then a regular file of this process's user with a single link, else null, with the file closed.
// A hook's counter opens its file this way, so a planted FIFO, link, or hard link neither stalls the hook nor leads its
// write elsewhere. Never throws.
export function openOwnFile(file, flags, mode = 0o600) {
  let fd;
  try {
    fd = openSync(file, flags | OWN_FLAGS, mode);
    const stat = fstatSync(fd);
    const uid = processUid();
    if (stat.isFile() && stat.nlink === 1 && (!Number.isInteger(uid) || stat.uid === uid)) return fd;
  } catch {
    // Not there, not plain, or not ours.
  }
  if (fd !== undefined) closeSync(fd);
  return null;
}

// The JSON object in the regular file `file`, of one link and at most `cap` bytes, read without following a link and
// without waiting on a FIFO, or null.
export function readSmallJson(file, cap = 64 * 1024) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | OWN_FLAGS);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > cap) return null;
    const buffer = Buffer.alloc(stat.size);
    const value = JSON.parse(buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The text of this user's own regular file `file` of one link, at most `cap` bytes, read without following a link or
// waiting (openOwnFile), or null: a hook's marker in its counts folder.
export function readOwnText(file, cap = 64 * 1024) {
  const fd = openOwnFile(file, constants.O_RDONLY);
  if (fd === null) return null;
  try {
    const size = Math.min(fstatSync(fd).size, cap);
    const buffer = Buffer.alloc(size);
    return buffer.subarray(0, readSync(fd, buffer, 0, size, 0)).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// Writes `text` to `file` in an owner-only folder of this user, a new file when `exclusive`, else replacing the text of
// this user's own regular file there, never following a link or waiting (ownFolderSync, openOwnFile): whether it did.
export function writeOwnText(file, text, { exclusive = false } = {}) {
  if (!ownFolderSync(path.dirname(file))) return false;
  const fd = openOwnFile(file, constants.O_WRONLY | constants.O_CREAT | (exclusive ? constants.O_EXCL : 0));
  if (fd === null) return false;
  try {
    ftruncateSync(fd, 0);
    writeSync(fd, text, 0);
    return true;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}
