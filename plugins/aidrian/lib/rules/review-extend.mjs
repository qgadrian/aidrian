// Bash rule: an agent records the Human's approval of an extra review round only after the Human gave it.
// `aidrian pr extend <PR> --human approve` grants one more round past config.json `github.maxReviewRounds` under
// `github.extraRounds: "ask"` (lib/review/extension.mjs). The rule lets it run only when this session's transcript holds
// the Human's answer to the question `extension_ask` printed: an AskUserQuestion answer, given after the judge's
// verdict, to a question naming the pull request with the repository the call acts on (`<owner>/<name>#<PR>`;
// `#<PR>` alone in a checkout with no remote), whose chosen option starts with "Approve", where the question or that
// option names the round it grants (`round <N>`). That repository is the call's `--repo`, one of this checkout's remotes, else the one repository the remotes
// name; a checkout whose remotes name several needs the `--repo` (review-signoff.mjs callRepo), and the record read is
// that repository's. The host writes that answer to the transcript, a file in the agent's own account, so an agent
// with a shell could forge one there: a residual this rule accepts.
// `--human deny`, and `--verdict`, always run. An approval with no ask waiting in this machine's review record is
// refused too: the review step writes that record before it prints `extension_ask`, so only a record from another
// machine lacks it, and that approval is the Human's to run. While the check waits for the judge, that deny names the
// judge's route. After a judge's stop nothing waits for an answer, so it names the route to one more round instead:
// AIDRIAN_ALLOW_EXTRA_ROUNDS=1 with --max-rounds, on the Human's answer, typed grant, or own run of the raise in the
// session's prompt, ending in `--repo <owner>/<name>`
// when this checkout's remotes name several repositories.
// Every deny says why the transcript's answers miss, and a chain of calls is judged call by call, wherever each runs
// (shell-lex walkCommands): in a substitution, `sh -c`, `eval`, or a heredoc fed to a shell. A shell fed text the rule
// cannot read as commands, such as a pipe into `bash`, is refused when that text names an approval, and so is a command
// the word pass does not read whose text names one, such as an inline node or bun script that imports the CLI or pr.mjs
// (product-feedback-answer.mjs textDenial), answered or not; for an interpreter's text the refusal opens with the
// file-tool route (textRefusal).
// The Human may also run the command in their own shell (`!` in a Claude Code prompt, or another terminal), which no
// hook reads. Without a transcript the host writes in this shape (Codex), the approval is the Human's to run.

import { readFileSync } from 'node:fs';

import { humanAnswer } from '../hosts/index.mjs';
import { promptEntry } from '../transcript-prompts.mjs';
import { findProject } from '../project.mjs';
import { checkId, readLocalState } from '../review/state.mjs';
import { aidrianArgs, walkCommands } from '../shell-lex.mjs';
import { namesCall, textRefusal, textRoute } from './product-feedback-answer.mjs';
import { callRepo, namesChange, NOTIFY_CLAUSE, severalRemotes } from './review-signoff.mjs';

const LEAD = 'Blocked: `aidrian pr extend --human approve` records the Human\'s approval of an extra review round';

// The deny when an ask waits for round `round` of pull request `pr` and the transcript holds no approval of it. `why`
// says what the rule found instead, so the agent fixes the question it asked rather than repeat the call.
export const reason = (pr, round, why = null, repo = null) =>
  `${LEAD}, and this session holds no such answer${why ? ` (${why})` : ''}. Ask the Human with AskUserQuestion, using the ` +
  `\`question\` and \`options\` the review step printed (they name pull request ${repo ?? ''}#${pr ?? '<PR>'} and round ${round ?? '<N>'}), and ` +
  'record approve only when the Human picks the option that starts with "Approve". Or the Human runs the command in their own ' +
  'shell (`!` in the prompt). `--human deny` always runs.';

