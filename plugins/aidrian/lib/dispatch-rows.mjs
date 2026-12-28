// The rows the hooks write to the dispatch log (dispatch-log.mjs): `dispatch` after an Agent call, `stop` when a subagent
// stops, `side_stop` when an agent the host ran for itself does, `session` when a session ends, and `hook_deny` when one of the plugin's rules blocks a call. The delivery check
// behind a `stop` row, which reads the paths a subagent's last message presents as written, is delivery-check.mjs.
// The stop hook's other check reads which background shells and agents the subagent started are still running (runningChildren).
// docs/dispatch-log.md describes every field.

import { createHash } from 'node:crypto';
import path from 'node:path';

import { CHILD_SEND_BACKS } from './child-send-backs.mjs';
import { checkDelivery, finalReport } from './delivery-check.mjs';
import { stamp, validTokenCount } from './dispatch-log.mjs';
import { fileBytes } from './fs.mjs';
import { detectHost, sessionIdentity, TASK_ID, wakesOnEnd, wakesOnReport } from './hosts/index.mjs';
import { loadKnowledge } from './knowledge.mjs';
import { priceFor } from './model-prices.mjs';
import { sessionActions } from './transcript-actions.mjs';
import {
  aggregateUsage, estimateCostUsd, filesRead, partOf, readText, subagentTranscripts, sumTokens, launchedTaskIds,
} from './transcript.mjs';

const DESCRIPTION_CHARS = 80;
// A hook_deny row's `reason`: the start of what the rule matched.
const REASON_CHARS = 120;

const text = (value, limit = Infinity) => (typeof value === 'string' && value !== '' ? value.slice(0, limit) : null);

// What a row calls a subagent whose call names no agent.
const GENERAL = 'general-purpose';

// The agent a hook payload's call comes from, as a row names it: its `agent_type`; for a subagent's call with none,
// one with an `agent_id`, `general-purpose`, as a `stop` row names it (stopAgent); for the main thread's, the session's
// --agent, else `main`. A subagent's call never takes the session's --agent, which names the main thread alone.
const callerAgent = (input, env) => text(input.agent_type) ?? (text(input.agent_id) ? GENERAL : text(sessionIdentity(env).agent) ?? 'main');

