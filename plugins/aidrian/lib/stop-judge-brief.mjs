// The judge-brief check behind the Stop hook: a main session that reserved the one judge of a pull request head with
// `aidrian pr file-residuals <PR> --brief` and whose dispatch log holds no dispatch of that judge. The reservation is
// the head's only one, so a session that ends the turn there stalls with its own record on disk and nothing reading it,
// and the residual floor makes the stall irreversible. The hook sends the session back once to look again.
// docs/hooks.md#judge-brief-check describes it, and
// docs/dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued the row behind it.
//
// Pure: the hook passes in the payload and the obligation an open row named (lib/dispatch-owed.mjs
// judgeBriefObligation). Nothing here reads the log, the review record or the forge, and the obligation it is given
// holds three fields — the kind, the pull request and the head — with no repository name, no mark and no text, so
// nothing a row carries reaches the model as words.
//
// What the reason must never say, each from a condition of the change that added it:
// - It never asserts that a brief was printed, or that a dispatch is owed. The row is appended **before** the command
//   saves the reservation as `printed`, and that save can refuse, so the row proves a reservation and nothing more.
// - It never asks for the `pr-review-loop` skill. It names dispatching the judge with the brief's own prompt, and it
//   names that skill only to rule it out.
// - It never asks for a second judge, and it forbids re-rendering, re-running or reconstructing the printed prompt: a
//   prompt whose sha256 differs by one byte proves no judge for that head, and the command prints that brief no second
//   time (review/residual-filed.mjs briefTaken). Where the printed brief is no longer at hand, the exit it names is
//   ending the turn and leaving the pull request to the Human.

// The reason's first sentence, by which the Stop hook knows its own send-back in the transcript (hook-stop.mjs MARKS).
// It is no review step, so lib/stop-review-loop.mjs reviewStepTold and reviewStepFeedback both refuse it and a host
// that keeps a once-a-turn review map does not commit it on this send-back (opencode/bridge.mjs).
export const JUDGE_BRIEF_LEAD = 'This session reserved the one judge of a pull request head and this log holds no dispatch of it.';

// Whether this stop may read an open `judge_brief` row at all: config.json `github.judgeBrief` is "on", the default,
// and the host's adapter declares `judgeDispatch`. The Stop hook asks this
// **before** it reads the log, opens the continuation store or makes any git call, so with "off" this check reads
// nothing: no log read, no store open and no git call of its own (scripts/hook-stop.mjs).
//
// What "off" does not promise is a stop that reads nothing, and no pair of switches promises that either. The
// review-loop check reads the same bounded window for its own `dispatch_owed` row under `github.reviewLoop` "auto",
// the default, and opens the same store, so a settled stop with this switch off still pays for whatever that check
// owes; the two share one window read a stop, so turning this one off removes its own read and never that one. The
// dual opt-out is this switch "off" with `github.reviewLoop` "ask", which is that key's own off state since it takes
// "ask" or "auto" and no "off" at all, and it bounds the two obligation reads alone: a stop still loads the
// configuration, may read the transcript, and can open this same continuation store for a terminal hand-over
// (scripts/hook-stop.mjs endsTerminal).
//
// The capability half is `judgeDispatch`, the one the brief's own writer is gated on, and not `dispatchRows`, which
// the owed read uses. `aidrian pr file-residuals --brief` refuses before it reserves anything or writes a row unless
// the host declares `judgeDispatch` (review/waiver-stand.mjs judgeHostProblem, reached from
// review/residual-filed.mjs standProblem), so a host without it can hold no `judge_brief` row of its own session at
// all, and a check due there would read the log for a reminder that can never fire. It subsumes the closure reason
// the owed read has, since `judgeDispatch` is "its hook writes a `dispatch` row with the agent id the host returned"
// (docs/providers/adding-a-host.md) and so implies `dispatchRows` on every adapter that declares it: narrowing the
// gate loses no coverage and leaves the check due only where a brief can exist. The capability is the adapter's own,
// never the host's name, so no shared code branches on a host (test/host-coupling.test.mjs).
//
// The switch takes "on" or "off" and no third mode, validated by the config's existing `onOff` type: its Stop-check
// neighbours `markReady` and `reviewLoop` take "ask" or "auto" instead, and because an invalid value falls back to the
// default, either spelling mistake would silently leave this check on. docs/config.md#keys states the asymmetry on both
// rows.
export const judgeBriefDue = (config, host) =>
  config?.github?.judgeBrief === 'on' && host?.capabilities?.judgeDispatch === true;

