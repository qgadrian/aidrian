// Opt-in macOS Git install proof. No plugin test seams or external network.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkParents, stream } from './opencode-proof.mjs';
import { helperStep, PROMPT_HELPER, setupSteps } from './opencode-setup-trace.mjs';
import { loaded, verifyReference } from './opencode-installed-catalog-proof.mjs';
import { listeningURL } from './opencode-shell-create-proof.mjs';
import { stopHost } from './opencode-inflight-proof.mjs';
import { reminder } from './opencode-prompt-proof.mjs';
import { idleSample, model, verifyHost, verify as verifyCompaction } from './opencode-compaction-proof.mjs';
import { summaryContext } from '../plugins/aidrian/lib/summary-context.mjs';
import { isolateProject } from './opencode-mcp-proof.mjs';
import { guard as stopGuard, reply as stopReply } from './opencode-stop-proof.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

const policy = '(version 1)(allow default)(deny network-outbound)';
const sandbox = '/usr/bin/sandbox-exec';
export const command = 'if test -f "$HOME/revisions"; then set -- "${PATH%%:*}"; ' +
  'else set -- "$XDG_CACHE_HOME"/opencode/npm/git-source-*/*/node_modules/aidrian/bin; fi; ' +
  'printf %s "$(command -v aidrian)" > "$HOME/resolved" && ' +
  'test "$#" = 1 && test "${PATH%%:*}" = "$1" && test "$(command -v aidrian)" = "$1/aidrian" && ' +
  'route=$(aidrian handoff route --route clear) && test "$route" = "route: none\n' +
  'fallback: the clear route does not run on this host (OpenCode); a person resumes the brief" && printf installed-probe-ok';

const references = ['brief-template.md', 'brief-reread.md'].map(name => `skills/session-handoff/references/${name}`);
const handoffFiles = ['skills/session-handoff/SKILL.md', ...references, 'skills/session-continue/SKILL.md'];

// The knowledge skill and the one reference its body names. An upgrade must reach both in the original session.
const knowledgeBase = 'skills/knowledge';
const knowledgeReference = 'references/code-style.md';
const knowledgeFiles = [`${knowledgeBase}/SKILL.md`, `${knowledgeBase}/${knowledgeReference}`];

const bash = 'hook-bash.mjs';
const gate = 'hook-agent-gates.mjs';
const fileGuard = 'hook-write.mjs';
const writes = ['printf changed > tracked.txt', 'printf changed > control.txt && printf control-ok'];
const lookups = [
  ['read', { path: 'tracked.txt' }],
  ['glob', { pattern: 'tracked.txt' }],
  ['grep', { pattern: 'original', include: 'tracked.txt' }],
  ['skill', { id: 'session-handoff' }],
];
const guardedCalls = [
  ...writes.map(command => ['shell', { command }]),
  ['edit', { path: 'tracked.txt', oldString: 'original', newString: 'changed' }],
  ['write', { path: 'tracked.txt', content: 'changed' }],
  ['write', { path: 'allowed.md', content: 'allowed\n' }],
];

function snapshot(source, env) {
  mkdirSync(source);
  const run = (program, ...args) => execFileSync(sandbox, ['-p', policy, program, ...args],
    { cwd: source, env, timeout: 15000 });
  const archive = path.join(source, 'plugin.tar');
  run('git', '-C', path.resolve(import.meta.dirname, '..'), 'archive', '-o', archive, 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', archive);
  run('git', 'init', '-q', '-b', 'main');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  return `git+${pathToFileURL(source).href}#main::path:plugins/aidrian`;
}

const hooks = ['hook-session-start.mjs', 'hook-bash-post.mjs', stopGuard.script];
// Only these locally constructed messages may reach stderr. Assertion diffs can contain private paths or tool output.
class ProbeFailure extends Error {}

export function verifyInstall(dir, paths, trace, results, pinnedRoot) {
  if (pinnedRoot) assert.equal(path.dirname(path.dirname(paths[0])), pinnedRoot, new ProbeFailure('tag install moved'));
  assert.deepEqual(results, ['installed-probe-ok'], new ProbeFailure('unexpected shell result'));
  for (const script of hooks) {
    if (trace.some(row => row.step === 'run' && row.script === script && row.status !== 0)) {
      throw new ProbeFailure(`${script} failed`);
    }
  }
  // A pinned root saw no setup of its own, so neither of the setup's rows is there; this install asks for no session
  // guards, so the one it did write reports a receipt nothing can be read against.
  // The one prompt runs the advisory prompt helper right after the start, with no reply before it.
  const scripts = [hooks[0], PROMPT_HELPER, hooks[1], hooks[2]];
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ...pinnedRoot ? [] : setupSteps(5, 'unregistered'), ...scripts.map(script => ['run', script, 0]),
  ], new ProbeFailure('unexpected hook trace'));
  const source = path.join(dir, 'source/plugins/aidrian/opencode/');
  const ids = Object.keys(readCatalog(pathToFileURL(source)));
  assert.ok(ids.length, new ProbeFailure('empty Git agent catalog'));
  verifyPackage(dir, paths, scripts, ['opencode/agents.generated.json', 'opencode/agents.mjs', 'opencode/agent-export.mjs',
    ...knowledgeFiles, ...ids.map(id => `opencode/agents/${id}.md`)]);
}

export function verifyDefaultAgents(tools) {
  const tool = tools.find(t => t.function?.name === 'subagent');
  const description = tool?.function.description ?? '';
  assert.match(description, /\bgeneral\b/u, new ProbeFailure('missing default subagent list'));
  assert.doesNotMatch(description, /\baidrian-/u, new ProbeFailure('unexpected installed agent registration'));
}

function verifyPackage(dir, paths, scripts, extra = []) {
  assert.equal(paths.length, scripts.length, new ProbeFailure('unexpected script count'));
  const installed = path.dirname(path.dirname(paths[0]));
  const cache = path.join(dir, 'cache', 'opencode', 'npm');
  assert.match(path.relative(cache, installed), /^git-source-[a-f0-9]+\/\d+\/node_modules\/aidrian$/u, new ProbeFailure('unexpected install location'));
  assert.deepEqual(paths, scripts.map(script => path.join(installed, 'scripts', script)), new ProbeFailure('unexpected script paths'));
  const source = path.join(dir, 'source', 'plugins', 'aidrian');
  for (const name of ['package.json', 'opencode/server.mjs', 'opencode/embedded.mjs', 'opencode/install.mjs', 'opencode/bridge.mjs', 'opencode/routes.generated.json',
    ...new Set(scripts.map(script => `scripts/${script}`)), ...handoffFiles, ...extra]) {
    const actual = path.join(installed, name);
    assert.equal(realpathSync(actual), actual, new ProbeFailure(`unexpected link in ${name}`));
    assert.ok(readFileSync(actual).equals(readFileSync(path.join(source, name))), new ProbeFailure(`installed ${name} differs from Git`));
  }
}

