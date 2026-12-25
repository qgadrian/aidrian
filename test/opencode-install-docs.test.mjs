// The published OpenCode install instructions, read as a person following them in order would.
// Two defects this guards, both found by a live trial in a disposable home outside any checkout
// (OpenCode 2.6.7, macOS 26.7.5 and Linux aarch64): `plugin add` appends, so a pin added on top of the
// `#main` entry leaves two entries of one plugin ID and closes the update path with
// `Duplicate plugin ID: aidrian`; and `plugin remove` stays invisible to `plugin list` until the
// service restarts. Both are instruction defects, so the contract is on the instructions.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const DOC = path.join(import.meta.dirname, '..', 'docs', 'providers', 'opencode.md');
const text = readFileSync(DOC, 'utf8');

// The body of one heading, up to the next heading of the same or a higher level.
function section(title) {
  const level = title.replace(/[^#]/gu, '').length;
  const start = text.indexOf(`\n${title}\n`);
  assert.notEqual(start, -1, `missing section: ${title}`);
  const body = text.slice(start + title.length + 2);
  const next = body.search(new RegExp(String.raw`^#{1,${level}} `, 'mu'));
  return (next === -1 ? body : body.slice(0, next)).replace(/^\n+/u, '');
}

// A fenced shell block's command lines, in order.
function commands(body) {
  return [...body.matchAll(/```(?:sh|bash|console)\n([\s\S]*?)```/gu)]
    .flatMap(([, block]) => block.split('\n'))
    .map((line) => line.replace(/\s+#.*$/u, '').trim())
    .filter(Boolean);
}

test('the section parser reads one heading, not the ones after it', () => {
  assert.match(section('## Install'), /^The plugin installs as a package/u);
  assert.ok(!section('## Install').includes('\n## '));
  assert.ok(section('## Install').includes('### Verify the installed scripts'));
  assert.ok(!section('### Verify the installed scripts').includes('### '));
});

test('pinning a release tells the reader to remove the entry it replaces', () => {
  const install = section('## Install');
  const pin = install.slice(install.indexOf('Pinned to a release'));
  const lines = commands(pin.slice(0, pin.indexOf('\n### ') === -1 ? undefined : pin.indexOf('\n### ')));
  const add = lines.findIndex((line) => /^opencode plugin add .*#v/u.test(line));
  const remove = lines.findIndex((line) => /^opencode plugin remove /u.test(line));
  assert.ok(add !== -1, 'the pin instruction gives no tag install command');
  assert.ok(remove !== -1, 'the pin instruction never removes the entry the tag replaces, so both entries stay');
  assert.ok(remove < add, 'the removal must come before the tag install');
  assert.match(pin, /Duplicate plugin ID/u, 'the failure a reader who skips the removal meets is not named');
});

test('removal has its own instruction, with the restart that makes it visible', () => {
  const remove = section('### Remove the plugin');
  const lines = commands(remove);
  assert.ok(lines.some((line) => /^opencode plugin remove /u.test(line)), 'no removal command');
  assert.ok(lines.some((line) => /^opencode service restart$/u.test(line)), 'no service restart after removal');
  assert.match(remove, /plugin list/u, 'what a reader sees before the restart is not named');
});

test('an install can be verified without a checkout of this repository', () => {
  const trial = section('### Install trial outside a checkout');
  const lines = commands(trial);
  assert.ok(lines.some((line) => /^opencode plugin list$/u.test(line)), 'no checkout-free install check');
  assert.ok(lines.some((line) => /^command -v aidrian$/u.test(line)), 'no check of the installed executable');
  // Every command a reader outside a checkout runs must be the installed `aidrian` or OpenCode itself,
  // never a `node scripts/...` path that only a checkout has.
  for (const line of lines) {
    assert.doesNotMatch(line, /^node scripts\//u, `${line} needs a checkout of this repository`);
  }
});
