// The session's pull request ledger, `<state>/sessions/<session id>/prs.jsonl` (docs/hooks.md#session-ledger): one row a
// change request a session's shell call creates, pushes a branch of, or acts on. Display data only: no hook, gate, skill,
// or agent decides anything from it. scripts/hook-bash-post.mjs writes it after each shell call that succeeded.
//
// This file names no forge. A forge's reader of its own command comes in the `readers` table, keyed by its adapter's
// id; the adapter, from forgeFor, gives that id, its `hosts`, and `changeRef`, the one shape check of a ref. What is
// read here is git's, which is no forge: what a push recorded (lib/git-push.mjs), and the remotes and the branch of the
// folder a call ran in. A row is `{ at, agentId, kind, forge, host, path, number, branch, cwd }`, with no raw URL, command text, or
// output, and every field checked first, so no row exceeds a fixed size. `aidrian session snapshot` reads it back:
// readLedger, then sessionRefs, then resolveSelection through the adapter's one batched read, cached, and shownChanges.
// It holds both the writer and the reader of the one ledger, so the hook's forge-seam test reads a single file.

import { accessSync, constants, lstatSync, statSync } from 'node:fs';
import path from 'node:path';

import { remoteIdentity } from './forges/index.mjs';
import { isRefName, runGit } from './git.mjs';
import { changesGitTarget, isPush, pushedRefs } from './git-push.mjs';
import { SESSION_ID } from './handoff-markers.mjs';
import { hasHidden } from './hidden-text.mjs';
import { SHA_FULL } from './review/state.mjs';
import { appendRows, readRows } from './session-rows.mjs';
import { changesVariable, commandLines, lexCommand, lexPipeline, readGit, readInvocation, shellRedirections, walkCommands } from './shell-lex.mjs';

// The ledger's name in the session folder (lib/session-folder.mjs APPENDED_FILES).
export const LEDGER = 'prs.jsonl';
// The largest the ledger grows. The snapshot and the writer read at most this much of it, from its end. A write that
// would pass it, or finds the ledger past it, compacts the ledger first, keeping the newest rows within half of it.
export const LEDGER_MAX_BYTES = 256 * 1024;
// How much of a call's output is read, from its end, for the links a create prints.
export const OUTPUT_TAIL = 64 * 1024;
// The most folders one call has git read, and the most rows it writes.
export const MAX_FOLDERS = 8;
export const MAX_ROWS = 32;
// The most change requests the snapshot shows, each a ref of the ledger, a number or a branch, counted before branches
// resolve, so a branch with no change request uses one. The forge's batched read takes as many at most.
export const MAX_REFS = 25;
const CWD_MAX_BYTES = 1024;
const CHANGES_DIRECTORY = new Set(['cd', 'pushd', 'popd']);

// What git says of a folder, read once each and for MAX_FOLDERS folders at most: from one `git config` read, its remotes
// by name, each `{ fetch, push }` as remoteIdentity reads the first `remote.<name>.url` and the first
// `remote.<name>.pushurl`, null for one it cannot read or that git reads as a path on this machine, such as a `file:`
// URL or `archive/widgets`, and absent for none, and
// each branch's `merge`; the current branch; and the remote-tracking refs a push updated to the folder's HEAD commit,
// which one `git rev-parse HEAD` reads (pushedRefs), in the git common dir one `git rev-parse --git-common-dir` names.
// A key git keeps one value of takes its last, as git does. No value of the ledger reaches git's argv.
// SHORTCUT: a `url.<base>.insteadOf` or `pushInsteadOf` rewrite in the folder's config is not applied, so a rewritten
// remote records the URL as written. Enough for display data; applying git's rewrite rules here would replace it.
// `mapped` is whether any key is set that may give gh another head or base than the folder's one remote and branch: a
// push mapping, a fetch refspec other than a remote's default, a `push.default` other than `simple` or `current`, or
// the default repository `gh repo set-default` records, or a `url.<base>.insteadOf` or `pushInsteadOf` rewrite, which
// gh applies to a remote and this reader does not. A create's branch row with no `-R` or GH_REPO needs none set.
// The writer's read (folderReader) takes those keys too; a reader of the remotes alone (remoteRepos, remoteRepository)
// asks for REMOTE_KEYS, the remotes' URLs and branches' `merge`, and nothing more.
const CONFIG_KEYS = '^(remote\\..*\\.(url|pushurl|push|fetch|gh-resolved)|branch\\..*\\.(merge|pushremote)|remote\\.pushdefault|push\\.default|url\\..*\\.(insteadof|pushinsteadof))$';
const REMOTE_KEYS = '^(remote\\..*\\.(url|pushurl)|branch\\..*\\.merge)$';
const MAPPING = /^(remote\.[^ ]+\.(push|gh-resolved)|branch\.[^ ]+\.pushremote|remote\.pushdefault|url\..+\.(insteadof|pushinsteadof)) /u;
const mapsHead = (line) => {
  if (MAPPING.test(line)) return true;
  const fetch = /^remote\.([^ ]+)\.fetch (.*)$/u.exec(line);
  if (fetch) return fetch[2] !== `+refs/heads/*:refs/remotes/${fetch[1]}/*` && fetch[2] !== `refs/heads/*:refs/remotes/${fetch[1]}/*`;
  const push = /^push\.default (.*)$/u.exec(line);
  return push !== null && push[1] !== 'simple' && push[1] !== 'current';
};
function readConfig(stdout) {
  const config = { remotes: new Map(), branches: new Map(), mapped: false };
  for (const line of stdout.split('\n')) {
    if (mapsHead(line)) config.mapped = true;
    const remote = /^remote\.([^ ]+)\.(url|pushurl) (.*)$/u.exec(line);
    const branch = /^branch\.([^ ]+)\.merge (.*)$/u.exec(line);
    if (remote) {
      const each = config.remotes.get(remote[1]) ?? {};
      const key = remote[2] === 'url' ? 'fetch' : 'push';
      if (!Object.hasOwn(each, key)) each[key] = remoteIdentity(remote[3]);
      config.remotes.set(remote[1], each);
    } else if (branch) config.branches.set(branch[1], { merge: branch[2] });
  }
  return config;
}
// A config git could not read: its mapping is unknown, so it reads as mapped.
const NO_CONFIG = Object.freeze({ remotes: new Map(), branches: new Map(), mapped: true });
function folderReader(read) {
  const configs = new Map();
  const branches = new Map();
  const pushes = new Map();
  const readable = (folder) => configs.has(folder) || configs.size < MAX_FOLDERS;
  const configOf = (folder) => {
    if (!readable(folder)) return NO_CONFIG;
    if (!configs.has(folder)) {
      const { status, stdout } = read(['config', '--get-regexp', CONFIG_KEYS], folder);
      configs.set(folder, status === 0 ? readConfig(stdout) : NO_CONFIG);
    }
    return configs.get(folder);
  };
  const branchOf = (folder) => {
    if (!readable(folder)) return null;
    configOf(folder);
    if (!branches.has(folder)) {
      // The full ref, its `refs/heads/` taken off, as gh reads the branch: `--short` gives `heads/<name>` when a tag or
      // another ref shares the name. Anything else, such as a detached HEAD, is no branch.
      const { status, stdout } = read(['symbolic-ref', '-q', 'HEAD'], folder);
      const ref = status === 0 ? stdout.trim() : '';
      branches.set(folder, ref.startsWith('refs/heads/') && ref.length > 'refs/heads/'.length ? ref.slice('refs/heads/'.length) : null);
    }
    return branches.get(folder);
  };
  const pushedOf = (folder, now) => {
    if (!readable(folder)) return [];
    configOf(folder);
    if (!pushes.has(folder)) {
      const { status, stdout } = read(['rev-parse', '--git-common-dir'], folder);
      const common = status === 0 ? stdout.replace(/\n$/u, '') : '';
      const head = common === '' ? null : read(['rev-parse', 'HEAD'], folder);
      pushes.set(folder, head?.status === 0 ? pushedRefs(path.resolve(folder, common), head.stdout.trim(), now) : []);
    }
    return pushes.get(folder);
  };
  return { config: configOf, remotes: (folder) => configOf(folder).remotes, branch: branchOf, pushed: pushedOf };
}

