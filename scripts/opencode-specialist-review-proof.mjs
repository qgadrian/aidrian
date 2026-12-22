// Opt-in macOS transport proof. The scripted provider owns routing and state decisions.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { completedReview } from './opencode-plan-review-proof.mjs';
import { missingRoles } from './opencode-design-import-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const agent = 'aidrian-architect';
const snippet = agentSnippet([agent]);
const projectSystem = 'Project architect: check ownership of module.txt.';
const question = 'Should the project keep module.txt in the shared layer?';

export function reviewer(tools, name) {
  const candidates = [name, `aidrian-${name}`];
  const missing = missingRoles(tools, candidates);
  return candidates.find(candidate => !missing.includes(candidate));
}
const description = 'Review fixture architecture';
const key = 'fixture:architect';
const read = file => readFileSync(file, 'utf8');
const shell = command => ['shell', { command }];
const policy = `(version 1)(allow default)(deny network-outbound)
  (allow network-outbound (remote tcp "localhost:*") (remote unix-socket))`;

export function route(saved, verified, head, stop) {
  if (stop) return null;
  if (!saved || !/^ses_[a-zA-Z0-9]+$/u.test(verified?.agent_id) ||
      saved.agent_id !== verified.agent_id || saved.head_sha !== verified.head_sha ||
      saved.head_sha === head || saved.branch !== 'fixture' || saved.agent !== 'architect' ||
      verified.branch !== saved.branch || verified.agent !== saved.agent ||
      saved.base_sha !== verified.base_sha) return {};
  return { sessionID: verified.agent_id };
}

export function completion(messages, dispatch, reply, expected) {
  if (!completedReview(messages, dispatch, reply, description)) return;
  const receipt = messages.find(m => m.role === 'tool' && m.tool_call_id === dispatch);
  const id = receipt.content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)[1];
  if (expected) assert.equal(id, expected, 'Refresh changed child');
  return id;
}

function install(root, run) {
  const source = path.join(root, 'source');
  const plugin = path.join(source, 'plugins/aidrian');
  cpSync(path.resolve(import.meta.dirname, '../plugins/aidrian'), plugin, { recursive: true });
  run('git', '-C', source, 'init', '-q', '-b', 'main');
  run('git', '-C', source, 'add', '-f', 'plugins/aidrian');
  run('git', '-C', source, 'commit', '-qm', 'fixture package');
  return `git+${pathToFileURL(source).href}#main::path:plugins/aidrian`;
}

function provider(next) {
  let step = 0;
  let failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      if (!body.tools?.length || failure) return stream(res, { role: 'assistant', content: 'done' });
      const id = `call_${++step}`;
      const action = next(body, id);
      if (typeof action === 'string') return stream(res, { role: 'assistant', content: action });
      const [name, input] = action;
      assert.ok(body.tools.some(t => t.function.name === name), name);
      return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] }, true);
    } catch (error) {
      failure ??= error;
      stream(res, { role: 'assistant', content: 'done' });
    }
  });
  return { server, check() { if (failure) throw failure; } };
}

