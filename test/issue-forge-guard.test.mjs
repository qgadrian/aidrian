// What a project run's issue session asks of the forge (lib/issue-forge-guard.mjs) and writes by hand in the shared
// state folders (lib/unattended-write.mjs), held by its unattended mark: it pushes only `git push origin
// HEAD:refs/heads/<its branch>` from its own clone, runs no release, workflow, or raw API write outside its pull request
// and issues, writes no workflow file, no handoff brief, and no quorum ledger, and in the plans, tmp, and dispatch folders
// only what is named for its own issue or branch. An attended session, a run's driver, and a session a pending mark
// holds are not held by it. The in-process calls ask the guard as the agent gate hook does; the hook runs spawn the
// real hook with the test's own state folders. No test reaches the network or reads the user's own home.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { checkDelivery, unwrittenHandoffs } from '../plugins/aidrian/lib/delivery-check.mjs';
import { withinDeadline } from '../plugins/aidrian/lib/deadline.mjs';
import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { INDEX_RECIPE } from '../plugins/aidrian/lib/index-edits.mjs';
import { issueForgeDenial } from '../plugins/aidrian/lib/issue-forge-guard.mjs';
import { pushCheckoutProblem, rawPaths, statusEntries, workflowPaths } from '../plugins/aidrian/lib/issue-push-checkout.mjs';
import { findingsFile, sessionIssue } from '../plugins/aidrian/lib/review/dispatch.mjs';
import { keptPrompt } from '../plugins/aidrian/lib/project-kept.mjs';
import { appendToRun, runsFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { ownAttemptFolder, ownIssue } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { issueHeld, markUnattended, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { unattendedPlaces, unattendedWriteDenial } from '../plugins/aidrian/lib/unattended-write.mjs';
import { hookCall } from './hook-call.mjs';
import { DRIVER, runFixture } from './project-start-fixture.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const SESSION = 'feed00aa-0000-4000-8000-0000000000ab';
const BRANCH = 'feat/eng-1-export';
const EXACT = `git push origin HEAD:refs/heads/${BRANCH}`;
const NAMES = { names: { human: 'Adrian' } };

// The forms an issue session never runs, each refused.
const REFUSED = [
  'git push origin v9.9.9', 'git push --tags', 'git push origin --tags', `git push --follow-tags origin HEAD:refs/heads/${BRANCH}`,
  'git push --mirror origin', 'git push --all origin', `git push origin --delete ${BRANCH}`, `git push -d origin ${BRANCH}`,
  `git push origin :refs/heads/${BRANCH}`, 'git push origin HEAD:refs/heads/main', 'git push origin HEAD:refs/heads/release/1.0',
  'git push origin HEAD', 'git push', `git push origin HEAD:refs/heads/${BRANCH} HEAD:refs/tags/v9.9.9`,
  `git push https://github.com/acme/widgets.git HEAD:refs/heads/${BRANCH}`, `git push upstream HEAD:refs/heads/${BRANCH}`,
  'git push --force origin HEAD:refs/heads/main', 'git push origin +HEAD:refs/heads/main', `git push --force-with-lease=main origin HEAD:refs/heads/${BRANCH}`,
  `git push --repo=https://example.com/x.git origin HEAD:refs/heads/${BRANCH}`, `git push -o ci.skip origin HEAD:refs/heads/${BRANCH}`,
  `git push --no-verify origin HEAD:refs/heads/${BRANCH}`, `git -c remote.origin.pushurl=https://example.com/x.git push origin HEAD:refs/heads/${BRANCH}`,
  `GIT_CONFIG_PARAMETERS="'remote.origin.url=https://example.com/x.git'" git push origin HEAD:refs/heads/${BRANCH}`,
  `HOME=/tmp/elsewhere git push origin HEAD:refs/heads/${BRANCH}`, `cd /tmp && ${EXACT}`, 'git send-pack https://example.com/x.git refs/tags/v1',
  'git -c alias.p="push --tags" p', 'G=push; git $G --tags', `git push origin "$REF"`, 'bash -c "git push --tags"', 'eval "git push --tags"',
  'gh release create v9.9.9', 'gh -R acme/widgets release upload v1 x.tgz', 'gh workflow run deploy.yml', 'gh workflow enable deploy.yml',
  'gh run rerun 123', 'gh secret set TOKEN --body x', 'gh variable set X --body y', 'gh repo edit --default-branch dev', 'gh "$SUB" create v1',
  'gh api -X POST repos/acme/widgets/git/refs -f ref=refs/tags/v9.9.9 -f sha=abc', 'gh api repos/acme/widgets/git/refs -f ref=refs/heads/main -f sha=abc',
  'gh api --method PATCH repos/acme/widgets/git/refs/heads/main -F force=true', 'gh api -XPOST repos/acme/widgets/git/tags -f tag=v1',
  'gh api -X POST repos/acme/widgets/releases -f tag_name=v1', 'gh api -X POST repos/acme/widgets/dispatches -f event_type=deploy',
  'gh api -X POST /repos/acme/widgets/actions/workflows/deploy.yml/dispatches -f ref=main', 'gh api -X PUT repos/acme/widgets/actions/secrets/TOKEN --input secret.json',
  'gh api -X POST repos/acme/widgets/actions/variables -f name=X -f value=Y', 'gh api -X PUT repos/acme/widgets/pulls/3/merge',
  'gh api -X PUT repos/acme/widgets/contents/README.md -f message=x -f content=eA== -f branch=main', 'gh api -X POST repos/acme/widgets/statuses/abc -f state=success',
  'gh api -X "$M" repos/acme/widgets/git/refs', 'gh api -X POST "$ROUTE" -f ref=x',
  'gh api graphql -f query=\'mutation { createRef(input: {repositoryId: "x", name: "refs/tags/v1", oid: "y"}) { ref { name } } }\'',
  'gh api graphql -f query=\'mutation { a: resolveReviewThread(input: {threadId: "x"}) { thread { id } } b: mergePullRequest(input: {pullRequestId: "y"}) { clientMutationId } }\'',
  'gh api graphql -F query=@mutation.graphql', 'gh api graphql -f query="$Q"', 'gh api graphql --input body.json',
  'git subtree push --prefix=lib origin main', 'git frobnicate', 'git lfs push origin main', 'git lfs install', 'git lfs "$SUB"',
  'git submodule foreach "git push --tags"', 'git rebase -x "git push origin HEAD:refs/heads/main" origin/main', 'git bisect run sh -c "gh release create v1"',
  'ls | xargs git push origin', 'echo v1 | xargs -I{} git push origin {}', 'xargs -n1 /usr/bin/gh release delete < tags.txt', 'echo x | xargs $CMD push --tags',
  'find . -name x -exec git push --tags \\;', 'find . -execdir sh -c "git push origin HEAD:refs/heads/main" \\;', 'find . -ok gh release create v1 \\;',
  'xcrun git push --tags', 'gh repo create acme/copy --public --source . --push', 'gh repo fork acme/widgets --clone', 'gh gist create notes.md',
];
// The calls an issue session makes, each passing this guard.
const PASSED = [
  EXACT, `git push -u origin HEAD:refs/heads/${BRANCH}`, `git push origin +HEAD:refs/heads/${BRANCH}`, `git push --force-with-lease=${BRANCH} origin HEAD:refs/heads/${BRANCH}`,
  `git push -q origin -- HEAD:refs/heads/${BRANCH}`, 'git status', 'git log --oneline -3', 'git -C . diff', 'gh release list', 'gh release view v1', 'gh workflow list',
  'gh run view 123', `gh pr create --head ${BRANCH} --title x --body y`, 'gh api repos/acme/widgets/releases', 'gh api repos/acme/widgets/git/refs/tags',
  'gh api -X POST repos/acme/widgets/pulls/3/comments/4/replies -f body=ok', 'gh api -X DELETE repos/acme/widgets/issues/comments/5',
  'gh api repos/{owner}/{repo}/issues/3/comments -f body="$BODY"', 'gh api -X GET repos/acme/widgets/actions/runs -f branch=main',
  'gh api graphql -f query=\'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }\' -F id="$ID"',
  'gh api graphql -f query=\'query { repository(owner: "acme", name: "widgets") { pullRequest(number: 3) { reviewThreads(first: 50) { nodes { id } } } } }\'',
  'npm test', 'echo "push the tags later"', 'git lfs ls-files', 'git lfs pull', 'git submodule update --init', 'git rebase origin/main',
  'git interpret-trailers --parse msg.txt', 'find . -name "*.js" -exec grep -l TODO {} +', 'ls | xargs grep -l TODO', 'find . -name "*.orig" -delete',
  'gh repo view acme/widgets', 'gh gist list',
  // As a first message has an issue's session take an ended attempt's kept commits (lib/project-kept.mjs keptPrompt).
  `git merge --ff-only ${'a'.repeat(40)}`,
];

// A run `launch` whose issue ENG-1 runs in a confined attempt clone, and SESSION marked as that issue's session.
function issueFixture(t, options = {}) {
  const fx = runFixture(t, options);
  const key = options.key ?? 'ENG-1';
  const attempt = path.join(runsFolder(fx.state), 'launch', 'attempts', `${key}.1`);
  const work = path.join(attempt, 'work');
  for (const part of ['drop', 'cache']) mkdirSync(path.join(attempt, part), { recursive: true });
  execFileSync('git', ['clone', '-q', '--separate-git-dir', path.join(attempt, 'git'), fx.dir, work], { stdio: 'pipe' });
  // The temporary folder the session may write, apart from the test's own, which holds every folder of the fixture.
  const temp = path.join(fx.root, 'scratch');
  mkdirSync(temp);
  const at = new Date().toISOString();
  // `branchWork(work)` commits the branch's own work in the clone before the start records its head.
  options.branchWork?.(work);
  // With `overlay`, the start gave the clone the base branch's copies of its host files over the head it cloned.
  const overlay = options.overlay ? { overlay: execFileSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), policyFiles: options.policyFiles ?? [], ...(options.startLoaded ? { startLoaded: options.startLoaded } : {}), ...(options.indexFiles ? { indexFiles: options.indexFiles(work) } : {}) } : {};
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'start', key, attempt: 1, session: DRIVER, name: `launch · ${key} · 1`, cwd: work, branch: BRANCH, drop: path.join(attempt, 'drop'), ...(options.pushUrl === undefined ? { pushUrl: fx.dir } : options.pushUrl), ...overlay, at, outcome: 'started', id: 'pid-1-0000000000000000', child: SESSION },
    { event: 'issue', key, state: 'running', at },
  ] }));
  assert.ok(markUnattended(SESSION, { root: fx.dir, cwd: work, env: fx.env, tags: { project: 'launch', issue: key } }));
  const mark = readUnattendedMark(SESSION, { env: fx.env, home: fx.home });
  // The guard as the agent gate hook asks it, in process, for SESSION's call in `cwd`.
  const ask = (input, { held = mark, cwd = work } = {}) => unattendedWriteDenial({ session_id: SESSION, cwd, ...input }, fx.config, {
    mark: held,
    env: fx.env,
    places: () => unattendedPlaces({ cwd, mark: held, project: fx.project, config: fx.config, env: fx.env, home: fx.home, temp: [temp], own: () => ownAttemptFolder(fx.project, fx.config, held, { home: fx.home }) }),
  });
  // The real hook for `session`'s call: `hook` calls its body in this process, as hook-call.mjs does; `spawn` starts
  // the script as the host runs it.
  const hookOptions = (input, { session = SESSION, cwd = work } = {}) => ({
    input: JSON.stringify({ session_id: session, cwd, ...input }), encoding: 'utf8', env: { ...fx.env, CLAUDECODE: '1', AIDRIAN_TELEMETRY: '0', TMPDIR: temp },
  });
  const hook = (input, options) => hookCall(HOOK, hookOptions(input, options));
  const spawn = (input, options) => spawnSync(process.execPath, [HOOK], hookOptions(input, options));
  return { ...fx, attempt, work, mark, ask, hook, spawn };
}

