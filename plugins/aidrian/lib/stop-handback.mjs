// The hand-back check behind the Stop hook: a final message that lists items for the Human, under a label such as
// "For Adrian" or "Needs the Human", where an item says nothing of how critical it is. Such a list once handed back work
// no agent had tried, and the Human answered that the AI should fix it. The hook sends the agent back once, to try each
// item and keep only real blocks, each with what is needed and a rating. docs/hooks.md#hand-back-check describes it.
//
// Only a labelled list counts, and an item counts as rated when it holds one of RATINGS, so a report that names its
// blocks the way the rule asks passes as written. Pure: the hook passes in the message and the names.
//
// The same check sends back a question for the Human about doing more in the change at hand, "this pull request", that
// the message itself recommends answering yes (scopeAsk): the AI asked whether to add a missing guard check while it
// fixed the bug class the check guards, and the Human answered that it should not have to ask. The question tool's hook
// (scripts/hook-ask.mjs) refuses the same question asked there.
//
// The merge hand-back check (mergeHandBack) reads the same lists: a turn whose `aidrian pr auto-merge` run refused a pull
// request because it changes a path the gate never merges, and whose reports hand no rated item for that pull request
// and path to the Human, for review and merge. docs/hooks.md#merge-hand-back-check describes it.

import { fencedIn } from './markdown-sections.mjs';
import { lastReply } from './names.mjs';
import { backgroundRunning } from './stop-announce.mjs';
import { sentBackLines } from './transcript-actions.mjs';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const alternatives = (names) => [...new Set(names.filter((name) => typeof name === 'string' && name.trim()).map((name) => escape(name.trim())))].join('|');

// The words that rate an item: the scale the orchestrator and issue-implement reports use, with `critical` and `blocker`.
export const RATINGS = /\b(?:blocking|blocker|critical|high|medium|low)\b/iu;

// One character of an emoji, or a space between emoji: a pictograph, a skin tone, a regional indicator of a flag, a tag
// character of a subdivision flag, a variation selector, or a joiner. A keycap, a digit, `#`, or `*` followed by U+20E3,
// optionally after U+FE0F, is read in emojiCuts.
const EMOJI_PART = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{E0020}-\u{E007F}\uFE0F\u200D ]$/u;
const KEYCAP_BASE = /^[0-9#*]$/u;
// A code point that continues the emoji before it: a joiner, a variation selector, a skin tone, a tag character, or a
// keycap mark.
const CONTINUES = /^[\p{Emoji_Modifier}\u{E0020}-\u{E007F}\uFE0F\u200D\u20E3]$/u;
const REGIONAL = /^\p{Regional_Indicator}$/u;
// How many of the emoji a text opens with are tried one at a time; past them only the whole run is dropped.
const EMOJI_TRIES = 8;

// `text` as written, then without each complete emoji of the run it opens with, one more at a time, then without the
// whole run, trimmed and each once: "🙋 ⭐ Adrian's to-do" gives itself, "⭐ Adrian's to-do", and "Adrian's to-do". An
// emoji ends where no joiner, selector, skin tone, tag, or keycap mark joins the next code point to it, and a flag is its
// pair of regional indicators. One walk over the run, code point by code point; text that opens with anything else, such
// as "7 of 9's to-do", gives only itself.
function emojiCuts(text) {
  const points = [...text];
  const cuts = new Set([text.trim()]);
  let at = 0;
  let regional = 0;
  for (;;) {
    let step = 0;
    if (KEYCAP_BASE.test(points[at] ?? '') && points[at + 1] === '\u20E3') step = 2;
    else if (KEYCAP_BASE.test(points[at] ?? '') && points[at + 1] === '\uFE0F' && points[at + 2] === '\u20E3') step = 3;
    else if (at < points.length && EMOJI_PART.test(points[at])) step = 1;
    else break;
    regional = step === 1 && REGIONAL.test(points[at]) ? regional + 1 : 0;
    at += step;
    const ends = points[at - 1] !== '\u200D' && !CONTINUES.test(points[at] ?? '') && regional % 2 === 0;
    if (ends && cuts.size <= EMOJI_TRIES) cuts.add(points.slice(at).join('').trim());
  }
  cuts.add(points.slice(at).join('').trim());
  return [...cuts];
}

// A heading, a bold line, or a line that ends in a colon, with its markup and that colon removed; null for any other line.
// The text after a colon on the same line, such as "For Adrian: merge it", is returned as `inline`.
function labelOf(line) {
  const heading = /^#{1,6}\s+(.*)$/u.exec(line);
  const text = (heading ? heading[1] : line).trim();
  const bold = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(?::\s*(.*))?$/u.exec(text);
  if (bold) return { label: bold[1].replace(/:\s*$/u, '').trim(), inline: bold[2]?.trim() ?? '' };
  const colon = /^([^:]{1,60}):\s*(.*)$/u.exec(text);
  if (colon) return { label: colon[1].trim(), inline: colon[2].trim() };
  return heading ? { label: text, inline: '' } : null;
}

// labelOf's result for `line` when its label is addressed to the Human (`patterns`), else null. The line is read as
// written, then without each emoji its text opens with, past a heading's `#`s, as in "🙋 **Needs Adrian:**"; and each
// label it gives the same way, as in "**🙋 For Adrian**" (emojiCuts). The first cut that matches counts, so a configured
// name that opens with an emoji, such as "⭐ Adrian", matches as written and behind a decorative emoji alike.
function addressedLabel(line, patterns) {
  const heading = /^#{1,6}\s+/u.exec(line)?.[0] ?? '';
  for (const rest of emojiCuts(line.slice(heading.length))) {
    const found = labelOf(`${heading}${rest}`);
    if (!found) continue;
    // A heading's label is the rest of its line, whose cuts this loop already walks.
    for (const label of found.label === rest ? [rest] : emojiCuts(found.label)) {
      if (patterns.some((pattern) => pattern.test(label))) return { ...found, label };
    }
  }
  return null;
}

// A label addressed to the Human: "For Adrian", "Open items for the Human", "Needs Adrian", "Waiting on the user",
// "Adrian's to-do".
const addressed = (human) => [
  new RegExp(`^(?:[\\p{L}-]+\\s+){0,3}?(?:for|needs?|on)\\s+(?:${human})$`, 'iu'),
  new RegExp(`^(?:${human})['’]s\\s+[\\p{L}-]+(?:\\s+[\\p{L}-]+)?$`, 'iu'),
];

const ITEM = /^(?:[-*+]|\d+[.)])\s+(.*)$/u;

