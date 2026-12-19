// One project run from start to end with no Human (docs/config.md#full-autonomy): a background continuation starts it,
// and it works through an issue whose session meets a decision in a paused domain, one whose pull request passes, one
// whose pull request changes a guarded path, and one that waits on input only a person can give. Each piece has its own
// tests; this one plays them together, with the real commands in this process, and holds each answer to the words and
// exit code that ask nobody. The run is test/project-start-fixture.mjs's, and the pull requests' forge is
// test/merge-trust-fixture.mjs's: no real session, forge, or home. Every issue session is confined, so its own commands
// run with the main checkout denied, as its sandbox denies it.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { anchorClones } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { resolveQuestion } from '../plugins/aidrian/lib/decisions-cli.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { resolveFullAutonomy } from '../plugins/aidrian/lib/full-autonomy.mjs';
import { noteFrom } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { replaceEnv } from '../plugins/aidrian/lib/hook-io.mjs';
import { runAutoMergeCommand } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { markUnattended } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { cliForge, forged, HEAD, trailOf } from './merge-trust-fixture.mjs';
import { DRIVER, runFixture } from './project-start-fixture.mjs';

// The continuation the handoff gate started, which drives the run.
const NEXT = 'abcd1234-0000-4000-8000-00000000f001';
const GUARDED = '.github/workflows/ci.yml';
const PULLS = {
  'ENG-1': { pr: 11, branch: 'feat/eng-1-export', files: ['src/export.js'] },
  'ENG-2': { pr: 12, branch: 'feat/eng-2-import', files: ['src/import.js'] },
  'ENG-3': { pr: 13, branch: 'ci/eng-3-cache', files: ['src/cache.js', GUARDED] },
};
const SNAPSHOT = {
  issues: [
    ...Object.entries(PULLS).map(([key, { branch }], at) => ({ key, branch, status: 'unstarted', priority: at + 1 })),
    // Only a person can create the account it needs, so the tracker blocks it on an open issue outside the project.
    { key: 'ENG-4', branch: 'feat/eng-4-billing', status: 'unstarted', priority: 4, blockedBy: ['OPS-9'] },
  ],
  outside: [{ key: 'OPS-9', status: 'unstarted' }],
  teams: ['ENG', 'OPS'],
};
// One old decision nobody reviewed, which pauses its domain, `ux`.
const PAUSED = 'Rule.\n<!-- aidrian:decision id=old-one status=unconfirmed class=copy domain=ux date=2026-01-01 pr=none -->\n';
const NO = { storedData: false, external: false, pricingOrContract: false, reachesUsersUnreviewed: false };