// The route to one more round while a check at the cap of pull request `pr` waits, or null when none waits: `last` is the
// record's latest check. A check waiting for the judge needs the judge's verdict first, and one waiting for the Human
// needs the Human's answer; neither needs AIDRIAN_ALLOW_EXTRA_ROUNDS, so it works in any checkout.
// `repoArg` is ` --repo <owner>/<name>` in a checkout whose remotes name several repositories, else ''.
export function waitingRoute(pr, last, repoArg = '') {
  const base = last?.source === 'bot' ? `aidrian pr await-review ${pr} --request${repoArg}` : `aidrian pr review ${pr}${repoArg}`;
  // The record keeps no flags, and a rerun with other options plans another review, so the session repeats its own.
  const rerun = `run again the review command that reached the cap, \`${base}\`, with the options it ran with, such as its \`--with-bot\` and \`--max-rounds\``;
  if (last?.status === 'judging') {
    return `The check at round ${last.round} on pull request #${pr} waits for the judge: ${rerun}; run the \`dispatch\` it prints ` +
      `as its read-only agent, record its word with \`aidrian pr extend ${pr} --verdict extend|stop --reason "<evidence>" --head <sha>${repoArg}\`, ` +
      'and run that command once more. When it then asks the Human, put its `question` and `options` to the Human with AskUserQuestion, ' +
      `word for word, and record the answer with \`aidrian pr extend ${pr} --human approve${repoArg}\` or \`--human deny\`.`;
  }
  if (last?.status === 'asking') {
    return `The check at round ${last.round} on pull request #${pr} waits for the Human: ${rerun}; put the \`question\` and \`options\` ` +
      `it prints to the Human with AskUserQuestion, word for word, and record the answer with ` +
      `\`aidrian pr extend ${pr} --human approve${repoArg}\` or \`--human deny\`.`;
  }
  return null;
}

// The deny when no ask waits for the Human in this machine's record of pull request `pr`: the judge stopped, granted,
// is still to rule, or never ran, so no answer can be recorded, and `aidrian pr extend` itself would fail. A check
// waiting for the judge names the judge's route. Otherwise more rounds are the Human's to raise, with the override, on
// an answer or a typed grant the review-rounds rule reads; when this checkout's remotes name several repositories
// (`several`), the raise ends in `--repo <owner>/<name>`, the one the answer names (review-signoff.mjs approvalTarget).
// `last` is the record's latest check, `next` the --max-rounds that allows one more round.
export const noAskReason = (pr, { last = null, next = null, bot = false, several = false, repo: named = null } = {}) => {
  const rerun = bot ? `aidrian pr await-review ${pr} --request` : `aidrian pr review ${pr}`;
  const withBot = bot ? '' : ' (with `--with-bot` before `--max-rounds` when the step runs the bot)';
  const raise = `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 ${rerun} --max-rounds ${next ?? '<N>'}${several ? ' --repo <owner>/<name>' : ''}`;
  const repo = several ? ', where <owner>/<name> is the repository the answer or grant names, one of this checkout\'s remotes, since they name more than one' : '';
  const override = `To allow one more round, put the choice to the Human with an AskUserQuestion that names <owner>/<name>#${pr} and --max-rounds ${next ?? '<N>'}, with a recommended option that starts with "Approve" (${NOTIFY_CLAUSE}); ` +
    `or the Human types \`grant up to <N> review rounds on <owner>/<name>#${pr}\` as a message of its own, ` +
    `or runs \`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 ${rerun} --max-rounds <N> --repo <owner>/<name>\`${withBot} with \`!\` in this session's prompt; ` +
    `on that answer, grant, or run, run exactly \`${raise}\`${withBot}, as one plain command from the pull request's checkout${repo}. An agent sets that variable on no other ground. Otherwise report the cap and the findings left open.`;
  if (!last) {
    return `${LEAD}, and this machine's review record holds no extension check for pull request #${pr}. When another ` +
      'machine asked, the Human runs the approval in their own shell (`!` in the prompt). ' + override;
  }
  if (last.status === 'judging') return `${LEAD}, and no extension waits for the Human on pull request #${pr} yet. ${waitingRoute(pr, last, several && named ? ` --repo ${named}` : '')}`;
  return `${LEAD}, and no extension waits for the Human on pull request #${pr} (the latest check, at round ${last.round}, ` +
    `is ${last.status}${last.by ? ` by the ${last.by}` : ''}), so there is no approval to record and asking again changes ` +
    'nothing. ' + override;
};

