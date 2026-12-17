// Full autonomy's residual stand-in (docs/config.md#full-autonomy): a finding above low that the disposition table accepted
// on its reviewer's own axes (findings.mjs stepAcceptedHeld) waits for the Human, at `aidrian pr auto-merge --check` and
// at the merge guard's round cap. This stand-in lets the merge go on in the Human's place once each such residual is
// filed as a follow-up issue and a fresh product-manager judge accepted it, decided by this code from records, the
// dispatch log, and the forge, never from a model's word alone.
//
// `aidrian pr file-residuals <PR> --brief [--head <SHA>] [--repo <OWNER/NAME>]` prints the judge's brief, which this
// code builds from the record, and copies the base branch's decision records and ADRs where the brief names them.
// `aidrian pr file-residuals <PR> --issue <REF> --judge <AGENT_ID> [--head <SHA>] [--repo <OWNER/NAME>]` is its one
// writer, refused to subagents (rules/findings-filed.mjs). It records, in the review record's `substitutes`,
// { kind: "residual-filed", head, follow_up: { issue, url }, findings, residuals, record, brief, handback,
// handback_sha256, judge, comment, by, session, at }, only when all of these hold on the pull request's current head:
//   - scope (residualsAt): the review of the head received its result or stopped at its round limit, nothing owed; every
//     finding the step holds for the Human is a table acceptance with an id, medium at its peak (the highest severity any
//     copy, ruling, or alias of it on record holds), and no security finding: marked, a twin of one, of a security pass,
//     or the security reviewer's (round-cap-filed.mjs ceilingProblem). A late low marked security stays the Human's;
//   - full autonomy on, the review bot's pass of exactly the head, no sign-off the Human owes (round-cap-filed.mjs
//     standInProblem), the host records judge dispatch and telemetry is on (waiver-stand.mjs judgeHostProblem), and the
//     pull request changes no decision record or ADR (decisionPaths), and no other acceptance holds the merge;
//   - the judge (judgeEvidence): the dispatch log holds exactly one dispatch with this head's brief mark, ever, a
//     product-manager's, of the recording session, between the review's outcome and now, whose prompt hash is the hash of
//     the brief this code builds from the record now; that agent id is dispatched once and stopped once (never resumed),
//     and its stop row holds the hash of its handoff file, which is the handoff file's hash now; the verdict in it
//     answers this head and record, and accepts every residual by its id and text hash (verdictOf). A refusal is final;
//   - the follow-up issue: of the pull request's repository, open, no pull request, filed at or after the outcome,
//     naming the pull request and every residual's id (delegation.mjs followUp).
// It then labels the pull request and the issue `aidrian-substitute`, posts a comment that names the stand-in, and
// records the entry; a label or comment that fails records nothing.
//
// At merge, `aidrian pr auto-merge --check` and the merge guard take the entry only through residualStands, which reads
// every check above again, the brief rebuilt from the record and the handoff file read again, and the issue's label and
// the comment on the forge. While it stands, the readers of stepAcceptedHeld leave its ids out (`covered`), and only then.
// A new head voids it; with full autonomy off it stands for nothing. A project run's merge writes a `substituted` row
// under the ledger's lock, at most RESIDUAL_MERGES pull requests a run (round-cap-filed.mjs substitutedRow).

import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../config.mjs';
import { readLog } from '../dispatch-log.mjs';
import { forgeFor } from '../forges/index.mjs';
import { isObject } from '../fs.mjs';
import { resolveFullAutonomy } from '../full-autonomy.mjs';
import { knownPrefix, runGit } from '../git.mjs';
import { detectHost, sessionIdentity } from '../hosts/index.mjs';
// A cycle (pr-auto-merge.mjs → merge-review.mjs → round-cap-filed.mjs → this file), benign while neither uses the
// other's exports as it loads.
import { acceptanceProblem, branchPolicies, trailPolicies, wholeTrail } from '../pr-auto-merge.mjs';
import { stateDir, trailPaths } from '../project.mjs';
import { givenRepo, hostOf, mergeHint } from '../remotes.mjs';
import { prNumber, repoName } from '../review-gate.mjs';
import { followUp, issueRef, readCurrent } from './delegation.mjs';
import { isFindingId, noHigher, recordedFindings, severityOf, stepAcceptedHeld, TABLE_ACCEPTED } from './findings.mjs';
import { baseMovedProblem } from './merge-trust.mjs';
import { ceilingProblem, commentProblem, readMerge, standInProblem, SUBSTITUTE_LABEL, substitutedRow, trailAccepts } from './round-cap-filed.mjs';
import { owed, publishState, readLocalState, sameCommit, SHA_REF, writeLocalState } from './state.mjs';
// A cycle as above (waiver-stand.mjs → waiver.mjs → pr-auto-merge.mjs → ... → this file), benign the same way.
import { WAIVER_DEADLINE_MS } from './waiver.mjs';
import { judgeHostProblem } from './waiver-stand.mjs';

