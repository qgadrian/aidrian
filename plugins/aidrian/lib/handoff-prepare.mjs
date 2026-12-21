import { createHash } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { checkedSha, readContainedBrief, verifyKept } from './handoff-markers.mjs';
import { shellQuoted } from './project-decision.mjs';
import { stateHeld } from './session-folder.mjs';

export function verifyCommand({ copy, sha }) {
  return `aidrian handoff verify ${shellQuoted(copy)} ${sha}`;
}

export function verificationGuidance(candidate) {
  return `Run locally:\n${verifyCommand(candidate)}\n` +
    'Stop on failure or incomplete output. Review its printed output before sharing.';
}

export function requireTrustedFolder(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\p{C}\p{Zl}\p{Zp}]/u.test(path) ||
      realpathSync(path) !== path || !stateHeld(path)) throw new Error();
}

// Selection belongs to the caller. Never substitute a different brief for the one requested.
export function checkedCandidate(store, select) {
  if (store.refused) throw new Error();
  const state = dirname(store.handoffs);
  for (const dir of [state, store.handoffs, store.dir]) requireTrustedFolder(dir);
  const file = select();
  if (!file || file.split('/').includes('..') || dirname(resolve(file)) !== store.handoffs) throw new Error();
  const sha = checkedSha(store, basename(file));
  if (!sha) throw new Error();
  const { bytes, path } = readContainedBrief(store, file);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error();
  return { bytes, path, sha, copy: join(state, `continued-${sha}.md`) };
}

// Separate from the continuation store. Even a partial copy belongs to its creator.
export function matchesCheckedCopy({ copy, bytes, sha }, options) {
  return verifyKept(copy, sha, options).bytes?.equals(bytes) === true;
}

export function saveCheckedCopy(candidate) {
  const { copy, bytes } = candidate;
  writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 });
  if (!matchesCheckedCopy(candidate)) throw new Error();
}
