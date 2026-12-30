// The live OpenCode probes record what they answered and on which host, and nothing in this suite starts one: a probe
// is opt-in, needs a real host, and the suite passes whatever state it is in. So what a check can see here is not
// whether a probe passes — only a run tells that — but whether its reading still belongs to the host in front of the
// reader, and whether the probe's own output names the release it read rather than one written into it.
//
// The reading that went stale unseen was scripts/opencode-assignment-proof.mjs: its parser was written for 2.6.7, the
// page recorded that version, 2.7.0 changed the payload on both sides of what it bounded, and the only suite reference
// to its runner substitutes the runner for a fabricated version string, so every job stayed green while the probe
// failed outright on the installed host (#1421 repaired it, this holds the class).
//
// What these cases cannot see, each measured rather than reasoned:
//   - whether any probe passes. No case here starts a host. The verdict column carries one run's answer and this holds
//     its shape, never its truth.
//   - a live probe with no row. The coverage case below asks for a row for every probe that takes the shared
//     live-host runner, which is the family the stale one belongs to, and allows rows beyond it. A live probe outside
//     that family — one on `runSkillProof`, say — is covered only once someone adds its row.
//   - an `SDK <version>` literal. Those probes pin the SDK as a dependency and assert the pin in their own run
//     (scripts/opencode-assignment-overlap-proof.mjs reads it out of @opencode/sdk's package.json), so the literal is
//     read from the thing it names. Only `OpenCode <version>`, the host of the day, is refused below.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PAGE, SECTION, VERDICTS, compareVersions, installedVersion, readReadings, readingStates, stateOf, summarise }
  from '../scripts/opencode-proof-readings.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const page = readFileSync(path.join(ROOT, PAGE), 'utf8');
const rows = readReadings(page);
const source = (name) => readFileSync(path.join(SCRIPTS, name), 'utf8');
const probes = readdirSync(SCRIPTS).filter((name) => /^opencode-.*\.mjs$/u.test(name));

// The probes that take the shared live-host runner, derived from their imports rather than listed here: the module
// that defines `runBrief` and `runBriefPair`, and every script that imports it. A new sibling joins this family by
// importing the runner, and fails the coverage case below until its reading is recorded.
const RUNNER = 'opencode-brief-compaction-proof.mjs';
const family = [RUNNER, ...probes.filter((name) => source(name).includes(`./${RUNNER}`))];

test('every row names a probe that exists, on a release, with a verdict', () => {
  assert.ok(rows.length > 0, `§ ${SECTION} records no reading`);
  for (const { probe, version, verdict } of rows) {
    assert.ok(probes.includes(path.basename(probe)), `${probe} is no probe in scripts/`);
    assert.match(version, /^2\.\d+\.\d+$/u);
    assert.ok(VERDICTS.includes(verdict));
  }
  assert.equal(new Set(rows.map((row) => row.probe)).size, rows.length, 'a probe is recorded twice');
});

test('every probe on the shared live-host runner records its reading', () => {
  assert.ok(family.length > 1, 'the runner family was derived as the runner alone');
  const recorded = new Set(rows.map((row) => path.basename(row.probe)));
  for (const name of family) assert.ok(recorded.has(name), `scripts/${name} takes the live-host runner and records no reading in § ${SECTION}`);
});

test('a reading belongs to the host it was read on, and to no later one', () => {
  const passed = { probe: 'scripts/opencode-assignment-proof.mjs', version: '2.6.7', verdict: 'passed' };
  assert.equal(stateOf('2.6.7', passed), 'current');
  assert.equal(stateOf('2.7.0', passed), 'stale');
  assert.equal(stateOf('2.10.0', passed), 'stale');
  assert.equal(stateOf('2.6.6', passed), 'ahead');
  assert.equal(stateOf('2.6.7', { ...passed, verdict: 'failed' }), 'failing');
  assert.equal(stateOf('2.7.0', { ...passed, verdict: 'failed' }), 'stale');
  // A release is three numbers, not a string: 2.10.0 is newer than 2.6.7 and sorts before it as text.
  assert.equal(compareVersions('2.10.0', '2.6.7'), 1);
  assert.equal(compareVersions('2.6.7', '2.10.0'), -1);
  assert.equal(compareVersions('2.7.0', '2.7.0'), 0);
  const states = readingStates('2.7.0', rows).map(({ state }) => state);
  assert.equal(states.length, rows.length);
  assert.ok(states.every((state) => ['current', 'stale', 'ahead', 'failing'].includes(state)));
});

