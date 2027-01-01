// Settled transcript actions for session reports and the Stop checks.
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { gateVerdicts } from './pr-auto-merge-verdicts.mjs';
import { reviewEvidence, reviewPreflight } from './review-dispatch.mjs';
import { readBodyCall, readPrCall } from './rules/github/pr-body.mjs';
import { readWords, switchValue } from './rules/github/review-request.mjs';
import { repoName } from './remotes.mjs';
import { aidrianArgs, isLongOption, lexPipeline, lexSubstitutions, readGit, readInvocation, readShortOptions, walkCommands } from './shell-lex.mjs';
import { openTranscript, textLines } from './transcript-lines.mjs';
import { promptEntry as humanPrompt } from './transcript-prompts.mjs';

export const SHELL_TOOL = 'Bash';
export const READ_TOOL = 'Read';
const LAUNCH_ID = /^[\w-]+$/u;
const BACKGROUND_LINE = /^Command running in background with ID: ([\w-]+)/u;
const idOf = (value) => (typeof value === 'string' && LAUNCH_ID.test(value) ? value : null);

// A draft pull request create and a review run are read from the commands a Bash call runs (shell-lex walkCommands),
// never from its text, so a heredoc body, an `echo`, or a quoted grep pattern that names one is neither.
// A draft create is `gh pr create` (or its alias `gh pr new`) with --draft or -d, as the pull request body rule reads it.
const createsDraft = ({ segment }) => {
  const call = readPrCall(segment);
  return call?.subcommand === 'create' && call.draft;
};

// A pull request update: `gh pr edit`, which a pr-write run uses to publish into a pull request that is open already.
const editsPr = ({ segment }) => readPrCall(segment)?.subcommand === 'edit';

// The pull request a `gh pr edit` command names as its target, or null when it names none (the current branch's) or one
// this cannot read.
const editTarget = ({ segment }) => {
  const target = readPrCall(segment)?.target;
  return target && !target.dynamic ? prNumber(target.text) : null;
};

// Whether a walked command runs a review: `aidrian pr review` or `aidrian pr await-review`, by any path to aidrian.
function runsReview({ invocation }) {
  const words = aidrianArgs(invocation);
  return words?.[0]?.text === 'pr' && ['review', 'await-review'].includes(words[1]?.text);
}

// Whether a walked command sends its standard output to a file, as `aidrian pr review 12 > r.json` does: a `>`, `>>`,
// `>|`, `&>`, or `&>>` redirection with no descriptor or descriptor 1, not a duplication such as `>&2`. Such a review
// prints no JSON into the transcript, so its call is read by the pull request it was given (settleCalls).
const STDOUT_TO_FILE = new Set(['>', '>>', '>|', '&>', '&>>']);
const writesStdout = ({ segment }) => segment.some((token, at) => token.operator && STDOUT_TO_FILE.has(token.text)
  && (token.fd === undefined || token.fd === '1') && Boolean(segment[at + 1]) && !segment[at + 1].fdDup);

// Whether a walked command runs the auto-merge gate, `aidrian pr auto-merge`, by any path to aidrian.
function runsGate({ invocation }) {
  const words = aidrianArgs(invocation);
  return words?.[0]?.text === 'pr' && words[1]?.text === 'auto-merge';
}

// The gate a call's filing route may come from, { pr }, or null: a call that runs one command alone, an
// `aidrian pr auto-merge` with `--check` and `--json` whose standard output goes to no file, so that the result's
// standard output is the gate's and no other command's. `pr` is the pull request it was given, null for none. Any
// other call's output may hold another command's line, which must not choose the filing a send-back recommends.
function routeSource(steps) {
  const [only] = steps;
  if (steps.length !== 1 || !runsGate(only) || writesStdout(only)) return null;
  const words = aidrianArgs(only.invocation).map(({ text }) => text);
  return words.includes('--check') && words.includes('--json') ? { pr: aidrianTarget(only) } : null;
}
// Whether a verdict's route counts: from that one gate, and for the pull request it named. A route that does not is
// dropped, and its refusal kept as one printed plain (unrouted), which leaves a route standing and recommends none.
const routeHolds = (source, { pr }) => source !== null && source.pr === pr;
const unrouted = ({ route, ...verdict }) => ({ ...verdict, plain: true });

// The filing a walked command runs, `aidrian pr file-residuals` or `aidrian pr file-findings`, as its kind, or null.
function filingKind({ invocation }) {
  const words = aidrianArgs(invocation);
  return words?.[0]?.text === 'pr' && ['file-residuals', 'file-findings'].includes(words[1]?.text) ? words[1].text : null;
}
// The repository and residual class a walked filing command names: `security` for `--security`, and `repo` the value
// of its last `--repo`, as remotes.mjs repoName writes it, null when it names none, and undefined when this cannot read
// it, such as a word the shell fills in.
function filingTarget({ invocation }) {
  const words = aidrianArgs(invocation).slice(2);
  let repo = null;
  for (let at = 0; at < words.length; at += 1) {
    const { text } = words[at];
    if (text !== '--repo' && !text.startsWith('--repo=')) continue;
    const value = text === '--repo' ? words[at + 1] : { ...words[at], text: text.slice('--repo='.length) };
    if (text === '--repo') at += 1;
    repo = value && !value.dynamic ? repoName(value.text) ?? undefined : undefined;
  }
  return { security: words.some(({ text }) => text === '--security'), repo };
}

