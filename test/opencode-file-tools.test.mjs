import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileEditOf, fileReadOf, normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { verifyWrite } from '../scripts/opencode-file-proof.mjs';

test('the recorded write pair matches the generated guard route and preserves the spelling change', () => {
  const routes = JSON.parse(readFileSync(new URL('../plugins/aidrian/opencode/routes.generated.json', import.meta.url)));
  checkGuards(routes, [{ event: 'PreToolUse', script: 'hook-write.mjs', fixture: 'write' }]);
  for (const [verdict, file, content] of [
    ['refusal', 'refused.md', 'organisation\n'], ['control', 'allowed.md', 'organization\n'],
  ]) {
    const { pre } = JSON.parse(readFileSync(new URL(`fixtures/hosts/opencode/write-${verdict}.json`, import.meta.url)));
    const input = normalizeHookInput(pre, {});
    assert.equal(input.tool_name, 'Write');
    assert.deepEqual(fileEditOf(input), { shape: 'write', file, content, targets: [file] });
  }
});

test('write proof requires both hook exits, the model results and both disk outcomes', () => {
  const trace = [
    { step: 'setup', status: 2 }, { step: 'run', script: 'hook-write.mjs', status: 2 },
    { step: 'refuse', status: 'hook' }, { step: 'run', script: 'hook-write.mjs', status: 0 },
  ];
  const refused = JSON.stringify({ error: { message: 'Blocked: this write adds 1 banned term(s)' } });
  const success = 'Created file successfully: allowed.md';
  const results = [[refused, success]];
  const content = 'organization\n';
  verifyWrite(trace, results, undefined, content);
  for (const index of [1, 3]) assert.throws(() => verifyWrite(trace.toSpliced(index, 1), results, undefined, content));
  assert.throws(() => verifyWrite(trace, [[refused.replace('Blocked', 'Other'), success]], undefined, content));
  assert.throws(() => verifyWrite(trace, [[refused, 'failed']], undefined, content));
  assert.throws(() => verifyWrite(trace, results, {}, content));
  assert.throws(() => verifyWrite(trace, results, undefined, ''));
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
