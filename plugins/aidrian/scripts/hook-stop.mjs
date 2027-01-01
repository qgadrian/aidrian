// Stop hook: the checks that can send the main session back for one more turn. Claude Code and Codex both run it from
// hooks.json, and both send `stop_hook_active` and `last_assistant_message` (docs/providers/codex.md#hooks).
// - The result hold (lib/project-run-guard.mjs resultHoldReason): the newest session of a project run's issue stops
//   before it recorded the issue's result. It is sent back once to record it, or to go on with the work. It goes first,
//   and holds wherever the session's folder is: its unattended mark names the run's project.
// - The announce check (lib/stop-announce.mjs): the turn's last message announces work the AI is about to start, such
//   as "Starting now unless the Human says otherwise", and stops without starting it. The agent is sent back to do it,
//   or to ask the Human with the question tool, named as the host's model calls it. It goes second: the Human is waiting
//   on that work now, and the session-length reminder records a firing only when it fires, so it fires at the next stop.
// - The review-loop check (lib/stop-review-loop.mjs): under config.json `github.reviewLoop` "auto", the turn opened or
//   updated a draft pull request and ran no review after it, as lib/transcript-actions.mjs turnActions reads the turn since the
//   Human's last prompt. The agent is sent back to run the `pr-review-loop` skill. It comes third: work the run still
//   owes comes before the wording of its report. The draft half folds the transcript where the host has one, and on a
//   host with none reads an open `draft_opened` row of this session that the Bash hook wrote and no `draft_settled` row
//   closed (lib/dispatch-owed.mjs draftObligation), told once through the draft note. The review step
//   reaches it as the payload's `review_evidence`, which a host with no transcript reader supplies from the turn's own
//   step, or, where the payload carries none, from an open `dispatch_owed` row of this session (lib/dispatch-owed.mjs):
//   the row `aidrian pr review` minted before it printed a dispatch step, which no later `dispatch` row of the
//   session's main thread closed, which is how an obligation from an earlier turn reaches a check that folds this turn
//   alone. On every host, a turn that ends on its own review step uses that step instead. The continuation object
//   (lib/continuation.mjs) records each obligation this check names, so the same evidence after the host's process
//   restarted, or an unchanged log at the next stop, sends the turn
//   back no second time. A check before this one in the order ends the turn without consuming the obligation.
//   Such a host also supplies the dispatches it made as `dispatch_evidence`, each the child session and the handoff
//   file its brief named, and the same send-back names them and the briefs issued before them, so a session whose
//   compaction or whose host's restart dropped the dispatches can still read each file and retire the work a newer
//   brief superseded. Several reach one idle, because a session may dispatch twice before it settles.
// - The judge-brief check (lib/stop-judge-brief.mjs): under config.json `github.judgeBrief` "on", the default, an open
//   `judge_brief` row of this session names a pull request head whose one judge the session reserved with
//   `aidrian pr file-residuals <PR> --brief` and whose dispatch the log does not hold (lib/dispatch-owed.mjs
//   judgeBriefObligation). It rests on that row existing, so in a project run's confined issue session, where the
//   command writes none and the hook before the Agent call writes it at the dispatch instead
//   (lib/review/judge-row.mjs), a brief printed and never dispatched leaves nothing to read and this check is silent;
//   the floor still proves no judge there (docs/hooks.md#judge-brief-check).
//   The agent is sent back once to recheck the review record and dispatch that judge with the
//   printed brief's own prompt, never re-rendered and never a second judge, or to end the turn again. It comes fourth,
//   after the review-loop check and before the merge hand-back check: both are work the run still owes, and when both
//   are owed the earlier workflow step is named first, with this one following at the next stop. Its switch is asked
//   before the log is read, the store is opened or git is called, so with "off" this check reads nothing; the
//   review-loop check still reads the same window and opens the same store for its own row under `github.reviewLoop`
//   "auto", and the two share one window read a stop, so this switch bounds its own read alone. With it "off" and
//   `github.reviewLoop` "ask", that key's own off state, sharedReads returns null and neither obligation is read,
//   which is not a read-free stop: the configuration is loaded, the transcript may be read, and endsTerminal can open
//   the same store. The
//   obligation is recorded in a note of its own, `judge-<session>.json`, so neither it nor the `dispatch_owed`
//   reminder can starve the other at the continuation record's cap (lib/continuation.mjs).
// - The merge hand-back check (lib/stop-handback.mjs mergeHandBack): an `aidrian pr auto-merge` run in the same turn
//   refused a pull request because it changes a path the gate never merges, no merge of it ran after, and no report of
//   the turn hands it to the Human, rated, for review and merge. The agent is sent back to add the item. It also sends
//   back, once, a refusal whose `--json` route files what holds the merge, when the turn neither ran it nor pushed. It comes fifth: before the hand-back
//   check, whose rating it asks for too, so one send-back settles the item. It folds the turn from a Claude Code
//   transcript; on a host whose transcript it does not read, it reads the `call_actions` rows the Bash hook wrote for
//   this session's main thread instead (lib/dispatch-owed.mjs handBackActions), each judged once, by the stop that
//   checks it, through a watermark note (handBackStep), save where two stops of the session overlap (handBackStep).
// - The hand-back check (lib/stop-handback.mjs): the last message lists items for the Human, under a label such as
//   "For Adrian", and an item says nothing of how critical it is. The agent is sent back to try each item, keep only
//   real blocks, and rate each. It comes sixth: like the announce check, it is about the message the Human reads now.
// - The session-length reminder. Once continuing the main session costs config.json `session.handoff.costRatio` times
//   what a fresh session started from a handoff brief would, or its context passes the optional `maxTokens` ceiling, the
//   agent is sent back for one more turn to judge whether a handoff is worth it: in `ask` mode to ask the user, in `auto`
//   mode to write the brief, or in either to do nothing (lib/session-length.mjs). A marker in the hooks' counts folder holds
//   the ratio at the last cost firing and the ceiling's firings, so the cost reminder comes back once the ratio doubles
//   in `ask` mode, or climbs one step in `auto` (lib/session-length.mjs nextRatio), and the ceiling once the context
//   doubles. It reads a transcript or a host's usage lines, or on opted-in hosts a current sample, which the ceiling
//   reads and the cost trigger too when the first call's context is known (lib/session-length.mjs sampleReminder).
//   Its text follows the continue route the session's host can do
//   (lib/session-length.mjs continuation): with `clear` or `background` the agent ends the turn after the brief, and on
//   the background route in `auto` mode a Human who is not watching is no reason to skip the handoff. At the chain cap,
//   where the gate would continue no brief, the firing is recorded and the turn is not sent back. The cost model's
//   B is the project's (lib/resume-tokens.mjs resolvedHandoff), and a stop of a session that resumed from a brief records
//   that session's sample once, whatever the mode (recordResume). The marker's path
//   is stopMarkerPath's, which `aidrian session snapshot` reads too; it is read no-follow, capped, and only when this user
//   owns it (fs.mjs readOwnText), and written, only in a counts folder this user owns (ownFolderSync), as a new temporary
//   file, mode 0600, renamed over it, so no write follows a symlink there. On a host that sends samples, each settled
//   stop that reaches the reminder also records the figure it priced, for the snapshot, in a file of its own beside the
//   marker (recordShown, lib/session-length.mjs shownPath), written the same way; the marker itself is never rewritten
//   for it, so no display write can undo a decision another stop recorded.
// Each check sends a turn back at most once (checkReason), and the merge hand-back check once per refusal.
// `stop_hook_active` is true on every stop after a turn's first send-back, so on such a stop the checks run only when the
// turn's last send-back is one of theirs, as the transcript shows it (lib/transcript-actions.mjs SENT_BACK), and only those that
// have not sent the turn back yet, with the merge hand-back check, which reads its own send-backs, always: the stop that
// ends a direct run's review loop, after the review-loop check sent it back, still checks its report, and a refusal the
// continuation gets after the merge hand-back send-back is asked for. The result hold runs
// only on a stop no hook sent back, and its send-back is none of the checks', so the stop it causes runs none of them.
// A payload without `stop_hook_active` (a host that does not send it) is never sent back, so nothing can loop: each stop
// sends back at most once, for one of the seven, and a chain of stops this hook caused at most once per check, and per
// refusal for the merge hand-back check, each of which needs a new gate run.
// - The terminal hand-over (lib/terminal-replace.mjs endAfterTurn): on a stop no check sends back, sent back before or
//   not, a session whose handoff gate asked to end itself once its turn ends does, so the terminal that ran it, or
//   follows it, opens the background session that took the work; a background session no terminal follows only stops
//   (docs/handoff.md#replacing-the-terminal). A background session's request ends only the turn that noted it: a
//   Human prompt after it in the session's own transcript drops it. It skips the session-length reminder: the work has moved.

