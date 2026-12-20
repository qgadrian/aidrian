import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dropIssueReads, READS_FOLDER } from '../plugins/aidrian/lib/project-issue-text.mjs';
import { markFolder } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { seedReads } from '../scripts/opencode-root-delete-proof.mjs';

const root = 'ses_disposable';
const control = 'ses_control';
const stop = { script: 'hook-stop.mjs', step: 'run', status: 0 };
const end = { ...stop, script: 'hook-session-end.mjs' };

function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), 'delete-proof-'));
  const env = { HOME: home, XDG_STATE_HOME: home };
  return { home, env };
}

test('only a successful SessionEnd after Stop with selective cleanup passes', () => {
  const options = fixture();
  const verify = seedReads(options.env, root, control);
  assert.throws(() => verify([stop, end]));
  dropIssueReads(root, options);
  verify([stop, end]);
  for (const rows of [[stop], [end], [end, stop], [stop, end, end],
    [stop, { ...end, status: 1 }], [stop, { ...end, step: 'skip' }]]) {
    assert.throws(() => verify(rows));
  }
  const folder = path.join(markFolder(options.env), READS_FOLDER, control);
  writeFileSync(path.join(folder, readdirSync(folder)[0]), '{}');
  assert.throws(() => verify([stop, end]));
  dropIssueReads(control, options);
  assert.throws(() => verify([stop, end]));
});

test('the control and target must be distinct session IDs', () => {
  const { env } = fixture();
  assert.throws(() => seedReads(env, root, root));
  assert.throws(() => seedReads(env, '../other', control));
});