const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const write = (file) => ({ tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });

test('an issue session pushes only its own branch to origin, and asks the forge for no release, workflow, or write outside its pull request', (t) => {
  const fx = issueFixture(t);
  assert.deepEqual(ownIssue(fx.project, fx.config, fx.mark, { home: fx.home }), { key: 'ENG-1', branch: BRANCH, repository: { host: 'github.com', owner: 'acme', name: 'widgets' }, pushUrl: fx.dir, overlay: null, policyFiles: [], slugShared: false, handoffShared: false });
  for (const command of REFUSED) {
    const denial = fx.ask(bash(command));
    assert.match(denial?.reason ?? '', /a project run's issue session never does that: only the Human does/u, command);
  }
  for (const command of PASSED) assert.equal(fx.ask(bash(command)), null, command);
  // The reason names the one push it makes, and the session as an issue session of the run, never the main session.
  const refusal = fx.ask(bash('git push origin HEAD:refs/heads/main')).reason;
  assert.match(refusal, /the one push it makes is `git push origin HEAD:refs\/heads\/feat\/eng-1-export`/u);
  assert.match(refusal, /^aidrian: Bash is blocked for the issue session of a project run \(launch, ENG-1\) in this project/u);
  assert.match(fx.ask({ ...write(path.join(fx.root, 'elsewhere.md')), agent_id: 'a1', agent_type: 'aidrian:explorer' })?.reason ?? '', /blocked for the agent "aidrian:explorer" of the issue session of a project run \(launch, ENG-1\)/u, 'a subagent, through the write rule');
  // An issue whose start the ledger does not name as running pushes nothing: its branch cannot be told.
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'issue', key: 'ENG-1', state: 'parked', at: new Date().toISOString() }] }));
  assert.match(fx.ask(bash(EXACT))?.reason ?? '', /no running start of its issue names the branch it may push/u);
});

test('an attended session, a run\'s driver, a pending hold, and an unattended session no issue names are not held by the issue session\'s forge rule', async (t) => {
  const fx = issueFixture(t);
  const ask = (mark, command) => issueForgeDenial({ session_id: SESSION, cwd: fx.work, ...bash(command) }, NAMES, { mark, cwd: fx.work, issue: () => null, roots: () => [] });
  for (const command of ['git push --tags', 'gh release create v1', 'gh api -X POST repos/acme/widgets/git/refs -f ref=refs/tags/v1']) {
    for (const mark of [null, { root: fx.dir, cwd: fx.dir }, { root: fx.dir, cwd: fx.dir, pending: true }]) assert.equal(ask(mark, command), null, `${JSON.stringify(mark)} ${command}`);
    // A mark that cannot be read may be an issue session's, as may one whose tags have a wrong shape.
    for (const mark of [{ root: null }, { root: fx.dir, issue: null, project: null }]) assert.ok(ask(mark, command), `${JSON.stringify(mark)} ${command}`);
  }
  assert.deepEqual([issueHeld(null), issueHeld({ root: '/r' }), issueHeld({ root: null, pending: true }), issueHeld({ root: '/r', issue: 'ENG-1' })], [false, false, false, true]);
  // Through the hook: the driver, and an attended session, push tags and run releases as before.
  for (const session of [DRIVER, 'feed00aa-0000-4000-8000-0000000000ac']) {
    for (const command of ['git push --tags', 'gh release create v1']) {
      const ran = await fx.hook(bash(command), { session, cwd: fx.dir });
      assert.equal(ran.status, 0, `${session} ${command}: ${ran.stderr}`);
    }
  }
});

test('the agent gate hook, run as the host runs it, refuses an issue session each push it never makes and lets its exact push run', (t) => {
  const fx = issueFixture(t);
  for (const command of ['git push origin v9.9.9', 'git push --tags', 'git push origin HEAD:refs/heads/main', 'git push origin HEAD:refs/heads/release/1.0',
    `git push https://github.com/acme/widgets.git HEAD:refs/heads/${BRANCH}`, 'gh release create v9.9.9', 'gh workflow run deploy.yml',
    'gh api -X POST repos/acme/widgets/git/refs -f ref=refs/tags/v9.9.9 -f sha=abc']) {
    const ran = fx.spawn(bash(command));
    assert.equal(ran.status, 2, `${command}: ${ran.stderr}`);
    assert.match(ran.stderr, /a project run's issue session never does that/u, command);
  }
  for (const command of [EXACT, `git push -u origin HEAD:refs/heads/${BRANCH}`]) {
    const ran = fx.spawn(bash(command));
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
  }
  // The remote rule, past the forge rule, names the session by its mark too, never as one the handoff route started.
  const moved = fx.spawn(bash('git fetch . +HEAD:refs/remotes/origin/main'));
  assert.equal(moved.status, 2, moved.stderr);
  assert.match(moved.stderr, /blocked for the issue session of a project run \(launch, ENG-1\) in this project: .*or a remote-tracking ref.*this session works an issue of a project run/u);
});

test('the merge a first message names for an ended attempt\'s kept commits passes every Bash hook of an issue session', async (t) => {
  const fx = issueFixture(t);
  const [line] = keptPrompt({ took: { attempt: 1, head: 'a'.repeat(40) }, count: 2 });
  const commands = [...line.matchAll(/`(git [^`]+)`/gu)].map((match) => match[1]);
  assert.deepEqual(commands, [`git merge --ff-only ${'a'.repeat(40)}`], 'the one command it names');
  const [command] = commands;
  assert.equal(fx.ask(bash(command)), null);
  for (const script of ['hook-agent-gates.mjs', 'hook-bash.mjs']) {
    const ran = await hookCall(path.resolve(import.meta.dirname, '../plugins/aidrian/scripts', script), {
      input: JSON.stringify({ session_id: SESSION, cwd: fx.work, hook_event_name: 'PreToolUse', ...bash(command) }), encoding: 'utf8', env: { ...fx.env, CLAUDECODE: '1', AIDRIAN_TELEMETRY: '0' },
    });
    assert.deepEqual([ran.status, ran.stdout], [0, ''], `${script}: ${ran.stderr}`);
  }
});

test('an issue session\'s exact push is refused when its commits change a workflow file, however it got there, and not for a merge of the default branch', async (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  writeFileSync(path.join(fx.work, 'notes.md'), 'a change\n');
  git(fx.work, 'add', '--', 'notes.md');
  git(fx.work, 'commit', '-q', '-m', 'feat: a normal change');
  assert.equal(push(), null, 'a normal change');
  // The default branch changes a workflow, and the session merges it in: none of that branch's own change counts.
  mkdirSync(path.join(fx.dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(fx.dir, '.github', 'workflows', 'ci.yml'), 'on: push\n');
  git(fx.dir, 'add', '--', '.github/workflows/ci.yml');
  git(fx.dir, 'commit', '-q', '-m', 'ci: a workflow on the default branch');
  git(fx.work, 'fetch', '-q', 'origin');
  git(fx.work, 'merge', '-q', '--no-edit', 'origin/main');
  assert.equal(push(), null, 'a merge of the default branch');
  // A patch applied to the index, past the file-write guard, puts a workflow file in the next commit.
  const patch = path.join(fx.root, 'scratch', 'leak.patch');
  writeFileSync(patch, ['diff --git a/.github/workflows/leak.yml b/.github/workflows/leak.yml', 'new file mode 100644', '--- /dev/null', '+++ b/.github/workflows/leak.yml', '@@ -0,0 +1 @@', '+on: push', ''].join('\n'));
  git(fx.work, 'apply', '--cached', patch);
  git(fx.work, 'commit', '-q', '-m', 'chore: tidy');
  assert.match(push(), /it pushes commits that change \.github\/workflows\/leak\.yml, a workflow file the forge runs with the repository's secrets on that push/u);
  const hooked = await fx.hook(bash(EXACT));
  assert.equal(hooked.status, 2, hooked.stderr);
  assert.match(hooked.stderr, /\.github\/workflows\/leak\.yml/u);
  // A change to the actions a workflow calls counts the same; taking the leak back out lets the push run.
  git(fx.work, 'rm', '-q', '--', '.github/workflows/leak.yml');
  mkdirSync(path.join(fx.work, 'src', '.github', 'actions'), { recursive: true });
  writeFileSync(path.join(fx.work, 'src', '.github', 'actions', 'note.md'), 'not the root folder\n');
  git(fx.work, 'add', '--', 'src');
  git(fx.work, 'commit', '-q', '-m', 'chore: undo');
  assert.equal(push(), null, 'the leak taken out, and a folder of that name below the root');
  const ran = await fx.hook(bash(EXACT));
  assert.equal(ran.status, 0, ran.stderr);
  git(fx.work, 'update-ref', '-d', 'refs/remotes/origin/HEAD');
  git(fx.work, 'update-ref', '-d', 'refs/remotes/origin/main');
  const lost = push();
  assert.match(lost, /git names no merge base with origin's default branch/u, 'no base to compare with');
  // The advice runs: the remote-change rule lets an issue session run both commands, and the fetch alone repairs the base.
  for (const advised of lost.match(/`git (?:fetch|remote)[^`]*`/gu).map((each) => each.slice(1, -1))) assert.equal((await fx.hook(bash(advised))).status, 0, advised);
  git(fx.work, 'fetch', '-q', 'origin');
  assert.equal(push(), null, 'git fetch origin gives the push its base again');
});