import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../lib/config.mjs';
import { ownFolderSync, readOwnText } from '../lib/fs.mjs';
import { MARKER_CAP, noteFollow, startedInBackground, takeEnding } from '../lib/handoff-markers.mjs';
import { deny, isMain, runHook } from '../lib/hook-io.mjs';
import { detectHost, humanPrompts } from '../lib/hosts/index.mjs';
import { findProject } from '../lib/project.mjs';
import { resultHoldReason } from '../lib/project-run-guard.mjs';
import { recordResumeSample, resumeState, resumeTokens } from '../lib/resume-tokens.mjs';
import { continuation, foldedReminder, foldedUsage, foldUsage, newUsageFold, sampleReminder, sampleUsage, savedFirst, shownPath, shownStatus, stopMarkerPath } from '../lib/session-length.mjs';
import { ANNOUNCE_LEAD, announcedWork, backgroundRunning, QUESTION_TOOL } from '../lib/stop-announce.mjs';
import { HAND_BACK_LEAD, handBack as reportHandBack, INBOX, inboxOwed, MERGE_HAND_BACK_LEAD, mergeHandBack } from '../lib/stop-handback.mjs';
import { JUDGE_BRIEF_LEAD, judgeBriefDue, judgeBriefOwed } from '../lib/stop-judge-brief.mjs';
import { REVIEW_LOOP_LEAD, reviewLoopOwed, reviewStepFeedback } from '../lib/stop-review-loop.mjs';
import { newResumeFold } from '../lib/transcript.mjs';
import { SENT_BACK, sentBackLines, turnActionsFile } from '../lib/transcript-actions.mjs';
import { openTranscript } from '../lib/transcript-lines.mjs';
import { lastReplyFile } from '../lib/names.mjs';
import { isGateRefusal } from '../lib/pr-auto-merge-verdicts.mjs';
import { issueHeld, liftAttended, readUnattendedMark } from '../lib/unattended-mark.mjs';