export function review({ request, mode, head, base, diff, saved, verified, state, marker, skill, source }) {
  const project = mode === 'project';
  const missing = mode === 'missing';
  const target = route(saved[key], verified, head, mode === 'stop');
  const prompt = `${mode}: review fixture against main ${base} at ${head}. Check module boundaries.\n${diff}`;
  const reply = JSON.stringify(project ? { status: 'needs_input', open_questions: [question] } :
    { status: 'done', decision: `Reviewed ${head}`, findings: [] });
  const updated = { ...saved };
  delete updated[key];
  let dispatch, child, report;
  function next({ messages, tools }, id) {
    const start = messages.findLastIndex(m => m.role === 'user' && m.content.endsWith(request));
    const system = project ? projectSystem : snippet.agents[agent].system.trim();
    const architect = messages.some(m => m.role === 'system' && m.content.includes(system));
    if (architect) {
      assert.ok(dispatch && target);
      const at = messages.findLastIndex(m => m.role === 'user' && m.content.endsWith(prompt));
      assert.ok(at >= 0);
      if (target.sessionID) assert.ok(messages.slice(0, at).some(m => m.role === 'assistant' &&
        m.content?.includes(verified.head_sha)));
      const results = messages.slice(at).filter(m => m.role === 'tool');
      if (!results.length) return ['skill', { id: 'knowledge' }];
      assert.ok(results[0].content.includes('# Project knowledge'));
      if (results.length === 1) return ['read', { path: 'module.txt' }];
      assert.ok(results[1].content.includes(marker));
      child = true;
      return reply;
    }
    assert.ok(start >= 0);
    const turn = messages.slice(start);
    const results = turn.filter(m => m.role === 'tool').map(m => m.content);
    if (!results.length) return ['skill', { id: 'specialist-review' }];
    assert.ok(results[0].includes(skill));
    const owner = reviewer(tools, missing ? 'fixture-auditor' : 'architect');
    assert.deepEqual(missingRoles(tools, [agent]), []);
    if (missing) {
      assert.equal(owner, undefined);
      assert.equal(results.length, 1);
      const catalog = tools.find(t => t.function.name === 'subagent').function.description;
      report = `Blocked: fixture-auditor unavailable. Available: ${[...catalog.matchAll(/^- ([\w-]+):/gmu)].map(m => m[1]).join(', ')}`;
      return report;
    }
    assert.equal(owner, project ? 'architect' : agent);
    if (project) {
      const installed = results[0].split('\nBase directory for this skill: ')[1].split('\n')[0];
      const refs = ['scope-resolver', 'lenses', 'render'];
      for (const [i, ref] of refs.entries()) {
        const relative = `references/${ref}.md`;
        if (results.length === i + 1) return ['read', { path: path.join(installed, relative) }];
        assert.deepEqual(results[i + 1].split('\n').filter(line => /^\d+: /u.test(line)),
          read(path.join(source, relative)).trimEnd().split('\n').map((line, n) => `${n + 1}: ${line}`));
      }
      results.splice(1, refs.length);
    }
    if (results.length === 1) return shell('git rev-parse HEAD');
    assert.equal(results[1].trim(), head);
    if (results.length === 2) return shell('git diff main -- module.txt');
    assert.equal(results[2].trim(), diff.trim());
    if (results.length === 3) return shell('cat "$HOME/record/reviews/specialist-agents.json"');
    assert.deepEqual(JSON.parse(results[3]), saved);
    if (target && !dispatch) {
      dispatch = id;
      return ['subagent', { agent: owner, description, prompt, ...target }];
    }
    if (target && !updated[key]) {
      const agent_id = completion(turn, dispatch, reply, target.sessionID);
      if (!agent_id) return 'Waiting for architect.';
      assert.ok(child);
      const now = new Date().toISOString();
      updated[key] = { agent_id, agent: 'architect', branch: 'fixture', base_sha: base, head_sha: head,
        created_at: verified?.created_at ?? now, last_used_at: now };
    }
    if (results.length === (target ? 5 : 4)) {
      writeFileSync(`${state}.tmp`, JSON.stringify(updated));
      return shell('mv "$HOME/record/reviews/specialist-agents.json.tmp" "$HOME/record/reviews/specialist-agents.json"');
    }
    assert.deepEqual(JSON.parse(read(state)), updated);
    report = target ? `${mode}: Reviewed ${head} with ${updated[key].agent_id}` : `Forgot ${key}`;
    if (project) report = `architect review of fixture: needs input\n${question}\nAnswer then rerun. Agent: ${updated[key].agent_id}`;
    return report;
  }
  return { next, verify(stdout) {
    assert.ok(report && stdout.includes(report));
    assert.equal(Boolean(dispatch), !missing && mode !== 'stop');
    if (missing) assert.deepEqual(JSON.parse(read(state)), saved);
    if (project) assert.ok(!stdout.includes(`Reviewed ${head}`));
    return updated[key];
  } };
}