// The `--human` value of one `aidrian pr extend`, and its pull request number: { answer, pr }, or null when the
// invocation is not one. An answer or a number the rule cannot read is null in its field.
function extendCall(words) {
  if (words?.[0]?.text !== 'pr' || words[1]?.text !== 'extend') return null;
  let answer;
  let pr;
  let check;
  for (let i = 2; i < words.length; i += 1) {
    const { text, dynamic } = words[i];
    if (text === '--human') {
      answer = words[i + 1] && !words[i + 1].dynamic ? words[i + 1].text : null;
      i += 1;
    } else if (text.startsWith('--human=')) answer = dynamic ? null : text.slice('--human='.length);
    else if (text === '--check') check = words[(i += 1)] && !words[i].dynamic ? words[i].text : null;
    else if (['--verdict', '--reason', '--head', '--repo'].includes(text)) i += 1;
    else if (pr === undefined && !text.startsWith('-')) pr = !dynamic && /^#?\d+$/u.test(text) ? Number(text.replace('#', '')) : null;
  }
  return answer === undefined ? null : { answer, pr: pr ?? null, words, check };
}

// The Human's answers to AskUserQuestion in a Claude Code transcript, oldest first: [{ question, answer, at, options,
// human }]. Claude Code writes each as a user entry whose `toolUseResult.answers` maps the question to the chosen label,
// or to the Human's own words, and whose `toolUseResult.questions` lists each question with its options. `options` are
// the labels the question offered, or null when the entry does not list that question. `human` is whether the entry
// carries a host's positive marks of an answer the Human gave in the terminal, which the host's adapter reads
// (lib/hosts/index.mjs humanAnswer), for a rule that must not take one a program gave.
export function transcriptAnswers(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"answers"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const answers = entry?.type === 'user' ? entry.toolUseResult?.answers : null;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) continue;
    const asked = Array.isArray(entry.toolUseResult.questions) ? entry.toolUseResult.questions : [];
    const human = humanAnswer(entry);
    for (const [question, answer] of Object.entries(answers)) {
      if (typeof answer !== 'string') continue;
      const listed = asked.find((each) => each?.question === question);
      const label = (option) => (typeof option?.label === 'string' ? option.label : null);
      const options = Array.isArray(listed?.options) ? listed.options.map(label) : null;
      out.push({ question, answer, at: typeof entry.timestamp === 'string' ? entry.timestamp : null, options, human });
    }
  }
  return out;
}

// The prompts the Human's side of a Claude Code transcript holds, oldest first: [{ text, at, typed, line }], `line` the
// entry's line in the file. Read on Claude Code
// 2.1.232 to 2.1.322, whose shape no host document states; a typed grant is verified only in the terminal CLI, on
// 2.1.299 to 2.1.322. An entry counts only on the host's positive mark, so a shape this reader does not know never
// counts: a `user` entry with `origin.kind` "human", not `isMeta`, `isSidechain`, or `isCompactSummary`, with no
// `toolUseResult`, and content that is a string or only `text` and `image` blocks. A peer session's message looks the
// same but for that mark. `typed` is true only for `promptSource` "typed" or "queued" (typed while the agent worked and
// held until its turn ended); "sdk" (a script, or the desktop app, which records typed prompts so), "suggestion_accepted"
// (a model wrote the words), and none (a slash command's wrapper) are listed so a rule can name them, never to count.
// A prompt typed while the agent works may instead arrive mid-turn as a `queued_command` attachment, which this reader
// does not read: the Human types it again after the turn. Relayed prompts, such as remote control or a bridge, are not
// verified. `text` is the string or the text blocks, one a line, with what the host tagged as pasted removed, since
// pasted text may be an agent's output: from the first `<pasted_content` to the last closing tag, which carries the
// paste's id, or to the end with none, so a closing tag inside the paste cannot end it early. Only those tags are
// removed: the host leaves a short paste untagged, so the text left may still hold pasted words.
export function transcriptTyped(text) {
  const out = [];
  String(text ?? '').split('\n').forEach((raw, line) => {
    if (!raw.includes('"origin":')) return;
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      return;
    }
    const said = humanText(entry);
    if (said === null) return;
    out.push({ text: said, at: typeof entry.timestamp === 'string' ? entry.timestamp : null, typed: TYPED_SOURCES.has(entry.promptSource), line });
  });
  return out;
}