// The start of each check's reason, by which its send-back is known (sentBack).
const MARKS = [ANNOUNCE_LEAD, REVIEW_LOOP_LEAD, JUDGE_BRIEF_LEAD, MERGE_HAND_BACK_LEAD, HAND_BACK_LEAD];
// The checks whose send-back asks for items for the Human.
const HAND_BACKS = new Set([MERGE_HAND_BACK_LEAD, HAND_BACK_LEAD]);

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  const settled = input.stop_hook_active === false;
  const caused = input.stop_hook_active === true;
  // The result hold goes first, wherever the session's folder is.
  if (settled) {
    const held = resultHoldReason(input);
    if (held) deny(held);
  }
  const project = findProject(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!project) return;
  const { config } = loadConfig(project);
  const host = detectHost({ input });
  // A stop no hook sent back reads the transcript for the checks and the reminder, and a stop a hook caused for the checks.
  let reader = null;
  if ((settled || caused) && typeof input.transcript_path === 'string') {
    try {
      reader = openTranscript(input.transcript_path);
    } catch {
      // Null is a failed read, not an empty transcript. Keep the existing payload fallback and silent fail-open.
    }
  }
  try {
    return await stopWithTranscript(input, project, config, host, reader);
  } finally {
    reader?.close();
  }
}

async function stopWithTranscript(input, project, config, host, reader) {
  const { session } = config;
  const settled = input.stop_hook_active === false;
  const caused = input.stop_hook_active === true;
  if (settled || caused) {
    // The continuation store and the log's one window, shared by the two checks that read them: opened and read on
    // first use alone, so a stop where neither is due still pays for nothing (sharedReads).
    const shared = await sharedReads(project, config, input, host);
    const review = await obligations(project, config, input, host, shared);
    const judge = await judgeOwed(project, config, input, shared);
    const handBack = await handBackStep(project, config, input, shared);
    const transcript = host.capabilities.transcripts === false ? null : reader;
    const hasReply = typeof review.input.last_assistant_message === 'string' && review.input.last_assistant_message.trim();
    const payload = transcript && !hasReply
      ? { ...review.input, last_assistant_message: transcriptRead(() => lastReplyFile(transcript)) } : review.input;
    const reason = checkReason(payload, transcript, config, host, review, judge, handBack);
    if (reason) deny(reason);
  }
  const marker = stopMarkerPath(input.session_id);
  if (marker === null) return;
  if (await endsTerminal(host, project, config, input)) return;
  if (!settled) return;
  const usage = input.usage_lines;
  let history = reader ? reader.size > 0 : typeof usage === 'string' && usage.length > 0;
  if (!history && (host.capabilities.contextSample !== true || !input.context_sample)) return;
  // The sample is priced with the same B as a whole read (sampleReminder), so both resolve it from the same state.
  const state = resumeState(project, config);
  const workTools = host.capabilities.transcripts === false ? null : host.capabilities.workTools;
  let fold = reader && history && session.handoff.mode !== 'off' ? newUsageFold() : null;
  let resume = reader && history && state && workTools?.length ? newResumeFold(workTools) : null;
  if (fold || resume) {
    const complete = transcriptRead(() => {
      for (const { line } of reader.forward()) {
        if (fold) foldUsage(fold, line);
        resume?.add(line);
        if (!fold && resume.done) break;
      }
      return true;
    });
    if (!complete) {
      // No partial request map or resume sample is evidence. The host's independent fallback still is.
      fold = null;
      resume = null;
      history = typeof usage === 'string' && usage.length > 0;
    }
  }
  if (resume) recordResumeSample(state, input.session_id, resume.result);
  if (session.handoff.mode === 'off') return;
  // B as resolvedHandoff resolves it, with where it came from, which the recorded figure keeps (recordShown).
  const resumeCost = resumeTokens(session.handoff, state);
  const handoff = { ...session.handoff, resumeTokens: resumeCost.tokens };
  const earlier = readOwnText(marker, MARKER_CAP);
  // Usage lines are folded once here, as stopReminder would fold them, so the record below reads the decision's usage.
  const folded = fold ?? (history ? foldUsage(newUsageFold(), usage) : null);
  const decide = folded ? foldedReminder : sampleReminder;
  const source = folded ?? input.context_sample;
  // The route is read only on a stop that fires: on the background route it asks git for the base branch's config.
  const samples = host.capabilities.contextSample === true;
  let reminder = decide(source, handoff, earlier, {}, samples);
  if (reminder?.reason) reminder = decide(source, handoff, earlier, await continuation(handoff, host, project, config, input.session_id), samples);
  if (reminder) writeMarker(marker, `${JSON.stringify(reminder.marker)}\n`);
  // A host that sends samples has no transcript a status line could price, so the figure this decision read is recorded
  // for the snapshot to show (docs/handoff.md#the-snapshot). Claude Code and Codex record nothing.
  if (samples) recordShown(shownPath(input.session_id), { folded, sample: input.context_sample, handoff, resume: resumeCost, decided: reminder?.marker ?? null, earlier });
  // At the chain cap the firing is recorded and nothing is asked: the gate would continue no brief.
  if (reminder?.reason) deny(reminder.reason);
}