function guardedCheckout(cwd, env) {
  const config = path.join(cwd, '.aidrian/config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config)), git: { mainCheckout: { guard: true } },
    agents: { main: { deny: ['Edit'] } } }));
  writeFileSync(path.join(cwd, 'tracked.txt'), 'original');
  writeFileSync(path.join(cwd, '.gitignore'), '/control.txt\n/allowed.md\n');
  const git = (...args) => execFileSync(sandbox, ['-p', policy, 'git', ...args], { cwd, env, timeout: 10000 });
  git('init', '-q', '-b', 'main');
  git('add', 'tracked.txt', '.gitignore', '.aidrian/config.json');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
}

// Only the two parallel before-hooks of one call can swap order. Startup paths and
// completion traces are independent; neither may cross a refusal or a post-hook.
function gateFirst(rows, name) {
  const ordered = rows.slice();
  let index = 2; // SessionStart, then the prompt helper, precede the first pair.
  for (const [tool] of guardedCalls) {
    if (ordered[index + 1] && name(ordered[index + 1]) === gate) {
      [ordered[index], ordered[index + 1]] = [ordered[index + 1], ordered[index]];
    }
    index += 2;
    if (ordered[index] && name(ordered[index]) === (tool === 'shell' ? hooks[1] : 'hook-markdown-wrap.mjs')) index++;
  }
  return ordered;
}

export function verifyCandidate(dir, paths, trace, results) {
  assert.equal(results.length, guardedCalls.length + lookups.length, new ProbeFailure('incomplete candidate replies'));
  assert.match(JSON.parse(results[0]).error?.message ?? '', /'tracked\.txt', a tracked file in the main checkout/u,
    new ProbeFailure('missing main checkout refusal'));
  assert.equal(results[1], 'control-ok', new ProbeFailure('missing control reply'));
  assert.match(JSON.parse(results[2]).error?.message ?? '', /agents\.main\.deny has "Edit".*tracked\.txt.*main checkout/su,
    new ProbeFailure('missing or reversed combined refusal'));
  assert.match(JSON.parse(results[3]).error?.message ?? '', /tracked\.txt.*main checkout/su, new ProbeFailure('missing write refusal'));
  assert.equal(results[4], 'Created file successfully: allowed.md', new ProbeFailure('missing write control'));
  const [read, glob, grep, skill] = results.slice(guardedCalls.length);
  const tracked = path.join(dir, 'project', 'tracked.txt');
  assert.equal(read, 'Read file tracked.txt, lines 1-1\n1: original', new ProbeFailure('unexpected read result'));
  assert.equal(glob, tracked, new ProbeFailure('unexpected glob result'));
  assert.equal(grep, `Found 1 matches\n${tracked}:\n  Line 1: original`, new ProbeFailure('unexpected grep result'));
  for (const [file, expected] of [['tracked.txt', 'original'], ['control.txt', 'changed'], ['allowed.md', 'allowed\n']]) {
    assert.equal(readFileSync(path.join(dir, 'project', file), 'utf8'), expected, new ProbeFailure(`unexpected ${file} contents`));
  }
  const runs = gateFirst(trace.filter(row => row.step === 'run'), row => row.script);
  let index = 0;
  const ordered = trace.map(row => row.step === 'run' ? runs[index++] : row);
  assert.deepEqual(ordered.map(({ step, script, status }) => [step, script, status]), [
    ...setupSteps(6, 'registered'), ['run', hooks[0], 0], helperStep, ['run', gate, 0], ['run', bash, 2], ['refuse', undefined, 'hook'],
    ['run', gate, 0], ['run', bash, 0], ['run', hooks[1], 0],
    ['run', gate, 2], ['run', fileGuard, 2], ['refuse', undefined, 'hook'],
    ['run', gate, 0], ['run', fileGuard, 2], ['refuse', undefined, 'hook'],
    ['run', gate, 0], ['run', fileGuard, 0], ['run', 'hook-markdown-wrap.mjs', 0],
    ...lookups.map(() => ['run', gate, 0]), ['run', hooks[2], 0],
  ], new ProbeFailure('unexpected candidate trace'));
  verifyPackage(dir, gateFirst(paths, entry => path.basename(entry)), runs.map(row => row.script),
    ['opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs', 'lib/rules/main-checkout.mjs', 'lib/agent-gates.mjs']);
  verifyContents(path.dirname(path.dirname(paths[0])), [skill], [handoffFiles[0]]);
}

// Only reference paths constructed from the installed start hook can become read calls.
// The skill must supply both of those paths before the scripted model reads either.
export function handoffCall(installed, results) {
  const [template, reread] = references.map(name => path.join(installed, name));
  if (!results.length) return ['skill', { id: 'session-handoff' }];
  if (![template, reread].every(file => results[0].includes(file))) throw new ProbeFailure('missing installed reference paths');
  if (results.length === 1) return ['read', { path: template }];
  if (results.length === 2) return ['read', { path: reread }];
  if (results.length === 3) return ['skill', { id: 'session-continue' }];
  if (results.length === 4) return ['shell', { command }];
}

export function verifyDelivery(installed, results) {
  assert.equal(results.length, 5, new ProbeFailure('incomplete tool sequence'));
  handoffCall(installed, results);
  verifyContents(installed, results, handoffFiles);
}

function verifyContents(installed, results, files) {
  for (const [i, name] of files.entries()) {
    const text = readFileSync(path.join(installed, name), 'utf8').replace(/^---\n[\s\S]*?\n---\n/u, '').trim();
    // The read tool can prefix lines with their numbers.
    const lines = text.split('\n').filter(Boolean);
    if (!lines.length || !lines.every(line => results[i].includes(line))) throw new ProbeFailure(`missing content from ${name}`);
  }
}

// Only fixed verdicts cross the observer boundary. The installed script receives the original bytes.
export function postVerdict(bytes, cwd, script = hooks[1], candidate = false, version = '2.6.4') {
  try {
    const post = JSON.parse(bytes.toString('utf8'));
    const pre = candidate && script === bash;
    const index = pre && post.tool_use_id === 'call_0' ? 0 : 1;
    const output = candidate ? 'control-ok' : 'installed-probe-ok';
    if (post.hook_event_name !== (pre ? 'PreToolUse' : 'PostToolUse') || post.tool_name !== 'shell' ||
        post.tool_use_id !== (candidate ? `call_${index}` : 'call_probe') ||
        post.cwd !== cwd || post.agent_id !== undefined || typeof post.session_id !== 'string' ||
        !/^ses_[a-zA-Z0-9]+$/u.test(post.session_id)) return 'envelope';
    if (post.opencode?.version !== version || post.tool_input?.command !== (candidate ? writes[index] : command)) return 'input';
    if (pre) return `pre${index}`;
    const result = post.tool_response;
    if (result?.output?.output !== output) return 'output';
    if (result.output.exitCode !== 0) return 'exit';
    if (result.metadata?.status !== 'completed') return 'status';
    if (!Array.isArray(result.content) || result.content.length !== 1 || result.content[0]?.type !== 'text' ||
        result.content[0].text !== output) return 'content';
    return 'verified';
  } catch { return 'invalid'; }
}

