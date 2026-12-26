// The checkout a command generates files into, and the write itself: the one mechanism every `aidrian` command that
// writes a generated file into a Git checkout shares (`aidrian mcp sync`, `aidrian agents sync`). Node 22 built-ins
// only, since these run from the installed plugin with no `npm ci`.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// `file`'s own entry, never followed, or undefined when nothing is there. Any other error is the caller's to answer:
// a folder a command cannot read is no proof that the file it would write is absent.
export function stat(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

// Refuses `directory` under `root` when something that is not a directory holds its name, so a write below it never
// follows a file or a link where a folder belongs.
export function checkDirectory(root, directory) {
  const info = stat(path.join(root, directory));
  if (info && !info.isDirectory()) throw new Error(`${directory}: expected a regular directory`);
}

// The checkout the command runs in: { root, gitDir }. The message names no one command, because every command that
// writes a generated file shares this check.
export function checkout() {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], options).trimEnd();
    const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], options).trimEnd();
    return { root, gitDir };
  } catch {
    throw new Error('Run this command inside a Git checkout');
  }
}

// Writes `text` to `file` under `root`, through a temporary file opened `wx` so an incomplete write never carries the
// target's name: `linkSync` for a file that is not there (`current` undefined), and for one that is, a re-read through
// `read()`, the caller's own reader of the file as it stands now, then `renameSync`. A text other than `current` means
// another writer got there first, and nothing is written. The temporary file is removed on every path.
export function writeText({ root, file, current, text, read }) {
  const absolute = path.join(root, file);
  const temporary = `${absolute}.${randomUUID()}.tmp`;
  mkdirSync(path.dirname(absolute), { recursive: true });
  try {
    writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
    if (current === undefined) {
      linkSync(temporary, absolute);
    } else {
      if (read() !== current) throw new Error('file changed during sync');
      renameSync(temporary, absolute);
    }
  } finally {
    if (stat(temporary)) unlinkSync(temporary);
  }
}