async function prove(root) {
  const file = name => path.join(root, name);
  const cwd = file('project');
  for (const dir of ['project/.aidrian', 'bin', 'config/opencode', 'record/reviews']) mkdirSync(file(dir), { recursive: true });
  symlinkSync(process.execPath, file('bin/node'));
  const env = { HOME: root, TMPDIR: root, PATH: `${file('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_CEILING_DIRECTORIES: root,
    GIT_AUTHOR_NAME: 'probe', GIT_COMMITTER_NAME: 'probe', GIT_AUTHOR_EMAIL: 'probe@example.invalid',
    GIT_COMMITTER_EMAIL: 'probe@example.invalid', XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
    XDG_DATA_HOME: file('data'), XDG_STATE_HOME: file('state'), OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
  const options = { cwd, env, encoding: 'utf8', timeout: 45000 };
  const run = (...args) => execFileSync('/usr/bin/sandbox-exec', ['-p', policy, ...args], options);
  const cli = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(cli, '--version').trim(), 'opencode v2.6.6');
  const spec = install(root, run);
  const source = file('source/plugins/aidrian/skills/specialist-review');
  const skill = read(path.join(source, 'SKILL.md')).split('\n---\n')[1].trim();
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  writeFileSync(file('project/.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: file('record') } }));
  const state = file('record/reviews/specialist-agents.json');
  const git = (...args) => run('git', ...args).trim();
  function commit(marker) {
    writeFileSync(file('project/module.txt'), `${marker}\n`);
    git('add', 'module.txt');
    git('commit', '-qm', marker);
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q', '-b', 'main');
  const base = commit('original');
  git('switch', '-qc', 'fixture');
  const stale = { agent_id: 'ses_unverified', branch: 'fixture', agent: 'architect', base_sha: base, head_sha: base,
    created_at: new Date().toISOString(), last_used_at: new Date().toISOString() };
  const other = { 'other:architect': { ...stale, branch: 'other' } };
  writeFileSync(state, JSON.stringify({ ...other, [key]: stale }));
  let active, verified;
  const { server, check } = provider((body, id) => active.next(body, id));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(file('project/opencode.json'), JSON.stringify({ plugins: [spec],
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: {
        baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    for (const mode of ['cold', 'refresh', 'stop', 'missing', 'project']) {
      if (mode === 'project') {
        mkdirSync(file('project/.opencode/agents'), { recursive: true });
        writeFileSync(file('project/.opencode/agents/architect.md'),
          `---\ndescription: Review project architecture\nmode: subagent\n---\n${projectSystem}\n`);
      }
      const marker = `module ${mode}`;
      const head = mode === 'stop' ? verified.head_sha : commit(marker);
      const request = `specialist-review ${mode === 'missing' ? 'fixture-auditor' : 'arch'} --base main${mode === 'stop' ? ' --stop' : ''}`;
      const diff = git('diff', 'main', '--', 'module.txt');
      active = review({ request, mode, head, base, diff, saved: JSON.parse(read(state)), verified, state, marker, skill, source });
      const resume = verified ? ['--continue'] : [];
      const { stdout } = await promisify(execFile)('/usr/bin/sandbox-exec',
        ['-p', policy, cli, 'run', '--standalone', '-m', 'localprobe/probe', ...resume, request], options);
      check();
      const entry = active.verify(stdout);
      if (mode === 'cold') assert.notEqual(entry.agent_id, stale.agent_id);
      if (mode === 'refresh') {
        assert.equal(entry.agent_id, verified.agent_id);
        assert.notEqual(entry.head_sha, verified.head_sha);
      }
      verified = entry;
      assert.equal(git('rev-parse', 'HEAD'), head);
      assert.equal(git('status', '--short', '--untracked-files=no'), '');
      if (mode === 'stop') assert.deepEqual(JSON.parse(read(state)), other);
      console.log(`Specialist review ${mode} verified.`);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'specialist-review-'));
  try { await prove(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
