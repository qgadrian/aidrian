// Reads Claude Code transcripts (JSON Lines) for the dispatch log: token use per model, an estimated cost, the effort
// and tool calls of each request, subagent transcripts, files and tasks. firstPrompt, lastHandback and readText also
// return session text for their callers; action and gate readers live in their own modules.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { costUsd, priceFor, promptTokens } from './model-prices.mjs';
import { isPrompt } from './transcript-prompts.mjs';
import { textLines } from './transcript-lines.mjs';
import { walkCommands } from './shell-lex.mjs';

import { READ_TOOL, SHELL_TOOL, typedSkills } from './transcript-actions.mjs';

const baseName = (skill) => skill.split(':').at(-1);
const resultText = (content) => typeof content === 'string' ? content : Array.isArray(content) ? content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n') : '';

const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'];
const emptyUsage = () => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });

// The entry of `key` in the plain object `record`, made by `make` when missing, as an own data property: a key from a
// transcript, such as a model named __proto__, then names its own entry and never reaches Object.prototype.
function ownEntry(record, key, make) {
  if (!Object.hasOwn(record, key)) Object.defineProperty(record, key, { value: make(), enumerable: true, writable: true, configurable: true });
  return record[key];
}

// Adds one request's tokens to its model's usage. A request whose prompt is over its price row's `over.prompt` is also
// added to the usage's `over`, the part billed at the higher price (lib/model-prices.mjs costUsd); sumTokens reads the whole.
function addTokens(perModel, model, tokens) {
  const m = ownEntry(perModel, model, emptyUsage);
  const tier = priceFor(model)?.over;
  const parts = tier && promptTokens(tokens) > tier.prompt ? [m, (m.over ??= emptyUsage())] : [m];
  for (const part of parts) {
    part.calls += 1;
    for (const key of TOKEN_KEYS) part[key] += tokens[key];
  }
}

// Folds one API request's usage, and any advisor sub-inference in `usage.iterations`, into a per-model map.
function addRequest(perModel, model, usage) {
  const created = usage.cache_creation;
  const split = created && (created.ephemeral_5m_input_tokens || created.ephemeral_1h_input_tokens);
  addTokens(perModel, model, {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite5m: (split ? created.ephemeral_5m_input_tokens : usage.cache_creation_input_tokens) ?? 0,
    cacheWrite1h: (split ? created.ephemeral_1h_input_tokens : 0) ?? 0,
  });
  for (const step of Array.isArray(usage.iterations) ? usage.iterations : []) {
    if (step?.type !== 'advisor_message' || !step.model) continue;
    addTokens(perModel, step.model, {
      input: step.input_tokens ?? 0,
      output: step.output_tokens ?? 0,
      cacheRead: step.cache_read_input_tokens ?? 0,
      cacheWrite5m: step.cache_creation_input_tokens ?? 0,
      cacheWrite1h: 0,
    });
  }
}

// The key a request's lines share: its message id, else its request id. A line with neither is a request of its own.
const requestKey = (entry) => [entry.message?.id, entry.requestId].find((each) => typeof each === 'string' && each !== '') ?? Symbol('unkeyed');

// Usage per model over transcript text, counted once per API request: Claude Code writes one line per content block,
// each repeating its request's usage, so a per-line sum bills a request several times. Lines group by `message.id`
// (else `requestId`), and the request's last line wins. Pass the previous result as `acc` to fold in more transcripts;
// a request found in two of them still counts once.
// Returns { perModel, firstTs, lastTs, requests, tools, effort, efforts }: `tools` maps a request to the ids of its
// tool calls; `effort` is the level the host stamped on the last request, null when it stamped none, and `efforts`
// every level seen.
// Streaming usage folds pass summarize=false: no per-model total is needed until their final calculation.
export function aggregateUsage(text, acc = { firstTs: null, lastTs: null, requests: new Map(), tools: new Map(), effort: null, efforts: new Set() }, summarize = true) {
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    if (!entry) continue;
    if (typeof entry.timestamp === 'string') {
      if (!acc.firstTs || entry.timestamp < acc.firstTs) acc.firstTs = entry.timestamp;
      if (!acc.lastTs || entry.timestamp > acc.lastTs) acc.lastTs = entry.timestamp;
    }
    const { usage, model, content } = entry.message ?? {};
    if (!usage || !model || model === '<synthetic>') continue;
    const key = requestKey(entry);
    acc.requests.set(key, { model, usage });
    acc.effort = typeof entry.effort === 'string' && entry.effort !== '' ? entry.effort : null;
    if (acc.effort) acc.efforts.add(acc.effort);
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type !== 'tool_use') continue;
      if (!acc.tools.has(key)) acc.tools.set(key, new Set());
      acc.tools.get(key).add(block.id ?? Symbol('tool'));
    }
  }
  return summarize ? { ...acc, perModel: partOf(acc).perModel } : acc;
}

