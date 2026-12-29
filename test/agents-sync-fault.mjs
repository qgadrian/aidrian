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

const KINDS = ['unlink-enoent', 'append-pinned'];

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

export const unlinkSync = (file, ...rest) => {
  if (kind === 'unlink-enoent' && String(file) === at) {
    real.rmSync(file, { force: true });
    throw Object.assign(new Error(\`ENOENT: no such file or directory, unlink '\${file}'\`), { code: 'ENOENT' });
  }
  return real.unlinkSync(file, ...rest);
};

export const openSync = (file, ...rest) => {
  const fd = real.openSync(file, ...rest);
  if (kind !== 'append-pinned' || String(file) !== at) return fd;
  if (pinned === null) {
    pinned = real.fstatSync(fd).size;
    real.appendFileSync(file, extra);
  }
  faultedFd = fd;
  return fd;
};

export const fstatSync = (fd, ...rest) => {
  const stat = real.fstatSync(fd, ...rest);
  if (kind !== 'append-pinned' || fd !== faultedFd || pinned === null) return stat;
  return { isFile: () => stat.isFile(), isDirectory: () => stat.isDirectory(), isSymbolicLink: () => stat.isSymbolicLink(), size: pinned };
};

export const { closeSync, constants, lstatSync, readSync, statSync, opendirSync } = real;
export default real;
`;
  return { format: 'module', shortCircuit: true, source };
}

// The environment a child runs one fault under. `modules` are file URLs, `kind` one of KINDS, `at` an absolute path as
// the command under test spells it -- its own `realpathSync`, since a fixture under a linked temporary folder reaches
// the command through Git's resolved checkout path and the fault compares the two as strings.
export function faultEnv({ at, kind, modules, append = '' }) {
  if (!KINDS.includes(kind)) throw new Error(`unknown fault: ${kind}`);
  return {
    AIDRIAN_FAULT_PATH: at,
    AIDRIAN_FAULT_KIND: kind,
    AIDRIAN_FAULT_MODULES: modules.join(','),
    AIDRIAN_FAULT_APPEND: append,
  };
}

// Only the child a fault was built for registers the hooks: the test process imports `faultEnv` from this same file to
// build that child's environment, and must keep the real `node:fs` for every module of its own.
if (process.env.AIDRIAN_FAULT_MODULES) register(import.meta.url, import.meta.url);
