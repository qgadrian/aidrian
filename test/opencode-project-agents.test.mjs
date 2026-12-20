import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';

const plugin = fileURLToPath(new URL('../plugins/aidrian/', import.meta.url));
const script = path.join(plugin, 'scripts/opencode-project-agents.mjs');
const explorer = 'aidrian-explorer';
const config = agents => ({ version: 1, models: { opencode: { agents } } });

function project(value, dir = '.aidrian') {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'project-agents-')));
  mkdirSync(path.join(root, dir));
  if (dir !== '.aidrian') writeFileSync(path.join(root, '.aidrian.json'), JSON.stringify({ dir }));
  if (value) writeFileSync(path.join(root, dir, 'config.json'), JSON.stringify(value));
  return root;
}

function run(root, ...ids) {
  return isolated(root, [root], ids);
}

function isolated(root, files, ids) {
  const allowed = [plugin, ...files];
  return spawnSync(process.execPath, [
    '--permission', ...allowed.map(file => `--allow-fs-read=${file}`), script, root, ...ids,
  ], { encoding: 'utf8' });
}

test('only team settings reach complete selected roles without native or personal config access or writes', () => {
  const model = 'localprobe/alternate';
  const root = project(config({ explorer: { model }, integrator: { model: 'invalid' } }), 'team');
  writeFileSync(path.join(root, '.aidrian.local.json'), JSON.stringify(config({ explorer: { model: 'local/private' } })));
  writeFileSync(path.join(root, 'opencode.json'), '{}');
  const ids = [explorer, 'aidrian-architect'];
  const result = isolated(root, ['.aidrian.json', 'team'].map(file => path.join(root, file)), ids);
  assert.equal(result.status, 0, result.stderr);
  const expected = agentSnippet(ids);
  expected.agents[explorer].model = model;
  assert.deepEqual(JSON.parse(result.stdout), expected);
});

test('unconfigured roles retain native inheritance', () => {
  const result = run(project({ version: 1 }), explorer);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), agentSnippet([explorer]));
});

function refused(root, ...ids) {
  const result = run(root, ...ids);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /ERR_ACCESS_DENIED|MODULE_NOT_FOUND/);
  return result.stderr;
}

test('missing, malformed, redirected and invalid team settings fail without partial output', () => {
  refused(project(), explorer);
  refused(project({ version: 999 }), explorer);
  refused(project(config({ unknown: { model: 'local/test' } })), explorer);
  const root = project({ version: 1 });
  writeFileSync(path.join(root, '.aidrian.json'), '{"dir":"../outside"}');
  refused(root, explorer);
  const linked = project();
  symlinkSync(path.join(root, '.aidrian/config.json'), path.join(linked, '.aidrian/config.json'));
  refused(linked, explorer);
  const broken = project();
  writeFileSync(path.join(broken, '.aidrian/config.json'), 'private-marker');
  assert.doesNotMatch(refused(broken, explorer), /private-marker/);
});

test('invalid selections and unsupported selected defaults fail as a unit', () => {
  const root = project({ version: 1 });
  for (const ids of [[], [explorer, explorer], [explorer, 'aidrian-unknown']]) refused(root, ...ids);
  for (const choice of [{ effort: 'high' }, { model: 'local/test', effort: 'high' },
    { model: 'local/test#high' }, { model: 'bare' }, { model: 'local/../test' }]) {
    assert.match(refused(project(config({ explorer: choice })), 'aidrian-architect', explorer), /explorer/);
  }
});
