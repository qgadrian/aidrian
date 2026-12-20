import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';
import { scriptedModel } from './opencode-mcp-proof.mjs';

const instruction = 'Resume the synthetic fixture. Reply done without using tools.';

// Runs inside the disposable CLI. No permission replies or harness state.
async function probe(ctx, record, directory, text) {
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
  record(ctx.app.version);
  if (ctx.app.version !== '2.6.6') throw new Error('Expected OpenCode 2.6.6');
  const source = await open('SourceRoot');
  let destination;
  await snapshot();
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
  await ctx.client.session.prompt({ sessionID: destination, text });
  let messages;
  for (let i = 0; i < 80; i++) {
    messages = await history(destination);
    if (messages.includes('idle')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  record({ source: await history(source), destination: messages });
  const roots = await snapshot();
  record(roots.find(root => root.id === destination).location.directory);
  ctx.ui.toast.show({ message: 'TrialComplete', variant: 'success' });
}

export const terminal = String.raw`
import os, pty, re, signal, sys, termios, time
seconds = int(sys.argv[1])
open("launching", "x").close()
pid, fd = pty.fork()
if not pid:
    termios.tcsetwinsize(0, (42, 140))
    os.execvp(sys.argv[2], sys.argv[2:])
def timeout(*args):
    raise TimeoutError(marker)
signal.signal(signal.SIGALRM, timeout)
try:
    screen = b""
    for marker, keys in [(b"SourceRoot", b""), (b"CancelTrial", b"\x1b"), (b"StayTrial", b"\r"),
                         (b"SwitchTrial", b"\x1b[B\r"), (b"DestinationRoot", b""), (b"TrialComplete", b"")]:
        signal.alarm(seconds)
        while marker not in re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", screen):
            chunk = os.read(fd, 65536)
            if not chunk: raise EOFError(marker)
            screen = (screen + chunk)[-500000:]
        if keys:
            os.write(fd, keys)
            screen = b""
finally:
    signal.alarm(0)
    # forkpty creates a private session. Keep its leader unreaped until signalling.
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
    os.close(fd)
    deadline = time.monotonic() + 5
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

export function verifyTransition(rows) {
  const source = rows[1]?.id;
  const destination = rows[8]?.id;
  for (const id of [source, destination]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(source, destination);
  const unchanged = { route: { type: 'session', sessionID: source }, ids: [source] };
  assert.deepEqual(rows, ['2.6.6',
    { id: source, parent: null, title: 'SourceRoot' }, unchanged,
    'dismissed', unchanged, 'stay', unchanged, 'fresh',
    { id: destination, parent: null, title: 'DestinationRoot' },
    { route: { type: 'session', sessionID: destination }, ids: [source, destination].sort() },
  ]);
}

export function verifyDelivery(rows, requests, directory) {
  verifyTransition(rows.slice(0, 10));
  assert.deepEqual(rows.slice(10), [
    { source: [], destination: [['user', instruction], 'assistant', 'idle'] }, rows[9], directory,
  ]);
  assert.deepEqual(requests, [[instruction]]);
}

export async function withHome(base, trial) {
  const dir = mkdtempSync(join(base, 'attended-proof-'));
  let failure;
  try {
    await trial(dir);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (existsSync(join(dir, 'launching')) && !existsSync(join(dir, 'stopped'))) {
      throw new Error(`Shutdown unconfirmed; retained ${dir}`, { cause: failure });
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function launch(dir, port, requests) {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const plugin = join(dir, 'config/opencode/plugins/trial');
    mkdirSync(plugin, { recursive: true });
    const events = join(dir, 'events');
    writeFileSync(join(plugin, 'tui.ts'), `
      import { appendFileSync } from 'node:fs';
      const record = row => appendFileSync(${JSON.stringify(events)}, JSON.stringify(row) + '\\n');
      ${probe.toString()}
      export default { id: 'trial', setup(ctx) {
        setTimeout(() => probe(ctx, record, ${JSON.stringify(dir)}, ${JSON.stringify(instruction)})
          .catch(error => { record(String(error)); ctx.ui.toast.show({ message: 'TrialComplete' }); }), 1000);
      } };
    `);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TERM: 'xterm-256color',
      XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'),
      XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' };
    const policy = `(version 1)(allow default)(deny network-outbound)
      (allow network-outbound (remote tcp "localhost:*"))`;
    await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', policy, 'python3', '-c', terminal,
      '12', 'opencode', '--standalone'], { cwd: dir, env });
    verifyDelivery(readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse), requests, dir);
}

async function run() {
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
    await withHome(base, dir => launch(dir, model.address().port, requests));
  } finally {
    model.close();
    model.closeAllConnections();
  }
  console.log('Scripted TUI navigation and first prompt passed. Human consent remains unverified.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
