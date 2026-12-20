// Opt-in macOS transport check. The local provider chooses all calls and supplies fixture text.
import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

function prepare({ dir, file, run, env }) {
  const repo = path.join(path.dirname(dir), 'source');
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [install(repo, env)];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const snippet = run('node', path.join(repo, 'plugins/aidrian/opencode/agent-export.mjs'), ...roles);
  const { agents } = JSON.parse(snippet);
  assert.deepEqual(Object.keys(agents), roles);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), snippet);
  mkdirSync(file('bundle'));
  writeFileSync(file('bundle/card.html'), source);
  run('git', 'switch', '-qc', 'feat/design-card');
  const ids = [];
  let answer;
  const loaded = new Set();
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const child = roles.findIndex(role => messages.some(m =>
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
      if (!results.length) {
        const catalog = tools.find(t => t.function.name === 'subagent').function.description;
        for (const role of roles) assert.ok(catalog.includes(role));
        return ['skill', { id: 'design-import' }];
      }
      const roots = globSync(file('cache/opencode/npm/git-*/*/node_modules/aidrian/skills/design-import'));
      assert.equal(roots.length, 1);
      const base = roots[0];
      assert.ok(results[0].includes(`Base directory for this skill: ${base}`));
      assert.ok(results[0].includes(read(`${base}/SKILL.md`).split('\n---\n')[1].trim()));
      for (const [i, ref] of ['explorer-outcomes', 'plan-requirements', 'final-report'].entries()) {
        const target = `${base}/references/${ref}.md`;
        if (results.length === i + 1) return ['read', { path: target }];
        assert.ok(results[i + 1].includes(read(target).split('\n')[0]));
        loaded.add(ref);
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
    leafSteps: () => loaded.size,
    verifyOutput: stdout => assert.ok(stdout.includes(report)),
    verify() {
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

await runSkillProof(prepare, { separateCheckout: true });
