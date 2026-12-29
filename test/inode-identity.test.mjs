// Every place the plugin reads a file's identity reads it from a stat asked for `{ bigint: true }`, and the scan that
// says so (scripts/inode-identity.mjs) reads bindings, patterns, inline calls and discarded probes the way the plugin
// writes them. An inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly, so a plain stat's identity
// takes two files of one device -- 2^53 and 2^53 + 1 -- for one.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { identitySites, scanSource } from '../scripts/inode-identity.mjs';
import { roundingInodes } from './rounding-inodes.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/inode-identity.mjs');

// The identity reads that are not proven exact, each with why it stays. A site here still has to exist: a fix that lands
// takes its row with it, so the list never outlives what it excuses.
const ALLOWED = [
  {
    file: 'plugins/aidrian/lib/session-usage-cache.mjs',
    reads: ['stat.dev', 'stat.ino', 'cache.dev', 'cache.inode'],
    why: 'the identity crosses usage.json, which holds no BigInt; a match there takes another transcript\'s fold only when '
      + 'it also agrees in the hashed windows at the cache\'s offset, and that fold is display data (its SHORTCUT states the residual)',
  },
];

const shown = (site) => `${site.file}: ${site.receiver}.${site.field}`;

test('every identity read in the plugin comes from a { bigint: true } stat, but the listed ones', () => {
  const sites = identitySites();
  assert.ok(sites.length > 40, `the scan found ${sites.length} identity reads, so it is reading the plugin`);
  const excused = new Set(ALLOWED.flatMap(({ file, reads }) => reads.map((read) => `${file}: ${read}`)));
  const inexact = sites.filter((site) => site.from !== 'bigint');
  const unexcused = inexact.filter((site) => !excused.has(shown(site)));
  assert.deepEqual(unexcused.map((site) => `${site.from}: ${site.file}:${site.line}: ${site.receiver}.${site.field}`), [],
    'each of these reads a device and an inode that a Number rounds: ask its stat for { bigint: true }, or list it with the reason it stays');
  for (const read of excused) {
    assert.ok(inexact.some((site) => shown(site) === read), `${read} is listed as inexact and the scan no longer finds it: take its row out`);
  }
});

test('the four comparisons a rounded inode defeated read exact identifiers now', () => {
  const sites = identitySites();
  // The sites lesson 4f5e8f21 named, each by the name it compares: a reservation it unlinks on, a transcript tail the
  // unattended path trusts, the same-file test the config and write guards ask, and the staged link a setup unlinks on.
  for (const [file, receiver] of [
    ['plugins/aidrian/lib/session-folder.mjs', 'stat.dev'],
    ['plugins/aidrian/lib/unattended-mark.mjs', 'named.dev'],
    ['plugins/aidrian/lib/glob-links.mjs', 'x.dev'],
    ['plugins/aidrian/scripts/opencode-agent-setup.mjs', 'entry.dev'],
  ]) {
    const found = sites.filter((site) => shown(site) === `${file}: ${receiver}`);
    assert.equal(found.length > 0, true, `${file} no longer compares ${receiver}`);
    for (const site of found) assert.equal(site.from, 'bigint', `${file}:${site.line}`);
  }
});

