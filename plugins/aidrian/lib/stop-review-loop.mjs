// The review-loop check behind the Stop hook: a main-session turn that opened or updated a draft pull request, under
// config.json `github.reviewLoop` "auto", and ran no review after it. A direct run of a skill such as issue-implement
// ends at the draft and its report, and the turn then stopped there, so the review loop, marking the draft ready, and
// auto-merge never ran. The hook sends the agent back once, to run the loop as the session's own step.
// docs/hooks.md#review-loop-check describes it.
//
// The turn is what lib/transcript-actions.mjs turnActions reads: since the Human's last prompt, so a draft opened before the
// Human wrote, such as before a request to stop, never counts. Pure: the hook passes in the payload and the actions.
// On a host with no transcript, the hook passes the one draft an open `draft_opened` row names as the actions instead
// (scripts/hook-stop.mjs draftStep), so the draft reminder below is the same on every host.
//
// The review step it names comes from the turn when the turn ends on one, and from the payload otherwise, whether a
// transcript was read or not: a settled turn normally ends on a reply, so the turn's last action is a step only where
// turnActions appended one. The payload's step is the one a host with no transcript reader supplies, and the one the
// Stop hook reads from an open `dispatch_owed` row of this session (lib/dispatch-owed.mjs), which is how an obligation
// from an earlier turn reaches a check that reads this turn alone.
//
// A background task of the session's own still running does not hold the check. A turn that relays several task results
// at once is where a draft or a dispatch the same message names slides past, so it is the turn this check exists for,
// and the end of a task discharges no review the turn still owes. The reminder names a running task among the reasons
// to end the turn again instead, and each check sends a turn back at most once (scripts/hook-stop.mjs sentBack).

// The reason's first sentence, by which the Stop hook knows its send-back in the transcript (hook-stop.mjs).
export const REVIEW_LOOP_LEAD = 'This turn opened or updated a draft pull request and ran no review after it.';
const DISPATCH_LEAD = 'The review workflow requested a reviewer for #';
const RUNNING_LEAD = 'The review workflow has an unfinished split review for #';
export const reviewStepFeedback = reason => reason.startsWith(DISPATCH_LEAD) || reason.startsWith(RUNNING_LEAD);

// Whether `reason`, the text of one Stop send-back, told the session about a review step, so the obligation it
// named is on the continuation record now (lib/continuation.mjs recordObligation), whichever source named that step. A host that supplies the step and
// keeps its own "supplied once a turn" map reads this before it commits that map: any of the other checks may win the
// stop instead, and on a host with no transcript nothing re-derives the step from the turn, so a map committed on
// supply alone would drop the obligation for the rest of the turn (opencode/bridge.mjs). Several hooks' reasons reach
// one verdict joined by blank lines, so every line is read, and a combined draft-and-step reason leads with
// REVIEW_LOOP_LEAD.
export const reviewStepTold = (reason) => typeof reason === 'string' &&
  reason.split('\n').some((line) => reviewStepFeedback(line) || line.startsWith(REVIEW_LOOP_LEAD));

// Why the agent is sent back, or null. `actions` is turnActions' result, or null with no transcript to read; `reviewLoop`
// is config.json `github.reviewLoop`; `human` the name config.json `names` gives (docs/config.md#names). Null unless the
// loop is "auto" and a draft action of the turn has no review action of its pull request after it, nor a merge of it:
// a merged pull request owes no review. A merge action's `pr` is 0 for a `gh pr merge` that
// names none (the current branch's), read as none here. A draft and a review are of the same pull request when both name it, or either names none (`pr` null or
// missing): a false send-back costs more than a missed one. The loop's own update after its review, as when it copies
// residuals into the body through pr-write before it marks the draft ready, is no draft action (transcript.mjs
// turnActions), so a draft after a review is a new pull request, or an update of another. The reason names every draft
// still owed, once each, by its number, or as one with no number shown, so its one send-back in the turn asks for each.
const pullOf = (action) => (Number.isSafeInteger(action?.pr) && action.pr > 0 ? action.pr : null);
// Whether `action` is a review step this check can name: the stage, the pull request and the full head a review
// command's own result carries (lib/review-dispatch.mjs reviewEvidence). One test, applied to the turn's last action as
// well as to the step, so a turn that ends on a reply, which every settled turn normally does, no longer shadows a step
// the payload supplies. It weakens no guard: the step is tested exactly as before.
const reviewStep = (action) => pullOf(action) !== null && ['dispatch', 'running'].includes(action.kind)
  && typeof action.head === 'string' && /^[a-f0-9]{40}$/u.test(action.head);
