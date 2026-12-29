// The announce check behind the Stop hook: a main-session turn that ends by announcing work the AI is about to start,
// such as "Starting now unless the Human says otherwise", or by naming one action it has not dispatched, such as
// "sending it for review next", and then stops. Nothing wakes the session until the Human
// writes again, so the announced work never starts. The hook sends the agent back once, to do it, or to ask the Human
// with the question tool when it needs a decision first. docs/hooks.md#announced-work describes it.
// It reads the turn's last message alone, which every host supplies in the Stop payload, so unlike the review-loop
// check's draft half it is blind on no host (docs/hooks.md#announced-work).
//
// Only the last paragraph can announce work. A next priority also needs a merge report in the message.
// A background task of its own still running does not hold the check: a wake-up that delivers one task's result starts
// no work another sentence named, and the reason's last sentence asks for the turn to end again when that is all the
// message waits on.

import { ENDED_STATUSES } from './dispatch-rows.mjs';
import { lastReply } from './names.mjs';

// The standard name of the tool that asks the Human a question, which the reason names as each host's model calls it.
// A turn whose last call is that tool never ended on it: the call waits for the answer, and the turn goes on after it.
export const QUESTION_TOOL = 'AskUserQuestion';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const alternatives = (names) => [...new Set(names.filter((name) => typeof name === 'string' && name.trim()).map((name) => escape(name.trim())))].join('|');

// The last paragraph of a Markdown message: what follows its last blank line, trimmed.
export const lastParagraph = (message) => message.trim().split(/\n[ \t]*\n/u).at(-1).trim();

// A paragraph that ends on a question to the Human, before any closing emphasis, code, bracket, or quote.
const ENDS_ON_QUESTION = /[?？][\s*_`)\]"'”’]*$/u;

// The future tense of the actor: "will", "shall", "'ll", "is going to".
const WILL = `(?:\\s+will|\\s+shall|['’]ll|(?:\\s+(?:is|am|are)|['’](?:s|m|re))\\s+going\\s+to)`;

// The verbs that name one action the session itself takes — a dispatch, a push, a report — rather than starting work in
// general, and the gerund of each. A message that names one of these and ends the turn is the shape of lesson dab49cc2:
// "sending it for review next", "HAL9K will report when the shards land". "continue" stays out of the list: it keeps the
// qualifier announcePatterns gives it, because "will continue to use this format" announces no action at all.
export const ACTIONS = 'send|dispatch|hand|report|push|open|file|post|publish|launch|run|write|draft|review|mark|merge';
const GERUNDS = 'sending|dispatching|handing|reporting|pushing|opening|filing|posting|publishing|launching|running|writing|drafting|reviewing|marking|merging';

// The phrases that name one such action, which, like "continue", can defer themselves (announceReason).
function actionPatterns(actor) {
  return [
    // "HAL9K will send it for review", "I'll report when the shards land", "we're going to dispatch the reviewer".
    new RegExp(`(?<![\\p{L}\\p{N}_])(?:${actor})${WILL}\\s+(?:then\\s+|also\\s+|now\\s+)?(?:${ACTIONS})(?![\\p{L}\\p{N}_])`, 'iu'),
    // "Sending it for review next." — a sentence that names the action with no actor at all, and ends on "next".
    new RegExp(`(?:^|[.!?;]\\s+|\\n)\\s*(?:\\*\\*|[*_\`])?(?:${GERUNDS})(?![\\p{L}\\p{N}_])[^.!?;\\n]*\\bnext\\b[\\s*_\`)\\]"'”’]*(?:[.!]|$)`, 'iu'),
    // "Next: sending it for review", "Next up: pushing the branch".
    new RegExp(`\\bnext(?:\\s+(?:up|step))?\\s*[,:]\\s*(?:${GERUNDS})(?![\\p{L}\\p{N}_])`, 'iu'),
  ];
}