// A brief's mark, its first line when that line is `<!-- aidrian-brief: <mark> -->`, or null: a command that writes a
// brief names it there, so the log can count a brief's dispatches without holding the brief (review/residual-filed.mjs).
// The bound fits the longest one written, 237 characters: `residual-judge `, a 39-character owner, a 100-character
// repository name, a 16-digit number, a 64-character head, and 3 separators.
const BRIEF_MARK = /^<!-- aidrian-brief: ([\w .:/#@-]{1,300}) -->(?:\r?\n|$)/u;
export const briefMark = (prompt) => (typeof prompt === 'string' ? BRIEF_MARK.exec(prompt)?.[1] ?? null : null);
// The line that carries `mark`, for a brief's writer. It throws on a mark briefMark would not read back, since the log
// could then prove no dispatch of that brief.
export function briefLine(mark) {
  const line = `<!-- aidrian-brief: ${mark} -->`;
  if (briefMark(line) !== mark) throw new Error(`the dispatch log cannot keep the brief's mark ${JSON.stringify(mark)}, so no brief is written`);
  return line;
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// PostToolUse on the Agent tool. `dispatcher` is the agent that dispatched (callerAgent), and `main_thread` whether the
// session's main thread did, by the payload's missing `agent_id` alone: a subagent may be of the main thread's type.
// `resumed` is whether the call went on with an agent that ran before, by its `resume` or the host's `resumedAgentId`.
// `prompt_sha256` is the hash of the prompt the call dispatched, never the prompt, and `brief_mark` its briefMark.
export function dispatchRow(input, { env = process.env, now = Date.now() } = {}) {
  const toolInput = input.tool_input ?? {};
  const prompt = typeof toolInput.prompt === 'string' ? toolInput.prompt : null;
  const response = typeof input.tool_response === 'object' && input.tool_response !== null ? input.tool_response : {};
  return {
    event: 'dispatch',
    ts: stamp(now),
    session_id: text(input.session_id),
    dispatcher: callerAgent(input, env),
    main_thread: text(input.agent_id) === null,
    agent_id: text(response.agentId),
    resumed: Boolean(toolInput.resume || response.resumedAgentId),
    agent_type: text(toolInput.subagent_type) ?? 'general-purpose',
    name: text(toolInput.name),
    description: text(toolInput.description, DESCRIPTION_CHARS),
    background: response.status === 'async_launched' || toolInput.run_in_background === true,
    status: text(response.status),
    duration_ms: Number.isFinite(response.totalDurationMs) ? response.totalDurationMs : null,
    tool_uses: Number.isFinite(response.totalToolUseCount) ? response.totalToolUseCount : null,
    prompt_sha256: prompt === null ? null : sha256(prompt),
    brief_mark: briefMark(prompt),
  };
}

// The hash of a subagent's final report as the stop row records it (`output_sha256`): its text with CRLF line ends made
// LF and the ends trimmed, so the copy its dispatcher received, written to a file, hashes alike. Full autonomy's residual
// stand-in binds its judge's verdict to it (review/residual-filed.mjs).
export const reportHash = (report) => sha256(String(report).replace(/\r\n/gu, '\n').trim());

// Every file a delivery check found owed: the claimed paths that do not exist, then the brief's handoffs not written.
export const undelivered = (delivery) => [...delivery.missing, ...(delivery.unwritten ?? [])];

// Whether the stop hook sends the subagent back, whether or not telemetry is on. A `missing` path, or an `unwritten`
// handoff its brief asked for, sends it back on the first stop of a turn (`stop_hook_active: false`) alone. A background task it started that still runs (runningChildren)
// sends it back while `made`, the send-backs in a row for that reason so far (child-send-backs.mjs), is under
// CHILD_SEND_BACKS: one send-back is not enough, since a foreground wait the host moves to the background, or a watch the
// agent arms instead, is one more task at the next stop. `made` defaults to one send-back per turn. A payload without
// `stop_hook_active` (a host that does not send it) is never sent back.
export const sendsBack = (input, delivery, children = [], made = input.stop_hook_active === false ? 0 : CHILD_SEND_BACKS) =>
  (undelivered(delivery).length > 0 && input.stop_hook_active === false)
  || (children.length > 0 && typeof input.stop_hook_active === 'boolean' && made < CHILD_SEND_BACKS);

// A task status that is no longer in flight. Claude Code lists in-flight tasks only; this guards a host that lists more.
export const ENDED_STATUSES = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled', 'canceled']);

// The background tasks this subagent started that still run as it stops: [{ id, type, description }].
// Claude Code's SubagentStop payload lists `background_tasks` for the whole session, without the agent that started each,
// so a task counts only when the subagent's own call launched or resumed it, as the structured result the host stored for
// that call names it (launchedTaskIds): a Bash call's `backgroundTaskId`, an async Agent launch's `agentId`, or a
// SendMessage's `resumedAgentId`. Reading another agent's task, or text that quotes a launch, is not owning it.
// A subagent that ends its turn goes idle, and a background task's completion does not wake it, so it waits forever.
// A teammate is a peer that messages wake, never a child. A payload without the array (another host, an older Claude
// Code), or a transcript the hook cannot read, finds none unless the host identifies the owner directly.
export function runningChildren(input) {
  const tasks = Array.isArray(input.background_tasks) ? input.background_tasks : [];
  const live = tasks.filter((task) => typeof task?.id === 'string' && TASK_ID.test(task.id) && task.id !== input.agent_id
    && task.type !== 'teammate' && !ENDED_STATUSES.has(task.status));
  if (!live.length) return [];
  const ownsTask = detectHost({ input }).capabilities.taskOwnerCheck?.(input);
  const transcript = !ownsTask && typeof input.agent_transcript_path === 'string' && readText(input.agent_transcript_path);
  const own = transcript ? launchedTaskIds(transcript, ownRequests(input)) : new Set();
  return live
    .filter((task) => ownsTask ? ownsTask(task) === true : own.has(task.id))
    .map((task) => ({ id: task.id, type: text(task.type) ?? 'task', description: text(task.description, DESCRIPTION_CHARS) }));
}

// The `children` (runningChildren) that keep the subagent in its turn: those whose report its host does not deliver once
// it is idle. Claude Code starts an idle subagent again with a background agent's report, so on it such a child is left
// out (capabilities.wakesOnChildReport): sending the agent back to wait for one only cost turns, and an agent with no
// shell, which cannot wait in the foreground, answered it by handing back before the report arrived.
export function blockingChildren(input, children, { env = process.env } = {}) {
  const host = detectHost({ env, input });
  return children.filter((child) => !wakesOnReport(host, child));
}

// The `children` (runningChildren) whose end starts the subagent again once it is idle (hosts wakesOnEnd): while one runs,
// a later stop is sure, so the stop hook lets a handoff file wait for it. A background shell counts on Claude Code, though
// the background check still sends the agent back for one.
export function wakingChildren(input, children, { env = process.env } = {}) {
  const host = detectHost({ env, input });
  return children.filter((child) => wakesOnEnd(host, child));
}

// Which subagent stopped, as its `stop` row names it: { session_id, agent_id, agent_type }.
export function stopAgent(input) {
  return { session_id: text(input.session_id), agent_id: text(input.agent_id), agent_type: text(input.agent_type) ?? GENERAL };
}

// SubagentStop of an agent the host ran for itself (hosts isSideAgentStop): an event of its own, so no reader of `stop`
// rows counts it as a run. `agent_type` is what the host sent, the main session's, or null.
export function sideStopRow(input, { now = Date.now() } = {}) {
  return {
    event: 'side_stop', ts: stamp(now), session_id: text(input.session_id), agent_id: text(input.agent_id), agent_type: text(input.agent_type),
  };
}

// A block by one of the plugin's own hooks (lib/hook-deny.mjs): which rule, on which tool, for which agent, and `match`,
// the rule's own words for what it matched, cut to REASON_CHARS. The agent is named as on a `dispatch` row's dispatcher,
// and `agent_id` names a subagent's run, null for the main thread.
export function denyRow(input, rule, match, { env = process.env, now = Date.now() } = {}) {
  return {
    event: 'hook_deny',
    ts: stamp(now),
    session_id: text(input.session_id),
    rule,
    tool: text(input.tool_name),
    agent_type: callerAgent(input, env),
    agent_id: text(input.agent_id),
    reason: text(match, REASON_CHARS),
  };
}

// Each model's tokens as sumTokens counts them, with `over`: the part sent by requests whose prompt was over its price
// row's `over.prompt` (transcript.mjs addTokens), all zero when none was, and `over_prompt`, that cutoff, or null when the
// row had no tier. A reader prices the split again only at the same cutoff (model-prices.mjs rowCostUsd).
export const tokensByModel = (perModel) => Object.fromEntries(Object.entries(perModel).map(([model, usage]) => [model, {
  ...sumTokens([usage]), over: sumTokens(usage.over ? [usage.over] : []), over_prompt: priceFor(model)?.over?.prompt ?? null,
}]));

// SubagentStop: the subagent's tokens, per model and in total, its cost, API requests and tool calls, the knowledge docs
// it read with their sizes, its delivery check, the count of background tasks it started that still run (`running`, from
// runningChildren), and why the hook sent it back (`sentBackFor`, the causes of dispatch-log.mjs SEND_BACK_CAUSES, which
// the stop hook decides; none by default), over the requests it made itself (ownRequests). `sent_back` is true exactly
// when there is a cause. `docReads: false` (config.json `telemetry.docReads`) records `docs_read: null`.
// `output_sha256` is the hash of its final report (reportHash of delivery-check.mjs finalReport), never the report, and only
// for a stop that ends its work: not sent back, nothing undelivered or pending, no task of its own still running, and a
// report with text; null for any other.
export function stopRow(input, project, {
  now = Date.now(), docReads = true, delivery = checkDelivery(input, project), children = [], sentBackFor = [],
} = {}) {
  const transcript = typeof input.agent_transcript_path === 'string' ? readText(input.agent_transcript_path) : null;
  const own = transcript ? ownRequests(input) : undefined;
  const part = transcript ? partOf(aggregateUsage(transcript), own) : { perModel: {}, requests: 0, tool_requests: 0, tool_calls: 0 };
  const usage = part.perModel;
  const { claims } = delivery;
  const missing = undelivered(delivery);
  const ended = !sentBackFor.length && !missing.length && !delivery.pending?.length && !children.length;
  const report = ended ? finalReport(input, { transcript }) : null;
  return {
    event: 'stop',
    ts: stamp(now),
    ...stopAgent(input),
    ...(!transcript && { usage_missing: true }),
    ...(!transcript && validTokenCount(input.child_token_total) && { child_token_total: input.child_token_total }),
    tokens: sumTokens(usage),
    tokens_by_model: tokensByModel(usage),
    models: Object.keys(usage),
    cost_usd: estimateCostUsd(usage).total,
    requests: part.requests,
    tool_requests: part.tool_requests,
    tool_calls: part.tool_calls,
    docs_read: !docReads ? null : transcript ? knowledgeDocsRead(filesRead(transcript, own), project) : [],
    delivered: missing.length ? 'missing' : delivery.pending?.length ? 'pending' : claims.length ? 'file' : 'chat',
    paths: claims,
    running: children.length,
    handoffs_written: (delivery.written ?? []).length,
    output_sha256: report === null ? null : reportHash(report),
    sent_back: sentBackFor.length > 0,
    sent_back_for: [...sentBackFor],
  };
}

// A forked subagent's transcript starts with a copy of its parent's, and a copied request stays the parent's: its tokens
// and Read calls count on the parent's row, as a session row counts them for its main conversation. Returns `keep` for
// partOf and filesRead: it refuses a request that the main conversation's transcript holds, or the transcript of the
// subagent that spawned this one, which the `.meta.json` beside this one's transcript names as `parentAgentId`.
function ownRequests(input) {
  const agent = input.agent_transcript_path;
  const parents = [input.transcript_path];
  let parent;
  try {
    parent = JSON.parse(readText(agent.replace(/\.jsonl$/u, '.meta.json')) ?? 'null')?.parentAgentId;
  } catch {
    // No readable .meta.json: the main conversation is the only parent.
  }
  if (typeof parent === 'string' && /^[\w-]+$/u.test(parent)) parents.push(path.join(path.dirname(agent), `agent-${parent}.jsonl`));
  const inherited = new Set();
  for (const file of parents) {
    const content = typeof file === 'string' && file !== agent ? readText(file) : null;
    if (content) for (const key of aggregateUsage(content).requests.keys()) inherited.add(key);
  }
  return (key) => !inherited.has(key);
}

// SessionEnd: the whole session's tokens per model (tokensByModel) and estimated cost, main conversation and subagents
// together and each apart,
// the effort of the main conversation, the knowledge docs it read (each subagent's own reads are on its `stop` row), and
// the skills, draft pull requests, and review runs of the main conversation and its subagents (sessionActions).
// `docReads` works as in stopRow.
export function sessionRow(input, project, { env = process.env, now = Date.now(), docReads = true } = {}) {
  const main = typeof input.transcript_path === 'string' ? input.transcript_path : null;
  const subagents = main ? subagentTranscripts(main, input.session_id) : [];
  const mainText = main && readText(main);
  let acc = mainText ? aggregateUsage(mainText) : undefined;
  // A request that a subagent transcript repeats stays the main conversation's.
  const mainKeys = new Set(acc?.requests.keys());
  const effort = acc?.effort ?? null;
  const effortVaried = (acc?.efforts.size ?? 0) > 1;
  const subagentTexts = subagents.map(readText).filter(Boolean);
  for (const content of subagentTexts) acc = aggregateUsage(content, acc);
  const actions = sessionActions([mainText, ...subagentTexts].filter(Boolean));
  const perModel = acc?.perModel ?? {};
  const minutes = acc?.firstTs && acc.lastTs ? Math.round((Date.parse(acc.lastTs) - Date.parse(acc.firstTs)) / 6000) / 10 : null;
  const cost = estimateCostUsd(perModel);
  const side = ({ perModel: usage, requests, tool_requests: toolRequests, tool_calls: toolCalls }) => ({
    tokens: sumTokens(usage), tokens_by_model: tokensByModel(usage), cost_usd: estimateCostUsd(usage, cost.unknownModels).total,
    requests, tool_requests: toolRequests, tool_calls: toolCalls,
  });
  return {
    event: 'session',
    ts: stamp(now),
    session_id: text(input.session_id),
    agent: text(sessionIdentity(env).agent),
    reason: text(input.reason),
    duration_min: minutes,
    effort,
    effort_varied: effortVaried,
    models: Object.keys(perModel),
    tokens_by_model: tokensByModel(perModel),
    cost_usd: cost.total,
    cost_by_model: cost.byModel,
    main: side(partOf(acc, (key) => mainKeys.has(key))),
    subagents: side(partOf(acc, (key) => !mainKeys.has(key))),
    subagent_count: subagents.length,
    docs_read: !docReads ? null : mainText ? knowledgeDocsRead(filesRead(mainText), project) : [],
    ...actions,
  };
}

// The knowledge docs among `files`, as { path, bytes }: the path as the index names it, and the size of the copy that
// was read, or of the project's copy once that one is gone. A project doc matches by its path's end, so a read in a
// worktree counts too, and so does a path a shell command gave relative to a folder it moved to, as `docs/x.md`.
function knowledgeDocsRead(files, project) {
  const docs = loadKnowledge(project).buckets.flatMap((bucket) => bucket.docs.map((doc) => doc.path));
  return docs.flatMap((doc) => {
    const file = files.find((each) => (path.isAbsolute(doc) ? each === doc : each === doc || each.endsWith(`/${doc}`)));
    return file ? [{ path: doc, bytes: fileBytes(file) ?? fileBytes(path.resolve(project.root, doc)) }] : [];
  });
}

export { checkDelivery, claimedPaths, missingPaths } from './delivery-check.mjs';
