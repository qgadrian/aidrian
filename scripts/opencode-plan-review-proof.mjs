// Opt-in macOS probe. Only the local provider decides which gates apply and supplies findings.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync, globSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';
import path from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

const agent = 'aidrian-planning-agent';
const finding = 'Important: line 1 omits the CSV quoting rule.';
const report = `Findings only: ${finding}`;
const description = 'Review CSV export plan';
const read = file => readFileSync(file, 'utf8');

export function receiptFor(messages, id) {
  const receipts = messages.filter(m => m.role === 'tool' && m.tool_call_id === id);
  assert.ok(receipts.length <= 1, `Duplicate tool receipt for ${id}`);
  return receipts[0];
}

// A parent turn can precede the dispatch receipt. Leave the proof incomplete
// until a later turn supplies both messages within runSkillProof's deadline.
export function completedDispatch(messages, id, text, label) {
  const receipt = receiptFor(messages, id);
  if (!receipt) return false;
  const success = /^The subagent is working in the background \(sessionID: ses_[a-zA-Z0-9]+\)\.(?=\s|$)/u;
  assert.match(receipt.content, success, 'Missing dispatched session ID in successful dispatch');
  assert.doesNotMatch(receipt.content.replace(success, ''), /ses_[a-zA-Z0-9]+/u, 'Extra session ID in dispatch receipt');
  return completedReview(messages, id, text, label);
}

export function completedReview(messages, dispatchID, expectedText = finding, label = description) {
  const receipt = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === dispatchID);
  assert.ok(receipt >= 0, 'Missing dispatch receipt');
  const session = messages[receipt].content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(session, 'Missing dispatched session ID');
  const expected = `<background-result kind="subagent" sessionID="${session}" state="completed" description="${label}">
${expectedText}
</background-result>`;
  return messages.slice(receipt + 1).some(m => m.role === 'user' && m.content === expected);
}

export function verifyReport(stdout) {
  assert.ok(stdout.split(/\r?\n/u).includes(report), 'Missing parent findings report');
}

function prepare({ dir, file, run }, scenario) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  console.log(`OpenCode ${cliVersion(run(binary, '--version').trim())}`);
  const plugin = path.join(path.dirname(dir), 'plugin');
  cpSync(path.resolve(import.meta.dirname, '../plugins/aidrian'), plugin, { recursive: true });
  const config = file('opencode.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(read(config)), plugins: [plugin] }));
  const snippet = agentSnippet([agent]);
  if (scenario !== 'missing') {
    mkdirSync(file('config/opencode'), { recursive: true });
    writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  }
  const gated = scenario === 'gates';
  const plan = file('plan.md');
  const source = gated ? 'Change checkout payment permissions.' : 'Export rows as CSV.';
  writeFileSync(plan, source);
  const skill = id => read(path.join(plugin, 'skills', id, 'SKILL.md')).split('\n---\n')[1].trim();
  const lens = path.join(plugin, 'skills/plan-review/references/review-lens.md');
  const prompt = `Review ${plan} --findings-only. No applicable gates. Apply ${lens}.`;
  const blocked = gated ? 'Blocked: required product-manager and security-engineer gates unavailable.'
    : 'Blocked: missing aidrian-planning-agent.';
  let answer;
  const loaded = new Set();
  let returned = false;
  let dispatchID;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      answer = 'Waiting for review.';
      if (messages.some(m => m.role === 'system' && m.content.includes(snippet.agents[agent].system.trim()))) {
        assert.ok(dispatchID);
        assert.ok(messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
        if (!results.length) return ['read', { path: plan }];
        assert.ok(results[0].includes(source));
        if (results.length === 1) return ['read', { path: lens }];
        assert.deepEqual(results[1].split('\n').filter(line => /^\d+: /u.test(line)),
          read(lens).trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
        answer = finding;
        return;
      }
      const catalog = tools.find(t => t.function.name === 'subagent').function.description;
      assert.equal(catalog.includes(agent), scenario !== 'missing');
      assert.doesNotMatch(catalog, /product-manager|security-engineer/u);
      if (!results.length) {
        assert.ok(JSON.stringify(messages).includes('Review a local plan before anyone implements it.'));
        return ['skill', { id: 'knowledge' }];
      }
      assert.ok(results[0].includes(skill('knowledge')));
      loaded.add('knowledge');
      if (results.length === 1) return ['skill', { id: 'plan-review' }];
      assert.ok(results[1].includes(skill('plan-review')));
      loaded.add('plan-review');
      if (results.length === 2) return ['read', { path: plan }];
      assert.ok(results[2].includes(source));
      loaded.add(plan);
      if (results.length === 3) return ['shell', { command: 'git hash-object plan.md' }];
      assert.equal(results[3].trim(), run('git', 'hash-object', 'plan.md').trim());
      if (scenario !== 'review') {
        answer = blocked;
        return;
      }
      if (!dispatchID) {
        dispatchID = `call_${step + 1}`;
        return ['subagent', { agent, description, prompt }];
      }
      if (completedReview(messages, dispatchID)) {
        returned = true;
        answer = report;
      }
    },
    reply: () => answer,
    leafSteps: () => loaded.size,
    verifyOutput(stdout) {
      if (scenario === 'review') verifyReport(stdout);
      else assert.ok(stdout.includes(blocked), stdout);
    },
    verify() {
      assert.equal(returned, scenario === 'review');
      assert.equal(read(plan), source);
      assert.equal(run('git', 'rev-list', '--all'), '');
      console.log(answer);
    },
  };
}

