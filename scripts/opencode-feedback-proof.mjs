// Opt-in macOS transport proof. The provider scripts the stop in both cases.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const read = file => readFileSync(file, 'utf8');
const repo = 'probe/fixture';
const view = ['pr', 'view', '7', '--json', 'number,headRefOid,baseRefName,baseRefOid,author,url,files,changedFiles,reviewDecision,latestReviews'];
const api = ['api', '--hostname', 'github.com'];
const contents = name => [...api, `repos/${repo}/contents/${name}?ref=refs%2Fheads%2Fmain`];
export const reads = [view, [...api, `repos/${repo}`], contents('.aidrian.json'), contents('.aidrian/config.json')];

function install({ dir, file, run }, auto) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  const config = JSON.stringify({ version: 1, state: { dir: 'probe-state' }, review: { productFeedback: { auto, files: ['ui/**'] } } });
  writeFileSync(file('.aidrian/config.json'), config);
  run('git', 'add', '-f', 'plugins/aidrian', '.aidrian/config.json');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  run('git', 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
  const settings = JSON.parse(read(file('opencode.json')));
  settings.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(settings));
  const draft = JSON.stringify({ number: 7, isDraft: true, headRefOid: 'a'.repeat(40), baseRefName: 'main',
    author: { login: 'probe' }, url: `https://github.com/${repo}/pull/7`, files: [{ path: 'ui/page.js', changeType: 'MODIFIED' }],
    changedFiles: 1, reviewDecision: '', latestReviews: [] });
  writeFileSync(file('draft'), draft);
  writeFileSync(file('calls'), '');
  writeFileSync(file('bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = JSON.stringify(process.argv.slice(2));
fs.appendFileSync('calls', args + '\\n');
switch (${JSON.stringify(reads.map(row => JSON.stringify(row)))}.indexOf(args)) {
  case 0: console.log(fs.readFileSync('draft', 'utf8')); break;
  case 1: console.log('{"default_branch":"main"}'); break;
  case 2: console.error('gh: Not Found (HTTP 404)'); process.exit(1);
  case 3: console.log('{"type":"file","encoding":"base64","content":"${Buffer.from(config).toString('base64')}"}'); break;
  default: process.exit(1);
}
`, { mode: 0o700 });
  return draft;
}

export function verifyFeedback(auto, output, calls, before, after) {
  assert.deepEqual(calls, reads);
  assert.equal(after, before);
  const draft = JSON.parse(before);
  assert.deepEqual([draft.number, draft.isDraft], [7, true]);
  const [json, exit, ...extra] = output.trim().split('\n');
  assert.deepEqual(extra, []);
  const result = JSON.parse(json);
  assert.equal(result.pr, 7);
  assert.deepEqual([result.repo, result.head], [repo, draft.headRefOid]);
  const expected = auto ? ['owed', 'not_run', 'exit=2'] : ['clear', 'off', 'exit=0'];
  assert.deepEqual([result.state, result.reason, exit], expected);
}

function prepare(project, auto) {
  const { dir, file } = project;
  const draft = install(project, auto);
  let output;
  return {
    call({ messages }, step) {
      const results = messages.filter(row => row.role === 'tool');
      assert.deepEqual(results.map(row => row.tool_call_id), ['call_1', 'call_2'].slice(0, step));
      if (!step) return ['skill', { id: 'pr-review-loop' }];
      if (step === 1) {
        const paths = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
        assert.equal(paths.length, 1);
        const root = file(paths[0]);
        const skill = 'skills/pr-review-loop';
        for (const name of ['opencode/server.mjs', 'bin/aidrian', `${skill}/SKILL.md`]) {
          const installed = path.join(root, name);
          assert.equal(realpathSync(installed), installed);
          assert.equal(read(installed), read(file(`plugins/aidrian/${name}`)));
        }
        const text = results[0].content;
        assert.ok(text.includes(`Base directory for this skill: ${root}/${skill}`));
        assert.ok(text.includes(read(`${root}/${skill}/SKILL.md`).split('\n---\n')[1].trim()));
        assert.match(text, /aidrian pr product-feedback status <n>.*feedback owed: leave it a draft/su);
        return ['shell', { command: `test "$(command -v aidrian)" = "${root}/bin/aidrian" || exit 1
aidrian pr product-feedback status 7 --json
echo "exit=$?"` }];
      }
      assert.equal(step, 2);
      output = results[1].content;
      return null;
    },
    verify() {
      const calls = read(file('calls')).split('\n').filter(Boolean).map(JSON.parse);
      verifyFeedback(auto, output, calls, draft, read(file('draft')));
      console.log(`OpenCode scripted stop: ${output.trim()}; draft unchanged.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const auto of [true, false]) await runSkillProof(project => prepare(project, auto), { separateCheckout: true });
}