// The repositories the remotes of `folder` name, each remote's `url` and `pushurl` as readConfig reads them, from one
// `git config --get-regexp` with constant arguments, distinct, as `{ host, path }`; [] when git finds no key, and null
// when the read fails. A remote git reads as a folder on disk names none. `read` runs git, which a test may replace.
export function remoteRepos(folder, read = runGit) {
  const { status, stdout } = read(['config', '--get-regexp', REMOTE_KEYS], folder);
  if (status === 1 && stdout === '') return [];
  if (status !== 0) return null;
  const out = [];
  for (const { fetch = null, push = null } of readConfig(stdout).remotes.values()) {
    for (const repo of [fetch, push]) if (repo && !out.some((each) => sameRepo(each, repo))) out.push({ host: repo.host, path: repo.path });
  }
  return out;
}

// The repository the remote `name` of `folder` fetches from, `{ host, path }`, read as remoteRepos reads every remote,
// from the same `git config --get-regexp` with constant arguments, so a writer that records it and a reader that
// compares it with remoteRepos spell it alike, with no `url.<base>.insteadOf` rewrite on either side; null for none or
// a failed read. `read` runs git, which a test may replace.
export function remoteRepository(folder, name, read = runGit) {
  const { status, stdout } = read(['config', '--get-regexp', REMOTE_KEYS], folder);
  const repo = status === 0 ? readConfig(stdout).remotes.get(name)?.fetch ?? null : null;
  return repo && { host: repo.host, path: repo.path };
}

const sameRepo = (a, b) => Boolean(a && b) && a.host === b.host && a.path === b.path;

// The distinct repositories on a host in `hosts` that the remotes of `folder` fetch from.
function declaredRepos(folders, folder, hosts) {
  const out = [];
  for (const { fetch = null } of folders.remotes(folder).values()) {
    if (fetch && hosts.includes(fetch.host) && !out.some((each) => sameRepo(each, fetch))) out.push(fetch);
  }
  return out;
}

// A push's rows: each remote-tracking ref git recorded a push of the HEAD commit of `folder` to (pushedRefs) in its git
// common dir, on the repository its remote pushes to, the configured remote whose name, then `/`, starts the ref's path,
// the longest such: its push URL when one is set, so a push URL that names none records nothing, else its URL.
function pushedRows(folder, folders, now) {
  const remotes = folders.remotes(folder);
  return folders.pushed(folder, now).flatMap((ref) => {
    const name = [...remotes.keys()].filter((each) => ref.startsWith(`${each}/`)).sort((a, b) => b.length - a.length)[0];
    const remote = name === undefined ? {} : remotes.get(name);
    const repo = (Object.hasOwn(remote, 'push') ? remote.push : remote.fetch) ?? null;
    return repo ? [{ kind: 'pushed', repo, number: null, branch: ref.slice(name.length + 1), cwd: folder }] : [];
  });
}