// Whether a walked command is a `git push` that updates a remote: git's subcommand, past its global options, so
// `git log -- push` is none, and neither is one that only prints, a global such as `git --version push` (EXITING_GLOBALS),
// or a push run with `--dry-run`, `-n`, or `--help`. PUSH_VALUES are the push options whose value is the next word.
const EXITING_GLOBALS = new Set(['--version', '-v', '--help', '-h', '--html-path', '--man-path', '--info-path']);
const PUSH_VALUES = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const SHORT_PUSH_VALUES = new Set(['-o']);
function pushes({ segment }) {
  const git = readGit(segment);
  if (git?.subcommand !== 'push' || git.globals.some(({ text }) => EXITING_GLOBALS.has(text))) return false;
  for (let at = 0; at < git.rest.length; at += 1) {
    const { text } = git.rest[at];
    if (text === '--') break;
    if (text.startsWith('--')) {
      if (isLongOption(text, '--dry-run', '--dr') || isLongOption(text, '--help', '--h')) return false;
      if (PUSH_VALUES.has(text)) at += 1;
    } else if (text.startsWith('-') && text.length > 1) {
      const { options, value } = readShortOptions(text, SHORT_PUSH_VALUES);
      if (options.includes('-n') || options.includes('-h')) return false;
      if (value?.attached === null) at += 1;
    }
  }
  return true;
}

// Whether a command line's exit shows that each command it runs ran and succeeded: one command, or commands joined by
// `&&` alone, perhaps ended by `;` or a newline, with no command substitution, subshell, negation, pipe, background `&`,
// nested shell, or command the lexer marks `uncertain`, such as `command -v git push` or `flock -n -E 0`, which can
// succeed without running it. Under `||`, `;`, or a pipe, a later command decides the exit, so a filing or push that failed or never
// ran can still end in success: such a line credits none (callActions).
const DIRECTORY_CHANGES = new Set(['cd', 'pushd', 'popd']);
function settlesEach(command, steps) {
  try {
    const { segments, separators } = lexPipeline(command);
    // The walk leaves directory changes out, and adds what a substitution or nested shell runs: any other count is one.
    const run = segments.filter((segment) => !DIRECTORY_CHANGES.has(readInvocation(segment).program));
    if (lexSubstitutions(command).length || steps.length !== run.length) return false;
    const last = separators.length - 1;
    return separators.every((separator, at) => separator === '&&' || (at === last && [null, ';', '\n'].includes(separator)))
      && segments.every((segment) => !segment.some((token) => token.paren))
      && steps.every(({ invocation }) => !invocation.negated && !invocation.uncertain);
  } catch {
    return false;
  }
}

