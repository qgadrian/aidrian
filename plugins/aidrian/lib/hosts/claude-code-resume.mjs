// The resume-cost rule of Claude Code's SendMessage (docs/hooks.md#resume-cost). A message to a subagent that handed back
// resumes it with its whole history; once its prompt cache has expired, that whole context is written to the cache again,
// and every later request carries it. The rule refuses such a send once, and names a fresh dispatch of the same type as the
// cheaper way; the same send to the same agent within RETRY_WINDOW_MS of the refusal goes through, so a coordinator that
// needs the history keeps it. The agent gate hook asks it before every tool call (capabilities.resumeCost).
//
// The target is read from the session's own subagent transcripts, `<transcript folder>/<session id>/subagents/`: SendMessage's
// `to` is an agent id, the transcript `agent-<id>.jsonl`, or a name, the one `agent-a<name>-<hex>` whose `.meta.json`
// gives that `name`. Anything else, such as `main`, another session's agent, a `name [ref]`, or a name more than one agent
// of the session was given, passes, as does a target still running, idle within the cache's life, below the size, or a
// transcript the rule cannot read, or one with a line that is not a whole row.

import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { isObject, readOwnText, readSmallJson, tailObjects, writeOwnText } from '../fs.mjs';

// Measured over every recorded plugin subagent run in Claude Code transcripts on one machine (2026-12): 34% of all cache
// writes (721M of 2,123M tokens) were rewrites after a gap of more than 5 minutes, 411M of them right after a hand-back;
// a resume after such a gap rewrote a median 215K tokens, where a fresh agent's first request is a median 45K.
// The prompt cache's life: past it, the next request writes the whole context again.
export const CACHE_LIFE_MS = 5 * 60 * 1000;
// The context of the last request, input plus cache read plus cache write, from which a resume costs more than a fresh agent.
export const LARGE_CONTEXT = 100_000;
// How long after a refusal the same send to the same agent goes through.
export const RETRY_WINDOW_MS = 10 * 60 * 1000;
// The end of a transcript read for its last request: in 200 large transcripts, the last 256 KiB always held one.
export const TAIL_BYTES = 512 * 1024;
// The most refusals of one agent's resume a session marks: past them, every send passes.
const MAX_MARKS = 1000;

const ID = /^[\w-]+$/u;
const META = '.meta.json';

// The refusal of the SendMessage call in `input`, as { reason, match }, or null when it passes. `now` is the clock, in
// milliseconds; `dir` the folder of the refusal marks, the hooks' counts folder (lib/project.mjs hookCountsFolder). A
// refusal is returned only once this call created its mark (claimMark), so a send the rule cannot remember is never
// refused twice, and of two sends at once, one is refused at most; without `dir`, nothing is refused. Never throws.
export function resumeRefusal(input, { now = Date.now(), dir } = {}) {
  try {
    if (typeof dir !== 'string' || input?.tool_name !== 'SendMessage' || !isObject(input.tool_input) || typeof input.tool_input.message !== 'string') return null;
    const folder = subagentsFolder(input);
    const target = folder ? targetOf(folder, input.tool_input.to) : null;
    const last = target ? lastRequest(tailObjects(target.file, TAIL_BYTES, { wholeEnd: true }) ?? []) : null;
    if (!last || last.running || !Number.isFinite(last.at)) return null;
    const idle = now - last.at;
    if (idle <= CACHE_LIFE_MS || last.context < LARGE_CONTEXT) return null;
    const mark = nextMark(path.join(dir, `aidrian-resume-refused-${input.session_id}-${target.id}`), now);
    if (mark === null || !claimMark(mark, now)) return null;
    return { reason: refusalText(target, idle, last.context), match: `resume of idle agent ${target.id}` };
  } catch {
    return null;
  }
}

