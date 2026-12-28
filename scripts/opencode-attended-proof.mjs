import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';
import { scriptedModel } from './opencode-mcp-proof.mjs';
import { syntheticBrief } from './opencode-brief-roundtrip-proof.mjs';
import { checkedSha, keepBrief, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';

const instruction = 'Resume the synthetic fixture. Reply done without using tools.';

const cli = fileURLToPath(new URL('../plugins/aidrian/lib/cli.mjs', import.meta.url));

export function prepareCopy(dir) {
  const project = join(dir, 'writer');
  const state = join(dir, 'probe-state');
  const name = '2026-12-19-roundtrip.md';
  const file = join(state, 'handoffs', name);
  mkdirSync(join(project, '.aidrian'), { recursive: true });
  mkdirSync(join(state, 'handoffs'), { recursive: true, mode: 0o700 });
  writeFileSync(join(project, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  const brief = syntheticBrief('disposable-delivery');
  writeFileSync(file, brief);
  const env = { HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin', GIT_CEILING_DIRECTORIES: dir,
    GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync(process.execPath, [cli, 'handoff', 'check', file], { cwd: project, env, timeout: 5000 });
  const store = openStore(state, { checkouts: [project] });
  const sha = checkedSha(store, name);
  assert.match(sha, /^[a-f0-9]{64}$/u);
  const copy = keepBrief(store, Buffer.from(brief), sha);
  assert.ok(copy);
  return { copy, sha, cli, node: process.execPath, env, brief, file };
}

// Serialized into the disposable plugin. Never reopen the copy after verification.
export function verifiedText({ copy, sha, cli, node, env }, instruction) {
  const result = spawnSync(node, [cli, 'handoff', 'verify', copy, sha],
    { cwd: env.HOME, env, timeout: 5000, encoding: 'utf8' });
  if (result.status === 1 && !result.stdout && result.stderr.includes('changed since the gate kept it:')) return null;
  if (result.status !== 0 || !result.stdout.startsWith(`verified: ${copy} `)) throw new Error('Verification failed');
  const newline = result.stdout.indexOf('\n');
  if (newline < 0 || newline + 1 === result.stdout.length) throw new Error('Missing verified brief');
  return result.stdout.slice(newline + 1) + instruction;
}

// Runs inside the disposable CLI. No permission replies or continuation actions.
async function probe(ctx, record, directory, instruction, fixture) {
  const location = ctx.location ?? ctx.data.location.default();
  if (location.directory !== directory) throw new Error('Unexpected fixture location');
  async function open(title) {
    const data = await ctx.client.session.create({ location, title });
    if (data.location.directory !== directory || data.parentID != null) throw new Error('Unexpected root');
    record({ id: data.id, parent: data.parentID ?? null, title: data.title });
    ctx.ui.router.navigate({ type: 'session', sessionID: data.id });
    await ctx.data.session.sync(data.id);
    await new Promise(resolve => setTimeout(resolve, 500));
    return data.id;
  }
  async function snapshot() {
    // One more than the maximum expected count exposes any extra session.
    const page = await ctx.client.session.list({ limit: 3 });
    if (page.data.some(s => s.location.directory !== directory)) throw new Error('Root moved');
    record({ route: ctx.ui.router.current(), ids: page.data.map(session => session.id).sort() });
    return page.data;
  }
  async function history(sessionID) {
    await ctx.data.session.message.sync(sessionID);
    return ctx.data.session.message.list(sessionID).map(m => m.type === 'user' ? [m.type, m.text] : m.type);
  }
  record(proofVersion(ctx.app.version));
  const source = await open('SourceRoot');
  let destination;
  await snapshot();
  if (fixture?.manual) {
    ctx.keymap.dispatch('aidrian.manual-handoff');
    return;
  }
  for (const title of ['CancelTrial', 'StayTrial', 'SwitchTrial']) {
    const choice = await ctx.ui.dialog.select({ title, options: [
      { title: 'Stay', value: 'stay' }, { title: 'FreshRoot', value: 'fresh' },
    ] });
    record(choice ?? 'dismissed');
    if (choice === 'fresh') destination = await open('DestinationRoot');
    await snapshot();
    if ((await history(source)).length) throw new Error('Source received messages');
  }
  if (!destination || destination === source || ctx.ui.router.current().sessionID !== destination ||
      (await history(destination)).length) throw new Error('Expected selected empty destination');
  const text = fixture ? verifiedText(fixture, instruction) : instruction;
  let messages = [];
  if (text === null) {
    record('changed copy refused');
    messages = await history(destination);
  } else {
    await ctx.client.session.prompt({ sessionID: destination, text });
    for (let i = 0; i < 80; i++) {
      messages = await history(destination);
      if (messages.includes('idle')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  record({ source: await history(source), destination: messages });
  const roots = await snapshot();
  record(roots.find(root => root.id === destination).location.directory);
  ctx.ui.toast.show({ message: 'TrialComplete', variant: 'success' });
}

const trials = String.raw`[(b"SourceRoot", b""), (b"CancelTrial", b"\x1b"), (b"StayTrial", b"\r"),
                         (b"SwitchTrial", b"\x1b[B\r"), (b"DestinationRoot", b""), (b"TrialComplete", b"")]`;
// `dump`, when a path is given, keeps every byte the terminal received, escapes and all. A step marker is matched
// against those bytes with the escapes stripped, which is enough to recognise a short label but not to read a line the
// renderer repainted in part; `scripts/terminal-screen.mjs` reads the frames themselves from a dump.
export function driver(steps, waitCodes = [], { dump = null } = {}) {
  return String.raw`
import os, pty, re, select, signal, sys, termios, time
seconds = int(sys.argv[1])
manual = os.environ.get("TRIAL_MANUAL") == "1"
dump = ${dump === null ? 'None' : JSON.stringify(dump)}
record = open(dump, "wb") if dump else None
open("launching", "x").close()
pid, fd = pty.fork()
if not pid:
    if manual: os.chdir("writer")
    termios.tcsetwinsize(0, (42, 140))
    os.execvp(sys.argv[2], sys.argv[2:])
def read(timeout=None):
    chunk = b"" if timeout is not None and not select.select([fd], [], [], timeout)[0] else os.read(fd, 65536)
    if chunk and record: record.write(chunk)
    return chunk
# Keeps reading for its seconds, for a step that must let a frame arrive rather than wait for a label in it. A step that
# only waits reads nothing once its marker is already on screen, and what the program writes next would be lost to the
# recording.
def settle(seconds):
    global screen
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        screen = (screen + read(min(0.2, max(0.0, end - time.monotonic()))))[-500000:]
def timeout(*args):
    raise TimeoutError(marker)
signal.signal(signal.SIGALRM, timeout)
try:
    screen = b""
    steps = ${steps}
    if manual:
        steps = [(b"SourceRoot", b""), (b"Save Local Copy", b"\r"), (b"Local copy verified", b"")]
    for index, (marker, keys) in enumerate(steps):
        signal.alarm(seconds)
        pattern = re.compile(re.escape(marker)) if isinstance(marker, bytes) else marker
        try:
            while not pattern.search(re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", screen)):
                chunk = read()
                if not chunk: raise EOFError(marker)
                screen = (screen + chunk)[-500000:]
        except (EOFError, OSError):
            codes = ${JSON.stringify(waitCodes)}
            if index < len(codes):
                import traceback
                traceback.print_exc()
                sys.exit(codes[index])
            raise
        if callable(keys):
            keys()
        elif keys:
            os.write(fd, keys)
            screen = b""
finally:
    signal.alarm(0)
    if record: record.close()
    # forkpty creates a private session. Keep its leader unreaped until signalling.
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    deadline = time.monotonic() + 5
    try:
        while os.waitpid(pid, os.WNOHANG)[0] == 0:
            if time.monotonic() >= deadline:
                raise TimeoutError("PTY leader not reaped")
            time.sleep(0.02)
    finally:
        os.close(fd)
    while True:
        try:
            os.killpg(pid, 0)
        except ProcessLookupError:
            open("stopped", "x").close()
            break
        if time.monotonic() >= deadline:
            raise TimeoutError("PTY group still present")
        time.sleep(0.02)
`;
}

export const terminal = driver(trials);

export function verifyTransition(rows) {
  const source = rows[1]?.id;
  const destination = rows[8]?.id;
  for (const id of [source, destination]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(source, destination);
  const unchanged = { route: { type: 'session', sessionID: source }, ids: [source] };
  assert.deepEqual(rows, [proofVersion(rows[0]),
    { id: source, parent: null, title: 'SourceRoot' }, unchanged,
    'dismissed', unchanged, 'stay', unchanged, 'fresh',
    { id: destination, parent: null, title: 'DestinationRoot' },
    { route: { type: 'session', sessionID: destination }, ids: [source, destination].sort() },
  ]);
}

export function verifyDelivery(rows, requests, directory, expected = instruction) {
  verifyTransition(rows.slice(0, 10));
  if (expected === null) {
    assert.deepEqual(rows.slice(10), ['changed copy refused', { source: [], destination: [] }, rows[9], directory]);
    assert.deepEqual(requests, []);
    return;
  }
  assert.deepEqual(rows.slice(10), [
    { source: [], destination: [['user', expected], 'assistant', 'idle'] }, rows[9], directory,
  ]);
  assert.deepEqual(requests, [[expected]]);
}

export class ShutdownUnconfirmed extends Error {}

export async function withHome(base, trial) {
  const dir = mkdtempSync(join(base, 'attended-proof-'));
  let failure;
  try {
    return await trial(dir);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (existsSync(join(dir, 'launching')) && !existsSync(join(dir, 'stopped'))) {
      throw new ShutdownUnconfirmed(`Shutdown unconfirmed; retained ${dir}`, { cause: failure });
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function launch(dir, port, requests, mode) {
    const manual = mode === 'manual';
    const directory = manual ? join(dir, 'writer') : dir;
    let fixture = null;
    let expected = instruction;
    if (mode !== 'synthetic') {
      const { brief, ...input } = prepareCopy(dir);
      fixture = input;
      expected = brief + instruction;
      if (mode === 'changed') {
        writeFileSync(input.copy, brief + 'Changed after check.\n');
        expected = null;
      }
    }
    writeFileSync(join(directory, 'opencode.json'), JSON.stringify({ model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const plugin = join(dir, 'config/opencode/plugins/trial');
    mkdirSync(plugin, { recursive: true });
    if (manual) {
      const mod = fileURLToPath(new URL('../plugins/aidrian-opencode-mod', import.meta.url));
      writeFileSync(join(dir, 'config/opencode/cli.json'), JSON.stringify({ plugins: [{ package: mod,
        options: { manualHandoff: { directory, state: join(dir, 'probe-state') }, providerUsage: { enabled: false } } }] }));
      fixture.manual = true;
    }
    const events = join(dir, 'events');
    writeFileSync(join(plugin, 'tui.ts'), `
      import { appendFileSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      const record = row => appendFileSync(${JSON.stringify(events)}, JSON.stringify(row) + '\\n');
      ${verifiedText.toString()}
      import assert from 'node:assert/strict';
      ${proofVersion.toString()}
      ${probe.toString()}
      export default { id: 'trial', setup(ctx) {
        setTimeout(() => probe(ctx, record, ${JSON.stringify(directory)}, ${JSON.stringify(instruction)}, ${JSON.stringify(fixture)})
          .catch(error => { record(String(error)); ctx.ui.toast.show({ message: 'TrialComplete' }); }), 1000);
      } };
    `);
    await runTerminal(dir, terminal, { manual });
    const rows = readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse);
    if (manual) {
      const copy = join(dir, 'probe-state', `continued-${fixture.sha}.md`);
      assert.equal(verifiedText({ ...fixture, copy }, instruction), expected);
      assert.deepEqual(requests, []);
    } else verifyDelivery(rows, requests, dir, expected);
    return proofVersion(rows[0]);
}

// `seconds` is how long one step may wait for its marker. Twelve is enough for a trial that opens one session; a trial
// whose setup builds a family of them before the first marker can be painted says so and waits longer.
export async function runTerminal(dir, program = driver('[(b"TrialComplete", b"")]'), { manual = false, seconds = 12 } = {}) {
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TERM: 'xterm-256color',
      XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'),
      XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' };
    if (manual) env.TRIAL_MANUAL = '1';
    const policy = `(version 1)(allow default)(deny network-outbound)
      (allow network-outbound (remote tcp "localhost:*"))`;
    await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, 'python3', '-c', program,
      String(seconds), 'opencode', '--standalone'], { cwd: dir, env });
}

async function run(mode) {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const requests = [];
  const model = scriptedModel([], []);
  model.on('request', req => {
    const request = [];
    requests.push(request);
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return;
      try {
        const { messages } = JSON.parse(body);
        request.push(...messages.filter(m => m.role === 'user').map(m => m.content));
      } catch {
        // An unreadable request stays empty and fails the exact comparison.
      }
    });
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const version = await withHome(base, dir => launch(dir, model.address().port, requests, mode));
    console.log(`OpenCode ${version}: scripted TUI trial passed: ${mode}. Human consent remains unverified.`);
  } finally {
    model.close();
    model.closeAllConnections();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) await run('synthetic');
  else if (args.length === 1 && args[0] === '--manual') await run('manual');
  else {
    assert.deepEqual(args, ['--checked']);
    await run('checked');
    await run('changed');
  }
}