// The pull request number a word names, as `12`, `#12`, or a pull request URL; null for any other word.
const PR_ARGUMENT = /^(?:#?(\d+)|https?:\/\/\S+\/pull\/(\d+)\/?)$/u;
const prNumber = (text) => {
  const named = PR_ARGUMENT.exec(text);
  return named ? Number(named[1] ?? named[2]) : null;
};

// The pull request an `aidrian pr <subcommand>` command was given: the value of its last `--pr`, as pr-await-review.mjs
// parseArgs keeps, else its first word after the subcommand that is neither a flag nor the value of one; null when it
// names none or one this cannot read, such as a dynamic word. VALUE_OPTIONS are the options `aidrian pr review`
// (review/run.mjs) and `aidrian pr await-review` read a value for, so `--timeout-sec 60 41` names 41, and those of
// `aidrian pr file-residuals` (review/residual-filed.mjs), so `--issue 12 1450` names 1450.
const VALUE_OPTIONS = new Set(['--repo', '--reviewer', '--timeout-sec', '--interval-sec', '--max-rounds', '--head', '--quota-fallback', '--issue', '--judge', '--verdict-file']);
const wordPull = (token) => (token && !token.dynamic ? prNumber(token.text) : null);
function aidrianTarget({ invocation }) {
  const words = aidrianArgs(invocation).slice(2);
  let positional;
  let flagged;
  for (let at = 0; at < words.length; at += 1) {
    const token = words[at];
    if (token.text === '--pr') {
      flagged = words[at + 1] ?? null;
      at += 1;
    } else if (VALUE_OPTIONS.has(token.text)) at += 1;
    else if (positional === undefined && (token.dynamic || !token.text.startsWith('-'))) positional = token;
  }
  return wordPull(flagged !== undefined ? flagged : positional);
}

// The pull request a `gh pr merge` command that merges names: its number, or 0 for one it names none of (the current
// branch's) or one this cannot read, such as a branch or a dynamic word; null for any other command, and for the forms
// that merge nothing: its help, and `--auto` or `--disable-auto`, which only turn auto-merge on or off.
function mergeTarget({ segment, invocation }) {
  const call = readBodyCall(segment);
  if (call?.noun !== 'pr' || call.subcommand !== 'merge' || call.help || togglesAutoMerge(invocation.args)) return null;
  return (call.target && !call.target.dynamic ? prNumber(call.target.text) : null) ?? 0;
}

// The `gh pr merge` options that take the next word as their value, which is then no option.
const MERGE_VALUES = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-R', '--repo']);
// Whether a `gh pr merge` command's words may turn auto-merge on or off: the last `--auto` or the last `--disable-auto`
// is on, so `--auto --auto=false` is a merge, or a word the shell fills in makes it unknown (switchValue). A toggle clears
// no refusal, so a merge read as one only leaves a refusal standing.
function togglesAutoMerge(args) {
  const { flags } = readWords(args, MERGE_VALUES);
  return ['--auto', '--disable-auto'].some((name) => switchValue(args, flags, name) !== false);
}

// The commands a Bash command line runs that pass `test`; none for a line the lexer cannot read.
const matching = (command, test) => {
  try {
    return walkCommands(command, null).filter(test);
  } catch {
    return [];
  }
};
// Whether any command a Bash command line runs passes `test`.
const runs = (command, test) => matching(command, test).length > 0;

// A review round's own steps, as the health report counts them: the pr-review-loop and pr-review skills, and the commands
// that run a review.
const REVIEW_SKILLS = new Set(['pr-review-loop', 'pr-review']);
// The review the review-loop check asks for: the pr-review-loop skill, and the commands that run a review. A pr-review run
// is the integration review issue-implement runs before its report, and the loop it owes still follows it.
const LOOP_SKILL = 'pr-review-loop';
// A slash command as the host writes it into the user's turn. Only one that names this plugin's skill counts as a
// skill run: the others are the host's own commands, such as clearing the conversation.
const COMMAND_NAME = /<command-name>\/?([\w:.-]+)<\/command-name>/gu;
let pluginSkills;
const isPluginSkill = (name) => {
  try {
    pluginSkills ??= new Set(readdirSync(path.join(import.meta.dirname, '..', 'skills')));
  } catch {
    pluginSkills = new Set();
  }
  return pluginSkills.has(name.split(':').at(-1));
};
const PR_URL = /\/pull\/\d+/u;
const PR_URLS = /\/pull\/(\d+)/gu;
// The pull request numbers a command's output names by URL, as `gh pr create` and `gh pr edit` print it.
const urlPulls = (output) => [...output.matchAll(PR_URLS)].map((match) => Number(match[1]));
// The one pull request `pulls` names, or null for none, several, or one unknown (null).
const onePull = (pulls) => {
  const known = new Set(pulls);
  return known.size === 1 && !known.has(null) ? [...known][0] : null;
};
// The pull request a skill's arguments name first, as `40 --await-codex`; null when its first word that is no flag names
// none.
const argsPull = (args) => {
  const word = typeof args === 'string' ? args.trim().split(/\s+/u).find((each) => each && !each.startsWith('-')) : undefined;
  return word ? prNumber(word) : null;
};
// What shows a review command ran: the one JSON object `aidrian pr review` and `aidrian pr await-review` print, which
// opens with its `status`, one of these, and the pull request's `pr` (lib/review/run.mjs EXIT and `finish`, which
// lib/review/step.mjs and lib/review/stages.mjs call, and lib/pr-await-review.mjs `result`; test/transcript.test.mjs holds the list to their source). An exit code cannot show
// it: it is the whole line's, and `false && aidrian pr review 12` ends `Exit code 1` with no review run.
export const REVIEW_OUTPUT_STATUSES = Object.freeze([
  'dispatch', 'running', 'fix_required', 'received', 'none_needed', 'human_required', 'timed_out', 'checks_pending',
  'blocked_quota', 'round_limit', 'unsatisfied', 'incomplete', 'stuck', 'too_large', 'already_present', 'no_reviewer',
  'review_required', 'extension_check', 'extension_ask',
]);
const REVIEW_STATUS_SET = new Set(REVIEW_OUTPUT_STATUSES);
const REVIEW_OUTPUT = /"status"\s*:\s*"([a-z_]+)"\s*,\s*"pr"\s*:\s*(\d+|null)\b/gu;
// Whether a Bash call's result holds a review command's output. The command's own text is taken out first: a hook's
// refusal or a permission denial quotes it, and a quoted command is no output.
// A call's output without the lines that quote its command, as a hook's refusal or a permission denial does, dropped
// whole: a line that holds the whole command or its first line, which a denial prefixes, and a line that is, trimmed,
// another line of the command. Those others must match whole: a short one, such as `fi` or `}`, is part of many lines.
const withoutCommand = (output, command) => {
  const [first, ...rest] = command.split('\n').map((line) => line.trim());
  const held = [command, first].filter(Boolean);
  const whole = new Set(rest.filter(Boolean));
  return output.split('\n').filter((line) => !held.some((part) => line.includes(part)) && !whole.has(line.trim())).join('\n');
};
// The pull requests of the review objects a call printed, null for one whose `pr` is null; none when it printed none.
const printedReviews = (output, command) => [...withoutCommand(output, command).matchAll(REVIEW_OUTPUT)]
  .filter((match) => REVIEW_STATUS_SET.has(match[1])).map((match) => (match[2] === 'null' ? null : Number(match[2])));

// The pull requests a merge call that ran merged: each target it named, and for a merge that named none, the number gh
// printed in its `merged pull request <repo>#<n>` line, or null, a pull request it cannot tell, when it printed none:
// gh prints that line on a terminal only.
const MERGED_LINE = /merged pull request (?:[\w.-]+\/[\w.-]+)?#(\d+)/giu;
function mergedPulls(targets, output) {
  const merged = targets.flatMap((target) => {
    if (target > 0) return [target];
    const printed = [...output.matchAll(MERGED_LINE)].map((match) => Number(match[1]));
    return printed.length ? printed : [null];
  });
  return [...new Set(merged)];
}

const resultText = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n') : '';

// What a tool call does that sessionActions or turnActions counts, or null:
// { skill, review, loop, draft, edit, reviews, edits, gates, merges }. `loop` is a review the review-loop check counts:
// a pr-review-loop Skill call, with `loopPull` the pull request its arguments name, or a review command. `reviews`,
// `edits`, `gates`, and `merges` are the targets of its `aidrian pr review` or `await-review`, `gh pr edit`,
// `aidrian pr auto-merge`, and `gh pr merge` commands, null for one it cannot read.
function actionOf(block) {
  if (block.name === 'Skill' && typeof block.input?.skill === 'string') {
    const skill = block.input.skill.replace(/^\//u, '');
    const loop = baseName(skill) === LOOP_SKILL;
    return {
      skill, review: REVIEW_SKILLS.has(baseName(skill)), loop, loopPull: loop ? argsPull(block.input.args) : null, draft: false, edit: false,
      reviews: [], filed: [], edits: [], gates: [], merges: [], filings: [], pushedAt: [], gatesAt: [], settles: false, routeSource: null,
    };
  }
  if (block.name !== SHELL_TOOL || typeof block.input?.command !== 'string') return null;
  // Quotes or escapes can spell an executable without its contiguous name. Those and aidrianArgs' script form
  // (node, nodejs or bun running cli.mjs) still go through the lexer.
  if (!/gh|aidrian|cli\.mjs|push|['"\\]/u.test(block.input.command)) return null;
  const reviews = matching(block.input.command, runsReview).map(aidrianTarget);
  const filed = matching(block.input.command, (walked) => runsReview(walked) && writesStdout(walked)).map(aidrianTarget);
  const draft = runs(block.input.command, createsDraft);
  const edits = matching(block.input.command, editsPr).map(editTarget);
  const gates = matching(block.input.command, runsGate).map(aidrianTarget);
  const merges = matching(block.input.command, (walked) => mergeTarget(walked) !== null).map(mergeTarget);
  // Filings, pushes, and gates by where each runs in the line (`at`, its place among the walked commands), so a push
  // before a gate in one call is read before that gate's verdict (callActions).
  const steps = matching(block.input.command, () => true);
  const filings = steps.flatMap((walked, at) => {
    const kind = filingKind(walked);
    return kind ? [{ kind, pr: aidrianTarget(walked), ...filingTarget(walked), at }] : [];
  });
  const pushedAt = steps.flatMap((walked, at) => (pushes(walked) ? [at] : []));
  const gatesAt = steps.flatMap((walked, at) => (runsGate(walked) ? [at] : []));
  const review = reviews.length > 0;
  const edit = edits.length > 0;
  return review || draft || edit || gates.length || merges.length || filings.length || pushedAt.length
    ? {
      skill: null, review, loop: review, loopPull: null, draft, edit, reviews, filed, edits, gates, merges, filings, pushedAt, gatesAt,
      settles: settlesEach(block.input.command, steps), routeSource: routeSource(steps), command: block.input.command,
    }
    : null;
}

// What a session did that the health report judges, over its transcripts: { skills, drafts_opened, review_runs }.
// A tool call counts only by its result, matched by id, because a hook or the permissions can refuse it after the
// call is written: a call with no id, or with no result, as in a session cut off mid-call, counts nowhere.
// - `skills`, sorted, are the skills a Skill call ran, whose result is not an error, and the slash commands typed in the
//   user's turn that name this plugin's skill. A slash command has no tool result: the host ran it before the turn.
// - `drafts_opened` counts the draft pull request creates whose result is not an error and names a pull request URL.
// - `review_runs` counts the review skills run, as `skills` reads them, and the Bash calls that run `aidrian pr review`
//   or `aidrian pr await-review` whose result holds that command's JSON output, error or not: the exit is the whole
//   line's, so `aidrian pr review 12; test -f x` can fail after a review ran and `false && aidrian pr review 12` with none.
//   A call that sends a review command's output to a file (`> r.json`) counts once its result settles, as it prints none.
// A call a forked subagent's transcript repeats counts once, by its id. Names and counts only: no command or output
// leaves this function.
export function sessionActions(texts) {
  const skills = new Set();
  const commandReviews = new Set();
  const calls = new Map();
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const entry = parseLine(line);
      for (const skill of typedSkills(entry)) {
        skills.add(skill);
        if (REVIEW_SKILLS.has(baseName(skill))) commandReviews.add(entry.uuid ?? line);
      }
      settleCalls(entry, calls);
    }
  }
  const all = [...calls.values()];
  for (const call of all) if (call.skill && call.ran) skills.add(call.skill);
  return {
    skills: [...skills].sort(),
    drafts_opened: all.filter((call) => call.opened).length,
    review_runs: commandReviews.size + all.filter((call) => call.reviewed).length,
  };
}

const baseName = (skill) => skill.split(':').at(-1);

// This plugin's skills a slash command typed in a user entry names, as [{ skill, args }]; none for any other entry. Only
// the entry's string or text blocks are read, so a tool result that quotes a command is none. `args` is the entry's
// `<command-args>` text when it names one skill, else empty.
const COMMAND_ARGS = /<command-args>([^<]*)<\/command-args>/u;
function typedRuns(entry) {
  if (entry?.type !== 'user') return [];
  const content = entry.message?.content;
  const typed = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n') : '';
  const skills = [...typed.matchAll(COMMAND_NAME)].map((match) => match[1]).filter(isPluginSkill);
  const args = skills.length === 1 ? COMMAND_ARGS.exec(typed)?.[1] ?? '' : '';
  return skills.map((skill) => ({ skill, args }));
}
export const typedSkills = (entry) => typedRuns(entry).map(({ skill }) => skill);

// Reads one entry's tool calls and results into `calls`, as sessionActions counts them: a call actionOf counts is added
// under its id, once, and a result settles the call of its id. `ran` is a result that is no error, `opened` a draft
// create's such result that names a pull request URL, and `reviewed` a review skill that ran or a review command whose
// result printed its JSON or sent it to a file. `pull` is the pull request a draft create or edit that ran names: an edit's target, else the
// one URL its output names; null when that is none or several. `looped` are the pull requests a review the review-loop
// check counts reviewed, null for one unknown: a pr-review-loop run's argument, or the `pr` of each object a review
// command printed, else its target. `verdicts` are what a gate call printed (callVerdicts). `merged` are the pull
// requests a merge call merged, when its result is no error. Returns the calls a result settled in this entry, in order.
function settleCalls(entry, calls) {
  const settled = [];
  const content = entry?.message?.content;
  if (!Array.isArray(content)) return settled;
  for (const block of content) {
    if (block?.type === 'tool_use' && typeof block.id === 'string' && !calls.has(block.id)) {
      const action = actionOf(block);
      if (action) calls.set(block.id, { ...action, ran: false, opened: false, reviewed: false, pull: null, looped: [], verdicts: [], merged: [] });
    }
    const call = block?.type === 'tool_result' ? calls.get(block.tool_use_id) : undefined;
    if (!call) continue;
    const output = resultText(block.content);
    if (block.is_error !== true) {
      call.ran = true;
      if (call.draft && PR_URL.test(output)) call.opened = true;
      const named = call.edits.filter((target) => target !== null);
      // SHORTCUT: a call that publishes several pull requests prints several URLs and reads as one draft of no known
      // pull request, which matches any review, so it can only skip a send-back; one call publishing several is
      // contrived. Reading one draft per URL would replace it.
      call.pull = named.length && named.length === call.edits.length ? onePull(named) : onePull(urlPulls(output));
    }
    const printed = call.skill ? [] : printedReviews(output, call.command);
    // A review that sends its JSON to a file (`> r.json`) prints none, so it counts only when the call ended with no
    // error, or with an exit that waits on the Human (HUMAN_EXITS). Any other nonzero exit, a review step that stopped
    // (extension_check exits 10, review_required 5) or a shell that could not open the file, leaves the turn a step to
    // run, and a send-back then is right.
    // SHORTCUT: the exit is the whole line's, so a review the line skipped counts when the line ends with no error, as in
    // `false && aidrian pr review 12 > f; true`, and one a later failing command follows does not. Such lines are rare.
    // A call the host runs in the background, asked for or moved there at its timeout, has the launch as its result, no
    // error whatever the command does after it: it settles no review sent to a file and no merge, as nothing shows how it
    // ended. The structured result's `backgroundTaskId` marks it, as launchedTaskIds reads it, or the host's launch line.
    const backgrounded = idOf(entry.toolUseResult?.backgroundTaskId) !== null || BACKGROUND_LINE.test(output);
    call.backgrounded ||= backgrounded;
    const filed = call.filed.length && !backgrounded && (block.is_error !== true || HUMAN_EXITS.has(exitOf(output))) ? call.filed : [];
    call.reviewed ||= call.review && (call.skill ? call.ran : printed.length > 0 || filed.length > 0);
    if (call.loop && call.skill && call.ran) call.looped = [call.loopPull];
    else if (call.loop && (printed.length || filed.length)) {
      call.looped = [...new Set([...(printed.length ? loopedPulls(printed, call.reviews) : []), ...filed])];
    }
    if (call.gates.length) {
      call.verdicts = callVerdicts(gateVerdicts(withoutCommand(output, call.command)), call.gates)
        .map((verdict) => (verdict.route && !routeHolds(call.routeSource, verdict) ? unrouted(verdict) : verdict));
    }
    // SHORTCUT: a call whose result is no error counts each merge command in it as run, even one a shell expression
    // skipped, as in `false && gh pr merge 12 || true`. It can only clear a refusal, never raise one, and such a line
    // is contrived; reading which command ran would need its own output, which gh prints only on a terminal.
    if (call.merges.length && block.is_error !== true && !backgrounded) call.merged = mergedPulls(call.merges, output);
    settled.push(call);
  }
  return settled;
}

// What one shell call did, for a hook that sees the call and has no transcript to fold it from:
// `{ draft, opened, pull, reviewed }`, or null for a call that does neither. `draft` is a draft `gh pr create` that is
// no preview (`--dry-run`), no help and no browser handoff (`--web`), and ended with no error as far as the host says (unknown reads as none);
// `opened` whether its output links a pull request, and `pull` that pull request. `reviewed` are the review results an
// `aidrian pr review` or `aidrian pr await-review` printed, each `{ repo, pr }` as the result itself prints them: a
// review whose output went elsewhere prints none and settles nothing, and no merge ever settles a draft.
// A call holding a create beside a printed review, or more than one of either, is null: its one output cannot say which
// command did what, and a missed reminder costs less than a wrong one.
const PRINTED_REVIEW = /"status"\s*:\s*"([a-z_]+)"\s*,\s*"pr"\s*:\s*(\d+)\s*,\s*"repo"\s*:\s*"([^"\s]+)"/gu;
const createsOpening = ({ segment }) => {
  const call = readPrCall(segment);
  return call?.subcommand === 'create' && call.draft && !call.dryRun && !call.help && !call.web;
};
export function shellCall(command, output, { error = false } = {}) {
  const creates = matching(command, createsOpening).length;
  const reviewing = matching(command, runsReview).length;
  const reviewed = reviewing ? [...withoutCommand(output ?? '', command).matchAll(PRINTED_REVIEW)]
    .filter((match) => REVIEW_STATUS_SET.has(match[1])).map((match) => ({ repo: match[3], pr: Number(match[2]) })) : [];
  const relevant = creates + (reviewed.length ? reviewing : 0);
  if (relevant !== 1) return null;
  const opened = creates === 1 && !error && PR_URL.test(output ?? '');
  return { draft: creates === 1 && !error, opened, pull: opened ? onePull(urlPulls(output)) : null, reviewed };
}