const SETTLES = new Set(['review', 'merge']);
const samePull = (a, b) => a === null || b === null || a === b;
export function reviewLoopOwed(input, actions, { reviewLoop, human = 'the Human', announced = null, siblings = [],
  dispatches = [], earlier = [], announcedDispatch = null, told = null } = {}) {
  if (reviewLoop !== 'auto') return null;
  const draft = draftReminder(actions, human);
  // The turn's own step, when the turn ends on one: turnActions appends it after the actions it folded, so a last
  // action that is no review step means the turn holds none, and the payload's step is read instead.
  // The record governs the obligation and not the source that named it, for the message as well as for the write: a
  // step the turn names again, after a send-back this session already heard for that pull request, stage and head,
  // would otherwise be a second reminder for one obligation. `told` is the caller's read of the same record `announced`
  // writes, so the two cannot disagree; a stop whose caller opened no store passes none, and records and suppresses
  // nothing, as before (scripts/hook-stop.mjs obligations, docs/hooks.md#the-continuation-object).
  //
  // It is asked of each candidate before that candidate may exclude the next source, never after. A step the turn named
  // that the session has already heard of used to win the stop and then end it, so a step the payload carried for
  // another pull request, unseen, went unreported behind it. The turn's step still wins where it is still pending.
  const last = actions?.at(-1);
  const named = reviewStep(last) ? last : null;
  const fromTranscript = named && !told?.(named) ? named : null;
  const step = fromTranscript ?? input.review_evidence;
  if (input.stop_hook_active !== false || !reviewStep(step)) return draft;
  if (told?.(step)) return draft;
  const lead = step.kind === 'running' ? RUNNING_LEAD : DISPATCH_LEAD;
  // The briefs the record names ride a supplied step alone, as the siblings do, so a step the transcript gave names
  // neither: what the record holds for either is the obligation itself, recorded below.
  const issued = fromTranscript ? '' : briefs(dispatches, earlier);
  const reminder = `${lead}${step.pr}. Recheck scope, ownership and the current head against ${step.head}. ` +
    'Continue the existing review only if authorized and still pending on that head. Stop for a pause, cancellation, report-only request, missing owner or approval. Never repeat a dispatch.' +
    // The siblings are the record's wording for a supplied step, so a step the transcript gave names none: the turn it
    // reads is the whole evidence there.
    (fromTranscript ? '' : besides(siblings, step.pr)) + issued;
  // The obligation this reason names is recorded whichever source named it: only a reason this function returns reaches
  // the session, and only this branch names a step, so the record holds exactly what the session was told
  // (lib/continuation.mjs). A step the turn itself named may be the obligation an open `dispatch_owed` row holds, and a
  // reminder that went out unrecorded would come back from that row at the next stop whose turn names no step, against
  // the one send-back an obligation that docs/hooks.md#review-loop-check promises. What the source still decides is the
  // wording: the siblings and the briefs above ride a supplied step alone. The caller records nothing where it opened no
  // store, which is a stop with neither a supplied step nor an owed row (scripts/hook-stop.mjs obligations).
  announced?.(step);
  if (issued) announcedDispatch?.(dispatches);
  return draft ? `${draft} ${reminder}` : reminder;
}

