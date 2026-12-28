import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withHome } from '../scripts/opencode-attended-proof.mjs';
import { concurrentTerminal, terminal, verify, verifyConcurrent } from '../scripts/opencode-running-agents-proof.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const agent = (title, extra = {}) => ({ title, status: 'running', owned: true,
  model: 'localprobe/probe', variant: null, ...extra });
const alpha = agent('Run ALPHA');
const beta = agent('Run BETA');

test('current proof reports and instructions describe the animated Running marker', () => {
  const proof = readFileSync(new URL('../scripts/opencode-running-agents-proof.mjs', import.meta.url), 'utf8');
  const docs = readFileSync(new URL('../docs/providers/opencode.md', import.meta.url), 'utf8');
  const report = proof.slice(proof.indexOf('console.log(`OpenCode ${version}: the list'));
  for (const title of ['ALPHA', 'BETA']) assert.ok(report.includes(`\`Run ${title}\``));
  for (const text of [proof, docs]) {
    assert.doesNotMatch(text, /◐ Run (?:WORKER|ALPHA|BETA)/u);
    for (const title of ['ALPHA', 'BETA']) assert.ok(text.includes(`\`Run ${title}\``));
    // The marker the matcher accepts is the glyph and the title. A description that still quotes the word the row no
    // longer paints beside the title is drift, and reads as a pace the probe cannot take.
    assert.doesNotMatch(text, /Running · Run (?:WORKER|ALPHA|BETA)/u);
  }
  assert.ok(docs.includes('`Run WORKER`'));
});

test('the agent list must rise to both children and then fall one at a time to none', () => {
  const states = [[], [alpha], [alpha, beta], [beta], []];
  assert.deepEqual(verifyConcurrent(states), [['Run ALPHA', 'localprobe/probe', null], ['Run BETA', 'localprobe/probe', null]]);
  for (const broken of [
    [[], [alpha], [beta], []], // never held both
    [[], [alpha, beta], [beta], [alpha, beta], []], // rose again after falling
    [[], [alpha, beta], [beta]], // the rows never disappeared
    [[], [alpha, beta], [beta], [], [beta]], // a row returned after the list emptied
    [[], [alpha, beta], [alpha, beta], [beta], []], // stalled at both instead of falling by one
    [[], [alpha, agent('Run BETA', { owned: false })], [beta], []], // a row outside this root's family
    [[], [alpha, agent('Run BETA', { status: 'idle' })], [beta], []], // a row that was not running
    // Before the two-child state the whole-row comparisons read nothing, so only the per-row check covers these.
    [[], [agent('Run ALPHA', { owned: false })], [alpha, beta], [beta], []], // an early row outside this root's family
    [[], [agent('Run ALPHA', { status: 'idle' })], [alpha, beta], [beta], []], // an early row that was not running
    [[], [alpha, agent('Run GAMMA')], [beta], []], // an unexpected child title
    [[], [alpha, beta], [alpha], []], // the released child stayed and the held one left
  ]) assert.throws(() => verifyConcurrent(broken), assert.AssertionError);
});

test('requires the held child, completed delivery and both final idle events', () => {
  const root = { role: 'ROOT', sessionID: 'root' };
  const events = [root, root, { role: 'WORKER', sessionID: 'child' },
    { sessionID: 'root', background: [{ childSessionID: 'child' }] },
    { sessionID: 'child', parentID: 'root', background: [] },
    { ...root, users: ['<background-result kind="subagent" sessionID="child" state="completed" description="Run WORKER">\nWORKER_DONE\n</background-result>'] },
    { sessionID: 'root', background: [] }];
  verify(events, 'root', 'child');
  for (const index of [6, 4]) {
    const reordered = events.with(5, events[index]).with(index, events[5]);
    assert.throws(() => verify(reordered, 'root', 'child'), assert.AssertionError);
  }
  for (const index of [4, 6]) assert.throws(() => verify(events.toSpliced(index, 1), 'root', 'child'));
  assert.throws(() => verify(events, 'root', 'other'));
  events[5].users = [];
  assert.throws(() => verify(events, 'root', 'child'));
});

test('only the exact cockpit heading and marked child title release the child',
  { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, async t => {
    if (spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize']).status !== 0)
      return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
    for (const [row, rendered] of [
      ['Running agents · 1 ◓ Run WORKER', true],
      ['Running agents · 1 Run WORKER', false],
      ['Run WORKER', false],
      ['Running agents · 10 ◐ Run WORKER', false],
      ['Running agents · 1 ◐ Run WORKERS', false],
    ]) {
      await withHome(tmpdir(), async dir => {
        const result = spawnSync('python3', ['-c', terminal, '1', 'python3', '-c',
          `import time; print("CockpitTrial ${row} CockpitIdle", flush=True); time.sleep(3)`],
        { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8' });
        if (rendered) assert.equal(result.status, 0, result.stderr);
        else assert.match(result.stderr, /TimeoutError/u);
        assert.equal(existsSync(join(dir, 'rendered')), rendered, row);
      });
    }
  });

test('only the exact two-agent heading with both child titles releases the first child',
  { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, async t => {
    // process-proof: this build of python3 must sit the forked terminal at the driver's own window size.
    if (spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize']).status !== 0)
      return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
    for (const [row, released] of [
      ['Running agents · 2 ◑ Run ALPHA ◒ Run BETA', true],
      ['Running agents · 2 ◐ Run ALPHA', false],
      ['Running agents · 20 ◐ Run ALPHA ◐ Run BETA', false],
      ['Agents · 2 ◐ Run ALPHA ◐ Run BETA', false],
      ['Running agents · 2 Run ALPHA ◐ Run BETA', false],
    ]) {
      await withHome(tmpdir(), async dir => {
        // process-proof: only a pseudo-terminal reader decides which markers it accepted before the release.
        const result = spawnSync('python3', ['-c', concurrentTerminal, '1', 'python3', '-c',
          `import time; print("CockpitTrial ${row} CockpitIdle", flush=True); time.sleep(3)`],
        { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8' });
        if (released) assert.equal(result.status, 0, result.stderr);
        else assert.match(result.stderr, /TimeoutError/u);
        assert.equal(existsSync(join(dir, 'release-ALPHA')), released, row);
      });
    }
  });
