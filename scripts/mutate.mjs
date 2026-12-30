#!/usr/bin/env node
// Makes one mutation of a tracked file, runs the check that is meant to go red without it, and restores the file, so
// that a "fails without the fix" result is about an edit that really happened.
//
//   node scripts/mutate.mjs --file <path> --from <literal> [--to <text>] -- <command> [args...]
//
// It runs the words after `--` as an argument list, with no shell, on the file as it stands, where the check has to
// pass. Then it replaces every occurrence of `--from` in `--file` with `--to`, empty by default, which strips it, runs
// the check again, and writes the bytes it read back to the file whatever that run did.
//
// Exit: 0 when the mutation changed the file and the check went from passing to failing, which is the case pinning the
// fix; 1 when the check passed with the fix taken away, which is a case that pins nothing; 2 when nothing was mutated,
// including when the check did not pass before the mutation, where whatever it says afterwards is not about it; and 3
// when the file was left other than this run found it, still mutated, holding what something else wrote, or under a
// name or a mode the check changed, which outranks whatever the check said.
//
// It refuses to start unless `git status --porcelain` prints nothing, by the rule in docs/test-practice.md, Keep the
// evidence of a run: a restore from the index would take the session's own uncommitted work with the mutation, and a
// case that then failed because the fix is gone reads exactly like one that failed for the reason under test.
//
// The file comes back from the very bytes this run read, never from a checkout of the path out of HEAD, and the file
// and the tree are read again right before the write. Both are the same rule: a mutation run holds a worktree for as
// long as two whole check runs, and a tree one agent found clean is not the tree another agent leaves it. A checkout
// of HEAD then puts the committed bytes over an edit no commit holds, and the clean-tree read at the start says
// nothing about work that arrived since. So a change to the file since this run read it stops the run before the
// write, a change anywhere in the tree stops it too, and a file holding neither this run's mutation nor the bytes it
// read is left exactly as it is: writing this run's copy over it is the loss the restore exists to prevent.
//
// The refusals exist because a mutation is itself an untested claim, and a mutation that edited nothing reports a
// verdict all the same. Three shapes have been seen in one branch: a literal that never matched because the sentence it
// targeted wraps across lines, which this names as such; a replacement that leaves the text as it was; and a strip that
// left other mentions of the same words behind, which replacing every occurrence and reading the file back prevents.
// A check that is a bare `node --test` with a name filter is refused too, because that run answers `pass` about nothing
// when its filter selects nothing (run-failures.mjs, emptyFilter): the empty selection and the empty edit are the same
// hole in the same proof, so one command refuses both rather than two that each cover half.

import { spawnSync } from 'node:child_process';
import { fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, readSync, realpathSync, writeSync } from 'node:fs';
import path from 'node:path';

import { nameFilters } from './run-failures.mjs';

const USAGE = 'usage: node scripts/mutate.mjs --file <path> --from <literal> [--to <text>] -- <command> [args...]';

// The run's own options, and the command after `--`.
const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split === -1 ? argv : argv.slice(0, split);
const command = split === -1 ? [] : argv.slice(split + 1);
// The options, read strictly as name and value in turn, so a literal that is itself an option name, `--from --file`,
// is the value it was given as and no second option. A name this does not know, a name with no value, and a name given
// twice each refuse: which of two values decides is this reader's to pick and no run's to rely on, and a run that
// mutated the file it was not asked about would report on it with the same confidence.
const KNOWN = ['--file', '--from', '--to'];
const given = new Map();
let misread = null;
for (let at = 0; at < own.length && !misread; at += 2) {
  const name = own[at];
  if (!KNOWN.includes(name)) misread = `${name} is no option of this command, which takes ${KNOWN.join(', ')}, each with its value after it`;
  else if (at + 1 >= own.length) misread = `${name} was given no value`;
  else if (given.has(name)) misread = `${name} given more than once, so which of them decides is this reader's to pick and no run's to rely on`;
  else given.set(name, own[at + 1]);
}
const option = (name) => given.get(name) ?? null;

// Nothing was mutated: the one status that says so, with `ran` for a refusal the check had already run for.
function refuse(problem, { ran = false } = {}) {
  process.stderr.write(`mutate: ${problem}. Nothing was mutated${ran ? '' : ' and nothing ran'}\n`);
  process.exit(2);
}

if (misread) refuse(misread);
const file = option('--file');
const from = option('--from');
const to = option('--to') ?? '';
if (!file || !from || !command.length) refuse(USAGE);

// `--literal-pathspecs`, so a file name holding `*` or `[` is the path it is and no pattern: git would otherwise match
// a different tracked file, and the file read, written and checked out would not all be the same one.
const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8' });