// A touched call's row: a link names its repository; anything else takes the repository `-R` or GH_REPO names, else the
// one repository on a declared host the folder's remotes name, and none when they name several. An owner on a branch
// target puts its head in that owner's repository (the reader's headRepository). No target is the folder's current
// branch, or the change request the reader's checkedOutChange reads from its `branch.<name>.merge`.
function touchedRows(call, folder, folders, hosts, reader) {
  const { target } = call;
  const declared = declaredRepos(folders, folder, hosts);
  const base = target?.repo ?? call.repo ?? (declared.length === 1 ? declared[0] : null);
  if (!base || (target?.owner && !reader.headRepository)) return [];
  if (target !== null) {
    const repo = target.owner ? reader.headRepository(base, target.owner) : base;
    return [{ kind: 'touched', repo, number: target.number ?? null, branch: target.branch ?? null, cwd: folder }];
  }
  const branch = folders.branch(folder);
  if (!branch) return [];
  const number = reader.checkedOutChange?.(folders.config(folder).branches.get(branch)?.merge) ?? null;
  return [{ kind: 'touched', repo: base, number, branch: number === null ? branch : null, cwd: folder }];
}

// A create's rows: each link its output holds whose repository is the one `-R` or GH_REPO names, else one of the
// repositories on a declared host the folder's remotes name.
function createdRows(call, folder, folders, hosts, links) {
  const allowed = call.repo ? [call.repo] : declaredRepos(folders, folder, hosts);
  return links().filter(({ repo }) => allowed.some((each) => sameRepo(each, repo)))
    .map(({ repo, number }) => ({ kind: 'created', repo, number, branch: null, cwd: folder }));
}

// Whether the walked command `entry` is the line `command`'s sole command, run by the shell itself, so the line's exit
// is its own: the line is one segment, ended by nothing, `;`, or a newline, whose first word is, as written, the
// program the forge's reader reads (its `isProgram`). So a pipe, `||`, `&&`, `&`, `!`, braces, a subshell, a leading
// assignment, a `cd`, and any wrapper or keyword, such as `env`, `sh -c`, `xargs`, `command`, `coproc`, or `repeat`,
// gives false.
function soleCommand(entry, command, isProgram) {
  const { segments, separators } = lexPipeline(command);
  if (segments.length !== 1 || entry.line !== command || ![null, ';', '\n'].includes(separators[0] ?? null)) return false;
  const [first] = segments[0];
  return typeof isProgram === 'function' && first !== undefined && isProgram(first.text) && !first.dynamic && !first.paren;
}

// A create's row when its output links none it may record: its head, which the snapshot resolves to its pull request.
// Only for a create the host saw finish with exit 0 that is the line's sole command (soleCommand), and that the forge's
// reader says submits plainly, with a head it can read (`head` false when it does not).
// Its base repository is the one `-R` or GH_REPO names, else the one repository on a declared host in the folder's
// remotes, with no key set that may give gh another (`mapped`). A head `--head` names is that branch of the base.
// With none, gh takes the branch the current one pushes to or tracks, so the current branch is recorded only with no
// `-R` or GH_REPO, as the base from the remotes, and a branch that tracks nothing or the branch of its own name.
// Anything else records nothing.
function createdBranchRows(call, entry, folder, context) {
  const { folders, forge, reader, command, exitZero } = context;
  const { head } = call;
  if (exitZero !== true || head === false || !soleCommand(entry, command, reader.isProgram)) return [];
  const declared = declaredRepos(folders, folder, forge.hosts);
  const config = folders.config(folder);
  const fromRemotes = declared.length === 1 && !config.mapped ? declared[0] : null;
  if (head === null) {
    const branch = folders.branch(folder);
    const merge = branch ? config.branches.get(branch)?.merge : undefined;
    if (!branch || call.repo || !fromRemotes) return [];
    if (merge !== undefined && merge !== `refs/heads/${branch}`) return [];
    return [{ kind: 'created', repo: fromRemotes, number: null, branch, cwd: folder }];
  }
  const base = call.repo ?? fromRemotes;
  return base ? [{ kind: 'created', repo: base, number: null, branch: head.branch, cwd: folder }] : [];
}

// The bounded tail of a call's output, its first line dropped when the cut fell inside it.
export function outputTail(output) {
  if (output.length <= OUTPUT_TAIL) return output;
  const tail = output.slice(-OUTPUT_TAIL);
  return output[output.length - OUTPUT_TAIL - 1] === '\n' ? tail : tail.slice(tail.indexOf('\n') + 1);
}

// Whether readInvocation's invocation is `program`, run plain or by `builtin`, as `builtin cd /x` is.
const runs = ({ program, args = [] }, names) => names.has(program) || (program === 'builtin' && names.has(args[0]?.text));
// Whether a command line, or any line it runs, changes directory anywhere.
const changesDirectory = (lines) => lines.some((line) => lexCommand(line).some((segment) => runs(readInvocation(segment), CHANGES_DIRECTORY)));
// A shell file read into this shell may set any variable.
const SOURCES = new Set(['source', '.']);