// The project with both switches on, its continuation started by the gate, and the pull requests' forge.
function setup(t) {
  const local = { handoff: { background: 'on' }, autonomy: { full: { enabled: true } }, github: { autoMerge: 'on' } };
  const fx = runFixture(t, {
    init: false,
    projectRun: { allow: true, unverifiedHosts: true, fullAuto: true, maxParallel: 3 },
    config: {
      autonomy: { full: { allow: true } }, session: { handoff: { mode: 'auto', continue: 'background' } }, tracker: { provider: 'linear' },
      github: { requiredChecks: ['e2e'], autoMerge: { allow: true, strategy: 'squash', deleteBranch: true, includeGuardedPaths: true } },
      decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' },
    },
    local,
    files: { 'docs/copy.md': PAUSED },
  });
  const text = JSON.stringify(fx.committed);
  const views = {};
  const { forge } = cliForge(text);
  const { viewer, conversationComments, reviews, reviewComments, compare, tree } = forge;
  Object.assign(fx.forge, { viewer, conversationComments, reviews, reviewComments, compare, tree });
  for (const [key, { pr, branch, files }] of Object.entries(PULLS)) {
    const url = `https://github.com/acme/widgets/pull/${pr}`;
    const changed = files.map((file) => ({ path: file, changeType: 'MODIFIED' }));
    views[pr] = { ...forge.change(), number: pr, url, files: changed, changedFiles: changed.length, headRefName: branch, isCrossRepository: false, state: 'OPEN', mergedAt: null };
    fx.forge.trails[pr] = trailOf(text, { url, files: changed, filesTotal: changed.length, headRef: branch, title: 'feat: a change', body: `Fixes ${key}` });
  }
  Object.assign(fx.forge, {
    change: (ref) => views[ref],
    pull: () => ({ head: { sha: HEAD }, commits: 1 }),
    changeCommits: () => [{ sha: HEAD, commit: { message: 'feat: a change' } }],
    reviewerSeen: () => ({ changes: 4, seen: true }), ciWorkflows: () => ['test'], tokenReads: () => ({ missing: [], unverified: [], unanswered: [] }),
  });
  writeFileSync(path.join(fx.env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: true }));
  assert.ok(noteFrom(fx.store, NEXT, { slug: 'next-run', chain: 1, brief: path.join(fx.state, 'handoffs/2026-12-01-next-run.md'), route: 'background', parent: DRIVER }));
  assert.ok(markUnattended(NEXT, { root: fx.dir, cwd: fx.dir, env: fx.env }));
  fx.claude.sessions.push({ id: 'abcd1234', sessionId: NEXT, name: 'next-run', kind: 'background', cwd: fx.dir });
  writeFileSync(path.join(fx.env.CLAUDE_CONFIG_DIR, 'projects', fx.dir.replace(/[^A-Za-z0-9]/gu, '-'), `${NEXT}.jsonl`), `${JSON.stringify({ type: 'permission-mode', permissionMode: 'acceptEdits', sessionId: NEXT })}\n`);
  const file = path.join(fx.dir, 'snapshot.json.input');
  writeFileSync(file, JSON.stringify(SNAPSHOT));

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
  // The driver's command `aidrian project <args>`: the agent gate hook's answer for it, asked once for each action, lets it
  // through, and the command exits 0. Returns its lines.
  const asked = new Set();
  const drive = (...args) => {
    if (!asked.has(args[0])) {
      const denied = acting(NEXT, () => projectCommandDenial({ session_id: NEXT, tool_name: 'Bash', tool_input: { command: `aidrian project ${args.join(' ')}` }, cwd: fx.dir }, fx.config, { home: fx.home }));
      assert.equal(denied, null, `the hook, on ${args.join(' ')}`);
      asked.add(args[0]);
    }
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
  // This machine's full autonomy switch.
  const machine = (enabled) => writeFileSync(denied[0], JSON.stringify({ ...local, autonomy: { full: { enabled } } }));
  return { ...fx, file, views, drive, confined, machine };
}

// Starts the issue `key`, and returns its session's id and clone.
function begin(fx, key) {
  const started = fx.drive('start', 'launch', key).find((line) => line.startsWith('started '));
  const { id, sessionId: session } = fx.claude.sessions.at(-1);
  assert.equal(started, `started ${key} attempt 1 session ${id}`);
  return { key, session, work: fx.rows().findLast((row) => row.event === 'start' && row.key === key).cwd };
}

// The session's `aidrian decisions resolve` of a copy decision in `ux`, as the command prints it.
const decide = (fx, { session, work }) => fx.confined(session, () => {
  const project = projectAt(work);
  return resolveQuestion(project, { domain: 'ux', class: 'copy', reversible: NO }, { autonomy: () => resolveFullAutonomy({ project, forge: fx.forge }) });
});

// The session's `aidrian pr auto-merge <n> --check` on its pull request, whose review it finished: { code, out, err }.
function gate(fx, { key, session, work }) {
  const { pr } = PULLS[key];
  const [out, err] = [[], []];
  const code = fx.confined(session, () => {
    const project = projectAt(work);
    const record = emptyState(pr, 'acme/widgets');
    forged()(record);
    writeLocalState(project, record);
    return runAutoMergeCommand([String(pr), '--check'], project, { forge: fx.forge, session, home: fx.home, out: { log: (line) => out.push(line), error: (line) => err.push(line) } });
  });
  return { code, out, err };
}

