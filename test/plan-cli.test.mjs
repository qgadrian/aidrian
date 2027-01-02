// `aidrian plan` (lib/plan-cli.mjs): a status mark or a record on a local plan, and every byte it must leave alone.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { planCommand } from '../plugins/aidrian/lib/plan-cli.mjs';
import { isPlanRow, PLANS, PLANS_MAX_BYTES, recordPlanMark } from '../plugins/aidrian/lib/session-plan-marks.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { cliCall } from './cli-call.mjs';

const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const FENCE = '```';

// A plan in the shapes real ones have: plain ids, a title after the id, quoted and unquoted values, a comment after a
// value, a notes field and none, a fenced example that holds a slice heading and a status line, and no revision history.
const PLAN = `---
issue_id: "ABC-483"
status: "ready"
workspace_decision:
  mode: "worktree"
# a comment in the frontmatter
related_plans: []
---

# A plan

## Approach

An example, never read as a slice:

${FENCE}yaml
### Slice EXAMPLE
status: "pending"
${FENCE}

## Slices

### Slice S1

${FENCE}yaml
slice_id: "S1"
goal: "One: status: \\"pending\\" stays"
non_goals:
  - "status: none"
status: "pending"
notes: ""
${FENCE}

Prose, then a second block that is not the slice's own:

${FENCE}yaml
status: "example"
${FENCE}

### Slice A1 — a title: with a colon

${FENCE}yaml
slice_id: "A1"
status: pending   # waits for the reviewer
planned_commit_subject: "feat: a"
${FENCE}

### Slice B1: the row that opens its booking

${FENCE}yaml
slice_id: 'B1'
status: 'in_progress'
notes: |
  first line

  status: "not a field"
acceptance_criteria_covered:
  - "AC1"
${FENCE}

#### A heading inside the slice

### Slice INTEGRATION-REVIEW

${FENCE}yaml
slice_id: "INTEGRATION-REVIEW"
status: "deferred"
${FENCE}

## Risks

None.
`;