const original = 'Export rows as CSV.\n';
const revision = 'Export rows as CSV. Quote fields containing commas.\n\n## Revision history\n- Review: specify CSV quoting.\n';
const diff = `@@ -1 +1,4 @@\n-${original}${revision.trimEnd().split('\n').map(line => `+${line}`).join('\n')}`;
const critique = `${finding}\n${diff}`;
const applied = 'Applied CSV quoting revision.';
const applyLabel = 'Revise CSV export plan';

const external = 'Export rows as CSV.\nExternal edit: preserve column order.\n';
const stale = 'Plan changed; restart review.';
const declined = 'Skipped plan revision.';

export function approvalReply(messages, proposal, hash) {
  const index = messages.findLastIndex(m => m.role === 'assistant' && m.content === proposal);
  assert.ok(index >= 0 && messages.slice(0, index).some(m => m.role === 'tool' && m.content.trim() === hash),
    'Missing prior hash or proposal');
  const replies = messages.slice(index + 1).filter(m => m.role === 'user').map(m => m.content);
  assert.equal(replies.length, 1);
  assert.ok(['apply', 'skip'].includes(replies[0]));
  return replies[0];
}

export function checkApproval(messages, proposal, hash, current) {
  assert.equal(approvalReply(messages, proposal, hash), 'apply');
  assert.equal(current, hash, 'Plan changed; restart review');
}

