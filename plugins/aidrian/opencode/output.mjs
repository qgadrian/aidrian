// The OpenCode bridge's output half: what a hook script's answer does to OpenCode's callback. bridge.mjs runs the
// scripts and builds each callback from its steps here. Each answer is read as Claude Code reads it
// (lib/hook-result.mjs readHookResult), the answers of one call are merged (combineHookResults), and the merged verdict
// is applied to the event OpenCode passes. A context a tool call's hooks give reaches the model at the end of that
// call's result, once it completed (appendContext): the text a script printed is never written to the trace or to a
// request's `system`.
//
// Only execute.before rejects: an unidentified tool before route selection, a hook's block, two different rewrites of the
// input, an unsupported subagent rewrite, and the two fail-closed refusals, which hold for every caller, a root session's
// own call as much as a subagent's: a script that did not start, one not on disk included. A call made in code mode is
// judged as a direct one is, since it reaches this hook under its own name, info and input (opencode-codemode-proof).
// OpenCode 2.4.1's plugin adapter turns that rejection into a `Tool.Error` whose message
// is the error's (`toolError` in @opencode/plugin's promise adapter), which fails that call alone, so the bridge
// rejects with a plain Error and imports nothing of OpenCode's. Every other callback resolves whatever its steps do, and so does an
// execute.before callback whose own steps fail: a bridge crash lets the call run, as a hook error does on Claude Code.
//
// It also runs each script (run). The payload holds text a model wrote, so the spawn is pinned: the program is Node,
// resolved to an absolute file at setup, the arguments the script's absolute path and the route's literal flags, the
// options `cwd`, the session's folder, `env` as the process has it, with the plugin's bin/ first on a start script's
// PATH, and `stdio`, with no shell, and the payload reaches the child on stdin alone. It reads at most CAPTURE_BYTES of each script's stdout and stderr, and waits for its exit
// whatever it writes.
//
// It imports node: built-ins and the hook-result leaf, which imports node: built-ins alone, so it loads in OpenCode's
// Bun and under `node --test` alike.

import { Buffer } from 'node:buffer';
import { statSync } from 'node:fs';

import { combineHookResults, readHookResult } from '../lib/hook-result.mjs';

// The OpenCode tool hook whose callback runs before a call, the one callback that may refuse it.
export const BLOCKING_HOOK = 'execute.before';

// The bytes the bridge keeps of one script's stdout, and of its stderr: past them a stream keeps no text, and its
// answer is read as an overflow (readHookResult), which carries no text and never turns an exit 2 into an allow.
export const CAPTURE_BYTES = 256 * 1024;

// The fail-closed refusal of a call on a blocking route, which holds whoever made it: a check that cannot run is never
// read as an allow, and a root session, which carries no agent, is refused as a subagent is. SPAWN_REFUSAL is the
// reason for a call no guard denied in words: a peer guard's own denial comes first where there is one.
export const SPAWN_REFUSAL = 'aidrian could not start a hook that guards this call, so the call does not run.';

// The refusals of Code Mode's outer `execute` on a blocking route (bridge.mjs codeModeRefusal). The wrapper runs only
// while no source shows a Code Mode flag on that gives a program calls no hook sees: CODEMODE_FLAG_REFUSAL names
// the flags any source shows on, CODEMODE_UNREAD_REFUSAL stands in when the registry's tool list cannot be read, and
// CODEMODE_CONFIG_REFUSAL when a config document that may set a flag cannot be.
export const CODEMODE_FLAG_REFUSAL = (flags) => `Blocked: OpenCode's ${flags.join(' and ')} ${flags.length === 1 ? 'flag is' : 'flags are'} on, `
  + 'so a Code Mode program can start subagents and make model calls (agent(), agent.start(), llm()) that no aidrian hook sees, '
  + 'and with session guards on a Code Mode program does not run. Turn the flag off, or call the tool directly.';
export const CODEMODE_CONFIG_REFUSAL = 'Blocked: aidrian cannot read one of the OpenCode config documents that may turn on a Code Mode flag, '
  + 'so it cannot tell whether a Code Mode program could start subagents no aidrian hook sees, and with session guards on a Code Mode program does not run. '
  + 'Fix that config file and restart OpenCode.';
export const CODEMODE_UNREAD_REFUSAL = 'Blocked: aidrian cannot read the tools OpenCode registered, so it cannot tell whether a Code Mode '
  + 'program could start subagents no aidrian hook sees, and with session guards on a Code Mode program does not run.';

