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
// when the file was left other than this run found it, still mutated or holding what something else wrote, which
// outranks whatever the check said.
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
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
let kind;
let real;
try {
  kind = lstatSync(file);
  // Where the path leads, parents and all: read again before the write, it says whether the path still leads there.
  real = realpathSync(file);
} catch (error) {
  refuse(`${file} could not be read (${error.code ?? error.message})`);
}
if (!kind.isFile()) refuse(`${file} is no regular file, so what is written to it is not what a restore from HEAD brings back`);
if (kind.nlink > 1) refuse(`${file} is one of ${kind.nlink} paths holding these very bytes, and a write through it changes every one of them, where a restore from HEAD replaces this path alone`);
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

// The file as it was, written back from the very bytes this run read, whatever happened after the write: a checkout of
// the path out of HEAD puts the committed bytes there instead, which is another agent's loss whenever that agent
// edited the path while this run held the worktree. It writes over this run's own mutation and over nothing else: a
// file holding anything but that was written by something other than this run, and these bytes over it would take that
// away. Says so whenever the file did not come back: a mutation left behind is worse than one never made. Defined, and
// armed for a signal, before the first write, so every path from here on puts the file back.
function restore() {
  let standing;
  try {
    standing = readFileSync(file);
  } catch (error) {
    process.stderr.write(`mutate: ${file} could not be read to put it back (${error.code ?? error.message}): put it right by hand before anything else\n`);
    return false;
  }
  if (standing.equals(bytes)) return true;
  // What the path is now, read as late as the bytes are: the check that ran with the mutation in place could have
  // replaced the target with a link, or given it a second name, and a write through either lands where this run never
  // read — outside the worktree, where a link leads, or on a path no restore of this one has any business touching.
  // The bytes above can match through such a path, which is why they decide nothing by themselves.
  try {
    const target = lstatSync(file);
    if (!target.isFile() || target.nlink > 1 || realpathSync(file) !== real) {
      process.stderr.write(`mutate: ${file} is no longer the one regular file of its own that this run read, which the check that ran with the mutation in place made it, so nothing is written through it: a write would land where it leads now. Put it right by hand before anything else\n`);
      return false;
    }
  } catch (error) {
    process.stderr.write(`mutate: ${file} could not be read to put it back (${error.code ?? error.message}): put it right by hand before anything else\n`);
    return false;
  }
  if (!standing.equals(mutated)) {
    process.stderr.write(`mutate: ${file} holds neither this run's mutation nor the bytes it read, so something else wrote it after the mutation landed: it is left as it is, because this run's copy over it would take that write away. Put it right by hand before anything else\n`);
    return false;
  }
  try {
    writeFileSync(file, bytes);
    if (readFileSync(file).equals(bytes)) return true;
    process.stderr.write(`mutate: ${file} does not hold the bytes this run read, though they were written back to it: put it right by hand before anything else\n`);
  } catch (error) {
    process.stderr.write(`mutate: ${file} could not be put back (${error.code ?? error.message}): put it right by hand before anything else\n`);
  }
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
// The target's own bytes last of all, after git's walk of the tree: a status read is no instant of its own, so an edit
// that lands after git has looked at this path and before it reports leaves the tree clean, and this read is the one
// that still sees it. It catches, too, what status cannot see at all, as a path marked assume-unchanged holds. The
// write that follows is a second instant again, which no read can close without a lock no git command offers; what the
// order buys is that the narrowest window is the last one.
let onDisk;
try {
  onDisk = readFileSync(file);
} catch (error) {
  refuse(`${file} could not be read again before the write (${error.code ?? error.message})`, { ran: true });
}
if (!onDisk.equals(bytes)) refuse(`${file} changed since this run read it, while the check ran: the mutation was worked out from the text that was there then, so writing it now would take that change away, and the restore after it would take it away again`, { ran: true });

// A write can leave the file cut short before it throws, so what follows a failed write is a restore like any other.
try {
  writeFileSync(file, after);
} catch (error) {
  undo(`${file} could not be written (${error.code ?? error.message})`);
}
// Read back what was written, by the rule in docs/test-practice.md: a verdict stands on the file as it is now.
let written;
try {
  written = readFileSync(file, 'utf8');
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