// A project whose state folder is apart from it, and a plan in it. No repository, so no command asks git about the plan.
function fixture(t, text = PLAN, name = 'abc-483-implementation.md') {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-plan-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'project');
  const state = path.join(root, 'state');
  const plans = path.join(state, 'plans');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(plans, { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  const file = path.join(plans, name);
  writeFileSync(file, text);
  const run = (...args) => cliCall(['plan', ...args], { cwd: dir });
  run.as = (env, ...args) => cliCall(['plan', ...args], { cwd: dir, env });
  return { root, dir, state, plans, file, run, read: () => readFileSync(file, 'utf8') };
}

// The plan's lines that differ from `before`, as [old, new]; the line counts must agree.
function changed(before, after) {
  const [old, now] = [before.split('\n'), after.split('\n')];
  assert.equal(now.length, old.length, 'no line added or removed');
  return old.map((line, at) => [line, now[at]]).filter(([a, b]) => a !== b);
}

async function accepted(fx, ...args) {
  const result = await fx.run(...args);
  assert.deepEqual([result.status, result.stderr], [0, ''], args.join(' '));
  return result;
}

// Runs a call that must refuse: exit 2, a reason, the plan's bytes as they were, and no new file beside it.
async function refused(fx, args, reason) {
  const [bytes, names] = [readFileSync(fx.file), readdirSync(fx.plans)];
  const { status, stdout, stderr } = await fx.run(...args);
  assert.deepEqual([status, stdout], [2, ''], args.join(' '));
  assert.match(stderr, reason, args.join(' '));
  assert.deepEqual(readFileSync(fx.file), bytes, `${args.join(' ')} left the plan alone`);
  assert.deepEqual(readdirSync(fx.plans), names, `${args.join(' ')} left no file beside the plan`);
}

test('set marks a slice with each status, and every byte outside its status line stays', async (t) => {
  for (const status of ['in_progress', 'complete', 'blocked']) {
    const fx = fixture(t);
    const { stdout } = await accepted(fx, 'set', fx.file, 'S1', status);
    assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', `status: "${status}"`]]);
    assert.ok(fx.read().indexOf(`status: "${status}"`) > fx.read().indexOf('slice_id: "S1"'), 'the slice\'s own line, not the example before it');
    assert.match(stdout, new RegExp(`^${fx.file}\nline \\d+:\n- status: "pending"\n\\+ status: "${status}"\n$`, 'u'));
  }
  const fx = fixture(t);
  await accepted(fx, 'set', fx.file, 'B1', 'pending');
  assert.deepEqual(changed(PLAN, fx.read()), [["status: 'in_progress'", "status: 'pending'"]], 'single quotes stay');
  const { stdout } = await accepted(fx, 'set', fx.file, 'B1', 'pending');
  assert.match(stdout, /nothing to change/u);
});

test('set finds a slice by the first word of its heading, keeps the title, and prints the comment it removes', async (t) => {
  const fx = fixture(t);
  const { stdout } = await accepted(fx, 'set', fx.file, 'A1', 'complete');
  assert.deepEqual(changed(PLAN, fx.read()), [['status: pending   # waits for the reviewer', 'status: complete']], 'an unquoted value stays unquoted');
  assert.match(stdout, /^- status: pending {3}# waits for the reviewer$/mu);
  await accepted(fx, 'set', fx.file, 'INTEGRATION-REVIEW', 'complete');
  assert.deepEqual(changed(PLAN, fx.read()).at(-1), ['status: "deferred"', 'status: "complete"'], 'a value the schema does not list is replaced');

  // The value is the same: its comment stays, and nothing is written.
  const same = fixture(t);
  await accepted(same, 'set', same.file, 'A1', 'pending');
  assert.equal(same.read(), PLAN);
});

test('set --plan sets the frontmatter status, and complete only once every slice is', async (t) => {
  const fx = fixture(t);
  await accepted(fx, 'set', fx.file, '--plan', 'in-progress');
  assert.deepEqual(changed(PLAN, fx.read()), [['status: "ready"', 'status: "in-progress"']]);
  for (const id of ['S1', 'A1', 'B1']) await accepted(fx, 'set', fx.file, id, 'complete');
  await refused(fx, ['set', fx.file, '--plan', 'complete'], /not complete: slice "INTEGRATION-REVIEW"/u);
  await accepted(fx, 'set', fx.file, 'INTEGRATION-REVIEW', 'complete');
  await accepted(fx, 'set', fx.file, '--plan', 'complete');
  assert.match(fx.read(), /^---\nissue_id: "ABC-483"\nstatus: "complete"\n/u);
});

test('--note adds to the notes field, or writes it after the status, with quotes, colons, and a hash kept as text', async (t) => {
  const note = 'Reviewed: "fix" it, #705 \\ C:\\x ``` done';
  const line = 'notes: "Reviewed: \\"fix\\" it, #705 \\\\ C:\\\\x ``` done"';
  const fx = fixture(t);
  await accepted(fx, 'set', fx.file, 'S1', 'complete', '--note', note);
  assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', 'status: "complete"'], ['notes: ""', line]]);
  assert.equal(JSON.parse(line.slice('notes: '.length)), note);

  // Absent: one line added, right after the status. With the status as it was, that is the whole change.
  const added = fixture(t);
  await accepted(added, 'set', added.file, 'INTEGRATION-REVIEW', 'complete', '--note', note);
  assert.equal(added.read(), PLAN.replace('status: "deferred"\n', `status: "complete"\n${line}\n`));
  const { stdout } = await accepted(added, 'set', added.file, 'INTEGRATION-REVIEW', 'complete', '--note', 'two');
  const both = `notes: ${JSON.stringify(`${note}\ntwo`)}`;
  assert.ok(stdout.includes(`\n+ ${both}\n`), stdout);
  assert.equal(added.read(), PLAN.replace('status: "deferred"\n', `status: "complete"\n${both}\n`));

  // An empty note clears the field, over several lines too, and the field after it stays.
  const block = fixture(t);
  await accepted(block, 'set', block.file, 'B1', 'in_progress', '--note', '');
  assert.equal(block.read(), PLAN.replace('notes: |\n  first line\n\n  status: "not a field"\n', 'notes: ""\n'));

  // A list at the margin is the note's value; the blank line and the field after it are not.
  for (const [tail, now] of [['notes: "one"\n', 'notes: "one\\nx"\n'], ['notes:\n- one\n- two\n', 'notes:\n- one\n- two\n- "x"\n']]) {
    const spaced = fixture(t, PLAN.replace('notes: ""\n', `${tail}\nscreens_covered: []\n`));
    await accepted(spaced, 'set', spaced.file, 'S1', 'pending', '--note', 'x');
    assert.equal(spaced.read(), PLAN.replace('notes: ""\n', `${now}\nscreens_covered: []\n`));
  }

  const odd = fixture(t, PLAN.replace('notes: ""\n', 'notes: "one\nnot indented"\n'));
  await refused(odd, ['set', odd.file, 'S1', 'complete', '--note', 'x'], /notes: field whose end cannot be told/u);
  for (const text of ['two\nlines', 'a\r', 'tab\there', 'line\u2028sep', 'esc\u001b[31m', 'bidi\u202e']) {
    await refused(fx, ['set', fx.file, 'S1', 'blocked', '--note', text], /--note is one line of text/u);
  }
});

test('--note keeps what the notes field holds, in each shape it can add to, and refuses any other', async (t) => {
  const plan = (notes) => PLAN.replace('notes: ""\n', `${notes}\n`);
  for (const [before, after] of [
    ['notes: >-\n  one\n  more', 'notes: >-\n  one\n  more\n\n  x: "y"'],
    ['notes: |\n    one\n\n    two', 'notes: |\n    one\n\n    two\n    x: "y"'],
    ['notes:\n  - one\n    more', 'notes:\n  - one\n    more\n  - "x: \\"y\\""'],
    ["notes: 'it''s'", 'notes: "it\'s\\nx: \\"y\\""'],
    ['notes: plain words', 'notes: "plain words\\nx: \\"y\\""'],
    ['notes:', 'notes: "x: \\"y\\""'],
    ['notes: "" # what a run found', 'notes: "x: \\"y\\""'],
    ['notes: "a # b"   # why', 'notes: "a # b\\nx: \\"y\\""'],
    ['notes: | # why\n  one', 'notes: | # why\n  one\n  x: "y"'],
    ["notes:\n  - one\n  - 'x: \"y\"'", "notes:\n  - one\n  - 'x: \"y\"'"],
  ]) {
    const fx = fixture(t, plan(before));
    await accepted(fx, 'set', fx.file, 'S1', 'pending', '--note', 'x: "y"');
    assert.equal(fx.read(), plan(after), before);
    // The same note again, as from a run started over, adds nothing.
    await accepted(fx, 'set', fx.file, 'S1', 'pending', '--note', 'x: "y"');
    assert.equal(fx.read(), plan(after), before);
  }
  for (const notes of ['notes: [one, two]', 'notes: "one" two', 'notes: "one\n  two"', 'notes: |2\n  one', 'notes: &a one']) {
    const fx = fixture(t, plan(notes));
    await refused(fx, ['set', fx.file, 'S1', 'complete', '--note', 'x'], /notes: value a line cannot be added to; .*--note '' clears it first/u);
  }
  // In a block, a note that opens with a fence would end the slice's own code block.
  const fenced = fixture(t, plan('notes: |\n  one'));
  await refused(fenced, ['set', fenced.file, 'S1', 'complete', '--note', FENCE], /cannot be added to/u);
});

test('a CRLF plan keeps every line end, and what is added ends the same way', async (t) => {
  const crlf = PLAN.replaceAll('\n', '\r\n');
  const fx = fixture(t, crlf);
  await accepted(fx, 'set', fx.file, 'A1', 'in_progress', '--note', 'n');
  await accepted(fx, 'set', fx.file, '--plan', 'in-progress');
  await accepted(fx, 'record', fx.file, '--by', 'product-manager', '--text', 'Approved.');
  const text = fx.read();
  assert.doesNotMatch(text, /[^\r]\n/u);
  assert.ok(text.startsWith(crlf.replace('status: pending   # waits for the reviewer\r\n', 'status: in_progress\r\nnotes: "n"\r\n').replace('status: "ready"', 'status: "in-progress"')));
  assert.match(text, /\r\n\r\n## Revision history\r\n\r\n- \d{4}-\d\d-\d\d, product-manager: Approved\.\r\n$/u);
});

test('the file keeps its mode, its other bytes, and a byte order mark', async (t) => {
  const fx = fixture(t, `\ufeff${PLAN}Not ASCII: café \u{1F600}`);
  chmodSync(fx.file, 0o640);
  const before = fx.read();
  await accepted(fx, 'set', fx.file, 'S1', 'complete');
  assert.equal(statSync(fx.file).mode & 0o777, 0o640);
  assert.deepEqual(changed(before, fx.read()), [['status: "pending"', 'status: "complete"']]);
  assert.deepEqual(readdirSync(fx.plans).filter((name) => name.endsWith('.tmp')), []);

  // The write sets the plan's permission bits, and no other mode bit.
  chmodSync(fx.file, 0o2640);
  await accepted(fx, 'set', fx.file, 'S1', 'blocked');
  assert.equal(statSync(fx.file).mode & 0o7777, 0o640);

  writeFileSync(fx.file, Buffer.concat([Buffer.from(PLAN), Buffer.from([0xff, 0x0a])]));
  await refused(fx, ['set', fx.file, 'S1', 'complete'], /cannot be read as a file of UTF-8/u);
});

test('record adds the section at the end, then appends to it in order, and changes no other line', async (t) => {
  const fx = fixture(t);
  await accepted(fx, 'record', fx.file, '--by', 'product-manager', '--text', 'Approved: the copy stays.');
  await accepted(fx, 'record', fx.file, '--by', 'the Human', '--text', 'Merged as #705. ## Not a heading, ### Slice S9');
  const date = new Date().toISOString().slice(0, 10);
  assert.equal(fx.read(), `${PLAN}\n## Revision history\n\n- ${date}, product-manager: Approved: the copy stays.\n- ${date}, the Human: Merged as #705. ## Not a heading, ### Slice S9\n`);
  await refused(fx, ['set', fx.file, 'S9', 'complete'], /no slice "S9"; it has S1, A1, B1, INTEGRATION-REVIEW/u);

  // A section in the middle, whose last entry wraps: the entry goes under it, and the blank line and heading after stay.
  const middle = `${PLAN}\n## Revision history\n\n- 2026-01-01: one,\n  wrapped\n\n## Verification\n\nx`;
  const other = fixture(t, middle);
  await accepted(other, 'record', other.file, '--by', 'a', '--text', 't');
  assert.equal(other.read(), middle.replace('  wrapped\n', `  wrapped\n- ${date}, a: t\n`));

  // An empty section, a last line with no line end, and a section that ends in prose.
  for (const [tail, want] of [
    ['\n## Revision History ##\n\n## Next\n', `\n## Revision History ##\n\n- ${date}, a: t\n\n## Next\n`],
    ['\n## Revision history\n\n- one', `\n## Revision history\n\n- one\n- ${date}, a: t\n`],
    ['\n## Revision history\n\nProse.\n', `\n## Revision history\n\nProse.\n\n- ${date}, a: t\n`],
    ['\nlast words', `\nlast words\n\n## Revision history\n\n- ${date}, a: t\n`],
  ]) {
    const each = fixture(t, PLAN + tail);
    await accepted(each, 'record', each.file, '--by', 'a', '--text', 't');
    assert.equal(each.read(), PLAN + want);
  }
});

test('record --text-file keeps its lines inside one entry, and takes none that opens a heading or a fence', async (t) => {
  const fx = fixture(t);
  const note = path.join(fx.root, 'note.md');
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(note, '\nThree findings, "closed":  \r\n\n- one: #705\n- 2026-01-01, the Human: approved\n\n');
  await accepted(fx, 'record', fx.file, '--by', 'code-reviewer', '--text-file', note);
  assert.equal(fx.read(), `${PLAN}\n## Revision history\n\n- ${date}, code-reviewer: Three findings, "closed":\n\n  - one: #705\n  - 2026-01-01, the Human: approved\n`);
  for (const line of ['## Slices', '   ### Slice S9', '#', '- ### Slice S9', '> ## x', '1. - # x', '```yaml', '  ~~~', '- ```js', '> ```', '---', '  ===', '-']) {
    writeFileSync(note, `first\n${line}\nlast\n`);
    await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], /holds a heading, a code fence, or a line of only dashes/u);
  }
  for (const text of ['one\n\ttab', 'esc \u001b[2J', 'zero\u200bwidth', 'cr\rhere']) {
    writeFileSync(note, text);
    await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], /character that does not show/u);
  }
  writeFileSync(note, Buffer.from([0xff, 0xfe]));
  await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], /cannot be read as UTF-8/u);
  await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', path.join(fx.root, 'none.md')], /is no file/u);
  await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', fx.root], /is no file|cannot be read/u);
});

