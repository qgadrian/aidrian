// A filesystem fault for one path and one module, so a test can stage the window `aidrian agents sync` documents and
// cannot close: the moment between the read that identifies a generated definition and the removal that takes it away,
// and the moment between the stat that sizes that read and the read itself. Both are real races, and a test that waits
// for one would be a race too, so the child this module runs in gets a `node:fs` whose faulted call is the writer.
//
// **Scoped twice.** The `resolve` hook replaces `node:fs` only for the module URLs in `AIDRIAN_FAULT_MODULES`, so the
// test runner, Git and every other reader in the child keep the real one; and the replacement itself acts only on
// `AIDRIAN_FAULT_PATH`, passing every other path straight through. The modules are named rather than derived, because
// the reader under test is the point of the case: the hardened identity read lives in `lib/agents-cli.mjs`, and the
// reader it replaced lives in `lib/hosts/claude-code-agents.mjs`, so a case that must fail without the fix names both
// and faults whichever of them does the reading.
//
// Run it as `node --import test/agents-sync-fault.mjs <entry>`: importing it registers it as its own hooks module.

import { register } from 'node:module';

// `unlink-enoent`   the file is deleted and the unlink answers ENOENT: a deletion between the match and the unlink.
// `append-pinned`   bytes are appended on the first open and every later stat of the path is pinned to the size from
//                   before them: an append between the stat that sizes a read and the read itself.
// `append-short`    the same, and the first read of that file returns only the pinned size: `readSync` may return
//                   fewer bytes than asked for without having reached the end, which is how a prefix passed for a
//                   whole file even against a buffer sized to catch one.
// `swap-parent`     the folder named in AIDRIAN_FAULT_SWAP becomes a link to AIDRIAN_FAULT_TO as the file is opened:
//                   a parent replaced between its own check and the open that reads through it.
// `keep-then-lose`  the unlink answers EACCES with the file still there, and the file is then deleted by the next
//                   write of another path: the state a line rendered at the failure and printed later would misstate.
const KINDS = ['unlink-enoent', 'append-pinned', 'append-short', 'swap-parent', 'keep-then-lose'];

export function resolve(specifier, context, next) {
  const modules = (process.env.AIDRIAN_FAULT_MODULES ?? '').split(',').filter(Boolean);
  if ((specifier === 'node:fs' || specifier === 'fs') && modules.includes(context.parentURL ?? '')) {
    return { url: 'aidrian-fault:fs', shortCircuit: true, format: 'module' };
  }
  return next(specifier, context);
}

