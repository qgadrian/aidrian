import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// registerAgents stays unreachable from the installed plugin, and that absence is the whole mechanism behind the parity
// clause "never restore an invisible role automatically". docs/providers/opencode.md records why: on OpenCode 2.6.6 and
// 2.6.7 the precedence probe found that project JSON and Markdown overrides omit disabled IDs, and "Registering missing
// IDs then advertised a disabled agent". Wiring this call into the bridge or the server entry would break the clause
// with nothing else failing, since both probes and both registration tests call the function directly.
const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');

const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return sources(full);
  return /\.m?js$/u.test(entry.name) ? [full] : [];
});

// How often `text` names registerAgents in code, without its comment lines and its text after ` // `: a comment may say
// that the plugin does not call it.
const names = (text) => [...text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/u.test(line))
  .map((line) => line.replace(/\s\/\/ .*$/u, '')).join('\n').matchAll(/\bregisterAgents\b/gu)].length;

test('no shipped module reaches registerAgents: an invisible role is never restored automatically', () => {
  const files = sources(PLUGIN);
  for (const each of ['opencode/bridge.mjs', 'opencode/server.mjs', 'opencode/agents.mjs']) {
    assert.ok(files.includes(path.join(PLUGIN, each)), `the walk reaches ${each}`);
  }
  const hits = Object.fromEntries(files
    .map((file) => [path.relative(PLUGIN, file).split(path.sep).join('/'), names(readFileSync(file, 'utf8'))])
    .filter(([, count]) => count));
  assert.deepEqual(hits, { 'opencode/agents.mjs': 1 },
    'only its own declaration may name registerAgents in the installed plugin: on OpenCode 2.6.6 and 2.6.7 registering '
    + 'the IDs a project override omits advertised a disabled agent (docs/providers/opencode.md), so the parity clause '
    + '"never restore an invisible role automatically" rests on the bridge and the server entry never calling it');
  assert.equal(names("await registerAgents(ctx, configured); // leave registerAgents off"), 1, 'a call with a comment after it');
  assert.equal(names("import { registerAgents } from './agents.mjs';\nregisterAgents(ctx, {});\n"), 2, 'the import and the call');
  assert.equal(names('// registerAgents(ctx, {});\n * registerAgents stays off\n/* registerAgents */\n'), 0, 'comment lines only');
  assert.equal(names('registerAgentsLater(ctx);\nderegisterAgents(ctx);\n'), 0, 'another function whose name contains it');
});
