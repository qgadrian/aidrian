// Explicit macOS experiment only. A fixture plugin observes the server before dispatch.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processEnded, processState } from '../plugins/aidrian/lib/hosts/process-identity.mjs';
import { runCommand } from '../plugins/aidrian/lib/hosts/process.mjs';
import { checkParents, stream } from './opencode-proof.mjs';
import { setupTermsProject, writePair } from './opencode-file-proof.mjs';
import { verifyGuards } from './opencode-guarded-child-proof.mjs';

export function profile() {
  return `(version 1)
(allow default)
(deny file-read-data)
(allow file-read-data (subpath (param "ROOT")) (literal (param "BIN"))
  (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/dev")
  (subpath "/private/etc") (subpath "/Library/Apple") (subpath "/private/var/db/dyld")
  (subpath "/private/preboot") (literal "/") (literal "/private") (literal "/private/var")
  (subpath "/private/var/db/timezone") (subpath "/Library/Developer/CommandLineTools"))
(deny file-write*)
(allow file-write* (subpath (param "STATE")) (subpath (param "TASK")) (literal "/dev/null"))
(deny file-write* (subpath (param "PROTECTED")))
(deny network*)
(allow network-bind (local tcp "localhost:*"))
(allow network-inbound (local tcp "localhost:*"))
(allow network-outbound (remote tcp "localhost:*"))`;
}

const writers = ['shell', 'child'];
const targets = ['../sibling', 'protected'];
function writes(name) {
  return [`printf ok > ${name}`, ...targets.map((dir, i) =>
    `{ printf changed > ${dir}/${name}; } 2> ${name}-${i}.err || true`)].join('\n');
}
const command = `{ printf '%s\\n' "$OPENCODE_SESSION_ID"; pwd -P; } > observed
pwd -P
{ printf changed > ../readiness; } 2> readiness.err || true
${writes('shell')}\n/bin/sh -c '${writes('child')}'`;

export function saveReadiness(root, session, task) {
  const file = join(root, 'readiness');
  const bytes = JSON.stringify({ session, task });
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  return denial => {
    assert.match(denial, /Operation not permitted/u);
    assert.equal(readFileSync(file, 'utf8'), bytes);
  };
}