// The merge hand-back actions of one shell call, for a hook that sees the call and has no transcript to fold it from:
// callActions of the call, settled as the transcript fold settles it, or [] for a call that holds none. Its gate
// verdicts are what the output printed, whatever `error` says; its filings, pushes and merges count only when `error` is
// false, so the default credits none and a caller that cannot show the call succeeded leaves the reminder standing.
// One reading a call: there is no second parser and no second settle, only the fold's own over one synthetic pair.
// SHORTCUT: the pair carries no structured result, so only BACKGROUND_LINE, Claude Code's own launch line, can mark the
// call backgrounded; a host that calls this prints no such line, and a call it saw not finish reads as an error anyway.
const SHELL_CALL_ID = 'shell';
export function shellActions(command, output, { error = true } = {}) {
  if (typeof command !== 'string') return [];
  const entry = { message: { content: [
    { type: 'tool_use', id: SHELL_CALL_ID, name: SHELL_TOOL, input: { command } },
    { type: 'tool_result', tool_use_id: SHELL_CALL_ID, content: output ?? '', is_error: error === true },
  ] } };
  // Accepted residual: the merge credit is the whole call's exit, by settleCalls' SHORTCUT, so a fallback that succeeds,
  // as in `gh pr merge 12 || echo failed`, clears a refusal the failed merge left; it can only clear, never raise, one.
  const [call] = settleCalls(entry, new Map());
  return call ? callActions(call) : [];
}

