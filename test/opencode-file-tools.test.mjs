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
import { setupTermsProject, verifyChildren, verifyWrite } from '../scripts/opencode-file-proof.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';

// The setup rows a real bridge setup writes for the probe's routes, the write guard and no start (test/opencode-setup-rows.mjs).
const writeSetup = await observedSetupRows(2, 'start');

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
      for (const caller of [{}, { agent_id: 'ses_child' }]) {
        const { status, stderr } = await callHook(writeHook, { ...pre, cwd, session_id: 'ses_writeproof', ...caller }, { cwd, env });
        assert.equal(status, expected, verdict);
        if (expected === 2) assert.match(stderr, /^Blocked: this write adds 1 banned term.*organisation.*organization/su);
        else assert.equal(stderr, '');
      }
    }
  });
}

for (const kind of ['--child', '--nested', '--resumed']) {
  test(`${kind} file sequences require distinct roots, matching parent links and the same caller on hook stdin`, () => checkIdentity(kind));
}

function checkIdentity(kind) {
  const events = [];
  const rows = [];
  for (const [group, tools] of [['files', ['write', 'write', 'read', 'read', 'edit', 'edit']], ['patch', ['patch', 'patch']]]) {
    const root = `ses_root${group}`;
    const child = `ses_child${group}`;
    const parent = kind === '--nested' ? `ses_middle${group}` : root;
    const dispatch = { sessionID: root, session: root, tool: 'subagent', agent: 'build', id: 'dispatch', target: 'general' };
    events.push(dispatch);
    if (kind === '--nested') events.push({ ...dispatch, sessionID: parent, session: parent, parent: root, agent: 'general' });
    if (kind === '--resumed') events.push({ ...dispatch, id: 'resume', resume: child });
    for (const [i, tool] of tools.entries()) {
      const id = `call_${group === 'patch' ? i + 6 : i}`;
      events.push({ sessionID: child, session: child, parent, tool, agent: 'general', id });
      if (tool !== 'read') rows.push({ session_id: root, agent_id: child, tool_name: tool, tool_use_id: id });
    }
  }
  const check = (seen, sent) => verifyChildren(seen, sent, kind);
  check(events, rows);
  if (kind === '--nested') {
    assert.throws(() => check(events, rows.with(0, { ...rows[0], agent_id: events[1].sessionID })));
    assert.throws(() => check(events, rows.with(0, { ...rows[0], session_id: events[1].sessionID })));
  }
  if (kind === '--resumed') assert.throws(() => check(events.with(1, { ...events[1], resume: 'ses_other' }), rows));
  for (const [i, event] of events.entries()) {
    for (const change of [{ session: 'ses_other' }, { parent: 'ses_other' }, { id: 'other' }, { target: 'other' }]) {
      assert.throws(() => check(events.with(i, { ...event, ...change }), rows));
    }
  }
  for (const [i, row] of rows.entries()) {
    for (const change of [{ agent_id: undefined }, { session_id: row.agent_id }, { tool_use_id: 'other' }]) {
      assert.throws(() => check(events, rows.with(i, { ...row, ...change })));
    }
  }
  assert.throws(() => check(events, rows.slice(1)));
  assert.throws(() => check([...events, events[0]], rows));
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
  const pair = [
    { step: 'run', script: 'hook-write.mjs', status: 2 },
    { step: 'refuse', status: 'hook' }, { step: 'run', script: 'hook-write.mjs', status: 0 },
  ];
  const trace = [...writeSetup, ...pair, ...pair, ...writeSetup, ...pair];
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
