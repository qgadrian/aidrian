// `aidrian agents`: a project's own agents, and their state on a host that does not read the folder they live in.
//   preview                          one line per source with its state and what it lost; writes nothing, exits 0
//   sync --opencode                  retires a generated definition whose source is gone or is no longer one the
//                                    translation carries over, then writes .opencode/agents/<id>.md per supported
//                                    source; exits 1 when any role was refused, is defined twice, or could not be written
//   sync --opencode --dry-run        what it would write; writes nothing
//   sync --opencode --check          what is out of sync, refused, conflicting or ambiguous; writes nothing, exits 1
//                                    when anything is
// A definition already there under the same ID is never overwritten: it is kept and reported, which is also how a
// project keeps one agent off this host or shapes it differently. The state itself is lib/agent-registration.mjs, and
// what a definition becomes is lib/hosts/opencode-agent-files.mjs.
// Two orders matter, and both are about a run that fails part way:
//   - the caveats about the rules a generated role carries are printed before the first write, never after the last,
//     so a run that throws between them cannot install a role and say nothing about what its rules mean;
//   - the retirements run before the writes, and one write that fails stops neither the rest nor them, so a grant the
//     project has narrowed is gone even where an unrelated role could not be written;
//   - the writes that make room run before the ones that take it, and each is held against what the run has completed
//     rather than what it planned, so a removal or a shrink that failed cannot let a later write pass the budget.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { SOURCE_FOLDER, ledger, registration, removalChange, writeChange } from './agent-registration.mjs';
import { checkDirectory, checkout, stat, writeText } from './checkout-writes.mjs';
import { readRegularFile } from './fs.mjs';
import { DEFINITION_CAP, fileDigest } from './hosts/claude-code-agents.mjs';
import {
  ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT, SHELL_CAVEAT, TARGET_FOLDER, grantsMoreThan, shownLine,
} from './hosts/opencode-agent-files.mjs';
import { withLocks } from './jsonl.mjs';

const usage = 'preview | sync --opencode [--dry-run | --check]';
// How the identity read below opens a path: never through a link, and never waiting for a writer (scannedBytes).
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
// The states a sync leaves alone, because the project already answered for that ID.
const SETTLED = ['hand-written', 'also-in-config'];
const WORDS = {
  registered: 'up to date',
  'out-of-sync': 'out of sync',
  unregistered: 'not registered',
};
// What a retired generated definition is retired for, in each mode's own words. `refused` and `unestablished` are two
// different claims and must read as two: the first says the translation read the source and will not carry it over,
// which is a verdict on the source; the second says this reader could not establish the source's frontmatter, which is
// a verdict on the reader, and its line has to carry what follows from that -- that whatever the source now grants,
// a revocation included, is **not** installed, and that the fix is the frontmatter at the line the role's own refusal
// names. Saying `the translation no longer carries over` for both asserted a reading that never happened.
const RETIRED = {
  gone: 'generated with no source left',
  refused: 'generated for a source the translation no longer carries over',
  budget: 'generated for a source this run refuses to rewrite',
  unestablished: 'generated for a source this reader could not establish, so whatever that source now grants is not installed',
};

// What a run that writes says when the file is gone, which carries the same distinction: the removal, the reason it is
// this reader's limit and not a verdict on the source, what is therefore not installed, and what to do about it.
const REMOVED = {
  unestablished: (target) => `removed ${target}, since this reader could not establish its source: whatever that source now grants, a revocation included, is not installed; fix the frontmatter at the line its refusal names and run again`,
};
const removedLine = (removal) => (REMOVED[removal.why] ?? ((target) => `removed ${target}`))(removal.target);

// Everything this command prints, one line per argument, each escaped whole before anything is joined (shownLine): a
// project's own file names, frontmatter keys and values reach these lines, and both a path and a decoded quoted key may
// hold a newline, which the escape turns into `\u000a` like any other control character. The line breaks of this output
// are the caller's, passed as separate arguments; a value never supplies one. Escaping after a split would make a
// value's own newline a split point instead, which is how a frontmatter key once printed a line of its own.
const print = (...parts) => console.log(lines(parts).join('\n'));
const lines = (parts) => parts.map(shownLine);

// The one line a role's state reads as, without ever printing a definition's body.
function stateLine({ id, state, reason, target }) {
  if (state === 'refused') return `${id}: refused: ${reason}`;
  if (state === 'conflict') return `${id}: defined twice; ${reason}`;
  if (SETTLED.includes(state)) return `${id}: ${state === 'hand-written' ? 'hand-written' : 'also defined in a config file'}; ${reason}`;
  return `${id}: ${WORDS[state]}${state === 'registered' ? '' : ` (${target})`}`;
}