// Whether a plain `cd` to `folder` (shell-lex.mjs plainCd) cannot fail: it is a directory this process may search, read just after the call. So a
// leading `cd <folder>` that `;` or a newline ends moved the call, as one `&&` ends does; after one that failed, the
// commands ran in the old folder, which this reads as no directory to enter, and the call records nothing.
const enters = (folder) => {
  try {
    accessSync(folder, constants.X_OK);
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
};

// The folder each command of `command` runs in, in walk order, under either reading of a payload's `cwd`, the folder the
// line started in or the one it ended in: the folder an absolute leading `cd`, `git -C`, or `env -C` names, the `cd`
// ended by `&&`, or by `;` or a newline when it cannot fail (enters). If no command changes the shell's directory,
// the payload's `cwd` also resolves per-command relative directory overrides such as `env -C`; else null.
export function knownFolders(command, cwd, fromCwd) {
  const named = walkCommands(command, null, { enters, physicalOverrides: true });
  const moved = changesDirectory([...new Set([command, ...fromCwd.map((entry) => entry.line)])].flatMap(commandLines));
  const based = moved ? [] : walkCommands(command, cwd, { physicalOverrides: true });
  return named.map((entry, at) => {
    if (entry.folder !== null) return entry.folder;
    return moved ? null : based[at]?.folder ?? null;
  });
}

// Whether a walked command runs bare variable assignments alone, which print nothing.
export const assigns = ({ invocation }) => !invocation.program && (invocation.args ?? []).length === 0;

// Whether the output of the line `command`, its walked `entries`, is the create `entry`'s alone: the line's own commands
// are bare variable assignments and then `entry`, last (a `cd` the walk leaves out), and every other command the walk
// found runs inside a substitution, whose output the shell captures, as a `cat` with no redirection, such as the heredoc
// of a `--body "$(cat <<'EOF' … EOF)"`. Any other command on the line could print a link.
export function printsAlone(entries, entry, command) {
  const own = entries.filter(({ line }) => line === command);
  return own.at(-1) === entry && own.slice(0, -1).every(assigns)
    && entries.every((each) => each.line === command || (each.invocation.program === 'cat' && shellRedirections(each.segment).length === 0));
}

// Whether a row's folder is absolute, within CWD_MAX_BYTES, with no hidden character: the ledger's check, and the links' (lib/session-links.mjs).
export const validCwd = (cwd) => typeof cwd === 'string' && path.isAbsolute(cwd) && Buffer.byteLength(cwd) <= CWD_MAX_BYTES && !hasHidden(cwd);

// Whether a walked command moves its folder's HEAD to another branch: `git checkout`, `git switch`, or `git worktree add`.
const HEAD_MOVES = new Set(['checkout', 'switch']);
const movesHead = ({ segment }) => {
  const git = readGit(segment);
  return HEAD_MOVES.has(git?.subcommand) || (git?.subcommand === 'worktree' && git.rest[0]?.text === 'add');
};

// The rows of the walked command `entry`, the line's `index`th, before their checks. A touched call with no target
// records nothing when a command after it on the line moves HEAD (movesHead), since the branch read after the line
// may not be the one it acted on.
function entryRows(entry, index, folder, context) {
  const { folders, forge, reader, env, links, changers } = context;
  if (isPush(entry)) return pushedRows(folder, folders, context.now);
  if (changers.some((other) => other !== entry)) return [];
  const call = reader.readCall(entry.invocation, env);
  if (call?.kind === 'created') {
    const linked = printsAlone(context.entries, entry, context.command) ? createdRows(call, folder, folders, forge.hosts, links) : [];
    return linked.length ? linked : createdBranchRows(call, entry, folder, context);
  }
  if (call?.kind === 'touched') return call.target === null && index < context.lastHeadMove ? [] : touchedRows(call, folder, folders, forge.hosts, reader);
  return [];
}

// The ledger rows of one shell call that succeeded, every field checked, duplicates once, MAX_ROWS at most: `command`
// its text, `cwd` the payload's folder, `output` what it printed as the host's adapter reads it (null when unreadable:
// no numbered created row, though `exitZero` may still allow a branch row), `env` the hook's environment, `forge` the adapter forgeFor gives, and `readers` the table of forge
// readers by id, each with `readCall(invocation, env)`, `createdChanges(output)`, `isProgram(word)`, whether a word
// names the program its command is run by (soleCommand), and `variables`, the environment
// names its command reads. A line that changes a variable git reads its repository or config from, or reads a shell
// file into the shell (`source`, `.`), which may set any, records nothing.
// `exitZero` is whether the host reported the line finished with exit 0, which a create's branch row needs
// (createdBranchRows), whatever `output` holds.
// `read` runs git, which a test may replace, and `now` is the time a push's record is read against (PUSH_WINDOW_MS).
export function ledgerRows({ command, cwd, output = null, exitZero = false, env = {}, forge, readers, agentId = null, at = new Date().toISOString(), now = Date.now(), read = runGit }) {
  const reader = forge && Object.hasOwn(readers ?? {}, forge.id) ? readers[forge.id] : null;
  if (typeof command !== 'string' || typeof cwd !== 'string' || !reader || !Array.isArray(forge.hosts)) return [];
  const entries = walkCommands(command, cwd);
  if (entries.some(({ invocation }) => changesGitTarget(invocation) || runs(invocation, SOURCES))) return [];
  const folders = folderReader(read);
  let links = null;
  // The commands that may change a variable the reader's command reads: one pass, so a long line costs linear time.
  const variables = reader.variables ?? [];
  const changers = entries.filter(({ invocation }) => variables.some((name) => changesVariable(invocation, name)));
  const context = { folders, forge, reader, env, changers, entries, command, now, exitZero, lastHeadMove: entries.findLastIndex(movesHead), links: () => (links ??= typeof output === 'string' ? reader.createdChanges(outputTail(output)) : []) };
  const known = knownFolders(command, cwd, entries);
  const found = entries.flatMap((entry, index) => (known[index] ? entryRows(entry, index, known[index], context) : []));
  const agent = typeof agentId === 'string' && SESSION_ID.test(agentId) ? agentId : null;
  const rows = found.filter(({ repo, number, branch, cwd: folder }) => forge.changeRef({ host: repo.host, path: repo.path, number, branch }) !== null && validCwd(folder))
    .map(({ kind, repo, number, branch, cwd: folder }) => ({ at, agentId: agent, kind, forge: forge.id, host: repo.host, path: repo.path, number, branch, cwd: folder }));
  return [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()].slice(0, MAX_ROWS);
}

// The fields that say what a row records, so a repeat within REPEAT_WINDOW_MS adds none: all but `at` and `agentId`.
const rowKey = ({ kind, forge, host, path: repoPath, number, branch, cwd }) => JSON.stringify([kind, forge, host, repoPath, number, branch, cwd]);
// The change request a row names, as sessionRefs dedupes them: its repository and number, else its repository and branch.
const rowRef = ({ forge, host, path: repoPath, number = null, branch = null }) => JSON.stringify(number === null ? [forge, host, repoPath, null, branch] : [forge, host, repoPath, number, null]);
const parsedLine = (line) => {
  try {
    const row = JSON.parse(line);
    return { key: rowKey(row), ref: rowRef(row), at: typeof row.at === 'string' ? Date.parse(row.at) : Number.NaN };
  } catch {
    return null;
  }
};
// How long a row the ledger holds keeps the same call from writing it again, as a hook run on every shell call may.
// Past it, a repeat is written with its new time, so the change request it names shows as acted on last.
export const REPEAT_WINDOW_MS = 60_000;

// The key of each change request's newest row (rowRef) among the ledger's rows written within REPEAT_WINDOW_MS of `at`,
// read from its newest line back to the first older than that, since rows are appended in time order.
function newestKeys(lines, at) {
  const keys = new Map();
  if (!Number.isFinite(at)) return keys;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = parsedLine(lines[index]);
    if (line === null || !Number.isFinite(line.at)) continue;
    if (at - line.at >= REPEAT_WINDOW_MS) break;
    if (Math.abs(at - line.at) < REPEAT_WINDOW_MS && !keys.has(line.ref)) keys.set(line.ref, line.key);
  }
  return keys;
}
const isFolder = (folder) => {
  try {
    return lstatSync(folder).isDirectory();
  } catch {
    return false;
  }
};

