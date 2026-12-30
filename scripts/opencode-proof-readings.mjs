#!/usr/bin/env node
// What the live OpenCode probes last answered, and on which host, read off the § Live probe readings table of
// docs/providers/opencode.md and compared with the host installed on this machine.
//
//   node scripts/opencode-proof-readings.mjs    one line a row, then the verdict
//
// Exit status: 0 when every row was read on the installed host and passed there; 1 when a row was read on another
// release, or was read here and failed, which the summary tells apart because the answers differ — one asks for a run,
// the other says the claim does not hold here; 2 when no OpenCode is on PATH, which is no verdict at all rather than
// a pass. Nothing in `npm run check` runs this:
// a reading is taken by starting a host, and CI has none. It is the command an agent runs before quoting one of these
// probes as evidence, and the command a pull request names when it refreshes a row.
//
// Why the table and not a list here: the reading already lives on that page, and a second copy of it would be the one
// that goes stale. The table is read by its columns, never by prose, so a rewritten paragraph beside it changes
// nothing here and a changed cell changes the verdict.
//
// What it cannot see, which is most of what matters:
//   - whether a probe still passes. Only a run tells, and this starts none. A row says what the last run answered,
//     and a row read on an older host says nothing at all about the one installed.
//   - a probe with no row. test/opencode-proof-readings.test.mjs holds a row for every probe that takes the shared
//     live-host runner; a live probe outside that family is covered only once someone adds its row.
//   - a row edited until it is no table row to anyone: stripped of its pipes *and* moved out of the table. Inside the
//     table, or outside it with its pipes, such a row is refused; with neither, the page shows a person a paragraph
//     and this reads one. Asking for less than that pipe would make a wrapped paragraph, where a long path lands alone
//     on a line, into a reading and stop the command on a page nothing is wrong with.
//   - the embedded-SDK probes, whose version is a pinned dependency their own run asserts rather than the host of the
//     day (scripts/opencode-assignment-overlap-proof.mjs reads it out of @opencode/sdk's package.json). A dependency
//     bump fails those probes loudly; they cannot go stale the way a CLI reading does, and they have no row.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { sectionLines } from '../plugins/aidrian/lib/markdown-sections.mjs';
import { cliVersion, proofVersion } from './opencode-proof-version.mjs';

export const SECTION = 'Live probe readings';
export const PAGE = 'docs/providers/opencode.md';
const ROOT = path.resolve(import.meta.dirname, '..');

// The verdicts a row may carry. A row carries one run's answer, so there is no third state: a probe nobody ran has no
// row, and a row whose run was never finished is a row that claims nothing and is refused as malformed.
export const VERDICTS = ['passed', 'failed'];

// The rows of § Live probe readings, as { probe, version, verdict }: the probe's path relative to the repository root,
// the host version its last run was taken on, and what that run answered. A cell that is not one of those three things
// throws, because a row read loosely is a reading nobody took.
//
// The table is found by its own header and separator, never by the first line that happens to hold a `|`, and both
// outer pipes are optional, as they are to GitHub. Three rounds of review found three ways to hide a row from a reader
// bounded by the shape of the text around it — a sentence with a pipe in it, a separator deleted, a blank line pushed
// in front of the failing row — and each time the gate answered "three readings, all current" about a table that still
// held a failed one. So the last rule here is not a fourth guess at what the prose may not look like: every line of the
// section that parses as a reading row must be inside the table, whatever is around it. A row is then hidden only by
// deleting it, which is a visible edit, and nothing in this file claims to catch that.
const HEADER = ['Probe', 'Host version', 'Verdict'];
const PROBE = /^scripts\/opencode-[a-z0-9-]+\.mjs$/u;
const cellsOf = (line) => line.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((cell) => cell.trim());
// A line is a reading row by holding a `|` and naming a probe in its first cell, whatever else it has or lacks: a row
// that lost its other cells is still a row the table is missing. A sentence that opens with a probe's name is not one,
// its first cell being the whole sentence, and neither is a wrapped paragraph that leaves a path alone on a line — the
// residual stated in the header, and the reason the pipe is asked for.
const rowShaped = (line) => line.includes('|') && PROBE.test(cellsOf(line)[0].replaceAll('`', ''));

