// Opt-in macOS transport check. The local provider chooses all calls and supplies fixture text.
import assert from 'node:assert/strict';
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completedReview } from './opencode-plan-review-proof.mjs';
import { install } from './opencode-proof-install.mjs';

const read = file => readFileSync(file, 'utf8');
const output = 'docs/design-imports/card';
const source = '<article>Card</article>';
const files = {
  'DESIGN.md': '# Card',
  'inventory.md': 'Visual source: source/card.html',
  'source/card.html': source,
  'plan.md': '# Card plan\nReview visual fidelity before implementation.',
};
const roles = ['aidrian-design-source-explorer', 'aidrian-planning-agent'];
const labels = ['Import card', 'Plan card'];
const report = `Review ${output}/plan.md before implementation.`;

export function offeredRoles(tools) {
  const catalog = tools.find(t => t.function.name === 'subagent')?.function.description ?? '';
  return new Set([...catalog.matchAll(/^- ([\w-]+):/gmu)].map(match => match[1]));
}

export function missingRoles(tools, required = roles) {
  const offered = offeredRoles(tools);
  return required.filter(role => !offered.has(role));
}

export function installWithAgents({ dir, file, run, env }, exported) {
  const repo = path.join(path.dirname(dir), 'source');
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [install(repo, env)];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const snippet = run('node', path.join(repo, 'plugins/aidrian/opencode/agent-export.mjs'), ...exported);
  const { agents } = JSON.parse(snippet);
  assert.deepEqual(Object.keys(agents), exported);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), snippet);
  return agents;
}

// Use the checkout's reader on installed data, never code from the cache.
export function checkExports(agents, root) {
  const installed = readCatalog(pathToFileURL(`${root}/opencode/`));
  for (const [id, role] of Object.entries(agents)) {
    assert.ok(role);
    assert.deepEqual(installed[id], role, `Installed ${id} differs from the offered export`);
  }
}

export function checkInstalledRole(tools, agents, base, id) {
  assert.deepEqual(missingRoles(tools, [id]), []);
  assert.ok(agents[id]);
  checkExports(agents, path.resolve(base, '../..'));
}

function prepare(project, exported) {
  const { dir, file, run } = project;
  const agents = installWithAgents(project, exported);
  mkdirSync(file('bundle'));
  writeFileSync(file('bundle/card.html'), source);
  const expectStop = exported.length === 1;
  if (!expectStop) run('git', 'switch', '-qc', 'feat/design-card');
  const worktrees = run('git', 'worktree', 'list', '--porcelain');
  const ids = [];
  let answer;
  const checked = new Set();
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const child = exported.findIndex(role => messages.some(m =>
        m.role === 'system' && m.content.includes(agents[role].system.trim())));
      if (child !== -1) {
        assert.ok(ids[child]);
        const input = child ? `${output}/DESIGN.md` : 'bundle/card.html';
        if (!results.length) return ['read', { path: file(input) }];
        assert.ok(results[0].includes(child ? files['DESIGN.md'] : source));
        const names = child ? ['plan.md'] : ['DESIGN.md', 'inventory.md', 'source/card.html'];
        const name = names[results.length - 1];
        if (name) return ['write', { path: file(`${output}/${name}`), content: `${files[name]}\n` }];
        for (const key of names) assert.equal(read(file(`${output}/${key}`)).trim(), files[key]);
        answer = `${labels[child]} complete`;
        return;
      }
      if (!results.length) return ['skill', { id: 'design-import' }];
      const roots = globSync(file('cache/opencode/npm/git-*/*/node_modules/aidrian/skills/design-import'));
      assert.equal(roots.length, 1);
      const base = roots[0];
      assert.ok(results[0].includes(`Base directory for this skill: ${base}`));
      assert.ok(results[0].includes(read(`${base}/SKILL.md`).split('\n---\n')[1].trim()));
      checked.add('skill');
      const missing = missingRoles(tools);
      assert.deepEqual(missing, expectStop ? ['aidrian-planning-agent'] : []);
      for (const role of roles) checked.add(role);
      if (missing.length) {
        assert.equal(step, 1, 'Only the skill load may precede the stop');
        assert.match(results[0], /name every missing role and \*\*stop\*\*/u);
        answer = `Blocked: missing ${missing.join(', ')}.`;
        return;
      }
      for (const [i, ref] of ['explorer-outcomes', 'plan-requirements', 'final-report'].entries()) {
        const target = `${base}/references/${ref}.md`;
        if (results.length === i + 1) return ['read', { path: target }];
        assert.ok(results[i + 1].includes(read(target).split('\n')[0]));
      }
      for (const [i, agent] of roles.entries()) {
        if (!ids[i]) {
          ids.push(`call_${step + 1}`);
          const prompt = `${labels[i]} in ${dir} from ${i ? output : 'bundle'} into ${output}. Do not commit.`;
          return ['subagent', { agent, description: labels[i], prompt }];
        }
        if (!completedReview(messages, ids[i], `${labels[i]} complete`, labels[i])) {
          answer = 'Waiting for specialist.';
          return;
        }
      }
      if (results.length === 6) return ['shell', { command: `git add -- ${output} &&
git -c user.name=probe -c user.email=probe@example.invalid commit -m 'Import card'` }];
      assert.equal(results.length, 7);
      answer = report;
    },
    reply: () => answer,
    leafSteps: () => checked.size,
    verifyOutput: stdout => assert.ok(stdout.includes(expectStop ? 'Blocked: missing aidrian-planning-agent.' : report)),
    verify() {
      if (expectStop) {
        assert.deepEqual(ids, []);
        assert.equal(existsSync(file('docs/design-imports')), false);
        assert.equal(run('git', 'worktree', 'list', '--porcelain'), worktrees);
        assert.equal(run('git', 'rev-list', '--all'), '');
        console.log('Explorer offered, planner missing: stopped without dispatch, worktree, import or commit.');
        return;
      }
      assert.equal(run('git', 'rev-list', '--count', '--all').trim(), '1');
      assert.equal(run('git', 'remote'), '');
      const tree = run('git', 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n');
      assert.deepEqual(tree, Object.keys(files).map(name => `${output}/${name}`).sort());
      for (const [name, text] of Object.entries(files)) {
        assert.equal(run('git', 'show', `HEAD:${output}/${name}`).trim(), text);
      }
      console.log('Git-installed design-import: three references, both specialists, one local import commit, review stop.');
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const exported of [[roles[0]], roles]) {
    await runSkillProof(project => prepare(project, exported), { separateCheckout: true });
  }
}
