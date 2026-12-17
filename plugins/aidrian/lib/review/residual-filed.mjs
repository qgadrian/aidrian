// Full autonomy's residual stand-in (docs/config.md#full-autonomy): a finding above low that the disposition table accepted
// on its reviewer's own axes (findings.mjs stepAcceptedHeld) waits for the Human, at `aidrian pr auto-merge --check` and
// at the merge guard. This stand-in lets the merge go on in the Human's place once each such residual is filed as a
// follow-up issue and a fresh product-manager judge accepted it, decided by this code from records, the dispatch log,
// git, and the forge, never from a model's word alone.
//
// `aidrian pr file-residuals <PR> --brief [--head <SHA>] [--repo <OWNER/NAME>]` builds the judge's brief from the record,
// copies the base branch's decision records for it, records in the review record's `residualBriefs` that the head's one
// brief was issued, { head, brief, base, decisions, folder, session, at }, and prints it. A head takes one brief, ever:
// a second is refused, whatever the dispatch log still holds, so a refusal is final across the log's rotation.
// `aidrian pr file-residuals <PR> --issue <REF> --judge <AGENT_ID> --verdict-file <PATH> [--head <SHA>] [--repo <OWNER/NAME>]`
// is its one writer. Both are refused to subagents (rules/findings-filed.mjs). The writer records, in the review
// record's `substitutes`, { kind: "residual-filed", head, follow_up: { issue, url }, findings, residuals, record, brief,
// verdict, verdict_sha256, judge, dispatcher, comment, by, session, at }, only when all of these hold on the current head:
//   - scope (residualsAt): the review of the head received its result or stopped at its round limit, nothing owed; every
//     finding the step holds for the Human is a table acceptance with an id, medium at its peak (the highest severity any
//     copy, ruling, or alias of it on record holds), and no security finding: marked, a twin of one, of a security pass,
//     or the security reviewer's (round-cap-filed.mjs ceilingProblem). A late low marked security stays the Human's;
//   - full autonomy on, the review bot's pass of exactly the head, no sign-off the Human owes (round-cap-filed.mjs
//     standInProblem), the host records judge dispatch and telemetry is on (waiver-stand.mjs judgeHostProblem), no other
//     acceptance holds the merge (pr-auto-merge.mjs acceptanceProblem), and the pull request changes no decision record
//     (changedDecisions): a Markdown file with a decision marker at the base or the head (decisions.mjs
//     markerFilesIn), or a file the ADR folder or an `escalateDocs` entry of either branch covers, under the resolver's
//     path rules (decisions.mjs docMatches);
//   - the brief: the one recorded for the head, which the record, the base commit and its decision records' digest
//     (baseDecisions), and the policies' entries give again, with the copy the judge read still those records;
//   - the judge (judgeEvidence): the dispatch log, whole since the brief was issued, holds exactly one dispatch with this
//     head's brief mark, a product-manager's, by the recording session's main thread, started after the brief and before
//     now, whose prompt hash is the brief's; that agent id is dispatched once, and its last stop ended its work, every
//     stop before it sent back (never resumed), with `output_sha256` the hash of the verdict file's text (dispatch-rows.mjs
//     reportHash): the verdict is the judge's own final report. It answers this head and record, and accepts every
//     residual by its id and text hash (verdictOf). A refusal is final;
//   - the follow-up issue: of the pull request's repository, open, no pull request, filed at or after the outcome,
//     naming the pull request and every residual's id (delegation.mjs followUp).
// It then labels the pull request and the issue `aidrian-substitute`, posts a comment that names the stand-in, and
// records the entry; a label or comment that fails records nothing.
//
// At merge, `aidrian pr auto-merge --check` and the merge guard take the entry only through residualStands, which reads
// every check above again: the brief rebuilt, the judge from the dispatch log with the verdict the entry holds, the base's
// decision records again when the base moved, and the issue's label and the comment on the forge. While it stands, the
// readers of stepAcceptedHeld leave its ids out (`covered`), and only then. A new head voids it; with full autonomy off it
// stands for nothing. A merge no Human attends of a head the step holds a finding of passes the merge guard only while it
// stands (guardResidual). A project run's merge writes a `substituted` row under the ledger's lock, at most
// RESIDUAL_MERGES pull requests a run (round-cap-filed.mjs substitutedRow).