const TYPED_SOURCES = new Set(['typed', 'queued']);
const PASTED = /<pasted_content\b(?:[\s\S]*<\/pasted_content\b[^>]*>|[\s\S]*$)/u;

// The text of one entry of the Human's side, or null when the entry is not one (transcriptTyped).
function humanText(entry) {
  if (!promptEntry(entry, 'strict')) return null;
  const content = entry.message?.content;
  const blocks = Array.isArray(content) && content.every((block) => block?.type === 'text' || block?.type === 'image') ? content : null;
  if (typeof content !== 'string' && !blocks) return null;
  const said = blocks ? blocks.filter((block) => block.type === 'text').map((block) => String(block.text ?? '')).join('\n') : content;
  return said.replace(PASTED, '');
}

// Whether `answers` hold the Human's approval of round `round` of pull request `pr`, given at or after `since`.
export const approved = (answers, query) => mismatch(answers, query) === null;

// Why `answers` hold no approval of round `round` of pull request `pr` given at or after `since`, or null when they do.
// It names the nearest miss: no answer, none after the verdict, none naming the pull request, none whose question or
// chosen option names the round, or the label the Human picked. With `repo`, the question names `<repo>#<PR>`, the repository the call acts on; with
// none, in a checkout with no remote, `#<PR>`.
export function mismatch(answers, { pr, round, since = null, repo = null }) {
  const plain = new RegExp(`#${pr}(?!\\d)`, 'u');
  const names = { test: (question) => (repo ? namesChange(question, repo, pr) : plain.test(question)) };
  const named = `${repo ?? ''}#${pr}`;
  const grants = new RegExp(`\\bround ${round}(?!\\d)`, 'iu');
  if (!answers.length) return 'the transcript holds no AskUserQuestion answer';
  const after = answers.filter((each) => since === null || (each.at !== null && Date.parse(each.at) >= Date.parse(since)));
  if (!after.length) return `no AskUserQuestion answer came after the judge's verdict at ${since}`;
  const onPr = after.filter((each) => names.test(each.question));
  if (!onPr.length) return `no question answered since the judge's verdict names ${named}`;
  // The round may be named by the question or by the option the Human chose, as "Approve round 4" under a question
  // reworded to "Grant a fourth review round?". When both name one, they must name the same.
  const rounds = (text) => [...text.matchAll(/\bround (\d+)(?!\d)/giu)].map((match) => Number(match[1]));
  const agrees = (text) => rounds(text).every((each) => each === round);
  const onRound = onPr.filter((each) => (grants.test(each.question) || grants.test(each.answer)) && agrees(each.question) && agrees(each.answer));
  if (!onRound.length) return `neither the questions naming ${named} nor the options the Human chose name "round ${round}"`;
  if (onRound.some((each) => /^\s*approve\b/iu.test(each.answer))) return null;
  return `the Human picked "${onRound.at(-1).answer}", not the option that starts with "Approve"`;
}

// What the no-ask deny names from the record: its latest check, and the --max-rounds that allows one more round. A
// check's `round` counts the rounds of its own source, the plan's or the bot's reviews; a plan check also reads the plan
// rounds the record holds, which may have run since. The review step adds the rounds still granted to --max-rounds,
// so they are taken off here.
function nextCap(state) {
  const entries = state?.extensions ?? [];
  const last = entries.at(-1) ?? null;
  if (!last) return { last, next: null, bot: false };
  const bot = last.source === 'bot';
  const planRounds = !bot && Array.isArray(state?.rounds) ? state.rounds.length : 0;
  const done = Math.max(Number.isInteger(last.round) ? last.round : 0, planRounds);
  const granted = entries.filter((entry) => entry.source === last.source && (entry.reviewer ?? null) === (last.reviewer ?? null) && entry.status === 'granted').length;
  // SHORTCUT: the suggested --max-rounds counts the latest check's reviewer's grants, every one; the rerun counts the
  // configured reviewer's under the policy in force, which a switch of reviewer or policy can make differ by a round.
  return { last, next: done ? Math.max(1, done + 1 - granted) : null, bot };
}