// Records in `file`, beside the marker (shownPath), the figure this stop's decision priced (session-length.mjs
// shownStatus) and `resume`, the B it priced with and where that came from: from the fold it read, else the one call its
// sample is priced as, with the first call's context the marker saved, else the sample's own. The level reads the
// marker as this stop left it: `decided`, the decision's marker, else `earlier`, the text the decision read. A figure
// that cannot be priced removes an earlier one, so none stays. The last write wins: overlapping stops are not ordered,
// so the file can briefly hold an older idle's figure until the next idle writes again; only the display reads it
// (docs/providers/opencode.md#optional-terminal-cockpit). `at` is when the figure was written, display data alone.
// The marker is only read here, never written. Any throw is swallowed: the record is display data and never changes the
// stop.
function recordShown(file, { folded, sample, handoff, resume, decided, earlier }) {
  try {
    if (file === null) return;
    const text = decided ? JSON.stringify(decided) : earlier;
    let usage = null;
    if (folded) usage = { ...foldedUsage(folded), boundary: folded.boundary };
    else if (Number.isSafeInteger(sample?.tokens) && sample.tokens > 0) {
      const boundary = markerObject(text)?.boundary;
      usage = { ...sampleUsage(sample, savedFirst(text) ?? sample.first ?? null), compactions: 0, boundary: typeof boundary === 'string' ? boundary : null };
    }
    const shown = usage && shownStatus(usage, handoff, text, new Date().toISOString());
    if (shown) writeMarker(file, `${JSON.stringify({ ...shown, resume })}\n`);
    else removeMarker(file);
  } catch {
    // The decision and its marker stand as written.
  }
}

// Removes `file`, only in a folder this user owns alone, as writeMarker writes it.
function removeMarker(file) {
  if (ownFolderSync(path.dirname(file))) rmSync(file, { force: true });
}

// The JSON object a marker's text holds, or null.
function markerObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Only descriptor-reading stages run here, never a check, its effects, or deny/HookExit.
function transcriptRead(read) {
  try {
    return read();
  } catch {
    return null;
  }
}

export const handle = withAttemptWarning('Stop', body);
if (isMain(import.meta.url)) await runHook(handle);

// What the log-backed checks share on one stop: the continuation store, the modules that read and write its notes,
// and one bounded window of the dispatch log's tail. Null where no such check can run, so such a stop imports nothing,
// opens no store, reads no window and makes no git call, exactly as it did before the judge-brief check existed.
//
// The order is the whole point of reading them here. `github.judgeBrief` is consulted through judgeBriefDue before any
// of this is touched, so with the switch "off" the judge half reaches no read, no store and no git call at all; the
// review half keeps its own `github.reviewLoop` gate, which no longer decides whether the judge row is read.
//
// Both halves are gated on a settled stop, as the owed read already was: a stop a hook caused reads neither row.
// The merge hand-back check reads the same window and store on a host whose transcript this hook does not read
// (handBackStep), by the capability and never by a fold that came back empty, so a Claude Code stop reads no row.
async function sharedReads(project, config, input, host) {
  const settled = input.stop_hook_active === false;
  const reviewDue = settled && config.github.reviewLoop === 'auto';
  const judgeDue = settled && judgeBriefDue(config, host);
  // Accepted residual: a continuation a hook caused can finish unchecked, so its refusal shows only at a later settled
  // stop of the day's window: a late send-back, or none when no such stop comes.
  const handBackDue = settled && host.capabilities.transcripts !== true;
  if (!reviewDue && !judgeDue && !handBackDue) return null;
  const { projectStore } = await import('../lib/handoff-continue.mjs');
  const continuation = await import('../lib/continuation.mjs');
  // Opened on first use alone: projectStore asks git which checkouts the project has, so a stop with nothing supplied
  // and nothing owed pays for no git call. Every read and write of either check shares this one store.
  let opened;
  let window;
  return {
    reviewDue,
    judgeDue,
    handBackDue,
    continuation,
    store: () => (opened ??= projectStore(project, config)),
    // One read of the log's tail a stop, for whichever of the two readers asks first, so adding the second check adds
    // no second 512 KiB read. It is read only for a session a row could name, which is each reader's own first guard,
    // so a payload with no session id still costs no read; `undefined` leaves a reader to read the window itself,
    // which that guard then keeps it from doing (lib/dispatch-owed.mjs logWindow).
    window: async () => {
      if (typeof input.session_id !== 'string' || input.session_id === '') return undefined;
      return (window ??= (await import('../lib/dispatch-owed.mjs')).logWindow(project, config));
    },
  };
}

// The obligation an open `judge_brief` row of the stopping session names, and the callbacks the check records it
// through, as `{ obligation, announced, told }`. The obligation is null where the switch is off, where the host records
// no closing `dispatch` row, where nothing is owed, or where this session's own judge note already holds it: the switch
// and the capability are asked in sharedReads, before any read (lib/stop-judge-brief.mjs judgeBriefDue).
//
// The note is `judge-<session>.json`, not the review note, and its cap is counted on its own, so this obligation can
// neither silence the `dispatch_owed` reminder at the cap nor be silenced by it (lib/continuation.mjs
// judgeObligationsHeld). Whatever the read cannot stand behind yields no obligation and the stop goes on: `unread` is
// ignored knowingly here, as it is for the owed read, because the only channel this hook has is the log it could not
// read (docs/working-agreement.md).
async function judgeOwed(project, config, input, shared) {
  const none = { obligation: null, announced: null, told: null };
  if (!shared?.judgeDue) return none;
  const { judgeObligationsHeld, OBLIGATION_CAP, pendingJudgeObligation, recordJudgeObligation } = shared.continuation;
  const told = (obligation) => pendingJudgeObligation(shared.store(), input.session_id, obligation) === null;
  // The same rule the owed read follows at its own note's cap: one more reminder would evict the oldest entry, which
  // then reads as never told, so a session whose judge note is full is read as owing nothing more from this log until
  // that note expires. It is asked only about a row that is otherwise owed, so a stop with nothing owed opens no store.
  const seen = (obligation) =>
    judgeObligationsHeld(shared.store(), input.session_id) >= OBLIGATION_CAP || told(obligation);
  let obligation = null;
  try {
    const { judgeBriefObligation } = await import('../lib/dispatch-owed.mjs');
    obligation = judgeBriefObligation(project, config, input.session_id,
      { seen, window: await shared.window() }).obligation;
  } catch {
    return none;
  }
  if (!obligation) return none;
  return { obligation, announced: (owed) => recordJudgeObligation(shared.store(), input.session_id, owed), told };
}

