// The agent gate hook lets `aidrian project end RUN` release a session's own driver mark when that mark's run folder
// does not exist, by the same reads the command takes that path on (lib/run-driver.mjs endReleasesMissing), past a
// readable run of the same name in the call's project that names another driver; any other `end` stays the driver's
// (lib/project-run-guard.mjs projectCommandDenial). Kept apart from test/project-run-missing-folder.test.mjs, whose
// child-process budget the guard's project reads would pass.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { projectCommandDenial } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { markDriver, markUnattended, readDriverMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { runFixture } from './project-start-fixture.mjs';

// A session whose driver mark names a run of the same name, `launch`, in another project's state folder.
const ELSEWHERE = 'abcd1234-0000-4000-8000-00000000c003';

test('the hooked end of a marked run whose folder does not exist runs past a readable run of the same name', (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const otherState = path.join(fx.root, 'other-state');
  mkdirSync(path.join(otherState, 'runs'), { recursive: true });
  markDriver(ELSEWHERE, { run: 'launch', root: path.join(fx.root, 'other-project'), state: otherState, env: fx.env });
  const hooked = (command = 'aidrian project end launch') => projectCommandDenial({ tool_name: 'Bash', tool_input: { command }, session_id: ELSEWHERE, cwd: fx.dir }, fx.config, { home: fx.home });
  // While the marked folder is there, the readable run's ledger decides, and it names another driver.
  mkdirSync(path.join(otherState, 'runs', 'launch'));
  assert.match(hooked()?.reason ?? '', /`aidrian project end` is the driver's, and this session is not the driver/u);
  rmSync(path.join(otherState, 'runs', 'launch'), { recursive: true });
  assert.equal(hooked(), null, 'the release of the session\'s own mark');
  assert.equal(hooked('/opt/plugin/bin/aidrian project end launch 2>/dev/null'), null, 'by any path, with a redirect');
  // The release holds only for the environment the host gave the session: a variable set or removed for the command, or
  // an earlier command on its line, could make it read another session or store, and end that one's readable run.
  for (const command of [
    'CLAUDE_CODE_SESSION_ID=abcd1234-0000-4000-8000-00000000d001 aidrian project end launch',
    'env CLAUDE_CODE_SESSION_ID=x aidrian project end launch',
    'X=1 aidrian project end launch',
    'HOME=/tmp/elsewhere aidrian project end launch',
    'env -u XDG_STATE_HOME aidrian project end launch',
    'env -i aidrian project end launch',
    'sudo aidrian project end launch',
    'CLAUDE_CODE_SESSION_ID=x; aidrian project end launch',
    'export CLAUDE_CODE_SESSION_ID=x; aidrian project end launch',
    'export CLAUDE_CODE_SESSION_ID=x\naidrian project end launch',
    '. ./session.env && aidrian project end launch',
    'read CLAUDE_CODE_SESSION_ID <<< x; aidrian project end launch',
    'node --env-file=session.env /opt/plugin/lib/cli.mjs project end launch',
  ]) assert.match(hooked(command)?.reason ?? '', /`aidrian project end` is the driver's, and this session is not the driver/u, command);
  // Only `end`: every other subcommand stays the driver's.
  assert.match(hooked('aidrian project wait launch')?.reason ?? '', /is the driver's/u);
  // A session whose unattended mark names an issue is refused the end by the command, and the hook keeps the rule.
  assert.ok(markUnattended(ELSEWHERE, { root: fx.dir, env: fx.env, tags: { project: 'launch', issue: 'ENG-1' } }));
  assert.match(hooked()?.reason ?? '', /is the driver's/u);
  assert.equal(readDriverMark(ELSEWHERE, { env: fx.env, home: fx.home }).released, undefined, 'the hook releases nothing');
});