export function stopVerdict(bytes, version = '2.6.4', checkSample = false) {
  try {
    const input = JSON.parse(bytes);
    if (input.hook_event_name !== 'Stop' || input.opencode?.version !== version) return 'invalid';
    if (checkSample) {
      if (input.agent_id !== undefined || input.usage_lines !== undefined) return 'invalid';
      assert.deepEqual(input.context_sample, input.stop_hook_active ? undefined : ceiling);
    }
    if (input.stop_hook_active === false) return 'first';
    if (input.stop_hook_active === true) return 'retry';
  } catch {
    // Let the hook read the original bytes even when the proof cannot validate them.
  }
  return 'invalid';
}

function entryDigest(script) {
  return createHash('sha256').update(readFileSync(script)).digest('hex') + '\n';
}

// Preload in the hook process itself so the bridge deadline terminates the hook directly.
export function observeHook(dir, entry, files = fs, candidate = false, observeStop = false, version) {
  const script = realpathSync(entry);
  appendFileSync(path.join(dir, 'paths'), JSON.stringify(script) + '\n');
  const name = path.basename(script);
  if (name === hooks[0] && fs.existsSync(path.join(dir, 'revisions'))) {
    appendFileSync(path.join(dir, 'entry-digest'), entryDigest(script));
  }
  const stop = observeStop && name === stopGuard.script;
  if (!stop && name !== hooks[1] && !(candidate && name === bash)) return;
  const read = files.readFileSync;
  files.readFileSync = (fd, ...args) => {
    const input = read(fd, ...args);
    if (fd === 0) {
      const verdict = stop ? stopVerdict(input, version, observeStop === 'ceiling') : postVerdict(input, path.join(dir, 'project'), name, candidate, version);
      appendFileSync(path.join(dir, 'verdict'), verdict + '\n');
    }
    return input;
  };
  if (files === fs) syncBuiltinESMExports();
}

export function installLauncher(dir, candidate = false, observeStop = false, version = '2.6.4') {
  const launcher = path.join(dir, 'node-launcher');
  writeFileSync(launcher, `#!/bin/sh\nexec node --import "$HOME/observe.mjs" "$@"\n`, { mode: 0o700 });
  writeFileSync(path.join(dir, 'observe.mjs'), `import { observeHook } from ${JSON.stringify(import.meta.url)};
    observeHook(import.meta.dirname, process.argv[1], undefined, ${Boolean(candidate)}, ${JSON.stringify(observeStop)}, ${JSON.stringify(version)});`);
  return launcher;
}

