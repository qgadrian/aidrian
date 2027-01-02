// A project run from start to end with no Human (docs/config.md#full-autonomy), for the tests that play one: a background
// continuation starts it, its one issue's session works confined, and an issue that waits on input only a person can give
// stays blocked. The run is test/project-start-fixture.mjs's, and the pull requests' forge is
// test/merge-trust-fixture.mjs's, with the real commands in this process: no real session, forge, or home.
// Each test file plays one issue, since two starts in one file pass its child processes (scripts/run-tests.mjs).

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { anchorClones } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { resolveQuestion } from '../plugins/aidrian/lib/decisions-cli.mjs';
import { resolveFullAutonomy } from '../plugins/aidrian/lib/full-autonomy.mjs';
import { noteFrom } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { replaceEnv } from '../plugins/aidrian/lib/hook-io.mjs';
import { runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { CAPPED, emptyState, FINISHED, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { DELIVERS, HEAD, cliForge, forged, plannedOn, trailOf } from './merge-trust-fixture.mjs';
import { DRIVER, runFixture } from './project-start-fixture.mjs';

// The continuation the handoff gate started, which drives the run.
const NEXT = 'abcd1234-0000-4000-8000-00000000f001';
const KEY = 'ENG-1';
export const PR = 11;
// Only a person can create the account it needs, so the tracker blocks it on an open issue outside the project.
const BLOCKED = { key: 'ENG-2', branch: 'feat/eng-2-billing', status: 'unstarted', priority: 2, blockedBy: ['OPS-9'] };
// The line of `next` that names it.
const WAITS = 'blocked ENG-2 waiting OPS-9';
// One old decision nobody reviewed, which pauses its domain, `ux`.
const PAUSED = 'Rule.\n<!-- aidrian:decision id=old-one status=unconfirmed class=copy domain=ux date=2026-01-01 pr=none -->\n';
const NO = { storedData: false, external: false, pricingOrContract: false, reachesUsersUnreviewed: false };

// The project with both switches on, its run started by the continuation the gate started, and the forge of the issue's
// pull request, which changes `files` on `branch`.
export function openRun(t, { branch, files }) {
  const local = { handoff: { background: 'on' }, autonomy: { full: { enabled: true } }, github: { autoMerge: 'on' } };
  const fx = runFixture(t, {
    init: false,
    projectRun: { allow: true, unverifiedHosts: true, fullAuto: true },
    config: {
      autonomy: { full: { allow: true } }, session: { handoff: { mode: 'auto', continue: 'background' } }, tracker: { provider: 'linear' },
      github: { requiredChecks: ['e2e'], autoMerge: { allow: true, strategy: 'squash', deleteBranch: true, includeGuardedPaths: true } },
      decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' },
    },
    local,
    files: { 'docs/copy.md': PAUSED },
  });
  const text = JSON.stringify(fx.committed);
  const { forge } = cliForge(text);
  const { viewer, conversationComments, reviews, reviewComments, compare, tree, changesOnto } = forge;
  const url = `https://github.com/acme/widgets/pull/${PR}`;
  const changed = files.map((file) => ({ path: file, changeType: 'MODIFIED' }));
  const view = { ...forge.change(), number: PR, url, files: changed, changedFiles: changed.length, headRefName: branch, isCrossRepository: false, state: 'OPEN', mergedAt: null };
  fx.forge.trails[PR] = trailOf(text, { url, files: changed, filesTotal: changed.length, headRef: branch, title: 'feat: a change', body: `Fixes ${KEY}` });
  Object.assign(fx.forge, {
    viewer, conversationComments, reviews, reviewComments, compare, tree, changesOnto, change: () => view,
    pull: () => ({ head: { sha: HEAD }, commits: 1 }), changeCommits: () => [{ sha: HEAD, commit: { message: 'feat: a change' } }],
  });
  writeFileSync(path.join(fx.env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: true }));
  assert.ok(noteFrom(fx.store, NEXT, { slug: 'next-run', chain: 1, brief: path.join(fx.state, 'handoffs/2026-12-01-next-run.md'), route: 'background', parent: DRIVER }));
  assert.ok(markUnattended(NEXT, { root: fx.dir, cwd: fx.dir, env: fx.env }));
  fx.claude.sessions.push({ id: 'abcd1234', sessionId: NEXT, name: 'next-run', kind: 'background', cwd: fx.dir });
  writeFileSync(path.join(fx.env.CLAUDE_CONFIG_DIR, 'projects', fx.dir.replace(/[^A-Za-z0-9]/gu, '-'), `${NEXT}.jsonl`), `${JSON.stringify({ type: 'permission-mode', permissionMode: 'acceptEdits', sessionId: NEXT })}\n`);
  const file = path.join(fx.dir, 'snapshot.json.input');
  writeFileSync(file, JSON.stringify({ issues: [{ key: KEY, branch, status: 'unstarted', priority: 1 }, BLOCKED], outside: [{ key: 'OPS-9', status: 'unstarted' }], teams: ['ENG', 'OPS'] }));

  // `act` in this process as the session `session`, with its environment, home, and clone anchor.
  const acting = (session, act) => {
    const saved = { ...process.env };
    replaceEnv({ ...fx.as(session), HOME: fx.home });
    anchorClones({ session, env: process.env, home: fx.home });
    try {
      return act();
    } finally {
      anchorClones(null);
      replaceEnv(saved);
    }
  };
  // The driver's command `aidrian project <args>`, which exits 0: its lines. The agent gate hook's answer for each is
  // test/project-unattended-start.test.mjs's.
  const drive = (...args) => {
    const answer = fx.cmd(args, { session: NEXT });
    assert.deepEqual([answer.exitCode, answer.err], [0, []], args.join(' '));
    return answer.out.join('\n').split('\n');
  };
  // `act` as the session `session` of an issue, confined: while it runs, the main checkout is denied but its git folder,
  // whose objects the clone borrows, as the sandbox a start sets reopens that folder alone (claude-code-sandbox.mjs).
  const denied = ['.aidrian.local.json', '.aidrian', ''].map((name) => path.join(fx.dir, name));
  const modes = denied.map((each) => statSync(each).mode & 0o777);
  const confined = (session, act) => acting(session, () => {
    for (const each of denied) chmodSync(each, each === denied.at(-1) ? 0o100 : 0o000);
    try {
      return act();
    } finally {
      for (const at of [2, 1, 0]) chmodSync(denied[at], modes[at]);
    }
  });
  drive('init', 'launch', '--file', file);
  assert.deepEqual([fx.run().init.session, fx.run().init.unattended], [NEXT, true]);
  // Sets this machine's full autonomy switch, which the driver's next `wait` writes to the run's machine.json.
  const machine = (enabled) => writeFileSync(denied[0], JSON.stringify({ ...local, autonomy: { full: { enabled } } }));
  return { ...fx, view, drive, confined, machine };
}

// Starts the issue, and returns its session's id and clone.
export function begin(fx) {
  const started = fx.drive('start', 'launch', KEY).find((line) => line.startsWith('started '));
  const { id, sessionId: session } = fx.claude.sessions.at(-1);
  assert.equal(started, `started ${KEY} attempt 1 session ${id}`);
  return { session, work: fx.rows().findLast((row) => row.event === 'start').cwd };
}

// The session's `aidrian decisions resolve` of a copy decision in `ux`, as the command prints it.
const decide = (fx, { session, work }) => fx.confined(session, () => {
  const project = projectAt(work);
  return resolveQuestion(project, { domain: 'ux', class: 'copy', reversible: NO }, { autonomy: () => resolveFullAutonomy({ project, forge: fx.forge }) });
});

// The session's `aidrian pr auto-merge <n> --check` on its pull request, with the review record `review` writes, one it
// finished by default: { code, out, err }.
export function gate(fx, { session, work }, review = forged()) {
  const [out, err] = [[], []];
  const code = fx.confined(session, () => {
    const project = projectAt(work);
    const record = emptyState(PR, 'acme/widgets');
    review(record);
    // Planned under the settings the run's committed config holds, as the review step records them.
    if ((FINISHED.has(record.outcome?.status) || CAPPED.has(record.outcome?.status)) && !Object.hasOwn(record.outcome, 'settings')) record.outcome.settings = plannedOn(JSON.stringify(fx.committed));
    writeLocalState(project, record);
    return runAutoMergeCommand([String(PR), '--check'], project, { forge: fx.forge, session, home: fx.home, runHost: DELIVERS, out: { log: (line) => out.push(line), error: (line) => err.push(line) } });
  });
  return { code, out, err };
}

// The session merges its pull request, hands the result over, and ends.
function merge(fx, { session, work }) {
  Object.assign(fx.view, { state: 'MERGED', mergedAt: new Date(Date.now() + 60_000).toISOString() });
  const file = path.join(fx.root, 'result.json');
  writeFileSync(file, JSON.stringify({ status: 'merged', pr: PR }));
  const handed = fx.confined(session, () => fx.cmd(['result', 'launch', KEY, '--file', file], { session, cwd: work }));
  assert.deepEqual([handed.exitCode, handed.err], [0, []]);
  fx.claude.states[session] = 'done';
}

// Plays the run in which the issue's session lands a pull request that changes `files` on `branch`: from its start to
// `end`, each command answers in the words and the exit code that ask nobody. `asks(decide)`, when given, is what the
// session asks before its pull request, with `decide()` its `aidrian decisions resolve`; `notes` the lines the merge gate
// adds to its answer.
export function playRun(t, { branch, files, asks = () => {}, notes = [] }) {
  if (process.getuid?.() === 0) return t.skip(`${SKIP_REQUIRES}a non-root user, since root reads a folder whatever its mode`);
  const fx = openRun(t, { branch, files });
  const { drive } = fx;
  assert.deepEqual(drive('next', 'launch'), [`next ${KEY} ${branch}`, WAITS]);

  const issue = begin(fx);
  asks(() => decide(fx, issue));
  const allowed = `auto-merge allowed for #${PR} at ${HEAD.slice(0, 7)}, this check merges nothing: squash, delete the branch, keep the worktree`;
  assert.deepEqual(gate(fx, issue), { code: 0, out: [allowed, ...notes], err: [] });
  merge(fx, issue);

  assert.deepEqual(drive('wait', 'launch', '--max-wait', '0'), [`result ${KEY} merged -> done`, 'idle']);
  const { owed } = JSON.parse(drive('report', 'launch', '--json').join('\n'));
  assert.deepEqual(owed.map((each) => [each.key, each.outcome, each.status, each.label]), [[KEY, 'merged', 'completed', null]], 'no label that waits on the Human');
  assert.deepEqual(drive('recorded', 'launch', KEY), [`recorded ${KEY}`]);

  assert.deepEqual(drive('next', 'launch'), ['done', WAITS], 'done, with the blocked issue named');
  assert.equal(fx.claude.starts().length, 1, 'the blocked issue never started');
  const summary = drive('summary', 'launch');
  assert.ok(summary.includes('- Issues: 2, 1 done, 1 blocked'), summary.join('\n'));
  assert.match(summary.find((line) => line.startsWith(`| ${BLOCKED.key} `)), /OPS-9/u);
  assert.equal(summary[summary.indexOf('## Parked decisions') + 2], 'None.', 'no decision waits for the Human');
  drive('end', 'launch');
  assert.equal(fx.rows().at(-1).event, 'end');
  return undefined;
}
