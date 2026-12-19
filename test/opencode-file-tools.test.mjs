import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileEditOf, fileReadOf, normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';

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
