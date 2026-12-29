import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs, { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import { fileCandidate, fileOfferLines, fileOfferPrompt, takeKeptFiles } from '../plugins/aidrian/lib/project-kept-files.mjs';
import { appendToRun } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { chooseRecovery, runFixture, STARTED } from './project-start-fixture.mjs';

test('timeout file offer reaches only the next cache and never overwrites its fresh checkout', (t) => {
  // process-proof: the real start and sweep must retain dirty source bytes and deliver the next isolated cache.
  const fx = runFixture(t, { files: { 'source.js': 'base\n' } });
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  const normalCache = fs.readdirSync(path.join(old, 'cache'));
  writeFileSync(path.join(old, 'work', 'source.js'), 'unfinished\n');
  writeFileSync(path.join(old, 'work', 'new.js'), 'new unfinished\n');
  writeFileSync(path.join(old, 'work', 'AGENTS.md'), 'unreviewed instructions\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const ended = { event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at: new Date().toISOString() };
  appendToRun(fx.state, 'launch', () => ({ rows: [ended, { event: 'issue', key: 'ENG-1', state: 'open', at: ended.at }] }));
  const waited = fx.cmd(['wait', 'launch', '--max-wait', '0']);
  assert.equal(waited.exitCode, 0);
  const options = { found: fx.run(), key: 'ENG-1', branch: 'feat/eng-1-export', state: fx.state, folderOf: (n) => attemptFolder(fx.state, 'launch', 'ENG-1', n) };
  assert.equal(fileCandidate(options).folder, old);
  const refused = { ...options, found: { ...options.found, rows: options.found.rows.map((row) => row === options.found.rows.findLast((each) => each.event === 'ended') ? { ...row, reason: 'no_result' } : row) } };
  assert.match(fileCandidate(refused).why, /did not end/u);
  let launch;
  chooseRecovery(fx);
  const next = fx.cmd(['start', 'launch', 'ENG-1'], { spawn: (program, args, options) => {
    if (args[0] === '--bg') {
      const cache = path.join(path.dirname(options.cwd), 'cache');
      const stage = path.join(cache, 'unfinished-files');
      launch = { files: fs.readdirSync(cache), payloads: fs.readdirSync(stage).sort(), args,
        paths: JSON.parse(readFileSync(path.join(stage, 'manifest.json'))).files.map((file) => file.path).sort() };
    }
    return fx.claude.run(program, args, options);
  } });
  assert.equal(next.exitCode, 0, next.err.join('\n'));
  assert.ok(launch);
  assert.deepEqual(launch.files.sort(), [...normalCache, 'unfinished-files'].sort(), 'recovery adds only published data to the ordinary launch cache');
  assert.deepEqual(launch.payloads, ['manifest.json', 'payload-1', 'payload-2']);
  assert.ok(launch.args.every((arg) => !arg.includes(old)), 'no old path becomes a launch grant or prompt');
  assert.deepEqual(launch.paths, ['new.js', 'source.js']);
  const fresh = attemptFolder(fx.state, 'launch', 'ENG-1', 2);
  const manifestPath = path.join(fresh, 'cache', 'unfinished-files', 'manifest.json');
  assert.ok(existsSync(manifestPath), next.out.join('\n'));
  const manifest = JSON.parse(readFileSync(manifestPath));
  assert.deepEqual(manifest.files.map((file) => file.path).sort(), ['new.js', 'source.js']);
  assert.ok(manifest.refused.some((file) => file.path === 'AGENTS.md' && file.why === 'protected path'));
  assert.match(next.out.join('\n'), /not taken "AGENTS.md": "protected path"/u);
  assert.equal(readFileSync(path.join(fresh, 'work', 'source.js'), 'utf8'), 'base\n');
  assert.equal(existsSync(path.join(fresh, 'work', 'new.js')), false);
  assert.equal(readFileSync(path.join(old, 'work', 'source.js'), 'utf8'), 'unfinished\n');
  for (const file of manifest.files) assert.match(file.payload, /^payload-[1-9][0-9]*$/u);
  assert.equal(existsSync(path.join(fresh, 'cache', '.recovery-classifier')), false);
  const collision = takeKeptFiles({ candidate: fileCandidate(options), cache: path.join(fresh, 'cache'), baselineGit: path.join(fresh, 'git'), guards: () => false });
  assert.match(collision.why, /collision/u);
  assert.equal(readFileSync(manifestPath, 'utf8'), JSON.stringify(manifest));
});

test('file diagnostics cannot masquerade as committed offers or claim empty work was delivered', () => {
  const empty = { attempt: 1, count: 0, refused: 10, manifest: '/cache/manifest.json' };
  assert.match(fileOfferPrompt(empty).join('\n'), /no eligible files/u);
  assert.ok(fileOfferPrompt(empty).join('\n').includes(JSON.stringify(empty.manifest)));
  assert.ok(!fileOfferPrompt(empty).join('\n').includes('are staged'));
  assert.match(fileOfferLines('ENG-1', empty)[0], /no eligible files/u);
  for (const offer of [empty, { attempt: 1, why: 'unavailable' }, { ...empty, count: 1 }]) {
    assert.ok(fileOfferLines('ENG-1', offer).every((line) => !/^(?:offered|not taken) /u.test(line)));
  }
});

test('refusal diagnostics bound and escape hostile path and reason previews while retaining the manifest location', () => {
  const hostile = 'line\n\u001b[31m\u009b\u2028\u202e"\\path';
  const offer = {
    attempt: 1, count: 0, refused: 20, manifest: `/cache/${hostile}/manifest.json`,
    refusals: Array.from({ length: 20 }, (_, n) => ({ path: `${n}-${hostile}${'x'.repeat(10_000)}`, why: `linked\u202e${'\n'.repeat(1000)}` })),
  };
  const lines = fileOfferLines('ENG-1', offer);
  const details = lines.filter((line) => line.includes(': not taken "'));
  assert.equal(details.length, 10);
  assert.ok(details.every((line) => Buffer.byteLength(line) < 2600));
  assert.ok(lines.length <= 13);
  assert.ok(lines.some((line) => line.includes('10 more not taken')));
  const text = [...lines, ...fileOfferPrompt(offer)].join('\n');
  assert.doesNotMatch(text, /[\u001b\u009b\u2028\u202e]/u);
  assert.match(text, /\\n\\u001b\[31m\\u009b\\u2028\\u202e/u);
  assert.match(text, /truncated/u);
  assert.ok(!text.includes('x'.repeat(241)));
  assert.ok(!text.includes('offered 0 files'));
});

test('a refusal-only timeout start exposes protected-file reasons and manifest to the next session without an offer claim', (t) => {
  // process-proof: the actual retry launch must receive refusal diagnostics even when recovery selects no payload.
  const fx = runFixture(t, { files: { 'source.js': 'base\n' } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  writeFileSync(path.join(old, 'work', 'AGENTS.md'), 'unreviewed instructions\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at }, { event: 'issue', key: 'ENG-1', state: 'open', at }] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  chooseRecovery(fx);
  const next = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(next.exitCode, 0, next.err.join('\n'));
  const fresh = attemptFolder(fx.state, 'launch', 'ENG-1', 2);
  const manifestPath = path.join(fresh, 'cache', 'unfinished-files', 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  assert.deepEqual(manifest.files, []);
  assert.ok(manifest.refused.some((file) => file.path === 'AGENTS.md' && file.why === 'protected path'));
  const output = next.out.join('\n');
  assert.match(output, /no eligible files/u);
  assert.match(output, /not taken "AGENTS.md": "protected path"/u);
  assert.ok(output.includes(JSON.stringify(manifestPath)));
  assert.doesNotMatch(output, /offered \d+ files/u);
  const prompt = fx.claude.starts().at(-1).args.join('\n');
  assert.ok(prompt.includes(JSON.stringify(manifestPath)));
  assert.match(prompt, /no eligible files/u);
  assert.doesNotMatch(prompt, /are staged separately/u);
  assert.equal(readFileSync(path.join(old, 'work', 'AGENTS.md'), 'utf8'), 'unreviewed instructions\n');
  assert.equal(readFileSync(path.join(fresh, 'work', 'source.js'), 'utf8'), 'base\n');
  assert.deepEqual(fs.readdirSync(path.dirname(manifestPath)), ['manifest.json']);
});

test('candidate selection never falls back past an ineligible preceding nonvoid attempt', () => {
  const start = { event: 'start', key: 'ENG-1', branch: 'task', attempt: 1, outcome: 'started', child: STARTED[0].session,
    session: STARTED[0].session, id: STARTED[0].id, cwd: '/trusted/work', name: 'fixture', at: new Date().toISOString() };
  const rows = [start, { event: 'kept', key: 'ENG-1', attempt: 1 }, { event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout' }];
  const candidate = (extra) => fileCandidate({ found: { rows: [...rows, ...extra] }, key: 'ENG-1', branch: 'task', state: '/trusted', folderOf: (n) => `/trusted/${n}` });
  assert.equal(candidate([])?.attempt, 1);
  assert.equal(candidate([{ ...start, attempt: 2, outcome: 'void' }])?.attempt, 1);
  assert.match(candidate([{ ...start, attempt: 2 }]).why, /no retained/u);
  assert.match(candidate([{ ...start, attempt: 2, branch: 'other' }]).why, /another branch/u);
});

test('a failed classifier cleanup blocks the next real launch rather than merely dropping its offer', (t) => {
  // process-proof: only the real start path proves a recovery cleanup failure prevents the host launch.
  const fx = runFixture(t, { files: { 'source.js': 'base\n' } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  writeFileSync(path.join(old, 'work', 'source.js'), 'unfinished\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at }, { event: 'issue', key: 'ENG-1', state: 'open', at }] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  const starts = fx.claude.starts().length;
  const remove = fs.rmSync;
  let failed = false;
  t.mock.method(fs, 'rmSync', (file, options) => {
    if (!failed && String(file).endsWith('/.recovery-classifier')) {
      failed = true;
      throw new Error('injected cleanup failure');
    }
    return remove(file, options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const next = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(failed, true);
  assert.notEqual(next.exitCode, 0);
  assert.equal(fx.claude.starts().length, starts);
  assert.equal(readFileSync(path.join(old, 'work', 'source.js'), 'utf8'), 'unfinished\n');
});