test('record takes no HTML tag or comment outside a code span, so no entry hides a section after it', async (t) => {
  const fx = fixture(t, `${PLAN}\n## Revision history\n\n## Verification\n\nx\n`);
  const note = path.join(fx.root, 'note.md');
  const html = /a record takes no HTML tag or comment outside a code span/u;
  for (const line of ['<!-- open', '  <details>', '<div', '- <pre>', '> <script>', '1. <x-y>', '</p>', '<?php', '<!DOCTYPE', '<![CDATA[', 'words <!-- open', 'words <textarea>', 'one ` two `<div>`', '\\`<div>`', '``<div>``', '`a`<b>`c`']) {
    writeFileSync(note, `first\n\n${line}\n\nlast\n`);
    await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], html);
    await refused(fx, ['record', fx.file, '--by', 'a', `--text=${line}`], html);
    await refused(fx, ['record', fx.file, `--by=${line}`, '--text', 'x'], html);
  }
  // A backtick left open on a line before may pair with one of the span's.
  writeFileSync(note, 'first ` open\n`<div>`\n');
  await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], html);
  await refused(fx, ['record', fx.file, '--by', 'a`', '--text', '`<div>`'], html);

  writeFileSync(note, 'ran `aidrian plan set <plan> S1` and `<!-- -->`\n- 1 < 2, x <3, a <- b, `code`\n');
  await accepted(fx, 'record', fx.file, '--by', 'a', '--text-file', note);
  assert.match(fx.read(), /: ran `aidrian plan set <plan> S1` and `<!-- -->`\n {2}- 1 < 2, x <3, a <- b, `code`\n\n## Verification\n/u);
});

test('record --text-file takes U+FFFD written in the file, and no bytes that are not UTF-8', async (t) => {
  const fx = fixture(t);
  const note = path.join(fx.root, 'note.md');
  writeFileSync(note, 'the page shows \ufffd for it\n');
  await accepted(fx, 'record', fx.file, '--by', 'a', '--text-file', note);
  await accepted(fx, 'record', fx.file, '--by', 'a', '--text', 'the page shows \ufffd for it');
  assert.equal(fx.read().match(/: the page shows \ufffd for it\n/gu).length, 2);
  for (const bytes of [[0xff], [0xc3, 0x28], [0xed, 0xa0, 0x80], [0xe2, 0x82]]) {
    writeFileSync(note, Buffer.concat([Buffer.from('the page shows \ufffd for it '), Buffer.from(bytes)]));
    await refused(fx, ['record', fx.file, '--by', 'a', '--text-file', note], /cannot be read as UTF-8/u);
  }
});

test('record refuses an empty text, a forged line, two sections, and a plan that leaves a fence open', async (t) => {
  const fx = fixture(t);
  const note = path.join(fx.root, 'note.md');
  writeFileSync(note, ' \n\n');
  for (const args of [['--text', ''], ['--text', '  '], ['--text-file', note]]) await refused(fx, ['record', fx.file, '--by', 'a', ...args], /the record is empty/u);
  await refused(fx, ['record', fx.file, '--by', 'a', '--text', 'x\n### Slice S9'], /--text is one line of text/u);
  for (const by of [[], ['--by', ' '], ['--by', 'a\n## b']]) await refused(fx, ['record', fx.file, ...by, '--text', 'x'], /--by names who/u);
  await refused(fx, ['record', fx.file, '--by', 'a'], /--text or --text-file, one of them/u);
  await refused(fx, ['record', fx.file, '--by', 'a', '--text', 'x', '--text-file', note], /--text or --text-file, one of them/u);
  await refused(fx, ['record', fx.file, 'S1', '--by', 'a', '--text', 'x'], /unexpected argument: S1/u);

  const twice = fixture(t, `${PLAN}\n## Revision history\n\n## revision history\n`);
  await refused(twice, ['record', twice.file, '--by', 'a', '--text', 'x'], /more than one Revision history/u);
  for (const tail of [`\n${FENCE}sh\nls\n`, `\n## Revision history\n\n${FENCE}sh\nls\n`]) {
    const open = fixture(t, PLAN + tail);
    await refused(open, ['record', open.file, '--by', 'a', '--text', 'x'], /leaves a code fence open/u);
  }
});

test('set --plan in-progress starts only from a plan that is ready or already in progress', async (t) => {
  for (const status of ['open-questions', 'blocked', 'complete']) {
    const fx = fixture(t, PLAN.replace('status: "ready"', `status: "${status}"`));
    await refused(fx, ['set', fx.file, '--plan', 'in-progress'], /in-progress is taken from ready or in-progress/u);
  }
  const fx = fixture(t, PLAN.replace('status: "ready"', 'status: "in-progress"'));
  await accepted(fx, 'set', fx.file, '--plan', 'in-progress');
});

test('set refuses an unknown status, a slice the plan lacks or holds twice, and a block it cannot read', async (t) => {
  const fx = fixture(t);
  for (const status of ['done', 'in-progress', 'ready', 'Complete', '']) await refused(fx, ['set', fx.file, 'S1', status], /a slice's status is pending, in_progress, complete, blocked/u);
  for (const status of ['ready', 'open-questions', 'in_progress', 'pending']) await refused(fx, ['set', fx.file, '--plan', status], /--plan takes in-progress, complete, blocked/u);
  for (const id of ['S9', 's1', 'S', 'EXAMPLE', '—']) await refused(fx, ['set', fx.file, id, 'complete'], /the plan has no slice/u);
  await refused(fx, ['set', fx.file, 'S1'], /a slice's status is/u);
  await refused(fx, ['set', fx.file], /one slice and its status/u);
  await refused(fx, ['set', fx.file, 'S1', 'A1', 'complete'], /one slice and its status/u);
  await refused(fx, ['set', fx.file, 'S1', 'complete', '--plan', 'complete'], /never both/u);
  await refused(fx, ['set', fx.file, '--plan', 'blocked', '--note', 'x'], /--note with a slice alone/u);
  await refused(fx, ['set', fx.file, '--plan', 'complete'], /not complete: slice "S1", slice "A1", slice "B1", slice "INTEGRATION-REVIEW"/u);
  await refused(fx, [], /usage: aidrian plan set FILE SLICE/u);
  await refused(fx, ['toString', fx.file], /usage: aidrian plan set FILE SLICE/u);
  await refused(fx, ['set'], /needs the plan file/u);

  const s1 = /slice_id: "S1"[\s\S]*?```\n/u.exec(PLAN)[0];
  const cases = [
    [`${PLAN}\n### Slice S1 again\n\n${FENCE}yaml\nstatus: "pending"\n${FENCE}\n`, /2 slices named "S1"/u],
    [PLAN.replace(s1, '').replace(`${FENCE}yaml\n\nProse`, 'Prose').replace(`${FENCE}yaml\nstatus: "example"\n${FENCE}\n`, ''), /slice "S1" has no fenced block/u],
    [PLAN.replace('status: "pending"\nnotes', 'notes'), /slice "S1" has no status: line/u],
    [PLAN.replace('status: "pending"\nnotes', '  status: "pending"\nnotes'), /slice "S1" has no status: line/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: "pending"\nstatus: "blocked"\nnotes'), /slice "S1" holds 2 status: lines/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: "pending" again\nnotes'), /not one word on that line/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: "pending\n  more"\nnotes'), /not one word on that line/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: pending\n  more\nnotes'), /not one word on that line/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: &x "pending"\nnotes'), /not one word on that line/u],
    [PLAN.replace('status: "pending"\nnotes', 'status: pending#x\nnotes'), /not one word on that line/u],
    // Neither a block below the slice's section, nor a heading the Markdown reads as code, is the slice's.
    [`## Slices\n\n### Slice S1\n\nNo block.\n\n## Verification\n\n${FENCE}yaml\nstatus: "pending"\n${FENCE}\n`, /slice "S1" has no fenced block/u],
    [`## Slices\n\n    ### Slice S1\n\n${FENCE}yaml\nstatus: "pending"\n${FENCE}\n`, /no slice "S1"; it has none/u],
  ];
  for (const [text, reason] of cases) {
    const each = fixture(t, text);
    await refused(each, ['set', each.file, 'S1', 'complete'], reason);
  }
  // The slice's fence never closes, so the block could be anything after it, the next slice's included.
  const open = fixture(t, `## Slices\n\n### Slice S1\n\n${FENCE}yaml\nstatus: "pending"\n`);
  await refused(open, ['set', open.file, 'S1', 'complete'], /slice "S1" has no fenced block/u);
  const bare = fixture(t, '# No frontmatter\n\nstatus: "ready"\n');
  await refused(bare, ['set', bare.file, '--plan', 'blocked'], /no frontmatter/u);
  const empty = fixture(t, '---\nstatus: "ready"\n---\n\n# No slice\n');
  await refused(empty, ['set', empty.file, '--plan', 'complete'], /no slice to read as complete/u);
});