// The payload the checks read, the callback that records the obligation it names, and the obligations the session was
// told of before that this one does not supersede, as `{ input, announced, siblings }`. The review step is the
// payload's `review_evidence`, which a host with no transcript to read it from supplies, else the one an open
// `dispatch_owed` row of this session names (owedStep). The
// continuation object (lib/continuation.mjs) carries that obligation in the payload only while the session has not been
// told about it: an obligation already recorded, including one a restarted host process supplied again, reaches the
// checks as null. The record itself is written by `announced`, which only the branch of the review-loop check that
// names the obligation calls, so a send-back by a check before it, such as the announce check, leaves the obligation
// owed. What then carries it to the next idle is the host's, not this hook's: on a host whose transcript is read the
// turn is folded again and the step re-derived, and a host that supplies the step must not count "supplied" as "told",
// or the obligation is dropped for the rest of the turn. OpenCode's bridge commits its own once-a-turn map only on a
// send-back `reviewStepTold` recognises, for that reason. The siblings ride in that same send-back, so an obligation the session stopped working on is
// named again by the reminder a newer one earns; naming one records nothing, since it is in the record already.
// Nothing is read or recorded on a stop a hook caused, where that check never reads the
// evidence, or with the review loop off, where no send-back could follow. Every other payload is the host's own.
async function obligations(project, config, input, host, shared) {
  const none = { input, announced: null, siblings: [], dispatches: [], earlier: [], announcedDispatch: null, told: null };
  if (!shared?.reviewDue) return none;
  // With no step in the payload, the review step an open `dispatch_owed` row of this session names
  // (lib/dispatch-owed.mjs): the row `aidrian pr review` minted before it printed the step, which no later `dispatch`
  // row of the session's main thread closed. It is read before the record is, so a stop with nothing owed opens no
  // store, and `unread`, which says which read failed, is ignored knowingly: the only channel this hook has is the log
  // that read could not read. A row from an earlier turn is how this check sees an obligation at all, since the turn it
  // folds holds the current one alone.
  const { blockedSiblings, earlierDispatches, obligationsHeld, OBLIGATION_CAP, pendingDispatches, pendingObligation,
    recordDispatches, recordObligation } = shared.continuation;
  // The store both checks share, opened on first use alone, so a stop with nothing supplied and nothing owed still
  // pays for no git call (sharedReads).
  const store = shared.store;
  // The record is what the owed read selects against, so the row it answers is the newest obligation this session has
  // not been told of, never one the record already holds (lib/dispatch-owed.mjs). The review-loop check asks the same
  // predicate about the step it settles on, whichever source gave it, so an obligation the record holds is named no
  // second time by a turn that names it again. It is handed over even where nothing is supplied and no row is owed,
  // because that is exactly the stop where a turn's own step would otherwise repeat a reminder the record already
  // holds; it reads nothing until the check calls it, so a stop with no step at all still opens no store.
  const told = (obligation) => pendingObligation(store(), input.session_id, obligation) === null;
  // The log is read only on a host that declares it records a `dispatch` row, since that row is the only thing that
  // closes an owed one: where none is ever written, every owed row would stay open and a session that did dispatch its
  // reviewer would be reminded anyway, which is the false reminder this design exists to avoid. The capability is the
  // host adapter's own, never its name, so shared code branches on no host (test/host-coupling.test.mjs).
  const owedRead = host.capabilities.dispatchRows === true;
  // What the log's own selection asks: the step above, and, before it, whether the record is full. The record keeps its
  // newest OBLIGATION_CAP obligations, so one more reminder drops the oldest, which then reads as never told: the log
  // still holds its row, the next stop selects it again, and each reminder evicts another entry that is still open, so
  // a session with more open rows than the record can hold would hear them in a circle.
  // What this counts is the entries the note holds, never the obligations still open: an entry stays counted after a
  // dispatch closed its row and after a newer head superseded it, and the note lives a day from its last write, not
  // from each entry's. So a session told of OBLIGATION_CAP obligations inside one note's life reads as owing nothing
  // more from this log until that note expires, however many of those rows have since been closed, and an owed row
  // minted just after the last of those reminders can lose most of its own day. Nothing here counts closures, and no
  // gate is added for that: the cost is a missed reminder and never a false one, and the pull request states it as a
  // residual (docs/working-agreement.md#rules-for-every-change).
  // It is asked only once the read has a row it would otherwise answer, so a stop with nothing owed still opens no
  // store. A step the host supplies is not gated: that record and its cap are older than this read, and nothing in
  // this log decides them.
  const owedTold = (obligation) =>
    obligationsHeld(store(), input.session_id) >= OBLIGATION_CAP || told(obligation);
  // A candidate is asked whether it is still pending before it may exclude the next source, never after. A supplied
  // step the session has already been told of used to stop the log from being read and was then cleared below, so a row
  // naming another pull request, which nothing had told the session of, went unreported for as long as the host kept
  // supplying that step. The order is the whole fix: the same reads, asked in the order that lets an unseen obligation
  // through.
  const pendingPayload = input.review_evidence && !told(input.review_evidence) ? input.review_evidence : null;
  const supplied = pendingPayload ?? (owedRead ? await owedStep(project, config, input, owedTold, shared) : null);
  // On a host whose transcript this hook does not read, the draft the turn's fold would give comes from an open
  // `draft_opened` row of this session instead (draftStep), handed to the check as the one draft action of a turn, and
  // recorded in the draft note only by a send-back that names it, so it is told once. A host that reads its transcript
  // folds the turn as before and reads no row.
  const draft = host.capabilities.transcripts === true ? null : await draftStep(project, config, input, shared);
  const drafted = draft ? { draftActions: [{ kind: 'draft', pr: draft.obligation.pr }],
    announcedDraft: () => shared.continuation.recordDraftObligation(store(), input.session_id, draft.obligation,
      { open: draft.open }) } : {};
  // With nothing supplied and nothing owed, the record still governs a step the turn itself names: it is read through
  // `told` and written through `announced`, and handing over one without the other is what left a turn-named obligation
  // unrecorded and so repeatable. What rides a supplied step alone is the wording the record adds, the blocked siblings
  // and the issued briefs, which stay empty here.
  if (!supplied) return { ...none, ...drafted, told, announced: (step) => recordObligation(store(), input.session_id, step) };
  // The synthesized step passes the same pending read the payload's does, so a second stop on an unchanged log is
  // silent: the record, not the log, is what bounds the reminder to one.
  const review_evidence = pendingObligation(store(), input.session_id, supplied);
  // The dispatch record of the same store: the briefs this session issued and has not been told of, which only the
  // send-back that names them records. They ride the same send-back, so a payload with no review step reads and
  // records nothing.
  const dispatches = pendingDispatches(store(), input.session_id, input.dispatch_evidence);
  return {
    ...drafted,
    input: review_evidence === input.review_evidence ? input : { ...input, review_evidence },
    // Called for the step the reason names, whichever source gave it: a step the turn itself named may be the very
    // obligation an open row holds, and a reminder that went out unrecorded would come back from that row at the next
    // stop with no transcript step (docs/hooks.md#review-loop-check promises one send-back an obligation). Nothing is
    // recorded where no store was opened, which is a stop with neither a supplied step nor an owed row, exactly as before.
    announced: (step) => recordObligation(store(), input.session_id, step),
    // Read before the check runs, as the record is, so the reason names what the record held before this obligation.
    siblings: blockedSiblings(store(), input.session_id, review_evidence),
    dispatches,
    earlier: earlierDispatches(store(), input.session_id, dispatches),
    announcedDispatch: (sent) => recordDispatches(store(), input.session_id, sent),
    // The same read the owed selection uses, for the step the check settles on, whichever source gave it: the record
    // bounds the reminder to one an obligation, and a step the turn named again after its send-back is that same
    // obligation. It reads only; the write is `announced`, from the branch that names the step.
    told: (step) => pendingObligation(store(), input.session_id, step) === null,
  };
}

