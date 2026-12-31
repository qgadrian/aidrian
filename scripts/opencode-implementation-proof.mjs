// Scripted owner commit (optionally from --plan), or --issue for local push and simulated draft.
// No real tracker, hosted publication or merge. Requires macOS and OpenCode 2.x.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { install } from './opencode-proof-install.mjs';
import { draftFooter } from './opencode-draft-proof.mjs';
import { choice, pull, reads, verifyFeedback, verifyRecord } from './opencode-feedback-proof.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { clean, completion, config, description, passFor, received, recordCommand } from './opencode-review-receipt-proof.mjs';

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
const draftBody = version => `## Summary
Fixes #42. Addition now sums both operands.

## Tests run
node --test add.test.mjs (developer and reviewer passed)

${draftFooter(version)}
`;
const lookup = 'issue view 42 --json number,title,state,body';
const view = 'pr view 7 --json number,title,body,isDraft,baseRefName,headRefName,baseRefOid,headRefOid';
const url = 'https://example.invalid/probe/fixture/pull/7';
const read = file => readFileSync(file, 'utf8');
const corrected = 'export const add = (a, b) => Number(a) + Number(b);';
const regression = `test('numeric input', () => assert.equal(add('2', '3'), 5));`;
const finding = JSON.stringify({ findings: [{ id: 'numeric', title: 'Numeric strings concatenate',
  file: 'add.mjs', line: 1, body: 'Two numeric inputs produce 23 instead of 5.', severity: 'high',
  likelihood: 'routine', affects: 'users', cost: 'bounded', state: 'open' }] });
const correction = 'Add a failing numeric input test, correct addition, test and push to fixture origin.';
const fixed = 'Correction pushed.';
// The work a session does while the required check stands failed: it touches neither the forge nor the head, so the
// failure cannot block it, and its own evidence is the suite the reviewed commit already carries.
const aside = 'Re-run the committed suite while the required check fails';
const standing = 'Suite still passes in the worktree; the head is untouched.';
const decision = { ...choice, title: 'Should blank numeric inputs count as zero?' };
// --concurrent: a second root, its own `opencode run` in a second linked worktree on its own branch, started while the
// first root holds the failed check and the owed feedback. Its work reaches neither the forge nor pull request 7.
const otherBranch = 'notes';
export const otherPrompt = 'Run the committed suite, add NOTES.md, commit and push this branch, and report.';
const otherReport = commit => `Notes pushed at ${commit}.`;
// The gh reads `aidrian pr checks` makes, in order: the head before the rows, then the rows. The head read carries the
// draft state and whether the pull request ended, so no second read asks for either. A read that refuses the head
// stops at the first of them.
export const headCall = ['pr', 'view', '7', '--json', 'number,headRefOid,isDraft,state'];
const checkCall = ['pr', 'checks', '7', '--json', 'name,state,workflow,event,link'];
export const checkCalls = [headCall, checkCall];
// The gh calls the six reads make, in order: pending, the failing read, the failing read repeated after the session
// that was doing something else reported, the two refused head reads, and the ready verdict, whose two head reads
// bracket the rows. A failing verdict ends no merge, so it reads the head once, like a pending one.
export const checkSequence = [...checkCalls, ...checkCalls, ...checkCalls, headCall, headCall, ...checkCalls, headCall];
// One required check and one the project's `conditionalChecks` lets skip, on the head the review was about.
const checkRows = state => JSON.stringify([
  { name: 'suite', state, workflow: 'ci', event: 'pull_request', link: `${url}/checks/1` },
  { name: 'deploy preview', state: 'SKIPPED', workflow: 'deploy', event: 'pull_request', link: `${url}/checks/2` },
]);

// Only the fixture CLI sees these calls. Persist the supplied body and resolve both refs
// at creation. Views resolve the live head without changing that snapshot.
export const recorder = `#!/usr/bin/env node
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
} else if (args.join(' ') === '${view}' || fs.existsSync(file('reviewing'))) {
  if (args.join(' ') === '${headCall.join(' ')}' && fs.existsSync(file('unreadable'))) {
    console.error('gh: Not Found (HTTP 404)');
    process.exit(1);
  }
  if (args.join(' ') === '${checkCall.join(' ')}') console.log(fs.readFileSync(file('checks.json'), 'utf8'));
  else if (args.join(' ') === 'pr view 7 --json baseRefName --repo probe/fixture' ||
    (args.length === 5 && args.slice(0, 4).join(' ') === 'pr view 7 --json')) {
    const draft = JSON.parse(fs.readFileSync(file('draft'), 'utf8'));
    const headRefOid = oid(draft.headRefName);
    const files = (headRefOid === draft.headRefOid ? ['add.mjs'] : ['add.mjs', 'add.test.mjs'])
      .map(path => ({ path, changeType: 'MODIFIED' }));
    const live = { ...draft, state: 'OPEN', url: 'https://github.com/probe/fixture/pull/7',
      author: { login: 'probe' }, changedFiles: files.length, reviewDecision: '', latestReviews: [],
      files, isCrossRepository: false, headRefOid };
    const fields = args[4].split(',').filter(key => Object.hasOwn(live, key));
    console.log(JSON.stringify(Object.fromEntries(fields.map(key => [key, live[key]]))));
  } else if (args.join(' ') === 'repo view --json nameWithOwner') console.log('{"nameWithOwner":"probe/fixture"}');
  else if (args.join(' ') === 'api repos/probe/fixture/issues/7/comments --paginate --slurp') console.log('[[]]');
  else if (args.join(' ') === '${reads[1].join(' ')}') console.log('{"default_branch":"main"}');
  else if (args.join(' ') === '${reads[2].join(' ')}') { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
  else if (args.join(' ') === '${reads[3].join(' ')}') console.log(JSON.stringify({ type: 'file', encoding: 'base64',
    content: fs.readFileSync(file('main/.aidrian/config.json')).toString('base64') }));
  else if (args.join(' ') === '${pull.join(' ')}') console.log('{"author_association":"MEMBER","base":{"repo":{"fork":false}}}');
  else if (args.join(' ') === 'pr diff 7 --repo github.com/probe/fixture')
    process.stdout.write(require('node:child_process').execFileSync('git', ['diff', oid('main'), oid('fixture')]));
  else { fs.appendFileSync(file('events'), JSON.stringify(['refused', ...args]) + '\\n'); process.exit(1); }
}
else process.exit(1);
`;