// The usage per model and the request and tool-call counts of the requests in `acc` that `keep` takes by key:
// { perModel, requests, tool_requests, tool_calls }. `tool_requests` counts the requests that made a tool call.
export function partOf(acc, keep = () => true) {
  const out = { perModel: {}, requests: 0, tool_requests: 0, tool_calls: 0 };
  for (const [key, { model, usage }] of acc?.requests ?? []) {
    if (!keep(key)) continue;
    addRequest(out.perModel, model, usage);
    out.requests += 1;
    const calls = acc.tools.get(key)?.size ?? 0;
    out.tool_requests += calls ? 1 : 0;
    out.tool_calls += calls;
  }
  return out;
}

// Estimated USD in total and per model, at the host adapters' prices (lib/model-prices.mjs). A model no table prices is
// listed in `unknownModels` and costs nothing here. `aidrian report health` names a model only a fallback row prices.
export function estimateCostUsd(perModel, excluded = []) {
  let total = 0;
  const unknownModels = [];
  const byModel = {};
  for (const [model, usage] of Object.entries(perModel)) {
    const price = excluded.includes(model) ? null : priceFor(model);
    const cost = price ? costUsd(usage, price) : null;
    if (cost === null) {
      unknownModels.push(model);
      continue;
    }
    ownEntry(byModel, model, () => Math.round(cost * 10000) / 10000);
    total += cost;
  }
  return { total: Math.round(total * 10000) / 10000, unknownModels, byModel };
}

// One token total over every model: { input, output, cache_read, cache_write, cache_write_5m, cache_write_1h }.
// `cache_write` is the sum of the two cache writes, which cost 1.25x and 2x the input price.
export function sumTokens(perModel) {
  const total = { input: 0, output: 0, cache_read: 0, cache_write: 0, cache_write_5m: 0, cache_write_1h: 0 };
  for (const u of Object.values(perModel)) {
    total.input += u.input;
    total.output += u.output;
    total.cache_read += u.cacheRead;
    total.cache_write += u.cacheWrite5m + u.cacheWrite1h;
    total.cache_write_5m += u.cacheWrite5m;
    total.cache_write_1h += u.cacheWrite1h;
  }
  return total;
}

// The subagent transcripts of a session: `<transcript folder>/<session id>/subagents/*.jsonl`.
export function subagentTranscripts(transcriptPath, sessionId) {
  if (typeof sessionId !== 'string' || !/^[\w-]+$/u.test(sessionId)) return [];
  const dir = path.join(path.dirname(transcriptPath), sessionId, 'subagents');
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.jsonl')).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

// Every file the transcript's Read tool calls name, and every Markdown file a Bash call prints with a program that reads
// files (shellReads), in order, once each. `keep` takes a request by key, as in partOf; the calls of a request it refuses
// are left out. Agents read docs with `cat` or `sed -n` as often as with Read, so the dispatch log's `docs_read` counts both.
export function filesRead(text, keep = () => true) {
  const read = new Set();
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    const content = entry?.message?.content;
    if (!Array.isArray(content) || !keep(requestKey(entry))) continue;
    for (const block of content) {
      if (block?.type !== 'tool_use') continue;
      if (block.name === READ_TOOL && typeof block.input?.file_path === 'string') read.add(block.input.file_path);
      if (block.name === SHELL_TOOL && typeof block.input?.command === 'string') for (const file of shellReads(block.input.command)) read.add(file);
    }
  }
  return [...read];
}

// Claude Code's shell tool, whose commands the readers here walk.

// The programs whose operands are files they print, whole or in part.
const FILE_READERS = new Set(['cat', 'head', 'tail', 'sed', 'awk', 'less', 'more', 'bat', 'nl']);

// The `.md` operands of the reading programs a shell command runs (shell-lex walkCommands): resolved against the folder a
// leading `cd` moved to when it is known, else as written, such as `docs/x.md` or `$W/docs/x.md`, whose end still names
// the doc. A simple brace list, as in `docs/{a,b}.md`, names each file.
export function shellReads(command) {
  let commands;
  try {
    commands = walkCommands(command, null);
  } catch {
    return [];
  }
  return commands.flatMap(({ invocation, folder }) => {
    if (!FILE_READERS.has(path.basename(invocation.program ?? ''))) return [];
    const words = invocation.args.map((token) => token.text).filter((word) => !word.startsWith('-'));
    return words.flatMap(braceList).filter((word) => word.endsWith('.md')).map((word) => {
      const plain = path.normalize(word);
      return folder && !path.isAbsolute(plain) && !plain.startsWith('$') ? path.resolve(folder, plain) : plain;
    });
  });
}

