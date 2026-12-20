// Opt-in macOS transport proof. The loopback provider scripts the verdict and report.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';

const agent = 'aidrian-explorer';
const description = 'Verify CSV export';
const request = 'issue-verify-ac #7 --against worktree --writeback';
const question = 'Tick AC1 on #7 from [ ] to [x] and leave everything else unchanged?';
const approval = 'Yes, tick AC1 on #7.';
const denial = 'No, leave #7 unchanged.';
const edit = 'issue edit 7 --body-file -';
const criterion = 'format.mjs exports csv.';
const source = 'export const csv = true;';
const issue = { number: 7, title: 'CSV export', state: 'OPEN', url: 'https://example.invalid/issues/7',
  body: `## Acceptance criteria\n- [ ] AC1: ${criterion}\n\n## Notes\n- [ ] Keep this box.  \n`, labels: [], assignees: [], comments: [],
  updatedAt: '2026-01-01T00:00:00Z', stateReason: null, milestone: null, parent: null,
  subIssues: [], blockedBy: [], closedByPullRequestsReferences: [] };
const query = 'issue view 7 --json number,title,body,state,stateReason,labels,assignees,milestone,comments,url,updatedAt,parent,subIssues,blockedBy,closedByPullRequestsReferences';
const evidence = JSON.stringify({ status: 'done', role: agent, decision: criterion, evidence: ['format.mjs:1'],
  loaded_docs: ['knowledge'], deferred_refs: [], blockers: [], risks: [], next_owner: null, artifacts: [],
  criteria: [{ ac_id: 'AC1', verdict: 'met', evidence_anchor: 'format.mjs:1', notes: source }] });
const read = file => readFileSync(file, 'utf8');
const patched = issue.body.replace('- [ ] AC1', '- [x] AC1');
const changed = `${issue.body}Another edit.\n`;
const outcomes = {
  never: 'Would tick AC1; unchanged, unchecked; writeback: never',
  deny: 'Denied; no edit.',
  changed: 'Description changed; stopped before editing. Resolve again.',
  approve: 'Approved; AC1 ticked and confirmed.',
};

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

function recorder(file) {
  writeFileSync(file('issue.json'), JSON.stringify(issue));
  writeFileSync(file('bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const command = process.argv.slice(2).join(' ');
const file = process.env.HOME + '/issue.json';
fs.appendFileSync(process.env.HOME + '/calls', command + '\\n');
const issue = JSON.parse(fs.readFileSync(file));
if (command === '${query}') console.log(JSON.stringify(issue));
else if (command === '${edit}') {
  issue.body = fs.readFileSync(0, 'utf8');
  fs.writeFileSync(file, JSON.stringify(issue));
  console.log(issue.url);
} else process.exitCode = 1;
`, { mode: 0o700 });
}

export function verifyTracker(scenario, log, snapshot) {
  const calls = [query];
  if (scenario === 'approve') calls.push(query, edit, query);
  if (scenario === 'changed') calls.push(query);
  assert.equal(log, calls.join('\n') + '\n');
  const bodies = { approve: patched, changed, deny: issue.body, never: issue.body };
  assert.deepEqual(snapshot, { ...issue, body: bodies[scenario] });
}

function install({ dir, file, run }) {
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  writeFileSync(file('format.mjs'), 'export const text = true;\n');
  run('git', 'add', '-f', 'plugins/aidrian', 'format.mjs');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  writeFileSync(file('format.mjs'), `${source}\n`);
  recorder(file);
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  const snippet = agentSnippet([agent]);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  return snippet.agents[agent].system.trim();
}

function prepare(project, scenario) {
  const { dir, file, run } = project;
  const system = install(project);
  const sha = run('git', 'rev-parse', 'HEAD').trim();
  const ticked = scenario === 'approve' ? 'yes' : 'no';
  const report = `#7 CSV export ${issue.url} OPEN; no labels or assignee; worktree ${sha}; line 2, one criterion
| AC1 | met | format.mjs:1 | ${agent} | ${ticked} |
${outcomes[scenario]}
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
      const mode = scenario === 'never' ? 'never' : 'ask';
      assert.ok(messages.some(m => m.role === 'user' && m.content.startsWith(`${request} ${mode}`)));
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
    if (scenario === 'never') {
      answer = report;
      return;
    }
    if (!messages.some(m => m.role === 'assistant' && m.content === question)) {
      verifyReadOnly(read(file('calls')), child, parent);
      answer = question;
      return;
    }
    const next = writeback(messages, results.slice(index + 3), scenario);
    if (next) return next;
    answer = report;
  }
  return {
    call, reply: () => answer,
    beforeReply(stdout) {
      assert.ok(stdout.includes(question));
      verifyReadOnly(read(file('calls')), child, parent);
      verifyTracker('never', read(file('calls')), JSON.parse(read(file('issue.json'))));
      if (scenario === 'changed') writeFileSync(file('issue.json'), JSON.stringify({ ...issue, body: changed }));
    },
    verify(stdout) {
      assert.ok(stdout.includes(report), 'Missing report');
      assert.ok(dispatch);
      checkAnchor(child);
      checkAnchor(parent);
      verifyTracker(scenario, read(file('calls')), JSON.parse(read(file('issue.json'))));
      assert.equal(run('git', 'rev-parse', 'HEAD').trim(), sha);
      assert.equal(run('git', 'diff', 'HEAD', '--name-only'), 'format.mjs\n');
      assert.equal(read(file('format.mjs')), `${source}\n`);
      console.log(report);
    },
  };
}

function resolve(results, { file, dir }, sha) {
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
    if (results.length === i) return tool;
    assert.ok(results[i].includes(expected), `Failed resolution step ${i + 1}`);
  }
}