const report = (role) => [stateLine(role), ...role.warnings.map((warning) => `  ${role.id}: ${warning}`)];

function preview(root) {
  const { stop, roles, removals } = registration(root);
  if (stop) throw new Error(stop);
  for (const role of roles) print(...report(role));
  for (const { id, target, why } of removals) print(`${id}: ${RETIRED[why]} (${target})`);
  if (!roles.length && !removals.length) print(`No project agents found in ${SOURCE_FOLDER}`);
  else print(...caveats(roles));
  return 0;
}

// What every mode says about the rules the roles it reported carry, so a preview, a dry run, a write and a check all
// say the same thing about the same state. The person who runs the sync is the one who will dispatch the role, so the
// precedence risk is said here and not only in the docs; the shell line is said only where a role got that rule.
function caveats(roles) {
  const said = [PERMISSION_CAVEAT, EXTERNAL_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT];
  if (roles.some((role) => (role.actions ?? []).includes('shell'))) said.push(SHELL_CAVEAT);
  return said;
}

// Reads the file again before replacing or removing it, so a definition another writer changed is never overwritten.
const reread = (root, file) => readRegularFile(path.join(root, file)) ?? undefined;

// A failed write names the file it was for: the roles written before it keep their own lines above, and so do the
// roles after it, which this run still writes.
function write(root, { target, current, text }) {
  try {
    writeText({ root, file: target, current, text, read: () => reread(root, target) });
  } catch (error) {
    throw new Error(`${target}: not written (${error.code ?? error.message}); rerun sync after resolving it`);
  }
}

// The complete bytes of `file`, or null for anything this reader may not take as evidence of a definition's identity.
// It is not the scan's reader (`readDefinition`), which answers what the host would load and therefore follows a link
// to a regular file. This one answers whether a file **this checkout holds** is the very one already scanned, so it
// follows nothing and accepts nothing it did not read whole:
//   - `O_NOFOLLOW` refuses a final component that is a link, and refuses it at the open, so a link that replaces the
//     path after the `lstatSync` below cannot be read either; the `lstatSync` is what answers on a platform whose
//     `constants` carry no `O_NOFOLLOW` at all, where `fstatSync` would report a followed link's target as a file.
//   - `O_NONBLOCK` keeps a path replaced by a FIFO from hanging this run with the sync lock in its hand, and the
//     `fstatSync` turns that FIFO away instead of reading it.
//   - The bytes read are the bytes of the file whose metadata was checked, and not of whatever the path led to a
//     moment later: `lstatSync` and `fstatSync` both run anyway, so comparing the device and inode they report costs
//     no call and binds the two. `O_NOFOLLOW` governs the final component alone, so a **parent** replaced by a link
//     between its own check and this open resolves to a file outside this checkout -- an identical copy of which
//     would otherwise answer for the definition, and be unlinked in its place. The opened file's inode is then not
//     the one `lstatSync` saw, and the read is refused. What this does not cover is said where the walk is
//     (`matchesScan`).
//     Both stats are asked for `{ bigint: true }`, because an inode is a 64-bit identifier and a `Number` holds only
//     53 bits of one exactly: on a filesystem that hands out large inode numbers, two different files on one device
//     round to the same `Number`, and an identity check that compares the rounded pair accepts the wrong file --
//     which this one answers a removal with. The size comes back a `BigInt` with them, and becomes a `Number` once
//     it is inside the cap, which is where the buffer needs it.
//   - The read runs **to the end of the buffer or to end of file**, and the buffer is one byte longer than the file
//     is said to hold, so only a file of exactly the stat's size is accepted. A single read was not enough: `readSync`
//     may return fewer bytes than asked for without having reached the end, so a read that returned exactly the
//     stat's size established a prefix and not a whole file, and a writer appending between the stat and the read
//     left the digest covering a matching **prefix** of a file that already held more -- which was leave to remove a
//     file that was no longer the one scanned. The scan's own digest may be of a prefix in the same way, and that is
//     the safe direction: this read then covers more bytes than the scan did, the digests differ, nothing is removed.
function scannedBytes(file) {
  let fd;
  try {
    const entry = lstatSync(file, { bigint: true });
    if (!entry.isFile()) return null;
    fd = openSync(file, NO_FOLLOW);
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.size > BigInt(DEFINITION_CAP)) return null;
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) return null;
    const size = Number(opened.size);
    const buffer = Buffer.alloc(size + 1);
    let read = 0;
    while (read < buffer.length) {
      const got = readSync(fd, buffer, read, buffer.length - read, read);
      if (got === 0) break;
      read += got;
    }
    return read === size ? buffer.subarray(0, size) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Whether the file at `target` is, byte for byte, the one the scan read (`digest`), and is a file this checkout holds.
