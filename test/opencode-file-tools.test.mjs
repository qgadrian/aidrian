import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { fileEditOf, fileReadOf, normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';
import { handle as writeHook } from '../plugins/aidrian/scripts/hook-write.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { setupTermsProject, verifyWrite } from '../scripts/opencode-file-proof.mjs';

for (const tool of ['write', 'edit', 'patch']) {
  test(`the real write hook reproduces the recorded ${tool} refusal and control`, async (t) => {
    const routes = JSON.parse(readFileSync(new URL('../plugins/aidrian/opencode/routes.generated.json', import.meta.url)));
    checkGuards(routes, [{ event: 'PreToolUse', script: 'hook-write.mjs', fixture: tool }]);
    const cwd = mkdtempSync(path.join(tmpdir(), 'opencode-write-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    setupTermsProject(cwd);
    const env = { ...process.env, HOME: cwd, XDG_STATE_HOME: path.join(cwd, 'state') };
    for (const [verdict, expected] of [['refusal', 2], ['control', 0]]) {
      const { pre } = JSON.parse(readFileSync(new URL(`fixtures/hosts/opencode/${tool}-${verdict}.json`, import.meta.url)));
      assert.equal(pre.tool_name, tool);
      const { status, stderr } = await callHook(writeHook, { ...pre, cwd, session_id: 'ses_writeproof' }, { cwd, env });
      assert.equal(status, expected, verdict);
      if (expected === 2) assert.match(stderr, /^Blocked: this write adds 1 banned term.*organisation.*organization/su);
      else assert.equal(stderr, '');
    }
  });
}

test('the recorded write pair preserves the spelling change', () => {
  for (const [verdict, file, content] of [
    ['refusal', 'refused.md', 'organisation\n'], ['control', 'allowed.md', 'organization\n'],
  ]) {
    const { pre } = JSON.parse(readFileSync(new URL(`fixtures/hosts/opencode/write-${verdict}.json`, import.meta.url)));
    const input = normalizeHookInput(pre, {});
    assert.equal(input.tool_name, 'Write');
    assert.deepEqual(fileEditOf(input), { shape: 'write', file, content, targets: [file] });
  }
});

test('each guarded tool requires both hook exits, model results and disk outcomes', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'opencode-outcomes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const setup = { step: 'setup', status: 2 };
  const pair = [
    { step: 'run', script: 'hook-write.mjs', status: 2 },
    { step: 'refuse', status: 'hook' }, { step: 'run', script: 'hook-write.mjs', status: 0 },
  ];
  const trace = [setup, ...pair, ...pair, setup, ...pair];
  const refused = (file) => JSON.stringify({ error: {
    message: `Blocked: this write adds 1 banned term(s)\n  ${file}:1: "organisation" -> use "organization"`,
  } });
  const results = [
    [refused('refused.md'), 'Created file successfully: allowed.md', 'before', 'before',
      refused('untouched.md'), 'Edited edited.md (1 replacement)'],
    [refused('blocked-second.md'), 'Success. Updated the following files:\nA applied-first.md\nA applied-second.md'],
  ];
  const files = { 'allowed.md': 'organization\n', 'untouched.md': 'before\n', 'edited.md': 'organization\n',
    'applied-first.md': 'first\n', 'applied-second.md': 'organization\n' };
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  verifyWrite(trace, results, dir);
  for (const index of trace.keys()) assert.throws(() => verifyWrite(trace.toSpliced(index, 1), results, dir));
  for (const [session, index] of [[0, 0], [0, 1], [0, 4], [0, 5], [1, 0], [1, 1]]) {
    const changed = structuredClone(results);
    changed[session][index] = index % 2 ? 'failed' : changed[session][index].replace('Blocked', 'Other');
    assert.throws(() => verifyWrite(trace, changed, dir));
  }
  for (const file of [...Object.keys(files), 'refused.md', 'blocked-first.md', 'blocked-second.md']) {
    const target = path.join(dir, file);
    writeFileSync(target, '');
    assert.throws(() => verifyWrite(trace, results, dir));
    if (file in files) writeFileSync(target, files[file]);
    else rmSync(target);
  }
});

for (const [native, standard, target] of [
  ['read', 'Read', 'target.md'],
  ['edit', 'Edit', 'target.md'],
  ['write', 'Write', 'written.md'],
  ['patch', 'Edit', 'added.md'],
]) {
  test(`OpenCode's recorded ${native} input reaches the shared ${standard} reader`, () => {
    const fixture = JSON.parse(readFileSync(new URL(`fixtures/hosts/opencode/file-${native}.json`, import.meta.url)));
    assert.equal(fixture.live, true);
    assert.ok(fixture.provenance.includes(fixture.pre.opencode.version));
    const input = normalizeHookInput(fixture.pre, {});
    assert.equal(input.raw_tool_name, native);
    assert.equal(input.tool_name, standard);
    assert.deepEqual(fileReadOf(input), native === 'read' ? [target] : null);
    const edit = fileEditOf(input);
    if (native === 'read') assert.equal(edit, null);
    else assert.deepEqual(edit.targets, [target]);
    if (native === 'edit') assert.equal(edit.newText, 'after');
    if (native === 'write') assert.equal(edit.content, 'written\n');
  });
}
