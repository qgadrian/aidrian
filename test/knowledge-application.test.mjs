import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = (file) => readFileSync(path.join(plugin, file), 'utf8');

function dashboard(t, codeStyle) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dashboard-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, value) => writeFileSync(path.join(cwd, file), JSON.stringify(value));
  mkdirSync(path.join(cwd, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(cwd, 'docs'));
  write('.aidrian/config.json', { version: 1, knowledge: { defaults: { codeStyle } } });
  write('.aidrian/knowledge/dashboard.json', {
    dir: 'docs', description: 'Dashboard.', always: [],
    docs: {
      'style.md': { tags: ['code_style'], summary: 'Handler boundaries.' },
      'state.md': { tags: ['product_sensitive'], summary: 'Personal state.' },
      'sharing.md': { tags: ['sharing'], summary: 'Audience selection.' },
    },
  });
  writeFileSync(path.join(cwd, 'docs/style.md'), 'GET delegates audience selection.');
  writeFileSync(path.join(cwd, 'docs/state.md'), 'PUT changes only personal state.');
  writeFileSync(path.join(cwd, 'docs/sharing.md'), 'GET excludes private dashboards.');
  return cwd;
}

function run(cwd, args, input, exit) {
  // process-proof: route stdout must supply paths that turn coverage from exit 1 to 0 on corrected handoff stdin.
  const result = spawnSync(path.join(plugin, 'bin/aidrian-knowledge'), args, { cwd, encoding: 'utf8', input });
  assert.equal(result.status, exit, result.stderr + result.stdout);
  return result.stdout.trim();
}

for (const [host, file, owner] of [
  ['Claude Code', 'agents/ROLE.md', 'backend-developer'],
  ['Codex', 'codex/agents/aidrian-ROLE.toml', 'frontend-developer'],
  ['OpenCode', 'opencode/agents/aidrian-ROLE.md', 'backend-developer'],
]) {
  test(`${host}: packaged roles share the contract and a corrected declaration covers the brief`, (t) => {
    const role = (name) => read(file.replace('ROLE', name));
    for (const name of ['orchestrator', 'backend-developer', 'frontend-developer', 'code-reviewer']) {
      assert.match(role(name), /references\/application\.md/u, name);
    }
    const tags = role(owner).match(/Your knowledge tags: ([^.]+)/u)[1].match(/\w+/gu);
    const cwd = dashboard(t, host !== 'Codex');
    const paths = run(cwd, ['route', ...tags], undefined, 0).split('\n').map((line) => line.split('\t')[0]);
    assert.deepEqual(paths.slice(0, 2), ['docs/style.md', 'docs/state.md']);
    assert.equal(paths.includes(path.join(plugin, 'skills/knowledge/references/code-style.md')), host !== 'Codex');
    const handoff = { loaded_docs: paths.slice(1) };
    const check = (exit) => JSON.parse(run(cwd, ['coverage', ...tags], JSON.stringify(handoff), exit));
    assert.deepEqual(check(1), { status: 'missing', missing: ['docs/style.md'] });
    handoff.loaded_docs.push(paths[0]);
    assert.deepEqual(check(0), { status: 'covered', missing: [] });
    if (host !== 'OpenCode') return;
    tags.push('sharing');
    assert.deepEqual(check(1), { status: 'missing', missing: ['docs/sharing.md'] });
    handoff.loaded_docs = run(cwd, ['route', ...tags], undefined, 0).split('\n');
    assert.deepEqual(check(0), { status: 'covered', missing: [] });
  });
}

test('shared defaults limit model use without dropping required checks', () => {
  const defaults = read('skills/knowledge/SKILL.md').split('## Shared defaults')[1];
  assert.match(defaults, /deterministic checks.*model calls/iu);
  assert.match(defaults, /reuse evidence only while its inputs remain current/iu);
  assert.match(defaults, /required tests, independent reviews and approvals/iu);
});

test('manual coverage cannot infer a complete route from checkout indexes alone', () => {
  const skill = read('skills/knowledge/SKILL.md');
  const contract = read('skills/knowledge/references/application.md');
  assert.match(skill, /dispatcher.*path column.*local sources.*defaults/isu);
  assert.match(skill, /unknown.*block affected work/isu);
  assert.match(contract, /same assignment.*allowed tools.*unknown/isu);
});

test('planning, briefs and precommit checks use the knowledge application contract', () => {
  for (const file of ['knowledge/SKILL.md', 'planning-agent/references/plan-file.md',
    'orchestration/references/briefs.md', 'issue-implement/steps/phases-1-4-implement.md']) {
    assert.match(read(`skills/${file}`), /references\/application\.md/u, file);
  }
  const contract = read('skills/knowledge/references/application.md');
  for (const field of ['loaded_docs', 'knowledge_application', 'docs_impact', 'aidrian-knowledge coverage']) {
    assert.ok(contract.includes(field), field);
  }
});