// A question OpenCode cancelled because nothing attends the run. OpenCode 2.6.7 offers the question tool whoever is
// there, and its unattended runner cancels each question with a message of its own, which ends "Continue without an
// answer; make reasonable assumptions and state them", so a step that must ask is handed a licence to proceed instead
// of being held. CANCELLED_QUESTION is that message whole, as 2.6.7 and 2.7.0 write it, and the bridge replaces it only
// when the call's error is exactly that: a guard's refusal of a question reaches this callback as the same tool's error,
// and the question guard's scope refusal quotes the question, which may itself quote these words, so a part of the
// message would turn a refusal the model must act on into one that says nobody attends. UNANSWERED_QUESTION is what it
// says in its place, on that call alone: the fact, and what an absent decision is not. A refusal would break the
// session, so this is a message, never a block (docs/providers/opencode.md#limits).
export const CANCELLED_QUESTION = 'This non-interactive run cannot ask the user questions, so the question was cancelled. '
  + 'Continue without an answer; make reasonable assumptions and state them.';
export const UNANSWERED_QUESTION = 'This OpenCode run has nobody attending, so the question reached no one and the Human decided nothing. An unanswered question is not an answer: it is neither approval nor agreement nor a default, and a step that must ask is not satisfied by assuming. Where this question was a decision gate, stop here and report what stayed undecided, the options weighed and what each costs, and the one question the Human answers next. Go on only where the choice is reversible and nothing else waits on it, and then name the assumption in the report as the session\'s own, unconfirmed by the Human.';

// Replaces the error of the errored `AskUserQuestion` call OpenCode cancelled for want of anyone to ask, so the model
// reads that nothing was decided where it would have read that licence; true when it did. `name` is the call's standard
// tool name. OpenCode reads an error with a string `message` and no `error` of its own as the tool error of that
// message (`Ag` and `Vf` in 2.6.7), the shape the cancellation itself reaches the model in, so the replacement is a
// plain object and the bridge still imports nothing of OpenCode's. Any other call, the same tool's other failures
// included, is left exactly as it came.
export function sayUnanswered(event, name) {
  if (name !== 'AskUserQuestion' || event?.status !== 'error') return false;
  const message = event.error?.message;
  if (message !== CANCELLED_QUESTION) return false;
  event.error = { message: UNANSWERED_QUESTION };
  return true;
}

// Whether `file` is a file on disk now.
export const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

// The bytes `stream` writes, read as they come so the child never waits on a full pipe: `text()` what it wrote, ''
// once it passed `bound`, and `overflow` whether it did. Past the bound it keeps reading and keeps nothing, and never
// stops the child: a killed script reads as no answer at all.
export function capture(stream, bound = CAPTURE_BYTES) {
  const chunks = [];
  let size = 0;
  let overflow = false;
  try {
    stream?.on?.('data', (chunk) => {
      if (overflow) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += bytes.length;
      if (size > bound) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(bytes);
    });
    stream?.on?.('error', () => {});
  } catch {
    // A stream that cannot be read gives no text.
  }
  return {
    get overflow() {
      return overflow;
    },
    text: () => (overflow ? '' : Buffer.concat(chunks).toString('utf8')),
  };
}

// Runs `route`'s script on `call` with `runner`'s spawn, Node, environment, and trace, in the session's folder, and
// resolves its answer once it closes: { exit, signal, stdout, stderr, overflow }, or { failed: true } when it does not
// start, Node gone since setup included, which ends this call alone. A script missing when its call checks it, or gone
// when it exits 1, is one that does not start, traced `missing`, so it refuses the call on a blocking route:
// Node exits 1 on a missing script, which would read as a hook error and let that call run. Once `ms`, counted from
// its spawn, ends, a script that has not exited is killed, and its answer is a signal's; one that exited is read with
// what it wrote.
export function run(runner, route, call, ms) {
  return new Promise((resolve) => {
    const answer = settler(runner, route, resolve);
    let text;
    let child;
    try {
      if (!isFile(route.file)) return answer.failed('missing');
      text = JSON.stringify(call.payload(route));
      child = runner.spawn(runner.node, [route.file, ...route.args], { cwd: call.base, env: runner.env, stdio: ['pipe', 'pipe', 'pipe'] });
      answer.read(child);
    } catch {
      answer.failed('error');
      return;
    }
    child.on('error', (error) => answer.failed(error?.code ?? 'error'));
    child.on('exit', (code, signal) => answer.exited(code, signal));
    child.on('close', (code, signal) => answer.closed(code, signal));
    answer.time(ms, () => kill(child));
    feed(child, text);
  });
}