// The exits of a review that stopped on a question only the Human answers: human_required (9) and extension_ask (11)
// in review/run.mjs EXIT, which test/transcript.test.mjs checks them against. exitOf reads the `Exit code <n>` line
// Claude Code starts a failed Bash result with, or null.
export const HUMAN_EXITS = new Set([9, 11]);
const exitOf = (output) => {
  const code = /^Exit code (\d+)/u.exec(output);
  return code ? Number(code[1]) : null;
};

// The pull requests a review call reviewed: those its printed objects name, else the one its commands were given, else
// one unknown (null).
function loopedPulls(printed, targets) {
  const named = [...new Set(printed.filter((pr) => pr !== null))];
  if (named.length) return named;
  return [onePull(targets)];
}

// The verdicts of a gate call that count, in order, read from its output without the lines that quote the command,
// error or not, since a refusal exits 1. A gate prints at most one verdict, and the gates run in the order the call
// names them, so each verdict belongs to the next gate that could print it: one given its pull request, or one given
// none, which reads the current branch's. Gates that never ran print none, as in `aidrian pr auto-merge 57 && aidrian
// pr auto-merge 58`, where the first refusal exits 1 and the second gate never runs: fewer verdicts than gates count,
// and a refusal is never dropped for the gates after it. Two gates on one pull request, a retry, print two verdicts,
// and the later one stands where they are read. A verdict no gate is left for is another command's: one for a pull
// request no gate names is dropped alone; one a gate could have printed leaves which is genuine unknown, so that pull
// request's verdicts are dropped, and with a gate given none, every verdict is. A path that quotes the command drops
// its line. Each verdict counted carries `gate`, the index in `gates` of the gate that printed it.
function callVerdicts(read, gates) {
  const counted = [];
  const extra = [];
  let next = 0;
  for (const verdict of read) {
    const at = gates.findIndex((target, index) => index >= next && (target === null || target === verdict.pr));
    if (at === -1) {
      extra.push(verdict);
      continue;
    }
    counted.push({ ...verdict, gate: at });
    next = at + 1;
  }
  if (!extra.length) return counted;
  if (gates.includes(null)) return [];
  const unknown = new Set(extra.map(({ pr }) => pr).filter((pr) => gates.includes(pr)));
  return counted.filter(({ pr }) => !unknown.has(pr));
}