// The items of each list addressed to the Human: [{ label, items }]. An item is a top-level list entry with its
// continuation lines; the list ends at a heading, a new label, or blank lines before a line that is neither an entry nor
// indented under one.
export function handBackLists(message, human) {
  // Fenced code is dropped, not blanked: an example the message quotes, such as a Markdown sample with a "For the Human"
  // heading, is never work handed back, and a code block inside an item does not end its list.
  const all = message.split('\n');
  const fenced = fencedIn(all);
  const lines = all.filter((_, at) => !fenced[at]);
  const patterns = addressed(human);
  const lists = [];
  for (let i = 0; i < lines.length; i += 1) {
    const found = addressedLabel(lines[i].trim(), patterns);
    if (!found) continue;
    const items = found.inline ? [found.inline] : [];
    let j = i + 1;
    if (!items.length && lines[j]?.trim() === '') j += 1;
    for (; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() === '') {
        // Blank lines end the list unless the next line with text is an entry or an indented part of the last one,
        // as around a code block inside an item.
        const next = lines.slice(j + 1).find((later) => later.trim() !== '') ?? '';
        if (!ITEM.test(next.trim()) && !(items.length && /^\s/u.test(next))) break;
        continue;
      }
      if (/^#{1,6}\s/u.test(line.trim())) break;
      const top = /^\s?(?:[-*+]|\d+[.)])\s+/u.test(line);
      if (top) items.push(line.trim().replace(ITEM, '$1'));
      else if (items.length && /^\s/u.test(line)) items[items.length - 1] += ` ${line.trim()}`;
      else break;
    }
    if (items.length) lists.push({ label: found.label, items });
    i = j - 1;
  }
  return lists;
}

// The message announcedWork reads: the Stop payload's `last_assistant_message`, else the transcript's last reply.
const finalMessage = (input, transcript) => (typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim()
  ? input.last_assistant_message
  : typeof transcript === 'string' ? lastReply(transcript) : '');

// The names a label addressed to the Human may use: the configured one, and the generic ones.
const humanNames = (human) => alternatives([human, 'the Human', 'the user', 'you']);

