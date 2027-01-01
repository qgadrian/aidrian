// The checkout a command generates files into, and the write itself: the one mechanism every `aidrian` command that
// writes a generated file into a Git checkout shares (`aidrian mcp sync`, `aidrian agents sync`). Node 22 built-ins
// only, since these run from the installed plugin with no `npm ci`.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { withoutPathspecSettings } from './git.mjs';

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

// The first part of the path `directory` under `root` that is there and is not a regular directory, as its path from
// `root`: { segment } for a file or a link where a folder belongs, { problem } for a read that failed for any other
// reason than the path being absent, and neither when every part of it is a directory or absent.
// Every part, not the last alone: `.claude/agents` may be a real directory under a `.claude` that is a link to a
// personal configuration folder, and every read below follows that link, so a check of the leaf alone would read one
// person's private definitions and copy them into files a project is told to commit.
export function blockingSegment(root, directory) {
  let at = root;
  for (const part of directory.split('/')) {
    at = path.join(at, part);
    const relative = path.relative(root, at);
    let info;
    try {
      info = stat(at);
    } catch (error) {
      return { problem: `${relative}: cannot be read (${error.code ?? 'unreadable'})` };
    }
    if (info && !info.isDirectory()) return { segment: relative };
  }
  return {};
}

// Refuses `directory` under `root` when something that is not a directory holds its name, or the name of a folder above
// it, so a write below it never follows a file or a link where a folder belongs.
export function checkDirectory(root, directory) {
  const { segment, problem } = blockingSegment(root, directory);
  if (problem) throw new Error(problem);
  if (segment) throw new Error(`${segment}: expected a regular directory`);
}

// The checkout the command runs in: { root, gitDir }. `command` is the caller's own name, such as `aidrian agents`, so
// a refusal in a scrollback of several commands says which one refused.
export function checkout(command = 'this command') {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: withoutPathspecSettings() };
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], options).trimEnd();
    const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], options).trimEnd();
    return { root, gitDir };
  } catch {
    throw new Error(`Run ${command} inside a Git checkout`);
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