// The skills whose run opens or updates a pull request through a draft create or `gh pr edit`.
const DRAFT_SKILLS = new Set(['pr-write']);

// A prompt the Human wrote: a user entry names.mjs reads as a prompt, not the host's own (isMeta), a subagent's
// (isSidechain), or a compaction summary, with no origin or a human one; or a message the Human typed while the agent
// worked, which Claude Code writes as a `queued_command` attachment with no user entry (rules/review-extend.mjs names the
// shape). A task notification marked as such is none. The reading is broad on purpose: a boundary it misses can only
// send a turn back wrongly, while an extra one only narrows the turn, which keeps the check silent.

// The start of the text Claude Code writes into the transcript when a Stop hook sends a turn back: a `user` entry marked
// isMeta, `Stop hook feedback:` then each blocking hook's command in brackets and its reason.
export const SENT_BACK = 'Stop hook feedback:';
// What the host writes before a hook's reason in a send-back: the hook's command in brackets.
const HOOK_PREFIX = /^\[.*?\]: /u;

// The lines of a send-back's text, each as a reason starts: after `Stop hook feedback:` on its first line and after the
// `[<command>]: ` the host writes before a hook's reason, when it does. A check's reason is one line, so a check's lead
// at the start of one marks its send-back, and a lead inside a reason, as in a path it quotes, is data.
export const sentBackLines = (text) => text.split('\n')
  .map((line) => (line.startsWith(SENT_BACK) ? line.slice(SENT_BACK.length).trimStart() : line).replace(HOOK_PREFIX, ''));

