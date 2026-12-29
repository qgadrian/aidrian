#!/usr/bin/env node
// Makes one mutation of a tracked file, runs the check that is meant to go red without it, and restores the file, so
// that a "fails without the fix" result is about an edit that really happened.
//
//   node scripts/mutate.mjs --file <path> --from <literal> [--to <text>] -- <command> [args...]
//
// It replaces every occurrence of `--from` in `--file` with `--to`, empty by default, which strips it. Then it runs the
// words after `--` as an argument list, with no shell, and restores the file from HEAD whatever the run did.
//
// Exit: 0 when the mutation changed the file and the check failed, which is the case pinning the fix; 1 when the check
// passed with the fix taken away, which is a case that pins nothing; 2 when nothing was mutated and nothing ran.
//
// It refuses to start unless `git status --porcelain` prints nothing, by the rule in docs/test-practice.md, Keep the
// evidence of a run: a restore from the index would take the session's own uncommitted work with the mutation, and a
// case that then failed because the fix is gone reads exactly like one that failed for the reason under test.
//
// The refusals exist because a mutation is itself an untested claim, and a mutation that edited nothing reports a
// verdict all the same. Three shapes have been seen in one branch: a literal that never matched because the sentence it
// targeted wraps across lines, which this names as such; a replacement that leaves the text as it was; and a strip that
// left other mentions of the same words behind, which replacing every occurrence and reading the file back prevents.
// A check that is a bare `node --test` with a name filter is refused too, because that run answers `pass` about nothing
// when its filter selects nothing (run-failures.mjs, emptyFilter): the empty selection and the empty edit are the same
// hole in the same proof, so one command refuses both rather than two that each cover half.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { nameFilters } from './run-failures.mjs';

const USAGE = 'usage: node scripts/mutate.mjs --file <path> --from <literal> [--to <text>] -- <command> [args...]';

// The run's own options, and the command after `--`.
const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split === -1 ? argv : argv.slice(0, split);
const command = split === -1 ? [] : argv.slice(split + 1);
// An option's value, or null where the run gave it none. A repeated option is no option: only one of the two would
// decide, and a run that mutated the file it was not asked about would report on it with the same confidence.
const repeated = [];
const option = (name) => {
  const at = own.indexOf(name);
  if (at !== -1 && own.indexOf(name, at + 1) !== -1) repeated.push(name);
  return at === -1 ? null : own[at + 1] ?? null;
};

// Nothing was mutated and nothing ran: the one status that says so.
function refuse(problem) {
  process.stderr.write(`mutate: ${problem}. Nothing was mutated and nothing ran\n`);
  process.exit(2);
}

const file = option('--file');
const from = option('--from');
const to = option('--to') ?? '';
if (repeated.length) refuse(`${repeated.join(' and ')} given more than once, so which of them decides is this reader's to pick and no run's to rely on`);
if (!file || !from || !command.length) refuse(USAGE);

const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });

// What a read of the tree says, or a refusal naming the read that failed: an unreadable tree is never a clean one.
const status = git('status', '--porcelain');
if (status.status !== 0) refuse(`git could not read the working tree (${(status.stderr || status.error?.message || '').trim() || `exit ${status.status}`})`);
if (status.stdout.trim()) refuse('the working tree holds uncommitted changes, which a restore would take along with the mutation: commit the fix first, by docs/test-practice.md, Keep the evidence of a run');

// A bare `node --test` with a name filter cannot tell an empty selection from a real one, so a case it calls passed may
// have run no case at all: the repository's own runner refuses that, and this defers to it.
const program = path.basename(command[0]);
const runner = command.some((word) => word.endsWith('run-tests.mjs'));
if (/^node(?:\.exe)?$/u.test(program) && command.includes('--test') && !runner && nameFilters(command.slice(1)).length) {
  refuse('the check is a bare `node --test` with a name filter, which reports a pass when the filter selected no test case: run it as `node scripts/run-tests.mjs --test-name-pattern ...`, which refuses an empty selection');
}

let before;
try {
  before = readFileSync(file, 'utf8');
} catch (error) {
  refuse(`${file} could not be read (${error.code ?? error.message})`);
}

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

writeFileSync(file, after);
// Read back what was written, by the rule in docs/test-practice.md: a verdict stands on the file as it is now.
const written = readFileSync(file, 'utf8');
if (written !== after) refuse(`${file} does not hold what was written to it`);
const left = written.split(from).length - 1;
process.stderr.write(`mutate: replaced ${found === 1 ? '1 occurrence' : `${found} occurrences`} in ${file}, ${left ? `${left} left in the text the replacement put there` : 'none left'}\n`);

// The file as it was, from the commit and never the index, whatever the check did. Says so when the restore failed:
// a mutation left behind is worse than one never made.
function restore() {
  const done = git('checkout', 'HEAD', '--', file);
  const back = done.status === 0 && readFileSync(file, 'utf8') === before;
  if (!back) process.stderr.write(`mutate: ${file} could not be restored from HEAD (${(done.stderr || '').trim() || 'the file still differs'}): restore it by hand before anything else\n`);
  return back;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    restore();
    process.exit(2);
  });
}

const ran = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
const restored = restore();
const ended = ran.error ? `could not start (${ran.error.code ?? ran.error.message})` : ran.signal ? `was ended by ${ran.signal}` : `exited ${ran.status}`;
const red = !ran.error && !ran.signal && ran.status !== 0;
const verdict = red
  ? 'the check failed with the mutation in place, so it holds the behaviour the mutation took away'
  : 'the check did not fail with the mutation in place, so it holds nothing the mutation took away';
process.stderr.write(`mutate: the check ${ended}; ${verdict}\n`);
process.exit(restored && red ? 0 : 1);