import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../config.mjs';
import { ADR_FOLDER, docMatches, markerFilesIn, withResolvedEntries } from '../decisions.mjs';
import { readLog } from '../dispatch-log.mjs';
import { mainDispatcher, reportHash } from '../dispatch-rows.mjs';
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
import { BOT_WAIT, ceilingProblem, commentProblem, readMerge, standInProblem, SUBSTITUTE_LABEL, substitutedRow, trailAccepts } from './round-cap-filed.mjs';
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
// The judge, as a host names it in the dispatch log: the plugin's product-manager, or a project's.
const JUDGE_TYPE = /^(?:aidrian[:-])?product-manager$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/iu;
// The base copies the brief may name, at most, and the largest verdict file read.
const BASE_FILES = 500;
const VERDICT_BYTES = 1024 * 1024;
// A whole tree's listing, as `aidrian decisions list` reads a branch.
const GIT_READ = { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 };

const short = (sha) => String(sha).slice(0, 7);
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const text = (value, max = 200) => (typeof value === 'string' && value.trim() !== '' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : null);
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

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

// The entries that name the project's decision records besides its markers, from the project root: the ADR folder and
// each branch's `decisions.escalateDocs`, each also in its resolved spelling (decisions.mjs withResolvedEntries).
export function decisionEntries(project, policies) {
  const listed = [policies?.policy, policies?.basePolicy].flatMap((config) => (Array.isArray(config?.decisions?.escalateDocs) ? config.decisions.escalateDocs : []))
    .filter((each) => typeof each === 'string' && each.trim() !== '');
  return [...new Set([ADR_FOLDER, ...withResolvedEntries(project, { escalateDocs: listed }).escalateDocs])].sort();
}

// Whether `file`, from the project root, is a decision record: one of `marked` (lower-case paths) or one an entry covers.
const isDecisionDoc = (file, entries, marked) => marked.has(file.toLowerCase()) || entries.some((entry) => docMatches(entry, file));

// `file`, from the repository root, from the project root `prefix` instead, or null when it is outside the project.
function inProject(file, prefix) {
  const below = typeof prefix === 'string' && prefix !== '' ? prefix.replace(/\/?$/u, '/') : '';
  if (!below) return file;
  return file.toLowerCase().startsWith(below.toLowerCase()) ? file.slice(below.length) : null;
}

// The changed files of `files` ({ path } or a path, from the repository root) that are a decision record: a file of
// `marked` (from the project root), or one an entry of `entries` covers, under the project's folder `prefix`.
export function decisionChanges(files, { prefix = '', entries, marked }) {
  const known = new Set([...marked].map((each) => each.toLowerCase()));
  return (files ?? []).map((each) => (typeof each === 'string' ? each : each?.path)).filter((file) => typeof file === 'string')
    .filter((file) => {
      const own = inProject(file, prefix);
      return own !== null && isDecisionDoc(own, entries, known);
    });
}

// How this code reads the project at a commit through git in its folder: `tree(rev)`, each blob [{ path, oid }] from the
// project root; `marked(rev)`, its Markdown files with a decision marker (decisions.mjs markerFilesIn); and
// `show(rev, file)`, a file's text. Each throws when git cannot answer, as on a commit this clone has not fetched.
export function gitDecisionReads(project) {
  const root = project.root;
  return {
    tree: (rev) => {
      const listed = runGit(['ls-tree', '-r', '-z', rev], root, GIT_READ);
      if (listed.status !== 0) throw new Error(`git cannot read commit ${short(rev)} here: fetch it first`);
      return listed.stdout.split('\0').filter(Boolean).map((line) => /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/u.exec(line)).filter(Boolean)
        .map(([, oid, file]) => ({ path: file, oid }));
    },
    marked: (rev) => {
      const files = markerFilesIn(root, rev);
      if (files === null) throw new Error(`git cannot search commit ${short(rev)} for decision markers here: fetch it first`);
      return files;
    },
    show: (rev, file) => {
      const shown = runGit(['show', `${rev}:./${file}`], root, GIT_READ);
      if (shown.status !== 0) throw new Error(`git cannot read ${file} at commit ${short(rev)}`);
      return shown.stdout;
    },
  };
}

