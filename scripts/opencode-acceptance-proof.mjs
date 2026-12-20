// Opt-in macOS transport proof. The loopback provider scripts the verdict and report.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

const agent = 'aidrian-explorer';
const description = 'Verify CSV export';
const request = 'issue-verify-ac #7 --against worktree --writeback never';
const criterion = 'format.mjs exports csv.';
const source = 'export const csv = true;';
const issue = { number: 7, title: 'CSV export', state: 'OPEN', url: 'https://example.invalid/issues/7',
  body: `## Acceptance criteria\n- [ ] AC1: ${criterion}`, labels: [], assignees: [], comments: [],
  updatedAt: '2026-01-01T00:00:00Z', stateReason: null, milestone: null, parent: null,
  subIssues: [], blockedBy: [], closedByPullRequestsReferences: [] };
const query = 'issue view 7 --json number,title,body,state,stateReason,labels,assignees,milestone,comments,url,updatedAt,parent,subIssues,blockedBy,closedByPullRequestsReferences';
const evidence = JSON.stringify({ status: 'done', role: agent, decision: criterion, evidence: ['format.mjs:1'],
  loaded_docs: ['knowledge'], deferred_refs: [], blockers: [], risks: [], next_owner: null, artifacts: [],
  criteria: [{ ac_id: 'AC1', verdict: 'met', evidence_anchor: 'format.mjs:1', notes: source }] });
const read = file => readFileSync(file, 'utf8');

export function completed(messages, id) {
  const index = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === id);
  const session = messages[index]?.content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(session, 'Missing explorer dispatch receipt');
  const result = `<background-result kind="subagent" sessionID="${session}" state="completed" description="${description}">
${evidence}
</background-result>`;
  return messages.slice(index + 1).some(m => m.role === 'user' && m.content === result);
}

function checkAnchor(result) {
  assert.deepEqual(result.split('\n').filter(line => /^\d+: /u.test(line)), [`1: ${source}`]);
}

export function verifyReadOnly(log, child, parent) {
  assert.equal(log, `${query}\n`);
  checkAnchor(child);
  checkAnchor(parent);
}

function install({ dir, file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  // Register the candidate only in the disposable Git source until the package ships it.
  const server = file('plugins/aidrian/opencode/server.mjs');
  const registration = "  'issue-verify-ac': new URL('../skills/issue-verify-ac/SKILL.md', import.meta.url),";
  if (!read(server).includes(registration)) {
    writeFileSync(server, read(server).replace('const skills = {', `const skills = {\n${registration}`));
  }
  writeFileSync(file('format.mjs'), 'export const text = true;\n');
  run('git', 'add', '-f', 'plugins/aidrian', 'format.mjs');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  writeFileSync(file('format.mjs'), `${source}\n`);
  writeFileSync(file('request.txt'), request);
  writeFileSync(file('bin/gh'), `#!/bin/sh
echo "$*" >> "$HOME/calls"
test "$*" = '${query}' || exit 1
printf '%s\\n' '${JSON.stringify(issue)}'
`, { mode: 0o700 });
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const snippet = agentSnippet([agent]);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  return snippet.agents[agent].system.trim();
}

function prepare(project) {
  const { dir, file, run } = project;
  const system = install(project);
  const sha = run('git', 'rev-parse', 'HEAD').trim();
  const report = `#7 CSV export ${issue.url} OPEN; no labels or assignee; worktree ${sha}; line 2, one criterion
| AC1 | met | format.mjs:1 | ${agent} | no |
Would tick AC1; unchanged, unchecked; writeback: never
Static check assigned to ${agent}. Scripted evidence only.`;
  const prompt = `Verify these acceptance criteria of #7 as ${agent}. Follow the knowledge skill first. Change no file.
Code: the working tree at ${dir}. Read each file there, from disk.
AC1: ${criterion}
Files the issue names: format.mjs
Return the knowledge machine handoff with criteria: ac_id, verdict, evidence_anchor in the working tree, notes.`;
  const disk = ['read', { path: file('format.mjs') }];
  const knowledge = ['skill', { id: 'knowledge' }];
  let dispatch, child, parent, answer;
  function call({ messages, tools }, step) {
    answer = 'Waiting for evidence.';
    const results = messages.filter(m => m.role === 'tool').map(m => m.content);
    if (messages.some(m => m.role === 'system' && m.content.includes(system))) {
      assert.ok(dispatch && messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
      if (!results.length) return knowledge;
      assert.match(results[0], /# Project knowledge/u);
      if (results.length === 1) return disk;
      child = results[1];
      checkAnchor(child);
      answer = evidence;
      return;
    }
    if (!dispatch) {
      assert.ok(tools.find(t => t.function.name === 'subagent').function.description.includes(agent));
      const next = resolve(results, project, sha);
      if (next) return next;
      dispatch = `call_${step + 1}`;
      return ['subagent', { agent, description, prompt }];
    }
    if (!completed(messages, dispatch)) return;
    assert.ok(child);
    const index = messages.filter(m => m.role === 'tool').findIndex(m => m.tool_call_id === dispatch);
    if (results.length === index + 1) return ['shell', { command: 'test -f format.mjs && echo present' }];
    assert.equal(results[index + 1].trim(), 'present');
    if (results.length === index + 2) return disk;
    parent = results[index + 2];
    verifyReadOnly(read(file('calls')), child, parent);
    answer = report;
  }
  return {
    call, reply: () => answer, leafSteps: () => [dispatch, child, parent].filter(Boolean).length,
    verifyOutput: stdout => assert.ok(stdout.includes(report), 'Missing report'),
    verify() {
      verifyReadOnly(read(file('calls')), child, parent);
      assert.equal(run('git', 'rev-parse', 'HEAD').trim(), sha);
      assert.equal(run('git', 'diff', 'HEAD', '--name-only'), 'format.mjs\n');
      assert.equal(read(file('format.mjs')), `${source}\n`);
      console.log(report);
    },
  };
}

function resolve(results, { file, dir }, sha) {
  if (!results.length) return ['read', { path: file('request.txt') }];
  assert.ok(results[0].includes(request));
  const roots = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
  assert.equal(roots.length, 1);
  const reference = name => ['read', { path: file(`${roots[0]}/skills/${name}`) }];
  const steps = [
    [['skill', { id: 'knowledge' }], '# Project knowledge'],
    [['skill', { id: 'issue-verify-ac' }], '# issue-verify-ac'],
    [reference('knowledge/references/tracker.md'), query.replace('7', '<n>')],
    [reference('issue-implement/steps/phase-0-resolve.md'), '## 3. Fetch'],
    [['shell', { command: `gh ${query}` }], JSON.stringify(issue)],
    [['shell', { command: 'git rev-parse HEAD' }], sha],
    [reference('issue-verify-ac/steps/verify.md'), 'uncommitted changes are what this mode verifies'],
  ];
  for (const [i, [tool, expected]] of steps.entries()) {
    if (results.length === i + 1) return tool;
    assert.ok(results[i + 1].includes(expected), `Failed resolution step ${i + 1}`);
  }
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