export function readReadings(page) {
  const lines = sectionLines(page, SECTION);
  if (!lines || lines.length === 0) throw new Error(`${PAGE} has no § ${SECTION}`);
  const at = lines.findIndex((line) => line.includes('|') && cellsOf(line).join('|') === HEADER.join('|'));
  if (at === -1) throw new Error(`§ ${SECTION} holds no table headed ${HEADER.join(' | ')}`);
  const separator = cellsOf(lines[at + 1] ?? '');
  if (separator.length !== HEADER.length || !separator.every((cell) => /^:?-{3,}:?$/u.test(cell))) {
    throw new Error(`§ ${SECTION}'s table has no separator of ${HEADER.length} cells`);
  }
  // The rows are the unbroken run under the separator, which a blank line ends, as it ends the table for GitHub. Every
  // line of that run is a row and one that is no reading throws rather than being read past, so a row stripped of its
  // cells, or of its pipes, where the table has it is refused instead of ending the table early.
  const end = lines.findIndex((line, index) => index > at + 1 && line.trim() === '');
  const rows = lines.slice(at + 2, end === -1 ? undefined : end).map((line) => {
    const cells = cellsOf(line);
    if (cells.length !== 3) throw new Error(`A reading row needs three cells, got ${cells.length}: ${cells.join(' | ')}`);
    const [probe, version, verdict] = cells;
    const script = probe.replaceAll('`', '');
    if (!PROBE.test(script)) throw new Error(`Not a probe path: ${probe}`);
    if (!VERDICTS.includes(verdict)) throw new Error(`Not a verdict: ${verdict} (${script})`);
    return { probe: script, version: proofVersion(version.replaceAll('`', '')), verdict };
  });
  const shaped = lines.filter(rowShaped).length;
  if (shaped !== rows.length) throw new Error(`§ ${SECTION} holds ${shaped} reading rows and ${rows.length} are in its table`);
  if (rows.length === 0) throw new Error(`§ ${SECTION}'s table holds no reading`);
  return rows;
}

export const readings = () => readReadings(readFileSync(path.join(ROOT, PAGE), 'utf8'));

// Newest first, as numbers: a release is three of them, so `2.10.0` is newer than `2.6.7` and a string comparison is not.
export function compareVersions(left, right) {
  const parts = (version) => proofVersion(version).split('.').map(Number);
  const [a, b] = [parts(left), parts(right)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at === -1 ? 0 : Math.sign(a[at] - b[at]);
}

// Each row against the installed host: `current` when that run was this host's and passed, `failing` when it was this
// host's and did not, `stale` when the host is newer than the run, `ahead` when it is older. Only `current` is evidence
// about the host in front of you.
export function stateOf(installed, { version, verdict }) {
  const order = compareVersions(version, installed);
  if (order < 0) return 'stale';
  if (order > 0) return 'ahead';
  return verdict === 'passed' ? 'current' : 'failing';
}

export const readingStates = (installed, rows) => rows.map((row) => ({ ...row, state: stateOf(installed, row) }));

// The installed host's release, or null when no OpenCode is on PATH. A `which` that fails is the absence; a version
// line this cannot read is not, and throws rather than passing for one.
export function installedVersion(run = execFileSync) {
  let binary;
  try {
    binary = run('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
  return cliVersion(run(binary, ['--version'], { encoding: 'utf8' }).trim());
}

// What the command prints and exits with, as { out, err, exit }, so the two answers and the status are held by a case
// rather than by the block that prints them. Two answers, because what to do about each differs: a reading taken on
// another release asks for a run, and one taken here that failed says this host has already answered.
export function summarise(installed, rows) {
  const row = ({ probe, version, verdict }, state) => `${state.padEnd(11)} ${version}  ${verdict.padEnd(6)}  ${probe}`;
  if (installed === null) {
    return { out: rows.map((reading) => row(reading, 'unknown')), exit: 2,
      err: [`No opencode on PATH: ${rows.length} readings compared with nothing.`] };
  }
  const states = readingStates(installed, rows);
  const count = (...wanted) => states.filter(({ state }) => wanted.includes(state)).length;
  const [unread, failing] = [count('stale', 'ahead'), count('failing')];
  const err = [];
  if (unread > 0) err.push(`${unread} of ${states.length} readings were taken on another release: re-run each before trusting it.`);
  if (failing > 0) err.push(`${failing} of ${states.length} readings were taken here and failed: that claim does not hold on this host.`);
  return { out: [`OpenCode ${installed} installed.`, ...states.map((reading) => row(reading, reading.state))],
    err, exit: err.length > 0 ? 1 : 0 };
}

if (process.argv[1] === import.meta.filename) {
  const { out, err, exit } = summarise(installedVersion(), readings());
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  process.exitCode = exit;
}
