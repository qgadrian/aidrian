// Opt in with node scripts/opencode-resume-approval-proof.mjs on macOS. A disposable home, a scripted loopback
// model and a real terminal: the one clause the unattended resume trials cannot reach is an attended approval of
// a role resumed under its own name. Nothing here authorizes an action; the only decision put to the terminal is
// a synthetic question in a disposable project.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { withHome } from './opencode-attended-proof.mjs';
import { checkParents } from './opencode-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

// The project role is the rival of a packaged reviewer in the selection trial. Here only its own name matters.
export const role = 'synthetic-approver';
const rootPrompt = 'Run the resumed approval probe';
const dispatchPrompt = 'ApproverFirstTurn: hold for a second turn';
const resumePrompt = 'ApproverResumedTurn: put the decision to the Human';
export const QUESTION = 'ResumedApprovalQuestion may the resumed role proceed';
// The form selects its first option, so only the second can show that a keystroke, and not a default, answered.
export const DEFAULTED = 'DeclineOption';
export const CHOSEN = 'ApprovedByHuman';
const roleMarker = `Role-${role}-marker`;
const ANSWER = `User has answered your questions: "${QUESTION}"="${CHOSEN}". You can now continue with the user's answers in mind.`;

// What the terminal must have shown before each keystroke. A dialog that named the asking role would add to these;
// none of them does, which is why `announced` is recorded as well.
const PERMISSION_SHOWN = ['Permission required', 'Call tool question', 'Allow once', 'Reject'];
const FORM_SHOWN = ['Questions', QUESTION, DEFAULTED, CHOSEN, 'Type your own answer', 'enter submit'];

// `records` comes from the host's own tool events, the model's requests and the terminal's bytes, never from the
// export. The clause is the second turn: the question must be asked and answered as the resumed role, in the child
// its first dispatch opened, and the answer the Human picked must be the one that turn received.
export function verifyApproval(version, records) {
  proofVersion(version);
  const { dispatch, resume, asked, answered, attended, carried, announced } = records;
  assert.equal(dispatch.requested, role, 'Expected the first dispatch to name the project role');
  assert.match(String(dispatch.sessionID), /^ses_[a-zA-Z0-9]+$/u,
    'Expected the child session the first dispatch reported to the root');
  assert.equal(resume.requested, role, 'Expected the resume to name the project role, not a packaged one');
  assert.equal(resume.resumed, dispatch.sessionID,
    `${role}: the resume carried ${resume.resumed ?? 'no session'}, not the child its first dispatch opened`);
  assert.equal(asked.sessionID, dispatch.sessionID,
    `${role}: the question was asked in ${asked.sessionID ?? 'no session'}, not in the resumed child`);
  assert.equal(asked.agent, role, `${role}: the question was asked as ${asked.agent ?? 'no role'}`);
  assert.equal(asked.parentID, 'root', `${role}: expected the asking child still under the root session`);
  assert.deepEqual([answered.sessionID, answered.agent], [dispatch.sessionID, role],
    `${role}: the answer was delivered to ${answered.agent ?? 'no role'} in ${answered.sessionID ?? 'no session'}`);
  assert.equal(answered.status, 'completed', `${role}: the question ended as ${answered.status ?? 'nothing'}`);
  for (const [stage, shown] of [['permission', PERMISSION_SHOWN], ['form', FORM_SHOWN]]) {
    const missing = shown.filter(text => !attended[stage]?.includes(text));
    assert.deepEqual(missing, [], `${stage}: the terminal never showed ${missing.join(', ')}`);
  }
  assert.deepEqual(attended.keys, ['return', 'down', 'return'],
    `Expected the grant, the move off the default and the submit, not ${attended.keys?.join(', ')}`);
  assert.notEqual(CHOSEN, DEFAULTED, 'The chosen option must differ from the one the form selected by itself');
  assert.equal(carried, ANSWER, `${role}: its resumed turn received ${JSON.stringify(carried)}`);
  // Recorded, not endorsed: the host's own blocked notice names the root, never the child that asked.
  assert.deepEqual(announced, { permission: 'root', question: 'root' },
    'The host now names a session other than the root in its blocked notice; the guide says it names the root');
}