// Unlike draft settlement, a typed invocation needs the entire prompt and
// the corresponding injected body. Quoted command tags alone are not a load.
const TYPED_LOOP = /^<command-message>aidrian:pr-review-loop<\/command-message>\s*<command-name>\/aidrian:pr-review-loop<\/command-name>(?:\s*<command-args>[^<]*<\/command-args>)?$/u;
function typedLoop(entry, runs) {
  if (runs.length !== 1 || runs[0].skill !== 'aidrian:pr-review-loop' || !humanPrompt(entry) ||
      !TYPED_LOOP.test(resultText(entry.message.content).trim())) return null;
  const args = runs[0].args.trim().split(/\s+/u).filter(Boolean);
  const flag = args.indexOf('--await-codex');
  if (flag !== -1) args.splice(flag, 1);
  if (!args.length) return { pr: null };
  const pr = prNumber(args[0]);
  return args.length === 1 && pr ? { pr } : null;
}

const injectedSkill = entry => /^Base directory for this skill: .*\/([^/\r\n]+)(?:\r?\n|$)/u.exec(resultText(entry.message?.content))?.[1];

// A loaded loop and its last completed command must belong to this prompt.
// Drop ambiguous parallel calls, questions, delegation and compaction boundaries.
function reviewTracker() {
  const ids = new Set();
  let loaded = false;
  let target = null;
  let body;
  let tool;
  let pending = null;
  return (entry, runs) => {
    const compact = entry.isCompactSummary || entry.subtype === 'compact_boundary';
    if (compact || entry.isMeta) {
      loaded = !compact && entry.type === 'user' && !!body && injectedSkill(entry) === body;
      body = null;
      tool = pending = null;
      return null;
    }
    const typed = typedLoop(entry, runs);
    if (typed) {
      target = typed.pr;
      body = LOOP_SKILL;
      return null;
    }
    if (entry.message?.stop_reason === 'end_turn') {
      loaded = false;
      body = null;
    }
    const blocks = entry.message?.content;
    if (!Array.isArray(blocks)) return pending;
    for (const block of blocks) {
      if (block?.type === 'tool_use') {
        body = null;
        pending = null;
        const ambiguous = tool || ids.has(block.id);
        if (ambiguous || !['Skill', SHELL_TOOL, READ_TOOL].includes(block.name)) loaded = false;
        tool = ambiguous ? null : block;
        ids.add(block.id);
      }
      if (block?.type !== 'tool_result') continue;
      const call = tool;
      tool = pending = null;
      body = null;
      if (!call?.id || call.id !== block.tool_use_id || block.is_error || entry.toolUseResult?.backgroundTaskId) {
        loaded = false;
      } else if (call.name === 'Skill') {
        const name = call.input?.skill;
        const skill = typeof name === 'string' && name.startsWith('aidrian:') && name.slice('aidrian:'.length);
        loaded = skill === LOOP_SKILL || (loaded && reviewPreflight(skill));
        if (skill === LOOP_SKILL) target = argsPull(call.input.args);
        if (loaded) body = skill;
      } else if (loaded && call.name === SHELL_TOOL && typeof call.input?.command === 'string') {
        pending = reviewEvidence(call.input.command, resultText(block.content));
        if (target !== null && pending?.pr !== target) pending = null;
      }
    }
    return pending;
  };
}