// Both the removal and the line a removal that failed prints are decided by this one question, so both ask it here and
// neither can be hardened without the other.
//
// **Every directory from the checkout root down, asked with `lstatSync` and never `statSync`** (`realFolders`, the
// walk `checkDirectory` refuses a write through, less its tolerance for a component that is not there). Discovery
// refuses a `.md` link by name and stops the
// whole run, and the run refuses a `.opencode` or `.opencode/agents` that is a link before it reads anything, but
// neither holds for a folder **below** those two, nor after discovery has run: a link anywhere on this path reads
// through to a file this checkout does not hold, and a linked copy whose bytes match would otherwise answer for the
// definition itself -- as `still there`, and as leave to unlink. A path whose directories cannot be established
// answers no, for the reason an unreadable file does. `..` and `.` never reach here from discovery, which builds every
// target from a folder entry's own name; they are refused rather than argued about, since confinement is the claim.
//
// **The walk runs twice, once before the read and once after it**, and a match is accepted only when both agree.
// The identity check in `scannedBytes` binds the bytes to the file whose metadata was checked, and it does not answer
// a redirect that keeps that identity: a directory **moved** out of this checkout, with a link left at its old path,
// is the same directory by device and inode, so the file under it is the same file by both -- and a parent replaced
// after the open is invisible to a descriptor that goes on returning the bytes it already has. Both of those persist,
// and the second walk is what sees them. It costs one `lstat` a component, on a retirement only.
//
// **What is left, said as widely as it is.** A walk checks the components in order, by pathname, one `lstat` each, so
// **every component stands unguarded from its own last check onward**: the one checked first is unguarded for the
// rest of that walk, the read, the second walk, and the unlink or the line that follows. A link put at any component
// after its last check, with the components below it still resolving, is not refused, and **nothing has to be put
// back**: this is not a swap and a restore. What the two walks do refuse is a redirect that is in place when a walk
// reaches that component -- which is every redirect that was there before the run, and every one that stays while
// the walk comes round again.
// A third walk would move the window, not close it, since the window is what a walk by pathname leaves. Closing it
// needs an open resolved against a directory already verified, and the Node 22 built-ins -- all this plugin may use,
// since it runs from the installed plugin with no `npm ci` -- expose no `openat`, no `O_PATH`, and no
// descriptor-relative open on `fs.Dir`; the one built-in that would, `process.chdir`, is process-global state a
// library running inside a host's process, and inside the tests' own process, may not take. So the residual is the
// window from each component's last check through the unlink or the report, and it is the same class as the one
// between the match and the unlink, which this command has always stated rather than closed
// (docs/project-folder.md).
function matchesScan(root, target, digest) {
  if (typeof digest !== 'string') return false;
  const parts = target.split('/');
  if (!parts.every((part) => part && part !== '.' && part !== '..')) return false;
  const folders = parts.slice(0, -1).join('/');
  if (!realFolders(root, folders)) return false;
  const bytes = scannedBytes(path.join(root, target));
  return bytes !== null && realFolders(root, folders) && fileDigest(bytes) === digest;
}