// The review step an open `dispatch_owed` row of the stopping session names, or null: the obligation alone, which is
// the three fields the record's own shape validates, with no repository name and no text, so nothing a row carries
// reaches the model as words (lib/review-dispatch.mjs). `told` says the session already heard an obligation, so the
// answer is the newest one it has not. A read it cannot stand behind yields null, and the stop goes on.
async function owedStep(project, config, input, told, shared) {
  try {
    const { owedObligation } = await import('../lib/dispatch-owed.mjs');
    // The one window this stop reads, shared with the judge-brief read, so two due reads cost one read of the log.
    return owedObligation(project, config, input.session_id, { seen: told, window: await shared.window() }).obligation;
  } catch {
    return null;
  }
}

// The draft an open `draft_opened` row of the stopping session names, or null (lib/dispatch-owed.mjs draftObligation):
// the newest one the draft note does not hold, read as owing nothing more once that note is full, by the owed read's
// own rule. `unread`, which says which read failed, is ignored knowingly, as the owed read's is: the only channel this
// hook has is the log the read could not read.
async function draftStep(project, config, input, shared) {
  try {
    const { draftObligationsHeld, OBLIGATION_CAP, pendingDraftObligation } = shared.continuation;
    // Only the note's entries of drafts still open count against its cap, so settled drafts never use it up.
    let owed = [];
    const seen = (obligation, open) => {
      owed = open;
      return draftObligationsHeld(shared.store(), input.session_id, { open }) >= OBLIGATION_CAP
        || pendingDraftObligation(shared.store(), input.session_id, obligation) === null;
    };
    const { draftObligation } = await import('../lib/dispatch-owed.mjs');
    const { obligation } = draftObligation(project, config, input.session_id, { seen, window: await shared.window() });
    return obligation ? { obligation, open: owed } : null;
  } catch {
    return null;
  }
}