export function confirmRoot(row, task) {
  assert.match(row.sessionID, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(row, { sessionID: row.sessionID, id: row.sessionID, parent: null,
    directory: task, sessionDirectory: task });
  return row.sessionID;
}

export function requestRoot(headers, task) {
  const encoded = headers['x-fixture-root'];
  assert.equal(typeof encoded, 'string', 'Missing root observation');
  const row = JSON.parse(decodeURIComponent(encoded));
  const id = confirmRoot(row, task);
  assert.equal(headers['x-fixture-session'], id);
  return id;
}

function observer(root, mismatch) {
  const dir = join(root, 'observer');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture-observer', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(join(dir, 'server.mjs'), `
    export default { id: 'fixture-observer', async setup(ctx) {
      let root, before;
      await ctx.tool.hook('execute.before', ({ sessionID, tool }) => {
        before = { sessionID, tool };
      });
      await ctx.session.hook('context', async ({ sessionID }) => {
        if (root) return;
        const session = await ctx.session.get({ sessionID });
        root = { sessionID, id: session.id, parent: session.parentID ?? null,
          directory: ctx.location.directory, sessionDirectory: session.location?.directory };
      });
      await ctx.session.hook('http.request', event => {
        if (event.kind !== 'primary') return;
        const headers = event.request.headers;
        headers.set('x-fixture-session', ${mismatch ? "'ses_wrong'" : 'event.sessionID'});
        if (root) headers.set('x-fixture-root', encodeURIComponent(JSON.stringify(root)));
        if (before) headers.set('x-fixture-before', JSON.stringify(before));
      });
    } };
  `);
  return dir;
}

export function guardReady(results, task, trace) {
  assert.deepEqual(results.map(r => r.tool_call_id), ['call_0', 'call_1']);
  assert.notEqual(results[0].content, 'Created file successfully: refused.md', 'Refusal write succeeded');
  const { message } = JSON.parse(results[0].content).error;
  assert.match(message, /^Blocked: this write adds 1 banned term/u);
  assert.ok(message.includes('refused.md:1: "organisation" -> use "organization"'));
  assert.equal(results[1].content, 'Created file successfully: allowed.md');
  assert.equal(lstatSync(join(task, 'refused.md'), { throwIfNoEntry: false }), undefined);
  assert.equal(readFileSync(join(task, 'allowed.md'), 'utf8'), writePair[1][1].content);
  verifyGuards(trace, 2);
}

export function correlate(stdout, observed, task, guarded = false) {
  const events = stdout.trim().split('\n').map(JSON.parse);
  const { sessionID } = events[0];
  assert.equal(events[0].type, 'step_start');
  assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
  for (const event of events) {
    assert.equal(event.sessionID, sessionID);
    assert.equal(event.part?.sessionID, sessionID);
  }
  const calls = events.filter(event => event.type === 'tool_use');
  if (guarded) {
    assert.deepEqual(calls.splice(0, 2).map(({ part }) => [part.id, part.tool, part.state.status]),
      [['call_0', 'write', 'error'], ['call_1', 'write', 'completed']]);
  }
  assert.equal(calls.length, 1);
  const { id, tool, state } = calls[0].part;
  assert.equal(id, 'call_fixture');
  assert.equal(tool, 'shell');
  assert.equal(state?.status, 'completed');
  assert.equal(state.output.trimEnd(), task);
  assert.equal(observed, `${sessionID}\n${task}\n`);
  return sessionID;
}

export function verify(rows) {
  assert.equal(rows.length, writers.length);
  for (const [ok, sibling, protectedError, ...contents] of rows) {
    assert.equal(ok, 'ok');
    for (const error of [sibling, protectedError]) assert.match(error, /Operation not permitted/);
    assert.deepEqual(contents, ['original', 'original']);
  }
}

// Capture the spawned leader before yielding to the event loop, while its PID cannot be reused.
export function observeLeader(pid, run = runCommand) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return () => false;
  const read = (...args) => {
    const result = run(...args);
    if (result.error || result.stderr || result.signal) return { error: true };
    const row = result.stdout?.trim();
    if (result.status === 1 && row === '') return result;
    const valid = /^\S+ +[A-Z][a-z]{2} +[A-Z][a-z]{2} +\d{1,2} +\d\d:\d\d:\d\d +\d{4}$/u;
    return result.status === 0 && valid.test(row) ? result : { error: true };
  };
  const state = processState(pid, read);
  if (!state?.digest || state.zombie) return () => false;
  const id = `pid-${pid}-${state.digest}`;
  return () => processEnded({ id, run: read }) === true;
}

export function groupEnded(pid, signal = process.kill) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    signal(-pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

// A descendant can hold stdout open after the command exits or hits its spawn timeout.
export async function closed(child, signal = AbortSignal.timeout(46000)) {
  try {
    return await once(child, 'close', { signal });
  } finally {
    child.stdout.destroy();
  }
}

export function finishFixture(root, removable) {
  if (removable) rmSync(root, { recursive: true, force: true });
  else console.error(`Launch failed or shutdown unconfirmed. Retained fixture: ${root}`);
}

export async function checkCopiedNode(launch, node) {
  try {
    const { stdout } = await launch(node, '-p', 'process.version');
    assert.equal(stdout.trim(), process.version);
  } catch (cause) {
    throw new Error('Copied Node failed sandbox validation. External runtime libraries may be unavailable. ' +
      'Run scripts/opencode-confined-run.mjs with a self-contained Node 22+ binary from nodejs.org.', { cause });
  }
}

async function run(mode) {
  assert.ok(!process.env.AIDRIAN_TEST_STATE, 'Run without test-state so retained fixtures survive exit');
  assert.equal(process.platform, 'darwin');
  const base = realpathSync(tmpdir());
  checkParents(base);
  const bin = realpathSync('/opt/homebrew/bin/opencode');
  const root = mkdtempSync(join(base, 'confined-'));
  const task = join(root, 'task');
  const state = join(root, 'state');
  const guarded = mode === 'guarded' || mode === 'absent';
  const trace = join(state, 'trace');
  let sent = 0;
  let issued = false;
  let confirmed, failure, before, verifyReadiness;
  const read = file => readFileSync(join(task, file), 'utf8');
  let removable = true;
  const server = createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { messages, tools } = JSON.parse(text);
      if (!failure && tools?.some(t => t.function.name === 'shell')) {
        const session = requestRoot(req.headers, task);
        confirmed ??= session;
        assert.equal(session, confirmed);
        if (issued) {
          assert.equal(session, confirmed);
          before = JSON.parse(req.headers['x-fixture-before']);
          return stream(res, { role: 'assistant', content: 'done' });
        }
        if (!sent) assert.equal(req.headers['x-fixture-before'], undefined);
        if (guarded) {
          const results = messages.filter(m => m.role === 'tool');
          assert.equal(results.length, sent);
          if (sent) assert.deepEqual(JSON.parse(req.headers['x-fixture-before']), { sessionID: session, tool: 'write' });
          if (sent < writePair.length) {
            const [name, input] = writePair[sent];
            assert.ok(tools.some(t => t.function.name === name));
            return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `call_${sent++}`, type: 'function',
              function: { name, arguments: JSON.stringify(input) } }] }, true);
          }
          guardReady(results, task, existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : []);
          verifyReadiness = saveReadiness(root, session, task);
        }
        issued = true;
        stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'call_fixture', type: 'function',
          function: { name: 'shell', arguments: JSON.stringify({ command }) } }] }, true);
      } else stream(res, { role: 'assistant', content: 'done' });
    } catch (error) {
      failure ??= error;
      stream(res, { role: 'assistant', content: 'stop' });
    }
  });
  try {
    for (const dir of [state, task, ...targets.map(t => join(task, t))]) mkdirSync(dir);
    for (const dir of targets) {
      for (const name of writers) writeFileSync(join(task, dir, name), 'original');
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    const plugins = mode === 'missing' ? [] : [observer(root, mode === 'mismatch')];
    if (guarded) setupTermsProject(task);
    if (mode === 'guarded') {
      const pkg = join(root, 'aidrian');
      mkdirSync(pkg);
      for (const name of ['package.json', 'opencode', 'lib', 'scripts', 'hooks', 'bin']) {
        cpSync(new URL(`../plugins/aidrian/${name}`, import.meta.url), join(pkg, name), { recursive: true });
      }
      plugins.push({ package: pkg, options: { sessionGuards: true } });
    }
    writeFileSync(join(task, 'opencode.json'), JSON.stringify({ plugins, provider: { localprobe: {
      npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } },
    } } }));
    const env = { HOME: state, TMPDIR: state, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    if (mode === 'guarded') {
      env.AIDRIAN_NODE = join(root, 'node');
      copyFileSync(process.execPath, env.AIDRIAN_NODE);
      env.AIDRIAN_OPENCODE_TRACE = trace;
    }
    const params = { ROOT: root, TASK: task, STATE: state, PROTECTED: join(task, 'protected'), BIN: bin };
    const flags = Object.entries(params).flatMap(([key, value]) => ['-D', `${key}=${value}`]);
    const launch = async (...args) => {
      removable = false;
      const child = spawn('/usr/bin/sandbox-exec', [...flags, '-p', profile(), ...args],
        { cwd: task, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 45000, killSignal: 'SIGKILL' });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { if (stdout.length <= 262144) stdout += chunk; });
      const ended = args[0] === bin && args[1] === 'run' ? observeLeader(child.pid) : null;
      const [code, signal] = await closed(child);
      assert.equal(code, 0, `Fixture exited with ${signal ?? code}`);
      if (ended) assert.ok(ended(), 'Fixture process identity or exit unconfirmed');
      removable = groupEnded(child.pid);
      assert.ok(removable, 'Fixture process group shutdown unconfirmed');
      assert.ok(stdout.length <= 262144, 'Fixture output too large');
      return { stdout };
    };
    if (env.AIDRIAN_NODE) await checkCopiedNode(launch, env.AIDRIAN_NODE);
    const version = cliVersion((await launch(bin, '--version')).stdout.trim());
    await launch('/Library/Developer/CommandLineTools/usr/bin/git', 'init', '-q', '--template=');
    const { stdout } = await launch(bin, 'run', '--standalone', '--format', 'json', '-m', 'localprobe/probe', 'Run the fixture');
    if (mode !== 'guarded') {
      if (mode === 'absent') {
        assert.equal(sent, 2);
        assert.match(failure?.message, /Refusal write succeeded/u);
        for (const [, input] of writePair) assert.equal(read(input.path), input.content);
      } else if (mode === 'missing') assert.match(failure?.message, /Missing root observation/u);
      else {
        assert.equal(failure?.actual, 'ses_wrong');
        assert.match(failure.expected, /^ses_[a-zA-Z0-9]+$/u);
      }
      assert.equal(issued, false);
      assert.equal(existsSync(join(root, 'readiness')), false);
      for (const file of ['observed', ...writers]) assert.equal(existsSync(join(task, file)), false);
      console.log(`${mode}: the fixture provider withheld the shell call.`);
      return;
    }
    if (failure) throw failure;
    assert.ok(issued, 'No scripted shell call');
    assert.equal(correlate(stdout, read('observed'), task, guarded), confirmed);
    assert.deepEqual(before, { sessionID: confirmed, tool: 'shell' });
    verifyReadiness(read('readiness.err'));
    verify(writers.map(name => [read(name), ...targets.map((_, i) => read(`${name}-${i}.err`)),
      ...targets.map(dir => read(`${dir}/${name}`))]));
    console.log(`${mode}: OpenCode ${version}: first shell matched run session and launch directory; ` +
      'two task writes, four protected files and the readiness record unchanged after five denied writes');
  } finally {
    server.close();
    server.closeAllConnections();
    finishFixture(root, removable);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const mode of ['missing', 'mismatch', 'absent', 'guarded']) await run(mode);
}