// Writes `rows`, MAX_ROWS at most, to the ledger in `folder`, which sessionFolder gave, as lib/session-folder.mjs reads
// and writes it: a row whose cwd is no folder on disk, or whose fields the newest row of its change request holds when
// that row was written within REPEAT_WINDOW_MS of its `at`, is left out; any other repeat is written with its new time,
// so its ref is shown first again, ranked by its newest kind, and stays shown while newer ones come. The rest are
// appended; when the ledger is already past LEDGER_MAX_BYTES, as an older writer could leave it, or the append would
// pass it, the ledger is rewritten through a temporary file and a rename with the newest rows of that tail that fit in
// half of it, then these, so the newest always show. Nothing is written when the ledger cannot be read as the session
// folder's rules allow. Returns whether it wrote. Never throws. The append and the compaction are lib/session-rows.mjs
// appendRows', which runs each write as one step no other writer of the ledger runs beside, within its limits there;
// this one decides the repeats from the lines it read.
export function appendLedger(folder, rows, options = {}) {
  if (!Array.isArray(rows)) return false;
  const select = (lines, taken) => {
    const newest = newestKeys(lines, typeof taken[0]?.at === 'string' ? Date.parse(taken[0].at) : Number.NaN);
    return taken.filter((row) => {
      const key = rowKey(row);
      if (newest.get(rowRef(row)) === key || !isFolder(row.cwd)) return false;
      newest.set(rowRef(row), key);
      return true;
    });
  };
  return appendRows(folder, LEDGER, rows.slice(0, MAX_ROWS), { ...options, maxBytes: LEDGER_MAX_BYTES, select });
}

const KINDS = new Set(['created', 'pushed', 'touched']);
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u;
const PATH_MAX_BYTES = 1024;

// The ledger's rows in `folder`, oldest first, read no-follow from its last LEDGER_MAX_BYTES: a first line the cut fell
// inside and a last line still being written are dropped, and so is a line that is no row object. Null when the ledger
// cannot be read as the session folder's rules allow, such as a named pipe or a symlink there.
export const readLedger = (folder, options = {}) => readRows(folder, LEDGER, { ...options, maxBytes: LEDGER_MAX_BYTES });

const isNumber = (number) => number === null || (Number.isSafeInteger(number) && number > 0);
const isBranch = (branch) => branch === null || (isRefName(branch) && !hasHidden(branch));
const isRepoPath = (repoPath) => typeof repoPath === 'string' && repoPath !== '' && Buffer.byteLength(repoPath) <= PATH_MAX_BYTES && !hasHidden(repoPath);
// Whether `host` and `path` name a repository as the snapshot's own checks take one: a host name and a path.
export const isRepository = (host, repoPath) => typeof host === 'string' && HOST_NAME.test(host) && isRepoPath(repoPath);
// Whether a row on a host no adapter declares passes the snapshot's own field checks before it is shown: a host name, a
// path, cwd absolute, a number a positive integer or none, a branch the ref-name check or none, and one of the two.
const isUnsupportedRow = ({ host, path: repoPath, number = null, branch = null, cwd }) => typeof host === 'string' && HOST_NAME.test(host)
  && isRepoPath(repoPath) && validCwd(cwd) && isNumber(number) && isBranch(branch) && (number !== null || branch !== null);
// The check of a ledger row under the adapter `forge`, which lib/session-links.mjs runs on each row of a ledger, the
// session's own and an earlier session's, before the tickets or any other reader takes it, and groupRefs too: a known
// kind and a time that parses; on a host the adapter declares, its own ref check (changeRef, which also bounds a number
// as its API takes one) and the cwd check; on any other host, isUnsupportedRow. So the tickets come only from rows the
// writer could have written.
export const ledgerRowCheck = (forge) => (row) => row !== null && typeof row === 'object' && KINDS.has(row.kind) && typeof row.at === 'string'
  && Number.isFinite(Date.parse(row.at)) && (Array.isArray(forge?.hosts) && forge.hosts.includes(row.host)
    ? forge.changeRef({ host: row.host, path: row.path, number: row.number ?? null, branch: row.branch ?? null }) !== null && validCwd(row.cwd)
    : isUnsupportedRow(row));