test('a row read loosely is refused rather than read past', () => {
  const table = (...cells) => `## ${SECTION}\n\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n| ${cells.join(' | ')} |\n`;
  assert.deepEqual(readReadings(table('`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0', 'passed')),
    [{ probe: 'scripts/opencode-brief-compaction-proof.mjs', version: '2.7.0', verdict: 'passed' }]);
  for (const cells of [
    ['`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0'],
    ['`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0', 'passed', 'extra'],
    ['`plugins/aidrian/lib/cli.mjs`', '2.7.0', 'passed'],
    ['`scripts/opencode-brief-compaction-proof.mjs`', 'latest', 'passed'],
    ['`scripts/opencode-brief-compaction-proof.mjs`', '1.14.0', 'passed'],
    ['`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0', 'unknown'],
    ['`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0', ''],
  ]) assert.throws(() => readReadings(table(...cells)), Error, cells.join(' | '));
  // A page that lost the section, and one whose section lost its table, each throw rather than reporting no reading.
  assert.throws(() => readReadings('## Limits\n\nNo readings here.\n'), /no § /u);
  assert.throws(() => readReadings(`## ${SECTION}\n\nThe table went missing.\n`), /holds no table/u);
});

// Every way a round of review found to hide the failing row from this reader. Each leaves a section that still holds
// the reading and a page a person still reads as a table; none may leave the reader answering about the rest of it.
test('no edit short of deleting a row hides it from the reader', () => {
  const kept = '| `scripts/opencode-brief-compaction-proof.mjs` | 2.7.0 | passed |';
  const failing = '| `scripts/opencode-brief-retirement-proof.mjs` | 2.7.0 | failed |';
  const head = `## ${SECTION}\n\nA reading of \`passed | failed\`, taken on a release.\n`;
  const table = `| Probe | Host version | Verdict |\n| --- | --- | --- |\n${kept}\n${failing}\n`;
  // The sentence above the table holds a pipe, and the table is still found by its own header.
  assert.equal(readReadings(`${head}\n${table}`).length, 2);
  // A separator deleted, a header reworded, and a blank line pushed in front of the failing row: each throws, where
  // each used to leave the reader reporting the row above it and nothing about this one.
  assert.throws(() => readReadings(`${head}\n| Probe | Host version | Verdict |\n${kept}\n${failing}\n`), /no separator/u);
  assert.throws(() => readReadings(`${head}\n| Probe | Release | Verdict |\n| --- | --- | --- |\n${kept}\n${failing}\n`), /holds no table headed/u);
  assert.throws(() => readReadings(`${head}\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n${kept}\n\n${failing}\n`),
    /holds 2 reading rows and 1 (?:is|are) in its table/u);
  // A paragraph under the table, after the blank line GitHub needs there, is prose and ends it.
  assert.equal(readReadings(`${head}\n${table}\nRun the probe named, then move its row.\n`).length, 2);
  // A line that names a probe inside a sentence is prose, not a row moved out: it reads as no reading either way.
  assert.equal(readReadings(`${head}\n${table}\nAnd ${failing}\n`).length, 2);
  // A row stripped of its other cells, and one stripped of every pipe, are rows the table is missing, not prose, while
  // the table still holds them: both used to end the table and leave the reader reporting the passing row above.
  for (const stripped of ['| `scripts/opencode-brief-retirement-proof.mjs` |', '`scripts/opencode-brief-retirement-proof.mjs`']) {
    assert.throws(() => readReadings(`${head}\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n${kept}\n${stripped}\n`), Error, stripped);
  }
  // Out of the table and stripped of its pipes both, it is a paragraph to a person reading the page and read as one
  // here: the residual this reader states, and the price of never calling a wrapped paragraph a reading.
  const one = `${head}\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n${kept}\n`;
  const path = '`scripts/opencode-brief-retirement-proof.mjs`';
  assert.equal(readReadings(`${one}\n${path}\n`).length, 1);
  assert.equal(readReadings(`${one}\nTo read it again, run\n${path}\nwith the host installed.\n`).length, 1);
  // A separator narrower than the header makes the table invalid to GitHub too, and a table with no row at all
  // compares nothing: neither reads as "every reading is current".
  assert.throws(() => readReadings(`${head}\n| Probe | Host version | Verdict |\n| --- | --- |\n${kept}\n${failing}\n`), /separator of 3 cells/u);
  assert.throws(() => readReadings(`${head}\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n\nRun the probe named.\n`), /holds no reading/u);
});