// The words a brace list such as `docs/{a,b}.md` expands to; any other word as it is.
function braceList(word) {
  const match = /^(?<head>[^{}]*)\{(?<items>[^{}]*,[^{}]*)\}(?<tail>[^{}]*)$/u.exec(word);
  return match ? match.groups.items.split(',').map((item) => `${match.groups.head}${item}${match.groups.tail}`) : [word];
}

// Every `file_path` the transcript's Read, Write, Edit, MultiEdit, and NotebookEdit calls name, once each: the files the
// agent touched with its file tools, which the delivery check reads a claimed path's root from (delivery-check.mjs).
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export function filesTouched(text) {
  const files = new Set();
  for (const line of text.split('\n')) {
    const content = parseLine(line)?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const file = block?.type === 'tool_use' && FILE_TOOLS.has(block.name) ? block.input?.file_path ?? block.input?.notebook_path : null;
      if (typeof file === 'string') files.add(file);
    }
  }
  return [...files];
}

// The ids of the background tasks the transcript's own tool calls launched or resumed, read from the structured result
// Claude Code stores beside each tool result (the entry's `toolUseResult`), never from a result's text: a command's output
// or an agent's report that quotes a launch line launches nothing.
// - Bash: `backgroundTaskId`, set for a call started in the background and for one the host moved there at its timeout.
//   A call whose input asked for the background and whose entry has no structured result takes the id from the result's
//   leading `Command running in background with ID: <id>`: such a call's result is the host's, as its output goes to a file.
// - Agent: `agentId` of an `async_launched` result. A completed foreground agent is not running; a teammate is a peer.
// - SendMessage: `resumedAgentId`, an agent it resumed.
// `keep` takes a request by key, as in filesRead; a call it refuses, such as one a forked subagent inherited, launched
// nothing of its own. Any other call that names an id, such as reading a task's output file or stopping it, launched
// nothing. The stop hook reads it (dispatch-rows.mjs).
const LAUNCH_ID = /^[\w-]+$/u;
const BACKGROUND_LINE = /^Command running in background with ID: ([\w-]+)/u;
const idOf = (value) => (typeof value === 'string' && LAUNCH_ID.test(value) ? value : null);
const LAUNCHED = {
  Bash: (input, result, content) => idOf(result?.backgroundTaskId)
    ?? (input?.run_in_background === true && (result === undefined || result === null) ? idOf(BACKGROUND_LINE.exec(resultText(content))?.[1]) : null),
  Agent: (input, result) => (result?.status === 'async_launched' ? idOf(result.agentId) : null),
  SendMessage: (input, result) => idOf(result?.resumedAgentId),
};
LAUNCHED.Task = LAUNCHED.Agent;

export function launchedTaskIds(text, keep = () => true) {
  const calls = new Map();
  const ids = new Set();
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && Object.hasOwn(LAUNCHED, block.name) && keep(requestKey(entry))) {
        calls.set(block.id, { read: LAUNCHED[block.name], input: block.input });
      } else if (block?.type === 'tool_result' && calls.has(block.tool_use_id)) {
        const { read, input } = calls.get(block.tool_use_id);
        const result = typeof entry.toolUseResult === 'object' && !Array.isArray(entry.toolUseResult) ? entry.toolUseResult : undefined;
        const id = read(input, result, block.content);
        if (id) ids.add(id);
      }
    }
  }
  return ids;
}

// The text of the transcript's first user message: a subagent's brief, the prompt its dispatcher wrote. A string, or the
// text blocks of a content array joined by new lines; null when the first user message has neither.
// SHORTCUT: a forked subagent's transcript starts with its parent's messages, so its first user message is the parent's;
// a check that reads the brief then finds nothing of this agent's, which lets the stop end. Reading the fork's own
// prompt would need the `.meta.json` beside the transcript to name where it starts.
export function firstPrompt(text) {
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    if (entry?.type !== 'user') continue;
    const content = entry.message?.content;
    if (typeof content === 'string') return content;
    const texts = Array.isArray(content) ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string') : [];
    return texts.length ? texts.map((block) => block.text).join('\n') : null;
  }
  return null;
}