// The merge hand-back actions of the session's `call_actions` rows that no settled stop has judged, on a host whose
// transcript this hook does not read, as `{ actions, retire }`, or null where there are none (lib/dispatch-owed.mjs
// handBackActions). `retire` writes the cursor of the window the check read, the log file and the byte offset where
// that read stopped, as the session's watermark (lib/continuation.mjs recordHandBack), so the rows the check judged now
// are judged no second time, whether the report handed them over or the stop sent them back; the check calls it only
// once it has judged them. The watermark is where the read stopped, never a time: a writer stamps a row before it
// appends it, so a row appended after the read, by this stop's clock or by another row's stamp, may hold a time before
// or equal to one the read held, and any time watermark would skip it for good. The window is read before the store is
// opened, so a stop with no row pays for no git call. A watermark a later stop of the session wrote past this read's end
// gives no actions, so this stop writes nothing older (handBackActions), when that watermark is already written as this
// stop reads the note and names the file this stop read (after a rotation or a truncation between the two reads it can
// still be overwritten): one written between this stop's read of the note and its write is overwritten, so the rows
// between the two are judged once more at the next settled stop, a repeated send-back and never a missed one. The read is of
// the active log alone and of its last 512 KiB, so a row rotated out, or pushed out of that tail, before any stop read it
// is never judged, and in a log over 512 KiB a row that begins exactly at that tail's first byte is dropped as if cut. `unread` is ignored knowingly, as the owed read's is: the only
// channel this hook has is the log the read could not read. An unreadable watermark reads as none, which judges the
// day's rows again, once.
export async function handBackStep(project, config, input, shared) {
  if (!shared?.handBackDue) return null;
  try {
    const { handBackActions } = await import('../lib/dispatch-owed.mjs');
    const window = await shared.window();
    // Taken after the window is read, never before: a row the read held was stamped before it was appended, so before
    // this, and reads as fresh. A time taken first would call a row appended meanwhile future-dated and drop it, while
    // the watermark moves past it all the same.
    const now = Date.now();
    const read = (after, written = null) => handBackActions(project, config, input.session_id, { now, window, after, written });
    if (read(null).actions.length === 0) return null;
    const { handBackNote, recordHandBack } = shared.continuation;
    // Read against the time of this read of the note, never the window's: a newer stop of the session that wrote its
    // watermark since is then read as written, not as future-dated and so as none.
    // Accepted residual: a note written between this clock and the open of the note still reads as future-dated, so the
    // rows are judged again and that watermark can be overwritten, a repeated send-back.
    const note = handBackNote(shared.store(), input.session_id, { now: Date.now() });
    const { actions, cursor } = read(note?.after ?? null, note?.written ?? null);
    return actions.length ? { actions, retire: () => recordHandBack(shared.store(), input.session_id, cursor, { now }) } : null;
  } catch {
    return null;
  }
}

// The reason of the first of the five checks that sends this stop back, or null. On a stop a hook caused, a check runs
// only when sentBack lets it. `transcript` is a captured descriptor reader, or null on a host without a transcript.
function checkReason(input, transcript, config, host, review = { announced: null, siblings: [], dispatches: [], earlier: [], told: null },
  judge = { obligation: null, announced: null, told: null }, handBack = null) {
  const { names } = config;
  const { reviewLoop } = config.github;
  const settled = input.stop_hook_active === false;
  // Only the final turn is folded for actions, once. A candidate only selects the read; settled calls decide refusals.
  let actions;
  const turn = () => {
    if (actions !== undefined) return actions;
    const candidate = () => {
      for (const { line } of transcript.reverse()) {
        if (settled ? isGateRefusal(line) : line.includes(SENT_BACK)) return true;
      }
      return false;
    };
    actions = transcriptRead(() => {
      const parse = transcript && ((settled && reviewLoop === 'auto') || candidate());
      return parse ? turnActionsFile(transcript) : null;
    });
    return actions;
  };
  const spent = settled ? new Set() : sentBack(turn());
  let alone;
  const unread = () => (alone ??= noHumanReads(input));
  if (spent === null) return null;
  const checks = [
    [ANNOUNCE_LEAD, () => announcedWork(input, null, { ai: names.ai ?? host.ai, human: names.human, questionTool: host.nativeToolName(QUESTION_TOOL) })],
    [REVIEW_LOOP_LEAD, () => {
      // A host with no transcript has no fold, so the draft its record holds stands in as the turn's one draft action.
      const actions = turn() ?? review.draftActions ?? null;
      const reason = reviewLoopOwed(input, actions, { reviewLoop, human: names.human, announced: review.announced,
        siblings: review.siblings, dispatches: review.dispatches, earlier: review.earlier, announcedDispatch: review.announcedDispatch,
        told: review.told });
      // A reason that names a draft leads with REVIEW_LOOP_LEAD (stop-review-loop.mjs), so only that send-back records it.
      if (reason?.startsWith(REVIEW_LOOP_LEAD) && actions === review.draftActions) review.announcedDraft?.();
      return reason;
    }],
    [JUDGE_BRIEF_LEAD, () => judgeBriefOwed(input, { obligation: judge.obligation, announced: judge.announced,
      told: judge.told, human: names.human })],
    [MERGE_HAND_BACK_LEAD, () => {
      // A host with no transcript has no fold, so the `call_actions` rows no stop has judged stand in as the turn's.
      const actions = turn() ?? handBack?.actions ?? null;
      const reason = mergeHandBack(input, null, actions, { human: names.human, unread });
      // Judged once: this stop retires the rows it judged, whatever the check answered. A stop a background task holds
      // judged none (mergeHandBack waits for its wake), so it leaves them to that wake's stop.
      // Accepted residual: the whole batch retires. Every missing path refusal goes back in one reason, but a filing
      // route goes back only with none missing, and only the first, so every other route is dropped unreported, as are
      // rows a blank final message left unsent.
      if (handBack && actions === handBack.actions && !backgroundRunning(input)) handBack.retire();
      return reason;
    }],
    [HAND_BACK_LEAD, () => reportHandBack(input, null, { human: names.human }) ?? (unread() ? inboxOwed(input, null, { human: names.human }) : null)],
  ];
  for (const [mark, check] of checks) {
    // The merge hand-back check reads its own send-backs, one per refusal (mergeHandBack), so a refusal after its
    // send-back is still asked for.
    const reason = spent.has(mark) && mark !== MERGE_HAND_BACK_LEAD ? null : check();
    if (reason) return HAND_BACKS.has(mark) && unread() ? `${reason}${INBOX}` : reason;
  }
  return null;
}