test('the scan tells a bigint stat from a plain one through each way the plugin binds it', () => {
  const cases = {
    plain: 'const stat = fstatSync(fd);\nif (stat.ino === other) drop();\n',
    bigint: 'const stat = fstatSync(fd, { bigint: true });\nif (stat.ino === other) drop();\n',
    pattern: 'const { dev, ino } = fstatSync(fd, { bigint: true });\nconst s = lstatSync(f, { bigint: true });\nif (s.dev === dev) drop();\n',
    pair: 'const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];\nreturn x.ino === y.ino;\n',
    inline: 'return statSync(file, { bigint: true }).ino;\n',
  };
  assert.deepEqual(scanSource(cases.plain).map((site) => site.from), ['plain']);
  assert.deepEqual(scanSource(cases.bigint).map((site) => site.from), ['bigint']);
  assert.deepEqual(scanSource(cases.pattern).map((site) => [site.receiver, site.from]),
    [['{ } = fstatSync()', 'bigint'], ['{ } = fstatSync()', 'bigint'], ['s', 'bigint']], 'the pattern`s own reads, and the name held against them');
  assert.deepEqual(scanSource(cases.pair).map((site) => [site.receiver, site.from]), [['x', 'bigint'], ['y', 'bigint']]);
  assert.deepEqual(scanSource(cases.inline).map((site) => [site.receiver, site.from]), [['statSync()', 'bigint']]);
  // The identity a pattern takes off the stat itself is a read of its own, wherever the names go afterwards.
  const destructured = 'const { dev, ino } = statSync(f);\nreturn `${dev}:${ino}`;\n';
  assert.deepEqual(scanSource(destructured).map((site) => [site.receiver, site.field, site.from]),
    [['{ } = statSync()', 'dev', 'plain'], ['{ } = statSync()', 'ino', 'plain']]);
  assert.deepEqual(scanSource(destructured.replace('(f)', '(f, { bigint: true })')).map((site) => site.from), ['bigint', 'bigint']);
  // What a pattern reads is its properties, not the names it binds them under: a name that happens to spell one is no
  // read of it, and a renamed identity is still read by its own name.
  assert.deepEqual(scanSource('const { size: ino } = statSync(f);\nreturn ino;\n'), [], 'only `size` is read');
  assert.deepEqual(scanSource('const { ...ino } = statSync(f);\nreturn ino;\n'), [], 'a rest element reads no property');
  assert.deepEqual(scanSource('const { ino: n, dev } = statSync(f);\nreturn n + dev;\n').map((site) => [site.field, site.from]),
    [['ino', 'plain'], ['dev', 'plain']]);
  // Which call of a pair fills which name is more than the scan reads, so the weaker of the two answers for both.
  const mixedPair = 'const [x, y] = [statSync(a, { bigint: true }), statSync(b)];\nreturn x.dev === y.dev && x.ino === y.ino;\n';
  assert.deepEqual(scanSource(mixedPair).map((site) => [site.receiver, site.from]),
    [['x', 'plain'], ['y', 'plain'], ['x', 'plain'], ['y', 'plain']], 'one plain call in the pair');
  // What asks for the exact values is `bigint: true` as a property of the call's own options, read where it is written:
  // a value put together at run time, or one inside another object, asks for nothing the scan can see.
  const asked = (options) => `const s = statSync(f, ${options});\nreturn s.ino;\n`;
  for (const options of ['{ bigint: true }', '{ throwIfNoEntry: false, bigint: true }']) {
    assert.deepEqual(scanSource(asked(options)).map((site) => site.from), ['bigint'], options);
  }
  for (const options of ['{ bigint: true && on }', '{ options: { bigint: true } }', 'options', '{ bigint: on }']) {
    assert.deepEqual(scanSource(asked(options)).map((site) => site.from), ['plain'], options);
  }
  // A stat called under an `import { statSync as … }` name is a stat.
  assert.deepEqual(scanSource('import { lstatSync as peek } from \'node:fs\';\nconst s = peek(f);\nreturn s.ino;\n')
    .map((site) => [site.receiver, site.from]), [['s', 'plain']]);
  // A call of the file's own name is no stat call: the arguments of one never bind the name beside it.
  assert.deepEqual(scanSource('same(entry.stat, lstatSync(entry.target, { bigint: true }));\nconst s = lstatSync(f, { bigint: true });\nreturn s.ino;\n')
    .map((site) => [site.receiver, site.from]), [['s', 'bigint']]);
  // One plain binding among bigint ones answers for the name below it alone, since a file names a stat `stat` in
  // function after function.
  const mixed = 'const stat = lstatSync(a, { bigint: true });\nconst one = stat.ino;\nconst stat2 = statSync(b);\nconst two = stat2.ino;\n';
  assert.deepEqual(scanSource(mixed).map((site) => [site.receiver, site.from]), [['stat', 'bigint'], ['stat2', 'plain']]);
});