export function load(url, context, next) {
  if (url !== 'aidrian-fault:fs') return next(url, context);
  // `createRequire` reaches the real `node:fs` past this hook, which only ever sees an ESM specifier.
  const source = `
import { createRequire } from 'node:module';
const real = createRequire(${JSON.stringify(import.meta.url)})('fs');
const at = process.env.AIDRIAN_FAULT_PATH;
const kind = process.env.AIDRIAN_FAULT_KIND;
const extra = process.env.AIDRIAN_FAULT_APPEND ?? '';
// What the file held when it was first opened, which every later stat of it is pinned to: the appended bytes are then
// invisible to the reader's stat, exactly as a writer appending between the stat and the read leaves them.
let pinned = null;
let faultedFd = -1;
let short = false;
let opens = 0;

const appending = kind === 'append-pinned' || kind === 'append-short';

export const unlinkSync = (file, ...rest) => {
  if (kind === 'unlink-enoent' && String(file) === at) {
    real.rmSync(file, { force: true });
    throw Object.assign(new Error(\`ENOENT: no such file or directory, unlink '\${file}'\`), { code: 'ENOENT' });
  }
  if (kind === 'keep-then-lose' && String(file) === at) {
    throw Object.assign(new Error(\`EACCES: permission denied, unlink '\${file}'\`), { code: 'EACCES' });
  }
  return real.unlinkSync(file, ...rest);
};

// The write of any other path, which in a sync is a later role's: the file the failed retirement was for goes with it.
const loseIt = (to) => {
  if (kind === 'keep-then-lose' && String(to) !== at) real.rmSync(at, { force: true });
};

export const renameSync = (from, to, ...rest) => {
  loseIt(to);
  return real.renameSync(from, to, ...rest);
};

export const linkSync = (from, to, ...rest) => {
  loseIt(to);
  return real.linkSync(from, to, ...rest);
};

export const writeFileSync = (file, ...rest) => {
  // A write to this path's own temporary file is how writeText starts, so refusing it fails that role's rewrite and
  // leaves the retirement of its wider grants to be attempted.
  if (kind === 'keep-then-lose' && String(file).startsWith(\`\${at}.\`)) {
    throw Object.assign(new Error(\`EACCES: permission denied, open '\${file}'\`), { code: 'EACCES' });
  }
  return real.writeFileSync(file, ...rest);
};

export const openSync = (file, ...rest) => {
  if (kind === 'swap-parent' && String(file) === at) {
    opens += 1;
    // Between the walk that checked this path's directories and the open that resolves through them -- and not
    // before: the scan opens this path first, and a swap by then is the layout the walk itself refuses, which is the
    // static case and a different one. AIDRIAN_FAULT_AFTER is how many opens of it to let through untouched.
    if (opens > Number(process.env.AIDRIAN_FAULT_AFTER)) {
      real.rmSync(process.env.AIDRIAN_FAULT_SWAP, { force: true, recursive: true });
      real.symlinkSync(process.env.AIDRIAN_FAULT_TO, process.env.AIDRIAN_FAULT_SWAP);
    }
  }
  const fd = real.openSync(file, ...rest);
  if (!appending || String(file) !== at) return fd;
  if (pinned === null) {
    pinned = real.fstatSync(fd).size;
    real.appendFileSync(file, extra);
  }
  faultedFd = fd;
  short = kind === 'append-short';
  return fd;
};

export const fstatSync = (fd, ...rest) => {
  const stat = real.fstatSync(fd, ...rest);
  if (!appending || fd !== faultedFd || pinned === null) return stat;
  return { isFile: () => stat.isFile(), isDirectory: () => stat.isDirectory(), isSymbolicLink: () => stat.isSymbolicLink(), size: pinned, dev: stat.dev, ino: stat.ino };
};

export const readSync = (fd, buffer, offset, length, position, ...rest) => {
  if (!short || fd !== faultedFd) return real.readSync(fd, buffer, offset, length, position, ...rest);
  short = false;
  return real.readSync(fd, buffer, offset, Math.min(length, pinned), position, ...rest);
};

export const { closeSync, constants, lstatSync, statSync, opendirSync, mkdirSync, rmSync, appendFileSync, symlinkSync } = real;
export default real;
`;
  return { format: 'module', shortCircuit: true, source };
}

// The environment a child runs one fault under. `modules` are file URLs, `kind` one of KINDS, `at` an absolute path as
// the command under test spells it -- its own `realpathSync`, since a fixture under a linked temporary folder reaches
// the command through Git's resolved checkout path and the fault compares the two as strings.
export function faultEnv({ at, kind, modules, append = '', swap = '', to = '', after = 1 }) {
  if (!KINDS.includes(kind)) throw new Error(`unknown fault: ${kind}`);
  if ((kind === 'swap-parent') !== Boolean(swap && to)) throw new Error(`${kind} takes no swap, or takes both`);
  return {
    AIDRIAN_FAULT_PATH: at,
    AIDRIAN_FAULT_KIND: kind,
    AIDRIAN_FAULT_MODULES: modules.join(','),
    AIDRIAN_FAULT_APPEND: append,
    AIDRIAN_FAULT_SWAP: swap,
    AIDRIAN_FAULT_TO: to,
    AIDRIAN_FAULT_AFTER: String(after),
  };
}

// Only the child a fault was built for registers the hooks: the test process imports `faultEnv` from this same file to
// build that child's environment, and must keep the real `node:fs` for every module of its own.
if (process.env.AIDRIAN_FAULT_MODULES) register(import.meta.url, import.meta.url);
