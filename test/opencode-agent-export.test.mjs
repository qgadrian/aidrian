import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentSnippet, cliIds } from '../plugins/aidrian/opencode/agent-export.mjs';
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

// A role selection belongs to the setup command, and the two commands sit side by side in the docs,
// so this one is given `--review-team` by a reader who took the wrong line.
test('a role selection names the command that installs it instead of reading as an ID', () => {
  for (const argv of [['--review-team'], ['--apply', 'install'], ['aidrian-explorer', '--review-team']]) {
    assert.throws(() => cliIds(argv), /is a flag, not an agent ID/,
      `${argv.join(' ')} reads as an unknown ID, which sends the reader looking for a role of that name`);
    assert.throws(() => cliIds(argv), /opencode-agent-setup\.mjs/,
      `${argv.join(' ')} does not name the command that takes it`);
  }
  assert.deepEqual(cliIds(['aidrian-explorer']), ['aidrian-explorer'], 'an ID is refused as a flag');
  // process-proof: that the refusal reaches a reader as a failed command, which only the exit status and an
  // empty stdout show. One flag establishes it; the rest are the in-process checks above.
  const result = run('--review-team');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '', 'a refused flag printed a snippet');
  assert.match(result.stderr, /is a flag, not an agent ID/);
});