// The project's decision records at the base commit `commit`, through `reads` (gitDecisionReads): { docs, digest },
// `docs` each [{ path, oid }] by path, and `digest` the hash of `entries` and every doc's path and blob. A throw when git
// cannot read the commit, or it holds more than BASE_FILES.
export function baseDecisions(reads, commit, entries) {
  const marked = new Set(reads.marked(commit).map((each) => each.toLowerCase()));
  const docs = reads.tree(commit).filter(({ path: file }) => isDecisionDoc(file, entries, marked)).sort(byPath);
  if (docs.length > BASE_FILES) throw new Error(`the base branch holds ${docs.length} decision records, more than the ${BASE_FILES} a brief copies`);
  return { docs, digest: sha256(JSON.stringify({ entries, docs: docs.map((doc) => [doc.path, doc.oid]) })) };
}

// Why the pull request changes a decision record while it holds a residual above low, or null: the trail's whole file
// list (pr-auto-merge.mjs wholeTrail, its renames split), against the marked files of the base commit `commit` and of
// `head`, and `entries`. A list gh cannot give whole is a problem; a git read that fails throws.
function changedDecisions({ forge, trail, repo, host, pr, prefix, entries, reads, commit, head }) {
  const files = wholeTrail(forge, trail, { repo, host, number: pr });
  if (files.filesProblem) return files.filesProblem;
  const marked = new Set([...reads.marked(commit), ...reads.marked(head)]);
  const changed = decisionChanges(files.files, { prefix, entries, marked });
  return changed.length ? `the pull request changes ${changed.slice(0, 3).map((each) => JSON.stringify(each)).join(', ')}, a decision record or ADR, while it holds a residual above low, which only the Human lets merge` : null;
}

// The brief's first line: the dispatch log keeps it as the row's `brief_mark` (dispatch-rows.mjs briefMark).
export const judgeMark = (repo, pr, head) => `residual-judge ${String(repo).toLowerCase()}#${pr} ${String(head).toLowerCase()}`;
// The folder the base branch's decision records are copied to for the judge, in the state folder's `tmp/`.
export const baseFolder = (state, pr, head) => path.join(state, 'tmp', `residual-${pr}-${short(head).toLowerCase()}-base`);

// The judge's brief, built from the record alone: the same inputs give the same text, and so the same hash.
export function briefText({ repo, pr, head, base, commit, decisions, entries, folder, residuals, record }) {
  const lower = String(head).toLowerCase();
  return [
    `<!-- aidrian-brief: ${judgeMark(repo, pr, head)} -->`,
    `You are the product-manager judge of full autonomy's residual stand-in for pull request ${repoName(repo) ?? repo}#${pr} at head ${lower}, base branch ${base} at commit ${commit}.`,
    'The review step accepted the residuals below on their reviewers\' own axes, each medium at its peak. Each merges unfixed, filed as a follow-up issue, only if you accept it: your verdict stands in for the Human\'s answer.',
    '',
    `Read the project's decision records as that base commit holds them, copied to ${folder} (digest ${decisions}), never the branch's own copy: each Markdown file with a decision marker, and what these entries cover: ${entries.join(', ')}. Read the project's product_sensitive knowledge too.`,
    '',
    'Residuals:',
    ...residuals.map((each) => `- ${each.id} (hash ${residualHash(each)}): ${JSON.stringify(each.title ?? '')} at ${each.file ?? 'no file'}${each.line === null ? '' : `:${each.line}`}, ${each.peak}`),
    '',
    'Accept a residual only when it contradicts no decision or ADR there and breaks no user-facing or business outcome the product rules keep. Otherwise refuse it. Judge each on its own.',
    'End your turn with this JSON object alone as your final report, one entry for each residual, verdict "accept" or "refuse", and write no file:',
    JSON.stringify({ head: lower, record, residuals: residuals.map((each) => ({ id: each.id, hash: residualHash(each), verdict: 'accept|refuse', reason: '...' })) }),
  ].join('\n');
}

// The brief recorded for `head`: the last `residualBriefs` entry of that head, or null.
export const briefFor = (state, head) => (Array.isArray(state?.residualBriefs) ? state.residualBriefs : [])
  .filter((entry) => isObject(entry) && typeof entry.head === 'string' && sameCommit(entry.head, head)).at(-1) ?? null;

