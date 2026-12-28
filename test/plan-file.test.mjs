// lib/plan-file.mjs: the plan format's one parser, shared by `aidrian plan` and every read-only reader of a plan, and
// the readers that count a plan's marks — its `workspace_decision.worktree_path`, its own status, and its slice statuses.
// lib/fs.mjs's headText, the head read those readers scan a plans folder with, is covered here too: an fs.mjs reader is
// covered by its consumer's own test file, as test/stale-body.test.mjs covers headObjects.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parse } from 'yaml';

import { decodeScalar } from '../plugins/aidrian/lib/frontmatter.mjs';
import { headText } from '../plugins/aidrian/lib/fs.mjs';
import { planStatus, REFUSED, sliceCounts, SLICE_STATUSES, workspaceDecision } from '../plugins/aidrian/lib/plan-file.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const FENCE = '```';
const POSIX = process.platform !== 'win32';
const WITHOUT_POSIX = !POSIX && `${SKIP_REQUIRES}POSIX uids, symlinks and named pipes`;
const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/lib/plan-cli.mjs');

// A plan's text: the frontmatter lines `front`, then `body` under one heading.
const planText = (front, body = '') => `---\n${front}\n---\n\n# A plan\n\n${body}`;
// One `### Slice <id>` section with its own fenced block, as a plan holds it.
const slice = (id, status) => `### Slice ${id}\n\n${FENCE}yaml\nslice_id: ${JSON.stringify(id)}\nstatus: ${JSON.stringify(status)}\n${FENCE}\n`;
const none = { total: 0, complete: 0, inProgress: 0, blocked: 0, pending: 0, other: 0 };
const refusal = (pattern) => (error) => error.code === REFUSED && pattern.test(error.message);