// The refs the snapshot shows from the ledger's `rows`: each row of a known kind with a time, on a host the adapter
// `forge` declares and whose fields pass its changeRef and the cwd check, or on another host and passing
// isUnsupportedRow; deduped by repository and number, else by repository and branch, touched rows as well as pushed;
// ordered by each ref's latest row, newest first, since one ref has rows of several kinds and folders; MAX_REFS at most.
// A branch's `rank` comes from the ref's newest row: 'open' for a touched row, whose `gh pr` call looked the branch up
// in the forge's own order, an open change request first, then the newest; 'own' for a created or pushed row, the
// forge user's own first (changesState). A number's is null.
// { refs, unsupported }: the refs `forge` reads, each `{ host, path, number, branch, rank }`, and the rest as rows of the
// change request's shape with `unsupported: true`, no forge, and null for all the forge would answer: they start no call.
// `ancestors`, an iterable of row groups, nearest first, as lib/session-links.mjs reads them, adds the refs of each group
// that no nearer one holds, newest first, each `inherited: true`, while there are fewer than MAX_REFS: no further group
// is read once there are. The session's own refs come first and fill the places first.
const RANKS = Object.freeze({ created: 'own', pushed: 'own', touched: 'open' });
export function sessionRefs(rows, forge, ancestors = []) {
  const held = new Map();
  const take = (group, inherited) => {
    for (const ref of groupRefs(group, forge)) if (held.size < MAX_REFS && !held.has(ref.key)) held.set(ref.key, { ...ref, inherited });
  };
  take(rows, false);
  const groups = ancestors[Symbol.iterator]();
  while (held.size < MAX_REFS) {
    const next = groups.next();
    if (next.done) break;
    take(next.value, true);
  }
  const chosen = [...held.values()];
  const mark = (ref, inherited) => (inherited ? { ...ref, inherited: true } : ref);
  return {
    refs: chosen.filter((ref) => ref.declared).map(({ host, path: repoPath, number, branch, rank, inherited }) => mark({ host, path: repoPath, number, branch, rank }, inherited)),
    unsupported: chosen.filter((ref) => !ref.declared).map(({ host, path: repo, number, inherited }) => mark({ host, repo, number, ...UNKNOWN, unsupported: true }, inherited)),
  };
}

// The refs of one group of rows, as sessionRefs reads them, newest first, MAX_REFS at most, each with its `key`.
function groupRefs(rows, forge) {
  const found = new Map();
  const check = ledgerRowCheck(forge);
  rows.forEach((row, index) => {
    const at = typeof row.at === 'string' ? Date.parse(row.at) : Number.NaN;
    if (!check(row)) return;
    const { host, path: repoPath, number = null, branch = null } = row;
    const declared = forge.hosts.includes(host);
    const key = JSON.stringify(number === null ? [host, repoPath, null, branch] : [host, repoPath, number, null]);
    const rank = number === null ? RANKS[row.kind] : null;
    const ref = found.get(key) ?? { key, host, path: repoPath, number, branch: number === null ? branch : null, rank, declared, at, index };
    found.set(key, { ...ref, at: Math.max(ref.at, at), index, rank: at >= ref.at ? rank : ref.rank });
  });
  return [...found.values()].sort((a, b) => b.at - a.at || b.index - a.index).slice(0, MAX_REFS);
}

// What a row on a host no adapter declares cannot know.
const UNKNOWN = Object.freeze({ title: null, url: null, isDraft: null, state: null, mergeable: null, reviewDecision: null, unresolvedThreads: null, checks: null, head: null, headBranch: null });

// A ref's key in the change requests' cache: every field the forge's answer for it depends on.
const refKey = ({ host, path: repoPath, number, branch, rank = null }) => JSON.stringify([host, repoPath, number, branch, rank]);
const REF_KEY_MAX_BYTES = 4096;

// The answer the cache keeps for `refs`, through the adapter's one batched read (changesState): `{ refs, rows }`, each
// ref's key and the change request it resolved to, or null. Throws what the read throws.
export function resolveSelection(forge, refs) {
  const rows = forge.changesState(refs.map(({ inherited, ...ref }) => ref));
  if (!Array.isArray(rows)) throw new Error('no rows');
  return { refs: refs.map(refKey), rows: refs.map((_, index) => (isChangeRow(rows[index]) ? rows[index] : null)) };
}

// `rows` less the nulls, and one entry for rows of the same change request, by the repository and number the forge
// answered: the first, the newest ref's, with the `closes` of every row of it, first's first, MAX_CLOSES at most. A
// forge may read a body under one ref and not another (the GitHub adapter's body budget), so a later row can hold keys
// the first lacks.
function distinctRows(rows) {
  const kept = new Map();
  for (const row of rows) {
    if (row === null) continue;
    const key = JSON.stringify([row.host, row.repo, row.number]);
    const first = kept.get(key);
    if (!first) kept.set(key, row);
    else if (Array.isArray(row.closes)) kept.set(key, { ...first, closes: [...new Set([...(first.closes ?? []), ...row.closes])].slice(0, MAX_CLOSES) });
  }
  return [...kept.values()];
}

// The change requests `refs` resolve to, one entry each (distinctRows), each with the `inherited` of the ref it
// answers, so a ref of the session's own, which comes first, wins over an inherited one. Throws what the read throws.
export const resolveChanges = (forge, refs) => distinctRows(withInherited(resolveSelection(forge, refs).rows, refs));
const withInherited = (rows, refs) => rows.map((row, index) => row && { ...row, inherited: refs[index].inherited === true });