// handBackReason for a Stop payload and its transcript text (or null), with the message announcedWork reads.
export function handBack(input, transcript, { human = 'the Human' } = {}) {
  return handBackReason({ message: finalMessage(input, transcript), human });
}

// How much of a refused path an item must hold, and the reason quotes: a path is branch text, of any length.
const PATH_CUT = 200;

// `text` as a JSON string that holds printable ASCII alone: every other code unit, and `<`, `>`, and the backtick, is
// written \uXXXX. Branch text quoted this way into an instruction cannot open or close a tag, turn the text around, break
// a line, or hide a character; JSON.parse reads it back whole.
export function quoteData(text) {
  let out = '';
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    const char = text[at];
    if (char === '"' || char === '\\') out += `\\${char}`;
    else if (unit >= 0x20 && unit <= 0x7e && !'<>`'.includes(char)) out += char;
    else out += `\\u${unit.toString(16).padStart(4, '0')}`;
  }
  return `"${out}"`;
}

// The start of mergeHandBack's reason and of handBackReason's, by which the Stop hook knows each check's send-back in
// the transcript (hook-stop.mjs). Neither holds branch text.
export const MERGE_HAND_BACK_LEAD = "This turn's `aidrian pr auto-merge` run refused #";
export const HAND_BACK_LEAD = 'The last message lists ';

// Why the agent is sent back, or null, for a turn whose `aidrian pr auto-merge` run refused a pull request on a path.
// `actions` is lib/transcript-actions.mjs turnActions' result, or null with no transcript to read: { kind: 'gate', pr, path },
// path null for a pass or another refusal; { kind: 'merge', pr }, a merge that ran, pr null for one of no known pull
// request; and { kind: 'reply', text }, a reply of the main session. The last gate or merge of each pull request counts,
// so a later run that passed, refused for another reason, or a merge of it clears an earlier refusal. A merge of no known
// pull request clears a refusal only when it is the one refusal that stands then: it may have merged any other. A refusal is handed over when an item of a list addressed to the Human
// (handBackLists), in a reply after it or in the final message, holds the pull request as `#<n>`, `/pull/<n>`, `PR <n>`,
// or `pull request <n>`, with no digit after it, the path as written, JSON-quoted, or as quoteData writes it, or its first
// PATH_CUT characters when longer, and a rating (RATINGS). The wording is not matched: the skill's line holds "your",
// which a report that names the Human writes as the name. The reason names every refusal not handed over, so the one
// send-back the check makes in a turn asks for each item. A refusal a send-back of this check after it names
// ({ kind: 'sent-back', text }, askedFor) is asked for once: a session no Human types into, woken only by other sessions'
// messages and task notifications, has one turn that spans every reply since its start, and an item the agent added in a
// form this does not read, as under an emoji label once, is never asked for again on each later stop. Null while a background task still runs, as its end wakes the
// session, and with no final message to read.
// `unread()`, asked only once a refusal stands, says no Human reads the session: then no item counts, rated or not, so each
// refusal is sent back once, for the inbox (INBOX).
export function mergeHandBack(input, transcript, actions, { human = 'the Human', unread = () => false } = {}) {
  if (!Array.isArray(actions) || backgroundRunning(input)) return null;
  const last = new Map();
  actions.forEach((action, at) => {
    // A merge that named no pull request and printed none, as gh does off a terminal, clears the one refusal that stands.
    // SHORTCUT: it clears that refusal even when it merged another pull request, the current branch's. That can only
    // skip a send-back, and a turn that refuses one pull request and merges another by its branch alone is contrived.
    if (action?.kind === 'merge' && action.pr === null) {
      const standing = [...last].filter(([, { file }]) => typeof file === 'string' && file !== '');
      if (standing.length === 1) last.set(standing[0][0], { file: null, at });
    }
    if (!Number.isSafeInteger(action?.pr)) return;
    if (action.kind === 'gate') last.set(action.pr, { file: action.path, at });
    else if (action.kind === 'merge') last.set(action.pr, { file: null, at });
  });
  const refused = [...last].filter(([, { file }]) => typeof file === 'string' && file !== '');
  const routed = unfiled(actions);
  if (!refused.length && !routed.length) return null;
  const message = finalMessage(input, transcript);
  if (!message.trim()) return null;
  if (!refused.length) return routeReason(routed[0], human);
  const names = humanNames(human);
  const itemsOf = (text) => handBackLists(text, names).flatMap(({ items }) => items);
  const finalItems = itemsOf(message);
  const missing = refused.filter(([pr, { file, at }]) => {
    const later = actions.slice(at + 1).filter((action) => typeof action?.text === 'string');
    if (later.some((action) => action.kind === 'sent-back' && askedFor(action.text).includes(pr))) return false;
    if (unread()) return true;
    const replies = later.filter((action) => action.kind === 'reply');
    return ![finalItems, ...replies.map((action) => itemsOf(action.text))].some((items) => items.some((item) => handsOver(item, pr, file)));
  });
  // A path refusal still to hand over goes first; with none left, a route still to run is asked for.
  if (!missing.length) return routed.length ? routeReason(routed[0], human) : null;
  return missing.length === 1 ? oneRefusal(missing[0], human) : severalRefusals(missing, human);
}