// What the dispatch log shows of the judge: { hash }, the hash of its final report as its last stop records it, or
// { problem }. `log` is readLog's { rows, skipped }, `mark` and `brief` this head's, `issued` when the brief was recorded,
// `until` the verdict's time, `judge` the agent id, `session` the recording session, and `dispatcher` its main thread as
// a dispatch row names it (dispatch-rows.mjs mainDispatcher).
export function judgeEvidence({ log, mark, brief, issued, until, judge, session, dispatcher }) {
  const rows = Array.isArray(log?.rows) ? log.rows : [];
  if (log?.skipped) return { problem: `the dispatch log holds ${log.skipped} row${log.skipped === 1 ? '' : 's'} it cannot read, so the judge's dispatch cannot be confirmed` };
  const from = Date.parse(issued ?? '');
  if (Number.isNaN(from)) return { problem: 'the record gives no time the judge\'s brief was issued' };
  // Rotation that dropped rows (dispatch-log.mjs rotate) keeps the log whole only from its oldest row on.
  if (rows.some((row) => row?.event === 'rotate' && row.dropped === true)) {
    const oldest = Math.min(...rows.map((row) => Date.parse(row?.ts ?? '')).filter(Number.isFinite));
    if (!(oldest <= from)) return { problem: 'the dispatch log rotated out rows written since the judge\'s brief was issued, so one judge per head cannot be confirmed' };
  }
  const marked = rows.filter((row) => row?.event === 'dispatch' && row.brief_mark === mark);
  if (!marked.length) return { problem: 'the dispatch log holds no dispatch of a judge with this head\'s brief' };
  if (marked.length > 1) return { problem: `the dispatch log holds ${marked.length} dispatches with this head's brief, and a head takes one judge only: its verdict is final` };
  const [row] = marked;
  if (!JUDGE_TYPE.test(String(row.agent_type ?? ''))) return { problem: 'the agent dispatched with this head\'s brief is no fresh product-manager' };
  if (row.prompt_sha256 !== sha256(brief)) return { problem: 'the judge was dispatched with another brief than the record gives now' };
  if (typeof judge !== 'string' || row.agent_id !== judge) return { problem: 'the judge this head\'s brief was dispatched to is another agent than --judge names' };
  if (typeof session !== 'string' || session === '' || row.session_id !== session) return { problem: 'the judge was not dispatched by this session, or the host gives no session id' };
  if (typeof dispatcher !== 'string' || row.dispatcher !== dispatcher) return { problem: 'the judge was dispatched by a subagent, not by this session\'s main thread' };
  // A foreground dispatch's row is written once the judge returned: it started its run's length before.
  const at = Date.parse(row.ts ?? '');
  const start = row.background === true ? at : at - (Number.isFinite(row.duration_ms) ? row.duration_ms : Number.NaN);
  if (Number.isNaN(start)) return { problem: 'the dispatch log does not say when the judge started' };
  if (start < from || at > until) return { problem: 'the judge was not dispatched between its brief and the verdict' };
  if (rows.filter((each) => each?.event === 'dispatch' && each.agent_id === judge).length !== 1) return { problem: 'the judge was dispatched more than once' };
  const stops = rows.filter((each) => each?.event === 'stop' && each.agent_id === judge);
  if (!stops.length) return { problem: 'the dispatch log holds no stop of the judge' };
  if (stops.some((each) => each.session_id !== session)) return { problem: 'the judge stopped in another session than the one that dispatched it' };
  if (stops.slice(0, -1).some((each) => each.sent_back !== true)) return { problem: 'the judge ended its work and ran again, so it was resumed, and a resumed judge never stands' };
  const last = stops.at(-1);
  if (last.sent_back !== false || typeof last.output_sha256 !== 'string' || !SHA256.test(last.output_sha256)) {
    return { problem: 'the judge\'s last stop did not end its work with a final report the stop hook recorded' };
  }
  const stopped = Date.parse(last.ts ?? '');
  if (Number.isNaN(stopped) || stopped < start || stopped > until) return { problem: 'the judge\'s stop is not between its dispatch and the verdict' };
  return { hash: last.output_sha256 };
}

