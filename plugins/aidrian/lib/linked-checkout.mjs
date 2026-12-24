import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;

function directory(path) {
  return lstatSync(path).isDirectory() && realpathSync.native(path) === path;
}

// Never follow a final link or wait for a FIFO, even if the entry changes after lstat.
function text(path, limit = 8192) {
  if (!lstatSync(path).isFile()) throw new Error('Expected regular metadata');
  const fd = openSync(path, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error('Invalid metadata size');
    const bytes = Buffer.alloc(stat.size + 1);
    if (readSync(fd, bytes) !== stat.size) throw new Error('Incomplete metadata');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, stat.size));
  } finally {
    closeSync(fd);
  }
}

function line(path) {
  const value = text(path).replace(/\r?\n$/, '');
  if (!value || /[\0\r\n]/.test(value)) throw new Error('Invalid metadata line');
  return value;
}

function branch(dir) {
  const head = line(join(dir, 'HEAD'));
  if (!head.startsWith('ref: refs/heads/')) return false;
  const name = head.slice('ref: refs/heads/'.length);
  return !name.endsWith('.') && !/[\x00-\x20\x7f~^:?*\\[]|\.\.|@\{/.test(name)
    && name.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

// Require the ordinary explicit core.bare=false written by Git, not a match in another section.
function mainConfig(common) {
  let core = false;
  let found = false;
  for (const raw of text(join(common, 'config'), 65536).split('\n')) {
    const entry = raw.trim();
    if (/^\[\s*include(?:if)?\b|^worktreeconfig\b|\\$/i.test(entry)) return false;
    if (entry.startsWith('[')) core = /^\[\s*core\s*\](?:\s*[;#].*)?$/i.test(entry);
    if (core && /^worktree\b/i.test(entry)) return false;
    if (!core || !/^bare\b/i.test(entry)) continue;
    if (!/^bare\s*=\s*false$/i.test(entry)) return false;
    found = true;
  }
  return found;
}

function points(from, value, target) {
  return value === target || value === relative(from, target);
}

// Recognize the on-disk registration only. No Git invocation, config expansion or permission decision.
export function linkedCheckout(root, child) {
  try {
    if (root === child || ![root, child].every(path => typeof path === 'string' && path.length <= 4096
      && isAbsolute(path) && resolve(path) === path && directory(path))) return false;
    const common = join(root, '.git');
    const registry = join(common, 'worktrees');
    const marker = join(child, '.git');
    if (!directory(common) || !directory(registry)) return false;
    if (lstatSync(join(common, 'commondir'), { throwIfNoEntry: false })) return false;
    const pointer = line(marker);
    if (!pointer.startsWith('gitdir: ')) return false;
    const target = pointer.slice('gitdir: '.length);
    const admin = resolve(child, target);
    if (dirname(admin) !== registry || !points(child, target, admin) || !directory(admin)) return false;
    return points(admin, line(join(admin, 'commondir')), common)
      && points(admin, line(join(admin, 'gitdir')), marker)
      && directory(join(common, 'objects')) && directory(join(common, 'refs'))
      && branch(common) && branch(admin) && mainConfig(common);
  } catch {
    return false;
  }
}
