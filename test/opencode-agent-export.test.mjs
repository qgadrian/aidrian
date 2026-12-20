import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

const directory = new URL('../plugins/aidrian/opencode/', import.meta.url);
const script = fileURLToPath(new URL('agent-export.mjs', directory));

function run(...ids) {
  // Node's permission model blocks writes and reads outside the package folder.
  return spawnSync(process.execPath, [
    '--permission', `--allow-fs-read=${fileURLToPath(directory)}`,
    script, ...ids,
  ], { encoding: 'utf8' });
}

test('the snippet keeps every generated prompt and ordered permission list', () => {
  const agents = readCatalog();
  assert.deepEqual(agentSnippet(Object.keys(agents)), { agents });
});

test('the CLI prints only selected native agents without access to user config', () => {
  const ids = ['aidrian-explorer', 'aidrian-architect'];
  const result = run(...ids);
  assert.equal(result.status, 0, result.stderr);
  const snippet = JSON.parse(result.stdout);
  assert.deepEqual(snippet, agentSnippet(ids));
  assert.deepEqual(Object.keys(snippet.agents), ids);
  assert.deepEqual(snippet.agents['aidrian-explorer'].permissions,
    ['shell', 'subagent', 'edit'].map(action => ({ action, resource: '*', effect: 'deny' })));
});

test('missing, repeated and unknown IDs produce no partial snippet', () => {
  for (const ids of [[], ['aidrian-explorer', 'aidrian-explorer'], ['aidrian-explorer', 'aidrian-missing']]) {
    const result = run(...ids);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /agent ID/);
  }
  for (const id of ['*', 'explorer', 'constructor', '__proto__', ['aidrian-explorer']]) {
    assert.throws(() => agentSnippet([id]), /Unknown agent ID/);
  }
});
