import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { readCatalog, registerAgents } from '../plugins/aidrian/opencode/agents.mjs';

test('a partial catalog fails before registration and preserves prompt separators', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = pathToFileURL(dir + path.sep);
  mkdirSync(new URL('agents/', base));
  const fields = { mode: 'subagent', permissions: [] };
  const metadata = data => writeFileSync(new URL('agents.generated.json', base), JSON.stringify(data));
  const prompt = body => writeFileSync(new URL('agents/aidrian-test.md', base), body);
  metadata({ 'aidrian-test': fields });
  assert.throws(() => readCatalog(base), { code: 'ENOENT' });
  for (const body of ['text', '---\nmode: subagent\n---\n  ', '---\nmode: subagent']) {
    prompt(body);
    assert.throws(() => readCatalog(base), /Missing instructions/u);
  }
  prompt('---\nmode: subagent\n---\nfirst\n---\nlast\n');
  assert.equal(readCatalog(base)['aidrian-test'].system, 'first\n---\nlast');
  for (const data of [{ 'aidrian-../test': fields }, { 'aidrian-test': { mode: 'subagent' } }]) {
    metadata(data);
    assert.throws(() => readCatalog(base), /Invalid generated agent metadata/u);
  }
});

test('a project override leaves other entries available and transform replays independent', () => {
  const rule = { action: 'edit', resource: '*', effect: 'deny' };
  const catalog = { local: {}, generated: { permissions: [rule] } };
  const apply = registerAgents({ agent: { transform: fn => fn } }, {}, catalog);
  const run = () => {
    const target = { permissions: [] };
    apply({ get: id => id === 'local', update(id, fn) {
      assert.equal(id, 'generated');
      fn(target);
    } });
    return target;
  };
  run().permissions[0].effect = 'allow';
  assert.equal(run().permissions[0].effect, 'deny');
});