// The mark a refusal at `now` of the agent `base` names would claim, or null when the send passes. Each refusal has a
// mark of its own, `<base>-<n>`, created once and never rewritten: the first is `-0`, and a refusal past the retry window
// of mark n claims n + 1. So two sends that read the same marks claim the same name, and only one creates it. A mark
// with no time is another send's claim not yet written, or one it never finished, and a mark later than `now` is one a
// send that read the clock after this one claimed: either way, the send passes.
export function nextMark(base, now) {
  for (let n = 0; n < MAX_MARKS; n += 1) {
    const mark = `${base}-${n}`;
    const text = readOwnText(mark, 32);
    if (text === null) return mark;
    const refused = Number.parseInt(text, 10);
    if (!Number.isInteger(refused)) return null;
    if (now - refused <= RETRY_WINDOW_MS) return null;
  }
  return null;
}

// Claims `mark` for a refusal at `now`: whether this call created it (O_EXCL), so of two claims of one mark, one wins.
export const claimMark = (mark, now) => writeOwnText(mark, `${now}\n`, { exclusive: true });

// The folder of the session's subagent transcripts, beside its own transcript, or null.
function subagentsFolder({ transcript_path: main, session_id: session }) {
  if (typeof main !== 'string' || !path.isAbsolute(main) || typeof session !== 'string' || !ID.test(session)) return null;
  return path.join(path.dirname(main), session, 'subagents');
}

// The subagent `to` names in `folder`, as { id, file, type }, or null: by its agent id first, then by its name, when one
// agent's meta alone gives it, read before its transcript. A name given again, as to a replacement, passes, even before
// the replacement's transcript exists: an older agent's transcript may change after the newer one starts, so its change
// time does not tell which agent a send means, and a file's birth time is not kept on every disk.
function targetOf(folder, to) {
  if (typeof to !== 'string' || !ID.test(to)) return null;
  const byId = agentAt(folder, to);
  if (byId) return byId;
  let names;
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  const prefix = `agent-a${to}-`;
  // Only a file whose name holds an agent id counts, so a copy such as a `.bak` meta never makes a name look given twice.
  const idOf = (name) => name.slice('agent-'.length, -META.length);
  const named = names.filter((name) => name.startsWith(prefix) && name.endsWith(META) && ID.test(idOf(name))
    && readSmallJson(path.join(folder, name))?.name === to);
  return named.length === 1 ? agentAt(folder, idOf(named[0])) : null;
}

// The agent `id` of `folder` when its transcript is a file.
function agentAt(folder, id) {
  if (!ID.test(id)) return null;
  const file = path.join(folder, `agent-${id}.jsonl`);
  const meta = readSmallJson(path.join(folder, `agent-${id}${META}`)) ?? {};
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return null;
    const type = [meta.customAgentType, meta.agentType].find((each) => typeof each === 'string' && each !== '') ?? null;
    return { id, file, type };
  } catch {
    return null;
  }
}

// The transcript's last request, from its `entries` in order: { at, context, running }, or null. `running` is whether the
// agent is still at work: its last entry is a tool call with no result yet, or a message or result it has not answered.
// A hand-back ends on a reply with no tool call, or on the result of the tool that ends its turn.
function lastRequest(entries) {
  let running = null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const { type, message, timestamp, toolEndsTurn } = entries[index];
    if (type === 'user' && running === null) running = toolEndsTurn !== true;
    if (type !== 'assistant') continue;
    if (running === null) running = Array.isArray(message?.content) && message.content.some((block) => block?.type === 'tool_use');
    const usage = message?.usage;
    if (!isObject(usage)) continue;
    const context = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
      .reduce((sum, key) => sum + (Number.isFinite(usage[key]) ? usage[key] : 0), 0);
    return { at: Date.parse(timestamp), context, running };
  }
  return null;
}

function refusalText({ id, type }, idle, context) {
  const size = `${Math.round(context / 1000)}K`;
  const minutes = Math.floor(idle / 60_000);
  const agent = type ? `${type} (agent ${id})` : `Agent ${id}`;
  const fresh = type ? `a fresh ${type}` : 'a fresh agent of its type';
  return `aidrian: resume-cost: ${agent} has been idle ${minutes} minutes with ${size} tokens of context, so its prompt cache has expired. `
    + `Resuming it rewrites about ${size} tokens to the cache, and every later request carries ${size}. `
    + `Cheaper: dispatch ${fresh} with its previous report and the new request as its brief. `
    + `To resume it anyway, send the same message again within ${RETRY_WINDOW_MS / 60_000} minutes.`;
}