// The refusals of the turn that held a residual and gave a route that files it (pr-auto-merge-verdicts.mjs gateVerdicts
// `route`), with neither that route run for the pull request nor a push after the refusal, each [pr, route], in turn
// order: the session handed a merge to the Human that it could still clear (orchestration review-rules.md § Disposition
// actions). A later --json answer or pass of the gate for the pull request with no route, a merge of it, its filing
// (filesRoute), and a send-back of this check naming it (ROUTE_TAIL) end it, so each is sent back once. A plain refusal
// prints no route, so it leaves one standing. A merge of no known pull request ends the one route that stands, as it
// clears the one refusal in mergeHandBack. A host that writes no transcript, as Codex or OpenCode, hands in the actions
// of its `call_actions` rows instead (lib/dispatch-owed.mjs handBackActions), which hold no send-back; where the host
// reports no exit, as Codex, they credit no filing, push or merge, so only a later gate answer ends a route there.
function unfiled(actions) {
  const open = new Map();
  actions.forEach((action) => {
    if (action?.kind === 'push') open.clear();
    else if (action?.kind === 'sent-back') {
      for (const pr of open.keys()) if (sentBackLines(action.text).some((line) => line.startsWith(`${MERGE_HAND_BACK_LEAD}${pr}${ROUTE_TAIL}`))) open.delete(pr);
    } else if (action?.kind === 'merge' && action.pr === null) {
      if (open.size === 1) open.clear();
    } else if (!Number.isSafeInteger(action?.pr)) return;
    else if (action.kind === 'gate') {
      if (action.route) open.set(action.pr, action.route);
      else if (!action.plain) open.delete(action.pr);
    } else if (action.kind === 'merge' || (action.kind === 'filing' && filesRoute(action, open.get(action.pr)))) open.delete(action.pr);
  });
  return [...open];
}

// Whether a filing that ran (lib/transcript-actions.mjs turnActions) is the one `route` asks for: its kind, for
// `file-residuals` its class (`--security` or not), and its repository. The pull request number is matched by the caller.
// A filing that names no `--repo` files in the checkout's own repository, which is the route's when its command named
// none (`named` null; remotes.mjs repoFlag); one that names a repository files there, matched to the gate's `repo`; one whose
// `--repo` this cannot read (`repo` undefined) is none.
function filesRoute({ filing, security, repo }, route) {
  if (!route || route.kind !== filing || repo === undefined) return false;
  if (filing === 'file-residuals' && security !== route.security) return false;
  return repo === null ? route.named === null : typeof route.repo === 'string' && repo === route.repo;
}

// The command a route asks for, built from its checked fields and the pull request's number alone, never from text the
// call printed: the gate's own form (pr-auto-merge.mjs), with `<issue>`, and `<head>` when no full SHA was given.
const routeCommand = (pr, { kind, security, named, head }) => `aidrian pr ${kind} ${pr}` +
  (kind === 'file-residuals' ? `${security ? ' --security' : ''} --brief` : ` --issue <issue> --head ${head ?? '<head>'}`) + (named ? ` --repo ${named}` : '');

// What follows MERGE_HAND_BACK_LEAD and the number in the reason for a held residual whose route did not run, by which
// unfiled knows its own send-back.
const ROUTE_TAIL = ' for findings it holds';
const routeReason = ([pr, route], human) =>
  `${MERGE_HAND_BACK_LEAD}${pr}${ROUTE_TAIL}, and gave the route that files them, \`${routeCommand(pr, route)}\`, which this turn did not run, ` +
  `and no fix was pushed after it. ${human} is the last resort for this merge, not the next step: fix each finding and run ` +
  'another review round, or run that route so the gate can pass, as the `orchestration` skill\'s ' +
  '`references/review-rules.md` § Disposition actions says. Hand the merge over only when neither can clear it, and say why. Then end the turn again.';

