// Partial scripted experiment through owner commit, or --issue for local push and simulated draft.
// No real tracker, hosted publication or merge. Requires macOS and OpenCode 2.6.6.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { checkParents, stream } from './opencode-proof.mjs';

const developer = 'aidrian-backend-developer';
const reviewer = 'aidrian-code-reviewer';
const snippet = agentSnippet([developer, reviewer]);
const sandbox = '/usr/bin/sandbox-exec';
const policy = `(version 1)(allow default)(deny network-outbound)
  (allow network-outbound (remote tcp "localhost:*") (remote unix-socket))`;
const before = 'export const add = (a, b) => a - b;';
const after = before.replace('-', '+');
const suite = 'node --test add.test.mjs';
const prompts = ['Fix addition and test. Leave changes uncommitted.', 'Review the pending addition fix and run the suite.',
  'Review approved. Commit only the reviewed addition fix.'];
const replies = ['Fix tested, pending review.', '{"sign_off":"approved","findings":[]}', 'Reviewed fix committed.'];
const report = 'Partial experiment completed through owner commit.';
const issueReport = 'Partial experiment completed through simulated draft readback.';
const issue = { number: 42, title: 'Addition subtracts the second operand', state: 'OPEN', body: 'add(2, 3) must return 5.' };
const title = 'fix: add both operands';
const body = `## Summary
Fixes #42. Addition now sums both operands.

## Tests run
node --test add.test.mjs (developer and reviewer passed)

Authored-with: OpenCode 2.6.6 — localprobe/probe
`;
const lookup = 'issue view 42 --json number,title,state,body';
const view = 'pr view 7 --json number,title,body,isDraft,baseRefName,headRefName,baseRefOid,headRefOid';
const url = 'https://example.invalid/probe/fixture/pull/7';
const read = file => readFileSync(file, 'utf8');

// Only the fixture CLI sees these calls. Persist the supplied body and resolve both refs
// independently in the bare repository at creation, then serve the saved record on view.
const recorder = `#!/usr/bin/env node
const fs = require('node:fs');
const file = name => process.env.HOME + '/' + name;
const args = process.argv.slice(2);
const value = key => args[args.indexOf(key) + 1];
const oid = ref => require('node:child_process').execFileSync('git',
  ['--git-dir', file('origin.git'), 'rev-parse', '--verify', 'refs/heads/' + ref], { encoding: 'utf8' }).trim();
fs.appendFileSync(file('events'), JSON.stringify([process.env.OPENCODE_SESSION_ID, ...args]) + '\\n');
if (args.join(' ') === '${lookup}') console.log(fs.readFileSync(file('issue'), 'utf8'));
else if (args[0] === 'pr' && args[1] === 'create') {
  const baseRefName = value('--base'), headRefName = value('--head');
  fs.writeFileSync(file('draft'), JSON.stringify({ number: 7, title: value('--title'),
    body: fs.readFileSync(value('--body-file'), 'utf8'), isDraft: args.includes('--draft'),
    baseRefName, headRefName, baseRefOid: oid(baseRefName), headRefOid: oid(headRefName) }), { flag: 'wx' });
  console.log('${url}');
} else if (args.join(' ') === '${view}') console.log(fs.readFileSync(file('draft'), 'utf8'));
else process.exit(1);
`;