export const RESIDUAL_FILED = 'residual-filed';
// The highest peak severity of a residual the stand-in files and merges past.
export const RESIDUAL_CEILING = 'medium';
// The most pull requests one project run merges on this stand-in, a sibling of waiver.mjs WAIVED_MERGES, counted under
// the ledger's lock: past it, the issue is parked for the Human.
export const RESIDUAL_MERGES = 3;
// The decision records and ADRs every project has by default, from the project root; `decisions.escalateDocs` adds more.
export const DECISION_PATHS = Object.freeze(['docs/adr/', 'docs/decisions/']);
// The judge, as a host names it in the dispatch log: the plugin's product-manager, or a project's.
const JUDGE_TYPE = /^(?:aidrian[:-])?product-manager$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const FULL_SHA = /^[0-9a-f]{40}$/iu;
// The base copies the brief may name, at most.
const BASE_FILES = 500;

const short = (sha) => String(sha).slice(0, 7);
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const text = (value, max = 200) => (typeof value === 'string' && value.trim() !== '' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : null);

// The statuses of a review whose table acceptances the stand-in may stand for.
const STANDS_ON = new Set(['received', 'round_limit']);

// The residuals of `head` the stand-in may stand for: { ok: true, residuals } or { ok: false, why }, each residual
// { id, title, file, line, peak }, sorted by id. See the file's head.
export function residualsAt(state, head) {
  const sha7 = short(head);
  const outcome = isObject(state?.outcome) ? state.outcome : null;
  if (!outcome || typeof outcome.head !== 'string' || !sameCommit(outcome.head, head) || owed(state).length || !STANDS_ON.has(outcome.status)) {
    return { ok: false, why: `the review of head ${sha7} has neither received its result nor stopped at its round limit with nothing owed` };
  }
  const held = stepAcceptedHeld(state);
  if (!held.length) return { ok: false, why: 'the review step accepted no finding that only the Human lets merge' };
  const residuals = new Map();
  for (const finding of held) {
    const id = [finding.ruled_id, finding.id].find(isFindingId);
    const name = id ? `finding ${id}` : 'a finding with no id';
    if (finding.accepted_by !== TABLE_ACCEPTED) return { ok: false, why: `the late-round rule accepted ${name}, a low finding marked security, which only the Human lets merge` };
    if (!id) return { ok: false, why: 'the disposition table accepted a finding with no id, so the follow-up issue cannot list it' };
    const why = ceilingProblem(state, id, RESIDUAL_CEILING);
    if (why) return { ok: false, why };
    if (!residuals.has(id)) residuals.set(id, { id, title: text(finding.title), file: text(finding.file, 300), line: Number.isSafeInteger(finding.line) ? finding.line : null, peak: peakOf(state, id) });
  }
  return { ok: true, residuals: [...residuals.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

// The highest severity any copy of finding `id` on record holds, by its id, a ruling, or an alias.
function peakOf(state, id) {
  const words = recordedFindings(state).filter((each) => each.id === id || each.ruled_id === id || (Array.isArray(each.aliases) && each.aliases.includes(id)))
    .flatMap((each) => [each.severity, each.settled_severity]).map(severityOf).filter(Boolean);
  return words.reduce((peak, word) => (peak === null || noHigher(peak, word) ? word : peak), null);
}

// A residual's text hash: its id, title, file, line, and peak severity.
export const residualHash = ({ id, title, file, line, peak }) => sha256(JSON.stringify([id, title, file, line, peak]));
// The hash of the review record's part the stand-in rests on: the pull request, the outcome on `head`, and each
// residual's text hash. A review step that runs again on the head moves the outcome's time, and so the hash.
export const recordHash = (state, head, residuals) => sha256(JSON.stringify({
  pr: state.pr ?? null, repo: state.repo ?? null, head: String(head).toLowerCase(), status: state.outcome?.status ?? null, at: state.outcome?.at ?? null,
  residuals: residuals.map((each) => [each.id, residualHash(each)]),
}));

// The decision records and ADRs of the project, from the repository root: DECISION_PATHS and each branch's
// `decisions.escalateDocs`, a section's anchor dropped, under the project's folder `prefix`.
export function decisionPaths(policies, prefix = '') {
  const below = typeof prefix === 'string' && prefix !== '' ? prefix.replace(/\/?$/u, '/') : '';
  const listed = [policies?.policy, policies?.basePolicy].flatMap((config) => (Array.isArray(config?.decisions?.escalateDocs) ? config.decisions.escalateDocs : []))
    .filter((each) => typeof each === 'string').map((each) => each.split('#')[0]).filter(Boolean);
  return [...new Set([...DECISION_PATHS, ...listed].map((each) => `${below}${each}`))].sort();
}

// The changed files of `files` ({ path } or a path) that are a decision record or an ADR of `paths`.
export function decisionChanges(files, paths) {
  return (files ?? []).map((each) => (typeof each === 'string' ? each : each?.path)).filter((file) => typeof file === 'string')
    .filter((file) => paths.some((each) => (each.endsWith('/') ? file.startsWith(each) : file === each || file.startsWith(`${each}/`))));
}

// The brief's first line: the dispatch log keeps it as the row's `brief_mark` (dispatch-rows.mjs briefMark).
export const judgeMark = (repo, pr, head) => `residual-judge ${String(repo).toLowerCase()}#${pr} ${String(head).toLowerCase()}`;
// The judge's handoff file, in the state folder's `dispatch/`, named for the product-manager, so the stop hook writes the
// judge's report there and records its hash (delivery-check.mjs briefHandoffs).
export const handbackPath = (state, pr, head) => path.join(state, 'dispatch', `residual-${pr}-${short(head).toLowerCase()}-product-manager.json`);
const handbackShaped = (file, pr, head) => typeof file === 'string' && path.isAbsolute(file) && path.basename(path.dirname(file)) === 'dispatch'
  && path.basename(file) === `residual-${pr}-${short(head).toLowerCase()}-product-manager.json`;
// The folder the base branch's decision records and ADRs are copied to for the judge, beside the handoff's state folder.
export const baseFolderOf = (handback) => path.join(path.dirname(path.dirname(handback)), 'tmp', `${path.basename(handback, '.json')}-base`);

// The judge's brief, built from the record alone: the same inputs give the same text, and so the same hash.
export function briefText({ repo, pr, head, base, residuals, record, paths, handback }) {
  const lower = String(head).toLowerCase();
  return [
    `<!-- aidrian-brief: ${judgeMark(repo, pr, head)} -->`,
    `You are the product-manager judge of full autonomy's residual stand-in for pull request ${repoName(repo) ?? repo}#${pr} at head ${lower}, base branch ${base}.`,
    'The review step accepted the residuals below on their reviewers\' own axes, each medium at its peak. Each merges unfixed, filed as a follow-up issue, only if you accept it: your verdict stands in for the Human\'s answer.',
    '',
    `Read the decision records and ADRs as the base branch commits them, copied to ${baseFolderOf(handback)}, never the branch's own copy. The paths: ${paths.join(', ')}. Read the project's product_sensitive knowledge too.`,
    '',
    'Residuals:',
    ...residuals.map((each) => `- ${each.id} (hash ${residualHash(each)}): ${JSON.stringify(each.title ?? '')} at ${each.file ?? 'no file'}${each.line === null ? '' : `:${each.line}`}, ${each.peak}`),
    '',
    'Accept a residual only when it contradicts no decision or ADR there and breaks no user-facing or business outcome the product rules keep. Otherwise refuse it. Judge each on its own.',
    'End your turn with this JSON object as your whole last message, one entry for each residual, verdict "accept" or "refuse":',
    JSON.stringify({ head: lower, record, residuals: residuals.map((each) => ({ id: each.id, hash: residualHash(each), verdict: 'accept|refuse', reason: '...' })) }),
    '',
    `Handoff file: ${handback}`,
  ].join('\n');
}

// What the dispatch log shows of the judge: { hash }, its handoff file's hash as its stop row records it, or { problem }.
// `rows` the log's rows, `mark` and `brief` this head's, `since` the outcome's time, `until` the verdict's, `judge` the
// agent id, `session` the recording session, `handback` the handoff file.
export function judgeEvidence({ rows, mark, brief, since, until, judge, session, handback }) {
  const marked = rows.filter((row) => row?.event === 'dispatch' && row.brief_mark === mark);
  if (!marked.length) return { problem: 'the dispatch log holds no dispatch of a judge with this head\'s brief' };
  if (marked.length > 1) return { problem: `the dispatch log holds ${marked.length} dispatches with this head's brief, and a head takes one judge only: its verdict is final` };
  const [row] = marked;
  if (!JUDGE_TYPE.test(String(row.agent_type ?? ''))) return { problem: 'the agent dispatched with this head\'s brief is no fresh product-manager' };
  if (row.prompt_sha256 !== sha256(brief)) return { problem: 'the judge was dispatched with another brief than the record gives now' };
  if (typeof judge !== 'string' || row.agent_id !== judge) return { problem: 'the judge this head\'s brief was dispatched to is another agent than --judge names' };
  if (typeof session !== 'string' || session === '' || row.session_id !== session) return { problem: 'the judge was not dispatched by this session, or the host gives no session id' };
  const at = Date.parse(row.ts ?? '');
  const from = Date.parse(since ?? '');
  if (Number.isNaN(at) || Number.isNaN(from) || at < from || at > until) return { problem: 'the judge was not dispatched between the review\'s outcome and the verdict' };
  if (rows.filter((each) => each?.event === 'dispatch' && each.agent_id === judge).length !== 1) return { problem: 'the judge was dispatched more than once' };
  const stops = rows.filter((each) => each?.event === 'stop' && each.agent_id === judge);
  if (stops.length !== 1) return { problem: stops.length ? 'the judge stopped more than once, so it was resumed, and a resumed judge never stands' : 'the dispatch log holds no stop of the judge' };
  const hash = isObject(stops[0].output_sha256) ? stops[0].output_sha256[handback] : undefined;
  if (typeof hash !== 'string' || !SHA256.test(hash)) return { problem: 'the stop hook recorded no hash of the judge\'s handoff file' };
  const stopped = Date.parse(stops[0].ts ?? '');
  if (Number.isNaN(stopped) || stopped > until) return { problem: 'the judge\'s stop is not before the verdict' };
  return { hash };
}

// The judge's verdict in its handoff file's `content`: { accepted: true }, { refused } naming the first residual it
// refused, or { problem } when it does not answer this head, record, and every residual by its id and hash, once each.
export function verdictOf(content, { head, record, residuals }) {
  let value;
  try {
    value = JSON.parse(content);
  } catch {
    return { problem: 'the judge\'s handoff file holds no JSON verdict' };
  }
  if (!isObject(value) || String(value.head ?? '').toLowerCase() !== String(head).toLowerCase() || value.record !== record || !Array.isArray(value.residuals)) {
    return { problem: 'the judge\'s verdict does not answer this head and record' };
  }
  if (value.residuals.length !== residuals.length) return { problem: 'the judge\'s verdict does not answer every residual once' };
  for (const each of residuals) {
    const answers = value.residuals.filter((answer) => isObject(answer) && answer.id === each.id);
    if (answers.length !== 1 || answers[0].hash !== residualHash(each)) return { problem: `the judge's verdict does not answer finding ${each.id} as the record holds it` };
    if (answers[0].verdict !== 'accept') return { refused: `the judge refused finding ${each.id}` };
  }
  return { accepted: true };
}

// The route the gate's refusal names under full autonomy while no stand-in is recorded for a head whose residuals
// qualify (residualsAt): the writer's first step, whose `next` says the rest.
export const residualRoute = (pr) => `under full autonomy, a product-manager judge may stand in for the Human on these residuals: run \`aidrian pr file-residuals ${pr} --brief\` as its own command, and follow its \`next\``;

// The entry recorded for a merge of `head`: the last `substitutes` entry of this kind for that head, at or after the
// outcome; else null. An outcome or entry whose time cannot be read lets none stand.
export function residualFor(state, head) {
  const last = (Array.isArray(state?.substitutes) ? state.substitutes : [])
    .filter((entry) => isObject(entry) && entry.kind === RESIDUAL_FILED && typeof entry.head === 'string' && sameCommit(entry.head, head)).at(-1) ?? null;
  if (!last) return null;
  const since = Date.parse(state.outcome?.at ?? '');
  const at = Date.parse(last.at ?? '');
  return !Number.isNaN(since) && !Number.isNaN(at) && at >= since ? last : null;
}

// The comment the writer posts: the marker, then what stood in for the Human, for which head, the issue, and the ids.
export function residualComment({ head, issue, url, ids }) {
  return [
    `<!-- aidrian-substitute:${RESIDUAL_FILED} ${String(head).toLowerCase()} -->`,
    `**Residuals: filed and judged, in place of the Human's answer** (\`${RESIDUAL_FILED}\`, full autonomy)`,
    '',
    `The review step accepted ${ids.join(', ')} on ${ids.length === 1 ? 'its reviewer\'s' : 'their reviewers\''} axes, above low severity. Under full autonomy, a fresh product-manager judge accepted ${ids.length === 1 ? 'it' : 'them'} against the base branch's decisions, and ${ids.length === 1 ? 'it is' : 'they are'} filed as ${issue}${url ? ` (${url})` : ''}, so head \`${short(head)}\` may merge with no answer of the Human on ${ids.length === 1 ? 'it' : 'them'}. A new head voids this.`,
  ].join('\n');
}

// Why no residual stand-in may be recorded or stand for `head`, whatever the judge said: standInProblem's, the host
// `runHost` and telemetry (waiver-stand.mjs judgeHostProblem), or a changed decision record or ADR; null when none. A
// `runHost` of null skips the host: the merge guard reads the log the writer's host was confirmed for. A read that
// fails throws.
function standProblem({ config, state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs, runHost }) {
  const blocked = standInProblem({ state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs });
  if (blocked) return blocked.problem;
  const unconfirmed = runHost === null ? null : judgeHostProblem({ host: runHost, config });
  if (unconfirmed) return unconfirmed;
  const files = wholeTrail(forge, trail, { repo, host, number: pr });
  if (files.filesProblem) return files.filesProblem;
  const changed = decisionChanges(files.files, decisionPaths(policies, prefix));
  return changed.length ? `the pull request changes ${changed.slice(0, 3).map((each) => JSON.stringify(each)).join(', ')}, a decision record or ADR, while it holds a residual above low, which only the Human lets merge` : null;
}

// Whether the entry recorded for `head` stands at merge: { substitute, covered } with `covered` the Set of its finding
// ids, or { problem }. It reads everything the writer checked again: the scope, the stand-in's checks, the judge from
// the dispatch log (`project`, `config`) with the brief rebuilt from the record and the handoff file read again, the
// issue and its label through `forge`, and the comment in `trail`. `runHost` as standProblem's. Never throws.
export function residualStands({ project, config = null, state, head, base, autonomy, policies, trail, forge, repo, url, pr, host, prefix, signoffs = null, runHost = null }) {
  try {
    const entry = residualFor(state, head);
    if (!entry) return { problem: `no residual stand-in is recorded for head ${short(head)} (\`aidrian pr file-residuals\`)` };
    const scope = residualsAt(state, head);
    if (!scope.ok) return { problem: scope.why };
    const ids = scope.residuals.map((each) => each.id);
    const record = recordHash(state, head, scope.residuals);
    const hashes = Object.fromEntries(scope.residuals.map((each) => [each.id, residualHash(each)]));
    if (JSON.stringify(entry.findings) !== JSON.stringify(ids) || !isObject(entry.residuals) || JSON.stringify(entry.residuals) !== JSON.stringify(hashes) || entry.record !== record) {
      return { problem: 'the residuals or the record changed since the stand-in was recorded' };
    }
    const settings = config ?? loadConfig(project).config;
    const blocked = standProblem({ config: settings, state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs, runHost });
    if (blocked) return { problem: blocked };
    if (!handbackShaped(entry.handback, pr, head)) return { problem: 'the stand-in names no handoff file of this head\'s judge' };
    const brief = briefText({ repo, pr, head, base, residuals: scope.residuals, record, paths: decisionPaths(policies, prefix), handback: entry.handback });
    if (entry.brief !== sha256(brief)) return { problem: 'the judge\'s brief the record gives now is not the one the stand-in recorded' };
    const judged = judgeOf({ project, config: settings, state, head, brief, judge: entry.judge, session: entry.session, handback: entry.handback, until: Date.parse(entry.at), residuals: scope.residuals, record, repo, pr });
    if (judged.problem) return judged;
    if (judged.hash !== entry.handback_sha256) return { problem: 'the judge\'s handoff file is not the one the stand-in recorded' };
    const issue = followUp(forge, { pr, issue: issueRef(entry.follow_up?.issue) }, { repo, url, since: state.outcome.at, ids });
    if (!issue.labels.includes(SUBSTITUTE_LABEL)) return { problem: `issue ${issue.ref} does not carry the ${SUBSTITUTE_LABEL} label` };
    const posted = residualComment({ head, issue: entry.follow_up.issue, url: typeof entry.follow_up.url === 'string' ? entry.follow_up.url : null, ids });
    const comment = commentProblem({ trail, entry, posted, forge, repo, host: host ?? (typeof url === 'string' ? hostOf(url) : null), pr });
    if (comment) return { problem: comment.problem };
    return { substitute: { kind: RESIDUAL_FILED, head: entry.head, issue: issue.ref, findings: ids }, covered: new Set(ids) };
  } catch (error) {
    return { problem: firstLine(error) };
  }
}

// What the merge guard makes of the entry for a merge no Human attends of a head whose review received its result:
// { allow: true, take? } when no entry is recorded for the head or no table acceptance is held, or when it stands
// (residualStands, the host skipped), else { allow: false, why }. The forge's reads and the review trail fall in the
// hook's one deadline (round-cap-filed.mjs readMerge, waiver.mjs budgetedForge); a read that fails refuses. `take`, for
// a project run's session (`memo.run`), writes the `substituted` row under the ledger's lock within the run's budget
// (RESIDUAL_MERGES), once every other check of the merge passed (merge-review.mjs takeWaived).
export function guardResidual({ project, state, pr, head, repo = null, view = null, forge = null, startedAt, now = Date.now, memo = null, destination = null }) {
  if (!residualFor(state, head) || !stepAcceptedHeld(state).length) return { allow: true };
  const cannot = (why) => ({ allow: false, why: `the residuals filed for head ${short(head)} cannot stand in for the Human: ${why}` });
  try {
    const deadline = startedAt + WAIVER_DEADLINE_MS;
    const read = readMerge({ project, pr, repo, view, forge, startedAt, now, memo, destination, shared: {}, deadline });
    if (!read) return cannot('the forge could not be read in time; running the merge once more is safe');
    if (read.wrong) return cannot(read.wrong);
    const autonomy = resolveFullAutonomy({ project, policies: read.policies, base: read.base });
    const stand = residualStands({ project, state, head, base: read.base, autonomy, policies: read.policies, trail: read.trail, forge: read.reads, repo: read.home, url: read.seen.url, pr, host: read.host, prefix: read.prefix });
    if (stand.problem) return cannot(stand.problem);
    if (!memo || memo.run === undefined) return { allow: true };
    const take = () => {
      if (now() > deadline) return 'the hook ran out of time to write the stand-in to the project run\'s ledger';
      return substitutedRow({ home: memo.home ?? project, run: memo.run, pr, head, substitute: stand.substitute, waitMs: Math.max(0, Math.min(1000, Math.floor(deadline - now()))), limit: RESIDUAL_MERGES });
    };
    return { allow: true, take };
  } catch (error) {
    return cannot(firstLine(error));
  }
}

// The judge's verdict, proven: { hash } of its handoff file when the dispatch log shows a fresh judge of this head's
// brief, the file is the one its stop recorded, and it accepts every residual; else { problem }, or { problem, refused }.
function judgeOf({ project, config, state, head, brief, judge, session, handback, until, residuals, record, repo, pr }) {
  let rows;
  try {
    rows = readLog(project, config).rows;
  } catch {
    return { problem: 'the dispatch log cannot be read, so the judge\'s dispatch cannot be confirmed' };
  }
  const evidence = judgeEvidence({ rows, mark: judgeMark(repo, pr, head), brief, since: state.outcome?.at, until, judge, session, handback });
  if (evidence.problem) return evidence;
  let content;
  try {
    if (!lstatSync(handback).isFile()) return { problem: 'the judge\'s handoff file is no regular file' };
    content = readFileSync(handback);
  } catch {
    return { problem: 'the judge\'s handoff file cannot be read' };
  }
  const hash = createHash('sha256').update(content).digest('hex');
  if (hash !== evidence.hash) return { problem: 'the judge\'s handoff file changed since its stop' };
  const verdict = verdictOf(content.toString('utf8'), { head, record, residuals });
  if (verdict.refused) return { problem: `${verdict.refused}: a refusal on a head is final, and the Human decides`, refused: true };
  if (verdict.problem) return { problem: `${verdict.problem}: a head takes one judge only, so the Human decides` };
  return { hash };
}

// The base branch's decision records and ADRs at `commit`, through git in `root`: [{ path, text }], or a throw.
const gitBaseDocs = (root) => (commit, paths) => {
  const listed = runGit(['ls-tree', '-r', '-z', '--full-tree', '--name-only', commit, '--', ...paths], root);
  if (listed.status !== 0) throw new Error(`git cannot read the base commit ${short(commit)} here: fetch the base branch first`);
  const files = listed.stdout.split('\0').filter(Boolean);
  if (files.length > BASE_FILES) throw new Error(`the base branch holds ${files.length} decision records and ADRs, more than the ${BASE_FILES} a brief copies`);
  return files.map((file) => {
    const shown = runGit(['show', `${commit}:${file}`], root);
    if (shown.status !== 0) throw new Error(`git cannot read ${file} at the base commit ${short(commit)}`);
    return { path: file, text: shown.stdout };
  });
};

// Writes `docs` to `folder`, emptied first.
function copyBase(folder, docs) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const doc of docs) {
    const target = path.join(folder, doc.path);
    if (!target.startsWith(`${folder}${path.sep}`)) throw new Error(`the base branch names a path outside the copy: ${JSON.stringify(doc.path)}`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, doc.text);
  }
}

// `aidrian pr file-residuals <PR> (--brief | --issue <REF> --judge <AGENT_ID>) [--head <SHA>] [--repo <OWNER/NAME>]`.
export function parseResiduals(args) {
  const [ref, ...rest] = args;
  const pr = typeof ref === 'string' && !ref.startsWith('-') ? prNumber(ref) : null;
  if (!pr) throw new Error('file-residuals needs a pull request number');
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    if (flag === '--brief') {
      flags.brief = true;
      continue;
    }
    if (!['--issue', '--judge', '--head', '--repo'].includes(flag)) throw new Error(`unknown argument: ${flag}`);
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    flags[flag.slice(2)] = value;
  }
  if (flags.brief && (flags.issue !== undefined || flags.judge !== undefined)) throw new Error('--brief prints the judge\'s brief, and takes neither --issue nor --judge');
  if (!flags.brief && (flags.issue === undefined || flags.judge === undefined)) throw new Error('--issue and --judge are required: the open follow-up issue that files the residuals, and the agent id of the product-manager the brief was dispatched to');
  if (flags.head !== undefined && !SHA_REF.test(flags.head)) throw new Error('--head must be a commit SHA');
  return { pr, brief: flags.brief === true, issue: flags.issue === undefined ? null : issueRef(flags.issue), judge: flags.judge ?? null, head: flags.head ?? null, repo: flags.repo === undefined ? null : givenRepo(flags.repo) };
}

