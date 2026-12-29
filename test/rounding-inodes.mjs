// A filesystem that hands out inodes a `Number` cannot tell apart, so a test can drive an identity comparison with two
// files that really are two. An inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly: 2^53 and
// 2^53 + 1 are two inodes one disk may hand out and one `Number`, 9007199254740992, stands for both. A volume a test
// writes to hands out small identifiers -- a temporary folder on this machine's data volume gets about 3 * 10^9 -- while
// a real volume does not: on macOS the sealed system volume is past 2^53, where `/bin/cat` and `/bin/ls` are 34 apart and
// one `Number` stands for both (lib/confine-guard.mjs says the same of an APFS inode). A test cannot make such a volume,
// so the only way to put a reader in front of such a pair is to say so at the stat, which is what this does. The files,
// their contents and their real identities stay real: each `dev` is the disk's own, and only the inode each stat reports
// is replaced.
//
// Every stat inside the window answers for the file it was asked about, in the type the caller asked for: a `BigInt`
// where the call passed `{ bigint: true }`, a `Number` where it did not, since a reader that fails over an impossible
// shape fails for a reason the case was not about. Each distinct file is reported one identifier of its own, paired with
// the file seen next to it: the first two files seen are 2^53 and 2^53 + 1, the next two 2^53 + 4 and 2^53 + 5, and so
// on. Past 2^53 a `Number` steps by two and an odd value sits halfway between two of them, where the rounding takes the
// even mantissa, so only every other odd value rounds **down**: the pairs are four apart for that reason. Only two
// integers ever round to one `Number`, so only files of one pair pass for each other, and `files()` says how many the
// window saw -- two means the two under test are that pair.

import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const BASE = 2n ** 53n;

// Runs `run(fault)` while `statSync`, `lstatSync` and `fstatSync` report paired inodes, and returns what it returned.
// `first` names paths to see before the run, in order, so the two under test are the first pair whatever the reader
// stats on its way to them. `fault.files()` is how many distinct files the window has seen so far.
export function roundingInodes(run, { first = [] } = {}) {
  const real = { statSync: fs.statSync, lstatSync: fs.lstatSync, fstatSync: fs.fstatSync };
  // The real identity of each file seen, as text: a real inode is small, so a `BigInt` and a `Number` of one spell the
  // same, whichever shape the stat that found it had.
  const reported = new Map();
  const identifier = (stat) => {
    const key = `${stat.dev}:${stat.ino}`;
    if (!reported.has(key)) {
      const n = BigInt(reported.size);
      reported.set(key, BASE + (n / 2n) * 4n + (n % 2n));
    }
    return reported.get(key);
  };
  const answer = (stat, options) => {
    if (!stat) return stat;
    const ino = identifier(stat);
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { ino: options?.bigint ? ino : Number(ino) });
  };
  for (const path of first) identifier(real.lstatSync(path));
  fs.statSync = (path, options) => answer(real.statSync(path, options), options);
  fs.lstatSync = (path, options) => answer(real.lstatSync(path, options), options);
  fs.fstatSync = (fd, options) => answer(real.fstatSync(fd, options), options);
  syncBuiltinESMExports();
  try {
    return run({ files: () => reported.size });
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
}
