// The agent gate hook lets any session run `aidrian project release-mark RUN`, which can only release the driver mark of
// the session the command runs as, for a run whose folder does not exist, and never ends a run
// (lib/project-run-gate.mjs releaseMark). `aidrian project end` stays the driver's alone, whatever the folder of the
// session's own mark: the hook and the command may read different sessions, so no missing-folder case lets an `end`
// past the ledger (lib/project-run-guard.mjs projectCommandDenial). The release lifts the tracker hold alone: the
// session stays one no Human attends, refused every merge-named tool and every tracker's ready call, on any server
// (lib/project-report.mjs runWriter, lib/tracker-guard.mjs runWriteRefusal). Kept apart from
// test/project-run-missing-folder.test.mjs, whose child-process budget the guard's project reads would pass.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { baseReader } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { runWriter } from '../plugins/aidrian/lib/project-report.mjs';
import { projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { trackerReleased } from '../plugins/aidrian/lib/run-driver.mjs';
import { markDriver, markUnattended, readDriverMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { hookCall } from './hook-call.mjs';
import { DRIVER, OTHER, runFixture } from './project-start-fixture.mjs';

const PRE = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-tracker-pre.mjs');
// A session whose only mark is a driver mark, which it releases.
const RELEASED = 'abcd1234-0000-4000-8000-00000000c004';

// A session whose driver mark names a run of the same name, `launch`, in another project's state folder.
const ELSEWHERE = 'abcd1234-0000-4000-8000-00000000c003';
const NOT_DRIVER = /`aidrian project end` is the driver's, and this session is not the driver/u;

test('the hook lets any session release a driver mark, and keeps a marked run\'s end the ledger driver\'s', (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const otherState = path.join(fx.root, 'other-state');
  mkdirSync(path.join(otherState, 'runs'), { recursive: true });
  markDriver(ELSEWHERE, { run: 'launch', root: path.join(fx.root, 'other-project'), state: otherState, env: fx.env });
  const hooked = (command, session = ELSEWHERE) => projectCommandDenial({ tool_name: 'Bash', tool_input: { command }, session_id: session, cwd: fx.dir }, fx.config, { home: fx.home });

  // The release: any session, any environment the line sets, since the command releases only the mark of the session it
  // runs as, for a run whose folder does not exist, and ends nothing.
  for (const session of [ELSEWHERE, DRIVER, OTHER]) {
    for (const command of [
      'aidrian project release-mark launch',
      '/opt/plugin/bin/aidrian project release-mark launch 2>/dev/null',
      `CLAUDE_CODE_SESSION_ID=${DRIVER} aidrian project release-mark launch`,
      'export CLAUDE_CODE_SESSION_ID=x; aidrian project release-mark launch',
    ]) assert.equal(hooked(command, session), null, `${session}: ${command}`);
  }

  // The end, while the marked folder is there and while it is missing: the call's project holds a readable run `launch`
  // that names another driver, and its ledger decides, whatever the session's own mark says.
  mkdirSync(path.join(otherState, 'runs', 'launch'));
  assert.match(hooked('aidrian project end launch')?.reason ?? '', NOT_DRIVER);
  rmSync(path.join(otherState, 'runs', 'launch'), { recursive: true });
  assert.match(hooked('aidrian project end launch')?.reason ?? '', NOT_DRIVER, 'a missing folder lets no end past the ledger');
  assert.match(hooked('/opt/plugin/bin/aidrian project end launch 2>/dev/null')?.reason ?? '', NOT_DRIVER);
  // The reported repro: the line names the ledger's driver as the command's session, so the command would end its run.
  assert.match(hooked(`CLAUDE_CODE_SESSION_ID=${DRIVER} aidrian project end launch`)?.reason ?? '', NOT_DRIVER);
  for (const command of [
    'env -u XDG_STATE_HOME aidrian project end launch',
    `export CLAUDE_CODE_SESSION_ID=${DRIVER}; aidrian project end launch`,
    '. ./session.env && aidrian project end launch',
    'node --env-file=session.env /opt/plugin/lib/cli.mjs project end launch',
  ]) assert.match(hooked(command)?.reason ?? '', NOT_DRIVER, command);
  // The shell already carries the ledger's driver as its session, so a plain line runs as that driver: the hook reads
  // the payload's session alone, and refuses it.
  const inherited = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = DRIVER;
  try {
    assert.match(hooked('aidrian project end launch')?.reason ?? '', NOT_DRIVER, 'an inherited identity');
  } finally {
    if (inherited === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = inherited;
  }
  // The ledger's driver ends its own run as before.
  assert.equal(hooked('aidrian project end launch', DRIVER), null);
  // Every other driver's subcommand stays the driver's too.
  assert.match(hooked('aidrian project wait launch')?.reason ?? '', /is the driver's/u);
  // A session whose unattended mark names an issue may still run the release, which the command refuses it.
  assert.ok(markUnattended(ELSEWHERE, { root: fx.dir, env: fx.env, tags: { project: 'launch', issue: 'ENG-1' } }));
  assert.equal(hooked('aidrian project release-mark launch'), null);
  assert.match(hooked('aidrian project end launch')?.reason ?? '', NOT_DRIVER);
  assert.equal(readDriverMark(ELSEWHERE, { env: fx.env, home: fx.home }).released, undefined, 'the hook releases nothing');
});

test('a released driver mark lifts the tracker hold alone: a merge-named call on any server stays refused', async (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const hook = (tool, input) => hookCall(PRE, { input: JSON.stringify({ cwd: fx.dir, session_id: RELEASED, tool_name: tool, tool_input: input }), cwd: fx.dir, env: { ...fx.env, HOME: fx.home } });
  // A session no Human attends whose only mark is a driver mark of a run whose folder was never made.
  markDriver(RELEASED, { run: 'gone', root: fx.dir, state: fx.state, env: fx.env });
  const released = fx.cmd(['release-mark', 'gone'], { session: RELEASED });
  assert.equal(released.exitCode, 0, released.err.join('\n'));
  assert.equal(trackerReleased(RELEASED, { env: fx.env, home: fx.home }), true);
  assert.equal(runWriter({ session: RELEASED, env: fx.env, home: fx.home, base: baseReader(fx.project) })?.role, 'unattended', 'still a session no Human attends');
  assert.equal((await hook('mcp__linear__save_comment', { issueId: 'ENG-1', body: 'x' })).status, 0, 'its tracker write runs');
  const merge = await hook('mcp__anything__merge_pr', { pr: 12 });
  assert.equal(merge.status, 2, 'a merge-named tool on a server no tracker maps is still refused');
  assert.match(merge.stderr, /merge_pr is named like a tool that merges, and a session no Human attends never calls one, on any server/u);
  // Linear's PascalCase names, on its own server and on one no tracker maps.
  for (const tool of ['MergePullRequest', 'EnablePullRequestAutoMerge']) {
    assert.match((await hook(`mcp__linear__${tool}`, {})).stderr, /merges code through the tracker.*pr-auto-merge skill/u, tool);
    assert.match((await hook(`mcp__anything__${tool}`, {})).stderr, /is named like a tool that merges, and a session no Human attends never calls one, on any server/u, tool);
  }
  assert.equal((await hook('mcp__linear__MergeIssueLabels', {})).status, 0, 'a label merge merges no code');
});

test('a released driver mark keeps the ready hold on a tracker alias the base branch does not map, or cannot be read', async (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const hook = (tool, input) => hookCall(PRE, { input: JSON.stringify({ cwd: fx.dir, session_id: RELEASED, tool_name: tool, tool_input: input }), cwd: fx.dir, env: { ...fx.env, HOME: fx.home } });
  markDriver(RELEASED, { run: 'gone', root: fx.dir, state: fx.state, env: fx.env });
  const released = fx.cmd(['release-mark', 'gone'], { session: RELEASED });
  assert.equal(released.exitCode, 0, released.err.join('\n'));
  const READY = { id: 'diff-1', statusAction: 'markReadyForReview' };
  const READY_HOLD = /update_diff is called as a tracker's tool that marks a pull request ready, and a session no Human attends never makes that call, on any server\. Mark it ready with `gh pr ready <number>`/u;

  // An alias the working checkout's config declares, and the base branch's does not.
  const file = path.join(fx.dir, '.aidrian', 'config.json');
  const committed = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...committed, tracker: { provider: 'linear', servers: ['acme-linear'] } }));
  const alias = await hook('mcp__acme-linear__update_diff', READY);
  assert.equal(alias.status, 2, 'a ready call through an alias only the working checkout declares');
  assert.match(alias.stderr, READY_HOLD);
  assert.equal((await hook('mcp__acme-linear__update_diff', { id: 'diff-1', statusAction: 'requestChanges' })).status, 0, 'another diff action through it runs');
  assert.equal((await hook('mcp__linear__save_comment', { issueId: 'ENG-1', body: 'x' })).status, 0, 'a tracker write through a known server runs');
  assert.match((await hook('mcp__acme-linear__UpdatePullRequest', READY)).stderr, /UpdatePullRequest is called as a tracker's tool that marks a pull request ready/u, 'the same call by its PascalCase name');
  assert.match((await hook('mcp__linear__update_diff', READY)).stderr, /update_diff marks a pull request ready through the tracker, past the ready hold/u, 'a known server');

  // The base branch's config cannot be read: git names no base branch commit.
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  execFileSync('git', ['-C', fx.dir, 'update-ref', '-d', 'refs/remotes/origin/main'], { stdio: 'pipe', env: gitEnv });
  const unread = await hook('mcp__tracker-proxy__update_diff', READY);
  assert.equal(unread.status, 2, 'a ready call through a server no config names, with the base branch unread');
  assert.match(unread.stderr, READY_HOLD);
  assert.equal((await hook('mcp__linear__save_comment', { issueId: 'ENG-1', body: 'x' })).status, 0, 'a tracker write through a known server still runs');
});