// `aidrian pr file-residuals`: the brief, or the writer. `deps.forge` replaces the forge, `deps.repo` the resolved
// repository, `deps.env` the environment, `deps.autonomy(policies, base)` full autonomy's answer, `deps.host` the host
// this runs under, `deps.prefix` the project's folder, `deps.baseDocs(commit, paths)` the base branch's decision records,
// and `deps.now` the clock, in tests. Each refusal throws and records nothing.
export async function runFileResiduals(args, project, config, deps = {}) {
  const opts = parseResiduals(args);
  const forge = deps.forge ?? forgeFor(undefined);
  const { prRepo } = await import('../review-gate.mjs');
  const repo = deps.repo ?? prRepo(project, opts.pr, opts.repo, forge);
  const { pr } = opts;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const { view, current, state, local, comments, committed, onPr } = await readCurrent(project, config, { forge, repo, pr });
  if (!sameCommit(opts.head ?? current, current)) throw new Error(`the pull request's head is ${short(current)}, not ${short(opts.head)}: the stand-in binds to the current head`);
  const refuse = (why) => new Error(`the residuals cannot stand in for the Human: ${why}. The Human decides, as \`aidrian pr auto-merge --check\` says`);
  const scope = residualsAt(state, current);
  if (!scope.ok) throw refuse(scope.why);
  const host = typeof view.url === 'string' ? hostOf(view.url) : null;
  const prefix = deps.prefix ?? knownPrefix(project.root);
  if (!host || prefix === null) throw new Error('cannot read the pull request\'s host, or the project\'s folder in the repository');
  const trail = forge.reviewTrail(repo, pr, { host, paths: trailPaths(prefix) });
  const base = view.baseRefName;
  const moved = baseMovedProblem(trail, base);
  if (moved) throw refuse(moved);
  const policies = trailPolicies(trail, { repo, base }, prefix) ?? branchPolicies(forge, { repo, host, base }, prefix);
  const autonomy = deps.autonomy ? deps.autonomy(policies, base) : resolveFullAutonomy({ project, policies, base });
  const blocked = standProblem({ config, state, head: current, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs: deps.signoffs ?? null, runHost: deps.host ?? detectHost({ env }) });
  if (blocked) throw refuse(blocked);
  const ids = scope.residuals.map((each) => each.id);
  // Another acceptance that holds the merge, as the merge reads it: the stand-in would stand for nothing.
  const held = acceptanceProblem(state, current, trailAccepts(trail, policies), new Set(ids));
  if (held) throw refuse(held);
  const record = recordHash(state, current, scope.residuals);
  const handback = handbackPath(stateDir(project, { config }), pr, current);
  const brief = briefText({ repo, pr, head: current, base, residuals: scope.residuals, record, paths: decisionPaths(policies, prefix), handback });
  let rows;
  try {
    rows = readLog(project, config).rows;
  } catch (error) {
    throw new Error(`the dispatch log cannot be read (${firstLine(error)})`);
  }
  const mark = judgeMark(repo, pr, current);
  if (opts.brief) {
    if (rows.some((row) => row?.event === 'dispatch' && row.brief_mark === mark)) throw refuse(`a judge was dispatched with the brief of head ${short(current)} already, and a head takes one judge only`);
    const commit = trail?.baseOid;
    if (typeof commit !== 'string' || !FULL_SHA.test(commit)) throw new Error('the forge gives no full commit of the base branch, so its decision records cannot be copied for the judge');
    copyBase(baseFolderOf(handback), (deps.baseDocs ?? gitBaseDocs(project.root))(commit, decisionPaths(policies, prefix)));
    const next = `dispatch one fresh \`product-manager\` in the foreground, never a fork or a resumed agent, with \`brief\` as its whole prompt, unchanged; then run \`aidrian pr file-residuals ${pr} --issue <issue> --judge <its agent id> --head ${current}\` as its own command, after filing one open follow-up issue that names #${pr} and ${ids.join(', ')}`;
    console.log(JSON.stringify({ status: 'brief', pr, head: current, base, base_commit: commit, sha256: sha256(brief), handback, brief, next }, null, 2));
    return 0;
  }
  const session = sessionIdentity(env).session ?? null;
  const judged = judgeOf({ project, config, state, head: current, brief, judge: opts.judge, session, handback, until: now(), residuals: scope.residuals, record, repo, pr });
  if (judged.problem) throw refuse(judged.problem);
  const issue = followUp(forge, { pr, issue: opts.issue }, { repo, url: view.url, since: state.outcome.at, ids });
  const number = issueRef(issue.ref).number;
  try {
    forge.addLabels(repo, pr, [SUBSTITUTE_LABEL], { host });
    forge.addLabels(repo, number, [SUBSTITUTE_LABEL], { host });
  } catch (error) {
    throw new Error(`could not label the pull request and issue ${issue.ref} ${SUBSTITUTE_LABEL} (${firstLine(error)}): nothing is recorded`);
  }
  let posted;
  try {
    posted = forge.postComment(repo, pr, residualComment({ head: current, issue: issue.ref, url: issue.url, ids }), { host });
  } catch (error) {
    throw new Error(`could not post the comment that names the stand-in (${firstLine(error)}): nothing is recorded, and the merge waits`);
  }
  if (!Number.isSafeInteger(posted?.id)) throw new Error('the forge gave no id for the comment that names the stand-in: nothing is recorded, and the merge waits');
  const by = runGit(['config', 'user.name'], project.root).stdout?.trim() || 'unknown';
  const entry = {
    kind: RESIDUAL_FILED, head: current, follow_up: { issue: issue.ref, url: issue.url }, findings: ids,
    residuals: Object.fromEntries(scope.residuals.map((each) => [each.id, residualHash(each)])), record, brief: sha256(brief), handback,
    handback_sha256: judged.hash, judge: opts.judge, comment: posted.id, by, session, at: new Date(now()).toISOString(),
  };
  state.substitutes = [...(Array.isArray(state.substitutes) ? state.substitutes : []), entry];
  // A request or a review step written since the read would be lost under this write: refused, and nothing written.
  const again = readLocalState(project, pr, repo);
  if ((again?.revision ?? null) !== (local?.revision ?? null)) throw new Error(`the review record of #${pr} changed while the stand-in was recorded: run again`);
  writeLocalState(project, state, { repo });
  let summaryError = null;
  if (onPr) {
    const { postContext } = await import('./dispatch.mjs');
    const io = { comments: () => comments, post: (body) => forge.postComment(repo, pr, body), edit: (id, body) => forge.editComment(repo, id, body), viewer: () => forge.viewer() };
    summaryError = publishState(state, io, 'residuals filed', postContext({ forge, repo, n: pr, project, configs: [committed, config], env }));
  }
  const next = `merge with \`${mergeHint({ where: `${host}/${repoName(repo) ?? repo}`, pr, head: current })}\` once \`aidrian pr auto-merge --check\` allows it: it and the merge guard take this stand-in only after reading the judge, the issue, the comment, and the review bot's pass again`;
  const substitute = { kind: entry.kind, head: entry.head, follow_up: entry.follow_up, findings: ids, comment: entry.comment };
  console.log(JSON.stringify({ status: 'recorded', pr, substitute, next, ...(summaryError ? { summary_error: summaryError } : {}) }, null, 2));
  return 0;
}
