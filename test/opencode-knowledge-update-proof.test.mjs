import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { checkExplorer } from '../scripts/opencode-knowledge-update-proof.mjs';
import { fixtureVerifier } from '../scripts/opencode-proof-checkout.mjs';

test('knowledge proposal rejects unrelated documentation and changes to existing untracked files', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'knowledge-proposal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' });
  run('git', 'init', '-q');
  for (const dir of ['bin', 'config/opencode', '.aidrian', 'docs']) mkdirSync(file(dir), { recursive: true });
  symlinkSync(process.execPath, file('bin/node'));
  const files = ['config/opencode/opencode.json', 'opencode.json', '.aidrian/config.json', 'docs/client.md'];
  for (const name of files) writeFileSync(file(name), '{}');
  const verify = fixtureVerifier({ file, run });
  verify();
  writeFileSync(file('README.md'), '# Unrelated change');
  assert.throws(verify, /Project status changed/u);
  rmSync(file('README.md'));
  for (const name of files) {
    writeFileSync(file(name), '{}\n');
    assert.throws(verify, error => error.message === `Fixture changed: ${name}`);
    writeFileSync(file(name), '{}');
  }
  verify();
});

test('knowledge update rejects a listed explorer when the installed role differs', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'knowledge-update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, 'skills/knowledge-update');
  const catalog = path.join(root, 'opencode');
  mkdirSync(base, { recursive: true });
  mkdirSync(path.join(catalog, 'agents'), { recursive: true });
  const id = 'aidrian-explorer';
  const tools = [{ function: { name: 'subagent', description: `- ${id}: Explore` } }];
  const { agents } = agentSnippet([id]);
  const { system, ...fields } = agents[id];
  const metadata = path.join(catalog, 'agents.generated.json');
  const markdown = path.join(catalog, `agents/${id}.md`);
  writeFileSync(metadata, JSON.stringify({ [id]: fields }));
  writeFileSync(markdown, `---\nname: ${id}\n---\n${system}`);
  checkExplorer(tools, agents, base);
  writeFileSync(metadata, JSON.stringify({ [id]: { ...fields, permissions: [] } }));
  assert.throws(() => checkExplorer(tools, agents, base), /Installed aidrian-explorer differs/u);
  writeFileSync(metadata, JSON.stringify({ [id]: fields }));
  writeFileSync(markdown, `---\nname: ${id}\n---\nDifferent instructions`);
  assert.throws(() => checkExplorer(tools, agents, base), /Installed aidrian-explorer differs/u);
});