// What a read of the tree says, or a refusal naming the read that failed: an unreadable tree is never a clean one.
const status = git('status', '--porcelain');
if (status.status !== 0) refuse(`git could not read the working tree (${(status.stderr || status.error?.message || '').trim() || `exit ${status.status}`})`);
if (status.stdout.trim()) refuse('the working tree holds uncommitted changes, which a restore would take along with the mutation: commit the fix first, by docs/test-practice.md, Keep the evidence of a run');

// A bare `node --test` with a name filter cannot tell an empty selection from a real one, so a case it calls passed may
// have run no case at all: the repository's own runner refuses that, and this defers to it. The check inherits
// NODE_OPTIONS from here, so a filter set there is one of its own.
// What marks a bare run is `--test` among the words: `node scripts/run-tests.mjs --test-name-pattern ...` passes none,
// because the runner adds it to the run it starts, so nothing here has to work out which word was node's script. A word
// that merely names the runner exempts nothing, which it used to.
const program = path.basename(command[0]);
if (/^node(?:\.exe)?$/u.test(program) && command.includes('--test') && nameFilters(command.slice(1), process.env.NODE_OPTIONS ?? '').length) {
  refuse('the check is a bare `node --test` with a name filter, which reports a pass when the filter selected no test case: run it as `node scripts/run-tests.mjs --test-name-pattern ...`, which refuses an empty selection');
}

// One tracked regular file of this worktree, read before anything is written to it: a path git does not track is not
// brought back by a checkout of HEAD, and a symlink would take the write to wherever it points and give back the link
// rather than the text, so neither can be restored at all.
// The stats here and before the write ask for `{ bigint: true }`, because what they answer with is a 64-bit device and
// inode, and a `Number` holds 53 bits of one exactly: two files of one device can round to the same number
// (scripts/inode-identity.mjs).
let kind;
let real;
try {
  kind = lstatSync(file, { bigint: true });
  // Where the path leads, parents and all: read again before the write, it says whether the path still leads there.
  real = realpathSync(file);
} catch (error) {
  refuse(`${file} could not be read (${error.code ?? error.message})`);
}
if (!kind.isFile()) refuse(`${file} is no regular file, so what is written to it is not what a restore from HEAD brings back`);
if (kind.nlink > 1n) refuse(`${file} is one of ${kind.nlink} paths holding these very bytes, and a write through it changes every one of them, where a restore from HEAD replaces this path alone`);
const listed = git('ls-files', '--error-unmatch', '--full-name', '-z', '--', file);
const paths = listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
if (paths.length !== 1) refuse(`${file} names ${paths.length === 0 ? 'no file git tracks in this worktree, so a restore from HEAD would not bring it back' : `${paths.length} tracked files, and a mutation is of one`}`);
// The path from git's own listing, counted from the repository's root: what `--file` spells, absolute or through a
// folder of its own, is this one path to git, and the object to read is named by git's spelling of it.
const tracked = paths[0];

let bytes;
try {
  bytes = readFileSync(file);
} catch (error) {
  refuse(`${file} could not be read (${error.code ?? error.message})`);
}
const before = bytes.toString('utf8');
// A literal is text, and so is what replaces it, so the file is written back as UTF-8: a file whose own bytes do not
// come back from that is not one this can mutate, and a comparison of its text would pass where its bytes differ.
if (!Buffer.from(before, 'utf8').equals(bytes)) refuse(`${file} is not UTF-8 text, so writing its text back would not write its bytes`);