// Whether every directory of `folders` under `root` **is there and is a real directory**, each asked for with the
// same never-followed `lstat` a write is checked with (`stat`, lib/checkout-writes.mjs).
// Not `blockingSegment`, which that write uses: it passes an **absent** component, because a writer may create what
// is not there yet, and a verifier may not. A parent that disappears while the descriptor is open leaves a read that
// returns the right bytes from a path that no longer exists, and tolerating the absence took that for proof. Here a
// component that is gone, or that cannot be read at all, answers no, for the reason an unreadable file does.
function realFolders(root, folders) {
  let at = root;
  for (const part of folders.split('/')) {
    at = path.join(at, part);
    try {
      if (!stat(at)?.isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// What a removal that did not happen says, which is two claims and has to read as two, because an operator acts
// differently on each. Where the file this run scanned is the one at the path, the definition and every rule it
// carries are installed exactly as they were, and the line says so. Where it is not -- the removal stopped at the
// byte-for-byte match, over a file gone, replaced, or too large for this reader, or the unlink found nothing to
// remove -- the run knows only that it took nothing away there, and saying `still there` asserted the old definition
// and its rules in the one case the run cannot see them.
// The claim is read, never inferred from the failure: `unlink` may answer EACCES for a path that holds no file at all,
// so an errno establishes neither that the file is there nor that it is gone, and the match that came before the
// unlink speaks for that moment and not for this one. One extra read, on a failed removal only, buys the one claim
// this line makes; what the weaker line declines is settled by looking at the path (docs/project-folder.md).
export const failedRemovalLine = (root, { target, digest }) => (matchesScan(root, target, digest)
  ? `still there (${target})`
  : `this run took nothing away at ${target}; what that path holds now is settled by looking at it, not by this line`);

// Removes a generated definition after reading it again and matching it, byte for byte, against the file the scan read
// (`digest`). Decoded text was not enough: two byte sequences that are no UTF-8 at all decode to the same replacement
// character, so a file replaced by a different malformed one compared equal.
//
// **The window this does not close.** There is no compare-and-unlink: the comparison is one system call and the
// removal is another, and `unlink` takes a path, not the descriptor the comparison read. A writer that replaces the
// path between the two has its replacement removed, and no ordering of these calls prevents it. What the comparison
// does rule out is the common case -- a file changed before this run reached it -- and the lock in the git folder
// rules out another run of this command. Neither covers an editor or a checkout writing at that moment
// (docs/project-folder.md).
export function remove(root, { target, digest }) {
  if (!matchesScan(root, target, digest)) throw new Error(`${target}: file changed during sync`);
  try {
    unlinkSync(path.join(root, target));
  } catch (error) {
    throw new Error(`${target}: not removed (${error.code ?? error.message}); rerun sync after resolving it`);
  }
}

// The roles a sync would write: an unregistered one, and one whose generated definition no longer matches its source.
const changed = (roles) => roles.filter((role) => ['unregistered', 'out-of-sync'].includes(role.state));

// The roles this run actually wrote, each held against what the run has **completed** rather than what it planned: the
// whole-run projection credits every removal and every shrink, and a run goes on after one of those fails, so a later
// addition could pass the limit the projection was taken against and leave the folders unreadable to the next scan.
// The writes that make room go first, smallest change in bytes first, so no moment of a run that stops part way --
// a failure, an interruption -- leaves the folders larger than the finished run would. A write is refused for a limit
// it makes worse, never for one it finds broken and brings closer (worseCapacity): folders already past a limit come
// back under it through these writes, and refusing them all is a state no rerun can leave.
function publish(root, updates, folders, failures) {
  const written = new Set();
  const retired = new Set();
  const kept = new Map();
  for (const role of [...updates].sort((a, b) => writeChange(a).bytes - writeChange(b).bytes)) {
    const change = writeChange(role);
    const over = folders.worse(change);
    if (over) {
      failures.push(`${role.target}: not written (it would leave the folders OpenCode reads at ${over}, which the next run could not read whole); rerun sync after resolving it`);
      staleGrant(root, role, folders, failures, retired, kept);
      continue;
    }
    try {
      write(root, role);
      folders.apply(change);
      written.add(role);
    } catch (error) {
      failures.push(error.message);
      staleGrant(root, role, folders, failures, retired, kept);
    }
  }
  return { written, retired, kept };
}

// A write that did not happen leaves the installed definition exactly where it was, and with it every rule the source
// no longer yields: a role narrowed from a shell to a read-only one keeps asking OpenCode to run commands its source
// stopped granting. That is the state a run refused whole already answers for (agent-registration.mjs budgetAnswer), by
// the same rule, so a file that grants more than its source now does is retired here too, whether the write was refused
// for the budget or failed outright. A file that asks for nothing new keeps the definition it has, since retiring that
// buys no safety and costs a project a working role. The removal re-reads the file and compares it with the one the
// scan read, so a definition another writer has since changed is never the one this takes away.
// A retirement that failed here says what one in the removals loop says (`kept`, printed with the role's own lines):
// the role's state line is about its **source** -- `out of sync`, because the source changed -- and the errno on
// stderr is about the call, so neither answers the one question this attempt raises, which is whether the wider
// grants are still installed. A reader was left to infer it from `out of sync` and an errno, and inferred wrongly
// wherever the file was already gone or replaced.
// What `kept` holds is the **removal record**, not the line: the line is read off the path, and this run goes on to
// write other roles before any of these lines is printed, so a line rendered here and replayed later would claim a
// state from before those writes. The removals loop reads the path at the moment it prints, and so does this.
function staleGrant(root, role, folders, failures, retired, kept) {
  if (typeof role.current !== 'string' || !grantsMoreThan(role.current, role.permissions)) return;
  const removal = { target: role.target, current: role.current, bytes: role.currentBytes, digest: role.currentDigest };
  try {
    remove(root, removal);
    folders.apply(removalChange(removal));
    retired.add(role);
  } catch (error) {
    failures.push(error.message);
    kept.set(role, removal);
  }
}

// What a run says it did or would do to a role it writes, so a dry run never reads as a write and a check never reads
// as either: a state alone for `--check`, and the file for the other two.
function wording(values) {
  if (values.check) return (role) => `${WORDS[role.state]} (${role.target})`;
  const verb = values['dry-run'] ? ['would write', 'would rewrite'] : ['wrote', 'rewrote'];
  return (role) => `${role.state === 'unregistered' ? verb[0] : verb[1]} ${role.target}`;
}

function sync(root, values) {
  const { stop, roles, removals, inventory } = registration(root);
  if (stop) throw new Error(stop);
  const refused = roles.filter((role) => role.state === 'refused');
  const conflicts = roles.filter((role) => role.state === 'conflict');
  const updates = changed(roles);
  const writing = !values.check && !values['dry-run'];
  const said = wording(values);
  const failures = [];
  const folders = ledger(inventory);
  // Before the first file is touched, not after the last: a role installed by a run that then threw would otherwise
  // carry rules nothing had said anything about.
  if (writing && (updates.length || removals.length)) print(...caveats(roles));
  for (const removal of removals) {
    if (!writing) {
      // A dry run is the mode whose whole purpose is reading a deletion before it happens, so it says why: `would
      // remove` alone told a reader nothing about which claim the removal makes, least of all that the source's own
      // changes are not installed either. Every mode now names the reason.
      const reason = RETIRED[removal.why];
      print(`${removal.id}: ${values.check ? reason : `would remove: ${reason}`} (${removal.target})`);
      continue;
    }
    try {
      remove(root, removal);
      folders.apply(removalChange(removal));
      print(`${removal.id}: ${removedLine(removal)}`);
    } catch (error) {
      failures.push(error.message);
      print(`${removal.id}: ${failedRemovalLine(root, removal)}`);
    }
  }
  const { written, retired, kept } = writing
    ? publish(root, updates, folders, failures)
    : { written: new Set(updates), retired: new Set(), kept: new Map() };
  for (const role of roles) {
    const wrote = written.has(role);
    print(wrote ? `${role.id}: ${said(role)}` : stateLine(role), ...role.warnings.map((warning) => `  ${role.id}: ${warning}`));
    if (retired.has(role)) print(`${role.id}: removed ${role.target}`);
    else if (kept.has(role)) print(`${role.id}: ${failedRemovalLine(root, kept.get(role))}`);
  }
  const drift = updates.length + removals.length + refused.length + conflicts.length;
  if (!drift) print('Project agents are up to date for OpenCode');
  if (!writing || !(updates.length || removals.length)) print(...caveats(roles));
  if (failures.length) throw Object.assign(new Error(failures.join('\n')), { lines: failures });
  return (values.check && drift) || refused.length || conflicts.length ? 1 : 0;
}

function run(args) {
  const [action, ...rest] = args;
  const help = `usage: aidrian agents ${usage}`;
  if (action === '--help' || action === '-h') {
    console.log(help);
    return 0;
  }
  try {
    const { values } = parseArgs({ args: rest, options: {
      opencode: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      check: { type: 'boolean' },
    } });
    const inventory = action === 'preview' && !rest.length;
    const validSync = action === 'sync' && values.opencode && !(values['dry-run'] && values.check);
    if (!inventory && !validSync) throw new Error(help);
    const { root, gitDir } = checkout('aidrian agents');
    for (const folder of [SOURCE_FOLDER, path.dirname(TARGET_FOLDER), TARGET_FOLDER]) checkDirectory(root, folder);
    if (inventory) return preview(root);
    if (values.check || values['dry-run']) return sync(root, values);
    return withLocks([path.join(gitDir, 'aidrian-agents-sync')], () => sync(root, values));
  } catch (error) {
    // One line per failure where the run collected several (`lines`), and the whole message as one line otherwise: a
    // path in it may hold a newline, and only the command knows which breaks are its own.
    console.error(lines(error.lines ?? [error.message]).join('\n'));
    return 1;
  }
}

export const commands = {
  agents: {
    usage,
    about: 'Review a project\'s own agents and register them for OpenCode as generated definitions it loads.',
    run,
  },
};