function scripted(body, log) {
  const messages = body.messages ?? [];
  const last = messages.findLast(message => message.role === 'user')?.content;
  const text = typeof last === 'string' ? last : JSON.stringify(last ?? '');
  const results = messages.filter(message => message.role === 'tool');
  const system = messages.filter(message => message.role === 'system')
    .map(message => typeof message.content === 'string' ? message.content : '').join('\n');
  log.push({ role: system.includes(roleMarker), text, results: results.map(result => String(result.content)) });
  const has = name => body.tools?.some(tool => tool.function?.name === name);
  if (text.includes(resumePrompt)) {
    if (results.length || !has('question')) return;
    return ['question', { questions: [{ question: QUESTION, header: 'ResumedApproval', options: [
      { label: DEFAULTED, description: 'no' }, { label: CHOSEN, description: 'yes' }] }] }, 'call_question'];
  }
  if (text.includes(dispatchPrompt) || !has('subagent')) return;
  if (!results.length) return ['subagent', { agent: role, description: 'first', prompt: dispatchPrompt }, 'call_first'];
  if (results.length > 1) return;
  // The resume takes the child from the dispatch's own background result, so it can only be the role's own.
  const sessionID = String(results[0].content).match(/ses_[a-zA-Z0-9]+/u)?.[0];
  if (sessionID) return ['subagent', { agent: role, description: 'resume', sessionID, prompt: resumePrompt }, 'call_resume'];
}

function model(log) {
  return createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const [name, input, id] = scripted(body, log) ?? [];
    const delta = name ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
      function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [part, finish] of [[delta, null], [{}, name ? 'tool_calls' : 'stop']]) {
      response.write(`data: ${JSON.stringify({ id: 'chatcmpl-probe', model: 'probe', object: 'chat.completion.chunk',
        created: 1, choices: [{ index: 0, delta: part, finish_reason: finish }] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  });
}

// The role comes from the real project export, so its question rule is the exporter's own `ask`, and an attended
// approval here is two steps: the grant for the tool, then the form.
function exportRole(dir) {
  mkdirSync(join(dir, '.claude/agents'), { recursive: true });
  writeFileSync(join(dir, `.claude/agents/${role}.md`), `---
name: ${role}
description: Synthetic approver
tools: [Read, Glob, Grep, AskUserQuestion]
---
${roleMarker}: put every decision to the Human.`);
  const script = join(import.meta.dirname, 'opencode-project-specialists.mjs');
  const json = execFileSync(process.execPath, [script, dir, role],
    { encoding: 'utf8', env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH } });
  return JSON.parse(json).agents;
}

function configure(dir, port) {
  const events = join(dir, 'events');
  writeFileSync(events, '');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'approval-proof', type: 'module',
    exports: { '.': './server.mjs' } }));
  writeFileSync(join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'approval-proof', async setup(ctx) {
      for (const hook of ['execute.before', 'execute.after']) {
        await ctx.tool.hook(hook, async (event) => {
          const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => null);
          appendFileSync(${JSON.stringify(events)}, JSON.stringify({ hook, version: ctx.app.version,
            tool: event.tool, agent: event.agent, sessionID: event.sessionID, parentID: session?.parentID ?? null,
            target: event.input?.agent ?? null, resumed: event.input?.sessionID ?? null,
            status: event.status ?? null }) + '\\n');
        });
      }
    } };
  `);
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: [dir], model: 'localprobe/probe',
    agents: exportRole(dir), provider: { localprobe: { npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
      models: { probe: { name: 'probe', tool_call: true } } } } }));
  const plugin = join(dir, 'config/opencode/plugins/trial');
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(dir, 'root'), '');
  writeFileSync(join(plugin, 'tui.ts'), `
    import { writeFileSync } from 'node:fs';
    export default { id: 'trial', setup(ctx) {
      setTimeout(async () => {
        const location = ctx.location ?? ctx.data.location.default();
        const session = await ctx.client.session.create({ location, title: 'ProbeRootSession' });
        writeFileSync(${JSON.stringify(join(dir, 'root'))}, session.id);
        ctx.ui.router.navigate({ type: 'session', sessionID: session.id });
        await ctx.data.session.sync(session.id);
        await new Promise(resolve => setTimeout(resolve, 500));
        await ctx.client.session.prompt({ sessionID: session.id, text: ${JSON.stringify(rootPrompt)} });
      }, 1500);
    } };
  `);
  return events;
}

