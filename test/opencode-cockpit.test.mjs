import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { rows } from '../plugins/aidrian-opencode-mod/rows.mjs';
import { localTarget, readSnapshot } from '../plugins/aidrian-opencode-mod/snapshot.mjs';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
const session = 'ses_CockpitTest';

test('only a configured absolute CLI and a session in the launch directory qualify', () => {
  const directory = process.cwd();
  assert.deepEqual(localTarget(binary, directory, session), { binary, directory, session });
  assert.equal(localTarget('aidrian', directory, session), undefined);
  assert.equal(localTarget(binary, join(directory, 'elsewhere'), session), undefined);
  assert.equal(localTarget(binary, directory, '--help'), undefined);
});

test('snapshot CLI outside a project returns no invented signals', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cockpit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.deepEqual(await readSnapshot({ binary, directory, session }), { summary: [], details: [] });
});

test('configured prefixes reach the snapshot CLI and identify branch tickets', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cockpit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '-b', 'feat/eng-42-summary'], { cwd: directory });
  mkdirSync(join(directory, '.aidrian'));
  writeFileSync(join(directory, '.aidrian/config.json'), '{"version":1}');
  const result = await readSnapshot({ binary, directory, session }, undefined, 'OPS|ENG');
  assert.ok(result.summary.includes('Tickets: ENG-42'), JSON.stringify(result));
});

test('partial data and stale counts remain visible independently of handoff', () => {
  const snapshot = {
    tickets: [{ key: '#12' }], prs: null, errors: ['prs'], handoff: null,
    lessons: { open: 3, byTier: { P1: 1, P2: 2, P3: 0 } },
    worktrees: { mergedNotCleaned: 0, stale: true }, decisions: { provisional: 0 },
  };
  assert.deepEqual(rows(snapshot), [
    'Unavailable or partial: prs', 'Tickets: #12', 'Lessons 3 · P1 1 P2 2 P3 0', 'Merged worktrees: 0 (stale)',
  ]);
});

test('failure first in compact view; details preserve ledger order, closed changes and review context', () => {
  const prs = [1, 2, 3, 4, 5].map(number => ({ number, repo: 'org/repo', state: 'open', checks: null }));
  Object.assign(prs[3], {
    stale: true, unresolvedThreads: 2, checks: { passed: 1, failed: 2, pending: 3, skipped: 4 },
  });
  prs[4].state = 'merged';
  const summary = rows({ prs });
  assert.equal(summary[0], '#4 stale open · org/repo');
  assert.equal(summary[1], '  ✓1 ✗2 …3 skip 4');
  assert.ok(summary.includes('  checks unknown'));
  assert.equal(summary.at(-1), '+1 more · /cockpit');
  const details = rows({ prs }, true);
  assert.equal(details[0], '#1 open · org/repo');
  assert.ok(details.includes('2 unresolved threads'));
  assert.ok(details.includes('#5 merged · org/repo'));
});