// The session merges its pull request, hands the result over, and ends.
function merge(fx, { key, session, work }) {
  const { pr } = PULLS[key];
  Object.assign(fx.views[pr], { state: 'MERGED', mergedAt: new Date(Date.now() + 60_000).toISOString() });
  const file = path.join(fx.root, `${key}.json`);
  writeFileSync(file, JSON.stringify({ status: 'merged', pr }));
  const handed = fx.confined(session, () => fx.cmd(['result', 'launch', key, '--file', file], { session, cwd: work }));
  assert.deepEqual([handed.exitCode, handed.err], [0, []], key);
  fx.claude.states[session] = 'done';
}

const KEYS = Object.keys(PULLS);
// The line of `next` that names the issue the run never starts.
const WAITS = 'blocked ENG-4 waiting OPS-9';
const allowed = (pr) => `auto-merge allowed for #${pr} at ${HEAD.slice(0, 7)}, this check merges nothing: squash, delete the branch, keep the worktree`;

test('a run a background continuation starts ends with no question to the Human', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads a folder whatever its mode');
  const fx = setup(t);
  const { drive } = fx;
  // With this machine's switch off, the run stops at its first step, and waits for a person.
  fx.machine(false);
  const off = fx.cmd(['init', 'launch', '--file', fx.file], { session: NEXT });
  assert.equal(off.exitCode, 1);
  assert.match(off.err[0], /only under full autonomy .*this machine has not opted in \(autonomy\.full in \.aidrian\.local\.json\); or a person runs `aidrian project init` from an attended session$/u);
  fx.machine(true);

  const preflight = drive('preflight');
  assert.deepEqual(preflight.filter((line) => /^(?:blocker|ask) /u.test(line)).map((line) => line.split(':')[0]), ['ask labels'], 'the tracker answers the labels');
  assert.equal(preflight.filter((line) => line.startsWith('note full-autonomy: full autonomy is on')).length, 1);
  drive('init', 'launch', '--file', fx.file);
  assert.deepEqual([fx.run().init.session, fx.run().init.unattended], [NEXT, true]);
  assert.deepEqual(drive('next', 'launch'), [...KEYS.map((key) => `next ${key} ${PULLS[key].branch}`), WAITS]);
  const [first, second, third] = KEYS.map((key) => begin(fx, key));

  // The non-security decision in a paused domain: decided and on record, not asked.
  const decided = decide(fx, first);
  assert.deepEqual([decided.authority, decided.rule, decided.unattended, decided.pastPause], ['decide', 'mode', null, true], JSON.stringify(decided));
  const logged = readFileSync(logPath(fx.project, fx.config), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((row) => row.event.startsWith('decision_'));
  assert.deepEqual(logged.map((row) => [row.event, row.session_id, row.past_pause]), [['decision_made', first.session, true]]);
  // The pull request that passes, and the one that changes a guarded path, which the gate names.
  assert.deepEqual(gate(fx, second), { code: 0, out: [allowed(12)], err: [] });
  assert.deepEqual(gate(fx, third), { code: 0, out: [allowed(13), `guarded paths the config let through (github.autoMerge.includeGuardedPaths): "${GUARDED}"`], err: [] });

  for (const each of [first, second, third]) merge(fx, each);
  assert.deepEqual(drive('wait', 'launch', '--max-wait', '0'), [...KEYS.map((key) => `result ${key} merged -> done`), 'idle']);
  const { owed } = JSON.parse(drive('report', 'launch', '--json').join('\n'));
  assert.deepEqual(owed.map((each) => [each.key, each.outcome, each.status, each.label]), KEYS.map((key) => [key, 'merged', 'completed', null]), 'no label that waits on the Human');
  for (const key of KEYS) assert.deepEqual(drive('recorded', 'launch', key), [`recorded ${key}`]);

  assert.deepEqual(drive('next', 'launch'), ['done', WAITS], 'done, with ENG-4 named');
  assert.equal(fx.claude.starts().length, 3, 'ENG-4 never started');
  const summary = drive('summary', 'launch');
  assert.ok(summary.includes('- Issues: 4, 3 done, 1 blocked'), summary.join('\n'));
  assert.match(summary.find((line) => line.startsWith('| ENG-4 ')), /OPS-9/u);
  assert.equal(summary[summary.indexOf('## Parked decisions') + 2], 'None.', 'no decision waits for the Human');
  drive('end', 'launch');
  assert.equal(fx.rows().at(-1).event, 'end');
});
