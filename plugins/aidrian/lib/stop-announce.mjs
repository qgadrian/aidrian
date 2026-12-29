// The announce check behind the Stop hook: a main-session turn that ends by announcing work the AI is about to start,
// such as "Starting now unless the Human says otherwise", or by naming one action it has not dispatched, such as
// "sending it for review next", and then stops. Nothing wakes the session until the Human
// writes again, so the announced work never starts. The hook sends the agent back once, to do it, or to ask the Human
// with the question tool when it needs a decision first. docs/hooks.md#announced-work describes it.
// It reads the turn's last message alone, which every host puts in the Stop payload when its own read of the turn gave
// one, so unlike the review-loop check's draft half it is blind on no host (docs/hooks.md#announced-work).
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

// Closing emphasis, code, bracket, or quote, which may follow a sentence's last word or its full stop.
const CLOSING = '[\\s*_`)\\]"\'”’]*';

// A paragraph that ends on a question to the Human, before any of that.
const ENDS_ON_QUESTION = /[?？][\s*_`)\]"'”’]*$/u;

// The future tense of the actor: "will", "shall", "'ll", "is going to".
const WILL = `(?:\\s+will|\\s+shall|['’]ll|(?:\\s+(?:is|am|are)|['’](?:s|m|re))\\s+going\\s+to)`;

// The verbs that name one action the session itself takes — a dispatch, a push, a report — rather than starting work in
// general, and the gerund of each. A message that names one of these and ends the turn is the shape of lesson dab49cc2:
// "sending it for review next", "HAL9K will report when the shards land". "continue" stays out of the list: it keeps the
// qualifier announcePatterns gives it, because "will continue to use this format" announces no action at all.
export const ACTIONS = 'send|dispatch|hand|report|push|open|file|post|publish|launch|run|write|draft|review|mark|merge';
const GERUNDS = 'sending|dispatching|handing|reporting|pushing|opening|filing|posting|publishing|launching|running|writing|drafting|reviewing|marking|merging';

// What the reason quotes for a pattern that spans the message's own words to its end: the words between the action and
// "next" are the message's, and the reason is delivered to the model as its next prompt, so they are named, not quoted.
// The patterns that quote only the few words of the action prefix carry no label.
export const NEXT_THING = 'an action named as the next step';

// The phrases that name one such action, which, like "continue", can defer themselves (announceReason).
// A sentence of the message may hold a version number or a file name, whose period ends no sentence, so a period
// followed by a non-space stays inside the one sentence read.
function actionPatterns(actor) {
  const emphasis = '(?:\\*\\*|__|[*_`])?\\s*';
  return [
    // "HAL9K will send it for review", "I'll report when the shards land", "we're going to dispatch the reviewer".
    { pattern: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${actor})${WILL}\\s+(?:then\\s+|also\\s+|now\\s+)?(?:${ACTIONS})(?![\\p{L}\\p{N}_])`, 'iu') },
    // "Sending it for review next.", "Sending parser.mjs for review next." — the action with no actor, ending on "next".
    // The sentence it starts is found behind it, never consumed, so the next sentence of the paragraph still starts one.
    // "next" has to end that sentence: in "Opening next.config.js succeeded" it does not, and nothing is named.
    { pattern: new RegExp(`(?<=^|[.!?;]\\s|\\n)\\s*${emphasis}(?:${GERUNDS})(?![\\p{L}\\p{N}_])(?:[^.!?;\\n]|[.!?;](?=\\S))*\\bnext\\b${CLOSING}(?:[.!]${CLOSING}(?!\\S)|$)`, 'iu'), label: NEXT_THING },
    // "Next: sending it for review", "Next up: **pushing the branch**", "**Next:** pushing the branch".
    { pattern: new RegExp(`\\bnext(?:\\s+(?:up|step))?${emphasis}[,:]\\s*${emphasis}(?:${GERUNDS})(?![\\p{L}\\p{N}_])`, 'iu') },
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
// This reads the whole last paragraph, so a phrase added here silences every action the paragraph names: "the release
// is up to Adrian" beside "I will now open the PR" would take the reminder the second one earns. Nothing is added here.
const waitsOn = (human) => new RegExp(`\\b(?:once|after|when|if|until|wait(?:s|ing)?\\s+(?:for|on)|awaiting)\\s+(?:${human})(?![\\p{L}\\p{N}_])`, 'iu');

// What defers an action past this turn, read in that action's own clause, never paragraph-wide (waitsOn): a date, a
// later session, or work marked as someone's own.
// A date word inside a path or an identifier, as in a branch named `feature/later`, is none of that and defers nothing.
//
// "is up to <owner>" is deliberately not here. Three review rounds tried it: the phrase reads the same when the owner
// holds the action ("reviewing the diff is up to Adrian"), when the owner holds what the action examines ("I will
// review whether approval is up to Adrian"), and when no owner follows at all ("up to date", "up to three times").
// Telling them apart needs the sentence parsed, not matched. The two errors are not equal: a reminder this check
// withholds is the very failure it exists to catch, while one it asks for costs the sentence of a send-back, which the
// reason's own last line answers. So a handoff phrased that way asks for a turn, and nothing here silences it.
// For the same reason, a named action is deferred by time alone (DEFERS_TIME): "assigned to", "responsibility" and
// "on hold" name an owner as much as "is up to" does, and in "run the checks assigned to this PR" the assignment is the
// object's, not the action's. The start phrases keep the whole list, as they had it before this check read one action.
// A time word that belongs to what the action works with puts the action off no more than an owner does: "the agenda
// for the next session" and "later.md" name a thing, so a later session has to be where the work goes, and a date word
// inside a file name stays in it.
// A date joined to another by a slash, as in "tomorrow/Friday", is still a date; only a file extension after it is not.
const DEFERS_TIME = /(?<!\bfor\s)(?<!\bfor\sthe\s)\bnext\s+session\b|(?<![\p{L}\p{N}_/-])(?:later|tomorrow)\b(?!['’]s)(?!\.[\p{L}\p{N}])/iu;
const DEFERS = new RegExp(`\\b(?:deferred|responsibility|assigned to|on hold)\\b|${DEFERS_TIME.source}`, 'iu');

// The candidates the paragraph holds for `patterns`, each `{ at, text, label, named }`: where it starts, the words
// matched, what the reason quotes instead of them, and whether it names one action, which can defer itself.
// Every occurrence counts, not the first alone: a paragraph that puts one action off to tomorrow can name a second for
// this turn, and that second one is what the turn is sent back for.
const candidatesOf = (patterns, paragraph, named) => patterns
  .map((entry) => (entry instanceof RegExp ? { pattern: entry } : entry))
  .flatMap(({ pattern, label = null }) => [...paragraph.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))]
    .map((match) => ({ at: match.index, text: match[0], label, named })));

// The clause the deferral check reads for `candidate`: the action it names, to the next sentence end or conjunction.
// Read from the end of the match, never from its start, so a conjunction inside the action's own words, as in "will
// then file the issue tomorrow", cannot cut the clause short of the deferral that follows. A match that already ends
// its sentence takes nothing from the next one, whose date defers that sentence alone.
function actionClause(paragraph, candidate) {
  // A period inside a file name or a version ends no clause, as it ends no sentence for the patterns above, while one
  // before closing emphasis or a closing quote ends both.
  // A semicolon ends one wherever it stands: it sits in no file name, so it needs no space after it.
  const tail = (text) => text.split(/;|[.!?](?=[\s*_`)\]"'”’]*(?:\s|$))|\b(?:and|but|then)\b/iu, 1)[0];
  if (candidate === null) return tail(paragraph);
  if (/[.!?;][\s*_`)\]"'”’]*$/u.test(candidate.text)) return candidate.text;
  return candidate.text + tail(paragraph.slice(candidate.at + candidate.text.length));
}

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
  // Residual, left as it was: this branch and the wait above answer for the whole paragraph, so a second action named
  // beside a deferred priority or a wait on the Human gets no reminder of its own. Letting the deferred priority fall
  // through to the candidates would make "Next step: reviewing the release is Adrian's responsibility" ask for a turn,
  // which the suite pins as silent, so the per-action read stops at this line.
  const priority = /^(?:\*\*)?next (?:priority|step):(?:\*\*)?\s+[a-z]+ing\b/iu.test(paragraph) && /\bmerged\b/iu.test(message);
  // The earliest phrase that has not deferred itself is the one quoted back: each candidate is judged on its own clause,
  // so one action put off to tomorrow neither fires nor silences another the same paragraph names.
  const candidates = [...candidatesOf(announcePatterns(actor), paragraph, false), ...candidatesOf(actionPatterns(actor), paragraph, true)]
    .sort((a, b) => a.at - b.at);
  // A start phrase defers itself only through "continue", as it did before this check read one named action; a named
  // action always does. Where both match at one place, the start phrase is the one read, so no sentence this check
  // answered before goes quiet because an action verb was added to it.
  const continues = /\bcontinue\b/iu.test(paragraph);
  // Which list a candidate answers to is the candidate's own, never the paragraph's: the word "continue" somewhere else
  // in it, as in "existing jobs continue in the background", changes nothing about a named action.
  const defers = (each) => (each.named ? DEFERS_TIME : DEFERS).test(actionClause(paragraph, each));
  const match = priority ? null : candidates.find((each) => !((continues || each.named) && defers(each))) ?? null;
  if (!match && !priority) return null;
  if (priority || continues || match.named) {
    if (priority && DEFERS.test(actionClause(paragraph, null))) return null;
    const first = message.trim().split(/\n[ \t]*\n/u, 1)[0].replace(/[*_]/gu, '');
    if (/^(?:the assignment|all requested work) (?:is )?(?:complete|done|paused|cancelled|canceled)[.!]?$/iu.test(first)) return null;
  }
  // The phrase may span lines, and may start at the end of the sentence before it; quoted on one line, trimmed of that
  // punctuation and of any emphasis, so no line of the reason starts with message text, and a pattern that spans the
  // message's own words to the end of its sentence is named by its label instead of quoted (NEXT_THING).
  const phrase = priority ? 'next action after a merge'
    : match.label ?? match.text.replace(/\s+/gu, ' ').replace(/^[.!?;\s*_`]+/u, '').trim();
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