// Why the agent is sent back, or null. `obligation` is the `{ kind, pr, head }` an open `judge_brief` row of this
// session named, `announced` records it as one the session has now been told of, and `told` is the caller's read of
// that same record, asked again here so the branch that names the obligation and the branch that records it cannot
// disagree (lib/continuation.mjs pendingJudgeObligation). It fires on a settled stop alone, exactly as the owed read
// does, and only the reason this function returns reaches the session, so the record holds exactly what was told.
export function judgeBriefOwed(input, { obligation = null, announced = null, told = null, human = 'the Human' } = {}) {
  if (input?.stop_hook_active !== false || !obligation || obligation.kind !== 'judge') return null;
  if (told?.(obligation)) return null;
  const { pr, head } = obligation;
  const reason = `${JUDGE_BRIEF_LEAD} Recheck #${pr} at head ${head} in this machine's own review record first: ` +
    'this row shows a reservation, never that a brief was printed and never that a judge is owed a dispatch. ' +
    "Where the record's reservation for that head is printed, dispatch one fresh judge from this session's main " +
    "thread, in the foreground, with that brief's own prompt exactly as the command printed it — never re-rendered, " +
    're-run or reconstructed from the record, since a prompt whose sha256 differs by one byte proves no judge for this ' +
    'head and the command will not print that brief a second time — and never a second judge: the head\'s one judge ' +
    'is spent the moment the mark is taken, even on a failed append. Where the reservation is unprinted, run ' +
    `\`aidrian pr file-residuals ${pr} --brief --head ${head}\` again from this session, with \`--security\` where ` +
    'the reservation is the security judge\'s, to print it: the head goes in the command because a push since the ' +
    'reservation would otherwise let it default to the new head and spend that head\'s one judge instead. Where the ' +
    'command refuses that head as no commit SHA, this repository hashes its commits with sha256, which ' +
    '`aidrian pr file-residuals` cannot read at all: it refuses a 64-character head passed to it and refuses the ' +
    'pull request\'s own head when it reads it, so no retry reaches that reservation and dropping `--head` recovers ' +
    `nothing. End the turn there and leave it to ${human}. ` +
    'Pass the same `--repo` that reservation was made with, or confirm first that this checkout holds the pull ' +
    'request that reservation is for: with no `--repo` the command takes the repository the forge calls default, ' +
    'which in a fork checkout is not this one. A retry that lands on another repository\'s pull request of this ' +
    'number is refused before it spends anything unless that pull request stands at the very head bound above and its ' +
    'own record admits a brief; where both hold, it spends that head\'s one judge — a budget belonging to a project ' +
    'this session is not acting for, which no later run gives back. ' +
    'Where the printed brief is no longer at hand in this session, where the ' +
    `judge already ran, where the record holds its verdict, or where ${human} took the pull request from here, end ` +
    `the turn again and leave it to ${human}. This is not the \`pr-review-loop\` skill, and no second judge.`;
  // Recorded by this branch alone, as the review-loop check records its own: a send-back by a check before this one in
  // the hook's order leaves the obligation owed, and a store the hook cannot write leaves it owed rather than costing
  // the turn its send-back (lib/continuation.mjs recordJudgeObligation).
  announced?.(obligation);
  return reason;
}