// The judge's verdict in its final report `content`, the JSON object alone or in one fenced block: { accepted: true },
// { refused } naming the first residual it refused, or { problem } when it does not answer this head, record, and every
// residual by its id and hash, once each.
const FENCED = /^```(?:json)?\s*\n([\s\S]*?)\n```$/u;
export function verdictOf(content, { head, record, residuals }) {
  let value;
  try {
    const trimmed = String(content).trim();
    value = JSON.parse(FENCED.exec(trimmed)?.[1] ?? trimmed);
  } catch {
    return { problem: 'the judge\'s final report holds no JSON verdict' };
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

// The route the gate's refusal names under full autonomy while no brief is recorded for a head whose residuals qualify
// (residualsAt) and whose stand-in nothing else blocks: the writer's first step, whose `next` says the rest.
export const residualRoute = (pr) => `under full autonomy, a product-manager judge may stand in for the Human on these residuals: run \`aidrian pr file-residuals ${pr} --brief\` as its own command, and follow its \`next\``;
// The route while the review bot's pass of `head` is pending, the one stable phrase a run waits on (round-cap-filed.mjs
// BOT_WAIT): the writer would refuse until it comes.
export const residualWait = ({ head, why }) => ` Under full autonomy (docs/config.md#full-autonomy), a product-manager judge may stand in for the Human on these residuals only once the review bot passed this head, and ${why}: ${BOT_WAIT} ${short(head)}, then ask again.`;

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
// `runHost` and telemetry (waiver-stand.mjs judgeHostProblem), or another acceptance that holds the merge, read against
// the body at the head through `accepts` (pr-auto-merge.mjs acceptanceProblem, the residuals `ids` covered); null when
// none. A `runHost` of null skips the host: the merge guard reads the log the writer's host was confirmed for. A read
// that fails throws.
function standProblem({ config, state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs, runHost, accepts, ids }) {
  const blocked = standInProblem({ state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs });
  if (blocked) return blocked.problem;
  const unconfirmed = runHost === null ? null : judgeHostProblem({ host: runHost, config });
  if (unconfirmed) return unconfirmed;
  return acceptanceProblem(state, head, accepts ?? trailAccepts(trail, policies), new Set(ids));
}

// Whether the entry recorded for `head` stands at merge: { substitute, covered } with `covered` the Set of its finding
// ids, or { problem }. It reads everything the writer checked again: the scope, the stand-in's checks and every other
// acceptance (`accepts` reads the body at the head, the trail's under its policies unless given), the brief rebuilt from
// the record, the base's decision records again through `reads` (gitDecisionReads) when the trail's base commit moved,
// the judge from the dispatch log (`project`, `config`) with the verdict the entry holds, the issue and its label through
// `forge`, and the comment in `trail`. `runHost` as standProblem's. Never throws.
export function residualStands({ project, config = null, state, head, base, autonomy, policies, trail, forge, repo, url, pr, host, prefix, signoffs = null, runHost = null, accepts = null, reads = null }) {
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
    const blocked = standProblem({ config: settings, state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs, runHost, accepts, ids });
    if (blocked) return { problem: blocked };
    const briefed = briefFor(state, head);
    if (!briefed || briefed.brief !== entry.brief) return { problem: 'the record holds no brief of this head\'s judge that the stand-in names' };
    const entries = decisionEntries(project, policies);
    const brief = briefText({ repo, pr, head, base, commit: briefed.base, decisions: briefed.decisions, entries, folder: briefed.folder, residuals: scope.residuals, record });
    if (sha256(brief) !== entry.brief) return { problem: 'the judge\'s brief the record and the decision settings give now is not the one the stand-in recorded' };
    const moved = baseProblem({ reads: reads ?? gitDecisionReads(project), briefed, entries, trail, forge, repo, host, pr, prefix, head });
    if (moved) return { problem: moved };
    const judged = judgeOf({ project, config: settings, brief, issued: briefed.at, judge: entry.judge, session: entry.session, dispatcher: entry.dispatcher, until: Date.parse(entry.at), verdict: entry.verdict, head, record, residuals: scope.residuals, repo, pr });
    if (judged.problem) return judged;
    if (judged.hash !== entry.verdict_sha256) return { problem: 'the judge\'s verdict is not the one the stand-in recorded' };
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

// Why the base the trail reads now voids the judge's reading of `briefed`'s base, or null: on the base commit the brief
// was built on, none; on another, its decision records hash differently, or the pull request changes one against it.
function baseProblem({ reads, briefed, entries, trail, forge, repo, host, pr, prefix, head }) {
  const commit = trail?.baseOid;
  if (typeof commit === 'string' && commit.toLowerCase() === String(briefed.base).toLowerCase()) return null;
  if (typeof commit !== 'string' || !FULL_SHA.test(commit)) return 'the forge gives no full commit of the base branch, so its decision records cannot be read again';
  if (baseDecisions(reads, commit, entries).digest !== briefed.decisions) return `the base branch's decision records changed since the judge read them at ${short(briefed.base)}: a head takes one judge only, so the Human decides`;
  return changedDecisions({ forge, trail, repo, host, pr, prefix, entries, reads, commit, head });
}

// What the merge guard makes of a merge no Human attends of a head whose review received its result: { allow: true,
// take? } when the step holds no finding for the Human, or when the stand-in recorded for the head covers every one and
// stands (residualStands, the host skipped); else { allow: false, why }, a missing or stale entry included. The forge's
// reads and the review trail fall in the hook's one deadline (round-cap-filed.mjs readMerge, waiver.mjs budgetedForge);
// a read that fails refuses. `take`, for a project run's session (`memo.run`), writes the `substituted` row under the
// ledger's lock within the run's budget (RESIDUAL_MERGES), once every other check of the merge passed
// (merge-review.mjs takeWaived). `reads` replaces the git reads in tests.
export function guardResidual({ project, state, pr, head, repo = null, view = null, forge = null, startedAt, now = Date.now, memo = null, destination = null, reads = null }) {
  const held = stepAcceptedHeld(state);
  if (!held.length) return { allow: true };
  const named = [...new Set(held.map((each) => [each.ruled_id, each.id].find(isFindingId) ?? 'a finding with no id'))].join(', ');
  const cannot = (why) => ({ allow: false, why: `the review step accepted ${named}, which only the Human lets merge, and no residual stand-in stands for head ${short(head)}: ${why}` });
  if (!residualFor(state, head)) return cannot('none is recorded at or after the review\'s outcome (`aidrian pr file-residuals`)');
  try {
    const deadline = startedAt + WAIVER_DEADLINE_MS;
    const read = readMerge({ project, pr, repo, view, forge, startedAt, now, memo, destination, shared: {}, deadline });
    if (!read) return cannot('the forge could not be read in time; running the merge once more is safe');
    if (read.wrong) return cannot(read.wrong);
    const autonomy = resolveFullAutonomy({ project, policies: read.policies, base: read.base });
    const stand = residualStands({ project, state, head, base: read.base, autonomy, policies: read.policies, trail: read.trail, forge: read.reads, repo: read.home, url: read.seen.url, pr, host: read.host, prefix: read.prefix, reads });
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

// The judge's verdict, proven: { hash } of its final report when the dispatch log shows a fresh judge of this head's
// brief, `verdict` is that report, and it accepts every residual; else { problem }.
function judgeOf({ project, config, brief, issued, judge, session, dispatcher, until, verdict, head, record, residuals, repo, pr }) {
  let log;
  try {
    log = readLog(project, config);
  } catch {
    return { problem: 'the dispatch log cannot be read, so the judge\'s dispatch cannot be confirmed' };
  }
  const evidence = judgeEvidence({ log, mark: judgeMark(repo, pr, head), brief, issued, until, judge, session, dispatcher });
  if (evidence.problem) return evidence;
  if (typeof verdict !== 'string' || reportHash(verdict) !== evidence.hash) return { problem: 'the verdict given is not the final report the judge returned, as its stop recorded it' };
  const read = verdictOf(verdict, { head, record, residuals });
  if (read.refused) return { problem: `${read.refused}: a refusal on a head is final, and the Human decides` };
  if (read.problem) return { problem: `${read.problem}: a head takes one judge only, so the Human decides` };
  return { hash: evidence.hash };
}

// A blob's object id for `content`, as git names it, in the hash `oid` is of.
const blobId = (content, oid) => createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

// Writes each of `docs` ({ path, oid }) at `commit` to `folder`, emptied first.
function copyBase(folder, docs, reads, commit) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const doc of docs) {
    const target = path.join(folder, doc.path);
    if (!target.startsWith(`${folder}${path.sep}`)) throw new Error(`the base branch names a path outside the copy: ${JSON.stringify(doc.path)}`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, reads.show(commit, doc.path));
  }
}

// Why the copy in `folder` is not exactly `docs` ({ path, oid }) as the judge was to read them, or null.
function copyProblem(folder, docs) {
  let held;
  try {
    held = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((each) => !each.isDirectory())
      .map((each) => path.relative(folder, path.join(each.parentPath, each.name)).split(path.sep).join('/')).sort();
  } catch {
    return 'the copy of the base branch\'s decision records the judge read is gone';
  }
  if (JSON.stringify(held) !== JSON.stringify(docs.map((doc) => doc.path))) return 'the copy of the base branch\'s decision records the judge read holds other files than the base commit\'s';
  const changed = docs.find((doc) => {
    try {
      const target = path.join(folder, doc.path);
      return !lstatSync(target).isFile() || blobId(readFileSync(target), doc.oid) !== doc.oid;
    } catch {
      return true;
    }
  });
  return changed ? `the copy of ${changed.path} the judge read is not the base commit's` : null;
}

// The verdict file's text: the judge's final report, as the session that dispatched it received it.
function readVerdict(file) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new Error('no regular file');
    if (stat.size > VERDICT_BYTES) throw new Error(`over ${VERDICT_BYTES} bytes`);
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`cannot read the verdict file ${file} (${firstLine(error)})`);
  }
}