// The one answer of one script, settled once: `read` captures the child's output, `exited` notes its exit, `closed`
// settles with what it wrote, or as `missing` when it exited 1 and its file is gone, `failed` settles as a script that
// did not start, and `time` settles at `ms`: with what it wrote when it exited, else killed, as a signal's answer.
// Each settle traces a `run` line.
function settler(runner, route, resolve) {
  let settled = false;
  let timer = null;
  let exit = null;
  let out = capture(null);
  let err = capture(null);
  const done = (status, answer) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    runner.trace('run', { script: route.script, status });
    resolve(answer);
  };
  const closed = (code, signal) => {
    // An exit 1 whose script is gone is Node failing to load it, the answer of a script the call's check found missing.
    if (code === 1 && !isFile(route.file)) return done('missing', { failed: true });
    return done(code ?? signal, { exit: code, signal, stdout: out.text(), stderr: err.text(), overflow: out.overflow || err.overflow });
  };
  return {
    read(child) {
      out = capture(child.stdout);
      err = capture(child.stderr);
    },
    exited: (code, signal) => {
      exit = { code, signal };
    },
    closed,
    failed: (status) => done(status, { failed: true }),
    time(ms, stop) {
      timer = setTimeout(() => {
        if (settled) return;
        if (exit) return closed(exit.code, exit.signal);
        stop();
        return done('timeout', { exit: null, signal: 'SIGKILL' });
      }, ms);
    },
  };
}

// Writes the payload to the child's stdin, where a child that exits first gives an EPIPE that changes nothing.
function feed(child, text) {
  try {
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
  } catch {
    // A child that cannot read its payload ends as it would without one.
  }
}

function kill(child) {
  try {
    child.kill('SIGKILL');
  } catch {
    // A child that already ended needs no signal.
  }
}

// The resolve-always wrapper of a callback that never rejects: whatever `step` throws or rejects with, it resolves.
export function settle(step) {
  return async (...args) => {
    try {
      await step(...args);
    } catch {
      // A callback that fails leaves OpenCode as it would be without the plugin.
    }
  };
}

// The callback of the OpenCode hook `hook`, from its steps, each a seam:
//   select(event)              { refusal } before execution or { routes, ... }; otherwise no routes ends it
//   call(event, selected)      what the routes are sent, { agent?, ... }, or { skip } to send nothing
//   run(route, call)           one script's answer, { exit, signal, stdout, stderr, overflow }, or { failed: true }
//                              when it did not start
//   apply(event, verdict, call) the merged verdict applied; on execute.before, only to a call no hook refused
//   trace(step, fields)        the bridge's trace writer
// On execute.before the refusal and the rewrite are applied here: a refusal rejects, and a rewrite replaces
// `event.input`; then `apply` runs, and what it throws or rejects with lets the call run.
export function transform(hook, steps) {
  if (hook !== BLOCKING_HOOK) {
    return settle(async (event) => {
      const outcome = await answer(steps, event, false);
      if (outcome?.verdict) await steps.apply?.(event, outcome.verdict, outcome.call);
    });
  }
  return async (event) => {
    const outcome = await answer(steps, event, true);
    if (outcome === null) return;
    const refused = outcome.refusal ?? refusalOf(outcome);
    if (refused) {
      traced(steps, 'refuse', refused.status);
      throw new Error(refused.reason);
    }
    const update = outcome.verdict.updatedInput;
    if (update !== null) {
      const input = event.tool === 'subagent' ? nativeDispatch(event.input, update) : update;
      if (input === null) {
        traced(steps, 'refuse', 'rewrite');
        throw new Error('aidrian cannot apply this subagent rewrite without losing fields or changing the dispatch identity.');
      }
      event.input = input;
    }
    try {
      await steps.apply?.(event, outcome.verdict, outcome.call);
    } catch {
      // A context that cannot be kept leaves the call as it would be without it.
    }
  };
}