// A text with every run of whitespace as one space, and, in the file, with what starts a wrapped comment line gone:
// a literal the file holds only this way is one whose sentence wraps across lines, which is how two of the three no-op
// mutations seen in one branch read. Prose in this repository wraps inside `//` blocks, so the marker is part of the
// wrap rather than of the sentence.
const flat = (text) => text.replace(/\s+/gu, ' ').trim();
const unwrapped = (text) => flat(text.replace(/^[ \t]*(?:\/{2,}|[*#]|--)[ \t]?/gmu, ''));
const found = before.split(from).length - 1;
if (!found) {
  const wrapped = flat(from) && unwrapped(before).includes(flat(from));
  refuse(`${file} holds no occurrence of the literal${wrapped ? ', though it holds those words with a line break among them: a literal matches the file\'s own line breaks, so take it from the file' : ''}`);
}

const after = before.split(from).join(to);
if (after === before) refuse(`replacing the literal in ${file} leaves the file as it was, so nothing would be mutated`);

// The check on the file as it stands, before anything is mutated: one that does not pass here says nothing about the
// mutation later, because it is already failing or already refusing to judge. A runner refuses a name filter that
// selected no case by failing, which is how a stale case name would otherwise read as a case that fails without the
// fix; a setup error and a budget over its limit read the same way. This is the green half of the same proof, and it
// is why the check runs twice.
const green = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
if (green.error) refuse(`the check could not start (${green.error.code ?? green.error.message})`);
if (green.signal) refuse(`the check was ended by ${green.signal} on the file as it stands, so it judged nothing`, { ran: true });
if (green.status !== 0) refuse(`the check exited ${green.status} on the file as it stands, with nothing mutated yet, so what it says is not about the mutation: a case that fails already, or a run that refused to judge itself, such as one whose name filter selected no case`, { ran: true });

// What the mutation puts on disk, as bytes, so what is there can be told from it without decoding anything.
const mutated = Buffer.from(after, 'utf8');

// The whole of an open file, read from its start whatever the handle's position is, and the whole of a buffer written
// over it. Both loop, because one read or one write answers with how much it did and no rule says that is all of it.
// The read asks no stat how long the file is and reads to its end instead: a size is a sample of a moment, and a file
// that grew after it would come back as the prefix that sample asked for, where a prefix would pass for the file
// itself. With no size in it, every file is read the same way, which is the way all of this file's cases read one.
// What no read in one process can close is the race under it, another writer appending between any two of these
// calls; what it can do is never mistake part of a file for the whole of it, whatever any stat said. The worktree
// rule is what keeps that writer away (docs/test-practice.md).
// Accepted residual: joining the chunks holds them and the joined copy at once, so the run's peak is twice the file
// it mutates. A mutation is of a tracked source file, which is the size a person edits, and the alternative is a
// single buffer sized from a stat, which is the sample this reader exists to do without.
const CHUNK = 64 * 1024;

function contents(fd) {
  const parts = [];
  // A read answers with how much it did, and a short one is no end of file: only a read of nothing is, which is why
  // the loop ends on that and nowhere else.
  for (let at = 0, got = 0; ; at += got) {
    const chunk = Buffer.alloc(CHUNK);
    got = readSync(fd, chunk, 0, CHUNK, at);
    if (got === 0) return Buffer.concat(parts);
    parts.push(chunk.subarray(0, got));
  }
}

function put(fd, data) {
  ftruncateSync(fd, 0);
  for (let done = 0; done < data.length;) done += writeSync(fd, data, done, data.length - done, done);
}

// The file as it was, written back from the very bytes this run read, whatever happened after the write: a checkout of
// the path out of HEAD puts the committed bytes there instead, which is another agent's loss whenever that agent
// edited the path while this run held the worktree. It writes over this run's own mutation and over nothing else: a
// file holding anything but that was written by something other than this run, and these bytes over it would take that
// away. Says so whenever the file did not come back: a mutation left behind is worse than one never made. Defined, and
// armed for a signal, before the first write, so every path from here on puts the file back.
function restore() {
  // Nothing was opened, so nothing was written: every refusal before the write ends through this.
  if (handle === undefined) return true;
  let standing;
  try {
    standing = contents(handle);
  } catch (error) {
    process.stderr.write(`mutate: ${file} could not be read to put it back (${error.code ?? error.message}): put it right by hand before anything else\n`);
    return false;
  }
  if (standing.equals(bytes)) return named();
  if (!standing.equals(mutated)) {
    process.stderr.write(`mutate: ${file} holds neither this run's mutation nor the bytes it read, so something else wrote it after the mutation landed: it is left as it is, because this run's copy over it would take that write away. Put it right by hand before anything else\n`);
    return false;
  }
  try {
    put(handle, bytes);
    if (contents(handle).equals(bytes)) return named();
    process.stderr.write(`mutate: ${file} does not hold the bytes this run read, though they were written back to it: put it right by hand before anything else\n`);
  } catch (error) {
    process.stderr.write(`mutate: ${file} could not be put back (${error.code ?? error.message}): put it right by hand before anything else\n`);
  }
  return false;
}

// The permission bits of a mode, as a person reads them, so a message about one names what `chmod` takes.
const bits = (mode) => (mode & 0o7777n).toString(8).padStart(4, '0');

// The file holds what this run found; whether the **name** still leads to it, and whether the file is still the one a
// caller can use, are two further questions, and the answer is no wherever the check moved the target aside, left a
// link in its place, gave it a second name, or changed its mode. The bytes are back in the file this run mutated in
// every one of those cases, and that is all a restore can do, but the tree is then not as this run found it, so it
// says so and counts as no restore: what is left for a person to put right is the name or the mode, not the content.
function named() {
  let there;
  let leads;
  try {
    there = lstatSync(file, { bigint: true });
    // The whole way to the file, not only its last step: a stat of the name follows a folder on the way that became a
    // link, and answers for the file at the end of it, which is this very file under another path.
    leads = realpathSync(file);
  } catch (error) {
    process.stderr.write(`mutate: ${file} holds the bytes this run read again, under a name that can no longer be read (${error.code ?? error.message}): the check that just ran moved it. Put the name right by hand\n`);
    return false;
  }
  const itself = there.dev === kind.dev && there.ino === kind.ino;
  if (there.isFile() && there.nlink === 1n && itself && leads === real) {
    // The one file, under its own name, holding the bytes this run read: all that is left is its mode. A check that
    // took the write bit away, or the execute bit, leaves a file a caller cannot use as it found it, and a verdict of
    // 0 would say the tree is as this run found it when it is not. The mode is not put back: one this run did not set
    // is another writer's doing just as a byte is, and the restore writes over no such thing.
    if (there.mode !== kind.mode) {
      process.stderr.write(`mutate: ${file} holds the bytes this run read again, but the check that just ran changed its mode from ${bits(kind.mode)} to ${bits(there.mode)}: the mode is left as it is, because one this run did not set is no more its own to write over than a byte would be. Put the mode right by hand\n`);
      return false;
    }
    return true;
  }
  const what = itself && leads !== real ? 'moved the folder on the way to it'
    : there.isFile() && there.nlink > 1n ? `gave it ${there.nlink} names`
      : 'put something else there';
  process.stderr.write(`mutate: ${file} holds the bytes this run read again, but the name no longer leads to that file alone: the check that just ran ${what}. Put the name right by hand\n`);
  return false;
}

// A refusal after the file was written: it says whether the file came back, and a file left other than this run found
// it has a status of its own, because the tree is then not as this run found it and no other exit says that.
// Accepted residual: a write that throws after cutting the file short leaves it holding neither the mutation nor the
// bytes this run read, which the restore leaves exactly as it is, as it leaves another writer's work. Both reach exit
// 3 and the same line, `put it right by hand`, so nothing is reported as restored that is not; what the run cannot do
// is tell its own half-written file from a write that arrived, and guessing is what loses a file for good.
function undo(problem) {
  const back = restore();
  process.stderr.write(`mutate: ${problem}, and ${back ? 'was put back. Nothing was mutated' : 'is left as it is: put it right by hand before anything else'}\n`);
  process.exit(back ? 2 : 3);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    process.exit(restore() ? 2 : 3);
  });
}

// The last reads before the write. HEAD has to hold the very bytes that are on disk, through whatever filter the path
// has: where it does not, though `git status` called the tree clean, the path carries uncommitted work that status hid,
// as one marked assume-unchanged does, and the clean tree the rule in docs/test-practice.md asks for is not what this
// run has. The path must still be a regular file of its own, since the check that just ran could have linked or
// replaced it.
const committed = git('cat-file', '--filters', `--path=${tracked}`, `HEAD:${tracked}`);
if (committed.status !== 0) refuse(`HEAD holds no copy of ${file} to read against what is on disk (${(committed.stderr || '').trim() || `exit ${committed.status}`})`, { ran: true });
if (committed.stdout !== before) refuse(`${file} does not hold what HEAD holds, though git called the tree clean, as a path marked assume-unchanged does: it carries uncommitted work that status hid, so commit the fix first, by docs/test-practice.md, Keep the evidence of a run`, { ran: true });
let now;
let leads;
try {
  now = lstatSync(file);
  leads = realpathSync(file);
} catch (error) {
  refuse(`${file} could not be read after the check ran (${error.code ?? error.message}), which removed or renamed it`, { ran: true });
}
if (!now.isFile() || now.nlink > 1) refuse(`${file} is ${now.isFile() ? 'shared with another path' : 'no regular file'} now, which the check that just ran made it: a write would not reach the file a restore replaces`, { ran: true });
// Parents and all: a folder on the way turned into a link would take the write elsewhere, while the restore stays on
// the tracked path.
if (leads !== real) refuse(`${file} leads to another file now than before the check ran: a write would land there, where a restore replaces the tracked path`, { ran: true });

// The file and the tree again, now that the check has run: the first reads of both were two check runs ago, which is
// long enough for another agent holding this worktree to have written in it. A mutation worked out from text that is
// no longer on disk would be written over whatever replaced it, and the restore after it would put this run's copy
// back over that too, so neither the file nor the tree may have moved since this run read them.
const since = git('status', '--porcelain');
if (since.status !== 0) refuse(`git could not read the working tree again before the write (${(since.stderr || since.error?.message || '').trim() || `exit ${since.status}`})`, { ran: true });
if (since.stdout.trim()) refuse(`the working tree changed while the check ran (${since.stdout.trim().split('\n')[0].trim()}), so another writer holds this worktree: the check judged a tree this run did not find, and what it says is not about the mutation`, { ran: true });

// From here the file is reached by an open handle and never by its name again. A name is resolved at every use, so a
// path validated and then written to is two files whenever something moved it in between, and nothing between a read
// and a write of a name can be made one step; a handle is the file it was opened on, whatever the name comes to mean
// later. The write, the read back, and the restore all go through this one, and a check that renames the target, gives
// it a second name, or puts another file at its name can move none of them onto something else.
// It is opened after git's walk of the tree, so the reads this run ends on are its own and take no process's time.
let handle;
try {
  handle = openSync(file, 'r+');
} catch (error) {
  refuse(`${file} could not be opened to write to it (${error.code ?? error.message})`, { ran: true });
}
// The handle's own file, against the one this run read: a device and an inode say that it is that file, where a
// resolved path only says that both names led somewhere equal.
const held = fstatSync(handle, { bigint: true });
if (!held.isFile() || held.nlink > 1n || held.dev !== kind.dev || held.ino !== kind.ino) {
  refuse(`${file} is not the one regular file of its own this run read any more, which the check that just ran made it: ${held.isFile() && held.nlink === 1n ? 'another file stands at that name' : held.isFile() ? `it is one of ${held.nlink} names for these bytes` : 'it is no regular file'}`, { ran: true });
}
// The mode too, and before the write rather than only after it: the first check can change the target's permissions
// without touching a byte, and git tracks none of that but the execute bit, so the tree stays clean. The second check
// would then run on a file the first did not, and a verdict about two runs needs them to have had the same file. It
// refuses here instead of restoring later, because the mode is the check's to explain, not this run's to put back.
if (held.mode !== kind.mode) {
  refuse(`${file} had its mode changed from ${bits(kind.mode)} to ${bits(held.mode)} while the check ran, which git does not report: the second check would run on a file the first did not, so what it says would not be about the mutation`, { ran: true });
}
// The target's own bytes last of all: a status read is no instant of its own, so an edit landing after git has looked
// at this path and before it reports leaves the tree clean, and this read is the one that still sees it. It catches,
// too, what status cannot see at all, as a path marked assume-unchanged holds.
let onDisk;
try {
  onDisk = contents(handle);
} catch (error) {
  refuse(`${file} could not be read again before the write (${error.code ?? error.message})`, { ran: true });
}
if (!onDisk.equals(bytes)) refuse(`${file} changed since this run read it, while the check ran: the mutation was worked out from the text that was there then, so writing it now would take that change away, and the restore after it would take it away again`, { ran: true });

// A write can leave the file cut short before it throws, so what follows a failed write is a restore like any other.
try {
  put(handle, mutated);
} catch (error) {
  undo(`${file} could not be written (${error.code ?? error.message})`);
}
// Read back what was written, by the rule in docs/test-practice.md: a verdict stands on the file as it is now.
let written;
try {
  written = contents(handle).toString('utf8');
} catch (error) {
  undo(`${file} could not be read back after the write (${error.code ?? error.message})`);
}
if (written !== after) undo(`${file} does not hold what was written to it`);
const left = written.split(from).length - 1;
process.stderr.write(`mutate: replaced ${found === 1 ? '1 occurrence' : `${found} occurrences`} in ${file}, ${left ? `${left} left in the text the replacement put there` : 'none left'}\n`);

// Accepted residual: the verdict is about the two runs of the check, and the second of them can leave the repository
// changed in ways no restore of one path undoes — a commit of its own, taking the mutation with it, or an edit to
// another file that is why it failed. The verdict still stands for what it says, the check passing and then failing,
// and the run holds the worktree against a second writer rather than policing what its own check does to the tree.
const ran = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
const restored = restore();
const ended = ran.error ? `could not start (${ran.error.code ?? ran.error.message})` : ran.signal ? `was ended by ${ran.signal}` : `exited ${ran.status}`;
const red = !ran.error && !ran.signal && ran.status !== 0;
const verdict = red
  ? 'the check passed before the mutation and failed with it in place, so it holds the behaviour the mutation took away'
  : 'the check did not fail with the mutation in place, so it holds nothing the mutation took away';
process.stderr.write(`mutate: the check ${ended}; ${verdict}\n`);
// A file left mutated outranks the verdict: whatever the check said, the tree is not as this run found it.
process.exit(restored ? (red ? 0 : 1) : 3);