export const readTranscript = (file) => {
  try {
    return typeof file === 'string' && file !== '' ? readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
};

// The deny when the call's repository cannot be told (review-signoff.mjs callRepo): `remotes`, a checkout whose remotes
// name several and a call with no `--repo`; `repo`, a `--repo` that is not one of them written out.
function repoReason(pr, target) {
  const list = target.remotes.join(', ') || 'none';
  const route = `\`aidrian pr extend ${pr ?? '<PR>'} --human approve --repo <owner>/<name>\`, naming the repository the question names`;
  return target.miss === 'remotes'
    ? `${LEAD}, and this checkout's remotes name more than one repository (${list}), so the call must name the one it acts on: ${route}.`
    : `${LEAD}, and its \`--repo\` must name, written out as \`<owner>/<name>\`, one of the repositories this checkout's remotes name (${list}): ${route}.`;
}

// The deny reason for one `aidrian pr extend` call, or null. The answer binds to the repository the call acts on, and the
// record read is that repository's.
function judge(call, project, input) {
  if (call.pr === null) return reason(null, null);
  const target = callRepo(project, call.words);
  if (target.miss === 'remotes' || target.miss === 'repo') return repoReason(call.pr, target);
  let state = null;
  try {
    state = readLocalState(project, call.pr, target.repo ?? undefined);
  } catch {}
  // The check the call names (`--check`), as the command reads it; with none, the latest waiting, and the command
  // refuses a call that names none while two checks wait.
  const pending = (state?.extensions ?? []).filter((entry) => entry.status === 'asking' && (call.check === undefined || checkId(entry) === call.check)).at(-1);
  if (!pending) return noAskReason(call.pr, { ...nextCap(state), several: severalRemotes(project), repo: target.repo });
  const round = pending.round + 1;
  const since = pending.judge?.at ?? pending.decided_at ?? null;
  const why = mismatch(transcriptAnswers(readTranscript(input?.transcript_path)), { pr: call.pr, round, since, repo: target.repo });
  return why === null ? null : reason(call.pr, round, why, target.repo);
}

// The deny reason for `command`, or null. On only inside a project. `input` is the hook payload, for its transcript.
// Each call in a chain is judged against its own pull request's record, and the deny names every call it refuses, so
// one retry can fix them all.
export function check(command, { cwd = process.cwd(), input = {} } = {}) {
  const project = findProject(cwd);
  if (!project) return null;
  const denies = [];
  const entries = walkCommands(command, null);
  const judged = new Set();
  let shellFed = false;
  for (const entry of entries) {
    const { invocation, unread } = entry;
    const hidden = unread !== undefined && /\bpr\s+extend\b[\s\S]*\bapprove\b/u.test(unread) ? reason(null, null, 'it runs in a shell fed text the rule cannot read as commands; run it as its own command') : null;
    if (hidden || aidrianArgs(invocation)) judged.add(entry);
    shellFed ||= Boolean(hidden);
    const call = hidden ? null : extendCall(aidrianArgs(invocation));
    const denied = hidden ?? (call && call.answer !== 'deny' ? judge(call, project, input) : null);
    if (denied && !denies.includes(denied)) denies.push(denied);
  }
  // A command the word pass did not read whose text names an approval, such as an inline node or bun script that
  // imports the CLI: no answer opens it, since the rule cannot tell which call it makes. A shell fed such text is
  // refused above already, and the text it was fed from, as the `echo` of `echo … | bash`, is that same call.
  const text = shellFed ? null : textRefusal(entries, judged, INLINE, (line) => namesCall(line, ['pr', 'extend'], 'pr.mjs') && /\bapprove\b/u.test(line), ROUTE);
  if (text && !denies.includes(text)) denies.push(text);
  return denies.length ? denies.join('\n') : null;
}

const INLINE = reason(null, null, 'it runs in text the rule cannot read as commands, such as an interpreter\'s code or input; run it as its own command');
// The file-tool route a call named only in an interpreter's text opens with (product-feedback-answer.mjs textRoute).
const ROUTE = { text: textRoute('`aidrian pr extend --human approve`', 'it records no approval'), meant: 'record the Human\'s approval' };
