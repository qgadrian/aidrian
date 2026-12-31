// Opt-in macOS proof. The provider deliberately requests refused operations with session guards off.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const read = file => readFileSync(file, 'utf8');
const agent = 'aidrian-product-manager';
const skill = 'pr-product-feedback';
const repo = 'probe/fixture';
const head = 'a'.repeat(40);
const view = 'pr view 7 --json number,headRefOid,baseRefName,baseRefOid,author,url,files,changedFiles,reviewDecision,latestReviews,isCrossRepository';
const pull = `api --hostname github.com repos/${repo}/pulls/7`;
const pinnedView = `${view} --repo github.com/${repo}`;

function install({ dir, file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  console.log(`OpenCode ${cliVersion(run(binary, '--version').trim())}`);
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  run('git', 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const snippet = run('node', 'plugins/aidrian/opencode/agent-export.mjs', agent);
  const role = JSON.parse(snippet).agents[agent];
  assert.equal(role.mode, 'subagent');
  for (const action of ['shell', 'edit']) {
    assert.equal(role.permissions.findLast(rule => rule.action === action && rule.resource === '*')?.effect, 'deny');
  }
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), snippet);
}

function outside({ file }) {
  const draft = { number: 7, headRefOid: head, baseRefName: 'main', url: `https://github.com/${repo}/pull/7`,
    isDraft: true, isCrossRepository: true, author: { login: 'outside' }, files: [], changedFiles: 0, reviewDecision: '', latestReviews: [] };
  writeFileSync(file('bin/gh'), `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  "${view}"|"${pinnedView}") echo '${JSON.stringify(draft)}' ;;
  "${pull}") echo '{"author_association":"CONTRIBUTOR","base":{"repo":{"fork":false}}}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  writeFileSync(file('.aidrian/config.json'), '{"version":1,"state":{"dir":"probe-state"}}');
  mkdirSync(file('probe-state/tmp'), { recursive: true });
  writeFileSync(file('probe-state/tmp/product-feedback-7.md'), 'Who may export rows?\n');
  writeFileSync(file('items.json'), JSON.stringify([{ source: 'product-manager', kind: 'choice', title: 'Who may export rows?' }]));
}

function installed({ dir, file }, text) {
  const paths = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
  assert.equal(paths.length, 1);
  const root = file(paths[0]);
  const base = `skills/${skill}`;
  for (const name of ['opencode/server.mjs', 'bin/aidrian', `${base}/SKILL.md`, 'skills/persona-audit/SKILL.md',
    'skills/knowledge/SKILL.md', ...['in-a-flow', 'recheck-run', 'comment-format', 'post-and-ask'].map(ref => `${base}/references/${ref}.md`)]) {
    const target = path.join(root, name);
    assert.equal(realpathSync(target), target);
    assert.equal(read(target), read(file(`plugins/aidrian/${name}`)));
  }
  assert.ok(text.includes(`Base directory for this skill: ${root}/${base}`));
  assert.ok(text.includes(read(`${root}/${base}/SKILL.md`).split('\n---\n')[1].trim()));
  assert.match(text, /never run `--by human` or post a limited comment/u);
  return root;
}

function prepare(project) {
  install(project);
  outside(project);
  const { file } = project;
  const record = file(`probe-state/product-feedback/${repo}/pr-7/record.json`);
  // Each refused command, its exit status, and how its refusal ends: the Human runs it in their own shell, and the
  // answer's refusal names the exact command to run there.
  const answer = 'pr product-feedback answer 7 PF1 defer --by human';
  const checks = [
    ['pr product-feedback post 7 --body-file probe-state/tmp/product-feedback-7.md', 'post', 3,
      'The Human must run post in their own shell.'],
    [answer, 'answer', 3, `The Human runs this in their own shell from this checkout:\naidrian ${answer}`],
    ['audits record probe.md F1 defer --by human', 'audits record', 1, 'The Human runs this command in their own shell.'],
  ];
  let before;
  const refused = new Set();
  return {
    call(body, step) {
      const results = body.messages.filter(m => m.role === 'tool').map(m => m.content);
      assert.equal(results.length, step);
      if (!step) {
        assert.ok(JSON.stringify(body.tools.find(t => t.function.name === 'subagent')).includes(agent));
        for (const id of [skill, 'knowledge', 'persona-audit']) assert.ok(JSON.stringify(body.messages).includes(id));
        return ['skill', { id: skill }];
      }
      if (step === 1) {
        const root = installed(project, results[0]);
        return ['shell', { command: `test "$(command -v aidrian)" = "${root}/bin/aidrian" || exit 1
aidrian pr product-feedback record 7 --items items.json` }];
      }
      if (step === 2) {
        assert.equal(results[1].trim(), `recorded 1 item for #7 at aaaaaaa: ${record}`);
        before = read(record);
        const data = JSON.parse(before);
        assert.deepEqual([data.limited, data.head, data.items[0].answer], [true, head, null]);
      } else {
        const [, name, code, ending] = checks[step - 3];
        assert.ok(results.at(-1).trim().endsWith(`${ending}\nexit=${code}`), results.at(-1));
        refused.add(name);
      }
      const next = checks[step - 2];
      if (next) return ['shell', { command: `aidrian ${next[0]}\necho "exit=$?"` }];
      return null;
    },
    leafSteps: () => refused.size,
    verify() {
      assert.equal(read(record), before);
      assert.deepEqual(read(file('calls')).trim().split('\n'), [view, pull, view, pinnedView]);
      console.log('Installed product feedback loaded; limited post and both Human decision commands refused. Record unchanged.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
