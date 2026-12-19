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
//   - the dispatch log, read whole, holds no `judge_brief` and no `dispatch` row with the mark;
//   - last, this call takes the mark in the judged store (judged-store.mjs). The session can write the review record, so
//     it could replay a brief whose rows rotated away; it cannot write that store. So a head gets one row, and a second
//     dispatch none. An append that then fails leaves the mark taken: the head's one judge is spent, and its findings
//     wait for the Human.
// Anything else writes no row, and judgeEvidence then proves no judge. It never refuses the dispatch.

import { createHash } from 'node:crypto';

import { appendEvent, readLog, stamp } from '../dispatch-log.mjs';
import { briefMark } from '../dispatch-rows.mjs';
import { repoName } from '../review-gate.mjs';
import { readUnattendedMark } from '../unattended-mark.mjs';
import { takeJudged } from './judged-store.mjs';
import { briefFor, judgeMark, STAND_INS } from './residual-filed.mjs';
import { readLocalState } from './state.mjs';

const MARK = /^([a-z]+)-judge ([\w.-]+\/[\w.-]+)#([1-9]\d{0,14}) ((?:[0-9a-f]{40}|[0-9a-f]{64}))$/u;

// What a judge's mark names, { kind, repo, pr, head }, or null for any other text.
export function readJudgeMark(mark) {
  const [, name, repo, number, head] = MARK.exec(mark ?? '') ?? [];
  const kind = STAND_INS.find((each) => each.name === name);
  if (!kind || repoName(repo) !== repo) return null;
  const pr = Number(number);
  return judgeMark(kind, repo, pr, head) === mark ? { kind, repo, pr, head } : null;
}

// Writes that row for the Agent call in the hook payload `input`, in `project` under its `config`: whether it did.
export function writeJudgeRow(input, project, config, { now = Date.now } = {}) {
  const { session_id: session, agent_id: caller, tool_input: call } = input;
  const mark = briefMark(call?.prompt);
  const named = readJudgeMark(mark);
  if (!named || caller || typeof session !== 'string' || session === '') return false;
  const held = readUnattendedMark(session);
  if (!held || held.pending || typeof held.issue !== 'string') return false;
  const hash = createHash('sha256').update(call.prompt).digest('hex');
  const brief = briefFor(readLocalState(project, named.pr, named.repo), named.head, named.kind);
  if (brief?.session !== session || brief.brief !== hash || brief.printed === undefined) return false;
  const log = readLog(project, config);
  if (log.torn || log.skipped) return false;
  if (log.rows.some((row) => ['judge_brief', 'dispatch'].includes(row?.event) && row.brief_mark === mark)) return false;
  if (!takeJudged(project, config, mark)) return false;
  appendEvent(project, config, { event: 'judge_brief', ts: stamp(now()), session_id: session, brief_mark: mark, prompt_sha256: hash });
  return true;
}