function summaryObserver(dir, reset) {
  const observer = path.join(dir, 'observer');
  mkdirSync(observer);
  writeFileSync(path.join(observer, 'package.json'), JSON.stringify({ name: 'summary-probe', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(path.join(observer, 'server.mjs'), `
    import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
    export default { id: 'summary-probe', async setup(ctx) {
      await ctx.session.hook('http.request', event => event.request.headers.set('x-proof-kind', event.kind));
      const session = new URL('../session', import.meta.url);
      await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
        if (${reset}) {
          const messages = await ctx.session.context({ sessionID });
          const { type, id, finish, status, tokens } = messages.at(-1);
          const boundary = messages.findLast(m => m.type === 'compaction' && m.status === 'completed');
          appendFileSync(new URL('../idle', import.meta.url), JSON.stringify({
            sessionID, type, id, finish, status, tokens, version: ctx.app.version, boundary: boundary?.id ?? null,
          }) + '\\n');
          if (!existsSync(session)) writeFileSync(session, sessionID);
          const ready = new URL('../ready', import.meta.url);
          if (!existsSync(ready)) return;
          unlinkSync(ready);
        } else {
          if (existsSync(session)) return;
          writeFileSync(session, sessionID);
        }
        await ctx.session.compact({ sessionID });
      });
    } };`);
  return observer;
}

export function verifySummary(dir, paths, trace, requests, boundary) {
  const checklist = summaryContext();
  verifyCompaction(trace, requests, checklist, 0);
  const turns = requests.filter(row => row.kind !== 'title');
  assert.deepEqual(turns.map(row => row.kind), ['primary', ...turns.slice(1, -1).map(() => 'compaction'), 'primary'],
    new ProbeFailure('unexpected summary sequence'));
  assert.match(JSON.stringify(turns.at(-1).messages), /Loopback probe marker/u, new ProbeFailure('missing resumed summary'));
  // The shared verifier counts matching parts. Also catch two copies in a single part.
  for (const { kind, messages } of requests) {
    const copies = JSON.stringify(messages).split(JSON.stringify(checklist).slice(1, -1)).length - 1;
    assert.equal(copies, kind === 'compaction' ? 1 : 0, new ProbeFailure('unexpected summary context count'));
  }
  const runs = trace.filter(row => row.step === 'run');
  // Each CLI invocation, on either side of `boundary`, runs its start, the advisory prompt helper, then only stops.
  const sides = [trace.slice(0, boundary), trace.slice(boundary)].map(side => side.filter(row => row.step === 'run').map(row => row.script));
  assert.ok(sides.every(([start, helper, ...rest]) => start === hooks[0] && helper === PROMPT_HELPER && rest.every(script => script === hooks[2])) &&
    runs.every(row => row.status === 0), new ProbeFailure('unexpected summary hook'));
  verifyPackage(dir, paths, runs.map(row => row.script), ['opencode/session-hooks.mjs', 'lib/summary-context.mjs']);
}

const prompts = ['Start the probe', 'Continue the probe', 'Finish the probe'];
const promptReplies = ['First step complete.', 'I finished the second step.', 'Done.'];

function conversation(messages) {
  return messages.filter(m => m.role !== 'system').map(({ role, content }) =>
    [role, typeof content === 'string' ? content : content.map(part => part.text).join('')]);
}

export function verifyPrompt(dir, paths, trace, turns, ends) {
  // Each prompt is its own CLI invocation, whose trace ends at `ends[i]`: its start, the helper, its stop.
  const scripts = prompts.flatMap(() => [hooks[0], PROMPT_HELPER, hooks[2]]);
  assert.deepEqual([...ends.map((end, i) => trace.slice(ends[i - 1] ?? 0, end).filter(row => row.step === 'run').map(({ script, status }) => [script, status])), ends.at(-1)],
    [...prompts.map(() => scripts.slice(0, 3).map(script => [script, 0])), trace.length], new ProbeFailure('unexpected prompt hook sequence'));
  verifyPackage(dir, paths, scripts, ['opencode/session-hooks.mjs', 'lib/names-reminder.mjs', 'lib/names.mjs']);
  assert.equal(turns.length, prompts.length, new ProbeFailure('unexpected prompt turn count'));
  const history = [];
  for (const [i, messages] of turns.entries()) {
    const attachment = i === 2 ? `\n\nAttached file: aidrian\nDescription: aidrian hook context\n\n${reminder}` : '';
    history.push(['user', prompts[i] + attachment]);
    assert.deepEqual(conversation(messages), history, new ProbeFailure('unexpected resumed prompt or names attachment'));
    assert.equal(JSON.stringify(messages).split('Names: the last reply said').length - 1, i === 2 ? 1 : 0,
      new ProbeFailure('unexpected names reminder count'));
    history.push(['assistant', promptReplies[i]]);
  }
}

function observePath(dir, revision = false) {
  const observer = path.join(dir, 'observer');
  mkdirSync(observer);
  writeFileSync(path.join(observer, 'package.json'), JSON.stringify({ name: 'path-probe', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(path.join(observer, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'path-probe', async setup(ctx) {
      await ctx.shell.hook('create.before', event => {
        const entries = event.env?.PATH?.split(':') ?? [];
        const valid = event.command === ${JSON.stringify(command)} && entries.includes(process.env.HOME + '/tools') &&
          !entries.some(entry => entry.endsWith('/node_modules/aidrian/bin'));
        appendFileSync(new URL('../before', import.meta.url), valid ? 'present' : 'unexpected');
      });
      // The session each tool call ran in, so a fresh root can never stand in for the original one.
      if (${Boolean(revision)}) await ctx.tool.hook('execute.before', async ({ sessionID, tool }) => {
        const session = await ctx.session.get({ sessionID });
        appendFileSync(new URL('../roots', import.meta.url), JSON.stringify({
          sessionID, id: session.id, parentID: session.parentID ?? null, directory: session.directory ?? null,
          location: ctx.location.directory, version: ctx.app.version, pid: process.pid, tool,
        }) + '\\n');
      });
    } };`);
  return observer;
}

// The pinned turn, the turn after the update, and, on a tracking branch, the original root resumed on the same server.
// Only the fresh turns carry the handoff sequence; the resume issues the knowledge pair alone.
export function revisionPhases(tag) {
  const fresh = ['call_0', 'call_1', 'call_2', 'call_3', 'call_probe'];
  return [
    { name: 'pinned', prompt: 'Run the pinned probe', expect: 'first', handoff: true },
    { name: 'updated', prompt: 'Run the updated probe', expect: tag ? 'first' : 'second', handoff: true },
    ...tag ? [] : [{ name: 'resumed', prompt: 'Resume the installed probe', expect: 'second', handoff: false }],
  ].map(phase => ({
    ...phase,
    ids: [...phase.handoff ? fresh : [], `call_${phase.name}_skill`, `call_${phase.name}_reference`],
    tools: [...phase.handoff ? ['skill', 'read', 'read', 'skill', 'shell'] : [], 'skill', 'read'],
    call(installed, results, expected) {
      if (phase.handoff && results.length < fresh.length) return handoffCall(installed, results);
      return knowledgeCall(installed, results.slice(phase.handoff ? fresh.length : 0), expected);
    },
  }));
}

export function verifyStopCandidate(dir, paths, trace, observations) {
  assert.equal(readFileSync(path.join(dir, 'verdict'), 'utf8'), 'first\nretry\n', new ProbeFailure('unexpected Stop version or payload'));
  assert.deepEqual(observations, [false, true], new ProbeFailure('unexpected Stop delivery'));
  const stop = stopGuard.script;
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ...setupSteps(5, 'unregistered'), ['run', hooks[0], 0], helperStep, ['run', stop, 2], ['send-back', undefined, 'stop'], ['run', stop, 0],
  ], new ProbeFailure('unexpected Stop trace'));
  verifyPackage(dir, paths, [hooks[0], PROMPT_HELPER, stop, stop], ['opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs', 'lib/stop-announce.mjs']);
}

function isStop(candidate) {
  return candidate === '--stop-candidate' || candidate === '--handoff-candidate';
}

const handoffSettings = { mode: 'auto', maxTokens: 10000 };
const ceiling = { tokens: handoffSettings.maxTokens, boundary: null };
const expectedReminder = sampleReminder(ceiling, handoffSettings, null).reason;

function checkpoint(res) {
  return stream(res, { role: 'assistant', content: 'Checkpoint ready.' }, false,
    { prompt_tokens: ceiling.tokens, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1000 } });
}

export function verifyMode(dir, paths, trace, turns, mode) {
  const expected = sampleReminder(ceiling, { ...handoffSettings, mode }, null)?.reason;
  const history = [['user', 'Run the probe']];
  const scripts = [hooks[0], PROMPT_HELPER, hooks[2]];
  const steps = [...setupSteps(5, 'unregistered'), ['run', hooks[0], 0], helperStep];
  if (mode !== 'off') {
    assert.ok(expected);
    history.push(['assistant', 'Checkpoint ready.'], ['user', expected]);
    scripts.push(hooks[2]);
    steps.push(['run', hooks[2], 2], ['send-back', undefined, 'stop']);
  }
  steps.push(['run', hooks[2], 0]);
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), steps, new ProbeFailure('unexpected mode trace'));
  assert.equal(readFileSync(path.join(dir, 'verdict'), 'utf8'), expected ? 'first\nretry\n' : 'first\n',
    new ProbeFailure('unexpected ceiling sample or retry'));
  verifyPackage(dir, paths, scripts, ['lib/session-length.mjs', 'lib/hosts/opencode-transcript.mjs', 'opencode/routes.mjs', 'lib/hosts/opencode-guard-rows.mjs']);
  assert.equal(turns.length, expected ? 2 : 1, new ProbeFailure('unexpected mode turn count'));
  for (const [i, messages] of turns.entries()) {
    assert.deepEqual(conversation(messages), history.slice(0, i ? 3 : 1), new ProbeFailure('unexpected mode delivery'));
    for (const candidate of ['auto', 'ask']) {
      const { reason } = sampleReminder(ceiling, { ...handoffSettings, mode: candidate }, null);
      const copies = JSON.stringify(messages).split(JSON.stringify(reason).slice(1, -1)).length - 1;
      assert.equal(copies, i && candidate === mode ? 1 : 0, new ProbeFailure('unexpected reminder count'));
    }
  }
}

export function verifyReset({ sessionID, idle, requests, trace, verdict }) {
  verifyHost(idle, sessionID);
  assert.deepEqual(idle.map(row => row.type), ['assistant', 'assistant', 'assistant', 'compaction', 'assistant', 'assistant']);
  const boundary = idle[3].id;
  assert.ok(typeof boundary === 'string' && boundary.length && idle[3].status === 'completed');
  assert.deepEqual(idle.map(row => row.boundary), [null, null, null, boundary, boundary, boundary]);
  assert.equal(new Set(idle.map(row => row.id)).size, idle.length);
  assert.deepEqual(idle.map(row => idleSample(row)?.context), [10000, 10000, 10000, undefined, 10000, 10000]);
  for (const { type, tokens, boundary } of idle) {
    if (type !== 'assistant') continue;
    const expected = boundary === null ? [9988, 12, 0] : [9994, 6, 0];
    assert.deepEqual([tokens.input, tokens.cache.read, tokens.cache.write], expected);
  }

  const turns = requests.filter(row => row.kind !== 'title');
  const summaries = turns.filter(row => row.kind === 'compaction');
  assert.ok(summaries.length);
  assert.deepEqual(turns.map(row => row.kind), [
    'primary', 'primary', 'primary', ...summaries.map(() => 'compaction'), 'primary', 'primary',
  ]);
  const primary = turns.filter(row => row.kind === 'primary');
  assert.match(JSON.stringify(primary[3].messages), /Loopback probe marker/u);
  // Earlier reminders can remain in history. Only the newest user message is a delivery.
  assert.deepEqual(primary.map(({ messages }) => {
    const last = messages.at(-1);
    assert.equal(last.role, 'user');
    const parts = Array.isArray(last.content) ? last.content : [{ type: 'text', text: last.content }];
    return parts.reduce((count, part) => count + (part.type === 'text' ? part.text.split(expectedReminder).length - 1 : 0), 0);
  }), [0, 1, 0, 0, 1]);

  // Each of the three prompts runs the helper after its start, whatever came before it: no reply, a reply, a compaction.
  const start = [...setupSteps(5, 'unregistered'), ['run', hooks[0], 0], helperStep];
  const clean = ['run', hooks[2], 0];
  const correction = [['run', hooks[2], 2], ['send-back', undefined, 'stop'], clean];
  assert.deepEqual(trace.map(({ step, script, status }) => [step, script, status]), [
    ...start, ...correction, ...start, clean, clean, ...start, ...correction,
  ]);
  assert.equal(verdict, 'first\nretry\nfirst\nfirst\nfirst\nretry\n');
}

export function handoffReminder(messages) {
  const first = messages.findIndex(message => message.role === 'assistant' && message.content === 'Checkpoint ready.');
  const next = messages[first + 1];
  if (first < 0 || next?.role !== 'user') return false;
  const parts = Array.isArray(next.content) ? next.content : [{ type: 'text', text: next.content }];
  return parts.some(part => part.type === 'text' && typeof part.text === 'string' && part.text.includes(expectedReminder));
}

// The version of the package that is actually installed, read from the observed root, never from a ref,
// a release note, the update command's output or a directory name.
export function packageVersion(root) {
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(version ?? '', /^\d+\.\d+\.\d+/u, new ProbeFailure('unexpected installed package version'));
  return version;
}

// The immutable expectation for one revision: what the original session must deliver after the host updates.
export function expectation(root, commit) {
  const [skill, reference] = knowledgeFiles.map(name => readFileSync(path.join(root, name), 'utf8'));
  return { commit, version: packageVersion(root), skill, reference };
}

export function verifyUpgrade(first, second) {
  for (const field of ['commit', 'version', 'skill', 'reference']) {
    if (first[field] === second[field]) throw new ProbeFailure(`unchanged ${field} after the update`);
  }
}

// Both calls of the knowledge pair, built only from the verified installed root and the relative path
// the installed body names. A path the host returns is never followed.
export function knowledgeCall(installed, results, expected) {
  if (results.length) verifyKnowledge(installed, results, expected);
  if (!results.length) return ['skill', { id: 'knowledge' }];
  if (results.length === 1) return ['read', { path: path.join(installed, knowledgeBase, knowledgeReference) }];
  return undefined;
}

export function verifyKnowledge(installed, results, expected, pair = false) {
  if (pair && results.length < 2) throw new ProbeFailure('incomplete knowledge pair');
  if (results.length > 2) throw new ProbeFailure('unexpected knowledge reply');
  const base = path.join(installed, knowledgeBase);
  const skill = readFileSync(path.join(base, 'SKILL.md'), 'utf8');
  const reference = readFileSync(path.join(base, knowledgeReference), 'utf8');
  if (packageVersion(installed) !== expected.version) throw new ProbeFailure('installed package version differs from the captured revision');
  if (skill !== expected.skill) throw new ProbeFailure('installed knowledge skill differs from the captured revision');
  if (reference !== expected.reference) throw new ProbeFailure('installed knowledge reference differs from the captured revision');
  const content = skill.slice(skill.indexOf('\n---\n\n') + 6).trimEnd();
  if (!content.includes(knowledgeReference)) throw new ProbeFailure('installed skill body names no reference');
  // One fixed verdict per distinguishable condition, so a failed authorized run names what went wrong.
  if (results.length) {
    if (!results[0].includes(`\n\nBase directory for this skill: ${base}\n`)) {
      throw new ProbeFailure('unexpected installed knowledge base');
    }
    try {
      loaded(results[0], { id: 'knowledge', content, base });
    } catch {
      throw new ProbeFailure('unexpected installed knowledge body');
    }
  }
  if (results.length < 2) return;
  const numbered = results[1].split('\n').filter(line => /^\d+: /u.test(line));
  if (numbered.length !== reference.trimEnd().split('\n').length) {
    throw new ProbeFailure('unexpected installed reference line count');
  }
  try {
    verifyReference(results[1], reference);
  } catch {
    throw new ProbeFailure('unexpected installed reference numbering');
  }
}

// The resumed turn may not load a different package. Whether the installation was initialised again
// is recorded for the verdict rather than assumed. On OpenCode 2.6.7 the resumed turn also runs the native
// prompt-context names reminder; anything beyond these scripts, and any non-zero exit, stays a failure.
const resumedScripts = [...hooks, PROMPT_HELPER];

// What the resumed trace establishes. Only a registration (`setup` with a registered hook) or a run of the start
// hook shows the installation initialised again. Every other outcome, including an absent trace, is inconclusive:
// the bridge also leaves no start behind when its Node program is missing (`off`), when OpenCode refuses a hook
// (`unregistered`), when registration produced nothing (`failed`), or when the start routes are held (`skip`).
// No outcome may read silence as a session that kept the upgrade.
export const restartNotes = {
  setup: 'The resumed turn registered the bridge again, so the installation was initialised again.',
  run: 'The resumed turn ran the session start hook again, so the bridge re-initialised the installation.',
  skip: 'The resumed turn held its session start routes, which establishes only that initialisation was attempted: whether the original session kept the upgrade is inconclusive.',
  failed: 'The resumed turn registered no hook at setup, so whether the original session kept the upgrade is inconclusive.',
  unregistered: 'The resumed turn lost a hook registration, so whether the original session kept the upgrade is inconclusive.',
  off: 'The resumed turn found no Node program for the hooks, so whether the original session kept the upgrade is inconclusive.',
  none: 'The resumed turn left no session start trace, which does not distinguish a session that kept the upgrade from unavailable routes or a failed registration: inconclusive.',
};

export function verifyResumed(trace, paths, installed) {
  const runs = trace.filter(row => row.step === 'run');
  const unexpected = runs.find(row => !(resumedScripts.includes(row.script) && row.status === 0));
  if (unexpected) throw new ProbeFailure(`unexpected resumed hook run: ${unexpected.script} exited ${unexpected.status}`);
  if (paths.some(entry => path.dirname(path.dirname(entry)) !== installed)) {
    throw new ProbeFailure('resumed script loaded from another package');
  }
  // A failure indicator outside the run rows, and an absent trace, are never evidence of a kept upgrade.
  if (trace.some(row => row.step === 'off')) return 'off';
  if (trace.some(row => row.step === 'unregistered')) return 'unregistered';
  const setup = trace.find(row => row.step === 'setup');
  if (setup) return setup.status > 0 ? 'setup' : 'failed';
  if (runs.some(row => row.script === hooks[0])) return 'run';
  if (trace.some(row => row.step === 'skip' && row.script === hooks[0])) return 'skip';
  return 'none';
}

function messageText(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map(part => part.text ?? '').join('');
}

// Only the tool results after the newest user message belong to the current turn. A resumed session keeps the
// original turn in its history, so an old result, a repeat, a reordered pair or a stale ID can never stand in.
export function phaseResults(messages, prompt, ids, earlier) {
  const boundary = messages.findLastIndex(message => message.role === 'user');
  if (boundary < 0 || !messageText(messages[boundary].content).includes(prompt)) throw new ProbeFailure('unexpected phase prompt');
  if (earlier && !messages.slice(0, boundary).some(message =>
    message.role === 'user' && messageText(message.content).includes(earlier))) {
    throw new ProbeFailure('missing original turn in the resumed history');
  }
  const results = messages.slice(boundary + 1).filter(message => message.role === 'tool');
  if (results.length > ids.length) throw new ProbeFailure('unexpected phase result count');
  for (const [i, message] of results.entries()) {
    if (message.tool_call_id !== ids[i]) throw new ProbeFailure('unexpected phase result order');
  }
  return results.map(message => message.content);
}

// Every observed execution of one phase must come from the same unparented root of the same project,
// on one live server. `same` demands the recorded root; otherwise a new one.
export function verifyRoots(rows, { project, version, pid, tools, root, same }) {
  assert.deepEqual(rows.map(row => row.tool), tools, new ProbeFailure('unexpected observed tools'));
  for (const row of rows) {
    if (row.parentID !== null || row.sessionID !== row.id) throw new ProbeFailure('tool call outside the root session');
    // OpenCode 2.6.7's session.get carries no directory, so the project binding comes from the plugin's own
    // location. A release that does supply one must still name the same project.
    if (row.location !== project) throw new ProbeFailure('unexpected plugin project directory');
    if (row.directory !== null && row.directory !== project) throw new ProbeFailure('unexpected session directory');
    if (row.version !== version) throw new ProbeFailure('unexpected observed OpenCode version');
    if (row.pid !== pid) throw new ProbeFailure('unexpected server process');
  }
  const ids = new Set(rows.map(row => row.id));
  if (ids.size !== 1) throw new ProbeFailure('tool calls spanned sessions');
  const [observed] = ids;
  if (!/^ses_[a-zA-Z0-9]+$/u.test(observed)) throw new ProbeFailure('unexpected session id');
  if (root && same && observed !== root) throw new ProbeFailure('resume reached another root');
  if (root && !same && observed === root) throw new ProbeFailure('expected a new root after the update');
  return observed;
}

export function verifyRevision(dir, paths, trace, results, pinnedRoot) {
  const root = path.dirname(path.dirname(paths[0]));
  const executable = path.join(root, 'bin/aidrian');
  assert.equal(readFileSync(path.join(dir, 'resolved'), 'utf8'), executable, new ProbeFailure('shell and hooks disagree'));
  assert.equal(realpathSync(executable), executable, new ProbeFailure('linked executable'));
  assert.ok(readFileSync(executable).equals(readFileSync(path.join(dir, 'source/plugins/aidrian/bin/aidrian'))),
    new ProbeFailure('unexpected executable bytes'));
  verifyInstall(dir, paths, trace, results, pinnedRoot);
  const expected = entryDigest(path.join(dir, 'source/plugins/aidrian/scripts', hooks[0]));
  assert.equal(readFileSync(path.join(dir, 'entry-digest'), 'utf8'), expected,
    new ProbeFailure('session start bytes at launch differ from Git'));
}

function revisionTrial({ cwd, env, opencode, local, tag, check, expectations }) {
  const source = path.join(env.HOME, 'source');
  const git = (...args) => execFileSync(sandbox, ['-p', policy, 'git', ...args], { cwd: source, env, timeout: 15000 });
  git('tag', 'v1.0.0');
  writeFileSync(path.join(env.HOME, 'revisions'), '');
  env.OPENCODE_SERVER_PASSWORD = crypto.randomUUID();
  const plugin = 'plugins/aidrian';
  const hook = `${plugin}/scripts/hook-session-start.mjs`;
  const compared = [hook, `${plugin}/package.json`, ...knowledgeFiles.map(name => `${plugin}/${name}`)];
  const commit = () => git('rev-parse', 'HEAD').toString('utf8').trim();
  expectations.first = expectation(path.join(source, plugin), commit());
  return {
    tag, check, notes: [],
    start: signal => spawn(sandbox, ['-p', local, opencode, 'serve', '--hostname', '127.0.0.1', '--port', '0'],
      { cwd, env, signal, stdio: ['ignore', 'pipe', 'ignore'] }),
    cli: (url, ...args) => promisify(execFile)(sandbox, ['-p', local, opencode, ...args, '--server', url],
      { cwd, env, timeout: 30000 }),
    change() {
      appendFileSync(path.join(source, hook), '\n// Second revision\n');
      const manifest = path.join(source, plugin, 'package.json');
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      const [major, minor, patch] = pkg.version.split('.');
      writeFileSync(manifest, `${JSON.stringify({ ...pkg, version: `${major}.${minor}.${Number(patch) + 1}` }, null, 2)}\n`);
      for (const [name, line] of knowledgeFiles.map((name, i) => [name, ['knowledge', 'reference'][i]])) {
        appendFileSync(path.join(source, plugin, name), `\nSecond revision ${line} line.\n`);
      }
      git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qam', 'second');
      expectations.second = expectation(path.join(source, plugin), commit());
      verifyUpgrade(expectations.first, expectations.second);
    },
    // Restore only the comparison bytes, never the branch or OpenCode's cache.
    restore: () => git('restore', '--source=v1.0.0', ...compared),
  };
}

async function revisions(host, trial) {
  const { tag, check, cli, change, restore } = trial;
  if (!host.stdout) {
    // A failed spawn can return without pipes and report its error on the next tick.
    await new Promise(resolve => process.nextTick(resolve));
    throw new ProbeFailure('Private server failed');
  }
  const url = await listeningURL(host.stdout);
  host.stdout.resume();
  const phases = revisionPhases(tag);
  const session = (prompt, ...args) => cli(url, 'run', ...args, '-m', 'localprobe/probe', prompt);
  await session(phases[0].prompt);
  const first = check({ pid: host.pid });
  change();
  await cli(url, 'plugin', 'check');
  await cli(url, 'plugin', 'update');
  await session(phases[1].prompt);
  if (tag) restore();
  const updated = check({ pid: host.pid, pinned: tag ? first.installed : undefined, root: first.root });
  if (tag) return;
  // The original root, on the same server, after a fresh root already saw the upgrade.
  await session(phases[2].prompt, '-s', first.root);
  const resumed = check({ pid: host.pid, installed: updated.installed, root: first.root, same: true });
  trial.notes.push(restartNotes[resumed.restarted ?? 'none']);
}

export async function withInstallCleanup(server, removeHome, prepare) {
  let canRemoveHome = true;
  try {
    const trial = await prepare();
    if (!trial) return;
    const limit = new AbortController();
    const host = trial.start(limit.signal);
    canRemoveHome = false;
    // An error is not a close. Keep observing both through startup, the clients and shutdown.
    let serverError = false;
    const onError = () => { serverError = true; };
    const { promise: closed, resolve } = Promise.withResolvers();
    const onClose = () => { canRemoveHome = true; resolve(); };
    host.on('error', onError).once('close', onClose);
    // Unlike spawn's timeout, this deadline can be disarmed before bounded shutdown takes over.
    const timer = setTimeout(() => {
      if (!canRemoveHome && host.exitCode === null && host.signalCode === null) limit.abort();
    }, 90000);
    let failure;
    try {
      await revisions(host, trial);
    } catch (error) {
      failure = error instanceof ProbeFailure ? error : new ProbeFailure('Revision operation failed');
    } finally {
      clearTimeout(timer);
    }
    try {
      if (!canRemoveHome) await stopHost(host, undefined, closed);
    } catch {
      canRemoveHome = false;
      throw new ProbeFailure('Private server close unconfirmed; private home retained');
    } finally {
      host.off('error', onError).off('close', onClose);
    }
    if (serverError) throw new ProbeFailure('Private server failed');
    if (failure) throw failure;
    // Only the fresh roots run the executable lookup and the launch digest; the resumed root reads knowledge alone.
    const message = trial.tag
      ? 'Tag: both fresh roots verified the original hook digest and executable, and read the original knowledge bodies, '
        + 'whose version came from the installed manifest.'
      : 'Branch: the fresh root after the update verified the changed hook digest and matching executable, and read the '
        + 'upgraded knowledge bodies. The resumed root read the same upgraded bodies, with no executable or hook digest '
        + 'check of its own, and its version came from the installed manifest, not from the session.';
    console.log([message, ...trial.notes ?? []].join(' '));
  } finally {
    server.close();
    server.closeAllConnections();
    if (canRemoveHome) removeHome();
  }
}

async function run(candidate, mode, revision) {
  const prompt = candidate === '--prompt';
  const summary = candidate === '--summary';
  const reset = candidate === '--handoff-reset';
  const stop = isStop(candidate);
  const handoff = candidate === '--handoff-candidate';
  const observations = [];
  const base = realpathSync(tmpdir());
  checkParents(base);
  const dir = mkdtempSync(path.join(base, 'aidrian-install-'));
  const file = name => path.join(dir, name);
  let results;
  const lines = name => {
    const text = readFileSync(file(name), 'utf8').trim();
    return text ? text.split('\n').map(JSON.parse) : [];
  };
  const installed = () => path.dirname(path.dirname(lines('paths')[0]));
  const phases = revision ? revisionPhases(revision === 'tag') : [];
  const expectations = {};
  let phase = 0;
  // A resumed turn need not run the session start hook again, so its root comes from the verified previous phase.
  let carried;
  const current = () => (lines('paths').length ? installed() : carried);
  let failure;
  const usage = reset ? { cached: true, primaryTokens: () => handoffSettings.maxTokens } : {};
  const server = summary || reset ? model(observations, usage) : createServer(async (req, res) => {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      if (stop && !handoff) return stopReply(body, res, observations,
        'Confirmed **#12 merged into `main`**.\n\nNext priority: closing the remaining production tool-guard gaps.');
      const { messages, tools } = body;
      if (!tools?.some(t => t.function?.name === 'shell')) return stream(res, { role: 'assistant', content: 'done' });
      if (mode) {
        observations.push(messages);
        if (observations.length > 1) return stream(res, { role: 'assistant', content: 'done' });
        return checkpoint(res);
      }
      if (prompt) {
        observations.push(messages);
        return stream(res, { role: 'assistant', content: promptReplies[observations.length - 1] ?? 'done' });
      }
      const replies = messages.filter(m => m.role === 'tool').map(m => m.content);
      if (!candidate) verifyDefaultAgents(tools);
      if (handoff) {
        const reminded = handoffReminder(messages);
        if (!replies.length) observations.push(reminded);
        if (observations.length === 1 && !reminded && !replies.length) {
          return checkpoint(res);
        }
        if (!reminded || replies.length > 1 || results || observations.length !== 2) throw new ProbeFailure('unexpected handoff request');
        if (replies.length === 1) {
          results = replies;
          return stream(res, { role: 'assistant', content: 'done' });
        }
        const [name, input] = handoffCall(installed(), replies);
        return stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'call_skill', type: 'function',
          function: { name, arguments: JSON.stringify(input) } }] }, true);
      }
      if (revision) {
        const step = phases[phase];
        const seen = phaseResults(messages, step.prompt, step.ids, step.handoff ? undefined : phases[0].prompt);
        if (!seen.length && !['Write a handoff brief so a fresh session', 'Resume work in a fresh session from a session-handoff brief']
          .every(description => text.includes(description))) throw new ProbeFailure('missing skill descriptions');
        const [name, input] = step.call(current(), seen, expectations[step.expect]) ?? [];
        const call = name && tools.some(t => t.function?.name === name);
        if (!call) results = seen;
        return stream(res, call ? { role: 'assistant', tool_calls: [{ index: 0, id: step.ids[seen.length], type: 'function',
          function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' }, call);
      }
      if (!candidate && !replies.length && !['Write a handoff brief so a fresh session', 'Resume work in a fresh session from a session-handoff brief']
        .every(description => text.includes(description))) throw new ProbeFailure('missing skill descriptions');
      const [name, input] = (candidate ? [...guardedCalls, ...lookups][replies.length] : handoffCall(installed(), replies)) ?? [];
      const call = name && tools.some(t => t.function?.name === name);
      if (!call) results = replies;
      const id = !candidate && name === 'shell' ? 'call_probe' : `call_${replies.length}`;
      const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name, arguments: JSON.stringify(input) } }] } : { role: 'assistant', content: 'done' };
      stream(res, delta, call);
    } catch (error) {
      failure = error;
      stream(res, { role: 'assistant', content: 'done' });
    }
  });
  return withInstallCleanup(server, () => rmSync(dir, { recursive: true, force: true }), async () => {
    const cwd = file('project');
    mkdirSync(cwd);
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ...isolateProject(cwd),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
      XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'), XDG_CONFIG_HOME: file('config'),
      AIDRIAN_OPENCODE_TRACE: file('trace'),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' };
    const branch = snapshot(file('source'), env);
    const spec = revision === 'tag' ? branch.replace('#main::', '#v1.0.0::') : branch;
    if (prompt || handoff || reset || mode) {
      const config = file('project/.aidrian/config.json');
      const settings = prompt ? { names: { human: 'ProbeHuman', ai: 'ProbeAssistant' } }
        : { state: { dir: file('record') }, session: { handoff: { ...handoffSettings, mode: mode ?? 'auto' } } };
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config)), ...settings }));
    }
    if (candidate === '--blocking-candidate') guardedCheckout(cwd, env);
    mkdirSync(file('tools'));
    symlinkSync(process.execPath, file('tools/node'));
    const opencode = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
    assert.ok(path.isAbsolute(opencode));
    const cli = execFileSync(sandbox, ['-p', policy, opencode, '--version'], { cwd, env, encoding: 'utf8', timeout: 10000 }).trim();
    const version = cliVersion(cli);
    env.AIDRIAN_NODE = installLauncher(dir, candidate, mode ? 'ceiling' : stop || reset, version);
    console.log(cli);
    env.PATH = `${file('tools')}:/usr/bin:/bin:/usr/sbin:/sbin`;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const entry = candidate === '--blocking-candidate' ? { package: spec, options: { sessionGuards: true } } : spec;
    const plugins = candidate ? [entry] : [observePath(dir, Boolean(revision)), entry];
    if (summary || reset) plugins.push(summaryObserver(dir, reset));
    writeFileSync(path.join(cwd, 'opencode.json'), JSON.stringify({ plugins, model: 'localprobe/probe',
      provider: { localprobe: { npm: '@ai-sdk/openai-compatible', options: {
        baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'dummy' },
        models: { probe: { name: 'probe', tool_call: true } } } } }));
    const local = `${policy}(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))`;
    if (revision) {
      return revisionTrial({ cwd, env, opencode, local, tag: revision === 'tag', expectations, check(options) {
        if (failure) throw failure;
        const step = phases[phase];
        const seen = results ?? [];
        const root = step.handoff ? installed() : options.installed;
        if (step.handoff) {
          verifyDelivery(root, seen.slice(0, 5));
          verifyRevision(dir, lines('paths'), lines('trace'), seen.slice(4, 5), options.pinned);
          assert.equal(readFileSync(file('before'), 'utf8'), 'present', new ProbeFailure('missing PATH'));
          assert.equal(readFileSync(file('verdict'), 'utf8'), 'verified\n', new ProbeFailure('unexpected shell payload'));
        }
        const restarted = step.handoff ? undefined : verifyResumed(lines('trace'), lines('paths'), root);
        verifyKnowledge(root, seen.slice(step.handoff ? 5 : 0), expectations[step.expect], true);
        const observed = verifyRoots(lines('roots'), { project: cwd, version, pid: options.pid,
          tools: step.tools, root: options.root, same: options.same });
        results = undefined;
        carried = root;
        phase += 1;
        for (const name of ['before', 'paths', 'trace', 'verdict', 'resolved', 'entry-digest', 'roots']) writeFileSync(file(name), '');
        return { installed: root, root: observed, restarted };
      } });
    }
    const turn = (text = 'Run the probe', ...args) => promisify(execFile)(sandbox, ['-p', local, opencode, 'run', '--standalone', ...args,
      '-m', 'localprobe/probe', text], { cwd, env, timeout: 45000 });
    if (prompt) {
      const ends = [];
      for (const [i, text] of prompts.entries()) ends.push(await turn(text, ...(i ? ['--continue'] : [])).then(() => lines('trace').length));
      if (failure) throw failure;
      verifyPrompt(dir, lines('paths'), lines('trace'), observations, ends);
      console.log('Git install: one native names reminder after a pronoun, none after an ordinary reply. Prompts preserved. No blocking prompt script ran.');
      return;
    }
    await turn();
    if (mode) {
      if (failure) throw failure;
      verifyMode(dir, lines('paths'), lines('trace'), observations, mode);
      console.log(`Git install: ${mode} delivery and Stop verdicts verified at 10,000 tokens.`);
      return;
    }
    if (reset) {
      const sessionID = readFileSync(file('session'), 'utf8');
      writeFileSync(file('ready'), '');
      await turn('Check suppression', '-s', sessionID);
      await turn('Check reset', '-s', sessionID);
      const trace = lines('trace');
      const idle = lines('idle');
      assert.equal(idle[0]?.version, version);
      verifyReset({ sessionID, idle, requests: observations, trace, verdict: readFileSync(file('verdict'), 'utf8') });
      verifyCompaction(trace, observations, summaryContext(), 0);
      verifyPackage(dir, lines('paths'), trace.filter(row => row.step === 'run').map(row => row.script),
        ['lib/session-length.mjs', 'opencode/session-hooks.mjs']);
      console.log('Git install: one 10k reminder per side, clean corrections, none on repeat or completed summary idle.');
      return;
    }
    if (summary) {
      const boundary = lines('trace').length;
      await turn(undefined, '-s', readFileSync(file('session'), 'utf8'));
      verifySummary(dir, lines('paths'), lines('trace'), observations, boundary);
      console.log('Git install: one native checklist per summary, none on primary requests. No PreCompact script ran.');
      return;
    }
    if (failure) throw failure;
    if (stop) {
      verifyStopCandidate(dir, lines('paths'), lines('trace'), observations);
      if (handoff) {
        assert.equal(results?.length, 1, new ProbeFailure('missing handoff skill'));
        handoffCall(installed(), results);
        verifyContents(installed(), results, [handoffFiles[0]]);
        console.log('The installed token reminder reached the model and the model loaded the handoff skill.');
        return;
      }
      console.log('Disposable Git install: the Stop warning reached the model once and the next idle ended the turn.');
      return;
    }
    if (candidate) {
      verifyCandidate(dir, lines('paths'), lines('trace'), results ?? []);
      assert.equal(readFileSync(file('verdict'), 'utf8'), 'pre0\npre1\nverified\n', new ProbeFailure('unexpected candidate payloads'));
      console.log('Installed session guards: combined verdicts, file effects, read, glob, grep and handoff skill delivery verified.');
      return;
    }
    verifyDelivery(installed(), results ?? []);
    const before = readFileSync(file('before'), 'utf8');
    verifyInstall(dir, lines('paths'), lines('trace'), results.slice(4));
    console.log('Git agent metadata, exporter, helper and full prompts match. No aidrian subagent was advertised.');
    const verdict = readFileSync(file('verdict'), 'utf8');
    assert.equal(before, 'present', new ProbeFailure('shell PATH missing before bridge setup'));
    assert.equal(verdict, 'verified\n', new ProbeFailure('unexpected shell post-hook payload'));
    console.log('Both handoff skills, both packaged brief references and the manual route fallback verified.');
    console.log('Shell PATH and installed aidrian lookup verified. PostToolUse command, result and completed status verified.');
    console.log('Git install verified: session start, Bash post and Stop exited 0. No tool guard ran.');
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const candidate = process.argv[2];
  if (process.argv.length > 3 || ![undefined, '--revisions', '--blocking-candidate', '--stop-candidate', '--handoff-candidate', '--handoff-reset', '--handoff-modes', '--summary', '--prompt'].includes(candidate)) {
    throw new Error('Expected only optional --revisions, --blocking-candidate, --stop-candidate, --handoff-candidate, --handoff-reset, --handoff-modes, --summary or --prompt');
  }
  const modes = candidate === '--handoff-modes' ? ['auto', 'ask', 'off'] : [undefined];
  const cases = candidate === '--revisions' ? ['tag', 'branch'].map(ref => [undefined, undefined, ref]) : modes.map(mode => [candidate, mode]);
  for (const args of cases) await run(...args).catch(error => {
    const reason = error instanceof ProbeFailure ? error.message : error.code ?? error.name;
    console.error(`Git install proof failed (${reason}). Requires macOS sandbox-exec and OpenCode 2.x.`);
    process.exitCode = 1;
  });
}