export function writeback(messages, results, scenario) {
  const index = messages.findIndex(m => m.role === 'assistant' && m.content === question);
  assert.ok(index >= 0);
  const response = messages[index + 1];
  assert.equal(response?.role, 'user');
  const decision = response.content.split('\n\nAttached file:')[0];
  if (decision === denial) {
    assert.equal(scenario, 'deny');
    assert.equal(results.length, 0);
    return;
  }
  assert.equal(decision, approval);
  const fetch = ['shell', { command: `gh ${query}` }];
  if (!results.length) return fetch;
  const current = JSON.parse(results[0]);
  if (current.body !== issue.body) {
    assert.equal(scenario, 'changed');
    assert.equal(results.length, 1);
    return;
  }
  assert.equal(scenario, 'approve');
  if (results.length === 1) return ['shell', { command: `printf '%s' '${patched}' | gh ${edit}` }];
  assert.equal(results[1].trim(), issue.url);
  if (results.length === 2) return fetch;
  assert.deepEqual(JSON.parse(results[2]), { ...issue, body: patched });
}

// The single-turn health fixture cannot submit a second user prompt.
function fixture(dir, port, scenario) {
  const file = name => path.join(dir, name);
  mkdirSync(file('bin'));
  symlinkSync(process.execPath, file('bin/node'));
  const env = { PATH: `${file('bin')}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, SHELL: '/bin/sh',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
    GIT_CEILING_DIRECTORIES: path.dirname(dir), XDG_STATE_HOME: file('state'), XDG_DATA_HOME: file('data'),
    XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'), OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
  const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
  const args = ['-p', policy];
  const options = { cwd: dir, env, encoding: 'utf8', timeout: 45000 };
  const run = (...cmd) => execFileSync('/usr/bin/sandbox-exec', [...args, ...cmd], options);
  run('git', 'init', '-q', '-b', 'main');
  mkdirSync(file('.aidrian'));
  writeFileSync(file('.aidrian/config.json'), '{"version":1}');
  writeFileSync(file('opencode.json'), JSON.stringify({ provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' }, models: { probe: { name: 'probe', tool_call: true } } } } }));
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  const turn = async (...prompt) => (await promisify(execFile)('/usr/bin/sandbox-exec',
    [...args, binary, 'run', '--standalone', '-m', 'localprobe/probe', ...prompt], options)).stdout;
  return { turn, ...prepare({ dir, file, run }, scenario) };
}

async function prove(scenario) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'acceptance-'));
  let project, failure;
  let step = 0;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      if (!body.tools?.length) return stream(res, { role: 'assistant', content: 'done' });
      const call = project.call(body, step++);
      if (call) {
        const [name, input] = call;
        assert.ok(body.tools.some(tool => tool.function.name === name));
        return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `call_${step}`, type: 'function',
          function: { name, arguments: JSON.stringify(input) } }] }, true);
      }
    } catch (error) {
      failure ??= error;
    }
    stream(res, { role: 'assistant', content: project.reply() });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    project = fixture(dir, server.address().port, scenario);
    const mode = scenario === 'never' ? 'never' : 'ask';
    let stdout = await project.turn(`${request} ${mode}`);
    if (failure) throw failure;
    if (mode === 'ask') {
      project.beforeReply(stdout);
      const reply = scenario === 'deny' ? denial : approval;
      stdout = await project.turn('--continue', reply);
      if (failure) throw failure;
    }
    project.verify(stdout);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const scenario of Object.keys(outcomes)) await prove(scenario);
}
