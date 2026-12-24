// Runs one synchronous `aidrian` command in the test's own process and returns at once, with no promise:
// { status, stdout, stderr }, the shape a spawnSync of bin/aidrian gives with encoding 'utf8'. `options` are spawnSync's
// `cwd` and `env`. It calls the command's own handler, so a test that checks how lib/cli.mjs finds a command or answers
// bad arguments uses cliCall (test/cli-call.mjs) or a process. It runs only RUNS, the handlers that end before they return,
// read no stdin, and never call process.exit: any other command is cliCall's.
import { anchorClones } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { commands as checkCommands } from '../plugins/aidrian/lib/check.mjs';
import { resetGitStall } from '../plugins/aidrian/lib/git.mjs';
import { replaceEnv } from '../plugins/aidrian/lib/hook-io.mjs';
import { commands as snapshotCommands } from '../plugins/aidrian/lib/session-snapshot.mjs';

// Taken once, as this loads, so a test that replaces a command's handler never changes what runs here.
const RUNS = { session: snapshotCommands.session.run, state: checkCommands.state.run };
const textOf = (chunk) => (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));

export function commandCall([name, ...args], { cwd = process.cwd(), env = process.env } = {}) {
  if (!Object.hasOwn(RUNS, name)) throw new Error(`commandCall runs ${Object.keys(RUNS).join(' and ')} alone: call aidrian ${name} with cliCall`);
  const output = { stdout: '', stderr: '' };
  const saved = { cwd: process.cwd(), env: { ...process.env }, exitCode: process.exitCode, stdout: process.stdout.write, stderr: process.stderr.write };
  const keep = (stream) => (chunk) => {
    output[stream] += textOf(chunk);
    return true;
  };
  // What a fresh process starts without: no git call stopped yet, and no clone anchor of an earlier call.
  const fresh = () => {
    resetGitStall();
    anchorClones(null);
  };
  try {
    process.stdout.write = keep('stdout');
    process.stderr.write = keep('stderr');
    fresh();
    process.chdir(cwd);
    replaceEnv(env);
    const status = RUNS[name](args) ?? 0;
    return { status, ...output };
  } finally {
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
    process.exitCode = saved.exitCode;
    process.chdir(saved.cwd);
    replaceEnv(saved.env);
    fresh();
  }
}