// The phrases that announce imminent work, for the AI named `ai`. `actor` is the AI by name, "I", or "we".
function announcePatterns(actor) {
  return [
    // "unless the Human says otherwise", "unless told otherwise", "unless the Human objects".
    /\bunless\s+(?:told|instructed)\s+otherwise\b/iu,
    /\bunless\s+(?:[\p{L}\p{N}'’-]+\s+){1,3}?(?:says?|tells?|wants?)\s+(?:\S+\s+)?otherwise\b/iu,
    /\bunless\s+(?:[\p{L}\p{N}'’-]+\s+){1,3}?objects?\b/iu,
    // "Starting now", "Proceeding now", "Starting on it now".
    /\b(?:starting|beginning|proceeding|continuing)\s+(?:(?:on|with)\s+(?:it|that|this)\s+)?now\b/iu,
    // "We will now", "I'll now".
    new RegExp(`(?<![\\p{L}\\p{N}_])(?:${actor})${WILL}\\s+now\\b`, 'iu'),
    // "I'll start", "we will proceed", "we're going to begin".
    new RegExp(`(?<![\\p{L}\\p{N}_])(?:${actor})${WILL}\\s+(?:start|begin|proceed|continue\\s+(?:with|working|implementing|fixing)|get\\s+started|kick\\s+off|go\\s+ahead)\\b`, 'iu'),
    // "Next, <name> writes the plan", "Next up: we will".
    new RegExp(`\\bnext(?:\\s+(?:up|step))?\\s*[,:]?\\s+(?:${actor})(?:${WILL}|\\s+(?:writes|starts|begins|runs|opens|drafts|implements|builds|dispatches|creates|launches|pushes))\\b`, 'iu'),
  ];
}

// What the Human still has to do before the work starts: "once the Human approves", "waits for the Human".
const waitsOn = (human) => new RegExp(`\\b(?:once|after|when|if|until|wait(?:s|ing)?\\s+(?:for|on)|awaiting)\\s+(?:${human})(?![\\p{L}\\p{N}_])`, 'iu');

// The start of announceReason's reason, by which the Stop hook knows its send-back in the transcript (hook-stop.mjs).
export const ANNOUNCE_LEAD = 'The last message announces work and ends the turn without doing it';

// Why the agent is sent back, or null. `message` is the final assistant message; `ai` and `human` the names config.json
// `names` gives (docs/config.md#names); `questionTool` what the host's model calls the question tool
// (lib/hosts/ nativeToolName), for the reason to name.
// A background task of the session's own is no reason to stay silent. The turn where several of their results land at
// once is the one where a dispatch named in the same message slides past, so it is the turn this check exists for, and
// the reason's own last sentence tells a session whose announced work waits on something that wakes it to end the turn
// again. A send-back costs that one sentence, once a turn (scripts/hook-stop.mjs sentBack).
export function announceReason({ message, ai = null, human = 'the Human', questionTool = QUESTION_TOOL }) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const paragraph = lastParagraph(message);
  if (ENDS_ON_QUESTION.test(paragraph)) return null;
  if (waitsOn(alternatives([human, 'the Human', 'the user', 'you'])).test(paragraph)) return null;
  const actor = alternatives([ai, 'I', 'we']);
  // A merge can finish one part of a larger assignment. A roadmap alone grants no permission.
  const priority = /^(?:\*\*)?next (?:priority|step):(?:\*\*)?\s+[a-z]+ing\b/iu.test(paragraph) && /\bmerged\b/iu.test(message);
  // The earliest phrase is the one quoted back.
  const found = (patterns) => patterns.map((pattern) => pattern.exec(paragraph)).filter(Boolean);
  const named = found(actionPatterns(actor));
  const [match] = [...found(announcePatterns(actor)), ...named].sort((a, b) => a.index - b.index);
  if (!match && !priority) return null;
  if (priority || /\bcontinue\b/iu.test(paragraph) || named.includes(match)) {
    // Only the first announced action can defer itself. Dates in a later sentence do not defer it.
    const [action] = paragraph.slice(priority ? 0 : match.index).split(/[.!?;]|\b(?:and|but|then)\b/iu, 1);
    if (/\b(?:deferred|responsibility|assigned to|on hold|next session)\b|\b(?:later|tomorrow)\b(?!['’]s)/iu.test(action)) return null;
    const first = message.trim().split(/\n[ \t]*\n/u, 1)[0].replace(/[*_]/gu, '');
    if (/^(?:the assignment|all requested work) (?:is )?(?:complete|done|paused|cancelled|canceled)[.!]?$/iu.test(first)) return null;
  }
  // The phrase may span lines, and may start at the end of the sentence before it; quoted on one line, trimmed of that
  // punctuation and of any emphasis, so no line of the reason starts with message text.
  const phrase = priority ? 'next action after a merge' : match[0].replace(/\s+/gu, ' ').replace(/^[.!?;\s*_`]+/u, '').trim();
  return `${ANNOUNCE_LEAD} ("${phrase}"). ` +
    `Nothing wakes this session until ${human} writes again, so the announced work would not start. ` +
    `Check the original request and later instructions. Continue only unfinished work already authorized by ${human}. ` +
    'A merge grants no new permission. If the assignment is complete, paused, cancelled or blocked, end the turn. ' +
    'Otherwise, if the next action is authorized and possible: Do it now. ' +
    `If it needs a decision from ${human} first, ask with the question tool (${questionTool}) instead of announcing a default. ` +
    'If the message only reports work already done, or work that waits on something that wakes this session, ' +
    'such as a background task, end the turn again.';
}

// announceReason for a Stop payload and its transcript text (or null): the message is the payload's
// `last_assistant_message`, else the transcript's last reply. `transcript` is null on a host whose transcripts
// lib/transcript.mjs cannot read, such as Codex: the payload's message alone then counts.
export function announcedWork(input, transcript, { ai = null, human = 'the Human', questionTool = QUESTION_TOOL } = {}) {
  const message = typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim()
    ? input.last_assistant_message
    : typeof transcript === 'string' ? lastReply(transcript) : '';
  return announceReason({ message, ai, human, questionTool });
}

// Whether a Stop payload lists a background task that still runs: its end wakes the main session, and the notification
// it sends is not the Human's prompt. The merge hand-back check holds on it (stop-handback.mjs); the announce and
// review-loop checks do not, because that is the turn each of them exists to catch.
export const backgroundRunning = (input) => Array.isArray(input.background_tasks)
  && input.background_tasks.some((task) => typeof task?.id === 'string' && !ENDED_STATUSES.has(task.status));
