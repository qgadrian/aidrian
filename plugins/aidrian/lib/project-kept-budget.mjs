// One accounting domain for recovery discovery, metadata, children and publication. A refusal never resets it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

import { pinnedFolders } from './project-kept.mjs';

export const RECOVERY_CAPS = Object.freeze({ entries: 2000, file: 8 * 1024 * 1024, bytes: 64 * 1024 * 1024, milliseconds: 20_000 });

export function recoveryBudget(clock = () => performance.now()) {
  const until = clock() + RECOVERY_CAPS.milliseconds;
  let entries = 0;
  let bytes = 0;
  const time = () => {
    const left = Math.floor(until - clock());
    if (!Number.isFinite(left) || left <= 0) throw new Error('recovery deadline exhausted');
    return left;
  };
  const charge = (size) => {
    time();
    if (!Number.isSafeInteger(size) || size < 0 || size > RECOVERY_CAPS.bytes - bytes) throw new Error('recovery byte budget exhausted');
    bytes += size;
  };
  return {
    time,
    entry() {
      time();
      if (entries >= RECOVERY_CAPS.entries) throw new Error('recovery inspection budget exhausted');
      entries += 1;
    },
    bytes: charge,
    reserve(size) {
      charge(size);
      let held = true;
      return (used) => {
        if (!held || !Number.isSafeInteger(used) || used < 0 || used > size) throw new Error('invalid recovery reservation');
        held = false;
        bytes -= size - used;
      };
    },
    file(size) {
      time();
      if (!Number.isSafeInteger(size) || size < 0 || size > RECOVERY_CAPS.file) throw new Error('recovery file limit exceeded');
    },
    remaining: () => RECOVERY_CAPS.bytes - bytes,
    counts: () => ({ entries, bytes }),
  };
}

const identity = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

// root is the trusted attempt-parent chain's root, never a path taken from kept content.
// The same pins and captured identities survive until publication; missing optional probes still cost an entry.
export function stableReader(root, budget) {
  const pins = pinnedFolders();
  const parents = new Set();
  const captured = new Map();
  const whole = (dirs = parents) => {
    for (const dir of dirs) {
      budget.entry();
      if (!pins.whole([dir])) throw new Error('recovery parent changed');
    }
  };
  const inside = (file) => file === root || file.startsWith(path.join(root, path.sep));
  const chainOf = (dir) => {
    if (!inside(dir)) throw new Error('recovery path outside trusted root');
    const chain = [];
    for (let at = dir; ; at = path.dirname(at)) {
      chain.unshift(at);
      if (at === root) break;
    }
    return chain;
  };
  const ensure = (dir, optional = false) => {
    const chain = chainOf(dir);
    for (const at of chain) {
      if (!parents.has(at)) {
        budget.entry();
        if (!pins.pin([at])) {
          if (optional) {
            budget.entry();
            try {
              lstatSync(at);
            } catch (error) {
              if (error.code === 'ENOENT') {
                whole(chain.slice(0, chain.indexOf(at)));
                return false;
              }
              throw error;
            }
          }
          throw new Error('recovery parent is not a plain directory');
        }
        parents.add(at);
      }
    }
    return chain;
  };
  const pin = (dir, optional = false) => {
    const chain = ensure(dir, optional);
    if (chain) whole(chain);
    return chain;
  };
  const read = (file, { optional = false, before = () => {} } = {}) => {
    const chain = ensure(path.dirname(file), optional);
    if (!chain) {
      budget.entry();
      return null;
    }
    budget.entry();
    let fd;
    try {
      before(file);
      fd = openSync(file, flags);
      whole(chain);
      budget.entry();
      const start = fstatSync(fd, { bigint: true });
      if (!start.isFile() || start.nlink !== 1n) throw new Error('recovery requires a regular single-link file');
      const size = Number(start.size);
      budget.file(size);
      budget.bytes(size);
      const body = Buffer.alloc(size);
      let at = 0;
      while (at < size) {
        budget.time();
        const got = readSync(fd, body, at, size - at, at);
        if (!got) throw new Error('recovery file changed during full read');
        at += got;
      }
      budget.entry();
      const end = fstatSync(fd, { bigint: true });
      if (!end.isFile() || end.nlink !== 1n || identity(start) !== identity(end)) throw new Error('recovery file changed during full read');
      const previous = captured.get(file);
      if (previous !== undefined && previous !== identity(start)) throw new Error('recovery captured file changed');
      captured.set(file, identity(start));
      return { body, mode: Number(start.mode) };
    } catch (error) {
      if (optional && error.code === 'ENOENT') {
        whole(chain);
        return null;
      }
      const why = error.code ? `filesystem ${error.code}` : error.message;
      throw new Error(`recovery read refused: ${why}`, { cause: error });
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
  return {
    pin,
    read,
    whole(dir) {
      budget.time();
      whole(dir === undefined ? parents : chainOf(dir));
    },
    verify() {
      budget.time();
      whole();
      for (const [file, held] of captured) {
        budget.entry();
        const stat = lstatSync(file, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || identity(stat) !== held) throw new Error('recovery captured file changed');
      }
    },
  };
}