// What the snapshot shows of the session's change requests, MAX_REFS at most: the cached answer `cache`, as
// resolveSelection gave it, for the refs `refs` still selects alone, newest first and one entry a change request, then
// the `unsupported` rows. A row is `stale: true` when `stale` says the cache is past its window, or when a selected
// ref has no answer in it, since the ledger moved on since the forge was read; the cache's own window refreshes it.
// When no selected ref has an answer in it, it throws, so the section shows as unavailable rather than as no change
// requests. Each row's `url` is the one the adapter `forge` takes for it (changeUrl), else null, so a cache never
// names a link. Every row holds `inherited`, the boolean of its ref, never the cache's: an inherited row shows only
// while its state is `open`, and an unsupported one, whose state nothing knows, shows.
export function shownChanges({ forge, refs, unsupported, cache, stale }) {
  const answers = new Map(cache.refs.map((key, index) => [key, cache.rows[index]]));
  const keys = refs.map(refKey);
  if (keys.length > 0 && !keys.some((key) => answers.has(key))) throw new Error('no answer for the selected refs');
  const behind = stale || keys.some((key) => !answers.has(key));
  const rows = distinctRows(withInherited(keys.map((key) => answers.get(key) ?? null), refs)).filter((row) => !row.inherited || row.state === 'open')
    .map((row) => ({ ...row, url: typeof forge?.changeUrl === 'function' ? forge.changeUrl(row) : null }));
  const others = unsupported.map((row) => ({ ...row, inherited: row.inherited === true }));
  return [...rows.map((row) => (behind ? { ...row, stale: true } : row)), ...others].slice(0, MAX_REFS);
}