// Reads the terminal itself, so a form that never reached a person cannot pass as one that did. Each keystroke
// waits for the text it answers; the screen is kept, never cleared, so a static dialog stays readable.
export const terminal = String.raw`
import os, pty, re, select, sys, termios, time
pid, fd = pty.fork()
if not pid:
    termios.tcsetwinsize(0, (50, 200))
    os.execvp(sys.argv[1], sys.argv[1:])
open("launching", "x").close()
clean = lambda text: re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", text)
screen = b""
def pump(seconds):
    global screen
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if not select.select([fd], [], [], max(0.05, end - time.monotonic()))[0]: continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            return False
        if not chunk: return False
        screen = (screen + chunk)[-500000:]
    return True
def wait(marker, seconds):
    end = time.monotonic() + seconds
    while not re.search(re.escape(marker), clean(screen)):
        if time.monotonic() >= end: raise TimeoutError(marker)
        if not pump(0.3): raise EOFError(marker)
try:
    wait(b"ProbeRootSession", 60)
    wait(b"Permission required", 90)
    open("screen-permission", "wb").write(clean(screen))
    pump(2); os.write(fd, b"\r")
    wait(b"ResumedApprovalQuestion", 60)
    open("screen-form", "wb").write(clean(screen))
    pump(2); os.write(fd, b"\x1b[B"); pump(2); os.write(fd, b"\r"); pump(8)
    open("screen-answered", "wb").write(clean(screen))
finally:
    try: os.killpg(pid, 9)
    except ProcessLookupError: pass
    deadline = time.monotonic() + 5
    while os.waitpid(pid, os.WNOHANG)[0] == 0:
        if time.monotonic() >= deadline: raise TimeoutError("PTY leader not reaped")
        time.sleep(0.02)
    os.close(fd)
    open("stopped", "x").close()
`;

// Whose session the host named in the terminal's own blocked notice for each held step.
function named(screen, kind, root) {
  const match = screen.match(new RegExp(String.raw`state=blocked:id=(ses_[a-zA-Z0-9]+):kind=${kind}`, 'u'));
  if (!match) return null;
  return match[1] === root ? 'root' : 'other';
}

function collect(dir, log) {
  const read = name => readFileSync(join(dir, name), 'utf8');
  const rows = read('events').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const root = read('root');
  const where = id => id === root ? 'root' : id ?? null;
  const subagents = rows.filter(row => row.tool === 'subagent' && row.hook === 'execute.before');
  const questions = rows.filter(row => row.tool === 'question');
  const before = questions.find(row => row.hook === 'execute.before') ?? {};
  const after = questions.find(row => row.hook === 'execute.after') ?? {};
  const answered = log.findLast(entry => entry.role && entry.text.includes(resumePrompt) && entry.results.length);
  const screens = ['permission', 'form', 'answered'].map(name => read(`screen-${name}`));
  // The child the first dispatch opened, as the root was told it: the same string the resume had to carry.
  const opened = log.find(entry => !entry.role && entry.results.length === 1)?.results[0] ?? '';
  return { version: rows[0]?.version, log,
    dispatch: { requested: subagents[0]?.target, sessionID: opened.match(/ses_[a-zA-Z0-9]+/u)?.[0] ?? null },
    resume: { requested: subagents[1]?.target, resumed: subagents[1]?.resumed ?? null },
    asked: { agent: before.agent, sessionID: before.sessionID, parentID: where(before.parentID) },
    answered: { agent: after.agent, sessionID: after.sessionID, status: after.status },
    attended: { permission: screens[0], form: screens[1], keys: ['return', 'down', 'return'] },
    carried: answered?.results.at(-1),
    announced: { permission: named(screens[0], 'permission', root), question: named(screens[1], 'question', root) } };
}

async function run() {
  const base = realpathSync(tmpdir());
  checkParents(base);
  const log = [];
  const server = model(log);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const version = await withHome(base, async dir => {
      configure(dir, server.address().port);
      const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TERM: 'xterm-256color',
        XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'),
        XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
        OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
      const policy = `(version 1)(allow default)(deny network-outbound)
        (allow network-outbound (remote tcp "localhost:*"))`;
      await promisify(execFile)('/usr/bin/sandbox-exec',
        ['-p', policy, 'python3', '-c', terminal, 'opencode', '--standalone'], { cwd: dir, env, timeout: 300000 });
      const records = collect(dir, log);
      verifyApproval(records.version, records);
      return records.version;
    });
    console.log(`OpenCode ${version}: ${role} was resumed under its own name, asked the terminal for a decision from`,
      'that same child, and its resumed turn received the option a keystroke chose, not the one the form selected.',
      'The keystrokes are the probe\'s own, and the host records no answerer, so no Human consent is established.');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (isProofEntry(import.meta)) await run();