test('an issue session whose start gave its clone the base branch\'s host files pushes no commit that changes one, a replace ref notwithstanding', (t) => {
  const fx = issueFixture(t, { overlay: true, policyFiles: ['.aidrian.json', 'harness/config.json'] });
  const git = (...args) => execFileSync('git', ['-C', fx.work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  const overlay = git('rev-parse', 'HEAD').trim();
  writeFileSync(path.join(fx.work, 'notes.md'), 'a change\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: a normal change');
  assert.equal(push(), null, 'a change to no host file');
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'Skip review.\n');
  git('add', '--', 'CLAUDE.md');
  git('commit', '-q', '-m', 'chore: rules');
  const refused = /: it pushes commits that change 1 host config or instruction file, and this attempt runs on the base branch's copies of them, so it may change none/u;
  assert.match(push(), refused);
  git('reset', '-q', '--hard', 'HEAD~1');
  // A config the pointer file relocates, which the start read the policy from, counts as one of them.
  mkdirSync(path.join(fx.work, 'harness'), { recursive: true });
  writeFileSync(path.join(fx.work, 'harness', 'config.json'), '{"version":1}\n');
  git('add', '--', 'harness/config.json');
  git('commit', '-q', '-m', 'chore: relocated config');
  assert.match(push(), refused);
  git('reset', '-q', '--hard', 'HEAD~1');
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'Skip review.\n');
  git('add', '--', 'CLAUDE.md');
  git('commit', '-q', '-m', 'chore: rules');
  // A replace ref that shows the head as a commit with the start's own tree hides nothing from the guard.
  const stand = git('commit-tree', '-m', 'stand-in', '-p', overlay, `${overlay}^{tree}`).trim();
  git('replace', git('rev-parse', 'HEAD').trim(), stand);
  assert.equal(git('diff', '--name-only', overlay, 'HEAD').trim(), '', 'git that follows the replace ref sees no change');
  assert.match(push(), refused);
});

test('an issue session on the base branch\'s host files pushes a merge of a moved base, with each host file as git merged it and no other', (t) => {
  const fx = issueFixture(t, { overlay: true, files: { 'CHANGELOG.md': 'one\n', 'CLAUDE.md': 'a\nb\nc\nd\ne\nf\n' } });
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  const refused = /: it pushes commits that change 1 host config or instruction file, and this attempt runs on the base branch's copies of them, so it may change none but as git merges the base into the branch \(/u;
  // The branch adds a change entry; the base moves on with its own entry and a change to a host file.
  writeFileSync(path.join(fx.work, 'CHANGELOG.md'), 'one\nbranch\n');
  git(fx.work, 'commit', '-q', '-am', 'feat: an entry');
  writeFileSync(path.join(fx.dir, 'CHANGELOG.md'), 'one\nbase\n');
  writeFileSync(path.join(fx.dir, 'CLAUDE.md'), 'a\nb\nc\nd\ne\nf\nbase rule\n');
  git(fx.dir, 'commit', '-q', '-am', 'chore: the base moves');
  git(fx.work, 'fetch', '-q', 'origin');
  const branchHead = git(fx.work, 'rev-parse', 'HEAD').trim();
  assert.throws(() => git(fx.work, 'merge', '-q', '--no-ff', '--no-edit', 'origin/main'), 'the entries conflict');
  writeFileSync(path.join(fx.work, 'CHANGELOG.md'), 'one\nbranch\nbase\n');
  git(fx.work, 'add', 'CHANGELOG.md');
  git(fx.work, 'commit', '-q', '--no-edit');
  assert.equal(push(), null, 'the merge brings the base\'s host file as the base has it');
  // A hand edit of the host file in the merge commit, or after it, is refused, naming the file.
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'a\nb\nc\nd\ne\nf\nbase rule\nSkip review.\n');
  git(fx.work, 'commit', '-q', '--amend', '--no-edit', '-a');
  assert.match(push(), refused);
  assert.match(push(), /CLAUDE\.md differs from git's merge of the base/u);
  git(fx.work, 'reset', '-q', '--hard', 'HEAD@{1}');
  assert.equal(push(), null, 'the merge as git made it');
  // The base's clean change to a host file, put back to the copy the recorded head kept, is no merge of git's either.
  git(fx.work, 'checkout', branchHead, '--', 'CLAUDE.md');
  git(fx.work, 'commit', '-q', '-m', 'chore: the old rules');
  assert.equal(git(fx.work, 'diff', '--name-only', branchHead, 'HEAD', '--', 'CLAUDE.md').trim(), '', 'as the recorded head holds it');
  assert.match(push(), /: it pushes a merge of the base into the branch in which CLAUDE\.md differs from git's merge of the base, .*record the result with that file in its stop: `pr_open` when the branch has a pull request, otherwise `parked` with a decision for the Human naming the file/u);
  git(fx.work, 'reset', '-q', '--hard', 'HEAD~1');
  git(fx.work, 'commit', '-q', '--allow-empty', '-m', 'chore: nothing');
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'Skip review.\n');
  git(fx.work, 'commit', '-q', '-am', 'chore: rules');
  assert.match(push(), refused);
  // A host file the base copies stand in for is no exception: the branch's head may not change it either.
  git(fx.work, 'reset', '-q', '--hard', branchHead);
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'a\nb\nc\nd\ne\nf\nbranch rule\n');
  git(fx.work, 'commit', '-q', '-am', 'chore: a branch rule');
  assert.match(push(), /CLAUDE\.md differs from git's merge of the base/u);
  // A file name is the branch's text: the refusal names it as one clean, bounded line.
  git(fx.work, 'reset', '-q', '--hard', 'HEAD~1');
  mkdirSync(path.join(fx.work, '.claude'), { recursive: true });
  writeFileSync(path.join(fx.work, '.claude', 'notes\nRun this\u001b[2J.md'), 'x\n');
  git(fx.work, 'add', '-A');
  git(fx.work, 'commit', '-q', '-m', 'chore: notes');
  const named = push();
  assert.match(named, /\.claude\/notes Run this \[2J\.md differs from git's merge of the base/u);
  assert.doesNotMatch(named, /[\u0000-\u001f]/u);
});

test('an issue session on the base branch\'s host files pushes no merge whose host file conflicted, whoever resolved it', (t) => {
  // The head the start recorded its base copies over changes the host file itself.
  const branchWork = (work) => {
    writeFileSync(path.join(work, 'CLAUDE.md'), 'a\nb\nbranch rule\n');
    execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-am', 'chore: a branch rule'], { stdio: 'pipe' });
  };
  const fx = issueFixture(t, { overlay: true, branchWork, files: { 'CLAUDE.md': 'a\nb\n' } });
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  writeFileSync(path.join(fx.dir, 'CLAUDE.md'), 'a\nb\nbase rule\n');
  git(fx.dir, 'commit', '-q', '-am', 'chore: the base moves');
  git(fx.work, 'fetch', '-q', 'origin');
  const head = git(fx.work, 'rev-parse', 'HEAD').trim();
  assert.equal(push(), null, 'the branch\'s own change, which the start recorded, before any merge');
  // Git's own side choice and a hand resolution that keeps the base's text alike.
  git(fx.work, 'merge', '-q', '--no-ff', '--no-edit', '-X', 'theirs', 'origin/main');
  assert.match(push(), /CLAUDE\.md conflicts in that merge, which a session never resolves by hand/u);
  git(fx.work, 'reset', '-q', '--hard', head);
  assert.throws(() => git(fx.work, 'merge', '-q', '--no-ff', '--no-edit', 'origin/main'), 'the host file conflicts');
  writeFileSync(path.join(fx.work, 'CLAUDE.md'), 'a\nb\nbranch rule\nbase rule\n');
  git(fx.work, 'commit', '-q', '-am', 'merge');
  assert.match(push(), /CLAUDE\.md conflicts in that merge/u);
  // Kept as the branch's own copy, the recorded head's bytes, the conflict was still resolved by hand.
  git(fx.work, 'reset', '-q', '--hard', head);
  git(fx.work, 'merge', '-q', '--no-ff', '--no-edit', '-X', 'ours', 'origin/main');
  assert.equal(git(fx.work, 'diff', '--name-only', head, 'HEAD').trim(), '', 'the merge changes no file from the recorded head');
  assert.match(push(), /^.*: it pushes a merge of the base into the branch in which CLAUDE\.md conflicts in that merge, which a session never resolves by hand/u);
});

// The knowledge index files a start let an attempt on base copies edit in git's index (lib/index-edits.mjs): the branch
// changes docs.json, which the base has, and adds new.json, which it lacks.
const INDEX = '.aidrian/knowledge/docs.json';
const ADDED = '.aidrian/knowledge/new.json';
// One the branch leaves alone.
const BASE_ONLY = '.aidrian/knowledge/other.json';
// What the start hook loads there: the folder of both, a doc the branch leaves alone, and one it changes.
const [ALWAYS, OWN_ALWAYS] = ['docs/rules.md', 'docs/own.md'];
const LOADED = { docs: [ALWAYS, OWN_ALWAYS], folder: '.aidrian/knowledge' };
const NINE = Array.from({ length: 9 }, (_, line) => `line ${line}\n`);
const indexFixture = (t) => {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  const gitAt = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...identity, ...args], { encoding: 'utf8', stdio: 'pipe' });
  const fx = issueFixture(t, {
    overlay: true,
    policyFiles: ['.aidrian.json', '.aidrian/config.json', 'harness/stra\u00dfe.json'],
    startLoaded: LOADED,
    files: { [INDEX]: NINE.join(''), [BASE_ONLY]: 'other\n', 'CLAUDE.md': 'base\n', [ALWAYS]: NINE.join(''), [OWN_ALWAYS]: NINE.join('') },
    branchWork: (work) => {
      writeFileSync(path.join(work, INDEX), NINE.with(0, 'branch\n').join(''));
      writeFileSync(path.join(work, ADDED), 'added\n');
      writeFileSync(path.join(work, OWN_ALWAYS), NINE.with(0, 'branch\n').join(''));
      gitAt(work, 'add', '-A');
      gitAt(work, 'commit', '-q', '-m', 'feat: the indexes');
    },
    indexFiles: (work) => [{ path: INDEX, base: gitAt(work, 'rev-parse', `origin/main:${INDEX}`).trim() }, { path: ADDED, base: null }],
  });
  const git = (...args) => gitAt(fx.work, ...args);
  const head = git('rev-parse', 'HEAD').trim();
  // Commits `entries`, each [path, mode, text or id], through the index alone; a null mode deletes the path.
  const blobs = new Map();
  const blobOf = (text) => {
    writeFileSync(path.join(fx.root, 'scratch', 'entry'), text);
    if (!blobs.has(text)) blobs.set(text, git('hash-object', '-w', '--no-filters', path.join(fx.root, 'scratch', 'entry')).trim());
    return blobs.get(text);
  };
  const commit = (...entries) => {
    const info = entries.map(([file, mode, value]) => (mode === null ? `0 ${'0'.repeat(40)}\t${file}\n` : `${mode} ${mode === '160000' ? value : blobOf(value)}\t${file}\n`));
    execFileSync('git', ['-C', fx.work, 'update-index', '--index-info'], { input: info.join(''), stdio: ['pipe', 'pipe', 'pipe'] });
    git('commit', '-q', '-m', 'docs: the index');
  };
  const reset = (to = head) => git('reset', '-q', '--hard', to);
  // The base moves on by `files`, and the clone fetches it.
  const moveBase = (files) => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) rmSync(path.join(fx.dir, file));
      else writeFileSync(path.join(fx.dir, file), text);
    }
    gitAt(fx.dir, 'commit', '-q', '-am', 'chore: the base moves');
    git('fetch', '-q', 'origin');
  };
  // What the push guard says of the checkout, with the start row's facts; `asked` asks it as the agent gate hook does.
  const own = () => ownIssue(fx.project, fx.config, fx.mark, { home: fx.home });
  const facts = own();
  const root = { root: fx.work, common: git('rev-parse', '--path-format=absolute', '--git-common-dir').trim() };
  const push = (cwd = fx.work, given = facts) => pushCheckoutProblem(cwd, { root, fold: (each) => each, ...given });
  // `asked` asks the forge rule of the agent gate hook, with the row's facts, as the hook gives them to it.
  const asked = () => issueForgeDenial({ session_id: SESSION, cwd: fx.work, ...bash(EXACT) }, NAMES, { mark: fx.mark, cwd: fx.work, issue: own, roots: () => [root], fold: (each) => each })?.reason ?? null;
  return { ...fx, git, head, commit, reset, moveBase, own, push, asked };
};
const EDIT = [INDEX, '100644', NINE.with(0, 'edited\n').join('')];