const scratch = (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-plan-file-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('workspaceDecision reads worktree_path and branch_name in the quoted and the unquoted forms real plans hold', () => {
  const quoted = planText([
    'status: "ready"',
    'workspace_decision:',
    '  mode: "worktree"',
    '  branch_name: "feat/snapshot-plan-progress"',
    '  worktree_path: "/w/aidrian-harness/.worktrees/snapshot-plan-progress"',
    '  rationale: "the working agreement forbids task work in the main checkout"',
  ].join('\n'));
  assert.deepEqual(workspaceDecision(quoted), { worktreePath: '/w/aidrian-harness/.worktrees/snapshot-plan-progress', branchName: 'feat/snapshot-plan-progress' });
  const bare = planText('workspace_decision:\n  branch_name: feat/snapshot-plan-progress\n  worktree_path: /w/aidrian-harness/.worktrees/snap');
  assert.deepEqual(workspaceDecision(bare), { worktreePath: '/w/aidrian-harness/.worktrees/snap', branchName: 'feat/snapshot-plan-progress' },
    'one reader of the block gives both keys, so what a caller compares can never come from two parses');
});

test('a trailing # comment comes off a value before it is decoded, which is what decodeScalar alone refuses', () => {
  const commented = '/w/snap   # made by aidrian worktree new';
  assert.equal(decodeScalar(commented).value, undefined, 'decodeScalar alone refuses a plain value holding " #"');
  assert.match(decodeScalar(commented).problem, /comment/u);
  assert.equal(workspaceDecision(planText(`workspace_decision:\n  worktree_path: ${commented}`)).worktreePath, '/w/snap');
  assert.equal(workspaceDecision(planText('workspace_decision:\n  worktree_path: "/w/snap" # made by aidrian worktree new')).worktreePath, '/w/snap');
});

test('a worktree_path holding prose is read as the prose it is, which no worktree path equals', () => {
  const prose = 'one per slice, from `aidrian worktree new <branch> --base origin/main` when the slice starts';
  const text = planText(`workspace_decision:\n  branch_name: "feat/a"\n  worktree_path: ${JSON.stringify(prose)}`);
  assert.equal(workspaceDecision(text).worktreePath, prose);
  assert.notEqual(workspaceDecision(text).worktreePath, '/w/aidrian-harness/.worktrees/snap');
});

test('workspaceDecision answers null for a key, a block, or a frontmatter a plan does not hold', () => {
  assert.equal(workspaceDecision(planText('status: "ready"\nrelated_plans: []')).worktreePath, null, 'no workspace_decision');
  assert.deepEqual(workspaceDecision(planText('workspace_decision:\n  mode: "current_branch"\n  branch_name: "feat/a"')), { worktreePath: null, branchName: 'feat/a' },
    'the current_branch mode, which carries no worktree_path: its branch_name names no checkout, and its one reader only ever refuses a plan with it');
  assert.equal(workspaceDecision(planText('workspace_decision:\n  branch_name: "feat/a"\n  worktree_path: ""')).worktreePath, null, 'an empty value, which YAML reads as null');
  assert.equal(workspaceDecision('# A plan\n\nNo frontmatter at all.\n').worktreePath, null);
  assert.equal(planStatus('# A plan\n\nNo frontmatter at all.\n'), null);
});

test('a head whose closing --- is cut off holds no frontmatter block, so both readers answer null', () => {
  const whole = planText('status: "ready"\nworkspace_decision:\n  branch_name: "feat/a"\n  worktree_path: "/w/a"');
  const cut = whole.slice(0, whole.indexOf('worktree_path: "/w'));
  assert.ok(cut.startsWith('---\n') && !cut.slice(4).includes('---'), 'the head opens a block it does not close');
  assert.equal(workspaceDecision(cut).worktreePath, null);
  assert.equal(planStatus(cut), null);
});

test('a comment line in the workspace_decision block hides no key, at column zero or indented deeper than the keys', () => {
  // Each block below is valid YAML that folds the key into workspace_decision, which the `yaml` package's own reading
  // of the same text states: a column-zero comment ended the block's extent, and one indented deeper than the keys was
  // taken for the map's indentation and hid them, so a plan naming this checkout vanished with nothing said.
  const blocks = {
    'a column-zero comment between the key and its keys': 'workspace_decision:\n  branch_name: "feat/a"\n# the task branch, by the working agreement\n  worktree_path: "/w/a"',
    'a comment indented deeper than the keys, first in the block': 'workspace_decision:\n      # chosen by the planning agent\n  branch_name: "feat/a"\n  worktree_path: "/w/a"',
    'a column-zero comment before the next top-level key': 'workspace_decision:\n  branch_name: "feat/a"\n  worktree_path: "/w/a"\n# where the status comes from\nstatus: "ready"',
  };
  for (const [what, front] of Object.entries(blocks)) {
    const { workspace_decision: folded } = parse(front);
    assert.deepEqual(workspaceDecision(planText(front)), { worktreePath: folded.worktree_path, branchName: folded.branch_name ?? null }, what);
  }
  assert.equal(planStatus(planText(blocks['a column-zero comment before the next top-level key'])), 'ready', 'the key after the comment is still the frontmatter`s own');
  const nested = planText('workspace_decision:\n  mode: "worktree"\n  # the earlier decision\n  earlier:\n    worktree_path: "/w/a"');
  assert.equal(workspaceDecision(nested).worktreePath, null, 'a comment changes no indentation: a key of a nested map is still no key of this one');
});

test('workspaceDecision refuses a key its block holds twice, and reads no key of a map nested inside it', () => {
  const twice = planText('workspace_decision:\n  worktree_path: "/w/a"\n  worktree_path: "/w/b"');
  assert.throws(() => workspaceDecision(twice), refusal(/workspace_decision holds 2 worktree_path: lines/u));
  const branches = planText('workspace_decision:\n  branch_name: "feat/a"\n  branch_name: "feat/b"\n  worktree_path: "/w/a"');
  assert.throws(() => workspaceDecision(branches), refusal(/workspace_decision holds 2 branch_name: lines/u), 'the key read to refuse a plan is refused where the plan holds it twice');
  const deeper = planText('workspace_decision:\n  mode: "worktree"\n  earlier:\n    worktree_path: "/w/a"');
  assert.equal(workspaceDecision(deeper).worktreePath, null);
});

test('planStatus reads the frontmatter status, answers null where a plan states none, and refuses one held twice', () => {
  assert.equal(planStatus(planText('status: "ready"')), 'ready');
  assert.equal(planStatus(planText("generated_at: \"2026-12-28T00:00:00Z\"\nstatus: 'complete'")), 'complete');
  assert.equal(planStatus(planText('status: in-progress   # S1 is being implemented')), 'in-progress', 'a comment after an unquoted status');
  assert.equal(planStatus(planText('generated_at: "2026-12-28T00:00:00Z"\nrelated_plans: []')), null, 'a frontmatter with no status line');
  assert.throws(() => planStatus(planText('status: "ready"\nstatus: "blocked"')), refusal(/the frontmatter holds 2 status: lines/u));
});

test('sliceCounts counts every slice by its mark, with a word no command writes in other and never in complete', () => {
  const marks = [['S1', 'pending'], ['S2', 'in_progress'], ['S3', 'complete'], ['S4', 'blocked'], ['S5', 'done'], ['S6', 'skipped'], ['INTEGRATION-REVIEW', 'pending']];
  const body = `${marks.map(([id, status]) => slice(id, status)).join('\n')}`;
  const counts = sliceCounts(planText('status: "in-progress"', body));
  assert.deepEqual(counts, { total: 7, complete: 1, inProgress: 1, blocked: 1, pending: 2, other: 2 });
  assert.equal(counts.total, marks.length, 'every slice section counts, the INTEGRATION-REVIEW slice included');
  for (const status of SLICE_STATUSES) {
    const one = sliceCounts(planText('status: "in-progress"', slice('S1', status)));
    assert.deepEqual([one.total, one.other], [1, 0], `${status} is a status aidrian plan writes, so it counts in its own, never in other`);
  }
  // A word that names a property every object inherits is a word no command writes, so it counts in `other` like any
  // other: a plain lookup would answer with the inherited property and raise a count no reader of these names.
  for (const inherited of ['constructor', 'toString', 'valueOf', '__proto__']) {
    const one = sliceCounts(planText('status: "in-progress"', slice('S1', inherited)));
    assert.deepEqual(one, { ...none, total: 1, other: 1 }, inherited);
  }
});

test('a plan with no slice counts as none, a fenced example is no slice, and a slice holding two status: lines refuses the count', () => {
  assert.deepEqual(sliceCounts(planText('status: "open-questions"', 'No slice yet.\n')), none);
  const example = `An example, never counted:\n\n${FENCE}yaml\n### Slice EXAMPLE\nstatus: "complete"\n${FENCE}\n\n## Slices\n\n${slice('S1', 'pending')}`;
  assert.deepEqual(sliceCounts(planText('status: "ready"', example)), { ...none, total: 1, pending: 1 });
  const twice = planText('status: "ready"', `### Slice S1\n\n${FENCE}yaml\nslice_id: "S1"\nstatus: "pending"\nstatus: "complete"\n${FENCE}\n`);
  assert.throws(() => sliceCounts(twice), refusal(/slice "S1" holds 2 status: lines/u));
  const noBlock = planText('status: "ready"', '### Slice S1\n\nProse, and no fenced block.\n');
  assert.throws(() => sliceCounts(noBlock), refusal(/slice "S1" has no fenced block/u));
});

test('plan-cli.mjs reads the shared parser and declares no copy of it, so one format keeps one reader', async () => {
  const source = readFileSync(CLI, 'utf8');
  assert.match(source, /from '\.\/plan-file\.mjs'/u, 'aidrian plan imports the shared parser');
  const shared = Object.keys(await import('../plugins/aidrian/lib/plan-file.mjs'));
  const parser = ['outline', 'sectionEnd', 'slices', 'ownBlock', 'fieldAt', 'statusOf', 'sliceName', 'lineEnd', 'SLICE_STATUSES', 'uncommented', 'refuse', 'REFUSED'];
  for (const name of [...parser, 'workspaceDecision', 'planStatus', 'sliceCounts']) assert.ok(shared.includes(name), `plan-file.mjs exports ${name}`);
  for (const name of shared) {
    assert.doesNotMatch(source, new RegExp(String.raw`^(?:export )?(?:function|const|let) ${name}\b`, 'mu'), `plan-cli.mjs declares its own ${name}`);
  }
});

test('headText reads the head of a long file, the whole of a short one, and nothing of what is no regular file', (t) => {
  const dir = scratch(t);
  const big = path.join(dir, 'big.md');
  const head = '---\nstatus: "ready"\n---\n';
  writeFileSync(big, `${head}${'x'.repeat(9000)}the last bytes\n`);
  assert.equal(headText(big, head.length), head, 'the first bytes, and only as many as asked for');
  assert.equal(headText(big, 4096), `${head}${'x'.repeat(4096 - head.length)}`, 'the first bytes, never the last');
  const small = path.join(dir, 'small.md');
  const text = '---\nstatus: "ready"\n---\n\n# A plan\n';
  writeFileSync(small, text);
  assert.equal(headText(small, 4096), text, 'a file shorter than the cap reads whole');
  assert.equal(headText(path.join(dir, 'missing.md'), 4096), null, 'a file that is not there');
  assert.equal(headText(dir, 4096), null, 'a folder is no regular file');
});

test('headText reads nothing of a file another user owns, and follows no symlink', { skip: WITHOUT_POSIX }, (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'plan.md');
  const text = '---\nstatus: "ready"\n---\n';
  writeFileSync(file, text);
  assert.equal(headText(file, 4096, process.getuid()), text, 'this user owns it');
  assert.equal(headText(file, 4096, process.getuid() + 1), null, 'a uid the file is not owned by reads nothing');
  const link = path.join(dir, 'link.md');
  symlinkSync(file, link);
  assert.equal(headText(link, 4096), null, 'no read follows a symlink');
});

test('headText waits on no named pipe in a plan file\'s place', { skip: WITHOUT_POSIX }, (t) => {
  const dir = scratch(t);
  const fifo = path.join(dir, 'pipe.md');
  // process-proof: only mkfifo makes the named pipe this case reads in a plan's place, which a waiting read would hang a whole folder's scan on.
  if (spawnSync('mkfifo', [fifo]).status !== 0) return t.skip(`${SKIP_REQUIRES}mkfifo`);
  assert.equal(headText(fifo, 4096), null);
});