// OpenCode 2.6.4's closed subagent schema (scripts/opencode-agent-input-proof.mjs).
// Only the matching alias added by agentInput is redundant. A replacement must
// keep the target and any follow-up session, and cannot drop an explicit model.
const dispatchFields = new Set(['agent', 'description', 'prompt', 'model', 'sessionID']);
function validDispatch(input) {
  return input !== null && typeof input === 'object' && !Array.isArray(input) &&
    ['agent', 'description', 'prompt'].every(key => Object.hasOwn(input, key)) &&
    Object.entries(input).every(([key, value]) => dispatchFields.has(key) && typeof value === 'string' && value.trim() !== '');
}

function nativeDispatch(original, update) {
  const { subagent_type, ...native } = update;
  if (!validDispatch(original) || !validDispatch(native) ||
      (subagent_type !== undefined && subagent_type !== original.agent) ||
      native.agent !== original.agent || native.sessionID !== original.sessionID ||
      (original.model !== undefined && native.model === undefined)) return null;
  return native;
}

// Appends `texts`, the hook contexts of one completed call, each a text part, to the end of `event.result.content`,
// the part of OpenCode 2.4.1's `Tool.Result` { output?, content?, metadata? } the model reads, and leaves `output` and
// `metadata` as they were. The result is replaced, never changed in place, so a route's payload, built from the
// result as it was, never holds a context. OpenCode reads a content that is text, or an empty list, from `output`
// (`normalizeContent` in its tool runtime), so the content is first written out as OpenCode would read it, and the
// output the model would have read stays first. A text that is no string or is empty adds nothing.
export function appendContext(event, texts) {
  const parts = texts.filter((text) => typeof text === 'string' && text !== '').map((text) => ({ type: 'text', text }));
  const result = event?.result;
  if (parts.length === 0 || typeof result !== 'object' || result === null || Array.isArray(result)) return;
  event.result = { ...result, content: [...contentOf(result), ...parts] };
}

// The content parts OpenCode 2.4.1 gives the model for a result: a text content as one text part, a list that is not
// empty as it is, and anything else as one text part of the output, as text or JSON (`normalizeContent`, `stringify`).
function contentOf({ content, output }) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (Array.isArray(content) && content.length > 0) return [...content];
  return [{ type: 'text', text: textOf(output) }];
}

function textOf(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// The outcome of one event's steps, or null when nothing ran or a step failed: { verdict, call, blocked } with
// `blocked` whether one hook's own answer refused, or on a blocking hook { refusal } for a fail-closed refusal.
async function answer(steps, event, blocking) {
  try {
    const selected = await steps.select(event);
    if (blocking && selected?.refusal) return { refusal: selected.refusal };
    const routes = Array.isArray(selected?.routes) ? selected.routes : [];
    if (routes.length === 0) return null;
    const call = await steps.call(event, selected);
    if (!call || call.skip) return null;
    // The refusal below reads no `call.agent`: a root session carries none, and a gate that skipped it would leave the
    // one caller that merges unguarded.
    const { verdict, blocked, failed } = await answered(routes, (route) => steps.run(route, call));
    // A call can match several guards. Where one of them denied it, that denial names the policy and what to do about
    // it, so it is what the caller is told; the startup refusal stands in only where nothing denied. Both fail closed.
    if (blocking && failed && !verdict.block) return { refusal: { status: 'spawn', reason: SPAWN_REFUSAL } };
    return { verdict, call, blocked };
  } catch {
    return null;
  }
}

// What `routes` answer together, each run by `runRoute(route)`, in parallel: `verdict` their merged answer, `blocked`
// whether one's own answer refused, and `failed` whether one did not start. A runner that throws or rejects is that
// script not starting, and never drops a peer's answer.
export async function answered(routes, runRoute) {
  const results = await Promise.all(routes.map((route) => Promise.resolve().then(() => runRoute(route)).catch(() => ({ failed: true }))));
  const verdicts = results.map((result, at) => readHookResult({ ...result, event: routes[at].event }));
  return { verdict: combineHookResults(verdicts), blocked: verdicts.some((one) => one.block), failed: results.some((result) => result?.failed === true) };
}

// The refusal of a merged verdict, { status, reason }, or null: `hook` when a hook refused, `rewrite` when only two
// rewrites that differ did.
function refusalOf({ verdict, blocked }) {
  if (!verdict.block) return null;
  return { status: blocked ? 'hook' : 'rewrite', reason: verdict.reason };
}

function traced(steps, step, status) {
  try {
    steps.trace?.(step, { status });
  } catch {
    // A trace that cannot be written changes nothing.
  }
}