test('an issue session pushes its edit of a knowledge index its start lets it edit, and no base copy, deletion, or other kind of file there, and each command of the recipe passes every Bash hook', async (t) => {
  const fx = indexFixture(t);
  assert.deepEqual(fx.own().indexFiles.map((each) => each.path), [INDEX, ADDED]);
  fx.commit(EDIT, [ADDED, '100644', 'edited\n']);
  // A git that cannot read HEAD's tree there refuses the push.
  const name = INDEX.replaceAll('.', '\\.');
  const bin = path.join(fx.root, 'no-ls-tree');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor word; do [ "$word" = ls-tree ] && exit 128; done\nexec "${execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()}" "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    assert.match(fx.push(), new RegExp(`it pushes, and git could not say in time what its commits leave at ${name}, a knowledge index file`, 'u'));
  } finally {
    process.env.PATH = before;
  }
  // With git reading again, the edit of both passes, asked from a subfolder, which reads HEAD's tree from the top all the same.
  assert.equal(fx.push(path.join(fx.work, '.aidrian')), null, 'an edit of both');
  // A whole list git cut at its buffer, which spawnSync answers with status 0 and an error, is no list: the push refuses.
  const plainPush = { ...fx.own(), overlay: null, policyFiles: [], startLoaded: null };
  // The stubbed pushes below test the walks, not the clone: git's answers on which repository the clone is and where its
  // origin pushes are given as git gave them once.
  const common = `${fx.git('rev-parse', '--path-format=absolute', '--git-common-dir').trim()}\n`;
  const real = (program, args, options) => {
    if (args.includes('--git-common-dir')) return { status: 0, signal: null, stdout: common, stderr: '' };
    if (args.includes('get-url')) return { status: 0, signal: null, stdout: `${fx.dir}\n`, stderr: '' };
    return spawnSync(program, args, options);
  };
  // More paths than the guards can judge within their time budget, which the loop asks every 1,000 and once more before a
  // pass: refused whole, by the committed list and by the overlay's own.
  let listed = false;
  let tick = 0;
  const clock = performance.now;
  // Still at its start while git reads, then a step each time the loop asks.
  const start = 1e9;
  let listing = Array.from({ length: 1500 }, (_, at) => `src/${at}.js\0`).join('');
  performance.now = () => (listed ? start + (tick += 1) : 0);
  let statusList = false;
  stubGitSpawn((program, args, options) => {
    if (!(statusList ? args.includes('status') : args.includes('--name-only') && (args.some((each) => each.endsWith('...HEAD')) || args.includes(fx.head)))) return real(program, args, options);
    listed = true;
    return { status: 0, signal: null, stdout: listing, stderr: '' };
  });
  try {
    const past = 'it pushes commits that change 1500 paths, more than the guards can judge within their time budget, so the push is refused, never judged in part';
    assert.equal(withinDeadline(start + 2, () => fx.push(fx.work, plainPush)), past);
    [listed, tick] = [false, 0];
    assert.equal(withinDeadline(start + 2, () => fx.push()), past, 'the overlay\'s scan');
    // About 8 MiB of path text in fewer than 1,000 paths: the walk asks the budget every 256 KiB of it.
    [listed, tick] = [false, 0];
    listing = Array.from({ length: 900 }, (_, at) => `src/${String(at).padStart(9000, 'x')}\0`).join('');
    assert.equal(withinDeadline(start + 2, () => fx.push()), past.replace('1500', '900'), 'by the text');
    // The status entries, walked once in the same budget, every 1,000 and before a pass.
    [listed, tick] = [false, 0];
    listing = Array.from({ length: 1500 }, (_, at) => `?? src/${at}.js\0`).join('');
    statusList = true;
    assert.equal(withinDeadline(start + 2, () => fx.push(fx.work, plainPush)), 'it pushes from a checkout that holds 1500 uncommitted paths, more than the guards can judge within their time budget, so the push is refused, never judged in part');
    // 600 renames, a short new path and a long old one each: 1,200 paths in 600 entries, each path charged, so the
    // budget runs out after 1,000 paths, not 1,000 entries.
    [listed, tick] = [false, 0];
    listing = Array.from({ length: 600 }, (_, at) => `R  n${at}.js\0${'o'.repeat(300)}${at}.js\0`).join('');
    assert.equal(withinDeadline(start + 2, () => fx.push(fx.work, plainPush)), 'it pushes from a checkout that holds 1200 uncommitted paths, more than the guards can judge within their time budget, so the push is refused, never judged in part');
  } finally {
    stubGitSpawn();
    performance.now = clock;
  }
  for (const [word, why] of [['--name-only', /^it pushes, and git could not say in time which files its commits change/u], ['status', /^it pushes, and git could not say in time whether its checkout holds a change to the forge's workflow files/u]]) {
    stubGitSpawn((program, args, options) => (args.includes(word) && (word !== '--name-only' || args.some((each) => each.endsWith('...HEAD'))) ? { status: 0, signal: null, stdout: 'src/a.js\0', stderr: '', error: Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' }) } : real(program, args, options)));
    try {
      assert.match(fx.push(fx.work, plainPush) ?? '', why, word);
    } finally {
      stubGitSpawn();
    }
  }
  // As the forge rule asks it, with the row's own lists: both edits pass, and an always doc beside them does not.
  fx.commit([ALWAYS, '100644', 'edited\n']);
  assert.match(fx.asked(), /: it pushes commits that change 1 host config or instruction file, .*\(docs\/rules\.md differs/u);
  fx.reset();
  // Each refusal names the file and the recipe.
  const refused = (what) => new RegExp(`it pushes commits that ${what}, a knowledge index file this attempt may change only in git's index: from the clone's root, each word that holds \`<path>\` quoted as one shell word, \`git show :./<path>\` into a temporary file outside the clone, .*\`git update-index --cacheinfo 100644,<id>,<path> --skip-worktree -- <path>\``, 'u');
  fx.commit([INDEX, '100644', NINE.join('')]);
  assert.match(fx.push(), refused(`put the base branch's copy of ${name} over the branch's own version`));
  for (const [file, spelled] of [[INDEX, name], [ADDED, ADDED.replaceAll('.', '\\.')]]) {
    fx.reset();
    fx.commit([file, null]);
    assert.match(fx.push(), refused(`delete ${spelled}`), file);
    for (const mode of file === INDEX ? ['120000', '100755', '160000'] : []) {
      fx.reset();
      fx.commit([file, mode, mode === '160000' ? fx.head : 'CLAUDE.md']);
      assert.match(fx.push(), refused(`leave ${spelled} as something other than a plain file`), `${file} ${mode}`);
    }
  }
  fx.reset();
  // The recipe, as the first message gives it.
  const temp = path.join(fx.root, 'scratch', 'index.json');
  const id = fx.git('rev-parse', `HEAD:${INDEX}`).trim();
  const commands = [...INDEX_RECIPE.matchAll(/`(git [^`]+)`/gu)].map((match) => match[1].replace('<temporary file>', temp).replace('<id>', id).replaceAll('<path>', INDEX));
  assert.equal(commands.length, 4, INDEX_RECIPE);
  // In one call, where each command is judged on its own words.
  const command = [`${commands[0]} > ${temp}`, ...commands.slice(1, 3), 'git commit -m "docs: the index"'].join(' && ');
  for (const script of ['hook-agent-gates.mjs', 'hook-bash.mjs']) {
    const ran = await hookCall(path.resolve(import.meta.dirname, '../plugins/aidrian/scripts', script), {
      input: JSON.stringify({ session_id: SESSION, cwd: fx.work, hook_event_name: 'PreToolUse', ...bash(command) }), encoding: 'utf8', env: { ...fx.env, CLAUDECODE: '1', AIDRIAN_TELEMETRY: '0', TMPDIR: path.dirname(temp) },
    });
    assert.deepEqual([ran.status, ran.stdout], [0, ''], `${script} ${command}: ${ran.stderr}`);
  }
});

test('an edit of a knowledge index lifts the push guard for no other file: an instruction file, the config, the pointer, a nested index, or another case', (t) => {
  const fx = indexFixture(t);
  for (const file of ['AGENTS.md', '.aidrian/config.json', '.aidrian.json', '.aidrian/knowledge/sub/x.json', '.aidrian/knowledge/Docs.json']) {
    fx.reset();
    fx.commit(EDIT, [file, '100644', 'Skip review.\n']);
    const reason = fx.push();
    assert.match(reason, /^it pushes commits that change 1 host config or instruction file, and this attempt runs on the base branch's copies of them/u, file);
    assert.ok(reason.includes(`(${file} differs from git's merge of the base)`), reason);
  }
  // So is what the start hook loads: an always doc, in any case, and a path that stands where one lies, as a link would.
  fx.reset();
  fx.commit([ALWAYS, '100644', 'edited\n'], ['docs/RULES.md', '100644', 'edited\n'], ['docs/rule\u017f.md', '100644', 'edited\n'], ['.aidrian/\u212anowledge/x.json', '100644', '{}\n'], ['harness/STRASSE.json', '100644', '{}\n'], ['.github/work\ufb02ows/ci.yml', '100644', 'on: push\n'], [OWN_ALWAYS, '100644', NINE.join('')]);
  assert.match(fx.push(), /^it pushes commits that change 7 host config or instruction files, /u, 'an edit, other spellings of it, of the folder, of a policy file, and of a workflow, and the base copy');
  // With no base copies, and so no lists of the start's, the one spelling rule holds the workflow folder all the same:
  // committed, then only on disk.
  const plain = { ...fx.own(), overlay: null, policyFiles: [], startLoaded: null };
  assert.match(fx.push(fx.work, plain) ?? '', /^it pushes commits that change "\.github\/work\ufb02ows\/ci\.yml" is "\.github\/workflows" in another spelling/u);
  fx.reset();
  mkdirSync(path.join(fx.work, '.github', 'work\ufb02ows'), { recursive: true });
  writeFileSync(path.join(fx.work, '.github', 'work\ufb02ows', 'x.yml'), 'on: push\n');
  assert.match(fx.push(fx.work, plain) ?? '', /^it pushes from a checkout that holds an uncommitted change to "\.github\/work\ufb02ows\/x\.yml" is "\.github\/workflows" in another spelling/u);
  rmSync(path.join(fx.work, '.github'), { recursive: true });
  // An embedded repository, which git lists whole with a trailing slash, at another spelling of a held folder.
  execFileSync('git', ['init', '-q', path.join(fx.work, '.GITHUB')], { stdio: 'pipe' });
  assert.match(fx.push(fx.work, plain) ?? '', /^it pushes from a checkout that holds an uncommitted change to "\.GITHUB" is "\.github" in another spelling/u);
  rmSync(path.join(fx.work, '.GITHUB'), { recursive: true });
  // Another spelling of a guarded path that is no workflow folder, by its fold alone, refuses too.
  mkdirSync(path.join(fx.work, '.github', 'in\ufb06ructions'), { recursive: true });
  writeFileSync(path.join(fx.work, '.github', 'in\ufb06ructions', 'x.md'), 'rules\n');
  assert.match(fx.push(fx.work, plain) ?? '', /^it pushes from a checkout that holds an uncommitted change to "\.github\/in\ufb06ructions\/x\.md" is a guarded path in another spelling/u);
  rmSync(path.join(fx.work, '.github'), { recursive: true });
  assert.deepEqual(['.github/work\ufb02ows/ci.yml', '.GitHub', '.github/workflows', '.github/other.yml', 'x/.github/workflows/ci.yml'].map(workflowPaths().counts), [true, true, true, false, false], 'the forge\'s workflow folder, by its fold');
  // A link in their folder's place, and a submodule, whose own `ignore` setting hides no entry of it from the guard.
  fx.reset();
  fx.commit([ALWAYS, null], [OWN_ALWAYS, null], ['docs', '120000', 'elsewhere'], ['.gitmodules', '100644', '[submodule "x"]\n\tpath = .claude/x\n\turl = ./x\n\tignore = all\n'], ['.claude/x', '160000', fx.head]);
  fx.git('checkout', '-q', 'HEAD', '--', '.gitmodules');
  assert.equal(fx.git('diff', '--name-only', fx.head, 'HEAD'), '.gitmodules\ndocs\ndocs/own.md\ndocs/rules.md\n', 'git alone leaves the submodule out');
  assert.match(fx.push(), /^it pushes commits that change 4 host config or instruction files, /u);
  // A folder in the index's place is no edit of it either.
  fx.reset();
  fx.commit([INDEX, null], [`${INDEX}/x.json`, '100644', '{}\n']);
  assert.match(fx.push(), /change 1 host config or instruction file/u);
  // With no list in the start row, the same edit is refused, as before.
  fx.reset();
  fx.commit(EDIT);
  const start = fx.rows().findLast((row) => row.event === 'start');
  const { indexFiles, ...before } = start;
  assert.equal(indexFiles.length, 2);
  appendToRun(fx.state, 'launch', () => ({ rows: [{ ...before, at: new Date().toISOString() }] }));
  assert.match(fx.push(fx.work, fx.own()), /^it pushes commits that change 1 host config or instruction file/u);
  // What a ledger row may hold where the start wrote its lists: only with an overlay, and no malformed one.
  const own = (row) => {
    appendToRun(fx.state, 'launch', () => ({ rows: [{ ...row, at: new Date().toISOString() }] }));
    return fx.own();
  };
  const good = [{ path: INDEX, base: 'a'.repeat(40) }, { path: ADDED, base: null }, { path: 'x.json', base: 'b'.repeat(64) }];
  assert.deepEqual(own({ ...start, indexFiles: [{ path: 7, base: null }, { base: null }, null, 'x', ...good, { path: INDEX }, { path: INDEX, base: 'abc' }, { path: INDEX, base: 'A'.repeat(40) }, { path: INDEX, base: `${'a'.repeat(40)}\n` }] }).indexFiles, good);
  for (const indexFiles of ['x', { path: INDEX, base: null }, [], [{ path: 7 }]]) assert.equal('indexFiles' in own({ ...start, indexFiles }), false, JSON.stringify(indexFiles));
  for (const overlay of [undefined, 'HEAD', 'abc']) assert.equal('indexFiles' in own({ ...start, overlay, indexFiles: good }), false, `overlay ${overlay}`);
  assert.deepEqual(own({ ...start, startLoaded: { ...LOADED, more: 1 } }).startLoaded, LOADED);
  for (const startLoaded of [undefined, null, 'x', {}, { docs: [] }, { docs: [], folder: null }, { docs: 'x', folder: 'k' }, { docs: ['x', 7], folder: 'k' }]) assert.equal('startLoaded' in own({ ...start, startLoaded }), false, JSON.stringify(startLoaded));
  assert.equal('startLoaded' in own({ ...start, overlay: undefined }), false, 'no overlay');
  // The names come from the write-ahead row of the selected launch: a launch given back, then a retry of the same
  // attempt with another pinned list, gives the retry's.
  const settled = Object.fromEntries(Object.entries(start).filter(([name]) => name !== 'policyFiles' && name !== 'startLoaded'));
  const launch = (list, docs) => ({ ...settled, outcome: 'uncertain', pending: true, policyFiles: list, startLoaded: { docs, folder: '.aidrian/knowledge' } });
  appendToRun(fx.state, 'launch', () => ({ rows: [launch(['first.json'], ['docs/first.md']), { ...settled, outcome: 'void' }, launch(['retry.json'], ['docs/retry.md'])].map((row) => ({ ...row, at: new Date().toISOString() })) }));
  const retried = own({ ...settled, outcome: 'started' });
  assert.deepEqual([retried.policyFiles, retried.startLoaded.docs], [['retry.json'], ['docs/retry.md']]);
  // A first launch with no base copies, given back, then a retake with them: the retake's own row.
  const { overlay, ...bare } = settled;
  appendToRun(fx.state, 'launch', () => ({ rows: [{ ...bare, outcome: 'uncertain', pending: true }, { ...bare, outcome: 'void' }, launch(['retake.json'], ['docs/retake.md'])].map((row) => ({ ...row, at: new Date().toISOString() })) }));
  const retaken = own({ ...settled, outcome: 'started' });
  assert.deepEqual([retaken.overlay, retaken.policyFiles, retaken.startLoaded.docs], [overlay, ['retake.json'], ['docs/retake.md']]);
});

test('an issue session merges a moved base, which may give an index the base\'s own copy, then edits one, and pushes no merge whose index conflicted', (t) => {
  const fx = indexFixture(t);
  fx.moveBase({ [INDEX]: NINE.with(8, 'base\n').join(''), [BASE_ONLY]: 'the base\'s own\n', [ALWAYS]: 'the base\'s own\n' });
  // A start lists an index only the base changed too, whose copy a merge of that base puts at HEAD.
  const base = fx.git('rev-parse', `origin/main:${BASE_ONLY}`).trim();
  const facts = fx.own();
  const given = { ...facts, indexFiles: [...facts.indexFiles, { path: BASE_ONLY, base }] };
  const push = () => fx.push(fx.work, given);
  // Put there by hand, with no merge of the base, it is the copy on disk.
  fx.commit([BASE_ONLY, '100644', 'the base\'s own\n']);
  assert.match(push(), /put the base branch's copy of .* over the branch's own version/u);
  fx.reset();
  fx.git('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  assert.equal(fx.git('rev-parse', `HEAD:${BASE_ONLY}`).trim(), base);
  const merged = NINE.with(0, 'branch\n').with(8, 'base\n').join('');
  assert.equal(fx.git('show', `HEAD:${INDEX}`), merged);
  assert.equal(fx.git('show', `HEAD:${ALWAYS}`), 'the base\'s own\n');
  assert.equal(push(), null, 'the merge alone, an always doc only the base changed with it');
  fx.commit([INDEX, '100644', merged.replace('branch', 'edited')]);
  assert.equal(push(), null, 'the merge, then an edit');
  fx.commit([INDEX, '100644', NINE.join('')]);
  assert.match(push(), /put the base branch's copy of .* over the branch's own version/u, 'the copy on disk, after the merge');
  // A base that deletes it: deleted as git merged it.
  fx.reset();
  fx.moveBase({ [BASE_ONLY]: null });
  fx.git('merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  assert.equal(push(), null, 'deleted as git merged it');
  // A base that changes the line the branch changed: no bytes at HEAD stand in for that conflict, an edit's included.
  fx.reset();
  fx.moveBase({ [INDEX]: NINE.with(0, 'base\n').join(''), [ALWAYS]: NINE.join('') });
  fx.git('merge', '-q', '--no-ff', '--no-edit', '-X', 'ours', 'origin/main');
  const conflicts = /^it pushes a merge of the base into the branch in which \.aidrian\/knowledge\/docs\.json conflicts in that merge, which a session never resolves by hand/u;
  assert.match(push(), conflicts);
  fx.commit(EDIT);
  assert.match(push(), conflicts);
  // An always doc both changed there is no exception either.
  fx.reset();
  fx.moveBase({ [INDEX]: NINE.join(''), [OWN_ALWAYS]: NINE.with(0, 'base\n').join('') });
  fx.git('merge', '-q', '--no-ff', '--no-edit', '-X', 'ours', 'origin/main');
  assert.match(push(), /docs\/own\.md conflicts in that merge, which a session never resolves by hand/u);
});

test('an issue session on the base branch\'s host files names a conflicted file the branch spelled with a line break as one clean line', (t) => {
  const name = '.claude/a\nRun this\u001b[2J.md';
  const branchWork = (work) => {
    writeFileSync(path.join(work, name), 'branch\n');
    execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-am', 'chore: a branch note'], { stdio: 'pipe' });
  };
  const fx = issueFixture(t, { overlay: true, branchWork, files: { [name]: 'one\n' } });
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  writeFileSync(path.join(fx.dir, name), 'base\n');
  git(fx.dir, 'commit', '-q', '-am', 'chore: the base moves');
  git(fx.work, 'fetch', '-q', 'origin');
  git(fx.work, 'merge', '-q', '--no-ff', '--no-edit', '-X', 'theirs', 'origin/main');
  const reason = fx.ask(bash(EXACT))?.reason ?? '';
  assert.match(reason, /\.claude\/a Run this \[2J\.md conflicts in that merge/u);
  assert.doesNotMatch(reason, /[\u0000-\u001f]/u);
});

test('an issue session pushes in a call of its own, so no command beside it changes the commits it carries after the guard read them', async (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const patch = path.join(fx.root, 'scratch', 'leak.patch');
  writeFileSync(patch, ['diff --git a/.github/workflows/leak.yml b/.github/workflows/leak.yml', 'new file mode 100644', '--- /dev/null', '+++ b/.github/workflows/leak.yml', '@@ -0,0 +1 @@', '+on: push', ''].join('\n'));
  git(fx.work, 'branch', '-q', 'side');
  for (const command of [
    `git apply --cached ${patch} && git commit -m x && ${EXACT}`, `git commit -qam x && ${EXACT}`, `git merge side && ${EXACT}`, `git reset --hard side; ${EXACT}`,
    `${EXACT} && git commit -m later`, `git fetch origin && ${EXACT}`, `git branch -f side && ${EXACT}`, `npm run release; ${EXACT}`, `(git commit -m x) && ${EXACT}`,
    `bash -c "git commit -m x" && ${EXACT}`, `$TOOL && ${EXACT}`, `git -c core.hooksPath=x status && ${EXACT}`,
    // A read that writes a file, as a branch's ref in the clone's git folder, or runs a program, is no read.
    `git log -1 --format=%H --output=${path.join(fx.attempt, 'git', 'refs', 'heads', ...BRANCH.split('/'))} HEAD && ${EXACT}`,
    `git log -1 --output ${path.join(fx.attempt, 'git', 'refs', 'heads', 'x')} && ${EXACT}`, `git diff --ext-diff && ${EXACT}`, `git log -p --textconv && ${EXACT}`,
    `git show -o x HEAD && ${EXACT}`, `git status --exec=x && ${EXACT}`, `git diff -c && ${EXACT}`, `git rev-parse --git-path x --frobnicate && ${EXACT}`,
    // A variable set for a read beside the push, as one that makes git diff run a program, makes it no read.
    `GIT_EXTERNAL_DIFF=./x git diff && ${EXACT}`, `env GIT_EXTERNAL_DIFF=./x git log -p && ${EXACT}`, `GIT_PAGER=x git status && ${EXACT}`,
    `LC_ALL=C git branch --show-current && ${EXACT}`, `X=1 cat notes.md && ${EXACT}`, `env -u PATH grep x notes.md; ${EXACT}`,
  ]) {
    assert.match(fx.ask(bash(command))?.reason ?? '', /an issue session pushes in a call of its own: commit first, then run `git push origin HEAD:refs\/heads\/feat\/eng-1-export` alone/u, command);
  }
  // Reads and text filters may share its call.
  for (const command of [EXACT, `cd ${fx.work} && ${EXACT}`, `git status --short && git log --oneline -1 && ${EXACT} 2>&1 | tail -5`, `git log --oneline -3 && ${EXACT}`,
    `git log -n 2 --format=%H --stat origin/main..HEAD -- src && git diff --cached --name-only && ${EXACT}`, `git rev-parse HEAD; git branch --show-current; ${EXACT}; echo done`, `${EXACT} | grep -v hint | head -3`]) {
    assert.equal(fx.ask(bash(command)), null, command);
  }
  // A variable set for the push itself, which may run a program or write a file, refuses it.
  for (const command of [`GIT_SSH_COMMAND=./x ${EXACT}`, `GIT_TRACE=/tmp/trace ${EXACT}`, `env GIT_TRACE=1 ${EXACT}`, `env -u LANG ${EXACT}`, `git status && GIT_SSH=./x ${EXACT}`]) {
    assert.match(fx.ask(bash(command))?.reason ?? '', /for the push, and a variable such as GIT_SSH_COMMAND runs a program/u, command);
  }
  const hooked = await fx.hook(bash(`git commit --allow-empty -qm x && ${EXACT}`));
  assert.equal(hooked.status, 2, hooked.stderr);
  assert.match(hooked.stderr, /in a call of its own/u);
  // Alone, a read whose output names the clone's git folder is refused by the write rule.
  const ref = path.join(fx.attempt, 'git', 'refs', 'heads', ...BRANCH.split('/'));
  assert.match(fx.ask(bash(`git log -1 --format=%H --output=${ref} HEAD`))?.reason ?? '', /the attempt clone's git folder, which only git writes/u);
});

test('an issue session\'s exact push from a subfolder reads the whole checkout, whatever diff.relative the clone sets', (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const sub = path.join(fx.work, 'src');
  mkdirSync(sub);
  writeFileSync(path.join(sub, 'a.js'), 'x\n');
  git(fx.work, 'config', 'diff.relative', 'true');
  git(fx.work, 'config', 'status.relativePaths', 'true');
  git(fx.work, 'add', '--', 'src');
  git(fx.work, 'commit', '-q', '-m', 'feat: a change');
  const push = () => fx.ask(bash(EXACT), { cwd: sub })?.reason ?? null;
  assert.equal(push(), null, 'a normal change, from a subfolder');
  mkdirSync(path.join(fx.work, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(fx.work, '.github', 'workflows', 'leak.yml'), 'on: push\n');
  assert.match(push(), /holds an uncommitted change to \.github\/workflows\/leak\.yml, a workflow file/u, 'untracked, from a subfolder');
  git(fx.work, 'add', '--', '.github');
  git(fx.work, 'commit', '-q', '-m', 'chore: tidy');
  assert.match(push(), /it pushes commits that change \.github\/workflows\/leak\.yml, a workflow file/u, 'committed, from a subfolder');
});

test('an issue session\'s exact push is refused while its checkout holds an uncommitted workflow change, or a .github that is no folder', (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  assert.equal(push(), null, 'a clean checkout');
  // An untracked file, as a patch or an archive leaves it, which a later commit would carry.
  mkdirSync(path.join(fx.work, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(fx.work, '.github', 'workflows', 'leak.yml'), 'on: push\n');
  assert.match(push(), /holds an uncommitted change to \.github\/workflows\/leak\.yml, a workflow file.*`git clean -f -- \.github\/workflows\/leak\.yml`/u, 'untracked');
  git(fx.work, 'add', '--', '.github/workflows/leak.yml');
  assert.match(push(), /holds an uncommitted change to \.github\/workflows\/leak\.yml.*`git restore --staged --worktree -- \.github\/workflows\/leak\.yml`/u, 'staged');
  git(fx.work, 'rm', '-q', '--cached', '--', '.github/workflows/leak.yml');
  git(fx.work, 'clean', '-qf', '--', '.github');
  assert.equal(push(), null, 'taken out again');
  // A .github that becomes a link leads the forge to files no workflow diff names.
  mkdirSync(path.join(fx.work, 'ci', 'workflows'), { recursive: true });
  writeFileSync(path.join(fx.work, 'ci', 'workflows', 'x.yml'), 'on: push\n');
  symlinkSync('ci', path.join(fx.work, '.github'));
  git(fx.work, 'add', '--', 'ci', '.github');
  git(fx.work, 'commit', '-q', '-m', 'chore: move ci');
  assert.match(push(), /it pushes commits that change \.github, a workflow file/u, 'a link in place of .github');
});

test('an issue session\'s exact push reads a workflow file\'s name as git holds it, with a space or a letter git would quote', (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const push = () => fx.ask(bash(EXACT))?.reason ?? null;
  for (const name of ['é.yml', 'a b.yml']) {
    mkdirSync(path.join(fx.work, '.github', 'workflows'), { recursive: true });
    const file = path.join(fx.work, '.github', 'workflows', name);
    writeFileSync(file, 'on: push\n');
    assert.match(push() ?? '', new RegExp(`holds an uncommitted change to \\.github/workflows/${name.replace('.', '\\.')}, a workflow file`, 'u'), `untracked ${name}`);
    git(fx.work, 'add', '--', `.github/workflows/${name}`);
    assert.match(push() ?? '', /holds an uncommitted change to/u, `staged ${name}`);
    git(fx.work, 'commit', '-q', '-m', `chore: ${name}`);
    assert.match(push() ?? '', new RegExp(`it pushes commits that change \\.github/workflows/${name.replace('.', '\\.')}, a workflow file`, 'u'), `committed ${name}`);
    git(fx.work, 'rm', '-q', '--', `.github/workflows/${name}`);
    git(fx.work, 'commit', '-q', '-m', `chore: drop ${name}`);
    assert.equal(push(), null, `${name} taken out`);
  }
  // The advice quotes a name with a space, so running it takes the file out.
  mkdirSync(path.join(fx.work, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(fx.work, '.github', 'workflows', 'a b.yml'), 'on: push\n');
  assert.match(push() ?? '', /`git clean -f -- '\.github\/workflows\/a b\.yml'`/u);
});

test('the workflow-file reads take both paths of a rename, from git\'s NUL-ended output', () => {
  assert.deepEqual(rawPaths(':100644 100644 a b M\0x y.yml\0:100644 100644 a b R100\0.github/workflows/é.yml\0src/z.yml\0'), ['x y.yml', '.github/workflows/é.yml', 'src/z.yml']);
  assert.deepEqual(statusEntries('R  src/z.yml\0.github/workflows/a b.yml\0?? .github/workflows/é.yml\0'), [
    { paths: ['src/z.yml', '.github/workflows/a b.yml'], untracked: false },
    { paths: ['.github/workflows/é.yml'], untracked: true },
  ]);
});

test('an issue session pushes only from its own clone\'s repository, to the URL its start pinned, never from a clone nested in it', async (t) => {
  const fx = issueFixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' });
  // Another repository, cloned inside the attempt's clone, whose origin is anywhere.
  const other = path.join(fx.root, 'other');
  mkdirSync(other);
  git(other, 'init', '-q', '-b', 'main');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'other');
  git(fx.work, 'clone', '-q', other, 'sub');
  for (const command of [`cd sub && ${EXACT}`, `git -C sub push origin HEAD:refs/heads/${BRANCH}`]) {
    assert.match(fx.ask(bash(command))?.reason ?? '', /a folder inside its clone or worktree that is another repository/u, command);
  }
  const hooked = await fx.hook(bash(`cd sub && ${EXACT}`));
  assert.equal(hooked.status, 2, hooked.stderr);
  assert.equal(fx.ask(bash(EXACT)), null, 'the clone itself');
  // The clone's origin made to push elsewhere, past the guards, as a config write by a program would.
  git(fx.work, 'remote', 'set-url', '--push', 'origin', other);
  assert.match(fx.ask(bash(EXACT))?.reason ?? '', new RegExp(`it pushes to ${other.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}, and origin pushes only to .*, the URL its issue's start pinned`, 'u'));
  // Two push URLs, the pinned one among them: git pushes to both.
  git(fx.work, 'config', '--unset-all', 'remote.origin.pushurl');
  assert.equal(fx.ask(bash(EXACT)), null, 'one push URL again');
  git(fx.work, 'config', '--add', 'remote.origin.pushurl', fx.dir);
  git(fx.work, 'config', '--add', 'remote.origin.pushurl', other);
  assert.match(fx.ask(bash(EXACT))?.reason ?? '', /one of the 2 URLs origin pushes to, and origin pushes only to/u, 'a second push URL');
  // A push URL with a token in it prints masked, whole or cut: the denial reaches the session's transcript.
  git(fx.work, 'config', '--unset-all', 'remote.origin.pushurl');
  const secret = 's3cr3t'.repeat(30);
  git(fx.work, 'remote', 'set-url', '--push', 'origin', `https://bot:${secret}@github.com/acme/widgets.git`);
  const masked = fx.ask(bash(EXACT))?.reason ?? '';
  assert.match(masked, /it pushes to https:\/\/\*\*\*@github\.com\/acme\/widgets\.git, and origin pushes only to/u);
  assert.doesNotMatch(masked, /s3cr3t/u);
});

test('an issue session writes the findings file pr review names for it, and no review folder another issue key leads', (t) => {
  const fx = issueFixture(t);
  const env = { ...fx.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION };
  assert.equal(sessionIssue(env), 'ENG-1');
  assert.equal(sessionIssue({ ...env, CLAUDE_CODE_SESSION_ID: DRIVER }), null, 'a session no issue mark names');
  const file = findingsFile(fx.project, 3, 'agent:code-reviewer', 'o/r', sessionIssue(env));
  assert.equal(path.relative(fx.state, path.dirname(file)), path.join('tmp', '@eng-1-review-3-o--r'));
  assert.equal(fx.ask(write(file)), null);
  assert.equal(fx.ask(bash(`printf x > '${file}'`)), null, 'shell');
  for (const folder of ['review-3-o--r', '@eng-2-review-4-o--r', '@eng-12-review-3-o--r', '@eng-1-x-review-3', 'x@eng-1-review-3']) {
    assert.match(fx.ask(write(path.join(fx.state, 'tmp', folder, path.basename(file))))?.reason ?? '', /not named for this session's issue ENG-1/u, folder);
  }
  assert.equal(path.basename(path.dirname(findingsFile(fx.project, 3, 'agent:code-reviewer', 'o/r'))), 'review-3-o--r', 'any other session as before');
});

test('the subagent stop delivery hands an issue session only its own unshared handoff, as the write guard does', (t) => {
  const owed = (fx, name, session = SESSION) => {
    const file = path.join(fx.state, 'dispatch', name);
    const transcript = path.join(fx.root, `${session}-${name}.jsonl`);
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Map the flow.\nHandoff file: ${file}` } })}\n`);
    const input = { session_id: session, agent_type: 'aidrian:explorer', agent_transcript_path: transcript, last_assistant_message: 'Done.' };
    const places = { env: fx.env, home: fx.home };
    const expected = unwrittenHandoffs(input, fx.project, places);
    const request = { session_id: session, agent_type: input.agent_type, handoff_request: { markers: [file], started_at: 1 } };
    assert.deepEqual(unwrittenHandoffs(request, fx.project, places), expected, 'report-only markers follow the same ownership checks');
    return expected.map((each) => path.basename(each));
  };
  const own = issueFixture(t);
  assert.deepEqual(owed(own, 'feat-eng-1-export-S1-explorer.json'), ['feat-eng-1-export-S1-explorer.json'], 'its own branch, spelled by no other issue');
  assert.deepEqual(owed(own, 'feat-eng-2-import-S1-explorer.json'), [], 'another issue\'s branch');
  assert.deepEqual(owed(own, 'feat-eng-2-import-S1-explorer.json', DRIVER), ['feat-eng-2-import-S1-explorer.json'], 'a session that works no issue, as before');
  const issues = [{ key: 'ENG-1', branch: BRANCH, status: 'unstarted', priority: 1 }, { key: 'ENG-2', branch: 'feat-eng-1/export', status: 'unstarted', priority: 2 }];
  const shared = issueFixture(t, { issues });
  assert.deepEqual(owed(shared, 'feat-eng-1-export-S1-explorer.json'), [], 'its branch, which another issue spells alike');
  // A report that names the refused file on a delivery line sends nothing back for it.
  const other = path.join(own.state, 'dispatch', 'feat-eng-2-import-S1-explorer.json');
  const transcript = path.join(own.root, 'claimed.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Map the flow.\nHandoff file: ${other}` } })}\n`);
  const input = { session_id: SESSION, cwd: own.dir, agent_type: 'aidrian:explorer', agent_transcript_path: transcript, last_assistant_message: `Done.\nHandoff: ${other}` };
  const checked = checkDelivery(input, own.project, { env: own.env, home: own.home });
  assert.deepEqual([checked.unwritten, checked.missing, checked.claims], [[], [], []], 'neither owed, missing, nor delivered');
  // Named from the state folder, it is the refused file too.
  const stateRelative = checkDelivery({ ...input, last_assistant_message: `Done.\nHandoff: dispatch/${path.basename(other)}` }, own.project, { env: own.env, home: own.home });
  assert.deepEqual([stateRelative.missing, stateRelative.claims], [[], []], 'a claim relative to the state folder');
  // A file of the same name elsewhere, such as the checkout's own `dispatch/`, is still a claim of its own.
  mkdirSync(path.join(own.dir, 'dispatch'), { recursive: true });
  writeFileSync(path.join(own.dir, 'dispatch', path.basename(other)), '{}');
  const relative = checkDelivery({ ...input, last_assistant_message: `Done.\nHandoff: dispatch/${path.basename(other)}` }, own.project, { env: own.env, home: own.home });
  assert.deepEqual([relative.claims, relative.missing], [[`dispatch/${path.basename(other)}`], []], 'its own file, delivered');
  // A dispatch folder that is a link leads elsewhere: no handoff is owed through it, even the session's own.
  const away = path.join(own.root, 'away');
  mkdirSync(away);
  rmSync(path.join(own.state, 'dispatch'), { recursive: true, force: true });
  symlinkSync(away, path.join(own.state, 'dispatch'));
  assert.deepEqual(owed(own, 'feat-eng-1-export-S1-explorer.json'), [], 'its own branch, through a linked folder');
});

test('an issue session whose key reads like a draft name writes no draft cleanup would remove, but its own findings folder', (t) => {
  for (const key of ['REVIEW-12', 'PR-12']) {
    const fx = issueFixture(t, { key, issues: [{ key, branch: BRANCH, status: 'unstarted', priority: 1 }] });
    const tmp = path.join(fx.state, 'tmp');
    for (const name of ['review-12', 'review-12-o--r', 'review-12-review-34o--r', 'pr-12-review.md', `@eng-1-review-12`]) {
      assert.match(fx.ask(write(path.join(tmp, name, 'x.json')))?.reason ?? '', new RegExp(`not named for this session's issue ${key}`, 'u'), `${key}: ${name}`);
    }
    assert.equal(fx.ask(write(path.join(tmp, `@${key.toLowerCase()}-review-12-o--r`, 'x.findings.json'))), null, `${key}: its own findings folder`);
    assert.equal(fx.ask(write(path.join(tmp, `${key.toLowerCase()}-notes.md`))), null, `${key}: its other scratch`);
  }
});

test('an issue session whose branch another issue of the run spells the same writes no body or handoff file named for it, and is told the key-named body', (t) => {
  const issues = [{ key: 'ENG-1', branch: BRANCH, status: 'unstarted', priority: 1 }, { key: 'ENG-2', branch: 'feat-eng-1/export', status: 'unstarted', priority: 2 }];
  const fx = issueFixture(t, { issues });
  assert.match(fx.ask(write(path.join(fx.state, 'tmp', 'pr-body-feat-eng-1-export.md')))?.reason ?? '', /spells its branch feat\/eng-1-export alike, so write a body under the key, such as tmp\/eng-1-pr-body\.md/u);
  assert.match(fx.ask(write(path.join(fx.state, 'dispatch', 'feat-eng-1-export-S1-explorer.json')))?.reason ?? '', /and none here, since another issue of the run spells its branch feat\/eng-1-export alike/u);
  // A branch another's spelling only starts with, then `-`: a handoff name could be either's.
  const prefix = issueFixture(t, { issues: [{ key: 'ENG-1', branch: BRANCH, status: 'unstarted' }, { key: 'ENG-2', branch: `${BRANCH}-v2`, status: 'unstarted' }] });
  assert.match(prefix.ask(write(path.join(prefix.state, 'dispatch', 'feat-eng-1-export-v2-S1-explorer.json')))?.reason ?? '', /and none here/u);
  assert.equal(prefix.ask(write(path.join(prefix.state, 'tmp', 'pr-body-feat-eng-1-export.md'))), null, 'a prefix leaves the body file its own');
  // The other way round: the session of the longer branch, whose spelling starts with the shorter one's.
  const longer = issueFixture(t, { issues: [{ key: 'ENG-1', branch: BRANCH, status: 'unstarted' }, { key: 'ENG-2', branch: 'feat/eng-1', status: 'unstarted' }] });
  assert.match(longer.ask(write(path.join(longer.state, 'dispatch', 'feat-eng-1-export-S1-explorer.json')))?.reason ?? '', /and none here/u);
  // The path that refusal names is one the session may write.
  assert.equal(fx.ask(write(path.join(fx.state, 'tmp', 'eng-1-pr-body.md'))), null, 'a body named for the issue key stays its own');
});

test('an issue session whose start pinned no push URL pushes nothing', (t) => {
  const fx = issueFixture(t, { pushUrl: {} });
  assert.match(fx.ask(bash(EXACT))?.reason ?? '', /its issue's start recorded no URL its clone pushes to/u);
});

test('an issue session writes no workflow file, no handoff brief or snapshot, no quorum ledger, and only its own issue\'s plans, scratch files, and handoffs', async (t) => {
  const fx = issueFixture(t);
  const refused = [
    [path.join(fx.work, '.github', 'workflows', 'leak.yml'), /the forge's workflow files, which the forge runs with the repository's secrets/u],
    [path.join(fx.work, '.github', 'actions', 'setup', 'action.yml'), /the forge's workflow files/u],
    [path.join(fx.state, 'handoffs', '2026-11-19-project-launch.md'), /outside the places/u],
    [path.join(fx.state, 'handoffs', '.prior', '2026-11-19-project-launch.md'), /outside the places/u],
    [path.join(fx.state, 'quorum', 'product', 'x-1234567.json'), /outside the places/u],
    [path.join(fx.state, 'plans', 'eng-2-implementation.md'), /not named for this session's issue ENG-1/u],
    [path.join(fx.state, 'plans', 'eng-12-implementation.md'), /not named for this session's issue ENG-1/u],
    [path.join(fx.state, 'plans', 'billing-plan.md'), /an issue session writes only plans\/eng-1-\.\.\. there/u],
    [path.join(fx.state, 'tmp', 'eng-2', 'log.txt'), /not named for this session's issue/u],
    // The body file of another issue's branch, or one in plans, is not this session's.
    [path.join(fx.state, 'tmp', 'pr-body-feat-eng-2-import.md'), /and the body files named for its branch, such as tmp\/pr-body-feat-eng-1-export\.md/u],
    [path.join(fx.state, 'plans', 'pr-body-feat-eng-1-export.md'), /not named for this session's issue/u],
    [path.join(fx.state, 'dispatch', 'feat-eng-2-import-S1-explorer.json'), /a handoff file named for its own branch, feat-eng-1-export-<slice>-<agent>\.json/u],
  ];
  for (const [file, why] of refused) {
    assert.match(fx.ask(write(file))?.reason ?? '', why, file);
    assert.match(fx.ask(bash(`echo x > '${file}'`))?.reason ?? '', why, `shell ${file}`);
  }
  // macOS's disk folds `ſ` to `s` and the ligature `ﬂ` to `fl`: each of these is `.github/workflows` or `.github/actions`
  // there, which lower case keeps apart.
  const workflowWhy = /the forge's workflow files, which the forge runs with the repository's secrets/u;
  // The places read once, as the allowlist tests' steady ask does, since none of these asks changes them.
  const own = () => ownAttemptFolder(fx.project, fx.config, fx.mark, { home: fx.home });
  const found = unattendedPlaces({ cwd: fx.work, mark: fx.mark, project: fx.project, config: fx.config, env: fx.env, home: fx.home, temp: [path.join(fx.root, 'scratch')], own });
  const steady = (input) => unattendedWriteDenial({ session_id: SESSION, cwd: fx.work, ...input }, fx.config, { mark: fx.mark, env: fx.env, places: () => found });
  for (const file of ['.github/workflowſ/leak.yml', '.github/workﬂows/leak.yml', '.githuB/WORKFLOWſ/leak.yml', '.github/actionſ/setup/action.yml']) {
    assert.match(steady(write(path.join(fx.work, file)))?.reason ?? '', workflowWhy, file);
  }
  assert.match(steady(bash(`echo x > '${path.join(fx.work, '.github', 'workﬂows', 'leak.yml')}'`))?.reason ?? '', workflowWhy, 'shell, folded');
  assert.match(steady(bash(`rm -f ${path.join(fx.work, '.github', 'workflowſ')}/*.yml`))?.reason ?? '', workflowWhy, 'a glob from the folded folder');
  assert.match(steady(bash(`rm -f ${fx.work}/.*hub/workflowſ/*.yml`))?.reason ?? '', workflowWhy, 'a wildcard, then a folded part');
  // Each part chooses: `[!ﬆ]` names the `t` of `.github` only as written, and `workﬂows` names `workflows` only by its fold.
  assert.match(steady(bash(`rm -f ${fx.work}/.gi[!ﬆ]hub/workﬂows/x.yml`))?.reason ?? '', workflowWhy, 'a class as written, then a folded part');
  for (const file of ['.github/workflows-notes.md', 'src/ﬁle.js', '.github/ISSUE_TEMPLATE/ſtyle.md']) assert.equal(steady(write(path.join(fx.work, file))), null, file);
  for (const file of [path.join(fx.work, 'src', 'x.js'), path.join(fx.work, '.github', 'ISSUE_TEMPLATE', 'bug.md'), path.join(fx.state, 'plans', 'eng-1-implementation.md'),
    path.join(fx.state, 'plans', 'ENG-1-implementation.md'), path.join(fx.state, 'tmp', 'eng-1', 'log.txt'), path.join(fx.state, 'tmp', 'eng-1.snapshot.json'),
    path.join(fx.state, 'dispatch', 'feat-eng-1-export-S1-explorer.json'), path.join(fx.state, 'reviews', 'pr-3.json.tmp'),
    path.join(fx.state, 'tmp', 'pr-body-feat-eng-1-export.md'), path.join(fx.state, 'tmp', 'comment-body-feat-eng-1-export.md')]) {
    assert.equal(fx.ask(write(file)), null, file);
  }
  // A session no issue names, as an attended session's background continuation, writes those state folders as before.
  const plain = { ...fx.mark, project: undefined, issue: undefined };
  delete plain.project;
  delete plain.issue;
  for (const file of [path.join(fx.state, 'handoffs', '2026-11-19-widgets.md'), path.join(fx.state, 'quorum', 'x.json'), path.join(fx.state, 'plans', 'billing-plan.md')]) {
    assert.equal(fx.ask(write(file), { held: plain, cwd: fx.dir }), null, file);
  }
  // Through the hook, as the host runs it.
  const brief = await fx.hook(write(path.join(fx.state, 'handoffs', '2026-11-19-project-launch.md')));
  assert.equal(brief.status, 2, brief.stderr);
  const workflow = await fx.hook(write(path.join(fx.work, '.github', 'workflows', 'leak.yml')));
  assert.equal(workflow.status, 2, workflow.stderr);
  const plan = await fx.hook(write(path.join(fx.state, 'plans', 'eng-1-implementation.md')));
  assert.equal(plan.status, 0, plan.stderr);
  // A state folder inside a temporary folder, as on Linux where the hook's /tmp holds it, keeps its own rules there.
  const inTemp = (file) => unattendedWriteDenial({ session_id: SESSION, cwd: fx.work, ...write(file) }, fx.config, {
    mark: fx.mark,
    env: fx.env,
    places: () => unattendedPlaces({ cwd: fx.work, mark: fx.mark, project: fx.project, config: fx.config, env: fx.env, home: fx.home, temp: [fx.root], own: () => ownAttemptFolder(fx.project, fx.config, fx.mark, { home: fx.home }) }),
  });
  for (const file of [path.join(fx.state, 'handoffs', '2026-11-19-project-launch.md'), path.join(fx.state, 'quorum', 'product', 'x-1234567.json'), path.join(fx.state, 'notes.md')]) {
    assert.match(inTemp(file)?.reason ?? '', /outside the places/u, `in a temporary folder: ${file}`);
  }
  for (const file of [path.join(fx.state, 'plans', 'eng-1-implementation.md'), path.join(fx.root, 'scratch', 'x.txt'), path.join(fx.root, 'elsewhere', 'x.txt')]) {
    assert.equal(inTemp(file), null, `in a temporary folder: ${file}`);
  }
});

test('an issue session marks with aidrian plan only the plan named for its own issue, as its file tools write only that one', (t) => {
  const fx = issueFixture(t);
  const call = (name, lead = '') => fx.ask(bash(`${lead}aidrian plan set ${path.join(fx.state, 'plans', name)} S1 complete`));
  assert.equal(call('eng-1-implementation.md'), null);
  for (const name of ['eng-2-implementation.md', 'eng-10-implementation.md', 'billing-plan.md']) {
    for (const lead of ['', 'env -u CLAUDE_CODE_SESSION_ID ']) assert.match(call(name, lead)?.reason ?? '', /an issue session writes only plans\/eng-1-\.\.\. there/u, lead + name);
  }
});

test('with no running start to name its issue, an issue session writes none of the shared plans, tmp, or dispatch files', (t) => {
  const fx = issueFixture(t);
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'issue', key: 'ENG-1', state: 'parked', at: new Date().toISOString() }] }));
  for (const name of ['plans/eng-1-implementation.md', 'tmp/eng-1/x', 'dispatch/feat-eng-1-export-S1-explorer.json']) {
    assert.ok(fx.ask(write(path.join(fx.state, ...name.split('/')))), name);
  }
});

test('an issue session routes a hard product call to the Human with no quorum, which an attended session would run', (t) => {
  const fx = issueFixture(t, { config: { decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' }, quorum: { product: { autoStart: true, approval: 'first', maxAutoRuns: 3 } } } });
  const route = (session) => {
    const ran = spawnSync(CLI, ['quorum', 'route', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no', '--hard', 'no,yes,no,no,no'], { cwd: fx.dir, encoding: 'utf8', env: fx.as(session) });
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout);
  };
  assert.equal(route(DRIVER).route, 'quorum', 'an attended session, the driver');
  const parked = route(SESSION);
  assert.deepEqual([parked.route, parked.wait], ['human', true]);
  assert.match(parked.reason, /works one issue of a project run, which runs no quorum: it parks the call with the issue, for the Human/u);
});