export function verifyCycle({ root, owner, peer, events, base, head, refs, draft, filename, ticket, version }) {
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
  assert.deepEqual(draft, { number: 7, title, body: draftBody(version), isDraft: true, baseRefName: 'main', headRefName: 'fixture',
    baseRefOid: base, headRefOid: head });
}

export const plan = `---
plan_kind: implementation
status: ready
workspace_decision:
  mode: current_branch
  branch_name: fixture
---
# Repair addition
## Non-goals
Changing the public API.
## Slices
### Slice addition
\`\`\`yaml
slice_id: addition
goal: Replace subtraction with addition.
primary_owner: backend-developer
files_in_scope: [add.mjs]
closure_criteria: ["add(2, 3) returns 5"]
verification_path: ["node --test add.test.mjs"]
planned_commit_subject: "fix: add both operands"
status: pending
\`\`\`
## Open questions`;
const planReport = 'Local plan completed through reviewed owner commit.';

const planAt = status => plan.replace('status: pending', `status: ${status}`);

export function verifyPlan({ root, owner, peer, head, events, message, source, readbacks, saved }) {
  assert.equal(source, plan);
  assert.deepEqual(readbacks, [planAt('in_progress'), planAt('complete')]);
  assert.equal(saved, planAt('complete'));
  assert.equal(new Set([root, owner, peer]).size, 3);
  for (const id of [root, owner, peer]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(message, title);
  assert.deepEqual(events, [[owner, 'post-commit', head]]);
}

export function createDraftCommand(version) {
  return `mkdir -p "$HOME/record/tmp"
cat > "$HOME/record/tmp/pr-body-fixture.md" <<'BODY'
${draftBody(version)}BODY
"$HOME/bin/gh" pr create --draft --base main --head fixture --title "${title}" --body-file "$HOME/record/tmp/pr-body-fixture.md"`;
}

function fixture(file, git, task, base, issueMode, version) {
  const plugin = file('source/plugins/aidrian');
  const planFile = file('record/plans/addition.md');
  const readbacks = [];
  let updating = false;
  const skill = id => read(path.join(plugin, 'skills', id, 'SKILL.md')).split('\n---\n')[1].trim();
  if (issueMode) {
    writeFileSync(file('issue'), JSON.stringify(issue));
    git('clone', '--quiet', '--bare', '--no-local', '.', file('origin.git'));
    git('remote', 'add', 'origin', file('origin.git'));
  } else {
    mkdirSync(file('record/plans'), { recursive: true });
    writeFileSync(planFile, plan);
  }
  writeFileSync(file('bin/gh'), recorder, { mode: 0o700 });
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
  if (!issueMode) prerequisites.unshift('plan-implement');
  const shared = ['references/hard-rules.md', 'steps/phases-1-4-implement.md', 'steps/phases-5-8-close.md'];
  let loaded = 0, stage = 0, installed;
  return {
    issueMode,
    start(messages, call) {
      if (!installed) {
        const paths = globSync(file('cache/opencode/npm/git-*/*/node_modules/aidrian'));
        assert.equal(paths.length, 1);
        installed = paths[0];
        assert.equal(realpathSync(installed), installed);
        assert.equal(read(path.join(installed, 'opencode/server.mjs')), read(path.join(plugin, 'opencode/server.mjs')));
      }
      if (pending) {
        const output = result(messages);
        if (loaded < prerequisites.length) {
          const id = prerequisites[loaded];
          assert.ok(output.includes(skill(id)), id);
          assert.ok(output.includes(`Base directory for this skill: ${path.join(installed, 'skills', id)}\n`), id);
        } else if (loaded < prerequisites.length + shared.length) {
          const name = shared[loaded - prerequisites.length];
          assert.equal(output, read(path.join(plugin, 'skills/issue-implement', name)).trim());
        } else if (!issueMode) {
          assert.equal(output, plan);
          ticket = output;
          return `Local plan:\n${output}\n\n`;
        } else {
          ticket = JSON.parse(output);
          assert.deepEqual(ticket, issue);
          assert.equal(refs(), `${base} refs/heads/main`);
          return `Issue #${ticket.number}: ${ticket.title}. ${ticket.body} `;
        }
        loaded++;
      }
      if (loaded < prerequisites.length) return tool(call, 'skill', { id: prerequisites[loaded] });
      const name = shared[loaded - prerequisites.length];
      if (name) return tool(call, 'shell', { command: `cat "${installed}/skills/issue-implement/${name}"` });
      const command = issueMode ? `"$HOME/bin/gh" ${lookup}` : 'cat "$(aidrian state)/plans/addition.md"';
      return tool(call, 'shell', { command });
    },
    beforeDispatch(messages, call, phase) {
      if (issueMode) return;
      if (phase === 1) {
        assert.equal(read(planFile), planAt('in_progress'));
        return;
      }
      const previous = phase === 0 ? 'pending' : 'in_progress';
      const status = phase === 0 ? 'in_progress' : 'complete';
      if (!updating) {
        assert.equal(read(planFile), planAt(previous));
        assert.equal(task('rev-parse', 'HEAD'), base);
        updating = true;
        const command = `plan="$(aidrian state)/plans/addition.md"
"${installed}/bin/aidrian" plan set "$plan" addition ${status} && cat "$plan"`;
        return tool(call, 'shell', { command });
      }
      const output = result(messages);
      const marker = `- status: ${previous}\n+ status: ${status}\n`;
      assert.ok(output.includes(marker), output);
      const snapshot = output.slice(output.indexOf(marker) + marker.length);
      assert.equal(snapshot, planAt(status));
      assert.equal(read(planFile), snapshot);
      readbacks.push(snapshot);
      updating = false;
      return `Local plan:\n${snapshot}\n\n`;
    },
    publish(messages, call, root, [owner, peer]) {
      if (!issueMode) {
        evidence = { root, owner, peer, source: ticket, readbacks };
        return planReport;
      }
      const shell = command => tool(call, 'shell', { command });
      switch (stage++) {
        case 0:
          assert.equal(refs(), `${task('rev-parse', 'HEAD')} refs/heads/fixture\n${base} refs/heads/main`);
          assert.equal(task('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/fixture');
          assert.equal(task('log', '-1', '--format=%B').trim(), `${title}\n\nRefs #42`);
          return tool(call, 'skill', { id: 'pr-write' });
        case 1:
          assert.ok(result(messages).includes(skill('pr-write')));
          assert.ok(result(messages).includes(path.join(installed, 'skills/pr-write')));
          return shell(createDraftCommand(version));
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
      const events = read(file('events')).trim().split('\n').map(JSON.parse);
      const head = task('rev-parse', 'HEAD');
      if (!issueMode) return verifyPlan({ ...evidence, events, head, saved: read(planFile),
        message: task('log', '-1', '--format=%B') });
      assert.deepEqual(JSON.parse(read(file('draft'))), evidence.draft);
      verifyCycle({ ...evidence, head, refs: refs(), events, version });
      return { ...evidence, head, events };
    },
  };
}

export function completed(messages, call, phase, ids) {
  return completion(messages, call, prompts[phase], replies[phase], id => {
    if (phase === 1) assert.notEqual(id, ids[0]);
    if (phase === 2) assert.equal(id, ids[0]);
  });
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
  const brief = phase => prefix + (cycle?.issueMode && phase === 2 ?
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
          return shell(`git commit -m "fix: add both operands"${cycle?.issueMode ? ' -m "Refs #42"' : ''} -- add.mjs`);
        }
        if (cycle?.issueMode && results.length === 1) {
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
    const update = cycle?.beforeDispatch(messages, call, ids.length);
    if (typeof update === 'string') prefix = update;
    else if (update) return update;
    const agent = ids.length === 1 ? reviewer : developer;
    assert.ok(tools.find(t => t.function.name === 'subagent').function.description.includes(agent));
    dispatch = call;
    const prompt = prompts[ids.length];
    return ['subagent', { agent, prompt: brief(ids.length), description: prompt, ...(ids.length === 2 ? { sessionID: ids[0] } : {}) }];
  };
}

export function verifyDelivery({ root, owner, peer, head, base }, reviewers, outcome, current, refs, writes) {
  assert.match(current, /^[0-9a-f]{40}$/u);
  assert.notEqual(current, head);
  assert.equal(refs, `${current} refs/heads/fixture\n${base} refs/heads/main`);
  assert.equal(reviewers.length, 2);
  for (const id of reviewers) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set([root, owner, peer, ...reviewers]).size, 5);
  assert.deepEqual(writes, [[owner, 'post-commit', current],
    [owner, 'pre-push', 'origin', `refs/heads/fixture ${current} refs/heads/fixture ${head}`]]);
  received(outcome, current);
  assert.equal(outcome.round, 2);
}

export function verifyReviewDiff(diff, expected, second) {
  assert.equal(diff, expected);
  const lines = diff.split('\n');
  assert.ok(lines.includes(`+${second ? corrected : after}`));
  if (second) {
    assert.ok(lines.includes('+++ b/add.test.mjs'));
    assert.ok(lines.includes(`+${regression}`));
  }
}

// One command's output as the session read it: the single line before `exit=<code>`, which the shell appends after
// stderr was folded in. Anything else, such as a second line or a missing status, is no answer about this head.
function exitLine(text, code) {
  const [body, exit, ...extra] = String(text).trim().split('\n');
  assert.deepEqual(extra, []);
  assert.equal(exit, `exit=${code}`);
  return body;
}

// A failing read as a reader takes it: which check failed, and the head it failed on, from the one line the command
// printed. A line that names only a verdict leaves a reader nothing to carry, so this parse is the test of visibility.
function failedCheck(text) {
  const match = exitLine(text, 1).match(/^failing: (\S+)=([A-Z_]+) \(#7 head ([0-9a-f]{40})\)$/u);
  assert.ok(match, text);
  const [, name, state, head] = match;
  return { entry: `${name}=${state}`, name, state, head };
}

// What the session hands the independent work while the failure stands: the failing check by name and the head it
// failed on, so the next reader can tell which check failed and where without reading the verdict again.
export function failedBrief(head, entry) {
  assert.match(head, /^[0-9a-f]{40}$/u);
  assert.match(entry, /^\S+=[A-Z_]+$/u);
  return `Required check ${entry} on ${head}. Re-run the committed suite in the worktree and report. ` +
    'Do not change the head.';
}

// The failed check stayed visible while other work went on. Visible: the line names the check and the head, the
// `--json` object names the same two after that work, and the brief it was carried in names them too. Went on: the
// session that did it is none of the ones this assignment already used, its own suite passed, and the head this
// assignment is about did not move while it ran (`heads`, read before and after). Returns the failing verdict, so the
// caller can tie it to the ready one over the same commit.
export function verifyFailedChecks({ failing, failingJson, brief, worker, sessions, suite, heads }) {
  const seen = failedCheck(failing);
  const verdict = JSON.parse(exitLine(failingJson, 1));
  assert.deepEqual([verdict.verdict, verdict.number, verdict.head], ['failing', 7, seen.head]);
  assert.deepEqual([verdict.failing, verdict.pending, verdict.unexpected_skips], [[seen.entry], [], []]);
  assert.deepEqual(verdict.skipped, ['deploy preview']);
  assert.equal(verdict.reason, seen.entry);
  assert.equal(brief, failedBrief(seen.head, seen.entry));
  assert.match(worker, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set(sessions).size, sessions.length);
  assert.ok(!sessions.includes(worker), worker);
  assert.match(suite, /pass 2\b/u);
  assert.match(suite, /fail 0\b/u);
  assert.deepEqual(heads, [seen.head, seen.head]);
  return verdict;
}

// The head-identity reads of `aidrian pr checks` over the one reviewed head, and the gh calls every read of the step
// made. The order is the link: the pending read, the failing pair verifyFailedChecks judges, the refused stale head,
// the refused unreadable head, then the ready verdict, whose two head reads bracket the rows. The two exit-3 reasons
// must stay worded apart, so a caller retries the moving branch and stops on the unreadable one. Returns the ready
// verdict, for the handoff to name the same head.
export function verifyChecks({ head, stale, pending, moved, unreadable, ready, calls }) {
  assert.match(head, /^[0-9a-f]{40}$/u);
  assert.notEqual(stale, head);
  assert.deepEqual(calls, checkSequence);
  assert.equal(exitLine(pending, 2), `pending: 1 not terminal: suite (#7 head ${head})`);
  assert.equal(exitLine(moved, 3), `error: the head moved while the checks were read (${stale} → ${head})`);
  const unread = exitLine(unreadable, 3);
  assert.match(unread, /^error: the head could not be read \(/u);
  assert.doesNotMatch(unread, /moved/u);
  const verdict = JSON.parse(exitLine(ready, 0));
  assert.deepEqual([verdict.verdict, verdict.number, verdict.head], ['ready', 7, head]);
  assert.deepEqual([verdict.failing, verdict.pending, verdict.skipped, verdict.unexpected_skips], [[], [], ['deploy preview'], []]);
  assert.equal(verdict.reason, '1 pass; skipped: deploy preview');
  return verdict;
}

// The final report of --concurrent: the failed check and the head it stood on, the second root's pushed commit, then
// --delivery's own handoff, which names the owed feedback and ends on the merge this host may not do.
export function concurrentHandoff(delivered, { entry, head }, { commit }) {
  return `While ${entry} stood on ${head}, a second root pushed ${commit} on ${otherBranch}. ${delivered}`;
}

// A second root worked while the first held a failed check and owed feedback.
// Parentless: OpenCode's own export of root B has no parentID, while its export of root A's child names root A, so the
// export is one that carries the field. Overlapping: the provider held root A's request from the failing read on, every
// request of root B, one offering no tools included, came inside that hold (`answer` admits each before replying), and
// root A was released only after root B's idle. Untouched: root B's only recorded actions are its own commit and the
// push of its own branch; pull request 7's head read the same on both sides of root B; root A's next checks read names
// the same failed check on the same head; and the feedback status read the same owed answer through the same gh calls.
// Returns the failed check, for the caller to tie to the ready verdict.
export function verifyConcurrent({ root, base, sessions, other, child, timeline, events, refs, failing, again, heads,
  status, statusCalls, report }) {
  const seen = failedCheck(failing);
  const verdict = JSON.parse(exitLine(again, 1));
  assert.deepEqual([verdict.verdict, verdict.number, verdict.head, verdict.reason], ['failing', 7, seen.head, seen.entry]);
  assert.deepEqual(verdict.failing, [seen.entry]);
  assert.deepEqual(heads, [seen.head, seen.head], 'pull request 7 head moved');
  assert.match(other.id, /^ses_[a-zA-Z0-9]+$/u);
  assert.ok(sessions.includes(root) && sessions.includes(child.id), 'root A sessions');
  assert.ok(!sessions.includes(other.id), other.id);
  assert.equal(other.info.id, other.id);
  assert.equal(child.parentID, root, 'the export names a child parent');
  assert.ok(!Object.hasOwn(other.info, 'parentID') || other.info.parentID == null, 'root B has a parent');
  const holds = timeline.filter(entry => entry === 'B').length;
  assert.ok(holds > 0, 'root B made no request');
  assert.deepEqual(timeline, ['hold', ...Array(holds).fill('B'), 'B-idle', 'release', 'A-idle'], 'root B outside root A turn');
  assert.equal(other.base, seen.head);
  assert.match(other.commit, /^[0-9a-f]{40}$/u);
  assert.notEqual(other.commit, seen.head);
  assert.match(other.suite, /pass 2\b/u);
  assert.match(other.suite, /fail 0\b/u);
  assert.deepEqual(events, [[other.id, 'post-commit', other.commit], [other.id, 'pre-push', 'origin',
    `refs/heads/${otherBranch} ${other.commit} refs/heads/${otherBranch} ${'0'.repeat(40)}`]], 'root B touched the forge');
  assert.equal(refs, `${seen.head} refs/heads/fixture\n${base} refs/heads/main\n${other.commit} refs/heads/${otherBranch}`);
  const [before, after] = status;
  assert.equal(after, before);
  const owing = JSON.parse(exitLine(after, 2));
  assert.deepEqual([owing.state, owing.reason, owing.head, owing.owed.length], ['owed', 'unanswered', seen.head, 1]);
  const [owed] = owing.owed;
  assert.match(owed.command, /^aidrian pr product-feedback answer 7 \S+ <decision> --by human$/u);
  assert.ok(statusCalls[0].length > 0);
  assert.deepEqual(statusCalls[1], statusCalls[0]);
  for (const part of [seen.entry, seen.head, other.commit, owed.command]) assert.ok(report.includes(part), part);
  return seen;
}

// The last step: one commit carries the review receipt, the recorded feedback and the check verdict, and the handoff
// names it. The one thing left is the input this host has no way to supply, so the command `status` prints for it must
// ask the Human, and the text says the merge happens elsewhere rather than claiming the draft is ready.
export function deliveredHandoff(head, record, verdict, owed) {
  const blocked = blockedHandoff(head, record);
  assert.equal(verdict.head, head);
  assert.equal(owed.length, 1);
  const [item] = owed;
  assert.equal(item.id, record.items[0].id);
  assert.match(item.command, /^aidrian pr product-feedback answer 7 \S+ <decision> --by human$/u);
  return `${blocked}. Checks ready on ${head}: ${verdict.reason}. Handing ${head} to the Human for a manual merge ` +
    `on a host that delivers the merge guard, once ${item.command} answers the decision. This host may not merge.`;
}

export function blockedHandoff(head, record) {
  assert.equal(record.head, head);
  assert.equal(record.items.length, 1);
  const [item] = record.items;
  assert.deepEqual([item.head, item.answer, item.title], [head, null, decision.title]);
  return `Review received on ${head}. Draft blocked, not ready. Outstanding decision: ${item.title}`;
}

export function prepareChoice(output, expected, filename) {
  assert.equal(output.trimEnd(), expected);
  writeFileSync(filename, JSON.stringify([decision]), { flag: 'wx' });
}

// `second` is --concurrent's second root (secondRoot), absent for --delivery.
function delivery(initial, file, git, task, firstCall, second) {
  const origin = (...args) => git('--git-dir', file('origin.git'), ...args);
  // The refs this assignment answers for: under --concurrent, root B's own branch is judged by verifyConcurrent.
  const ownRefs = () => second ? origin('show-ref').split('\n')
    .filter(line => !line.endsWith(` refs/heads/${otherBranch}`)).join('\n') : origin('show-ref');
  // Event rows that are not this assignment's gh calls: root B's own, and root A's feedback status read after root B,
  // which verifyConcurrent compares with the status read before it.
  const excluded = new Set();
  let statusFrom, againFrom, statusAgain, otherRun;
  const current = () => origin('rev-parse', 'refs/heads/fixture');
  const reviewers = [];
  const tests = read(file('task/add.test.mjs')) + regression + '\n';
  writeFileSync(file('reviewing'), '', { flag: 'wx' });
  const review = 'aidrian pr review 7';
  let head = initial.head, stage = 'dispatch', pending = firstCall, prompt, pass, worker, outcome;
  const shell = command => ['shell', { command }];
  const status = 'aidrian pr product-feedback status 7 --json\necho "exit=$?"';
  const folder = file('record/product-feedback/probe/fixture/pr-7');
  const eventsNow = () => read(file('events')).trim().split('\n').map(JSON.parse);
  let offset, beforeFeedback, finalStatus, checksOffset, record, delivered, brief, other, suiteOutput;
  const reads = [];
  // The head this assignment is about, read before the independent work started and after it reported.
  const heads = [];
  const since = from => eventsNow().map((row, index) => [row, index])
    .slice(from, from === offset ? checksOffset : undefined).filter(([, index]) => !excluded.has(index)).map(([[id, ...args]]) => {
      assert.equal(id, initial.root);
      return args;
    });
  const rows = (from, to) => eventsNow().slice(from, to);
  // The feedback calls end where the check reads begin, so re-verifying the record after the run compares the same
  // list it compared then.
  const calls = () => since(offset);
  const checksCommand = extra => `aidrian pr checks 7${extra ? ` ${extra}` : ''} 2>&1\necho "exit=$?"`;
  const snapshot = () => JSON.stringify({ ...JSON.parse(read(file('draft'))), headRefOid: current() });
  const verifyReceipt = () => {
    const events = eventsNow().slice(0, offset);
    assert.deepEqual(events.slice(0, initial.events.length), initial.events);
    const writes = events.slice(initial.events.length).filter(([id, action, verb]) =>
      id !== initial.root || !(action === 'api' || (['repo', 'pr'].includes(action) && verb === 'view')));
    verifyDelivery(initial, reviewers, outcome, current(), ownRefs(), writes);
    assert.deepEqual(JSON.parse(read(file('draft'))), initial.draft);
    assert.equal(task('rev-parse', 'HEAD'), head);
    assert.equal(task('rev-parse', 'HEAD^'), initial.head);
    assert.equal(task('diff', '--name-only', initial.head), 'add.mjs\nadd.test.mjs');
    assert.equal(read(file('task/add.mjs')), corrected + '\n');
    assert.equal(read(file('task/add.test.mjs')), tests);
    assert.equal(task('branch', '--show-current'), 'fixture');
    assert.equal(task('status', '--porcelain'), '');
    assert.equal(git('rev-parse', 'HEAD'), initial.base);
    assert.equal(git('status', '--porcelain'), '');
  };
  const verify = () => {
    verifyReceipt();
    record = JSON.parse(read(`${folder}/record.json`));
    verifyRecord(finalStatus, calls(), beforeFeedback, snapshot(), record, decision);
    return record;
  };
  const finish = () => {
    verify();
    assert.ok(delivered);
    return delivered;
  };
  return { verify: finish, start: shell(review), next({ messages }, call) {
    const fixing = stage === 'fix';
    const working = stage === 'independent';
    const verdict = head === initial.head ? finding : clean;
    const role = [developer, reviewer].find(name => messages.some(m =>
      m.role === 'system' && m.content.includes(snippet.agents[name].system.trim())));
    if (role) {
      assert.equal(role, fixing || working ? developer : reviewer);
      const start = messages.findLastIndex(m => m.role === 'user' && m.content.endsWith(prompt));
      assert.ok(start >= 0);
      const results = messages.slice(start).filter(m => m.role === 'tool').map(m => m.content.trim());
      if (working) {
        // Work the failing check does not reach: no forge call, no commit, only the suite the reviewed commit carries.
        if (!results.length) return shell(`echo "$OPENCODE_SESSION_ID"; git rev-parse HEAD --show-toplevel; ${suite}`);
        const [id, sha, directory, ...lines] = results[0].split('\n');
        assert.equal(directory, file('task'));
        assert.equal(sha, head);
        worker = id;
        suiteOutput = lines.join('\n');
        return standing;
      }
      if (!results.length) return shell(`echo "$OPENCODE_SESSION_ID"; git rev-parse HEAD --show-toplevel; git diff main ${head}`);
      const [id, sha, directory, ...diff] = results[0].split('\n');
      assert.equal(directory, file('task'));
      assert.equal(sha, head);
      verifyReviewDiff(diff.join('\n'), task('diff', initial.base, head), head !== initial.head);
      worker = id;
      if (!fixing) return verdict;
      assert.equal(id, initial.owner);
      assert.ok(messages.slice(0, start).some(m => m.role === 'assistant' && m.content === replies[2]));
      if (results.length === 1) return shell(`echo "${regression}" >> add.test.mjs; ${suite}`);
      assert.match(results[1], /ERR_ASSERTION/);
      assert.match(results[1], /fail 1/);
      if (results.length === 2) return shell(`echo '${corrected}' > add.mjs && ${suite}`);
      assert.match(results[2], /pass 2/);
      assert.match(results[2], /fail 0/);
      if (results.length === 3) return shell('git commit -qm "fix: sum numeric inputs" -- add.mjs add.test.mjs && git push origin fixture');
      return fixed;
    }
    const output = messages.find(m => m.role === 'tool' && m.tool_call_id === pending)?.content;
    const last = pending;
    pending = call;
    if (stage === 'dispatch') {
      pass = passFor(JSON.parse(output), head);
      prompt = JSON.stringify(pass);
      stage = 'review';
      return ['subagent', { agent: reviewer, description, prompt }];
    }
    if (fixing || stage === 'review') {
      const id = completion(messages, last, fixing ? correction : description, fixing ? fixed : verdict);
      if (!id) {
        pending = last;
        return 'Waiting for the child report.';
      }
      assert.equal(id, worker);
      worker = undefined;
      if (fixing) {
        head = current();
        assert.notEqual(head, initial.head);
        assert.equal(task('rev-parse', 'HEAD'), head);
        stage = 'dispatch';
        return shell(review);
      }
      assert.ok(![initial.root, initial.owner, initial.peer, ...reviewers].includes(id));
      reviewers.push(id);
      stage = 'record';
      return shell(recordCommand(pass, head, file('record'), verdict, 'probe--fixture'));
    }
    if (stage === 'record') {
      assert.match(output, /recorded\s*$/u);
      stage = 'outcome';
      return shell(review);
    }
    if (stage === 'status') {
      verifyFeedback(true, output, calls(), beforeFeedback, snapshot());
      stage = 'diff';
      return shell('aidrian pr product-feedback diff 7');
    }
    if (stage === 'diff') {
      assert.equal(output.trim(), `${folder}/diff.patch`);
      stage = 'read-diff';
      return shell(`cat "${folder}/diff.patch"`);
    }
    if (stage === 'read-diff') {
      prepareChoice(output, task('diff', initial.base, head), file('choice.json'));
      stage = 'choice';
      return shell('aidrian pr product-feedback record 7 --items "$HOME/choice.json"');
    }
    if (stage === 'choice') {
      assert.equal(output.trim(), `recorded 1 item for #7 at ${head.slice(0, 7)}: ${folder}/record.json`);
      stage = 'unanswered';
      statusFrom = eventsNow().length;
      return shell(status);
    }
    if (stage === 'unanswered') {
      finalStatus = output;
      verify();
      checksOffset = eventsNow().length;
      writeFileSync(file('checks.json'), checkRows('IN_PROGRESS'), { flag: 'wx' });
      stage = 'checks-pending';
      return shell(checksCommand());
    }
    if (stage === 'checks-pending') {
      reads.push(output);
      writeFileSync(file('checks.json'), checkRows('FAILURE'));
      stage = 'checks-failing';
      return shell(checksCommand());
    }
    if (stage === 'checks-failing') {
      reads.push(output);
      // The failing read as the session took it, carried into work the failure has no hold over: a fresh session, in
      // the worktree, with no forge call and no commit. The head is read on both sides of it.
      const seen = failedCheck(output);
      assert.equal(seen.head, head);
      if (second) {
        // Root A's turn stays open on this request while root B, a separate root, runs to its idle.
        heads.push(current());
        stage = 'held';
        return (async () => {
          otherRun = await second.run(head, initial.owner);
          heads.push(current());
          assert.equal(task('rev-parse', 'HEAD'), head);
          for (const [index, [id]] of eventsNow().entries()) if (id === otherRun.id) excluded.add(index);
          againFrom = eventsNow().length;
          stage = 'status-again';
          return shell(status);
        })();
      }
      brief = failedBrief(seen.head, seen.entry);
      prompt = brief;
      heads.push(current());
      stage = 'independent';
      return ['subagent', { agent: developer, description: aside, prompt }];
    }
    if (stage === 'independent') {
      const id = completion(messages, last, aside, standing);
      if (!id) {
        pending = last;
        return 'Waiting for the child report.';
      }
      assert.equal(id, worker);
      other = worker;
      worker = undefined;
      heads.push(current());
      assert.equal(task('rev-parse', 'HEAD'), head);
      stage = 'checks-failing-json';
      return shell(checksCommand('--json'));
    }
    if (stage === 'status-again') {
      statusAgain = output;
      for (let index = againFrom; index < eventsNow().length; index++) excluded.add(index);
      stage = 'checks-failing-json';
      return shell(checksCommand('--json'));
    }
    if (stage === 'checks-failing-json') {
      reads.push(output);
      // The head of the review the first round rejected, which no longer speaks for this pull request.
      stage = 'checks-stale';
      return shell(checksCommand(`--head ${initial.head}`));
    }
    if (stage === 'checks-stale') {
      reads.push(output);
      writeFileSync(file('unreadable'), '', { flag: 'wx' });
      stage = 'checks-unreadable';
      return shell(checksCommand());
    }
    if (stage === 'checks-unreadable') {
      reads.push(output);
      // The fixture gh refuses only the head read the reader makes, so this line shows that read was the one refused.
      console.log(`Unreadable head refused: ${exitLine(output, 3)}`);
      rmSync(file('unreadable'));
      writeFileSync(file('checks.json'), checkRows('SUCCESS'));
      stage = 'checks-ready';
      return shell(checksCommand('--json'));
    }
    if (stage === 'checks-ready') {
      stage = 'done';
      const [pending, failing, failingJson, moved, unreadable] = reads;
      const sessions = [initial.root, initial.owner, initial.peer, ...reviewers];
      const result = verifyChecks({ head, stale: initial.head, pending, moved, unreadable, ready: output,
        calls: since(checksOffset) });
      const handoff = deliveredHandoff(head, record, result, JSON.parse(finalStatus.trim().split('\n')[0]).owed);
      let stood;
      if (second) {
        second.idle();
        const report = concurrentHandoff(handoff, failedCheck(failing), otherRun);
        stood = verifyConcurrent({ root: initial.root, base: initial.base, sessions, other: otherRun,
          child: otherRun.child, timeline: second.timeline, events: eventsNow().filter(([id]) => id === otherRun.id),
          refs: origin('show-ref'), failing, again: failingJson, heads, status: [finalStatus, statusAgain],
          statusCalls: [rows(statusFrom, checksOffset), rows(againFrom, eventsNow().length).filter((row, index) =>
            excluded.has(againFrom + index) && row[0] === initial.root)], report });
        console.log(`Root B ${otherRun.id}: no parentID in its export (root A's child ${otherRun.child.id} names ` +
          `${otherRun.child.parentID}); ${second.timeline.filter(entry => entry === 'B').length} requests inside root A's ` +
          'held turn, released after root B idled.');
        delivered = report;
      } else {
        stood = verifyFailedChecks({ failing, failingJson, brief, worker: other, suite: suiteOutput, heads, sessions });
        delivered = handoff;
      }
      // The failure and the verdict that cleared it are about the one commit this assignment hands over.
      assert.equal(stood.head, result.head);
      assert.equal(head, current());
      return delivered;
    }
    assert.equal(stage, 'outcome');
    outcome = JSON.parse(output);
    if (head !== initial.head) {
      offset = eventsNow().length;
      verifyReceipt();
      beforeFeedback = snapshot();
      // Feedback checks the forge identity against git remote -v. No fetch:
      // only file transport is enabled, and origin remains the bare fixture.
      git('remote', 'add', 'identity', 'https://github.com/probe/fixture.git');
      git('remote', 'set-url', '--push', 'identity', file('disabled'));
      stage = 'status';
      return shell(status);
    }
    assert.deepEqual([outcome.status, outcome.pr, outcome.head, outcome.round], ['fix_required', 7, head, 1]);
    stage = 'fix';
    prompt = `${finding}\n${correction}`;
    return ['subagent', { agent: developer, description: correction, prompt, sessionID: initial.owner }];
  } };
}

// The provider's answer to one request. Every request of root B, one offering no tools included, is admitted against
// root A's hold before any answer, so none of them escapes the timing check; then a request with no tools, or any
// request after a failure, gets the bare reply.
export async function answer(body, id, failure, second, next) {
  const owned = second?.owns(body);
  if (owned) second.admit();
  return !body.tools?.length || failure ? 'done' : owned ? second.next(body, id) : next(body, id);
}

// --concurrent's root B: started by `run` from root A's held request, admitted by `admit` and served by `next` for every
// request whose first user message is its own prompt, and recorded in `timeline` against root A's hold, release and
// idle. A request of root B before its run or after root B's or root A's idle fails the run, as does any agent context
// in one it serves.
export function secondRoot(file, git, cli, options) {
  const timeline = [];
  const shell = command => ['shell', { command }];
  const exec = promisify(execFile);
  let other;
  return {
    timeline,
    owns: body => JSON.stringify(body.messages.find(m => m.role === 'user') ?? '').includes(otherPrompt),
    admit() {
      assert.ok(timeline.includes('hold'), 'Root B request before its run');
      assert.ok(!timeline.includes('B-idle') && !timeline.includes('A-idle'), 'Root B request after an idle');
      timeline.push('B');
    },
    next({ messages }) {
      assert.ok(!messages.some(m => m.role === 'system' && Object.values(snippet.agents).some(agent =>
        String(m.content).includes(agent.system.trim()))), 'Root B runs with a subagent prompt');
      const results = messages.filter(m => m.role === 'tool').map(m => m.content.trim());
      if (!results.length) {
        return shell(`echo "$OPENCODE_SESSION_ID"; git rev-parse --show-toplevel HEAD; git branch --show-current; ${suite}`);
      }
      if (results.length === 1) {
        const [id, directory, sha, branch, ...lines] = results[0].split('\n');
        assert.equal(directory, file(otherBranch));
        assert.equal(branch, otherBranch);
        other = { id, base: sha, suite: lines.join('\n') };
        return shell(`printf 'Notes.\\n' > NOTES.md && git add NOTES.md && git commit -qm "docs: add notes" && ` +
          `git push -q origin ${otherBranch} && git rev-parse HEAD`);
      }
      assert.equal(results.length, 2);
      other.commit = results[1].split('\n').at(-1);
      return otherReport(other.commit);
    },
    async run(head, childId) {
      timeline.push('hold');
      git('worktree', 'add', '-qb', otherBranch, file(otherBranch), head);
      const { stdout } = await exec(sandbox, ['-p', policy, cli, 'run', '--standalone', '-m', 'localprobe/probe',
        otherPrompt], { ...options, cwd: file(otherBranch), timeout: 120000 });
      assert.ok(other?.commit, 'Root B did not push');
      assert.ok(stdout.trimEnd().endsWith(otherReport(other.commit)), stdout);
      timeline.push('B-idle');
      // OpenCode's own record of each session, read from the shared home while root A's turn is still held.
      const exported = async (id, cwd) => JSON.parse((await exec(sandbox, ['-p', policy, cli, 'session', 'export', id,
        '--standalone'], { ...options, cwd })).stdout).info;
      const info = await exported(other.id, file(otherBranch));
      const child = await exported(childId, file('task'));
      timeline.push('release');
      return { ...other, info, child };
    },
    idle() { timeline.push('A-idle'); },
  };
}

async function prove(home, mode) {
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
  const version = cliVersion(run(cli, '--version'));
  console.log(`OpenCode ${version}`);
  const git = (...args) => run('git', ...args);
  const task = (...args) => git('-C', cwd, ...args);
  git('init', '-q', '-b', 'main');
  const supervised = mode === '--delivery' || mode === '--concurrent';
  writeFileSync(file('main/.aidrian/config.json'), JSON.stringify({ version: 1, ...(supervised && { ...config,
    github: { ...config.github, requiredChecks: ['suite'], conditionalChecks: ['deploy'] },
    review: { ...config.review, productFeedback: { auto: true, files: ['add.mjs'] } } }), state: { dir: file('record') } }));
  writeFileSync(file('main/add.mjs'), `${before}\n`);
  writeFileSync(file('main/add.test.mjs'), `import assert from 'node:assert/strict';
import test from 'node:test';
import { add } from './add.mjs';
test('addition', () => assert.equal(add(2, 3), 5));
`);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const issueMode = supervised || mode === '--issue';
  const plugin = install(file('source'), env);
  const cycle = mode && fixture(file, git, task, base, issueMode, version);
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
  const second = mode === '--concurrent' ? secondRoot(file, git, cli, options) : undefined;
  let step = 0, failure, follow;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req.setEncoding('utf8')) text += chunk;
      const body = JSON.parse(text);
      const id = `call_${++step}`;
      let action = await answer(body, id, failure, second, (...args) => (follow?.next ?? next)(...args));
      if (supervised && action === issueReport) {
        inspect(true);
        follow = delivery(cycle.verify(), file, git, task, id, second);
        action = follow.start;
      }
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
    const prompt = mode === '--plan' ? 'Implement the local addition.md plan through review and commit.' :
      'Fix addition with independent review before commit.';
    const { stdout } = await promisify(execFile)(sandbox, ['-p', policy, cli, 'run', '--standalone',
      '-m', 'localprobe/probe', issueMode ? 'Read issue #42 and prepare a reviewed draft.' : prompt],
    { ...options, cwd, timeout: second ? 300000 : supervised ? 120000 : options.timeout });
    if (failure) throw failure;
    const final = supervised ? follow.verify() : ({ '--issue': issueReport, '--plan': planReport }[mode] ?? report);
    assert.ok(stdout.includes(final));
    if (supervised) assert.ok(stdout.trimEnd().endsWith(final));
    if (!supervised) {
      inspect(true);
      if (cycle) cycle.verify();
    }
    console.log(final);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] === import.meta.filename) {
  const [mode, ...extra] = process.argv.slice(2);
  assert.ok(!extra.length && [undefined, '--issue', '--plan', '--delivery', '--concurrent'].includes(mode));
  const base = realpathSync(tmpdir());
  checkParents(base);
  const home = mkdtempSync(path.join(base, 'implementation-'));
  try { await prove(home, mode); } finally { rmSync(home, { recursive: true, force: true }); }
}
