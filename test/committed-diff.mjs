// The two commits a guard over committed test modules compares, and how it reports a read it could not make. Locally
// that is HEAD against the merge base with `refs/remotes/origin/main`; in GitHub Actions it is the checked-out commit
// against its first parent, since release can check out a newer main than the event names, and a pull request needs the
// merge commit with both parents. Two guards read the same pair (test/test-process-growth.test.mjs,
// test/verification-loss.test.mjs), and those per-event rules are subtle enough that one reader serves both rather than
// each keeping its own copy.

import { runGit } from '../plugins/aidrian/lib/git.mjs';
import { mergeBase, parents, resolve } from '../plugins/aidrian/lib/review/diff.mjs';

export const REMOTE = 'refs/remotes/origin/main';

// Only bounded locations and names reach the runner, never arguments, proof text or Git stderr.
export const display = (text) => text.slice(0, 160).replace(/[^\p{L}\p{N}_$./-]/gu, '?');

// The reads of the guard named `what`, whose name every failure carries, and whose verdict `command` reads again:
// `required`, a read that must answer, `commits`, the pair to compare, and `statement`, what a failing run says. An
// unreadable input fails the guard; it never passes as an empty comparison.
export function committedReads(what, command) {
  function required(label, read) {
    try {
      const result = read();
      if (result != null) return result;
    } catch {
      // The diff helpers can throw with the full Git command and stderr, or return null.
    }
    throw new Error(`Cannot read ${label} for the ${what} check. Check the local Git history.`);
  }

  function comparisonBase(root, head, env) {
    if (env.GITHUB_ACTIONS !== 'true') return required(`merge base with ${REMOTE}`, () => mergeBase(root, REMOTE, head));
    // Release can check out a newer main than the triggering event. Only the checked-out commit matters.
    const [first, second] = required('HEAD parents', () => parents(root, head));
    if (!first) throw new Error(`The ${what} check needs the first parent of HEAD. Check out full history.`);
    if (env.GITHUB_EVENT_NAME === 'pull_request' && !second) {
      throw new Error(`The ${what} check needs the pull request merge commit with both parents.`);
    }
    return first;
  }

  // `{ from, head }`: the commit the change is read against, and the commit being checked.
  function commits(root, env) {
    const head = required('HEAD', () => resolve(root, 'HEAD'));
    return { from: comparisonBase(root, head, env), head };
  }

  // What a failing run says. Each line of `problems` belongs to a committed module, which is not the file on disk: a
  // session that has already put back what a guard flags, or has just changed a file it has not committed, reads a
  // verdict about another tree, so the message names the commit it is about and the command that reads it again. Every
  // guard over committed modules says it, since every one of them misleads the same way.
  function statement(head, problems) {
    const sites = problems.length === 1 ? '1 site' : `${problems.length} sites`;
    return [
      `Committed tests at ${display(head)}, not the working tree: ${sites}.`,
      ...problems.slice(0, 20),
      `Each line above is the committed module at ${display(head)}. Commit the test changes, then read the verdict again with`,
      command,
    ].join('\n');
  }

  return { required, comparisonBase, commits, statement };
}

// A read of committed text costs one git process a commit's listing and one for every object together, however many
// files the change touches: a mechanical edit across hundreds of modules costs what an edit across two does, where one
// call a file would put a repository-wide import move over the child-process budget on these reads alone.
//
// Nothing is asked for by path. `git ls-tree -r -z` names every object of a folder at one commit, with each record
// ended by a NUL, so a path that holds a newline stays one record; `git cat-file --batch` is then asked for object
// ids, which are hex, so its line-ended records are unambiguous whatever the paths were. Asking `cat-file` for
// `<commit>:<path>` instead would need `-Z` to frame a path that holds a newline, and that is git 2.42, newer than the
// git of a Linux release this repository still supports.
const BATCH = { timeout: 60_000, maxBuffer: 256 * 1024 * 1024, encoding: 'buffer' };
const OID = /^[0-9a-f]{40,64}$/u;

// Every object under `folder` at `commit`, as a Map of path to `{ mode, type, oid }`. Null for a read git did not
// answer: a caller must not read that as an empty folder. A record git did not frame as `<mode> <type> <oid>\t<path>`
// is no answer either, and neither is a listing whose paths do not stay apart once read as text: two names a file
// system kept apart can decode to one key, where the second would answer for the first and hide what the first lost.
export function treeAt(root, commit, folder) {
  // process-proof: git alone names the objects of a commit, and this one call names every one of them under a folder.
  const { status, stdout } = runGit(['ls-tree', '-r', '-z', commit, '--', folder], root, BATCH);
  if (status !== 0 || !Buffer.isBuffer(stdout)) return null;
  const found = new Map();
  for (const record of stdout.toString('utf8').split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    if (tab === -1 || !OID.test(oid ?? '') || found.has(record.slice(tab + 1))) return null;
    found.set(record.slice(tab + 1), { mode, type, oid });
  }
  return found;
}

// The text of each blob id in `oids`, as a Map, in one git process. Null for a read git did not answer. The output is
// read as bytes, since each record's size is in bytes and a test module holds characters that are more than one byte,
// and every byte must be accounted for: the records are read by position, so output that does not end exactly where the
// last record ends is not read at all.
export function blobsByOid(root, oids) {
  if (oids.length === 0) return new Map();
  if (oids.some((oid) => !OID.test(oid))) return null;
  // The list goes in as bytes: with `encoding: 'buffer'`, git's output comes back as bytes and so must its input.
  const input = Buffer.from(`${oids.join('\n')}\n`, 'utf8');
  // process-proof: only git reads a committed blob, and this one call is what keeps a whole guard to one process a read.
  const { status, stdout } = runGit(['cat-file', '--batch'], root, { ...BATCH, input });
  if (status !== 0 || !Buffer.isBuffer(stdout)) return null;
  const found = new Map();
  let at = 0;
  for (const oid of oids) {
    const end = stdout.indexOf(0x0a, at);
    if (end === -1) return null;
    const [id, type, size] = stdout.toString('utf8', at, end).split(' ');
    at = end + 1;
    const bytes = Number(size);
    // The record has to name this object and end exactly where its own size says, or the output is not this list's answer.
    if (id !== oid || !Number.isSafeInteger(bytes) || bytes < 0 || at + bytes >= stdout.length || stdout[at + bytes] !== 0x0a) return null;
    found.set(oid, type === 'blob' ? stdout.toString('utf8', at, at + bytes) : '');
    at += bytes + 1;
  }
  return at === stdout.length ? found : null;
}
