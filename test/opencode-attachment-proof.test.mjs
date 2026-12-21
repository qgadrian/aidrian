import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyAttachments, writeFixture } from '../scripts/opencode-attachment-proof.mjs';

const image = '/probe/probe after.png';
const reference = '![after](https://example.invalid/assets/probe-after)';
const result = { body: `## Evidence\n${reference}`, comments: [] };
const target = ['probe/fixture', '7'];
const upload = ['image', '--repo', target[0], image];
const embed = ['embed', ...target, 'Evidence', reference];
const view = ['view', ...target];
const calls = [
  ['preflight', 'failed'],
  ['preflight', 'ok'], ['confirm', 'declined', ...target, 'Evidence', image],
  ['preflight', 'ok'], ['confirm', 'approved', ...target, 'Evidence', image],
  upload, embed, view, embed, view,
];

test('only the simulated image call requires the exact fixture bytes', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'attachment-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  writeFixture(file);
  const png = file('probe after.png');
  const run = (...args) => spawnSync(process.execPath, ['recorder.cjs', ...args, png],
    { cwd, env: { HOME: cwd }, encoding: 'utf8' });
  const send = () => run('image', '--repo', target[0]);
  assert.equal(send().stdout.trim(), reference);
  const bytes = readFileSync(png);
  bytes[0] ^= 1;
  writeFileSync(png, bytes);
  assert.equal(send().status, 1);
  rmSync(png);
  assert.equal(send().status, 1);
  assert.equal(run('confirm', 'declined', ...target, 'Evidence').stdout.trim(), 'declined');
});

test('reject uploads after failed preflight, refusal or missed readback and reject target drift', () => {
  verifyAttachments(calls, image, result);
  for (const trace of [
    ...[1, 3, 8].map(index => calls.toSpliced(index, 0, upload)),
    calls.with(5, ['image', image]), calls.with(5, upload.with(2, 'other/repo')),
    calls.with(8, embed.with(2, '8')), calls.with(9, view.with(1, 'other/repo')),
    calls.slice(0, -2),
  ]) assert.throws(() => verifyAttachments(trace, image, result), assert.AssertionError);
});

test('readback requires a single reference in the confirmed body section', () => {
  for (const value of [
    { body: '', comments: [reference] }, { ...result, comments: [reference] },
    { body: `## Summary\n${reference}`, comments: [] },
  ]) assert.throws(() => verifyAttachments(calls, image, value), assert.AssertionError);
});