// The sentence naming the obligations the session was told of before this one, or the empty string when there are none
// (lib/continuation.mjs blockedSiblings gives them, oldest first). They are named by number alone, never by head or
// stage: nothing says any of them finished, so the sentence asks for the same recheck instead of calling it open, and
// it is part of a send-back the step of `pr` already earned, so it adds no send-back of its own. Nothing is recorded
// for a sibling: it is in the record already.
function besides(siblings, pr) {
  const numbers = [...new Set(siblings.map(pullOf).filter((each) => each !== null && each !== pr))];
  if (!numbers.length) return '';
  const several = numbers.length > 1;
  const names = numbers.map((each) => `#${each}`);
  return ` This session was told of ${several ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]} earlier` +
    ` and nothing says ${several ? 'any of them' : 'it'} finished, so check ${several ? 'each' : 'it'} the same way` +
    ' before you continue, and dispatch nothing again.';
}

// The sentence naming the briefs this session issued, or the empty string when the payload names no dispatch
// (lib/continuation.mjs pendingDispatches gives them, and earlierDispatches the ones they do not supersede, oldest
// first). Each is named by its child session and the handoff file its brief told it to write, so a parent whose
// compaction dropped the dispatches, or whose host restarted, can read the file of each, tell which brief a newer one
// superseded, and retire that work. A session that dispatched twice before one idle has both named, since the later
// does not retire the earlier one's work. It is part of a send-back the review step of `pr` already earned, so it adds
// no send-back of its own, and only the dispatches this payload brought are recorded: the earlier ones are in the
// record already. A child named twice is one whose brief was replaced by resuming it, which replaces neither the file
// its own launch named nor the work owed at it, so the sentence asks for a fresh child for the replacement work rather
// than letting the parent wait on a file that child can no longer be asked to write.
const sameBrief = (a, b) => a.child === b.child && a.marker === b.marker; // lib/continuation.mjs holds the same rule.
function briefs(dispatches, earlier) {
  if (!Array.isArray(dispatches) || !dispatches.length) return '';
  const all = [...earlier.filter((each) => !dispatches.some((one) => sameBrief(one, each))), ...dispatches];
  const names = all.map((each) => `${each.child} (${each.marker})`);
  const several = names.length > 1;
  const resumed = all.some((each, at) => all.some((one, other) => other !== at && one.child === each.child));
  return ` This session dispatched ${several ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}.` +
    ` Read the handoff file of ${several ? 'each' : 'it'} before you dispatch again, and retire the work a newer brief` +
    ' superseded instead of leaving it running. Dispatch nothing again for work a file there already reports.' +
    (resumed ? ' A child named above more than once was resumed with a newer brief, which replaced neither the handoff' +
      ' file its own launch named nor the work owed at that file, so retire the superseded work by name and give the' +
      ' replacement work a fresh child.' : '');
}

function draftReminder(actions, human) {
  if (!Array.isArray(actions)) return null;
  const owed = actions.filter((action, at) => action?.kind === 'draft'
    && !actions.slice(at + 1).some((later) => SETTLES.has(later?.kind) && samePull(pullOf(later), pullOf(action))));
  if (!owed.length) return null;
  const numbers = [...new Set(owed.map(pullOf).filter((pr) => pr !== null))].map((pr) => `#${pr}`);
  const unnumbered = owed.filter((action) => pullOf(action) === null).length;
  const names = [...numbers, ...(unnumbered ? [unnumbered === 1 ? 'a draft with no number shown' : `${unnumbered} drafts with no number shown`] : [])];
  const several = numbers.length + unnumbered > 1;
  return `${REVIEW_LOOP_LEAD} ${several ? 'The drafts owed a review' : 'The draft owed a review'}: ${names.join(', ')}. ` +
    `config.json \`github.reviewLoop\` is "auto", so run the \`pr-review-loop\` skill on ${several ? 'each' : 'it'} now, as the session's own step and not ` +
    'as a step of the skill that opened it: its last step marks the draft ready as `github.markReady` says and runs ' +
    '`pr-auto-merge`, which merges only when `aidrian pr auto-merge <n> --check` exits 0. ' +
    'End the turn again instead when a skill or agent that runs its own review loop owns the pull request, ' +
    'when no pull request was opened or updated, when a background task of this session is already running the review ' +
    'and its end wakes this session, when the run is stopped on a question only ' +
    `${human} can answer, or when ${human} asked the run to stop at the draft.`;
}