// `aidrian pr file-residuals <PR> (--brief | --issue <REF> --judge <AGENT_ID> --verdict-file <PATH>) [--head <SHA>]
// [--repo <OWNER/NAME>]`.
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
    if (!['--issue', '--judge', '--verdict-file', '--head', '--repo'].includes(flag)) throw new Error(`unknown argument: ${flag}`);
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    flags[flag.slice(2)] = value;
  }
  const writes = ['issue', 'judge', 'verdict-file'];
  if (flags.brief && writes.some((key) => flags[key] !== undefined)) throw new Error('--brief prints the judge\'s brief, and takes neither --issue, --judge, nor --verdict-file');
  if (!flags.brief && writes.some((key) => flags[key] === undefined)) {
    throw new Error('--issue, --judge, and --verdict-file are required: the open follow-up issue that files the residuals, the agent id of the product-manager the brief was dispatched to, and a file holding its final report as it returned it');
  }
  if (flags.head !== undefined && !SHA_REF.test(flags.head)) throw new Error('--head must be a commit SHA');
  return {
    pr, brief: flags.brief === true, issue: flags.issue === undefined ? null : issueRef(flags.issue), judge: flags.judge ?? null, verdictFile: flags['verdict-file'] ?? null,
    head: flags.head ?? null, repo: flags.repo === undefined ? null : givenRepo(flags.repo),
  };
}