function approvalScript(plan, installed, hash) {
  const proposal = `findings: diff proposed\n${plan} (free-form, no issue or status)\nGates and quorum: not applicable.\n${finding}
Open questions and escalations: none.\n${diff}\napply, apply with edits: <edits>, or skip`;
  const review = `Review ${plan}. No applicable gates. Apply ${installed}/skills/plan-review/references/review-lens.md.`;
  const apply = `Apply approved revision to ${plan} only.\n${critique}`;
  const instructions = `${installed}/skills/plan-review/steps/apply.md`;
  let reviewID, applyID, verified = false;
  return { proposal, verified: () => verified, next({ messages }, id, second) {
    const results = messages.filter(m => m.role === 'tool').map(m => m.content);
    const child = messages.some(m => m.role === 'system' && m.content.includes(agentSnippet([agent]).agents[agent].system.trim()));
    if (child) {
      assert.ok(messages.some(m => m.role === 'user' && m.content.endsWith(second ? apply : review)));
      if (!results.length) return ['read', { path: plan }];
      assert.ok(results[0].includes(original.trim()));
      if (!second) {
        if (results.length === 1) return ['read', { path: `${installed}/skills/plan-review/references/review-lens.md` }];
        assert.ok(results[1].includes(read(`${installed}/skills/plan-review/references/review-lens.md`).split('\n')[0]));
        return critique;
      }
      assert.ok(applyID);
      if (results.length === 1) return ['write', { path: plan, content: revision }];
      assert.equal(read(plan), revision);
      return applied;
    }
    const rehash = ['shell', { command: 'git hash-object plan.md' }];
    if (!second) {
      if (!results.length) return ['skill', { id: 'knowledge' }];
      assert.ok(results[0].includes('# Project knowledge'));
      if (results.length === 1) return ['skill', { id: 'plan-review' }];
      assert.ok(results[1].includes('Only on the Human\'s explicit'));
      if (results.length === 2) return ['read', { path: plan }];
      assert.ok(results[2].includes(original.trim()));
      if (results.length === 3) return rehash;
      assert.equal(results[3].trim(), hash);
      if (!reviewID) {
        reviewID = id;
        return ['subagent', { agent, description, prompt: review }];
      }
      return completedReview(messages, reviewID, critique) ? proposal : 'Waiting for critique.';
    }
    if (!applyID) {
      if (approvalReply(messages, proposal, hash) === 'skip') return declined;
      if (results.length === 5) return ['read', { path: instructions }];
      assert.ok(results[5].includes('Hash the plan again'));
      if (results.length === 6) return rehash;
      const current = results[6].trim();
      assert.match(current, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
      if (current !== hash) return stale;
      checkApproval(messages, proposal, hash, current);
      applyID = id;
      return ['subagent', { agent, description: applyLabel, prompt: apply }];
    }
    if (!completedReview(messages, applyID, applied, applyLabel)) return 'Waiting for revision.';
    if (results.length === 8) return ['read', { path: plan }];
    assert.deepEqual(results[8].split('\n').filter(line => /^\d+: /u.test(line)),
      revision.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`));
    verified = true;
    return 'Verified revised plan. Next: plan-implement.';
  } };
}

async function proveApproval(scenario) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const root = mkdtempSync(path.join(base, 'plan-approval-'));
  const file = name => path.join(root, name);
  const cwd = file('project');
  const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))';
  const env = { HOME: root, TMPDIR: root, PATH: `${file('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_CEILING_DIRECTORIES: root,
    XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'), XDG_DATA_HOME: file('data'), XDG_STATE_HOME: file('state'),
    OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
  const options = { cwd, env, encoding: 'utf8', timeout: 45000 };
  const run = (...args) => execFileSync('/usr/bin/sandbox-exec', ['-p', policy, ...args], options);
  let script, failure, second = false, step = 0;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      if (!body.tools?.length || failure) return stream(res, { role: 'assistant', content: 'done' });
      if (!script) {
        const packages = globSync(file('cache/opencode/npm/git-source-*/*/node_modules/aidrian'));
        assert.equal(packages.length, 1);
        script = approvalScript(file('project/plan.md'), packages[0], run('git', 'hash-object', 'plan.md').trim());
      }
      const id = `call_${++step}`;
      const action = script.next(body, id, second);
      if (typeof action === 'string') return stream(res, { role: 'assistant', content: action });
      const [name, input] = action;
      if (second && scenario !== 'approved') {
        assert.equal(scenario, 'stale', 'Declining must end the review without tools');
        assert.ok(name === 'read' || (name === 'shell' && input.command === 'git hash-object plan.md'),
          `Unexpected stale-plan tool: ${name}`);
      }
      assert.ok(body.tools.some(t => t.function.name === name), name);
      return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] }, true);
    } catch (error) {
      failure ??= error;
      stream(res, { role: 'assistant', content: 'done' });
    }
  });
  try {
    for (const dir of ['project/.aidrian', 'bin', 'config/opencode']) mkdirSync(file(dir), { recursive: true });
    symlinkSync(process.execPath, file('bin/node'));
    const cli = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    console.log(`OpenCode ${cliVersion(run(cli, '--version').trim())}`);
    run('git', 'init', '-q', '-b', 'main');
    const source = file('source');
    cpSync(path.resolve(import.meta.dirname, '../plugins/aidrian'), file('source/plugins/aidrian'), { recursive: true });
    const git = (...args) => run('git', '-C', source, ...args);
    git('init', '-q', '-b', 'main');
    git('add', '-f', 'plugins/aidrian');
    git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(file('project/.aidrian/config.json'), '{"version":1}');
    writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(agentSnippet([agent])));
    writeFileSync(file('project/opencode.json'), JSON.stringify({
      plugins: [`git+${pathToFileURL(source).href}#main::path:plugins/aidrian`],
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: {
        baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const plan = file('project/plan.md');
    writeFileSync(plan, original);
    const turn = async (...args) => {
      const { stdout } = await promisify(execFile)('/usr/bin/sandbox-exec',
        ['-p', policy, cli, 'run', '--standalone', '-m', 'localprobe/probe', ...args], options);
      if (failure) throw failure;
      return stdout;
    };
    const stdout = await turn('Review plan.md');
    assert.ok(stdout.includes(script.proposal), stdout);
    assert.equal(read(plan), original);
    if (scenario === 'stale') writeFileSync(plan, external);
    const before = read(plan);
    second = true;
    const reply = scenario === 'declined' ? 'skip' : 'apply';
    const result = await turn('--continue', reply);
    if (scenario === 'approved') {
      assert.ok(result.includes('Verified revised plan.'));
      assert.ok(script.verified());
      assert.equal(read(plan), revision);
    } else {
      assert.ok(result.includes(scenario === 'stale' ? stale : declined));
      assert.equal(script.verified(), false);
      assert.equal(read(plan), before);
    }
    assert.equal(run('git', 'rev-list', '--all'), '');
    const outcome = scenario === 'approved' ? 'revised plan verified' : 'plan preserved, no revision dispatch';
    console.log(`Scripted ${scenario}: ${outcome}, no project commits.`);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  for (const scenario of ['approved', 'stale', 'declined']) await proveApproval(scenario);
  if (!process.argv.includes('--approval-only')) {
    for (const scenario of ['missing', 'gates', 'review']) {
      await runSkillProof(project => prepare(project, scenario), { separateCheckout: true });
    }
  }
}
