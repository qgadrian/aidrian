// The `judge_brief` row of a stand-in judge's brief (residual-filed.mjs) in a project run's issue session, whose sandbox
// never lets it write the dispatch log. `aidrian pr file-residuals --brief` leaves the row out there, and the Agent
// tool's hook before the call (scripts/hook-agent-pre.mjs), which the host runs outside the sandbox, writes it here.
// Before the call, never after it: a foreground judge's `stop` row is logged as the judge ends, before the host returns
// the call, and judgeEvidence counts only the rows after the brief's. It writes one row, only when all of these hold:
//   - the session's own unattended mark names an issue of a project run. Any other session's command writes the row, so
//     one that rotated out there is never written again;
//   - the session's main thread dispatches, with a prompt whose first line is a stand-in judge's mark (judgeMark). The
//     kind, the repository, the pull request, and the head are parsed from it and must spell the same mark again;
//   - this machine's review record holds, as that head's last brief of the kind, one this session reserved and printed,
//     whose hash is the prompt's;
//   - the dispatch log, read whole, holds no `judge_brief` and no `dispatch` row with the mark, and no one took it;
//   - the pull request is the session's issue's own. The session wrote the reservation, so it could name any pull
//     request and spend its judge. The branch and the repository come from the run's ledger (project-run-guard.mjs
//     ownIssue), in the project the session's mark names, and the forge shows the pull request open, from that branch of
//     that repository, at the mark's head. That is one read, made after every check above, with the time up to `deadline`;
//   - last, this call takes the mark in the judged store (judged-store.mjs). The session can write the review record, so
//     it could replay a brief whose rows rotated away; it cannot write that store. So a head gets one row, and a second
//     dispatch none. An append that then fails leaves the mark taken: the head's one judge is spent, and its findings
//     wait for the Human.
// Anything else writes no row, and judgeEvidence then proves no judge. The dispatch runs all the same, except when that one
// read of the forge failed: the hook then refuses it, since a dispatch with no row would spend the head's judge, and
// nothing is spent yet, so the same dispatch may run again.

import { createHash } from 'node:crypto';

import { loadConfig } from '../config.mjs';
import { appendEvent, readLog, stamp } from '../dispatch-log.mjs';
import { briefMark } from '../dispatch-rows.mjs';
import { forgeFor } from '../forges/index.mjs';
import { findProject } from '../project.mjs';
import { openPull } from '../project-result.mjs';
import { ownIssue } from '../project-run-guard.mjs';
import { readUnattendedMark } from '../unattended-mark.mjs';
import { isJudged, takeJudged } from './judged-store.mjs';
import { readJudgeMark } from './judge-mark.mjs';
import { briefFor } from './residual-filed.mjs';
import { readLocalState } from './state.mjs';

// The one parser of the mark, and the one kind table, are judge-mark.mjs's: this module defines neither, and re-exports
// the parser for its own callers.
export { readJudgeMark };

// How long after the hook's start its read of the forge may end, in milliseconds: a loaded machine's gh takes seconds.
// hooks.json gives the hook 15 seconds, so the mark, the row, and a refusal have the rest.
export const FORGE_DEADLINE_MS = 10_000;

// Whether the forge shows the pull request a judge's mark names ({ repo, pr, head }) as the open one of the issue the
// session's unattended mark `held` names, at that head: 'own', 'other', or 'unread' when it did not answer by `deadline`,
// in performance.now() milliseconds. `make(options)` builds the forge, forgeFor's at the project root unless a test passes its own.
function pullOf({ repo, pr, head }, held, deadline, make) {
  const main = findProject(held.root);
  const issue = main ? ownIssue(main, loadConfig(main).config, held) : null;
  if (!issue || `${issue.repository.owner}/${issue.repository.name}`.toLowerCase() !== repo) return 'other';
  const timeoutMs = Math.floor(deadline - performance.now());
  if (timeoutMs <= 0) return 'unread';
  const pull = openPull({ forge: make(main.root, { timeoutMs, killSignal: 'SIGKILL' }), repository: issue.repository, pr, branch: issue.branch });
  if (pull.retry) return 'unread';
  return pull.head?.toLowerCase() === head ? 'own' : 'other';
}

// Writes that row for the Agent call in the hook payload `input`, in `project` under its `config`: 'wrote', 'none' when it
// is not due, or 'unread' when only the forge's answer is missing, with nothing written and no mark taken.
export function writeJudgeRow(input, project, config, { now = Date.now, deadline = performance.now() + FORGE_DEADLINE_MS, forge = forgeFor } = {}) {
  const { session_id: session, agent_id: caller, tool_input: call } = input;
  const mark = briefMark(call?.prompt);
  const named = readJudgeMark(mark);
  // The agent id is refused by presence, never by truth, so this writer's `main_thread` below and `owedRow`'s own
  // stamp are one rule and not two: `owedRow` reads an agent as absent only for null or undefined
  // (dispatch-owed.mjs), so a host answering `agent_id: ''` or `0` would pass a truthiness test here and mint a row
  // stamped `main_thread: true` that the same answer would make `false` there. A subagent's shell shares the root
  // session's id, so such a row would reach the root session's stop as the root's own. Refusing it writes no row, the
  // dispatch goes on, and the log then proves no judge for that head, which is this module's own stated direction.
  if (!named || caller !== null && caller !== undefined || typeof session !== 'string' || session === '') return 'none';
  const held = readUnattendedMark(session);
  if (!held || held.pending || typeof held.issue !== 'string') return 'none';
  const hash = createHash('sha256').update(call.prompt).digest('hex');
  const brief = briefFor(readLocalState(project, named.pr, named.repo), named.head, named.kind);
  if (brief?.session !== session || brief.brief !== hash || brief.printed === undefined) return 'none';
  const log = readLog(project, config);
  if (log.torn || log.skipped) return 'none';
  if (log.rows.some((row) => ['judge_brief', 'dispatch'].includes(row?.event) && row.brief_mark === mark)) return 'none';
  if (isJudged(project, config, mark)) return 'none';
  const pull = pullOf(named, held, deadline, forge);
  if (pull !== 'own') return pull === 'unread' ? 'unread' : 'none';
  if (!takeJudged(project, config, mark)) return 'none';
  // `main_thread` is true here with nothing to read: the check above refused every call carrying an `agent_id` at all,
  // by presence as owedRow reads it, so the row is the session's main thread's own (dispatch-owed.mjs).
  appendEvent(project, config, { event: 'judge_brief', ts: stamp(now()), session_id: session, main_thread: true, brief_mark: mark, prompt_sha256: hash });
  return 'wrote';
}