test('a read the scan cannot bind is exact only where the file stats nothing plainly', () => {
  const handed = 'const place = (stat) => `${stat.dev}:${stat.ino}`;\nconst read = (f) => lstatSync(f, { bigint: true });\n';
  assert.deepEqual(scanSource(handed).map((site) => site.from), ['bigint', 'bigint'], 'every stat of the file is bigint');
  const plain = `${handed}const probe = (f) => lstatSync(f);\n`;
  assert.deepEqual(scanSource(plain).map((site) => site.from), ['unresolved', 'unresolved'], 'a plain stat here could be the one handed in');
  // A stat the file was handed and calls, as lib/confine-guard.mjs takes a test's: the call is no stat call it knows,
  // so it has to ask for the exact values itself, and the file-wide rule decides only after it has.
  const injected = 'export function identity(file, stat = statSync) {\n  const { dev, ino } = stat(file, { bigint: true });\n  return `${dev}:${ino}`;\n}\n';
  assert.deepEqual(scanSource(injected).map((site) => [site.receiver, site.from]),
    [['{ } = stat()', 'bigint'], ['{ } = stat()', 'bigint']], 'the call asks for them, and the file itself stats nothing plainly');
  assert.deepEqual(scanSource(injected.replace(', { bigint: true }', '')).map((site) => site.from), ['plain', 'plain'],
    'the same call without them, whatever else the file stats');
  assert.deepEqual(scanSource(`${injected}const probe = (f) => lstatSync(f);\n`).map((site) => site.from), ['unresolved', 'unresolved']);
  // The stated residual: a wrapper of this file's own, whose options are inside it, reads the same way, because which
  // function a name holds is not something the scan reads. It asks for the options at the call, or for the read to be
  // listed -- and the plugin has no such wrapper.
  const wrapper = 'const fileStat = (file) => statSync(file, { bigint: true });\nconst { dev, ino } = fileStat(f);\nreturn `${dev}:${ino}`;\n';
  assert.deepEqual(scanSource(wrapper).map((site) => [site.receiver, site.field, site.from]),
    [['{ } = fileStat()', 'dev', 'plain'], ['{ } = fileStat()', 'ino', 'plain']],
    'the call says nothing about the stat behind it, whichever way that stat reads');
  // An existence probe throws its answer away, so it can reach no identity read and counts as no plain stat.
  const probed = `${handed}function seen(f) {\n  try {\n    lstatSync(f);\n  } catch {\n    return false;\n  }\n  return true;\n}\n`;
  assert.deepEqual(scanSource(probed).map((site) => site.from), ['bigint', 'bigint']);
});

// What the cases of the four comparisons stand on: the fault reports two files of one device as one `Number` and two
// 64-bit identifiers, in the type each call asked for, and leaves the disk's own answers behind it.
test('the rounding fault pairs the files it reports, and gives the disk back afterwards', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-rounding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = ['a', 'b', 'c', 'd'].map((name) => path.join(dir, name));
  for (const name of names) writeFileSync(name, name);
  const real = names.map((name) => statSync(name, { bigint: true }).ino);
  assert.equal(new Set(real.map(String)).size, 4, 'the disk hands out four inodes, and none of them rounds');
  const seen = roundingInodes((fault) => ({
    numbers: names.map((name) => statSync(name).ino),
    exact: names.map((name) => lstatSync(name, { bigint: true }).ino),
    files: fault.files(),
  }), { first: names });
  assert.equal(seen.files, 4);
  assert.equal(new Set(seen.exact.map(String)).size, 4, 'four files, four 64-bit identifiers');
  assert.deepEqual(seen.numbers, [2 ** 53, 2 ** 53, 2 ** 53 + 4, 2 ** 53 + 4], 'which a Number reads as two pairs');
  assert.equal(seen.exact.every((ino) => typeof ino === 'bigint'), true, 'a BigInt where the call asked for one');
  assert.equal(seen.numbers.every((ino) => typeof ino === 'number'), true, 'a Number where it did not');
  assert.deepEqual(names.map((name) => statSync(name, { bigint: true }).ino), real, 'the disk answers for itself again');
});

// The command's own answer, which is what a person re-reading this gets: exit 1 while any read is unproven, not only
// while one is plainly rounded, since an `unresolved` read is one the scan cannot answer for either.
test('the scan exits 1 for a read it cannot prove exact, and 0 when every read is', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-scan-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scan = (source) => {
    writeFileSync(path.join(dir, 'reader.mjs'), source);
    // process-proof: the exit status is the answer, and only the command's own process carries one.
    return spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  };
  const exact = scan('const s = statSync(f, { bigint: true });\nexport const key = `${s.dev}:${s.ino}`;\n');
  assert.equal(exact.status, 0, exact.stdout);
  assert.match(exact.stdout, /2 identity reads, 0 not proven to come from a \{ bigint: true \} stat \(0 from a stat this scan traced to a plain one\)/u);
  // No read here is plainly rounded, and none is proven: the stat the place is handed could be the plain one below it.
  const unproven = scan('const place = (stat) => `${stat.dev}:${stat.ino}`;\nconst probe = (f) => lstatSync(f);\n');
  assert.equal(unproven.status, 1, unproven.stdout);
  assert.match(unproven.stdout, /2 not proven to come from a \{ bigint: true \} stat \(0 from a stat this scan traced to a plain one\)/u);
  assert.match(unproven.stdout, /^unresolved: .*reader\.mjs:1: stat\.dev$/mu);
});

test('a device, an inode, or a stat call inside a string, a comment, or a regular expression is not code', () => {
  const quoted = 'const stat = fstatSync(fd, { bigint: true });\n// const old = statSync(f); old.ino\nconst text = "statSync(f).ino";\nconst re = /stat\\.ino/u;\nreturn stat.ino;\n';
  assert.deepEqual(scanSource(quoted).map((site) => [site.receiver, site.from]), [['stat', 'bigint']]);
});
