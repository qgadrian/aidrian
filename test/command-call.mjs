// Runs one synchronous `aidrian` command in the test's own process and returns at once, with no promise:
// { status, stdout, stderr }, the shape a spawnSync of bin/aidrian gives with encoding 'utf8'. `options` are spawnSync's
// `cwd`, `env`, and `input`, the text the command reads on stdin. It calls the `run` of the command's own module, so a
// test that checks how lib/cli.mjs finds a command or answers bad arguments uses cliCall (test/cli-call.mjs) or a process.
// It runs only COMMANDS, the plugin's own handlers that end before `run` returns: any other would go on in the test's own
// folder and environment, so cliCall awaits it.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

import { anchorClones } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { commands as checkCommands } from '../plugins/aidrian/lib/check.mjs';
import { resetGitStall } from '../plugins/aidrian/lib/git.mjs';
import { replaceEnv } from '../plugins/aidrian/lib/hook-io.mjs';
import { commands as snapshotCommands } from '../plugins/aidrian/lib/session-snapshot.mjs';
import { stdinReader } from './call-stdin.mjs';

const COMMANDS = { session: snapshotCommands.session, state: checkCommands.state };
const textOf = (chunk) => (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));

export function commandCall([name, ...args], { cwd = process.cwd(), env = process.env, input = '' } = {}) {
  if (!Object.hasOwn(COMMANDS, name)) throw new Error(`commandCall runs ${Object.keys(COMMANDS).join(' and ')} alone: call aidrian ${name} with cliCall`);
  const stdin = stdinReader(input);
  const output = { stdout: '', stderr: '' };
  const saved = { cwd: process.cwd(), env: { ...process.env }, exitCode: process.exitCode, stdout: process.stdout.write, stderr: process.stderr.write, exit: process.exit, readFileSync: fs.readFileSync };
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
    process.exit = (code) => {
      throw new Error(`the command called process.exit(${code ?? ''}): run it as a process`);
    };
    fs.readFileSync = function readFileSync(file, options, ...rest) {
      if (file !== 0 && file !== '/dev/stdin') return saved.readFileSync.call(this, file, options, ...rest);
      return stdin(options);
    };
    // So a module's `import { readFileSync } from 'node:fs'` sees the swap too.
    syncBuiltinESMExports();
    fresh();
    process.chdir(cwd);
    replaceEnv(env);
    const status = COMMANDS[name].run(args);
    if (typeof status?.then === 'function') throw new Error(`aidrian ${name} runs asynchronously: call it with cliCall`);
    return { status: status ?? 0, ...output };
  } finally {
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
    process.exit = saved.exit;
    fs.readFileSync = saved.readFileSync;
    syncBuiltinESMExports();
    process.exitCode = saved.exitCode;
    process.chdir(saved.cwd);
    replaceEnv(saved.env);
    fresh();
  }
}
