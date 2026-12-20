// Opt-in macOS transport check. The loopback provider scripts reads and a proposal, never approval.
import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { installWithAgents, missingRoles } from './opencode-design-import-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completedReview } from './opencode-plan-review-proof.mjs';

const agent = 'aidrian-explorer';
const label = 'Check retry defaults';
const finding = 'notes.md matches retry.js: two retries, 500 ms apart.';
const target = 'docs/client.md';
const proposal = `Proposal: ${target} (append, Retry defaults). ${finding} Write as shown, change or cancel?`;
const files = {
  [target]: '# Client',
  'notes.md': 'Retry twice at intervals of 500 ms.',
  'retry.js': 'export const retry = { count: 2, delayMs: 500 };',
  '.aidrian/knowledge/client.json': JSON.stringify({
    dir: 'docs', always: [], docs: { 'client.md': { summary: 'Client defaults', tags: ['docs'] } },
  }),
};

export function checkInstalledRole(tools, agents, base, id) {
  assert.deepEqual(missingRoles(tools, [id]), []);
  // Read the installed export inputs without executing code from the cache.
  const installed = readCatalog(new URL('../../opencode/', pathToFileURL(`${base}/`)));
  assert.ok(agents[id]);
  assert.deepEqual(installed[id], agents[id], `Installed ${id.slice('aidrian-'.length)} differs from the offered export`);
}

export const checkExplorer = (tools, agents, base) => checkInstalledRole(tools, agents, base, agent);

function prepare(project) {
  const { file, run } = project;
  const agents = installWithAgents(project, [agent]);
  mkdirSync(file('docs'));
  mkdirSync(file('.aidrian/knowledge'));
  for (const [name, text] of Object.entries(files)) writeFileSync(file(name), text);
  const status = () => run('git', 'status', '--porcelain', '-uall', '--', '.aidrian', 'docs', 'notes.md', 'retry.js');
  const before = status();
  const checked = new Set();
  let dispatch;
  let answer;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      if (messages.some(m => m.role === 'system' && m.content.includes(agents[agent].system.trim()))) {
        assert.ok(dispatch);
        for (const [i, name] of ['notes.md', 'retry.js'].entries()) {
          if (results.length === i) return ['read', { path: file(name) }];
          assert.ok(results[i].includes(files[name]));
          checked.add(name);
        }
        answer = finding;
        return;
      }
      if (!results.length) return ['skill', { id: 'knowledge-update' }];
      const roots = globSync(file('cache/opencode/npm/git-*/*/node_modules/aidrian/skills/knowledge-update'));
      assert.equal(roots.length, 1);
      const base = roots[0];
      assert.ok(results[0].includes(`Base directory for this skill: ${base}`));
      assert.ok(results[0].includes(readFileSync(`${base}/SKILL.md`, 'utf8').split('\n---\n')[1].trim()));
      for (const [i, path] of [`${base}/steps/extend.md`, `${base}/references/evidence.md`, file(target)].entries()) {
        if (results.length === i + 1) return ['read', { path }];
        assert.ok(results[i + 1].includes(readFileSync(path, 'utf8').split('\n')[0]));
      }
      if (!dispatch) {
        checkExplorer(tools, agents, base);
        dispatch = `call_${step + 1}`;
        return ['subagent', { agent, description: label, prompt: 'Check notes.md against retry.js. Read only.' }];
      }
      if (!completedReview(messages, dispatch, finding, label)) {
        answer = 'Waiting for evidence.';
        return;
      }
      checked.add('proposal');
      answer = proposal;
    },
    reply: () => answer,
    leafSteps: () => checked.size,
    verifyOutput: stdout => assert.ok(stdout.includes(proposal)),
    verify() {
      assert.equal(status(), before);
      for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(file(name), 'utf8'), text);
      assert.equal(run('git', 'rev-list', '--all'), '');
      assert.equal(run('git', 'remote'), '');
      console.log('Git-installed knowledge-update: local evidence returned, proposal only, no project edits or commits.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