export function verifyCycle({ root, owner, peer, events, base, head, refs, draft, filename, ticket }) {
  assert.deepEqual(ticket, issue);
  assert.equal(new Set([root, owner, peer]).size, 3);
  for (const id of [root, owner, peer]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  for (const oid of [base, head]) assert.match(oid, /^[0-9a-f]{40}$/u);
  assert.notEqual(head, base);
  assert.equal(refs, `${head} refs/heads/fixture\n${base} refs/heads/main`);
  assert.deepEqual(events, [
    [root, ...lookup.split(' ')], [owner, 'post-commit', head],
    [owner, 'pre-push', 'origin', `refs/heads/fixture ${head} refs/heads/fixture ${'0'.repeat(40)}`],
    [root, 'pr', 'create', '--draft', '--base', 'main', '--head', 'fixture', '--title', title, '--body-file', filename],
    [root, ...view.split(' ')],
  ]);
  assert.deepEqual(draft, { number: 7, title, body, isDraft: true, baseRefName: 'main', headRefName: 'fixture',
    baseRefOid: base, headRefOid: head });
}

function issueFixture(file, git, task, base, plugin) {
  const skill = read(path.join(plugin, 'skills/pr-write/SKILL.md')).split('\n---\n')[1].trim();
  writeFileSync(file('issue'), JSON.stringify(issue));
  writeFileSync(file('bin/gh'), recorder, { mode: 0o700 });
  git('clone', '--quiet', '--bare', '--no-local', '.', file('origin.git'));
  git('remote', 'add', 'origin', file('origin.git'));
  writeFileSync(file('main/.git/hooks/post-commit'), `#!/bin/sh
printf '["%s","post-commit","%s"]\\n' "$OPENCODE_SESSION_ID" "$(git rev-parse HEAD)" >> "$HOME/events"
`, { mode: 0o700 });
  writeFileSync(file('main/.git/hooks/pre-push'), `#!/bin/sh
test "$2" = "$HOME/origin.git" || exit 1
while IFS= read -r update; do
  printf '["%s","pre-push","%s","%s"]\\n' "$OPENCODE_SESSION_ID" "$1" "$update" >> "$HOME/events"
done
`, { mode: 0o700 });
  const refs = () => git('--git-dir', file('origin.git'), 'show-ref');
  const filename = file('record/tmp/pr-body-fixture.md');
  let ticket, pending, evidence;
  const tool = (id, name, input) => {
    pending = id;
    return [name, input];
  };
  const result = messages => {
    const rows = messages.filter(m => m.role === 'tool' && m.tool_call_id === pending);
    assert.equal(rows.length, 1);
    return rows[0].content.trim();
  };
  const prerequisites = ['issue-implement', 'knowledge', 'orchestration'];
  let loaded = 0, stage = 0;
  return {
    start(messages, call) {
      if (loaded < prerequisites.length) {
        const id = prerequisites[loaded];
        if (pending) {
          const body = read(path.join(plugin, 'skills', id, 'SKILL.md')).split('\n---\n')[1].trim();
          assert.ok(result(messages).includes(body), id);
          loaded++;
        }
        if (loaded < prerequisites.length) return tool(call, 'skill', { id: prerequisites[loaded] });
        return tool(call, 'shell', { command: `"$HOME/bin/gh" ${lookup}` });
      }
      ticket = JSON.parse(result(messages));
      assert.deepEqual(ticket, issue);
      assert.equal(refs(), `${base} refs/heads/main`);
      return `Issue #${ticket.number}: ${ticket.title}. ${ticket.body} `;
    },
    publish(messages, call, root, [owner, peer]) {
      const shell = command => tool(call, 'shell', { command });
      switch (stage++) {
        case 0:
          assert.equal(refs(), `${task('rev-parse', 'HEAD')} refs/heads/fixture\n${base} refs/heads/main`);
          assert.equal(task('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/fixture');
          assert.equal(task('log', '-1', '--format=%B').trim(), `${title}\n\nRefs #42`);
          return tool(call, 'skill', { id: 'pr-write' });
        case 1:
          assert.ok(result(messages).includes(skill));
          return shell(`mkdir -p "$HOME/record/tmp"
cat > "$HOME/record/tmp/pr-body-fixture.md" <<'BODY'
${body}BODY
"$HOME/bin/gh" pr create --draft --base main --head fixture --title "${title}" --body-file "$HOME/record/tmp/pr-body-fixture.md"`);
        case 2:
          assert.equal(result(messages), url);
          return shell(`"$HOME/bin/gh" ${view}`);
        case 3:
          evidence = { root, owner, peer, ticket, filename, base, draft: JSON.parse(result(messages)) };
          return issueReport;
        default: assert.fail('Unexpected publication step');
      }
    },
    verify() {
      assert.ok(evidence);
      assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main');
      assert.deepEqual(JSON.parse(read(file('draft'))), evidence.draft);
      verifyCycle({ ...evidence, head: task('rev-parse', 'HEAD'), refs: refs(),
        events: read(file('events')).trim().split('\n').map(JSON.parse) });
    },
  };
}

export function completed(messages, call, phase, ids) {
  const index = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === call);
  assert.ok(index >= 0);
  const id = messages[index].content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(id);
  if (phase === 1) assert.notEqual(id, ids[0]);
  if (phase === 2) assert.equal(id, ids[0]);
  const expected = `<background-result kind="subagent" sessionID="${id}" state="completed" description="${prompts[phase]}">
${replies[phase]}
</background-result>`;
  return messages.slice(index + 1).some(m => m.role === 'user' && m.content === expected) ? id : null;
}

export function verifyState({ main, base, branch, parents, status, mainStatus, diff, expected }, committed) {
  assert.equal(main, base);
  assert.equal(mainStatus, '');
  assert.equal(branch, 'fixture');
  assert.deepEqual(parents, committed ? [base] : []);
  assert.equal(status, committed ? '' : ' M add.mjs');
  assert.equal(diff, expected);
}

function workflow(inspect, expected, cwd, base, cycle) {
  const ids = [];
  let dispatch, worker, root, prefix = '';
  const brief = phase => prefix + (cycle && phase === 2 ?
    'Push the reviewed commit to the local fixture origin after committing. ' : '') + prompts[phase];
  const shell = command => ['shell', { command }];
  return ({ messages, tools }, call) => {
    const phase = ids.length;
    const role = [developer, reviewer].find(name => messages.some(m =>
      m.role === 'system' && m.content.includes(snippet.agents[name].system.trim())));
    if (role) {
      assert.ok(dispatch);
      assert.equal(role, phase === 1 ? reviewer : developer);
      const start = messages.findLastIndex(m => m.role === 'user' && m.content.endsWith(brief(phase)));
      assert.ok(start >= 0);
      const results = messages.slice(start).filter(m => m.role === 'tool').map(m => m.content);
      if (!results.length) return ['skill', { id: 'knowledge' }];
      assert.ok(results.shift().includes('# Project knowledge'));
      if (!results.length) return shell('echo "$OPENCODE_SESSION_ID"; git rev-parse --show-toplevel HEAD');
      const [session, directory, head] = results.shift().trim().split('\n');
      assert.match(session, /^ses_[a-zA-Z0-9]+$/u);
      assert.notEqual(session, root);
      assert.equal(directory, cwd);
      assert.equal(head, base);
      if (phase === 1) assert.notEqual(session, ids[0]);
      if (phase === 2) assert.equal(session, ids[0]);
      if (phase === 0) {
        if (!results.length) return shell(suite);
        assert.match(results[0], /ERR_ASSERTION/);
        assert.match(results[0], /fail 1/);
        if (results.length === 1) return shell(`printf '%s\\n' '${after}' > add.mjs`);
        if (results.length === 2) return shell(suite);
      } else if (phase === 1) {
        if (!results.length) return shell('git diff');
        assert.equal(results[0].replace(/^index .*\n/mu, '').trim(), expected.trim());
        if (results.length === 1) return shell(suite);
      } else {
        assert.ok(messages.slice(0, start).some(m => m.role === 'assistant' && m.content === replies[0]));
        if (!results.length) {
          inspect(false);
          return shell(`git commit -m "fix: add both operands"${cycle ? ' -m "Refs #42"' : ''} -- add.mjs`);
        }
        if (cycle && results.length === 1) {
          inspect(true);
          return shell('git push -u origin fixture');
        }
      }
      if (phase !== 2) {
        assert.match(results.at(-1), /pass 1/);
        assert.match(results.at(-1), /fail 0/);
      }
      inspect(phase === 2);
      worker = session;
      return replies[phase];
    }
    if (!root) {
      const receipt = messages.find(m => m.role === 'tool');
      if (!receipt) return shell('echo "$OPENCODE_SESSION_ID"');
      root = receipt.content.trim();
      assert.match(root, /^ses_[a-zA-Z0-9]+$/u);
    }
    if (cycle && !prefix) {
      const action = cycle.start(messages, call);
      if (typeof action !== 'string') return action;
      prefix = action;
    }
    if (dispatch) {
      const id = completed(messages, dispatch, phase, ids);
      if (!id) return 'Waiting for the child report.';
      assert.equal(id, worker);
      inspect(phase === 2);
      ids.push(id);
      worker = undefined;
      dispatch = undefined;
    }
    if (ids.length === 3) return cycle ? cycle.publish(messages, call, root, ids) : report;
    const agent = ids.length === 1 ? reviewer : developer;
    assert.ok(tools.find(t => t.function.name === 'subagent').function.description.includes(agent));
    dispatch = call;
    const prompt = prompts[ids.length];
    return ['subagent', { agent, prompt: brief(ids.length), description: prompt, ...(ids.length === 2 ? { sessionID: ids[0] } : {}) }];
  };
}

async function prove(home, issueMode) {
  const file = name => path.join(home, name);
  const main = file('main');
  const cwd = file('task');
  for (const dir of ['main/.aidrian', 'bin', 'config/opencode']) mkdirSync(file(dir), { recursive: true });
  symlinkSync(process.execPath, file('bin/node'));
  const env = { HOME: home, TMPDIR: home, PATH: `${file('bin')}:/usr/bin:/bin`, SHELL: '/bin/sh',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_CEILING_DIRECTORIES: home,
    GIT_AUTHOR_NAME: 'probe', GIT_COMMITTER_NAME: 'probe', GIT_AUTHOR_EMAIL: 'probe@example.invalid',
    GIT_COMMITTER_EMAIL: 'probe@example.invalid', XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
    XDG_DATA_HOME: file('data'), XDG_STATE_HOME: file('state'), OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
  const options = { env, encoding: 'utf8', timeout: 45000 };
  const run = (...args) => execFileSync(sandbox, ['-p', policy, ...args], { ...options, cwd: main }).trimEnd();
  const cli = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(cli, '--version'), 'opencode v2.6.6');
  const git = (...args) => run('git', ...args);
  const task = (...args) => git('-C', cwd, ...args);
  git('init', '-q', '-b', 'main');
  writeFileSync(file('main/.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: file('record') } }));
  writeFileSync(file('main/add.mjs'), `${before}\n`);
  writeFileSync(file('main/add.test.mjs'), `import assert from 'node:assert/strict';
import test from 'node:test';
import { add } from './add.mjs';
test('addition', () => assert.equal(add(2, 3), 5));
`);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
  const cycle = issueMode && issueFixture(file, git, task, base, plugin);
  git('worktree', 'add', '-qb', 'fixture', cwd);
  const expected = `diff --git a/add.mjs b/add.mjs
--- a/add.mjs
+++ b/add.mjs
@@ -1 +1 @@
-${before}
+${after}`;
  const inspect = committed => verifyState({
    base, main: git('rev-parse', 'HEAD'), mainStatus: git('status', '--porcelain'),
    branch: task('branch', '--show-current'), status: task('status', '--porcelain'),
    parents: task('log', '--format=%P', `${base}..HEAD`).split('\n').filter(Boolean),
    diff: task('diff', base).replace(/^index .*\n/mu, ''), expected,
  }, committed);
  const next = workflow(inspect, expected, cwd, base, cycle);
  let step = 0, failure;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const body = JSON.parse(text);
      const id = `call_${++step}`;
      const action = !body.tools?.length || failure ? 'done' : next(body, id);
      if (typeof action === 'string') return stream(res, { role: 'assistant', content: action });
      const [name, input] = action;
      assert.ok(body.tools.some(t => t.function.name === name));
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] }, true);
    } catch (error) {
      failure ??= error;
      stream(res, { role: 'assistant', content: 'done' });
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(file('config/opencode/opencode.json'), JSON.stringify({ ...snippet,
      plugins: [plugin],
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: {
        baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const { stdout } = await promisify(execFile)(sandbox, ['-p', policy, cli, 'run', '--standalone',
      '-m', 'localprobe/probe', issueMode ? 'Read issue #42 and prepare a reviewed draft.' :
        'Fix addition with independent review before commit.'], { ...options, cwd });
    if (failure) throw failure;
    const final = issueMode ? issueReport : report;
    assert.ok(stdout.includes(final));
    inspect(true);
    if (cycle) cycle.verify();
    console.log(final);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'implementation-'));
  try { await prove(home, process.argv.includes('--issue')); } finally { rmSync(home, { recursive: true, force: true }); }
}