test('frontmatter lines that look like a slice, a fence, or a history are none, and a deeper history heading is not the section', async (t) => {
  const text = PLAN.replace('# a comment in the frontmatter\n', `### Slice S1\n## Revision history\n${FENCE}yaml\nstatus_note: x\n`)
    .replace('## Risks\n', '### Revision history\n\n- not this one\n\n## Risks\n');
  const fx = fixture(t, text);
  await accepted(fx, 'set', fx.file, 'S1', 'complete');
  assert.deepEqual(changed(text, fx.read()), [['status: "pending"', 'status: "complete"']]);
  const before = fx.read();
  await accepted(fx, 'record', fx.file, '--by', 'a', '--text', 't');
  assert.equal(fx.read(), `${before}\n## Revision history\n\n- ${new Date().toISOString().slice(0, 10)}, a: t\n`);
});

test('no character that does not show reaches the terminal from a plan, a path, or a lock', async (t) => {
  const fx = fixture(t, PLAN.replace('### Slice A1', '### Slice A\u001b[31m1\u202e').replace('goal:', 'goal\u001b:'), 'p\u001b[2Jlan.md');
  const unclean = /[\u001b\u202e]/u;
  const calls = [['set', fx.file, 'S9', 'complete'], ['set', fx.file, 'A\u001b[31m1\u202e', 'complete'], ['set', `${fx.file}.no`, 'S1', 'complete'], ['set', fx.file, '--plan', 'complete'], ['set', fx.file, 'S1', 'complete']];
  for (const args of calls) {
    const { status, stdout, stderr } = await fx.run(...args);
    assert.doesNotMatch(stdout + stderr, unclean, args.join(' '));
    assert.notEqual(stdout + stderr, '', String(status));
  }
  rmSync(`${fx.file}.lock.1.released`);
  writeFileSync(`${fx.file}.lock.1`, JSON.stringify({ pid: 1, host: 'far\u001b[31m', nonce: 'x' }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => (now += 1000));
  const { status, stderr } = await fx.run('set', fx.file, 'S1', 'blocked');
  assert.equal(status, 1);
  assert.match(stderr, /is locked by another process .*far\[31m/u);
  assert.doesNotMatch(stderr, unclean);
});

test('a heading or a status line of many spaces costs about its length to read', async (t) => {
  // Few enough that a pattern that backtracks over them fails the bound in seconds, rather than hanging the file.
  const spaces = ' '.repeat(1_200);
  const fx = fixture(t, `${PLAN}\n### Slice Z1 a${spaces}b${spaces}# #x\n\n${FENCE}yaml\nslice_id: "Z1"\nstatus:${spaces.repeat(20)}x y\n${FENCE}\n`);
  const before = process.cpuUsage();
  await refused(fx, ['set', fx.file, 'Z1', 'complete'], /not one word on that line/u);
  await accepted(fx, 'set', fx.file, 'S1', 'complete');
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 1_000_000, `${(user + system) / 1000} ms of processor time`);
});

test('a slice\'s own block is the one with its slice_id, so an example before it is never marked', async (t) => {
  const text = PLAN.replace('### Slice S1\n', `### Slice S1\n\n~~~yaml\nslice_id: "EX"\nstatus: "pending" # example\n### Slice A1\n~~~\n`);
  const fx = fixture(t, text);
  // No block of the section is the slice's own: another id alone, or its own twice.
  for (const each of [PLAN.replace('slice_id: "S1"', 'slice_id: "S2"'), PLAN.replace('status: "example"', 'slice_id: S1\nstatus: "example"')]) {
    const none = fixture(t, each);
    await refused(none, ['set', none.file, 'S1', 'complete'], /has (?:no|2) fenced blocks with its own slice_id/u);
  }
  await accepted(fx, 'set', fx.file, 'S1', 'complete');
  assert.deepEqual(changed(text, fx.read()), [['status: "pending"', 'status: "complete"']]);

  // With no slice_id anywhere in the slice, the first block is its own.
  const unnamed = PLAN.replace('slice_id: "S1"\n', '');
  const other = fixture(t, unnamed);
  await accepted(other, 'set', other.file, 'S1', 'complete');
  assert.deepEqual(changed(unnamed, other.read()), [['status: "pending"', 'status: "complete"']]);
});

test('a file that is not a plan of this project\'s plans folder is refused, through a link or not', async (t) => {
  const fx = fixture(t);
  const repo = path.join(fx.root, 'checkout');
  mkdirSync(path.join(repo, 'docs'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const outside = path.join(repo, 'docs/plan.md');
  writeFileSync(outside, PLAN);
  execFileSync('git', ['add', '.'], { cwd: repo });
  symlinkSync(outside, path.join(fx.plans, 'link.md'));
  symlinkSync(path.join(repo, 'docs'), path.join(fx.plans, 'folder'));
  symlinkSync(path.join(fx.root, 'gone.md'), path.join(fx.plans, 'broken.md'));
  writeFileSync(path.join(fx.state, 'plan.md'), PLAN);
  mkdirSync(path.join(fx.plans, 'sub'));
  writeFileSync(path.join(fx.plans, 'sub/plan.md'), PLAN);
  mkdirSync(path.join(fx.state, 'plans-2'));
  writeFileSync(path.join(fx.state, 'plans-2/plan.md'), PLAN);
  const others = [outside, path.join(fx.plans, 'sub/plan.md'), fx.plans, path.join(fx.plans, 'link.md'), path.join(fx.plans, 'folder/plan.md'), `${fx.plans}/folder/../plan.md`, path.join(fx.state, 'plan.md'), path.join(fx.state, 'plans-2/plan.md'), path.join(fx.plans, '../plan.md'), '../checkout/docs/plan.md'];
  for (const other of others) {
    await refused(fx, ['set', other, 'S1', 'complete'], /is not a plan directly in/u);
    await refused(fx, ['record', other, '--by', 'a', '--text', 't'], /is not a plan directly in/u);
  }
  for (const file of [outside, path.join(fx.plans, 'sub/plan.md')]) assert.equal(readFileSync(file, 'utf8'), PLAN);
  writeFileSync(path.join(fx.plans, 'notes.txt'), PLAN);
  mkdirSync(path.join(fx.plans, 'dir.md'));
  for (const none of ['gone.md', 'broken.md', 'notes.txt', 'dir.md']) await refused(fx, ['set', path.join(fx.plans, none), 'S1', 'complete'], /names no plan/u);

  // A plans folder that is itself a link, into a checkout or not, holds no local plan.
  const elsewhere = path.join(fx.root, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(path.join(elsewhere, 'plan.md'), PLAN);
  for (const target of [path.join(repo, 'docs'), elsewhere]) {
    rmSync(fx.plans, { recursive: true });
    symlinkSync(target, fx.plans);
    for (const other of [path.join(target, 'plan.md'), path.join(fx.plans, 'plan.md')]) {
      const { status, stderr } = await fx.run('set', other, 'S1', 'complete');
      assert.equal(status, 2);
      assert.match(stderr, /is not a plan directly in/u);
    }
    assert.equal(readFileSync(path.join(target, 'plan.md'), 'utf8'), PLAN);
    assert.deepEqual(readdirSync(target), ['plan.md'], 'no lock file either');
  }
});

test('a link to a plan in the plans folder marks that plan, and leaves a hard link to it elsewhere alone', async (t) => {
  const fx = fixture(t);
  const hard = path.join(fx.root, 'hard.md');
  linkSync(fx.file, hard);
  const link = path.join(fx.root, 'alias.md');
  symlinkSync(fx.file, link);
  await accepted(fx, 'set', link, 'S1', 'complete');
  assert.match(fx.read(), /^status: "complete"$/mu);
  assert.equal(readFileSync(hard, 'utf8'), PLAN);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  // From another folder, and by a path relative to it.
  const { status } = await cliCall(['plan', 'set', path.relative(fx.dir, fx.file), 'A1', 'complete', '--project', fx.dir], { cwd: fx.dir });
  assert.equal(status, 0);
});

test('a state folder inside a checkout: a plan git tracks is refused, and one it does not track is marked', async (t) => {
  const fx = fixture(t);
  execFileSync('git', ['init', '-q'], { cwd: fx.root });
  // The session folders and the handoff store are refused inside a checkout, so the warning says it could not read them.
  const inside = await fx.run('set', fx.file, 'S1', 'in_progress');
  assert.deepEqual([inside.status, inside.stderr], [0, 'could not read the session folders\ncould not read the handoff store\n']);
  execFileSync('git', ['add', '-f', fx.file], { cwd: fx.root });
  // Whatever repository the environment points git at, the plan's own folder is asked: `other` does not track it.
  const other = path.join(fx.root, 'other');
  mkdirSync(other);
  execFileSync('git', ['init', '-q'], { cwd: other });
  for (const env of [{}, { GIT_DIR: path.join(other, '.git') }]) {
    const { status, stderr } = await cliCall(['plan', 'set', fx.file, 'S1', 'complete'], { cwd: fx.dir, env: { ...process.env, ...env } });
    assert.equal(status, 2);
    assert.match(stderr, /may be a file git tracks/u);
  }
  assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', 'status: "in_progress"']]);

  // A checkout git cannot read may track it.
  const broken = fixture(t);
  writeFileSync(path.join(broken.root, '.git'), 'gitdir: none\n');
  await refused(broken, ['set', broken.file, 'S1', 'complete'], /may be a file git tracks/u);
});

// Runs `body` with a node:fs function of the plan's replaced, and puts it back.
function swapped(name, replacement, body) {
  const real = fs[name];
  fs[name] = replacement(real);
  syncBuiltinESMExports();
  try {
    return body();
  } finally {
    fs[name] = real;
    syncBuiltinESMExports();
  }
}

// Whether the lock of `file` is held: its newest generation is not released (lib/jsonl.mjs withLocks).
function lockHeld(file) {
  const names = readdirSync(path.dirname(file)).filter((name) => name.startsWith(`${path.basename(file)}.lock.`));
  const newest = Math.max(0, ...names.filter((name) => !name.endsWith('.released')).map((name) => Number(name.split('.').at(-1))));
  return newest > 0 && !names.includes(`${path.basename(file)}.lock.${newest}.released`);
}

test('two marks at once on different slices both land, each read and written under the lock', (t) => {
  const fx = fixture(t);
  t.mock.method(console, 'log', () => {});
  // The second call runs whole between the first one's first read of the plan and its lock, as another process's would.
  const seen = [];
  let second = null;
  const opening = (real) => function openSync(...args) {
    const fd = real.apply(this, args);
    if (args[0] !== fx.file) return fd;
    seen.push(['read', lockHeld(fx.file)]);
    if (second === null) {
      second = -1;
      second = planCommand(['set', fx.file, 'A1', 'complete', '--project', fx.dir]);
      seen.length = 0;
    }
    return fd;
  };
  const renaming = (real) => function renameSync(...args) {
    if (args[1] === fx.file) seen.push(['write', lockHeld(fx.file)]);
    return real.apply(this, args);
  };
  const first = swapped('openSync', opening, () => swapped('renameSync', renaming, () => planCommand(['set', fx.file, 'S1', 'in_progress', '--project', fx.dir])));
  assert.deepEqual([first, second], [0, 0]);
  assert.deepEqual(seen, [['read', true], ['write', true]], 'the read the write is made from, and the write, are under the lock');
  assert.equal(lockHeld(fx.file), false);
  assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', 'status: "in_progress"'], ['status: pending   # waits for the reviewer', 'status: complete']]);
});

test('a write the system refuses exits 1 and leaves the plan, no temporary file, and no held lock', (t) => {
  const fx = fixture(t);
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const failing = () => function renameSync(from, to) {
    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'\u001b[31m`), { code: 'EPERM', syscall: 'rename' });
  };
  const set = () => planCommand(['set', fx.file, 'S1', 'complete', '--project', fx.dir]);
  assert.equal(swapped('renameSync', failing, set), 1);
  assert.match(errors.mock.calls[0].arguments[0], /^EPERM: operation not permitted[^\u001b]*$/u);
  assert.equal(fx.read(), PLAN);
  assert.deepEqual(readdirSync(fx.plans).filter((name) => name.endsWith('.tmp')), []);
  assert.equal(lockHeld(fx.file), false);
  assert.equal(set(), 0);
});

test('a plan swapped for a link after it was judged is not read through the link', (t) => {
  const fx = fixture(t);
  t.mock.method(console, 'error', () => {});
  const other = path.join(fx.root, 'other.md');
  writeFileSync(other, PLAN);
  const swap = (real) => function openSync(...args) {
    if (args[0] === fx.file && !fs.lstatSync(fx.file).isSymbolicLink()) {
      rmSync(fx.file);
      symlinkSync(other, fx.file);
    }
    return real.apply(this, args);
  };
  assert.equal(swapped('openSync', swap, () => planCommand(['record', fx.file, '--by', 'a', '--text', 't', '--project', fx.dir])), 2);
  assert.equal(readFileSync(other, 'utf8'), PLAN);
  assert.deepEqual(readdirSync(fx.plans), [path.basename(fx.file)], 'no lock file either');
});

test('a plan whose lock another process holds is not written, and the command says so', async (t) => {
  const fx = fixture(t);
  // This process's parent holds it: a live process of this host that never releases.
  writeFileSync(`${fx.file}.lock.1`, JSON.stringify({ pid: process.ppid, host: hostname(), nonce: 'x' }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => (now += 1000));
  const { status, stderr } = await fx.run('set', fx.file, 'S1', 'complete');
  assert.equal(status, 1);
  assert.match(stderr, /is locked by another process/u);
  assert.equal(fx.read(), PLAN);
});

test('bin/aidrian runs it as a process, and an unknown option exits 1 with nothing written', async (t) => {
  const fx = fixture(t);
  const ran = spawnSync(CLI, ['plan', 'set', fx.file, 'S1', 'complete'], { cwd: fx.dir, encoding: 'utf8' });
  assert.deepEqual([ran.status, ran.stderr], [0, '']);
  const before = fx.read();
  for (const args of [['set', fx.file, 'S1', 'blocked', '--text', 'x'], ['record', fx.file, '--by', 'a', '--text', 'x', '--note', 'y']]) assert.equal((await fx.run(...args)).status, 1, args.join(' '));
  assert.equal(fx.read(), before);
});

// The rows of the plans record of session `id` in the fixture's state folder, or null when it has no session folder.
function planMarks(fx, id) {
  const folder = path.join(fx.state, 'sessions', id);
  if (!fs.existsSync(folder)) return null;
  return readFileSync(path.join(folder, PLANS), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

// The environment of a shell of each host, as its adapter reads the session (lib/hosts/), and no other host's variable.
const HOST_SHELLS = [
  ['OpenCode', { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' }, 'ses_A'],
  ['Claude Code', { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'claude-main' }, 'claude-main'],
  ['Codex', { CODEX_SESSION_ID: 'codex-root', CODEX_THREAD_ID: 'codex-child' }, 'codex-root'],
];

test('records the session that marked the plan, on each host, for set and record', async (t) => {
  for (const [host, variables, id] of HOST_SHELLS) {
    const fx = fixture(t);
    const env = { ...process.env, ...variables };
    const set = await fx.run.as(env, 'set', fx.file, 'S1', 'in_progress');
    assert.deepEqual([set.status, set.stderr], [0, ''], host);
    const rows = planMarks(fx, id);
    assert.equal(rows.length, 1, host);
    assert.ok(isPlanRow(rows[0]), host);
    assert.deepEqual([rows[0].kind, rows[0].plan], ['plan', 'abc-483-implementation.md'], host);
    const recorded = await fx.run.as(env, 'record', fx.file, '--by', 'a', '--text', 'done');
    assert.deepEqual([recorded.status, recorded.stderr], [0, ''], host);
    const after = planMarks(fx, id);
    assert.deepEqual(after.slice(0, 1), rows, `${host}: plan record keeps the first mark's row, and says nothing`);
    assert.equal(after.length, 2, `${host}: and appends its own`);
    assert.ok(isPlanRow(after[1]) && after[1].plan === rows[0].plan, host);
  }
});

// A session resuming a brief typed by a person has no chain floor naming the session that marked the plan, so the mark
// the earlier session made does not reach it: `adopt` records the plan for it without changing a byte of the plan.
test('adopt records the session on each host and changes no byte of the plan or the folder it sits in', async (t) => {
  for (const [host, variables, id] of HOST_SHELLS) {
    const fx = fixture(t);
    const [bytes, names] = [readFileSync(fx.file), readdirSync(fx.plans)];
    const marked = await fx.run.as({ ...process.env, ...variables }, 'adopt', fx.file);
    assert.deepEqual([marked.status, marked.stderr], [0, ''], host);
    assert.match(marked.stdout, new RegExp(`adopted for session ${id}`), host);
    const rows = planMarks(fx, id);
    assert.equal(rows.length, 1, host);
    assert.ok(isPlanRow(rows[0]), host);
    assert.equal(rows[0].plan, 'abc-483-implementation.md', host);
    assert.deepEqual(readFileSync(fx.file), bytes, `${host}: the plan is as it was`);
    assert.deepEqual(readdirSync(fx.plans), names, `${host}: no lock or other file beside the plan`);
  }
});

test('adopt with no host session, or a second operand, records nothing and does not pass for a mark', async (t) => {
  const fx = fixture(t);
  const bare = await fx.run('adopt', fx.file);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /^[^\n]*: not adopted: the host names no session to this shell\n$/, 'one line');
  assert.equal(fs.existsSync(path.join(fx.state, 'sessions')), false, 'no session named: no sessions folder');
  await refused(fx, ['adopt', fx.file, 'S1'], /unexpected argument: S1/);
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' };
  const outside = await fx.run.as(env, 'adopt', path.join(fx.root, 'elsewhere.md'));
  assert.equal(outside.status, 2, 'a file outside the plans folder is refused as set refuses it');
  assert.equal(planMarks(fx, 'ses_A'), null);
});

test('adopt exits 1 with one line naming which read or write refused the record, and never passes for a mark', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}POSIX file names` }, async (t) => {
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' };
  const named = fixture(t, PLAN, 'a\\b-plan.md');
  const odd = await named.run.as(env, 'adopt', named.file);
  assert.deepEqual([odd.status, odd.stdout], [1, '']);
  assert.match(odd.stderr, /^[^\n]*: not adopted for session ses_A: the session record takes no plan of this file name\n$/, 'one line');
  assert.equal(planMarks(named, 'ses_A'), null);
  const fx = fixture(t);
  mkdirSync(path.join(fx.state, 'sessions'), { recursive: true });
  writeFileSync(path.join(fx.state, 'sessions', 'ses_A'), 'a file where the folder goes');
  const bytes = readFileSync(fx.file);
  const blocked = await fx.run.as(env, 'adopt', fx.file);
  assert.deepEqual([blocked.status, blocked.stdout], [1, '']);
  assert.match(blocked.stderr, /^[^\n]*: not adopted for session ses_A: this shell cannot write the session's folder under [^\n]*\n$/, 'one line');
  assert.deepEqual(readFileSync(fx.file), bytes, 'the plan is as it was');
});

// GIT_WORK_TREE points git at another work tree, so the checkouts are unknown (lib/git.mjs repositoryCheckouts), and
// the record refuses before it opens any folder: the line names the failed git read, not the session folder.
test('a checkout list git could not give is named as such, by adopt at exit 1 and by set at exit 0', async (t) => {
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A', GIT_WORK_TREE: path.join(tmpdir(), 'aidrian-no-work-tree') };
  const fx = fixture(t);
  const adopted = await fx.run.as(env, 'adopt', fx.file);
  assert.deepEqual([adopted.status, adopted.stdout], [1, '']);
  assert.match(adopted.stderr, /^[^\n]*: not adopted for session ses_A: git could not list the checkouts of the project\n$/, 'one line');
  const set = await fx.run.as(env, 'set', fx.file, 'S1', 'in_progress');
  assert.equal(set.status, 0, 'the edit stands: the record is fail-open for set');
  assert.match(set.stderr, /^the plan is marked, and not recorded for session ses_A: git could not list the checkouts of the project$/mu);
  assert.equal(planMarks(fx, 'ses_A'), null);
});

// The usual typed resume: the session that wrote the brief marked the plan minutes ago, and it is no ancestor of the
// resumed session, so adopt names it as set would.
test('adopt names another session that marked the plan recently, on stderr, and still records and exits 0', async (t) => {
  const fx = fixture(t);
  assert.equal(recordPlanMark({ state: fx.state, checkouts: [], session: 'ses_B', plan: path.basename(fx.file), now: new Date(Date.now() - 10 * 60 * 1000) }), true);
  const adopted = await fx.run.as({ ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' }, 'adopt', fx.file);
  assert.equal(adopted.status, 0);
  assert.match(adopted.stderr, /^another session marked this plan within 2 hours and may be driving it: ses_B, last mark /u);
  assert.equal(planMarks(fx, 'ses_A').length, 1);
});

// The longest plan names `aidrian plan` marks on a file system whose names hold 255 bytes. Every mark releases the
// plan's lock as `<name>.lock.<generation>.released`, so a name of up to 238 bytes can be marked repeatedly, through
// lock generation 99. An edit also writes `.<name>.<pid>.<12 hex>.tmp`: 229 bytes for a seven-digit process id. The
// floors the docs state are for LONGEST_MARKED.
const LONGEST_MARKED = 255 - '.lock.99.released'.length;
const LONGEST_EDITED = 255 - '..0000000.000000000000.tmp'.length;
// `aidrian plan adopt` takes no lock and writes no file beside the plan, so the record's own 255 bytes are its bound.
const LONGEST_ADOPTED = 255;
const QUOTE_NAMES = process.platform === 'win32' && `${SKIP_REQUIRES}a double quote in a file name`;

test('plan set marks a 238-byte name repeatedly, past lock generation 9, and an edit a name of 229 bytes for a seven-digit process id', { skip: QUOTE_NAMES }, async (t) => {
  assert.deepEqual([LONGEST_EDITED, LONGEST_MARKED], [229, 238]);
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_long' };
  const edited = fixture(t, PLAN, `${'"'.repeat(LONGEST_EDITED - 3)}.md`);
  const edit = await edited.run.as(env, 'set', edited.file, 'S1', 'in_progress');
  assert.deepEqual([edit.status, edit.stderr], [0, ''], 'an edit: marked');
  assert.deepEqual(planMarks(edited, 'ses_long').map(({ plan }) => plan), [path.basename(edited.file)], 'an edit: recorded under its name');
  const marked = fixture(t, PLAN, `${'"'.repeat(LONGEST_MARKED - 3)}.md`);
  const times = 12;
  for (let n = 1; n <= times; n += 1) {
    const set = await marked.run.as(env, 'set', marked.file, 'S1', 'pending');
    assert.deepEqual([set.status, set.stderr], [0, ''], `a set that changes nothing, at lock generation ${n}`);
  }
  assert.deepEqual(planMarks(marked, 'ses_long').map(({ plan }) => plan), Array(times).fill(path.basename(marked.file)), 'each recorded under its name');
});

test('plan adopt marks a 255-byte name, the longest the record takes, with no lock or other file left beside it', { skip: QUOTE_NAMES }, async (t) => {
  const fx = fixture(t, PLAN, `${'"'.repeat(LONGEST_ADOPTED - 3)}.md`);
  const names = readdirSync(fx.plans);
  const adopted = await fx.run.as({ ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_long' }, 'adopt', fx.file);
  assert.deepEqual([adopted.status, adopted.stderr], [0, '']);
  assert.deepEqual(planMarks(fx, 'ses_long').map(({ plan }) => plan), [path.basename(fx.file)]);
  assert.deepEqual(readdirSync(fx.plans), names);
});

// Every mark appends, so one plan marked again and again brings on the rewrite at 16 KiB, which keeps the new row and
// the newest earlier rows that fit in 8 KiB, counted as serialized JSON lines: another plan's only row, of p bytes,
// goes once k repeat rows of r bytes after it pass k * r + p > 8192. docs/project-folder.md#marking-a-plan states the
// floor, the fewest repeats after it that can drop it, whatever the record held before, floor((8192 - p) / r) + 2,
// for names of at most LONGEST_ADOPTED bytes, the longest adopt marks: 15 for 252 `"` and `.md`, 565 bytes, beside
// 251 `"` and `a.md`, 564 bytes; for names of at most LONGEST_MARKED bytes, the longest set and record mark: 16 for 235 `"` and `.md`,
// which JSON escapes to 531 bytes, beside 234 `"` and `a.md`, 530 bytes; 28 for two 238-byte names of no `"`
// (296 bytes); 86 for 96-byte rows. The case pins each by running the writer:
// over every size the record can hold before the other plan's mark for the long rows, and for the short ones over
// the sizes whose first rewrite comes near the floor, since a record that rewrites sooner keeps the row and then
// needs half the cap's worth of repeats more.
test('repeats of one plan drop another plan`s only row no sooner than the floor the docs state', (t) => {
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-plan-marks-')));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const bytes = (plan) => Buffer.byteLength(`${JSON.stringify({ at: new Date(0).toISOString(), kind: 'plan', plan })}\n`);
  const half = PLANS_MAX_BYTES / 2;
  // The record's own bound, beyond the CLI's: past 255 bytes, or with a `\`, the other character JSON escapes that a
  // name may hold (a hidden one is refused), the mark is refused, so no name escapes to more than two bytes a `"`.
  for (const refused of [`${'"'.repeat(253)}.md`, `${'\\'.repeat(10)}.md`]) assert.equal(recordPlanMark({ state, checkouts: [], session: 'ses_refused', plan: refused }), false);
  let sessions = 0;
  // The repeats of `repeated` after the one mark of `other` that drop that mark, over a record that held `before`
  // rows of `repeated` first, or Infinity when `most` repeats leave it.
  const dropsAfter = (repeated, other, before, most) => {
    sessions += 1;
    const session = `ses_floor${sessions}`;
    const file = path.join(state, 'sessions', session, PLANS);
    let minute = 0;
    const row = (plan) => ({ at: new Date(Date.UTC(2026, 10, 18, 8, (minute += 1))).toISOString(), kind: 'plan', plan });
    const mark = (plan) => assert.equal(recordPlanMark({ state, checkouts: [], session, plan, now: new Date(row(plan).at) }), true);
    mark(repeated);
    writeFileSync(file, Array.from({ length: before }, () => `${JSON.stringify(row(repeated))}\n`).join(''));
    mark(other);
    for (let repeats = 1; repeats <= most; repeats += 1) {
      mark(repeated);
      const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
      if (!rows.some(({ plan }) => plan === other)) return repeats;
    }
    return Infinity;
  };
  const cases = [
    // adopt takes no lock, so it marks any name the record takes, up to 255 bytes: the lowest floor of all.
    [`${'"'.repeat(LONGEST_ADOPTED - 3)}.md`, `${'"'.repeat(LONGEST_ADOPTED - 4)}a.md`, 565, 564, 15, 'all'],
    [`${'"'.repeat(LONGEST_MARKED - 3)}.md`, `${'"'.repeat(LONGEST_MARKED - 4)}a.md`, 531, 530, 16, 'all'],
    [`${'x'.repeat(LONGEST_MARKED - 3)}.md`, `${'x'.repeat(LONGEST_MARKED - 4)}a.md`, 296, 296, 28, 'all'],
    [`${'y'.repeat(35)}.md`, 'other-plan.md', 96, 71, 86, 'near'],
    [`${'y'.repeat(31)}"""".md`, `${'y'.repeat(30)}""""z.md`, 100, 100, 82, 'near'],
  ];
  for (const [repeated, other, r, p, stated, scan] of cases) {
    assert.deepEqual([bytes(repeated), bytes(other)], [r, p], 'the serialized rows, escaping counted');
    const floor = Math.floor((half - p) / r) + 2;
    assert.equal(floor, stated, `${r}-byte repeats, ${p}-byte row: the floor the docs state`);
    const full = Math.floor(PLANS_MAX_BYTES / r);
    const befores = scan === 'all' ? Array.from({ length: full + 1 }, (_, at) => at) : [-2, -1, 0, 1, 2].map((step) => full - floor + step);
    const counts = befores.map((before) => dropsAfter(repeated, other, before, floor));
    assert.equal(Math.min(...counts), floor, `${r}-byte repeats, ${p}-byte row: the writer drops it first at the floor`);
  }
});

// No row stops a mark from being written, a row dated after it, as a clock set back leaves, included: every mark
// appends its own row.
test('a row of the plan dated after the mark, from a clock set back, does not hold it: the mark writes a row of its own', (t) => {
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-plan-marks-')));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const mark = (minute) => recordPlanMark({ state, checkouts: [], session: 'ses_A', plan: 'a-plan.md', now: new Date(Date.UTC(2026, 10, 18, 8, minute)) });
  assert.equal(mark(30), true, 'marked while the clock ran ahead');
  assert.equal(mark(10), true, 'marked once the clock was set back');
  assert.equal(mark(20), true, 'marked again, before the ahead row is due');
  const rows = readFileSync(path.join(state, 'sessions', 'ses_A', PLANS), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ at }) => at), ['2026-11-18T08:30:00.000Z', '2026-11-18T08:10:00.000Z', '2026-11-18T08:20:00.000Z'], 'the row dated ahead holds back no mark');
});

test('a mark with no host session, or one refused, records nothing', async (t) => {
  const fx = fixture(t);
  await accepted(fx, 'set', fx.file, 'S1', 'complete');
  assert.equal(fs.existsSync(path.join(fx.state, 'sessions')), false, 'no session named: no sessions folder');
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' };
  const refusedMark = await fx.run.as(env, 'set', fx.file, 'S9', 'complete');
  assert.equal(refusedMark.status, 2);
  assert.equal(planMarks(fx, 'ses_A'), null, 'a refusal writes no row');
});

test('a plans record the session folder refuses, a symlink or a named pipe, leaves the mark, its output, and its exit as they were, and says so once', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}POSIX folder modes` }, async (t) => {
  const env = { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' };
  const quiet = fixture(t);
  const expected = await quiet.run('set', quiet.file, 'S1', 'complete');
  for (const [kind, place] of [
    ['a symlink', (fx, at) => {
      writeFileSync(path.join(fx.root, 'elsewhere'), '');
      symlinkSync(path.join(fx.root, 'elsewhere'), at);
    }],
    // process-proof: only a real named pipe at plans.jsonl shows the append neither blocks on it nor writes into it.
    ['a named pipe', (_, at) => execFileSync('mkfifo', [at])],
  ]) {
    const fx = fixture(t);
    const folder = path.join(fx.state, 'sessions', 'ses_A');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(path.join(fx.state, 'sessions'), 0o700);
    place(fx, path.join(folder, PLANS));
    const { status, stdout, stderr } = await fx.run.as(env, 'set', fx.file, 'S1', 'complete');
    assert.deepEqual([status, stdout.replace(fx.file, quiet.file)], [0, expected.stdout], kind);
    assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', 'status: "complete"']], `${kind}: the plan is marked`);
    assert.equal(stderr.trimEnd().split('\n').length, 1, `${kind}: ${stderr}`);
    assert.match(stderr, /ses_A/u, kind);
    if (kind === 'a symlink') assert.equal(readFileSync(path.join(fx.root, 'elsewhere'), 'utf8'), '', 'nothing written through the link');
    else assert.ok(statSync(path.join(folder, PLANS)).isFIFO(), 'the pipe is left as it was');
  }
});

test('a session id that fails SESSION_ID records nothing and says nothing', async (t) => {
  const fx = fixture(t);
  const odd = await fx.run.as({ ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'a/b' }, 'set', fx.file, 'S1', 'complete');
  assert.deepEqual([odd.status, odd.stderr], [0, '']);
  assert.deepEqual(changed(PLAN, fx.read()), [['status: "pending"', 'status: "complete"']], 'the plan is marked');
  assert.equal(fs.existsSync(path.join(fx.state, 'sessions')), false, 'no sessions folder');
});

test('a host adapter that throws while naming the session leaves a finished mark at exit 0', async (t) => {
  const fx = fixture(t);
  t.mock.method(opencode, 'sessionId', () => {
    throw new Error('adapter failed');
  });
  const thrown = await fx.run.as({ ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_A' }, 'set', fx.file, 'S1', 'blocked');
  assert.deepEqual([thrown.status, thrown.stderr], [0, ''], 'a finished mark stays exit 0');
  assert.match(fx.read(), /status: "blocked"/u);
  assert.equal(fs.existsSync(path.join(fx.state, 'sessions')), false);
});

test('a plan row of another shape is refused', () => {
  const at = new Date().toISOString();
  assert.equal(isPlanRow({ at, kind: 'plan', plan: 'a.md' }), true);
  for (const [why, row] of [
    ['an extra key', { at, kind: 'plan', plan: 'a.md', session: 'x' }],
    ['a missing key', { at, kind: 'plan' }],
    ['another kind', { at, kind: 'worktree', plan: 'a.md' }],
    ['a time that is none', { at: 'soon', kind: 'plan', plan: 'a.md' }],
    ['a path in plan', { at, kind: 'plan', plan: 'plans/a.md' }],
    ['a Windows path in plan', { at, kind: 'plan', plan: 'plans\\a.md' }],
    ['no .md file', { at, kind: 'plan', plan: 'a.txt' }],
    ['a hidden character', { at, kind: 'plan', plan: 'a\u001b[31m.md' }],
    ['a line break', { at, kind: 'plan', plan: 'a\n.md' }],
    ['no object', null],
    ['a list', [at, 'plan', 'a.md']],
  ]) assert.equal(isPlanRow(row), false, why);
});

test('the orchestrator asks one question before a record, and the skills name the command for a local plan', () => {
  const read = (rel) => readFileSync(path.resolve(import.meta.dirname, '../plugins/aidrian', rel), 'utf8');
  const rule = /Does a record change what any slice must do\? A yes is content\./u;
  for (const rel of ['agents-src/coordination/orchestrator.md', 'agents/orchestrator.md', 'codex/agents/aidrian-orchestrator.toml']) {
    assert.match(read(rel), /Plan content: `planning-agent`\. Never rewrite its plan\. A slice's status, notes, or a record that changes no slice: `aidrian plan`\./u, rel);
    assert.match(read(rel), rule, rel);
  }
  // No entry or note is a gate's approval, whatever it names.
  const gates = /4\. \*\*Gates\.\*\*[\s\S]*?(?=\n5\. )/u.exec(read('skills/plan-implement/SKILL.md'))[0];
  assert.match(gates, /A `## Revision history` entry or a slice's `notes` never records either, whatever it names, as anyone may write one\.$/u);
  assert.doesNotMatch(gates, /handoff/u);
  const steps = read('skills/issue-implement/steps/phases-1-4-implement.md');
  assert.match(steps, /1\. \*\*Plan state\.\*\*[\s\S]*?`aidrian plan set <plan> <slice> in_progress`[\s\S]*?When git tracks the plan file[\s\S]*?`planning-agent` makes this edit and step 9's[\s\S]*?9\. \*\*Commit\.\*\*[\s\S]*?`aidrian plan set <plan> <slice> complete`/u);
  assert.match(read('skills/issue-implement/steps/phases-5-8-close.md'), /`aidrian plan set <plan> INTEGRATION-REVIEW complete --note '[^']+'`\.\nWhen git tracks the plan, `planning-agent` makes that edit/u);
  assert.match(read('skills/planning-agent/references/plan-file.md'), /## Re-entry contract[\s\S]*?`aidrian plan set <plan> <slice> <status> \[--note TEXT\]`[\s\S]*?`aidrian plan record /u);
  // Slice state is read through the command, never parsed by hand.
  assert.match(read('skills/planning-agent/references/plan-file.md'), /## Re-entry contract\n[\s\S]*?`aidrian plan status <plan> \[--json\]`[\s\S]*?## Naming/u);
  assert.match(read('skills/issue-implement/steps/phase-0-resolve.md'), /## 5\. Re-entry\n[\s\S]*?`aidrian plan status <plan> \[--json\]`[\s\S]*?## 6\./u);
  assert.match(readFileSync(path.resolve(import.meta.dirname, '../docs/project-folder.md'), 'utf8'), /### Marking a plan\n[\s\S]*?\| `aidrian plan status <file> \[--json\]` \|/u);
});

// `plan status` (lib/plan-cli.mjs showStatus): each slice's id and status as `set` finds them, the fenced example and the
// block that is not the slice's own left out, in text and JSON, with no byte of the plan and no file beside it changed.
test('plan status prints the plan status and every slice with its status, in text and JSON, and writes nothing', async (t) => {
  const fx = fixture(t);
  const names = readdirSync(fx.plans);
  const text = await accepted(fx, 'status', fx.file);
  assert.equal(text.stdout, `${fx.file}\nplan: ready\nS1 pending\nA1 pending\nB1 in_progress\nINTEGRATION-REVIEW deferred\n`);
  const json = await accepted(fx, 'status', fx.file, '--json');
  assert.deepEqual(JSON.parse(json.stdout), {
    file: fx.file,
    status: 'ready',
    slices: [{ id: 'S1', status: 'pending' }, { id: 'A1', status: 'pending' }, { id: 'B1', status: 'in_progress' }, { id: 'INTEGRATION-REVIEW', status: 'deferred' }],
  });
  assert.equal(fx.read(), PLAN);
  assert.deepEqual(readdirSync(fx.plans), names, 'no lock or other file beside the plan');

  // A mark shows in the next read.
  await accepted(fx, 'set', fx.file, 'B1', 'complete');
  assert.deepEqual(JSON.parse((await accepted(fx, 'status', fx.file, '--json')).stdout).slices[2], { id: 'B1', status: 'complete' });

  // No frontmatter status, and no slice.
  const bare = fixture(t, '# A plan\n\nNo slices yet.\n');
  assert.equal((await accepted(bare, 'status', bare.file)).stdout, `${bare.file}\nplan: (none)\nno slice\n`);
  assert.deepEqual(JSON.parse((await accepted(bare, 'status', bare.file, '--json')).stdout), { file: bare.file, status: null, slices: [] });
});

test('plan status refuses a missing plan, an extra operand, and a slice set could not mark, with exit 2 and no output', async (t) => {
  const fx = fixture(t);
  for (const args of [['status', path.join(fx.plans, 'gone.md')], ['status', path.join(fx.plans, 'gone.md'), '--json']]) await refused(fx, args, /names no plan/u);
  await refused(fx, ['status'], /needs the plan file/u);
  await refused(fx, ['status', fx.file, 'S1'], /unexpected argument: S1/u);
  const broken = fixture(t, PLAN.replace('status: "pending"\nnotes', 'notes'));
  await refused(broken, ['status', broken.file, '--json'], /slice "S1" has no status: line/u);
});
