// Opt-in synthetic lifecycle probe only. No OpenCode, plugin, workspace or model runs.
// Trust the named local Unix socket, daemon and cached official Node image. No host
// paths, sockets, credentials or proxy settings are passed into the container.
// Docker top rejects a stopped container: that and PID zero establish no daemon
// task, NOT an independent read of cgroup.events or proof of an empty cgroup.
// Controller loss can leave stopped metadata; each fixture process has a deadline.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { observeColima } from './opencode-container-observer.mjs';

const usage = `node scripts/opencode-container-custody-proof.mjs --context <local-name>
Runs two disposable stop/kill probes on Docker Linux cgroup v2 with cached
node:24.21.0-bookworm-slim. Reports Docker task state only by default.
--context colima --observe-colima also checks both pidfds and cgroup.events
over nonroot Colima SSH. Removal before a zero read leaves emptiness unverified.`;

// Serialized as Node programs; no checkout or helper files enter the sandbox.
function descendant() {
  setTimeout(() => process.exit(91), 45000);
  const timer = setInterval(() => {
    if (process.ppid !== 1) return;
    clearInterval(timer);
    const stat = require('node:fs').readFileSync('/proc/self/stat', 'utf8');
    const session = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3]);
    if (session !== process.pid) process.exit(92);
    console.log(`adopted ${process.argv[1]} ${process.pid}`);
  }, 25);
}

function launcher() {
  setTimeout(() => process.exit(93), 5000);
  const child = require('node:child_process').spawn(process.execPath,
    ['-e', process.argv[1], process.argv[2]], { detached: true, stdio: 'inherit' });
  child.unref();
  child.once('spawn', () => process.exit(0));
}

function supervisor() {
  setTimeout(() => process.exit(94), 30000);
  if (process.pid !== 1 || process.getuid() !== 65534 ||
      !require('node:fs').existsSync('/sys/fs/cgroup/cgroup.controllers')) process.exit(95);
  process.on('SIGTERM', () => process.exit(0));
  const result = require('node:child_process').spawnSync(process.execPath,
    ['-e', ...process.argv.slice(1)], { stdio: 'inherit', timeout: 6000, killSignal: 'SIGKILL' });
  if (result.status !== 0) process.exit(96);
  console.log(`reaped ${process.argv[3]}`);
}

function createArgs(image, nonce) {
  const programs = [supervisor, launcher, descendant].map(fn => `(${fn})()`);
  // The cgroup counts threads: three overlapping Node processes peaked at 21 tasks on Colima.
  return ['create', '--pull=never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--pids-limit', '32',
    '--memory', '128m', '--init=false', '--log-driver', 'local', '--entrypoint', 'node',
    image, '-e', ...programs, nonce];
}

async function observe(run, id, nonce) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const lines = run('logs', id).split('\n');
    const receipts = lines.filter(line => line.startsWith('adopted '));
    if (receipts.length && lines.includes(`reaped ${nonce}`)) {
      assert.equal(receipts.length, 1);
      const pid = Number(receipts[0].split(' ')[2]);
      assert.equal(receipts[0], `adopted ${nonce} ${pid}`);
      assert.ok(Number.isSafeInteger(pid) && pid > 1);
      // Docker top uses daemon-host PIDs, not namespace PIDs.
      const rows = run('top', id, '-eo', 'pid,ppid,sid,stat').split('\n').slice(1)
        .map(row => row.trim().split(/\s+/));
      assert.equal(rows.length, 2);
      const init = run('inspect', '--type=container', '-f', '{{.State.Pid}}', id);
      assert.match(init, /^[1-9]\d*$/);
      assert.ok(rows.some(([p]) => p === init));
      assert.ok(rows.some(([p, parent, sid, state]) =>
        p !== init && parent === init && sid === p && /^[RS]/.test(state)));
      return { nonce, namespacePid: pid, daemonRows: rows };
    }
    await sleep(100);
  }
  throw new Error('Missing adopted descendant or launcher exit receipt');
}

async function probe(run, image, mode, observer) {
  const nonce = randomUUID();
  const id = run(...createArgs(image, nonce));
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    run('start', id);
    const active = await observe(run, id, nonce);
    const stop = () => {
      if (mode === 'stop') run('stop', '--timeout=3', id);
      else run('kill', '--signal=KILL', id);
    };
    let evidence = { cgroupEmpty: 'unverified' };
    if (observer) evidence = await observer(id, active.daemonRows, stop);
    else stop();
    const state = JSON.parse(run('inspect', '--type=container', '-f', '{{json .State}}', id));
    assert.equal(state.Status, 'exited');
    assert.equal(state.Running, false);
    assert.equal(state.Pid, 0);
    assert.equal(state.OOMKilled, false);
    assert.equal(state.ExitCode, mode === 'stop' ? 0 : 137);
    assert.throws(() => run('top', id), error =>
      error.status === 1 && String(error.stderr).toLowerCase().includes(`container ${id} is not running`));
    return { mode, id, active, exitCode: state.ExitCode, daemonPid: 0, top: 'not running', ...evidence };
  } finally {
    run('rm', '--force', id);
  }
}

export async function prove(args, docker, observer = observeColima) {
  const [flag, context] = args;
  const vm = args.length === 3 && context === 'colima' && args[2] === '--observe-colima';
  assert.ok((args.length === 2 || vm) && flag === '--context' && /^[\w][\w.-]*$/.test(context), usage);
  const host = docker('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}');
  assert.match(host, /^unix:\/\/\/[^ \r\n]+$/);
  const config = mkdtempSync(join(tmpdir(), 'custody-'));
  try {
    // Pin the endpoint and avoid Docker CLI proxy injection from the user's config.
    const run = (...argv) => docker('--config', config, '--host', host, ...argv);
    assert.equal(run('info', '--format', '{{.OSType}}/{{.CgroupVersion}}'), 'linux/2');
    const image = JSON.parse(run('image', 'inspect', '--format', '{{json .}}', 'node:24.21.0-bookworm-slim'));
    assert.match(image.Id, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(image.Config.Volumes ?? {}), []);
    assert.ok(!image.Config.Healthcheck);
    const results = [];
    const monitor = vm ? observer : null;
    for (const mode of ['stop', 'kill']) results.push(await probe(run, image.Id, mode, monitor));
    return results;
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
}

function docker(...args) {
  return execFileSync('docker', args, {
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    encoding: 'utf8', stdio: 'pipe', timeout: 8000, killSignal: 'SIGKILL',
  }).trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else console.log(JSON.stringify(await prove(args, docker), null, 2));
}