// What a session resumed from a handoff brief read before it started working: { tokens, at }, `tokens` the context of the
// model call that made the first call of one of `workTools`, the host's file edits and dispatches, that did not fail,
// less the context of its first model call, and `at` the time of that call's result, null when the entry has none.
// Null when no such call succeeded yet, or when no resume came before it: a session-continue skill run, a Skill call
// that did not fail or a typed command, or a `Handoff continuation:` block before the first model call, in the first
// prompt, the message the background route starts a session with, or in the context a SessionStart hook added, which
// a clear's delivery writes (lib/handoff-continue.mjs backgroundPrompt, continuationContext). A call counts by its result, matched by id, so one a
// hook or the permissions refused is not where work began. It reads up to that result and no further, so a long
// transcript costs no more than its start. lib/resume-tokens.mjs records it.
const RESUME_SKILL = 'session-continue';
export const CONTINUATION_LEAD = 'Handoff continuation:';
const usageContext = (usage) => (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
const leadsContinuation = (text) => typeof text === 'string' && text.split('\n').some((line) => line.startsWith(CONTINUATION_LEAD));
// The context a SessionStart hook added, as Claude Code writes it, or null.
const startContext = (entry) => (entry?.type === 'attachment' && entry.attachment?.type === 'hook_additional_context'
  && entry.attachment.hookEvent === 'SessionStart' ? [entry.attachment.content].flat() : null);
// A prompt's own text, '' for a prompt with none, such as an image alone, or null for an entry that is no prompt: a tool
// result, or the host's own entry (isMeta).
function promptText(entry) {
  const content = entry?.message?.content;
  if (entry?.type !== 'user' || entry.isMeta === true || !isPrompt(content)) return null;
  if (typeof content === 'string') return content;
  return content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
}
const isResumeSkill = (block) => block.name === 'Skill' && typeof block.input?.skill === 'string' && baseName(block.input.skill.replace(/^\//u, '')) === RESUME_SKILL;
export function resumeRead(text, workTools) {
  const fold = newResumeFold(workTools);
  for (const { line } of textLines(text)) {
    fold.add(line);
    if (fold.done) break;
  }
  return fold.result;
}

// The same transitions for uncached full-session streaming. A settled first work call ends the read, even without a resume.
export function newResumeFold(workTools) {
  let first = null;
  let resumed = false;
  // The pending calls by id: a resume Skill call as true, a work call as the context it read, or null when no resume
  // came before it.
  const pending = new Map();
  let prompted = false;
  const fold = { done: false, result: null, add };
  function add(line) {
    if (fold.done) return;
    const entry = parseLine(line);
    const prompt = promptText(entry);
    const opening = first === null && ((prompt !== null && !prompted) || startContext(entry) !== null);
    if ((opening && [prompt, ...(startContext(entry) ?? [])].some(leadsContinuation)) || typedSkills(entry).some((skill) => baseName(skill) === RESUME_SKILL)) resumed = true;
    prompted ||= prompt !== null;
    const { usage, model, content } = entry?.message ?? {};
    if (!Array.isArray(content)) return;
    const call = usage && model && model !== '<synthetic>';
    if (call) first ??= usageContext(usage);
    for (const block of content) {
      if (call && block?.type === 'tool_use' && typeof block.id === 'string') {
        if (isResumeSkill(block)) pending.set(block.id, true);
        else if (workTools.includes(block.name)) pending.set(block.id, resumed ? Math.max(usageContext(usage) - first, 0) : null);
      }
      if (block?.type !== 'tool_result' || block.is_error === true || !pending.has(block.tool_use_id)) continue;
      const settled = pending.get(block.tool_use_id);
      if (settled === true) resumed = true;
      else {
        fold.done = true;
        fold.result = settled === null ? null : { tokens: settled, at: Number.isFinite(Date.parse(entry.timestamp)) ? Date.parse(entry.timestamp) : null };
        pending.clear();
        return;
      }
    }
  }
  return fold;
}

// The message of the transcript's last handback call when no assistant text follows it, else null: the report a subagent
// delivered through the host's handback tool, which ends its run, so its last message may hold no text of the report.
// Claude Code names the tool SubagentHandback; a host whose transcript this module does not read has none.
const HANDBACK_TOOL = 'SubagentHandback';
export function lastHandback(text) {
  let message = null;
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    const content = entry?.type === 'assistant' ? entry.message?.content : null;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && block.name === HANDBACK_TOOL && typeof block.input?.message === 'string') message = block.input.message;
      else if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') message = null;
    }
  }
  return message;
}

export function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function parseLine(line) {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