test('the summary tells a failed run from a reading taken on another release, and exits 1 for both', () => {
  const rows = [
    { probe: 'scripts/opencode-brief-compaction-proof.mjs', version: '2.7.0', verdict: 'passed' },
    { probe: 'scripts/opencode-assignment-proof.mjs', version: '2.6.7', verdict: 'passed' },
    { probe: 'scripts/opencode-brief-retirement-proof.mjs', version: '2.7.0', verdict: 'failed' },
  ];
  const both = summarise('2.7.0', rows);
  assert.equal(both.exit, 1);
  assert.deepEqual(both.err, [
    '1 of 3 readings were taken on another release: re-run each before trusting it.',
    '1 of 3 readings were taken here and failed: that claim does not hold on this host.',
  ]);
  assert.match(both.out[0], /^OpenCode 2\.7\.0 installed\.$/u);
  assert.deepEqual(both.out.slice(1).map((line) => line.split(/\s+/u)[0]), ['current', 'stale', 'failing']);
  // One answer at a time, and none when every row is this host's: the status never comes from the count of rows.
  assert.deepEqual(summarise('2.7.0', rows.slice(0, 2)).err, [both.err[0].replace('1 of 3', '1 of 2')]);
  assert.deepEqual(summarise('2.7.0', [rows[0], rows[2]]).err, [both.err[1].replace('1 of 3', '1 of 2')]);
  assert.deepEqual(summarise('2.7.0', [rows[0]]), { out: ['OpenCode 2.7.0 installed.',
    'current     2.7.0  passed  scripts/opencode-brief-compaction-proof.mjs'], err: [], exit: 0 });
  // No host is no verdict: every row reads `unknown`, the status is its own, and no row is called current.
  const none = summarise(null, rows);
  assert.equal(none.exit, 2);
  assert.deepEqual(none.err, ['No opencode on PATH: 3 readings compared with nothing.']);
  assert.ok(none.out.every((line) => line.startsWith('unknown')));
});

test('a row without its outer pipes is read, and a line of the table that is no row is refused', () => {
  const row = ['`scripts/opencode-brief-compaction-proof.mjs`', '2.7.0', 'passed'];
  const failing = ['`scripts/opencode-brief-retirement-proof.mjs`', '2.7.0', 'failed'];
  const page = (...lines) => `## ${SECTION}\n\n| Probe | Host version | Verdict |\n| --- | --- | --- |\n${lines.join('\n')}\n`;
  // GitHub renders all four spellings as the same table, so all four are the same reading. A reader that took only
  // the first would answer "one reading, current" about a table whose failing row it dropped.
  for (const bare of [failing.join(' | '), `| ${failing.join(' | ')}`, `${failing.join(' | ')} |`]) {
    assert.deepEqual(readReadings(page(`| ${row.join(' | ')} |`, bare)).map(({ verdict }) => verdict), ['passed', 'failed']);
  }
  // Any line inside the table that parses as no row stops the read rather than being skipped past, a line with no
  // pipe at all included: only the blank line GitHub needs under a table ends it.
  assert.throws(() => readReadings(page(`| ${row.join(' | ')} |`, '| one | two |')), /needs three cells/u);
  assert.throws(() => readReadings(page(`| ${row.join(' | ')} |`, '| a probe | 2.7.0 | passed |')), /Not a probe path/u);
  assert.throws(() => readReadings(page(`| ${row.join(' | ')} |`, 'and the retirement probe fails')), /needs three cells/u);
  // Prose after the table is outside the block the rows come from, so it is read as no row at all.
  assert.equal(readReadings(`${page(`| ${row.join(' | ')} |`)}\nRun the probe named, then move its row.\n`).length, 1);
});

