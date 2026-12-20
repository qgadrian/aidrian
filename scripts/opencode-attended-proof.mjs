import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParents } from './opencode-proof.mjs';

// Runs inside the disposable CLI. No model calls, permission replies or harness state.
async function probe(ctx, record) {
  const location = ctx.location ?? ctx.data.location.default();
  async function open(title) {
    const data = await ctx.client.session.create({ location, title });
    record({ id: data.id, parent: data.parentID ?? null, title: data.title });
    ctx.ui.router.navigate({ type: 'session', sessionID: data.id });
    await ctx.data.session.sync(data.id);
    await new Promise(resolve => setTimeout(resolve, 500));
    record(ctx.ui.router.current());
  }
  record(ctx.app.version);
  if (ctx.app.version !== '2.6.6') throw new Error('Expected OpenCode 2.6.6');
  await open('SourceRoot');
  for (const title of ['CancelTrial', 'StayTrial', 'SwitchTrial']) {
    const choice = await ctx.ui.dialog.select({ title, options: [
      { title: 'Stay', value: 'stay' }, { title: 'FreshRoot', value: 'fresh' },
    ] });
    record(choice ?? 'dismissed');
    if (choice === 'fresh') await open('DestinationRoot');
  }
  ctx.ui.toast.show({ message: 'TrialComplete', variant: 'success' });
}

const terminal = String.raw`
import os, pty, re, signal, termios
pid, fd = pty.fork()
if not pid:
    termios.tcsetwinsize(0, (42, 140))
    os.execvp("opencode", ["opencode", "--standalone"])
def timeout(*args):
    raise TimeoutError(marker)
signal.signal(signal.SIGALRM, timeout)
try:
    screen = b""
    for marker, keys in [(b"SourceRoot", b""), (b"CancelTrial", b"\x1b"), (b"StayTrial", b"\r"),
                         (b"SwitchTrial", b"\x1b[B\r"), (b"DestinationRoot", b""), (b"TrialComplete", b"")]:
        signal.alarm(12)
        while marker not in re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", screen):
            chunk = os.read(fd, 65536)
            if not chunk: raise EOFError(marker)
            screen = (screen + chunk)[-500000:]
        if keys:
            os.write(fd, keys)
            screen = b""
finally:
    signal.alarm(0)
    if not os.waitpid(pid, os.WNOHANG)[0]:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
`;

export function verifyTransition(rows) {
  const source = rows[1]?.id;
  const destination = rows[6]?.id;
  for (const id of [source, destination]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(source, destination);
  assert.deepEqual(rows, ['2.6.6',
    { id: source, parent: null, title: 'SourceRoot' }, { type: 'session', sessionID: source },
    'dismissed', 'stay', 'fresh',
    { id: destination, parent: null, title: 'DestinationRoot' }, { type: 'session', sessionID: destination },
  ]);
}

function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(join(base, 'attended-proof-'));
  try {
    const plugin = join(dir, 'config/opencode/plugins/trial');
    mkdirSync(plugin, { recursive: true });
    const events = join(dir, 'events');
    writeFileSync(join(plugin, 'tui.ts'), `
      import { appendFileSync } from 'node:fs';
      const record = row => appendFileSync(${JSON.stringify(events)}, JSON.stringify(row) + '\\n');
      ${probe.toString()}
      export default { id: 'trial', setup(ctx) {
        setTimeout(() => probe(ctx, record).catch(error => record(String(error))), 1000);
      } };
    `);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TERM: 'xterm-256color',
      XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'),
      XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' };
    const policy = `(version 1)(allow default)(deny network-outbound)
      (allow network-outbound (remote tcp "localhost:*"))`;
    execFileSync('/usr/bin/sandbox-exec', ['-p', policy, 'python3', '-c', terminal], { cwd: dir, env });
    verifyTransition(readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse));
    console.log('Scripted TUI transport passed. Human consent remains unverified.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) run();