// Whether no Human reads the report of the session of the payload `input`: the background handoff route started it, and
// no Human typed into it since (liftAttended, asked here too: a turn the Human typed may end with no tool call to record
// it). A project run's issue session is left out: its result reaches the run's driver, which reports it. So is a pending
// mark, which may be another session's, and a mark that cannot be read.
// `env`, `home`, and `prompts`, the reader of the session's own transcript, are the tests', as endsTerminal's are.
export function noHumanReads(input, { env = process.env, home, prompts } = {}) {
  try {
    const read = () => readUnattendedMark(input.session_id, { env, home });
    if (read() === null) return false;
    const reader = prompts === undefined ? humanPrompts(input) : prompts;
    if (reader) liftAttended(input.session_id, reader.file, { env, home, isHuman: reader.isHuman, still: reader.still });
    const mark = read();
    return mark !== null && mark.pending !== true && !issueHeld(mark);
  } catch {
    return false;
  }
}

// The marks of the checks that already sent this turn back, read from the send-backs turnActions found, on a stop a hook
// caused; null, so no check runs, when the turn's last send-back holds none of them: one by another hook, by the
// session-length reminder, or none the transcript shows, as on a host that writes none. Each send-back a check makes is
// then in the transcript at the next stop, so it runs at most once a turn, and the merge hand-back check once a
// refusal: nothing can loop.
function sentBack(actions) {
  const texts = (actions ?? []).filter((action) => action?.kind === 'sent-back').map((action) => action.text);
  if (!texts.length || !marked(texts.at(-1)).length) return null;
  return new Set(texts.flatMap(marked));
}

// The marks a send-back's text holds, each only as the start of a reason: at the start of a line, after `Stop hook
// feedback:` on its first line and after the `[<command>]: ` the host writes before a hook's reason, when it does.
// A mark inside a reason, as in a path the merge hand-back reason quotes or report text the hand-back reason quotes, is
// data and marks nothing: each quotes it on the reason's one line.
// SHORTCUT: another Stop hook's reason line that starts with a check's lead marks that check spent, since the host does
// not name each reason's hook reliably. It can only skip a send-back, and another hook writing this plugin's words is
// contrived.
function marked(text) {
  return sentBackLines(text).flatMap((reason) => reviewStepFeedback(reason)
    ? [REVIEW_LOOP_LEAD] : MARKS.filter((mark) => reason.startsWith(mark)));
}

// Whether this stop ends the session of the payload `input` so its terminal opens the background session it handed off
// to, or so a background session that handed off stops. The modules load only on a host that can replace a terminal.
// `env`, `home`, the account home whose marks it reads, `start`, the helper's launch, and `prompts`, the reader of the
// session's own transcript, are the tests' (lib/terminal-replace.mjs endAfterTurn).
export async function endsTerminal(host, project, config, input, { env = process.env, home, start, prompts } = {}) {
  const id = input.session_id;
  const replace = host.capabilities.handoffContinue?.replaceTerminal;
  if (!replace) return false;
  // An attended session the shell function did not start has nothing to end, and pays for no import: the gate notes a
  // request only for one it started, as AIDRIAN_SHELL_PID (lib/terminal-replace.mjs SHELL_VAR) tells, or for a session
  // the background route started that the host does not say a Human attends.
  if (replace.attended(env) && !env.AIDRIAN_SHELL_PID) return false;
  const { endAfterTurn, ranLastHop, typedSince } = await import('../lib/terminal-replace.mjs');
  const { projectStore, unattendedHere } = await import('../lib/handoff-continue.mjs');
  const store = projectStore(project, config);
  // The reader of the session's own transcript, opened only when a request that names its own id asks it.
  const reader = () => (prompts === undefined ? humanPrompts(input) : prompts);
  return endAfterTurn({
    host,
    session: id,
    take: () => takeEnding(store, id),
    unattended: () => unattendedHere(id, { store, env, home, now: Date.now() }),
    // A background session the Human typed into ends itself too, once it handed off, at the end of that turn alone: a
    // Human prompt after the request means this stop ends a later turn (docs/handoff.md#replacing-the-terminal).
    background: () => startedInBackground(store, id),
    typedSince: (at) => typedSince(reader(), at),
    // The last hop's request ends it only when its main session ran `aidrian handoff end` and was told the request's
    // token, as its own transcript shows.
    ranLast: ({ at, token }) => ranLastHop(reader(), at, token),
    // The project whose store the helper reads again right before the last hop's stop, so a successor this session
    // started decides how it ends, never the last hop's request (lib/terminal-replace.mjs lastHopCheck).
    project: project.root,
    follow: ({ session, shell }) => noteFollow(store, session, { shell }),
    env,
    ...(start ? { start } : {}),
  });
}

// Writes `text` to a new temporary file beside `file`, with a random suffix, then renames it over `file`, in a folder
// this user owns alone: none is written in another. A write that fails throws, and runHook lets the stop go on.
function writeMarker(file, text) {
  if (!ownFolderSync(path.dirname(file))) return;
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
