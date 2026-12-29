// The hooks' side of a project run (lib/project-run-guard.mjs, lib/handoff-guard.mjs): every `aidrian project` command
// is authorized against its run's ledger by the host's own session id; a subagent runs only `next`; a form the hooks
// cannot read the words of is refused; no command sets a variable for it; and a subagent or a session no Human attends
// never writes in the folder of the project runs. The fixture is test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { deadlineDenial, WRITE_TARGETS, writeLimitDenial } from '../plugins/aidrian/lib/config-guard.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { PastDeadline, withinDeadline } from '../plugins/aidrian/lib/deadline.mjs';
import { baseReader, continueStoreWriteDenial, handoffEnvDenial, mainCheckoutWriteDenial, PROJECT_SUB, PROJECT_WORD, projectRunWriteDenial, remoteChangeDenial, RUNS_FOLDER, stateFolders, stateFoldersWriteDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { decisionStoreFolders } from '../plugins/aidrian/lib/project-decision-store.mjs';
import { feedbackHeld, stateWorkFolders } from '../plugins/aidrian/lib/project-start.mjs';
import { stateRoot } from '../plugins/aidrian/lib/project.mjs';
import { resolvedPath } from '../plugins/aidrian/lib/fs.mjs';
import { ISSUE_PART, RUN_PART } from '../plugins/aidrian/lib/handoff-markers.mjs';
import claudeCode from '../plugins/aidrian/lib/hosts/claude-code.mjs';
import codex from '../plugins/aidrian/lib/hosts/codex.mjs';
import { mainCheckoutPaths } from '../plugins/aidrian/lib/hosts/index.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { ACTIONS } from '../plugins/aidrian/lib/project-run-cli.mjs';
import { ISSUE_KEY, RUN_ID, runsFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { projectCalls, projectCommandDenial, SUBCOMMAND_RULES, SUBCOMMANDS } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { ISSUE_TAG, markPending, markUnattended, RUN_TAG } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { hookCall } from './hook-call.mjs';
import { DRIVER, OTHER, runFixture, STARTED } from './project-start-fixture.mjs';

const AGENT_HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-agent-gates.mjs');
const STOP_HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');
const bash = (command, more = {}) => ({ tool_name: 'Bash', tool_input: { command }, ...more });
// A hook script run as the host runs it, with the fixture's environment: its state root, marks, and host config folder
// are the test's own, and HOME is the fixture's home folder.
// runHook calls the script's body in this process, as hook-call.mjs does; spawnHook starts the script itself, so each
// script's own entry stays covered.
const hookOptions = (input, env) => ({ input: JSON.stringify(input), cwd: input.cwd, env: { ...env, HOME: path.join(path.dirname(env.XDG_STATE_HOME), '..') }, encoding: 'utf8' });
const runHook = (hook, input, env) => hookCall(hook, hookOptions(input, env));
const spawnHook = (hook, input, env) => spawnSync(process.execPath, [hook], hookOptions(input, env));
const attended = () => false;
// The clone the fixture's first start makes for issue ENG-1, where its session works.
const clone = (fx) => path.join(runsFolder(fx.state), 'launch', 'attempts', 'ENG-1.1', 'work');
const unattended = () => true;

test('a subagent runs only aidrian project next, whatever its session id', (t) => {
  const fx = runFixture(t);
  const sub = (command) => projectCommandDenial(bash(command, { session_id: DRIVER, agent_id: 'agent-7', cwd: fx.dir }), fx.config, { home: fx.home });
  for (const action of ['init launch --file x.json', 'start launch ENG-1', 'wait launch', 'result launch ENG-1 --file r.json', 'handoff launch b.md', 'summary launch',
    'resume launch --recovery-request 01234567-1234-4123-8123-0123456789ab --recovery-action recover --recovery-exclusions-stdin < patterns']) {
    const denial = sub(`aidrian project ${action}`);
    assert.match(denial?.reason ?? '', /a subagent runs only `aidrian project next`/u, action);
    assert.match(denial.reason, /blocked for a subagent/u);
  }
  assert.equal(sub('aidrian project next launch'), null);
  assert.equal(sub('aidrian project next launch --json'), null);
});

test('each command is authorized against the ledger by the host\'s session id: the driver\'s commands, and the issue session\'s result', (t) => {
  const fx = runFixture(t);
  const ask = (command, session) => projectCommandDenial(bash(command, { session_id: session, cwd: fx.dir }), fx.config, { unattended: attended, home: fx.home });
  const recovery = 'aidrian project resume launch --recovery-request 01234567-1234-4123-8123-0123456789ab --recovery-action recover --recovery-exclusions-stdin < patterns';
  assert.equal(ask(recovery, OTHER), null, 'attended pattern redirection uses the shared grammar');
  assert.ok(ask(recovery, DRIVER), 'driver cannot designate recovery policy');
  assert.ok(ask(`${recovery} --custody`, OTHER), 'custody never waives recovery attendance');
  assert.equal(ask('aidrian project start launch ENG-1', DRIVER), null);
  assert.equal(ask('aidrian project wait launch --max-wait 60', DRIVER), null);
  assert.match(ask('aidrian project start launch ENG-1', OTHER).reason, /`aidrian project start` is the driver's, and this session is not the driver of the run launch/u);
  assert.match(ask(`cd ${fx.root} && aidrian project wait launch --project ${fx.dir}`, OTHER).reason, /is the driver's/u, 'from another folder, by --project');
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const child = STARTED[0].session;
  assert.equal(ask('aidrian project result launch ENG-1 --file /tmp/r.json', child), null);
  assert.match(ask('aidrian project result launch ENG-1 --file /tmp/r.json', DRIVER).reason, /records the result of the issue's own session, and only the session the run started for the issue ENG-1/u);
  assert.match(ask('aidrian project start launch ENG-4', child).reason, /is the driver's/u);
  // A run the hook cannot read lets the command run; the command reads the same files and refuses.
  assert.equal(ask('aidrian project start nope ENG-1', OTHER), null);
  assert.equal(ask('aidrian project next launch', OTHER), null);
});

test('init through the hook is held to attendedProblem with the hook\'s own payload', (t) => {
  const fx = runFixture(t, { init: false });
  const ask = (session) => projectCommandDenial(bash('aidrian project init launch --file snapshot.json.input', { session_id: session, cwd: fx.dir }), fx.config, { home: fx.home });
  assert.equal(ask(DRIVER), null);
  markUnattended(OTHER, { root: fx.dir, env: fx.env });
  assert.match(ask(OTHER).reason, /makes this session a project run's driver, and the background handoff route started this session/u);
  markPending('abcd1234-0000-4000-8000-00000000ff01', { cwd: fx.dir, root: fx.dir, env: fx.env });
  assert.match(ask(DRIVER).reason, /another session's handoff gate is starting a background session/u);
});

test('project decision through the hook is held to attendedProblem, as init, in every form: an unattended session, a subagent, and a run\'s driver may not run it', (t) => {
  const forms = ['--heading "Export format"', '--heading "Export format" --record', '--forget'];
  const asker = (fx) => (session, form, more = {}) => projectCommandDenial(bash(`aidrian project decision ENG-1 ${form}`, { session_id: session, cwd: fx.dir, ...more }), fx.config, { home: fx.home });
  const before = runFixture(t, { init: false });
  const ask = asker(before);
  markUnattended(OTHER, { root: before.dir, env: before.env });
  for (const form of forms) {
    assert.equal(ask(DRIVER, form), null, `the attended main session: ${form}`);
    assert.match(ask(OTHER, form).reason, /`aidrian project decision` records a decision the Human made, from an attended session only, and the background handoff route started this session/u, form);
    assert.match(ask(DRIVER, form, { agent_id: 'agent-7' }).reason, /a subagent runs only `aidrian project next`/u, form);
  }
  // Once the session drives a run, which may run on with no Human, it records nothing, as the sign-off store's writer.
  const fx = runFixture(t);
  const driven = asker(fx);
  for (const form of forms) assert.match(driven(DRIVER, form)?.reason ?? '', /this session drove a project run, which may run on with no Human; run it from another session the Human attends/u, form);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  for (const form of forms) assert.match(driven(STARTED[0].session, form)?.reason ?? '', /from an attended session only/u, `the issue session the run started: ${form}`);
});

test('the recorded-decision store is written by no subagent, unattended session, or run\'s driver; an attended main session may', (t) => {
  const fx = runFixture(t, { init: false });
  const folders = decisionStoreFolders({ env: fx.env, home: fx.home });
  const file = path.join(folders[0], 'proj', 'ENG-1.json');
  // `drove` stands for the agent gates hook's droveHeld, which holds a run's driver to the sign-off store and, by default, this one.
  const deny = (input, held, drove = held) => stateFoldersWriteDenial({ cwd: fx.dir, session_id: DRIVER, ...input }, fx.config, { unattended: () => held, signoffsHeld: () => drove, marks: [], terminals: [], origins: [], signoffs: [], decisions: folders });
  for (const call of [{ tool_name: 'Write', tool_input: { file_path: file, content: '{}' } }, bash(`printf '{}' > ${file}`), bash(`rm -rf ${folders[0]}`)]) {
    assert.match(deny(call, true)?.reason ?? '', /the recorded-decision store, aidrian\/recorded-decisions, which holds the decisions the Human recorded that a project run's sessions act on, and which only `aidrian project decision --record` in a session the Human attends writes/u, JSON.stringify(call));
    assert.match(deny({ ...call, agent_id: 'agent-7' }, false)?.reason ?? '', /only `aidrian project decision --record` in a main session the Human attends writes/u);
    assert.match(deny(call, false, true)?.reason ?? '', /recorded-decision store/u, 'a run\'s driver, held as the sign-off store holds it');
    assert.equal(deny(call, false), null, 'an attended main session');
  }
  assert.match(deny(bash('cd "$S" && rm -rf recorded-decisions'), true)?.reason ?? '', /recorded-decision store/u, 'by its folder name');
  assert.ok(folders.includes(path.join(fx.home, '.local/state/aidrian/recorded-decisions')), 'the home folder\'s own too');
  const works = stateWorkFolders(fx.state, { env: fx.env, home: fx.home });
  assert.ok(works.folders, works.problem);
});

test('no state work folder a confined session is granted is, holds, or lies in a folder product feedback keeps, nor the state folder', (t) => {
  const fx = runFixture(t, { init: false });
  const state = realpathSync(fx.state);
  const held = feedbackHeld(fx.state, { env: fx.env });
  assert.deepEqual(held, [path.join(state, 'product-feedback'), path.join(state, 'audits'), path.join(resolvedPath(stateRoot(fx.env)), 'feedback-folders')]);
  const { folders, problem } = stateWorkFolders(fx.state, { env: fx.env, home: fx.home });
  assert.ok(folders, problem);
  const reaches = (grant, folder) => grant === folder || grant.startsWith(`${folder}${path.sep}`) || folder.startsWith(`${grant}${path.sep}`);
  for (const grant of folders) {
    assert.notEqual(grant, state, 'not the state folder');
    for (const folder of held) assert.ok(!reaches(grant, folder), `${grant} and ${folder}`);
  }
  // A work folder named for any of them, inside one, or the state folder itself, is refused before anything is made.
  for (const names of [['product-feedback'], ['audits'], ['product-feedback/acme'], ['.'], ['tmp', 'audits']]) {
    const refused = stateWorkFolders(fx.state, { env: fx.env, home: fx.home, names });
    assert.match(refused.problem ?? '', /is the state folder, or is, holds, or lies in a folder product feedback keeps/u, names.join(','));
  }
  assert.ok(!existsSync(path.join(state, 'product-feedback')), 'no feedback folder was made');
  // A state folder at the state root: its feedback-folders notes are held too.
  const root = stateWorkFolders(stateRoot(fx.env), { env: fx.env, home: fx.home, names: ['feedback-folders'] });
  assert.match(root.problem ?? '', /a folder product feedback keeps/u);
});

test('a dynamic subcommand word after project is refused to every session', (t) => {
  const fx = runFixture(t);
  for (const command of ['aidrian project "$(echo init)" launch --file x.json', 'A=init; aidrian project $A launch --file x.json', 'aidrian project `echo start` launch ENG-1']) {
    for (const who of [attended, unattended]) {
      const denial = projectCommandDenial(bash(command, { session_id: DRIVER, cwd: fx.dir }), fx.config, { unattended: who, home: fx.home });
      assert.match(denial?.reason ?? '', /a subcommand word after `project` built from a variable or a substitution/u, command);
    }
  }
  const words = projectCommandDenial(bash('aidrian project start $RUN ENG-1', { session_id: DRIVER, cwd: fx.dir }), fx.config, { unattended: attended, home: fx.home });
  assert.match(words.reason, /names its run, issue, file, or project folder with a word built from a variable/u);
});

test('a command word built from a variable, a runner, and a shell the hooks cannot read are refused to a subagent and an unattended session', (t) => {
  const fx = runFixture(t);
  const forms = [
    ['$AIDRIAN project start launch ENG-1', /a command word built from a variable/u],
    ['echo launch ENG-1 | xargs aidrian project start', /`xargs`, which runs its arguments/u],
    ['npx aidrian project start launch ENG-1', /`npx`/u],
    ['find . -maxdepth 0 -exec aidrian project start launch ENG-1 \\;', /`find`/u],
    ['bash run.sh project start launch ENG-1', /a shell fed text the hooks cannot read|`bash`/u],
    ['echo "aidrian project start launch ENG-1" | bash', /a shell fed text the hooks cannot read/u],
  ];
  for (const [command, why] of forms) {
    const input = bash(command, { session_id: DRIVER, cwd: fx.dir });
    assert.match(projectCommandDenial(input, fx.config, { unattended, home: fx.home })?.reason ?? '', why, command);
    assert.match(projectCommandDenial({ ...input, agent_id: 'agent-7' }, fx.config, { home: fx.home })?.reason ?? '', why, `${command} (subagent)`);
    assert.equal(projectCommandDenial(input, fx.config, { unattended: attended, home: fx.home }), null, `${command} (attended)`);
  }
  const opaque = { tool_name: 'PowerShell', tool_input: { command: '& aidrian project start launch ENG-1' }, session_id: DRIVER, cwd: fx.dir };
  assert.match(projectCommandDenial(opaque, fx.config, { unattended, home: fx.home }).reason, /a command in a shell the hooks cannot read that names `project` and a subcommand/u);
  assert.equal(projectCommandDenial({ ...opaque, tool_input: { command: 'Get-ChildItem project' } }, fx.config, { unattended, home: fx.home }), null);
  assert.deepEqual(projectCalls(bash('find . -name project -print')), { calls: [], hidden: null }, 'project with no subcommand word');
});

test('no command sets, exports, or unsets a variable for any aidrian project subcommand, such as the session id', (t) => {
  const fx = runFixture(t);
  for (const command of [
    'CLAUDE_CODE_SESSION_ID=abcd1234-0000-4000-8000-00000000d001 aidrian project start launch ENG-1',
    'env CLAUDE_CODE_SESSION_ID=x aidrian project result launch ENG-1 --file r.json',
    'export XDG_STATE_HOME=/tmp/x; aidrian project next launch',
    'FOO=1 aidrian project wait launch',
    'unset HOME; aidrian project handoff launch b.md',
  ]) {
    const input = bash(command, { session_id: OTHER, cwd: fx.dir });
    assert.match(handoffEnvDenial(input, DEFAULTS, { unattended })?.reason ?? '', /runs `aidrian handoff` or `aidrian project` with \S+ set or unset by the command itself/u, command);
    assert.ok(handoffEnvDenial({ ...input, agent_id: 'agent-7' }, DEFAULTS), `${command} (subagent)`);
    assert.equal(handoffEnvDenial(input, DEFAULTS, { unattended: attended }), null, `${command} (attended)`);
  }
  const opaque = { tool_name: 'PowerShell', tool_input: { command: '$env:CLAUDE_CODE_SESSION_ID="x"; aidrian project start launch ENG-1' }, session_id: OTHER };
  assert.ok(handoffEnvDenial(opaque, DEFAULTS, { unattended }));
});

test('a subagent and an unattended session never write in the folder of the project runs', (t) => {
  const fx = runFixture(t);
  assert.equal(runsFolder(fx.state), path.join(fx.state, RUNS_FOLDER));
  const ledger = path.join(runsFolder(fx.state), 'launch', 'ledger.jsonl');
  const ask = (input, who) => projectRunWriteDenial({ session_id: OTHER, cwd: fx.dir, ...input }, fx.project, fx.config, () => fx.state, { unattended: who });
  const writes = [
    { tool_name: 'Write', tool_input: { file_path: ledger, content: '{}' } },
    { tool_name: 'Edit', tool_input: { file_path: path.join(runsFolder(fx.state), 'launch', 'snapshot.json'), old_string: 'a', new_string: 'b' } },
    bash(`echo '{"event":"driver"}' >> ${ledger}`),
    bash(`rm -rf ${runsFolder(fx.state)}`),
    bash(`cp /tmp/x ${path.join(runsFolder(fx.state), 'launch', 'results', 'ENG-1.json')}`),
    bash(`chmod 777 ${fx.state}`),
    bash(`tee ${runsFolder(fx.state)}/*/ledger.jsonl < /dev/null`),
    bash('cd "$STATE" && echo x > runs/launch/ledger.jsonl'),
  ];
  for (const input of writes) {
    const label = input.tool_input.command ?? input.tool_input.file_path;
    assert.match(ask(input, unattended)?.reason ?? '', /the folder of the project runs, whose ledger names the session that drives each run/u, label);
    assert.ok(ask({ ...input, agent_id: 'agent-7' }, attended), `${label} (subagent)`);
    assert.equal(ask(input, attended), null, `${label} (attended)`);
  }
  assert.equal(ask(bash(`cat ${ledger}`), unattended), null, 'a read');
  assert.equal(ask(bash(`echo x > ${path.join(fx.root, 'elsewhere.txt')}`), unattended), null);
  assert.equal(ask({ tool_name: 'Write', tool_input: { file_path: path.join(fx.dir, 'notes.md'), content: 'x' } }, unattended), null);
});

test('every subcommand the command takes has a hook rule, and one with no rule is refused', (t) => {
  for (const action of ACTIONS) assert.ok(SUBCOMMAND_RULES.includes(action), `no hook rule for aidrian project ${action}`);
  // Every subcommand word the hooks know has its rule now; a later one with none is refused with "no rule yet".
  for (const sub of SUBCOMMANDS) assert.ok(SUBCOMMAND_RULES.includes(sub), `no hook rule for aidrian project ${sub}`);
  const fx = runFixture(t);
  // A word the command does not take at all is refused too, and an option word is not a subcommand.
  const unknown = projectCommandDenial(bash('aidrian project frobnicate launch ENG-1', { session_id: DRIVER, cwd: fx.dir }), fx.config, { unattended: attended, home: fx.home });
  assert.match(unknown?.reason ?? '', /the hooks hold no rule for `aidrian project frobnicate`, a word the command does not take/u);
  assert.equal(projectCommandDenial(bash('aidrian project --help', { session_id: DRIVER, cwd: fx.dir }), fx.config, { unattended: attended, home: fx.home }), null);
});

test('report and recorded are the driver\'s; preflight is read-only, and a subagent runs none of them', (t) => {
  const fx = runFixture(t);
  const ask = (command, session, more = {}) => projectCommandDenial(bash(command, { session_id: session, cwd: fx.dir, ...more }), fx.config, { unattended: attended, home: fx.home });
  for (const command of ['aidrian project report launch', 'aidrian project report launch --json', 'aidrian project recorded launch ENG-1']) {
    assert.equal(ask(command, DRIVER), null, command);
    assert.match(ask(command, OTHER)?.reason ?? '', /is the driver's, and this session is not the driver of the run launch/u, command);
    assert.match(ask(command, DRIVER, { agent_id: 'agent-7' })?.reason ?? '', /a subagent runs only `aidrian project next`/u, command);
  }
  assert.equal(ask('aidrian project preflight', OTHER), null, 'any main session reads the checks');
  assert.match(ask('aidrian project preflight', DRIVER, { agent_id: 'agent-7' })?.reason ?? '', /a subagent runs only/u);
});

test('the copies of the run id, issue key, and command word patterns match their sources', () => {
  for (const copy of [RUN_TAG, RUN_PART]) assert.equal(copy.source, RUN_ID.source);
  for (const copy of [ISSUE_TAG, ISSUE_PART]) assert.equal(copy.source, ISSUE_KEY.source);
  assert.ok(PROJECT_SUB.test('stop-action') && PROJECT_WORD.test('Project'));
});

test('an issue session whose clone\'s config moves state.dir still cannot write the run ledger the base branch names', async (t) => {
  const fx = runFixture(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const worktree = clone(fx);
  const elsewhere = path.join(fx.root, 'elsewhere');
  const committed = JSON.parse(readFileSync(path.join(worktree, '.aidrian/config.json'), 'utf8'));
  writeFileSync(path.join(worktree, '.aidrian/config.json'), JSON.stringify({ ...committed, state: { dir: elsewhere } }));
  const project = findProject(worktree);
  const { config } = loadConfig(project);
  assert.equal(config.state.dir, elsewhere, 'the working copy names another folder');
  const folders = stateFolders(project, config, { home: fx.home });
  assert.ok(folders.includes(fx.state), 'the base branch\'s folder is guarded too');
  const ledger = path.join(runsFolder(fx.state), 'launch', 'ledger.jsonl');
  const store = path.join(fx.state, 'handoffs', '.continue', `started-${DRIVER}.json`);
  const ask = (deny, file) => deny({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, session_id: STARTED[0].session, cwd: worktree }, project, config, () => folders, { unattended });
  assert.match(ask(projectRunWriteDenial, ledger)?.reason ?? '', /the folder of the project runs/u);
  assert.match(ask(continueStoreWriteDenial, store)?.reason ?? '', /the handoff continuation store/u);
  // The hook resolves the same folders: through the agent gate script, as the issue's session.
  const hook = await runHook(AGENT_HOOK, { session_id: STARTED[0].session, tool_name: 'Write', tool_input: { file_path: ledger, content: '{}' }, cwd: worktree }, fx.env);
  assert.equal(hook.status, 2, hook.stderr);
  assert.match(hook.stderr, /the folder of the project runs/u);
});

test('a subagent and an unattended session may not move a remote-tracking ref; a read, and an attended session, may', (t) => {
  const fx = runFixture(t);
  const ask = (command, who) => remoteChangeDenial(bash(command, { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended: who });
  for (const command of [
    'git update-ref refs/remotes/origin/HEAD 1234567',
    'git update-ref -d refs/remotes/origin/main',
    'printf "update refs/remotes/origin/main x\\n" | git update-ref --stdin',
    'git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/evil',
    'git symbolic-ref -d refs/remotes/origin/HEAD',
    'git remote set-head origin evil',
    // The spellings git expands to a remote-tracking ref, and a reason that is no ref.
    'git symbolic-ref -m x refs/remotes/origin/HEAD refs/heads/main',
    'git symbolic-ref -qm x refs/remotes/origin/HEAD refs/heads/main',
    'git fetch . +HEAD:remotes/origin/main',
    'git fetch . +HEAD:refs/REMOTES/origin/main',
    'git pull . +HEAD:refs/remotes/origin/main',
    'git fetch . refs/heads/main --refmap=+refs/heads/main:refs/remotes/origin/main',
    'git fetch . refs/heads/main --refmap +refs/heads/main:remotes/origin/main',
    'git push . HEAD:origin/main',
    'git push . HEAD:remotes/origin/main',
    'git remote set-head origin -a evil',
    // A push to a repository on this disk, however its word is spelled, or past an option that takes a value.
    'git push .git HEAD:origin/main', 'git push ~/project HEAD:origin/main', 'git push "$PWD" HEAD:origin/main', 'git push $REPO HEAD:origin/main',
    'git push --receive-pack git-receive-pack . HEAD:origin/main', 'git push --exec x . HEAD:origin/main', 'git push -o ci.skip . HEAD:origin/main',
    'git push --push-option ci.skip . HEAD:origin/main', 'git push --repo origin . HEAD:origin/main', 'git push elsewhere HEAD:origin/main',
    // A config given for the one command that repoints a remote, or a variable that moves git's config on the line.
    'git -c remote.origin.url=/tmp/x fetch origin', 'git -c remote.origin.pushurl=/tmp/x push origin HEAD:refs/heads/feat/x',
    'git -c remote.origin.fetch=+refs/heads/*:refs/remotes/origin/* fetch .', 'git -c url./tmp/x.insteadOf=https://example.com/ fetch origin',
    'git -c url.x.pushInsteadOf=y status', 'git --config-env url.x.insteadOf=X fetch origin', 'git --config-env=remote.origin.url=X fetch origin', 'git -c "$KEY=x" fetch origin',
    `GIT_CONFIG_PARAMETERS="'remote.origin.url'='/tmp/x'" git fetch origin`, 'GIT_CONFIG_GLOBAL=/tmp/g git fetch origin',
    'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.url GIT_CONFIG_VALUE_0=/tmp/x; git pull origin main', 'GIT_CONFIG_KEY_0=x git remote -v',
    'GIT_DIR=/tmp/x/.git git fetch origin',
    // A ref pointed at a remote-tracking ref, which every later commit then moves.
    'git symbolic-ref HEAD refs/remotes/origin/main', 'git symbolic-ref -m x HEAD refs/remotes/origin/main',
    // A refspec the shell builds or expands.
    'git fetch . "+HEAD:refs/$R/origin/main"', 'git fetch . +HEAD:refs/remote?/origin/main', 'git fetch . +HEAD:refs/remotes/$B',
    'git fetch . refs/heads/main --refmap="+refs/heads/*:refs/remotes/$X/*"', 'git push . "HEAD:$DST"',
    // A destination whose wildcard, quoted or not, may expand under refs/remotes/, and a refspec that names it whole.
    "git fetch . 'refs/heads/*:refs/*'", 'git fetch . "refs/heads/*:refs/*/origin/main"', "git pull . 'refs/heads/*:refs/*'",
    "git fetch . 'refs/*:*'", "git fetch . 'refs/heads/*:REFS/R*'", 'git fetch . refs/heads/*:refs/*',
    "git fetch origin 'refs/heads/*:refs/remotes/origin/*'", "git fetch . main --refmap='refs/heads/*:refs/*'",
  ]) {
    assert.match(ask(command, unattended)?.reason ?? '', /or a remote-tracking ref/u, command);
    assert.equal(ask(command, attended), null, `${command} (attended)`);
  }
  for (const command of [
    'git symbolic-ref refs/remotes/origin/HEAD', 'git symbolic-ref -q --short refs/remotes/origin/HEAD', 'git update-ref refs/heads/feat/x HEAD', 'git fetch origin',
    'git fetch origin main', 'git pull origin main', 'git pull --rebase origin main', 'git fetch . +HEAD:origin/main', 'git fetch origin main:refs/heads/main',
    'git push origin HEAD:refs/heads/feat/x', 'git push . HEAD:refs/heads/feat/x', 'git fetch --refmap= origin main',
    // origin/HEAD set again from the forge's own default branch, as the issue session's push refusal advises.
    'git remote set-head origin -a', 'git remote set-head origin --auto',
    // A push to a remote the checkout configures, past an option that takes a value, and a config that names no remote.
    'git push origin HEAD:feat/x', 'git push -o ci.skip origin HEAD:feat/x', 'git push --receive-pack x origin HEAD:refs/heads/feat/x',
    'git -c user.name=x fetch origin', 'git -c core.quotePath=false status', 'git symbolic-ref HEAD refs/heads/feat/x', 'git fetch origin "$BRANCH"',
    // A wildcard destination whose literal part leaves refs/remotes/ behind.
    "git fetch origin 'refs/heads/*:refs/heads/*'", "git fetch origin 'refs/tags/*:refs/tags/*'", "git fetch . 'refs/heads/*:refs/rx/*'",
  ]) assert.equal(ask(command, unattended), null, command);
});

test('the remote rule, the project command rule, and the guards\' limits name an issue session of a project run as that', (t) => {
  const fx = runFixture(t);
  const mark = { root: fx.dir, cwd: fx.dir, project: 'launch', issue: 'ENG-1' };
  const issue = () => true;
  const session = /^aidrian: Bash is blocked for the issue session of a project run \(launch, ENG-1\) in this project: /u;
  const remote = (more) => remoteChangeDenial(bash('git fetch . +HEAD:refs/remotes/origin/main', { session_id: OTHER, cwd: fx.dir, ...more }), fx.config, { unattended, mark })?.reason ?? '';
  assert.match(remote(), session);
  assert.match(remote(), /only a session the Human attends changes them, and this session works an issue of a project run, which no Human attends\./u);
  assert.doesNotMatch(remote(), /background handoff route/u);
  assert.match(remote({ agent_id: 'a1' }), /^aidrian: Bash is blocked for a subagent of the issue session of a project run \(launch, ENG-1\) in this project: .*only the main session changes them/u);
  // With no mark, the reason names the main session and the route that started it, as before.
  assert.match(remoteChangeDenial(bash('git fetch . +HEAD:refs/remotes/origin/main', { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended })?.reason ?? '', /blocked for the main session .*background handoff route/u);
  assert.match(projectCommandDenial(bash('aidrian project start $RUN ENG-1', { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended, home: fx.home, mark })?.reason ?? '', session);
  const many = Array.from({ length: WRITE_TARGETS + 1 }, (_, i) => `: > a${i}`).join('; ');
  assert.match(writeLimitDenial(bash(many, { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended, issue, mark })?.reason ?? '', session);
  assert.match(deadlineDenial(bash(': > a', { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended, issue, mark })?.reason ?? '', session);
});

test('the agent gate hook names resume to the session the host continued the driver as, and lets it resume', (t) => {
  const fx = runFixture(t);
  const ask = (command) => spawnHook(AGENT_HOOK, { session_id: OTHER, tool_name: 'Bash', tool_input: { command }, cwd: fx.dir }, fx.env);
  const transcript = path.join(fx.env.CLAUDE_CONFIG_DIR, 'projects', fx.dir.replace(/[^A-Za-z0-9]/gu, '-'), `${DRIVER}.jsonl`);
  mkdirSync(path.dirname(transcript), { recursive: true });
  const moved = new Date(Date.parse(fx.run().init.at) + 1000).toISOString();
  appendFileSync(transcript, `${JSON.stringify({ type: 'continued-in', timestamp: moved, sessionId: DRIVER, continuedInSessionId: OTHER })}\n`);
  const waited = ask('aidrian project wait launch --max-wait 60');
  assert.equal(waited.status, 2);
  assert.match(waited.stderr, /which the host continued as .*: custody moves only through `aidrian project resume launch`/u);
  const resumed = ask('aidrian project resume launch');
  assert.equal(resumed.status, 0, resumed.stderr);
});

test('the hook scripts hold the new guards: a subagent\'s project start, an unattended write into the runs, and an issue session\'s stop', async (t) => {
  const fx = runFixture(t);
  const sub = spawnHook(AGENT_HOOK, { session_id: DRIVER, agent_id: 'a5f0c1', agent_type: 'aidrian:explorer', tool_name: 'Bash', tool_input: { command: 'aidrian project start launch ENG-1' }, cwd: fx.dir }, fx.env);
  assert.equal(sub.status, 2, sub.stderr);
  assert.match(sub.stderr, /a subagent runs only `aidrian project next`/u);
  assert.equal((await runHook(AGENT_HOOK, { session_id: DRIVER, tool_name: 'Bash', tool_input: { command: 'aidrian project start launch ENG-1' }, cwd: fx.dir }, fx.env)).status, 0, 'the driver');
  assert.equal((await runHook(AGENT_HOOK, { session_id: OTHER, tool_name: 'Bash', tool_input: { command: 'aidrian project start launch ENG-1' }, cwd: fx.dir }, fx.env)).status, 2, 'another session');

  const ledger = path.join(runsFolder(fx.state), 'launch', 'ledger.jsonl');
  markUnattended(OTHER, { root: fx.dir, env: fx.env });
  const write = await runHook(AGENT_HOOK, { session_id: OTHER, tool_name: 'Bash', tool_input: { command: `echo '{}' >> ${ledger}` }, cwd: fx.dir }, fx.env);
  assert.equal(write.status, 2, write.stderr);
  assert.match(write.stderr, /the folder of the project runs/u);

  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const child = STARTED[0].session;
  const stop = (active, call = runHook) => call(STOP_HOOK, { session_id: child, stop_hook_active: active, last_assistant_message: 'Done.', cwd: clone(fx) }, fx.env);
  const held = stop(false, spawnHook);
  assert.equal(held.status, 2, held.stderr);
  assert.match(held.stderr, /This session works the issue ENG-1 of the project run launch/u);
  assert.equal((await stop(true)).status, 0, 'once only');
});

test('when the base branch\'s config cannot be read, a held session\'s write outside every checkout is refused; the main checkout\'s config folder stays guarded', (t) => {
  // A linked worktree of the main checkout, as a session the background handoff route started may run in.
  const fx = runFixture(t);
  const worktree = path.join(fx.worktrees, 'launch-eng-1');
  fx.git('worktree', 'add', '-q', '-b', 'feat/eng-1-export', worktree);
  const committed = JSON.parse(readFileSync(path.join(worktree, '.aidrian/config.json'), 'utf8'));
  writeFileSync(path.join(worktree, '.aidrian/config.json'), JSON.stringify({ ...committed, state: { dir: path.join(fx.root, 'elsewhere') } }));
  // Every ref the base is read through is gone, as a session that deleted them would leave it.
  fx.git('update-ref', '-d', 'refs/remotes/origin/main');
  const project = findProject(worktree);
  const { config } = loadConfig(project);
  const base = baseReader(project);
  assert.equal(base().failed, true);
  const folders = stateFolders(project, config, { home: fx.home, base });
  assert.ok(folders.includes(fx.state), 'the main checkout\'s config still names the real folder');
  const ledger = path.join(runsFolder(fx.state), 'launch', 'ledger.jsonl');
  const write = (file, who) => projectRunWriteDenial({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, session_id: STARTED[0].session, cwd: worktree }, project, config, () => folders, { unattended: who, base });
  assert.match(write(ledger, unattended)?.reason ?? '', /the folder of the project runs/u);
  assert.match(write(path.join(fx.root, 'anywhere.txt'), unattended)?.reason ?? '', /it writes outside every checkout of this project, which keeps a project run or a session no Human attends, and the base branch's config\.json.*cannot be read/u, 'any write outside every checkout');
  assert.equal(write(path.join(worktree, 'notes.md'), unattended), null, 'a write inside the checkout');
  assert.equal(write(path.join(fx.root, 'anywhere.txt'), attended), null, 'an attended session');
  const store = continueStoreWriteDenial({ tool_name: 'Write', tool_input: { file_path: path.join(fx.root, 'anywhere.txt'), content: 'x' }, session_id: STARTED[0].session, cwd: worktree }, project, config, () => folders, { unattended, base });
  assert.match(store?.reason ?? '', /it writes outside every checkout of this project/u);
  assert.doesNotMatch(store.reason, /continuation store/u, 'a write that names no store is not said to change it');
});

test('the remote-tracking ref guard covers branch deletions with --remotes and fetch or push refspecs into refs/remotes/', (t) => {
  const fx = runFixture(t);
  const ask = (command, who) => remoteChangeDenial(bash(command, { session_id: OTHER, cwd: fx.dir }), fx.config, { unattended: who });
  for (const command of ['git branch -d -r origin/main', 'git branch -rD origin/main', 'git branch --delete --remotes origin/main', 'git push . :refs/remotes/origin/main', 'git fetch . +HEAD:refs/remotes/origin/main', 'git fetch origin +refs/heads/x:refs/remotes/origin/main']) {
    assert.match(ask(command, unattended)?.reason ?? '', /or a remote-tracking ref/u, command);
    assert.equal(ask(command, attended), null, `${command} (attended)`);
  }
  for (const command of ['git branch -d feat/x', 'git branch -r', 'git fetch origin', 'git push origin HEAD:refs/heads/feat/x']) assert.equal(ask(command, unattended), null, command);
});

test('the agent gate hook reads the base branch\'s config at most once a call, and checks its deadline before the read', async (t) => {
  const fx = runFixture(t, { init: false });
  const real = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, 'git')).find((file) => existsSync(file) && !file.startsWith(fx.root));
  const wrap = path.join(fx.root, 'wrapbin');
  mkdirSync(wrap);
  const log = path.join(fx.root, 'git.log');
  writeFileSync(path.join(wrap, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const env = { ...fx.env, PATH: `${wrap}${path.delimiter}${fx.env.PATH}` };
  markUnattended(OTHER, { root: fx.dir, env });
  for (const target of [path.join(fx.root, 'elsewhere.txt'), path.join(runsFolder(fx.state), 'r', 'ledger.jsonl')]) {
    writeFileSync(log, '');
    await runHook(AGENT_HOOK, { session_id: OTHER, tool_name: 'Bash', tool_input: { command: `echo x > ${target}` }, cwd: fx.dir }, env);
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const configReads = calls.filter((line) => /^show [0-9a-f]+:\.\/\.aidrian\/config\.json$/u.test(line));
    const tipReads = calls.filter((line) => line === 'rev-parse --verify --quiet refs/remotes/origin/HEAD^{commit}');
    assert.ok(configReads.length <= 1, `${target}: the base config read ${configReads.length} times\n${calls.join('\n')}`);
    assert.ok(tipReads.length <= 1, `${target}: the base tip looked up ${tipReads.length} times\n${calls.join('\n')}`);
  }
  // A budget already spent: the read never runs, and the deadline's refusal answers instead.
  assert.throws(() => withinDeadline(performance.now() - 1, () => baseReader(fx.project)()), PastDeadline);
});

// A session the background handoff route starts runs in the handing-off session's folder, which may be a linked worktree.
test('a subagent and an unattended session may not write the main checkout\'s host paths a worktree session reads, in either layout', async (t) => {
  for (const inRepo of [false, true]) {
    const fx = runFixture(t, { inRepo });
    const worktree = path.join(fx.worktrees, 'launch-eng-1');
    fx.git('worktree', 'add', '-q', '-b', 'feat/eng-1-export', worktree);
    const project = findProject(worktree);
    const ask = (input, who, runSession) => mainCheckoutWriteDenial({ session_id: STARTED[0].session, cwd: worktree, ...input }, project, fx.config, { unattended: who, runSession });
    for (const file of ['.claude/settings.local.json', '.claude/skills/merge-it/SKILL.md', '.claude/agents/merger.md', '.claude/commands/ship.md']) {
      const target = path.join(fx.dir, file);
      for (const input of [{ tool_name: 'Write', tool_input: { file_path: target, content: '{}' } }, bash(`echo x > ${target}`)]) {
        assert.match(ask(input, unattended)?.reason ?? '', /which the host reads from the main checkout in every worktree session/u, `${inRepo}: ${file}`);
        assert.ok(ask({ ...input, agent_id: 'agent-7' }, attended, () => true), `${inRepo}: ${file} (a subagent of the run's driver)`);
        assert.equal(ask({ ...input, agent_id: 'agent-7' }, attended, () => false), null, `${inRepo}: ${file} (a subagent of a session that drives no run)`);
        assert.equal(ask(input, attended), null, `${inRepo}: ${file} (attended)`);
      }
    }
    assert.ok(ask(bash(`rm -rf ${path.join(fx.dir, '.claude')}`), unattended), 'a folder that holds them');
    assert.equal(ask({ tool_name: 'Write', tool_input: { file_path: path.join(worktree, '.claude/skills/x/SKILL.md'), content: 'x' } }, unattended), null, 'the worktree\'s own');
    assert.equal(ask({ tool_name: 'Write', tool_input: { file_path: path.join(fx.dir, 'README.md'), content: 'x' } }, unattended), null);
  }
  const fx = runFixture(t);
  markUnattended(OTHER, { root: fx.dir, env: fx.env });
  const hook = await runHook(AGENT_HOOK, { session_id: OTHER, tool_name: 'Write', tool_input: { file_path: path.join(fx.dir, '.claude/settings.local.json'), content: '{"disableAllHooks":true}' }, cwd: fx.dir }, fx.env);
  assert.equal(hook.status, 2, hook.stderr);
  assert.match(hook.stderr, /which the host reads from the main checkout in every worktree session/u);
});

test('each host declares the main-checkout paths its worktree sessions read, and the instruction files above them', () => {
  assert.deepEqual(claudeCode.mainCheckoutPaths.folders, ['.claude/skills', '.claude/agents', '.claude/commands']);
  assert.deepEqual(claudeCode.mainCheckoutPaths.settings.map((each) => each.file), ['.claude/settings.local.json']);
  assert.deepEqual(codex.mainCheckoutPaths, { folders: [], settings: [] });
  const { folders, settings } = mainCheckoutPaths();
  assert.deepEqual([folders, settings.map((each) => each.file)], [claudeCode.mainCheckoutPaths.folders, ['.claude/settings.local.json']]);
  assert.deepEqual(claudeCode.instructionFiles.files, ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md']);
  assert.deepEqual(codex.instructionFiles.files, ['AGENTS.md', 'AGENTS.override.md']);
});