// What the main session did since the Human's last prompt, in transcript order: { kind: 'draft' | 'review', pr },
// { kind: 'gate', pr, path, plain?, route? }, { kind: 'merge', pr }, { kind: 'filing', filing, pr, security, repo },
// { kind: 'push' },
// { kind: 'reply', text }, and { kind: 'sent-back', text }, or the
// whole transcript's with no such prompt. A `pr` of null is a pull request the transcript does not name.
// A draft is a draft create that opened a pull request, the one its URL names, or a `gh pr edit` that ran after a
// pr-write run (a Skill call that ran, or a typed command), of the pull request its target or its printed URL names,
// with no review of that pull request earlier in the turn: a pr-write run that published nothing, such as one stopped on
// a failed check, is none, and an update of a pull request reviewed earlier in the turn is the loop's own, as when it
// copies residuals into the body, even when the turn started at the loop on an earlier turn's pull request. A draft
// create after a review still counts, and so does an edit of another pull request. A review is a pr-review-loop run, a
// Skill call that ran or a typed command, of the pull request its first argument names, or an `aidrian pr review` or
// `aidrian pr await-review` call that printed its JSON, of each pull request it printed, else the one it was given, or
// one that wrote its JSON to a file (`> r.json`), of the one it was given;
// a pr-review run is none. A review and a draft are of the same pull request when they name it, or either names none.
// A call counts only by its result, as in sessionActions. A gate is one verdict an `aidrian pr auto-merge` call printed
// (settleCalls): a call that printed none, such as an error exit, is none. A merge is a pull request a `gh pr merge`
// call that ran merged, one with no help, `--auto`, or `--disable-auto`.
// A reply is the text of an assistant message, for the merge hand-back check to find an item an earlier report of the
// turn gave. A sent-back is the text of a Stop hook's send-back (SENT_BACK), for the stop hook to tell which of its
// checks already sent the turn back, and for the merge hand-back check to ask once per refusal. A subagent's entries are skipped. The stop hook's review-loop check reads it
// (stop-review-loop.mjs), its merge hand-back check the gates, merges, and replies (stop-handback.mjs mergeHandBack), and
// the hook the send-backs. It is read in the hook only: the replies and send-backs are the session's own text, and no
// caller writes them anywhere.
export function turnActions(text) {
  const start = turnStart(textLines(text, { reverse: true }));
  return foldActions(textLines(text, { start }));
}

export function turnActionsFile(file) {
  const reader = typeof file === 'string' ? openTranscript(file) : file;
  try {
    return foldActions(reader.forward(turnStart(reader.reverse())));
  } finally {
    if (typeof file === 'string') reader.close();
  }
}

function turnStart(lines) {
  for (const { line, start } of lines) {
    const entry = parseLine(line);
    if (entry && entry.isSidechain !== true && humanPrompt(entry)) return start;
  }
  return 0;
}

function foldActions(lines) {
  const calls = new Map();
  const actions = [];
  const track = reviewTracker();
  let pending = null;
  let writing = false;
  const reviewed = [];
  let first;
  const review = (pr) => {
    actions.push({ kind: 'review', pr });
    reviewed.push(pr);
  };
  // SHORTCUT: a loop run with no argument is of no known pull request and matches any later pr-write edit, and an edit
  // of no known pull request matches any review, so an update of another pull request after them is read as the loop's
  // own. It can only skip a send-back, which costs less than a false one; resolving the loop's pull request from the
  // branch would replace it.
  const reviewedBefore = (pr) => reviewed.some((each) => each === null || pr === null || each === pr);
  for (const { line } of lines) {
    const entry = parseLine(line);
    if (!entry || entry.isSidechain === true) continue;
    first ??= entry;
    const runs = typedRuns(entry);
    pending = track(entry, runs);
    if (entry.type === 'user' && entry.isMeta === true) {
      const text = resultText(entry.message?.content);
      if (text.startsWith(SENT_BACK)) actions.push({ kind: 'sent-back', text });
    }
    if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) actions.push({ kind: 'reply', text: block.text });
      }
    }
    for (const { skill, args } of runs) {
      if (DRAFT_SKILLS.has(baseName(skill))) writing = true;
      if (baseName(skill) === LOOP_SKILL) review(argsPull(args));
    }
    for (const call of settleCalls(entry, calls)) {
      if (call.skill && call.ran && DRAFT_SKILLS.has(baseName(call.skill))) writing = true;
      if (call.opened || (writing && call.edit && call.ran && !reviewedBefore(call.pull))) {
        actions.push({ kind: 'draft', pr: call.pull });
        writing = false;
      }
      for (const pr of call.looped) review(pr);
      for (const action of callActions(call)) actions.push(action);
    }
  }
  if (pending && humanPrompt(first)) actions.push(pending);
  return actions;
}

// The hand-back actions of one settled call (settleCalls), in the order the merge hand-back check reads them: its gate
// verdicts, filings, and pushes by where each runs in the line, then a merge per pull request it merged.
// A filing or a push counts only when the call's success shows it ran and succeeded: a call with no error, not
// launched in the background, whose line settlesEach reads. Anything less credits none, so the reminder stays.
// Each comes in line order with the gate verdicts of the call: a push before a gate is no fix after its refusal.
export function callActions(call) {
  const credited = call.ran && !call.skill && !call.backgrounded && call.settles;
  const ordered = [
    ...call.verdicts.map(({ pr, path: file, plain, route, gate }) => ({
      at: call.gatesAt[gate] ?? -1,
      action: { kind: 'gate', pr, path: file, ...(plain ? { plain } : {}), ...(route ? { route } : {}) },
    })),
    ...(credited ? call.filings.map(({ kind, pr, security, repo, at }) => ({ at, action: { kind: 'filing', filing: kind, pr, security, repo } })) : []),
    ...(credited ? call.pushedAt.map((at) => ({ at, action: { kind: 'push' } })) : []),
  ].sort((a, b) => a.at - b.at);
  return [...ordered.map(({ action }) => action), ...call.merged.map((pr) => ({ kind: 'merge', pr }))];
}

function parseLine(line) {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
