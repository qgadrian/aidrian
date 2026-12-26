// Whether the `core.hooksPath` this checkout is configured with names a folder that is there (#1265).
//
// Git resolves a relative `core.hooksPath` against the top of the working tree, and never follows a `.git` file's gitdir
// pointer, so `.git/hooks` names a folder in the main checkout and nothing at all in a linked worktree, where `.git` is a
// file. A hooks path that names nothing is no error to git: it starts no hook, says nothing, and every commit under it
// succeeds, with no guard of any kind run. `aidrian check` names that path instead, as a reader that cannot read is named.

import { existsSync } from 'node:fs';
import path from 'node:path';

import { gitFolders, runGit } from './git.mjs';

// The `core.hooksPath` a commit in `root`'s checkout would run hooks from, as git expands and resolves it, or null when
// none is set outside this read's own command line or git cannot answer. Every read the plugin makes carries
// `-c core.hooksPath=/dev/null` (git.mjs GATE_CONFIG), which a session's own commit does not, so the `command` scope is
// this read's, never the checkout's; of what is left, git takes the last.
function configuredPath(root) {
  const read = runGit(['config', '--type=path', '--get-all', '--show-scope', '-z', 'core.hooksPath'], root);
  if (read.status !== 0) return null;
  const fields = read.stdout.split('\0');
  const values = [];
  for (let at = 0; at + 1 < fields.length; at += 2) if (fields[at] !== 'command') values.push(fields[at + 1]);
  const value = values.at(-1);
  if (!value) return null;
  if (path.isAbsolute(value)) return value;
  // `--type=path` expands a leading `~` or `~user`, so an unexpanded one is a home git could not find: no claim about it.
  if (value.startsWith('~')) return null;
  const top = gitFolders(root)?.top;
  return top === undefined ? null : path.resolve(top, value);
}

// The problem with this checkout's hooks path: a configured one whose folder is not there, named by the path git looks
// at. Null when it is there, when none is configured, and when git cannot answer: none of those is a path to refuse, and
// a configured path that is absent is never reported as no path configured at all.
export function hooksPathProblem(root) {
  const hooks = configuredPath(root);
  if (hooks === null || existsSync(hooks)) return null;
  return `core.hooksPath is set to ${hooks}, which is not there: git starts no hook from this checkout and says nothing about it, so every commit here succeeds with no git hook run. Set core.hooksPath to a folder that is there, by absolute path, or unset it for the checkout's own hooks folder.`;
}
