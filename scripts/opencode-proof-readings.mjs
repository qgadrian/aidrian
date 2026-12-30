#!/usr/bin/env node
// What the live OpenCode probes last answered, and on which host, read off the § Live probe readings table of
// docs/providers/opencode.md and compared with the host installed on this machine.
//
//   node scripts/opencode-proof-readings.mjs    one line a row, then the verdict
//
// Exit status: 0 when every row was read on the installed host and passed there; 1 when a row was not, naming each;
// 2 when no OpenCode is on PATH, which is no verdict at all rather than a pass. Nothing in `npm run check` runs this:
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
export function readReadings(page) {
  const lines = sectionLines(page, SECTION);
  if (!lines || lines.length === 0) throw new Error(`${PAGE} has no § ${SECTION}`);
  const rows = lines.filter((line) => line.trimStart().startsWith('|'))
    .map((line) => line.trim().slice(1, -1).split('|').map((cell) => cell.trim()));
  if (rows.length < 3) throw new Error(`§ ${SECTION} holds no table`);
  return rows.slice(2).map((cells) => {
    const [probe, version, verdict] = cells;
    if (cells.length !== 3) throw new Error(`A reading row needs three cells, got ${cells.length}: ${cells.join(' | ')}`);
    const script = probe.replaceAll('`', '');
    if (!/^scripts\/opencode-[a-z0-9-]+\.mjs$/u.test(script)) throw new Error(`Not a probe path: ${probe}`);
    if (!VERDICTS.includes(verdict)) throw new Error(`Not a verdict: ${verdict} (${script})`);
    return { probe: script, version: proofVersion(version.replaceAll('`', '')), verdict };
  });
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

if (process.argv[1] === import.meta.filename) {
  const rows = readings();
  const installed = installedVersion();
  if (installed === null) {
    for (const { probe, version, verdict } of rows) console.log(`unknown     ${version}  ${verdict.padEnd(6)}  ${probe}`);
    console.error(`No opencode on PATH: ${rows.length} readings compared with nothing.`);
    process.exitCode = 2;
  } else {
    const states = readingStates(installed, rows);
    console.log(`OpenCode ${installed} installed.`);
    for (const { probe, version, verdict, state } of states) console.log(`${state.padEnd(11)} ${version}  ${verdict.padEnd(6)}  ${probe}`);
    const owed = states.filter(({ state }) => state !== 'current');
    if (owed.length > 0) {
      console.error(`${owed.length} of ${states.length} readings are not this host's: re-run each before trusting it.`);
      process.exitCode = 1;
    }
  }
}