// Writes `state` unless the review record changed since `local` was read: a request or a review step written since
// would be lost under this write, so it is refused, and nothing written.
function writeIfUnchanged(project, state, local, { pr, repo, what }) {
  const again = readLocalState(project, pr, repo);
  if ((again?.revision ?? null) !== (local?.revision ?? null)) throw new Error(`the review record of #${pr} changed while ${what} was recorded: run again`);
  writeLocalState(project, state, { repo });
}

// `aidrian pr file-residuals`: the brief, or the writer. `deps.forge` replaces the forge, `deps.repo` the resolved
// repository, `deps.env` the environment, `deps.autonomy(policies, base)` full autonomy's answer, `deps.host` the host
// this runs under, `deps.prefix` the project's folder, `deps.reads` the git reads (gitDecisionReads), and `deps.now` the
// clock, in tests. Each refusal throws and records nothing.
export async function runFileResiduals(args, project, config, deps = {}) {
  const opts = parseResiduals(args);
  const forge = deps.forge ?? forgeFor(undefined);
  const { prRepo } = await import('../review-gate.mjs');
  const repo = deps.repo ?? prRepo(project, opts.pr, opts.repo, forge);
  const { pr } = opts;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const reads = deps.reads ?? gitDecisionReads(project);
  const { view, current, state, local, comments, committed, onPr } = await readCurrent(project, config, { forge, repo, pr });
  if (!sameCommit(opts.head ?? current, current)) throw new Error(`the pull request's head is ${short(current)}, not ${short(opts.head)}: the stand-in binds to the current head`);
  const refuse = (why) => new Error(`the residuals cannot stand in for the Human: ${why}. The Human decides, as \`aidrian pr auto-merge --check\` says`);
  const scope = residualsAt(state, current);
  if (!scope.ok) throw refuse(scope.why);
  const ids = scope.residuals.map((each) => each.id);
  const host = typeof view.url === 'string' ? hostOf(view.url) : null;
  const prefix = deps.prefix ?? knownPrefix(project.root);
  if (!host || prefix === null) throw new Error('cannot read the pull request\'s host, or the project\'s folder in the repository');
  const trail = forge.reviewTrail(repo, pr, { host, paths: trailPaths(prefix) });
  const base = view.baseRefName;
  const moved = baseMovedProblem(trail, base);
  if (moved) throw refuse(moved);
  const policies = trailPolicies(trail, { repo, base }, prefix) ?? branchPolicies(forge, { repo, host, base }, prefix);
  const autonomy = deps.autonomy ? deps.autonomy(policies, base) : resolveFullAutonomy({ project, policies, base });
  const blocked = standProblem({ config, state, head: current, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs: deps.signoffs ?? null, runHost: deps.host ?? detectHost({ env }), ids });
  if (blocked) throw refuse(blocked);
  const commit = trail?.baseOid;
  if (typeof commit !== 'string' || !FULL_SHA.test(commit)) throw new Error('the forge gives no full commit of the base branch, so its decision records cannot be read');
  const entries = decisionEntries(project, policies);
  const changed = changedDecisions({ forge, trail, repo, host, pr, prefix, entries, reads, commit, head: current });
  if (changed) throw refuse(changed);
  const record = recordHash(state, current, scope.residuals);
  const mark = judgeMark(repo, pr, current);
  const session = sessionIdentity(env).session ?? null;
  let log;
  try {
    log = readLog(project, config);
  } catch (error) {
    throw new Error(`the dispatch log cannot be read (${firstLine(error)})`);
  }
  const briefed = briefFor(state, current);
  if (opts.brief) {
    // One brief per head, ever, held in the review record, which rotation never drops: a refusal is final.
    if (briefed) throw refuse(`the judge's brief of head ${short(current)} was issued already, at ${briefed.at}, and a head takes one judge only`);
    if (log.rows.some((row) => row?.event === 'dispatch' && row.brief_mark === mark)) throw refuse(`a judge was dispatched with the brief of head ${short(current)} already, and a head takes one judge only`);
    const decisions = baseDecisions(reads, commit, entries);
    const folder = baseFolder(stateDir(project, { config }), pr, current);
    copyBase(folder, decisions.docs, reads, commit);
    const brief = briefText({ repo, pr, head: current, base, commit, decisions: decisions.digest, entries, folder, residuals: scope.residuals, record });
    state.residualBriefs = [...(Array.isArray(state.residualBriefs) ? state.residualBriefs : []), { head: current, brief: sha256(brief), base: commit, decisions: decisions.digest, folder, session, at: new Date(now()).toISOString() }];
    writeIfUnchanged(project, state, local, { pr, repo, what: 'the brief' });
    const next = `dispatch one fresh \`product-manager\` in the foreground from this session's main thread, never a fork, a resumed agent, or a second judge, with \`brief\` as its whole prompt, unchanged; write its final report, exactly as it returned it, to a file; file one open follow-up issue that names #${pr} and ${ids.join(', ')}; then run \`aidrian pr file-residuals ${pr} --issue <issue> --judge <its agent id> --verdict-file <that file> --head ${current}\` as its own command`;
    console.log(JSON.stringify({ status: 'brief', pr, head: current, base, base_commit: commit, decisions: decisions.digest, folder, sha256: sha256(brief), brief, next }, null, 2));
    return 0;
  }
  if (!briefed) throw refuse(`no judge's brief was issued for head ${short(current)}: run \`aidrian pr file-residuals ${pr} --brief\` first`);
  const brief = briefText({ repo, pr, head: current, base, commit: briefed.base, decisions: briefed.decisions, entries, folder: briefed.folder, residuals: scope.residuals, record });
  if (sha256(brief) !== briefed.brief) throw refuse('the record or the decision settings changed since the judge\'s brief was issued, and a head takes one judge only');
  const kept = baseDecisions(reads, briefed.base, entries);
  if (kept.digest !== briefed.decisions) throw refuse('the base commit\'s decision records read otherwise than when the brief was issued');
  const copied = copyProblem(briefed.folder, kept.docs);
  if (copied) throw refuse(copied);
  const movedBase = baseProblem({ reads, briefed, entries, trail, forge, repo, host, pr, prefix, head: current });
  if (movedBase) throw refuse(movedBase);
  const verdict = readVerdict(opts.verdictFile);
  const dispatcher = mainDispatcher(env);
  const judged = judgeOf({ project, config, brief, issued: briefed.at, judge: opts.judge, session, dispatcher, until: now(), verdict, head: current, record, residuals: scope.residuals, repo, pr });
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
    residuals: Object.fromEntries(scope.residuals.map((each) => [each.id, residualHash(each)])), record, brief: briefed.brief,
    verdict: verdict.replace(/\r\n/gu, '\n').trim(), verdict_sha256: judged.hash, judge: opts.judge, dispatcher, comment: posted.id, by, session, at: new Date(now()).toISOString(),
  };
  state.substitutes = [...(Array.isArray(state.substitutes) ? state.substitutes : []), entry];
  writeIfUnchanged(project, state, local, { pr, repo, what: 'the stand-in' });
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