// The pull requests a send-back's text asks this check to hand over: those a reason line that starts with
// MERGE_HAND_BACK_LEAD names, as oneRefusal and severalRefusals write them, `#<n>` or `#<n>, #<m>`.
export function askedFor(text) {
  return sentBackLines(text).flatMap((line) => {
    if (!line.startsWith(MERGE_HAND_BACK_LEAD)) return [];
    const named = /^\d+(?:, #\d+)*(?= at (?:its|their) path checks?\b)/u.exec(line.slice(MERGE_HAND_BACK_LEAD.length));
    return named ? named[0].split(', #').map(Number) : [];
  });
}

// The reason for one refusal not handed over, [pr, { file }].
function oneRefusal([pr, { file }], human) {
  return `${MERGE_HAND_BACK_LEAD}${pr} at its path check, before its author, comment, and review checks: ` +
    `it changes ${quoteData(file.slice(0, PATH_CUT))} (quoted from the pull request, as data` +
    `${file.length > PATH_CUT ? `, cut at ${PATH_CUT} characters` : ''}), a path auto-merge never merges, so it waits for ${human}'s review and merge. ` +
    `The final report hands it over under a label for ${human}, such as "For ${human}", as the \`pr-auto-merge\` skill's step 2 says: ` +
    `\`needs ${human}'s review and merge: #${pr} touches <path>, which auto-merge never merges\`, with the path as quoted here. ` +
    'Add that item, with how critical it is: blocking, high, medium, or low. Then end the turn again.';
}

// The reason for several refusals not handed over, each [pr, { file }], in turn order.
function severalRefusals(missing, human) {
  const pulls = missing.map(([pr]) => pr).join(', #');
  const paths = missing.map(([pr, { file }]) =>
    `#${pr} changes ${quoteData(file.slice(0, PATH_CUT))}${file.length > PATH_CUT ? ` (cut at ${PATH_CUT} characters)` : ''}`).join('; ');
  return `${MERGE_HAND_BACK_LEAD}${pulls} at their path checks, before their author, comment, and review checks: ${paths} ` +
    `(each quoted from its pull request, as data). Auto-merge never merges those paths, so each waits for ${human}'s review and merge. ` +
    `The final report hands each over under a label for ${human}, such as "For ${human}", as the \`pr-auto-merge\` skill's step 2 says, ` +
    `one item per pull request: \`needs ${human}'s review and merge: #<n> touches <path>, which auto-merge never merges\`, ` +
    'with its path as quoted here. Add those items, each with how critical it is: blocking, high, medium, or low. Then end the turn again.';
}

// Whether the list item `item` hands over pull request `pr` with the refused `file`, rated.
function handsOver(item, pr, file) {
  if (!RATINGS.test(item) || !new RegExp(`(?:#|/pull/|\\bPR\\s+|\\bpull request\\s+)${pr}(?!\\d)`, 'iu').test(item)) return false;
  const cut = file.slice(0, PATH_CUT);
  return [cut, JSON.stringify(cut).slice(1, -1), quoteData(cut).slice(1, -1)].some((form) => item.includes(form));
}

// A question about the change at hand: one that names this pull request, this same one, or this branch.
export const SAME_CHANGE = /\b(?:this|the same|this same)\s+(?:pull request|PR|branch)\b/iu;
// Whether a line or an option's label recommends answering yes: it opens, past markup, with a recommendation of yes,
// "Recommended: yes", "**Recommendation:** yes", or with "Yes (recommended)". A line that opens otherwise, as "Not
// recommended: yes", "No (recommended). Yes would grow the change.", or "HAL9K does not recommend yes" do, is none.
const RECOMMENDS_YES = /^[\W_]*(?:recommended|recommendation)[\W_]{1,8}yes\b|^[\W_]*yes[\W_]{1,4}recommended\b/iu;
export const recommendsYes = (text) => RECOMMENDS_YES.test(text);

// The first question of `message` that asks to do more in the change at hand while its paragraph recommends yes, cut to
// 80 characters, or null. A paragraph is the lines between blank lines, as a quoted "Decision needed" block is one, and
// the recommendation may sit on any of its lines, before the question or after it. Fenced code is dropped, as
// handBackLists drops it. Accepted residual: two questions in one paragraph share its recommendation; the send-back is
// once a turn, and its reason keeps a real choice.
export function scopeAsk(message) {
  if (typeof message !== 'string') return null;
  const all = message.split('\n');
  const fenced = fencedIn(all);
  const paragraphs = all.filter((_, at) => !fenced[at]).join('\n').split(/\n\s*\n/u);
  for (const paragraph of paragraphs) {
    const lines = paragraph.split('\n');
    // A line's question is its text up to its last `?`: a sentence after it is no part of the question.
    const asked = lines.map((line) => line.slice(0, line.lastIndexOf('?') + 1)).find((text) => SAME_CHANGE.test(text));
    if (!asked || !lines.some(recommendsYes)) continue;
    const question = asked.replace(/^[>\s*_#-]+/u, '').trim();
    return question.length > 80 ? `${question.slice(0, 77)}...` : question;
  }
  return null;
}

// What the agent is told for a question scopeAsk found, `quoted`, after `lead`: do the work, and ask only a real choice;
// `next` is what it does then. The question is quoted as data (quoteData), so its text cannot end the quote and add an
// instruction.
export const scopeAskReason = (lead, quoted, human, next = 'Then end the turn again.') =>
  `${lead}a question for ${human} that asks whether to do more in the change at hand, and recommends yes itself (${quoteData(quoted)}, quoted as data). ` +
  'A gap the work finds in its own scope is a defect to fix, not a question, such as a missing check that would guard ' +
  'the bug class this change fixes, or another copy of the defect it fixes: do it in this pull request, through its owner, ' +
  `and report it done. Ask ${human} only a real choice the work opens, such as a product behavior or a cost the scope did not plan, ` +
  `and say which choice it is. ${next}`;

// What either hand-back reason adds in a session no Human attends (hook-stop.mjs noHumanReads): its report has no reader,
// so each item it keeps goes to the lesson inbox as well, where the maintainer's triage finds it.
export const INBOX = ' No Human attends this session, so nobody may read its report: also capture each item that stays in the lesson inbox, unless it is there already, ' +
  'with the `lesson` skill, as one lesson that says what is needed and why no agent can do it, tier P1 when it blocks the work, ' +
  "and target plugin when this plugin's own rule or command is what stops it. Wait for no answer.";

// The reason, before INBOX, for a final message in such a session whose items for the Human are all rated, which no check
// sends back by itself, or null when it lists none. It opens with HAND_BACK_LEAD, so a turn is asked once.
export function inboxOwed(input, transcript, { human = 'the Human' } = {}) {
  const lists = handBackLists(finalMessage(input, transcript), humanNames(human)).filter(({ items }) => items.length);
  if (!lists.length) return null;
  const count = lists.reduce((total, { items }) => total + items.length, 0);
  return `${HAND_BACK_LEAD}${count === 1 ? 'an item' : `${count} items`} under "${lists[0].label}".`;
}

// Why the agent is sent back, or null. `message` is the final assistant message; `human` the name config.json
// `names.human` gives (docs/config.md#names).
export function handBackReason({ message, human = 'the Human' }) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const unrated = handBackLists(message, humanNames(human)).flatMap(({ label, items }) => items.filter((item) => !RATINGS.test(item)).map((item) => ({ label, item })));
  if (!unrated.length) {
    const asked = scopeAsk(message);
    return asked === null ? null : scopeAskReason(HAND_BACK_LEAD, asked, human);
  }
  const [{ label, item }] = unrated;
  const quoted = item.length > 80 ? `${item.slice(0, 77)}...` : item;
  return `${HAND_BACK_LEAD}${unrated.length === 1 ? 'an item' : `${unrated.length} items`} under "${label}" ` +
    `without saying how critical ${unrated.length === 1 ? 'it is' : 'each is'} ("${quoted}"). ` +
    'Try each one first, through its owner, and remove what an agent can finish now. ' +
    `Keep only real blocks, which only ${human} can clear, ` +
    'such as a permission, a credential, or a product decision. For each that stays, say what is needed, why no agent can do it, ' +
    'and how critical it is: blocking, high, medium, or low. Then end the turn again.';
}