test('an absent host is no reading and no pass', () => {
  const which = (command) => { if (command === '/usr/bin/which') throw new Error('not found'); return ''; };
  assert.equal(installedVersion(which), null);
  const run = (command) => (command === '/usr/bin/which' ? '/opt/homebrew/bin/opencode\n' : 'opencode v2.7.0\n');
  assert.equal(installedVersion(run), '2.7.0');
  // A version line it cannot read is not an absent host: it throws instead of answering null, which a caller reports
  // as "no opencode on PATH".
  assert.throws(() => installedVersion((command) => (command === '/usr/bin/which' ? '/bin/opencode\n' : 'v2.7.0\n')),
    assert.AssertionError);
});

// The command itself, with a stub answering for `opencode`: the formatter's answer above says nothing about which
// stream each line reaches or whether the status is set at all, and a diagnostic on stdout reads as a pass to a caller
// that only checks the status.
test('the command puts its verdict on stderr and its status on the process', (t) => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'readings-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // `PATH` is the fixture folder alone: the command resolves `/usr/bin/which` itself and the stub's `#!/bin/sh` is the
  // kernel's to find, so an OpenCode installed in `/usr/bin` cannot answer for the stub or for the absent host.
  // process-proof: which stream each line reaches and what status the process exits with are observable only from outside it.
  const command = (bin) => spawnSync(process.execPath, ['scripts/opencode-proof-readings.mjs'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: bin } });
  const stub = (version) => {
    writeFileSync(path.join(dir, 'opencode'), `#!/bin/sh\necho "opencode v${version}"\n`, { mode: 0o700 });
    // process-proof: the release comes from a stub on PATH, which only a child of this test can be given.
    return command(dir);
  };
  // Each run is held to what `summarise` answers for the same release, never to a verdict written in here: the rows
  // come from the page, so a row that moves once its probe is re-run would turn a pinned verdict into a false failure.
  // Which words each answer uses, and that the two differ, is the case above; this one is about the streams and the
  // status, which a return value cannot say. Two releases, because one of them owes an answer whatever the page holds.
  const newest = rows.map(({ version }) => version).sort(compareVersions).at(-1);
  for (const version of ['2.6.0', newest]) {
    const { status, stdout, stderr } = stub(version);
    const answer = summarise(version, rows);
    const written = (text) => text.split('\n').filter((line) => line.trim() !== '');
    assert.equal(status, answer.exit, version);
    // Both streams whole, not only what each must hold: a command that printed its refusal to stdout as well would
    // pass a check that asked stdout for the rows and nothing more, and the caller reading the rows would never see it.
    assert.deepEqual(written(stderr), answer.err, version);
    assert.deepEqual(written(stdout), answer.out, version);
  }
  // An older release than every row owes an answer whatever the verdicts are, so this case can never pass on silence.
  assert.ok(summarise('2.6.0', rows).err.length > 0, 'the page holds no reading older releases are measured against');
  // No opencode at all: no verdict rather than a pass, and no row called current.
  // process-proof: an empty PATH is the absent host, and this process has `opencode` on its own.
  const absent = command(path.join(dir, 'empty'));
  assert.equal(absent.status, 2);
  assert.match(absent.stderr, /No opencode on PATH: \d+ readings compared with nothing\.$/mu);
  assert.doesNotMatch(absent.stdout, /current/u);
});

test('a probe names the release it read, never one written into it', () => {
  const written = probes.flatMap((name) => [...source(name).matchAll(/['"`]OpenCode (\d+\.\d+\.\d+)/gu)]
    .map((found) => `scripts/${name}: OpenCode ${found[1]}`));
  assert.deepEqual(written, [], 'a probe prints a release it did not read, which reads the same three releases later');
});