const STATES = new Set(['open', 'closed', 'merged']);
const DECISIONS = new Set(['approved', 'changes_requested', 'review_required']);
const CHECKS = ['passed', 'failed', 'pending', 'skipped'];
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value) => typeof value === 'string' && value.length <= PATH_MAX_BYTES;
// A row's `closes`: absent, as a cache an older plugin wrote holds it, or at most MAX_CLOSES entries, each a forge's own
// issue number `#<n>` or a tracker-shaped key, so a tampered cache names no other text.
const MAX_CLOSES = 10;
const CLOSES_ENTRY = /^(?:#[1-9][0-9]{0,9}|[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,9})$/u;
const isCloses = (row) => !Object.hasOwn(row, 'closes')
  || (Array.isArray(row.closes) && row.closes.length <= MAX_CLOSES && row.closes.every((entry) => typeof entry === 'string' && CLOSES_ENTRY.test(entry)));
// A row's `head`, the change request's head commit: absent, as a cache an older plugin wrote holds it; null, which the
// adapter writes when the forge gives no string for it; or the commit, in the one full-commit shape the review record
// is read by (SHA_FULL in lib/review/state.mjs). The shape is the whole of what this gives, and not one spelling:
// SHA_FULL folds letter case and the comparison does not (sameCommit, `===` and `startsWith`), so an uppercase head
// beside a record's lowercase one reads as a head that moved. No forge adapter writes one — GitHub's `headRefOid` is a
// `GitObjectID!`, always lowercase — and that reading is the safe direction, a review called stale rather than current.
// Any other value is no head, and makes the row no row: a reader that tells a stale review from a current one by this
// commit must never take text of an unknown shape for the head, nor a null it cannot tell from a commit it could not read.
const isHead = (row) => !Object.hasOwn(row, 'head') || row.head === null || (typeof row.head === 'string' && SHA_FULL.test(row.head));
// A row's `headBranch`, the branch that head commit sits on: absent, as a cache an older plugin wrote holds it; null,
// which the adapter writes when the forge gives no string for it; or text within the row's own bound. Unlike `head`, an
// unreadable value here makes the row **no worse than a row with no branch**, never no row: a pull request resolves by
// its number, so dropping the whole row would take its state, its checks, and its ticket references with it because a
// branch name is unusual — git accepts `feat/👩‍💻`, whose zero-width joiner headBranchOf refuses. An unreadable `head`
// means the row itself cannot be trusted; an unreadable `headBranch` means only that no tie can be established, which
// is a `false` tie already.
const isHeadBranch = (row) => !Object.hasOwn(row, 'headBranch') || row.headBranch === null || isText(row.headBranch);

// The branch of `row` a reader may compare, or null where there is none to read: the branch in the one shape every
// reader of a branch here takes (isRefName) and with no hidden character, exactly as the ledger holds a worktree row's
// own branch (isWorktreeRow), so no spelling of a name git would refuse, and none that reads as another branch, ever
// reaches a comparison. Null — unknown, never a match — for an absent key, the adapter's null, and text of any other
// shape: this is the one field a plan and a pull request are tied by (lib/session-snapshot-review.mjs), so a reader
// comparing it with the branch a checkout is on takes no text of an unknown shape for a branch.
export const headBranchOf = (row) => (typeof row?.headBranch === 'string' && isRefName(row.headBranch) && !hasHidden(row.headBranch) ? row.headBranch : null);

// A row's `headRepo`, the repository that head branch lives in — the change request's own unless its head comes from a
// fork: absent, as a cache an older plugin wrote holds it; null, which the adapter writes when the forge names no
// repository for it; or text within the row's own bound. An unreadable value is unknown here too, never no row.
const isHeadRepo = (row) => !Object.hasOwn(row, 'headRepo') || row.headRepo === null || isText(row.headRepo);

// The repository of `row`'s head branch a reader may compare, or null where there is none to read: the path in the one
// shape a repository path is held in here (isRepoPath), so no spelling with a hidden character, which reads as another
// repository, reaches a comparison. Null — unknown, never a match — for an absent key, the adapter's null, and text of
// any other shape: a branch name alone names a branch in every repository, so this is the second half of the tie a plan
// and a pull request are established by (lib/session-snapshot-review.mjs), and the snapshot has no tie without it.
export const headRepoOf = (row) => (isRepoPath(row?.headRepo) ? row.headRepo : null);

// Whether `row` has the forge-neutral shape of a change request (docs/providers/adding-a-host.md#adding-a-forge), as a
// row the forge answers, or a cached one, must before it is shown.
export const isChangeRow = (row) => row !== null && typeof row === 'object' && isCloses(row) && isHead(row) && isHeadBranch(row) && isHeadRepo(row) && isText(row.forge) && isText(row.host) && isText(row.repo)
  && Number.isSafeInteger(row.number) && row.number > 0 && isText(row.title) && (row.url === null || isText(row.url))
  && typeof row.isDraft === 'boolean' && STATES.has(row.state) && [true, false, null].includes(row.mergeable)
  && (row.reviewDecision === null || DECISIONS.has(row.reviewDecision)) && isCount(row.unresolvedThreads)
  && row.checks !== null && typeof row.checks === 'object' && CHECKS.every((name) => isCount(row.checks[name]));
// Whether `value` is the shape resolveSelection gives, as a cached one must be before it is read.
export const isChangeCache = (value) => value !== null && typeof value === 'object' && Array.isArray(value.refs) && Array.isArray(value.rows)
  && value.refs.length === value.rows.length && value.refs.length <= MAX_REFS
  && value.refs.every((key) => typeof key === 'string' && key.length <= REF_KEY_MAX_BYTES) && value.rows.every((row) => row === null || isChangeRow(row));

// How many pull request numbers the summary lists before it counts the rest as `+N`.
export const LISTED_CHANGES = 5;

// The most characters, by code point, a summary holds. Its one `⏳` is two columns wide, so 58 characters fit the 61
// columns a 64-column band leaves its changes row. A constant, never the terminal's width, so the band and the line
// print the same words. The Claude mod's lib/format.mjs holds the same number.
export const SUMMARY_BUDGET = 58;

// The label rule, written again in the Claude mod's lib/format.mjs, which cannot import this file: a row has a number
// when it is a safe integer above 0.
// A row's key is its host, as written, plus its lower-cased path, since GitHub's paths ignore case. Repositories on one
// host whose paths differ only in letter case share one key, so they never get different letters, even on a forge with
// case-sensitive paths: an accepted residual of pull request #426. Letters appear only when the numbered rows hold two
// or more distinct keys; otherwise every number is bare. A row with no number never counts.
const hasNumber = (row) => Number.isSafeInteger(row.number) && row.number > 0;
const repositoryOf = (row) => `${row.host}/${String(row.repo).toLowerCase()}`;

// The letters of a repository's place in the sorted list: 0 is `a`, 25 `z`, 26 `aa`, 701 `zz`, 702 `aaa`.
function lettersOf(index) {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(97 + ((n - 1) % 26)) + letters;
  return letters;
}

// Each row's label, null for a row with no number. When the numbered rows hold more than one key, each number carries
// its key's letter, `a#42`: `a` is the first of their keys sorted by UTF-16 code unit, so a letter changes only when
// the set of keys does, never with the rows' order. One key: bare `#42`.
function changeLabels(rows) {
  const repositories = [...new Set(rows.filter(hasNumber).map(repositoryOf))].sort();
  const letters = new Map(repositories.length > 1 ? repositories.map((key, index) => [key, lettersOf(index)]) : []);
  return rows.map((row) => (hasNumber(row) ? `${letters.get(repositoryOf(row)) ?? ''}#${row.number}` : null));
}

// How many of `count` labels the summary lists: the most whose text, `textAt(k)`, keeps within SUMMARY_BUDGET, or 0.
// A summary never cuts a label; it lists fewer and counts the rest in `+N`.
function listedCount(count, textAt) {
  let listed = count;
  while (listed > 0 && [...textAt(listed)].length > SUMMARY_BUDGET) listed -= 1;
  return listed;
}

const isFinished = ({ state }) => state === 'merged' || state === 'closed';

// The pull request summary of a status line: `PRs ✓2 ✗0 ⏳1 · #12, #34, +1`, the counts first, then the labels of the
// first LISTED_CHANGES numbered pull requests (changeLabels), as many as SUMMARY_BUDGET holds, and `+N` for the rest
// and any with no number; with no number to list, `3 PRs · ✓2 ✗0 ⏳1`. A count is of pull requests: one with a failed
// check, one with a pending check and none failed, or one with only passed or skipped checks. One with no check counts
// in none. A merged or closed one needs nothing more, so it is in no count, number, or `+N`, and with none left the
// summary is empty. The letters come from every row, so they match the mod's pane, which lists the finished ones too.
export function changesSummary(changes) {
  const everyLabel = changeLabels(changes);
  const prs = changes.filter((row) => !isFinished(row));
  if (prs.length === 0) return '';
  const states = prs.map(({ checks }) => {
    if (!checks) return null;
    if (checks.failed > 0) return 'failed';
    if (checks.pending > 0) return 'pending';
    return checks.passed + checks.skipped > 0 ? 'passed' : null;
  });
  const count = (state) => states.filter((each) => each === state).length;
  const counts = `✓${count('passed')} ✗${count('failed')} ⏳${count('pending')}`;
  const noun = `PR${prs.length === 1 ? '' : 's'}`;
  const labels = everyLabel.filter((label, index) => label !== null && !isFinished(changes[index])).slice(0, LISTED_CHANGES);
  const textAt = (listed) => `${noun} ${counts} · ${labels.slice(0, listed).join(', ')}${prs.length > listed ? `, +${prs.length - listed}` : ''}`;
  const listed = listedCount(labels.length, textAt);
  return listed === 0 ? `${prs.length} ${noun} · ${counts}` : textAt(listed);
}
