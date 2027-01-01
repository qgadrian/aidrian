// What a review step hands its reviewers: the input every reviewer of a pass reads, an agent pass's dispatch entry, and
// the visual capture that runs before a visual reviewer is dispatched. Each takes the step context `s` of
// lib/review/run.mjs.

import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { isLogin, ownComment } from '../forges/index.mjs';
import { sessionIdentity } from '../hosts/index.mjs';
import { issueHeld, ISSUE_TAG, readUnattendedMark } from '../unattended-mark.mjs';
import { showPrefix } from '../git.mjs';
import { refusalContext } from '../pr-product-feedback.mjs';
import { fromOutside } from '../pr-resolve.mjs';
import { stateDir } from '../project.mjs';
import { resolvePublish } from '../config-local.mjs';
import { fileAt, isAncestor } from './diff.mjs';
import { blocks, isFindingId, listedTo, recordedFindings } from './findings.mjs';
import { baseMergedBrief, belowRootBrief, earlierVerdictsBrief, flowBaseBrief, ID_BRIEF, remergeBrief, unreleasedBrief, VERDICT_MEANING } from './reviewers.mjs';
import { identities } from './record-merge.mjs';
import { contextFindings, idCopy, recordSettled, residualTexts, waivingResiduals } from './settled.mjs';
import { patternsOf, textChecker } from './publish.mjs';
import * as quota from './quota.mjs';
import { attachMode, captureKeys, captureVisual, capturesBody, capturesHeading, editFirst, keepUploaded, readManifest, uploadCaptures, VISUAL_MARKER, signedVariants, visualInput } from './visual.mjs';
import { visualReviewed } from './state.mjs';
import { repoKey } from './state.mjs';
import { inBaseWorktree, runHook } from './base-worktree.mjs';

// The pull request's captures comments that aidrian may edit, in their order: those that open with the marker and that
// a member or the session's own account posted (forges/index.mjs ownComment). Anyone can post a comment opening with the
// marker, and an outsider's is never edited, whatever its heading says; with none of aidrian's own, the caller posts a
// new one. `unread`: true when none was found and the session's login could not be read for a
// marker comment no member posted, so the caller says the account's own comment may have been passed over.
const capturesComments = (comments, forge) => {
  const own = ownComment(forge);
  const mine = (comments ?? []).filter((comment) => typeof comment?.body === 'string' && comment.body.startsWith(VISUAL_MARKER) && own(comment));
  return { mine, unread: mine.length === 0 && own.viewerFailure() !== null };
};
// Writes `body` into the first of `mine` the forge lets the session edit (visual.mjs editFirst): with none editable, a
// new comment is posted, which a later step finds among `mine` and edits.
const writeCaptures = (forge, repo, n, mine, body) => {
  try {
    if (editFirst(forge, repo, mine, body)) return;
  } catch {}
  forge.postComment(repo, n, body);
};
// The note of that failed read, in fixed words: the captures comment is public text, so no forge error goes in it.
export const UNREAD_NOTE = "only a member's captures comment could be edited, because the session's account login could not be read";

// Captures this head once, then attaches the images as the attach mode allows and writes the captures comment. The
// repository's visibility is read now, at upload time: a repository made public since the config was written stops
// uploading by itself. The mode and the visibility go in the review record, which the summary shows.
export async function captureAndAttach(s) {
  const { project, config, forge, image, captureSpawn, root, cleanEnv, repo, n, head, baseTip, onPr, comments, state, visual, visualEntries } = s;
  const manifest = await captureVisual({
    project, pr: n, head, visual, entries: visualEntries, baseUrl: config.reviewVisual?.baseUrl ?? null, env: cleanEnv,
    // A base checkout only when a hook runs: a public capture on a set base URL needs none.
    withBase: (use) => ((visual.preview && !config.reviewVisual?.baseUrl) || signedVariants(visual, visualEntries).length
      ? inBaseWorktree(root, baseTip, (tree) => use(async (command, input) => runHook(tree, command, input, cleanEnv)))
      : use(async () => { throw new Error('no hook runs here'); })),
    ...(captureSpawn ? { spawn: captureSpawn } : {}),
  });
  s.manifest = manifest;
  let visibility = null;
  try {
    visibility = forge.visibility(repo);
  } catch {}
  const mode = attachMode(visual, visibility);
  let uploadError = null;
  // The captured keys of the last few heads go in the review record, which the summary comment carries.
  state.captured = Object.fromEntries([...Object.entries(state.captured ?? {}).filter(([at]) => at !== head), [head, [...captureKeys(manifest)]]].slice(-5));
  if (mode === 'auto' && ['captured', 'partial'].includes(manifest.status)) {
    const up = uploadCaptures({ project, pr: n, manifest, uploaded: state.captures ?? {}, repo, image });
    state.captures = keepUploaded(state.captures ?? {}, up.uploaded);
    uploadError = up.error;
  }
  if (mode !== 'off' && onPr) {
    const { mine, unread } = capturesComments(comments, forge);
    if (unread) uploadError = uploadError ? `${uploadError}; ${UNREAD_NOTE}` : UNREAD_NOTE;
    const body = capturesBody(manifest, state.captures ?? {}, { mode, visibility, error: uploadError });
    try {
      writeCaptures(forge, repo, n, mine, body);
    } catch (error) {
      uploadError = uploadError ?? `the captures comment was not written: ${error.message}`;
    }
  }
  // `passes`: the visual passes the capture was taken for, whose result on this head ends a failure's ask
  // (state.mjs visualReviewed).
  const visualPasses = (s.passes ?? []).filter((pass) => s.isVisual?.(pass)).map((pass) => pass.id);
  state.visual = { head, status: manifest.status, mode, visibility, captured: manifest.entries.filter((entry) => entry.sha256).length, of: manifest.entries.length, passes: visualPasses, ...(manifest.reason ? { reason: manifest.reason } : {}), ...(uploadError ? { error: uploadError } : {}) };
}

// The captures comment of this head once a visual pass has its result on it (state.mjs visualReviewed): a failed
// capture's reason, such as a preview still deploying, asked to wait and run the review again, which no longer holds, so
// the comment is edited to say the passes reviewed the head without the capture. The comments are aidrian's own that
// show this head, tried in order (visual.mjs editFirst), so one posted beside a member's the session could not edit is
// settled even when that member's shows the same head or already says so; those that already say so are left alone,
// and a failed edit is tried again by the next step.
export function settleCaptures(s) {
  const { project, forge, repo, n, head, comments, state, onPr } = s;
  if (!onPr || state.visual?.head !== head || !visualReviewed(state)) return;
  const heading = capturesHeading(head);
  const shown = capturesComments(comments, forge).mine.filter((comment) => comment.body.split(/\r?\n/u)[1] === heading);
  if (!shown.length) return;
  const manifest = s.manifest ?? readManifest(project, n, head);
  if (!manifest || manifest.head !== head) return;
  const body = capturesBody(manifest, state.captures ?? {}, { mode: state.visual.mode, visibility: state.visual.visibility ?? null, error: state.visual.error ?? null, reviewed: true });
  // Only a comment not yet settled is tried: one that already says so, such as a member's the session cannot edit,
  // never stands in for the session's own.
  const stale = shown.filter((comment) => comment.body !== body);
  if (!stale.length) return;
  try {
    const edited = editFirst(forge, repo, stale, body);
    if (edited) edited.body = body;
  } catch {}
}

// Whether the step's pull request comes from inside the team, read once a step: the body's residuals are its author's
// word, so an outsider's waive nothing. The review step's CHANGE_FIELDS holds neither answer fromOutside needs. A failed
// read, or an answer it cannot read, counts as outside.
export function fromInside(s) {
  if (s.inside !== undefined) return s.inside;
  try {
    const { forge, repo, n } = s;
    s.inside = fromOutside(forge.change(String(n), 'isCrossRepository', { repo })?.isCrossRepository, forge.pull(repo, n)) === false;
  } catch {
    s.inside = false;
  }
  return s.inside;
}

// { visibility, inside } for pull request `n` of `repo`, read through the forge: the visibility as the forge names it,
// or null when the read fails, and whether the pull request comes from inside the team, false on a failed read. A
// write posts the whole record only on { visibility: 'PRIVATE', inside: true } (publish.mjs isPrivate).
export function readReading(forge, repo, n) {
  let visibility = null;
  try {
    const value = forge.visibility(repo);
    visibility = typeof value === 'string' ? value : null;
  } catch {}
  let inside = false;
  try {
    inside = fromOutside(forge.change(String(n), 'isCrossRepository', { repo })?.isCrossRepository, forge.pull(repo, n)) === false;
  } catch {}
  return { visibility, inside };
}

// The names of the configs' reviewers and their agents, which the posted copy may name (publish.mjs postedCopy).
export const namesOf = (configs) => [...new Set(configs.flatMap((config) => Object.entries(config?.review?.reviewers ?? {})
  .flatMap(([key, reviewer]) => [key, reviewer?.agent]).filter((each) => typeof each === 'string')))];

// The post context of one write to the summary comment (publish.mjs postedCopy): the forge's reading of the pull
// request, a text checker in the always-on check's context (pr-product-feedback.mjs refusalContext: null when a
// knowledge index or a product-access doc cannot be read, so every string is withheld) with the public-text patterns of
// every config given and this checkout's private words, the checkout root, the reviewer names of the first config, the
// base branch's committed one, the forge's login check, `review.publish` as the first config sets it and the local file
// lowers it (config-local.mjs resolvePublish), and the forge's compare link for two commits of `repo`, null when the
// forge builds none (R9). Every write of the record builds it here, so all five read the repository the same way.
export function postContext({ forge, repo, n, project, configs = [], env = process.env, reading = undefined }) {
  let context = null;
  try {
    context = refusalContext(project, { state: stateDir(project), env });
  } catch {}
  return {
    reading: reading ?? readReading(forge, repo, n),
    checker: textChecker({ context, root: project?.root ?? null, patterns: patternsOf(configs) }),
    root: project?.root ?? null,
    // Names come from the base branch's committed config alone, `configs[0]`: a checkout's edit cannot define one.
    names: namesOf(configs.slice(0, 1)),
    isLogin,
    publish: resolvePublish(configs[0]?.review?.publish, project?.localReview?.publish),
    compareUrl: (from, to) => {
      try {
        return typeof forge?.compareUrl === 'function' ? forge.compareUrl(repo, from, to) ?? null : null;
      } catch {
        return null;
      }
    },
  };
}

// The head's plan as the finding index lists entries to it (findings.mjs listing): each pass with its reviewer, stage,
// and files, null for every file.
export const planPasses = (plan) => (Array.isArray(plan?.stages) ? plan.stages : []).flatMap((stage) => stage.passes.map((pass) => ({ id: pass.id, reviewer: pass.reviewer, stage: stage.name, files: Array.isArray(pass.files) ? [...pass.files] : null })));

// The ids of the open index entries listed to `pass` on the step's head: what the pass's input shows it with their ids,
// and the only ids a finding it returns may take (findings.mjs recordFindings).
export const listedFor = (s, pass) => (s.plan ? listedTo(s.state, planPasses(s.plan), pass.id) : []);

// The range a finding that closes on head `to` gets (A4): from the head that last held it open (`seen`) when that is an
// ancestor of `to`, else from `base`, the merge base the reviewer's delta reads from; null without two full SHAs.
export function closingRange(root, base) {
  const full = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/u.test(sha);
  return (seen, to) => {
    if (!full(to)) return null;
    if (full(seen) && seen !== to && isAncestor(root, seen, to)) return { from: seen, to };
    return full(base) ? { from: base, to } : null;
  };
}

// The listed entries as the pass's input shows them: each with its id, its title, place, and axes from its index
// entry, which every record of the finding refreshes, so a reworded repeat's wording wins, and the body of the listing
// on the newest head that holds the finding.
function listedFindings(s, pass) {
  const ids = new Set(listedFor(s, pass));
  if (!ids.size) return [];
  const index = s.state.index ?? {};
  const newest = new Map();
  const results = Object.values(s.state.passes ?? {}).filter((result) => result && Array.isArray(result.list));
  for (const result of results) {
    for (const finding of result.list) {
      if (!ids.has(finding?.id) || typeof finding.body !== 'string') continue;
      const known = newest.get(finding.id);
      if (!known || (known.head !== result.head && isAncestor(s.root, known.head, result.head))) newest.set(finding.id, { head: result.head, body: finding.body });
    }
  }
  return [...ids].map((id) => {
    const { state: _state, pass: _pass, stage: _stage, reviewer: _reviewer, seen: _seen, closed_in: _closed, adopted: _adopted, ...entry } = index[id];
    return { ...entry, ...(newest.has(id) ? { body: newest.get(id).body } : {}), id, state: 'open' };
  });
}

// The accepted residuals an exec pass reads: the items of the pull request body's section, or none when the pull request
// comes from outside. Null for any other reviewer.
function passResiduals(s, pass) {
  if (s.map?.[pass.reviewer]?.kind !== 'exec') return null;
  return fromInside(s) ? residualTexts(s.info?.body, s.config.github.pullRequest?.residuals?.section) : [];
}

// Whether the record names any head but `head`, so a pass now is a later one, whatever range it reads: a slice a fix
// repacked, or a stage that first runs now, reads the whole change, yet can see the branch's earlier heads (reviewers.mjs
// unreleasedBrief). A quiet push moves its round to the new head and keeps the earlier one in `quiet` (stages.mjs).
export const reviewedBefore = (state, head) => [...state.rounds.flatMap(identities), ...Object.values(state.passes)]
  .some((each) => each?.head && each.head !== head);

// The input every reviewer of a pass reads. An exec pass also reads what is settled (lib/review/settled.mjs): the
// record's accepted findings, its own last rulings, and the raised findings a residual names among `priorFindings`, and
// the pull request body's accepted residuals as `acceptedResiduals`, so it does not re-raise them. Its own last findings
// and a fallback's kept ones stay as context, with nothing on them that settles (contextFindings): only recordSettled's
// entries can waive a repeat, on any pull request. One from outside gives no residuals and so no anchors (passResiduals),
// and recordSettled still runs on it, since the record's acceptances are the team's word, not the author's. An agent pass
// never settles a repeat, so it reads its findings as recorded.
export function passInput(s, pass, stage) {
  const { config, root, repo, n, head, base, baseTip, changes, scope, state, plan, resultFor, sameFiles, verdictsFor, visual, manifest, isVisual } = s;
  const recorded = state.passes[pass.id];
  const prior = resultFor(pass) ?? (recorded && sameFiles(pass, recorded) ? recorded : null);
  // The pass's own last list, then the open entries listed to it that the list does not hold (a cut that moved them
  // here, or halves), then a fallback's kept findings: each once by id.
  const seen = new Set();
  const listed = new Set(listedFor(s, pass));
  const earlier = [...(prior?.list ?? []), ...listedFindings(s, pass), ...keptFindings(state, pass)].filter((finding) => {
    if (!isFindingId(finding?.id)) return true;
    if (seen.has(finding.id)) return false;
    seen.add(finding.id);
    return true;
  });
  let from = prior && prior.head !== head && isAncestor(root, prior.head, head) ? prior.head : base;
  // A delta whose range merged the base branch reads only this pull request's own files (step.mjs boundFor): the pass's
  // own list, else the bounded delta's. With none left, or a merge git cannot read, it reads the whole change instead.
  // A blocking finding the pass reads in `earlier`, its own or one handed to it, keeps its file in the list though that
  // file changed nothing since, or lies outside a scoped pass's own files (a slice, a flow pass), on any range: a slice
  // a fix repacked restarts from the base (sameFiles) and still reads the findings listed to it. Dropped from the list,
  // the reviewer could not raise it again, and it would close unfixed.
  const bound = from !== base ? s.boundFor?.(from) ?? null : null;
  const openFiles = earlier.filter(blocks).map((finding) => finding.file).filter((file) => typeof file === 'string');
  const ownFiles = bound?.files ? [...new Set([...s.delta(from).map((change) => change.file), ...openFiles])] : null;
  const scopedFiles = pass.files ? [...new Set([...pass.files, ...openFiles])] : pass.files;
  if (bound && (!bound.files || !(scopedFiles ?? ownFiles).length)) from = base;
  const merged = bound && from !== base ? bound : null;
  const files = scopedFiles ?? (scope ? scope.changes.map((change) => change.file) : merged ? ownFiles : null);
  const flows = plan.flows.filter((flow) => (pass.flows ?? []).includes(flow.id) || stage.name !== 'local').map((flow) => ({
    id: flow.id,
    invariants: flow.invariants,
    files: flow.files,
    ...(stage.name !== 'local' ? { earlierVerdicts: verdictsFor(flow.id) } : {}),
  }));
  const checklist = config.github.reviewGate.enabled ? config.github.reviewGate.checklist : null;
  const split = pass.role ? {
    role: pass.role,
    manifest: changes.map((change) => ({ file: change.file, status: change.status, added: change.added, removed: change.removed })),
    ...(pass.role === 'slice' ? { slice: pass.slice } : {}),
    ...(pass.role === 'cross' ? {
      slices: stage.passes.filter((each) => each.role === 'slice').map((each) => {
        const result = resultFor(each);
        return { id: each.id, slice: each.slice, files: each.files, contracts: result?.contracts ?? [], cross_notes: result?.cross_notes ?? [], findings: result?.list ?? [] };
      }),
      interfaceFiles: plan.interfaceFiles ?? [],
    } : {}),
  } : {};
  const visualChecklist = visual?.checklist ? { path: visual.checklist, text: fileAt(root, baseTip, visual.checklist.split('#')[0]) } : null;
  const residuals = waivingResiduals(state, passResiduals(s, pass));
  // The files whose findings this pass can weigh again (recordSettled): on a full pass its file list, else every file;
  // on a delta those of its list, or any, that the range changed, or none when git cannot read that range (a failed or
  // timed-out read too), so its silence ends no hold.
  const rangeFiles = () => {
    try {
      return (s.delta?.(from) ?? []).map((change) => change.file);
    } catch {
      return [];
    }
  };
  const changed = from === base ? null : rangeFiles();
  const covered = files && changed ? files.filter((file) => changed.includes(file)) : files ?? changed;
  return {
    ...split,
    // A merge's resolutions are the whole review: a pass of every changed file reads only the resolved ones. A bounded
    // delta's `base` is the merge base, not the earlier head: `git diff <base> <head>` from the earlier head holds the
    // base branch's code, and an exec reviewer diffs `base` to `head` as it reads them. `baseMerged.from` names the
    // earlier head the delta runs from, `baseMerged.earlierBase` that head's merge base, and `baseMerged.rolledBack` the
    // listed files a push took back to the base's text since it: the diff from the merge base holds nothing there, and
    // the one from `from` to the head holds the base's own edits, so the reviewer reads
    // `git --literal-pathspecs diff <from> <earlierBase> -- <file>`, each file name one argument quoted for the shell
    // (reviewers.mjs QUOTED_NAMES), as `-- 'name'`.
    pr: n, repo, base: merged ? merged.base : from, head, context: from === base ? 'full' : 'delta', files, flows,
    // The review bot's own receipt and status card, which the reviewer leaves out (reviewers.mjs botCommentsOf): null when
    // the step could not tell them, and then none is.
    botComments: s.botComments ?? null,
    ...(merged ? { baseMerged: { base: merged.base, from, earlierBase: merged.earlierBase, merges: merged.merges, rolledBack: (merged.rolledBack ?? []).filter((file) => files.includes(file)) } } : {}),
    // Only the ids listed to this pass show: the only ones a finding it returns may take.
    priorFindings: residuals ? [...contextFindings(earlier, listed), ...recordSettled(state, prior, residuals, covered)] : earlier.map((finding) => idCopy(finding, listed)),
    ...(residuals ? { acceptedResiduals: residuals } : {}),
    ...(scope ? { remerge: head } : {}),
    // An invariant is a claim about the whole change, so a delta pass still judges its flows from the merge base:
    // judged on the delta, a narrowing an earlier push made reads as a weakening, and a new head hides a violation.
    ...(flows.length && from !== base ? { flowBase: base } : {}),
    ...(reviewedBefore(state, head) ? { mergeBase: base } : {}),
    ...(checklist ? { checklist: { path: checklist, text: fileAt(root, baseTip, checklist) } } : {}),
    ...(manifest && isVisual(pass) ? { visual: visualInput(manifest, state.captures ?? {}, visualChecklist) } : {}),
  };
}

// A fallback pass reads the open findings of the stopped reviewer's passes that finished before the stop, each with
// the pass it came from: they still block, and the fallback reviews the change knowing them.
function keptFindings(state, pass) {
  return (pass.fallback?.kept ?? []).flatMap((id) => {
    const result = state.passes[id];
    return result?.open > 0 ? (result.list ?? []).filter(blocks).map((finding) => ({ ...finding, pass: id })) : [];
  });
}

// `value` as one POSIX shell argument: in single quotes, each single quote inside written as '\''.
export const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// Where an agent pass writes its findings file: under the state folder's `tmp/`, outside every checkout, so the full
// text of its findings is never staged with a commit. The folder is made here. The name is the pass id with every
// character but a letter, digit, `.`, `_`, or `-` as `-`, so it cannot leave the folder, cut to its first
// FILE_PREFIX characters, since a merged pass joins up to three flow ids of any length, then the first 8 hex digits of
// the whole raw id's SHA-256, so two ids that read alike, such as `flow:a-b:c` and `flow:a:b-c`, or two that share a
// long prefix, never share a file. Every character left is ASCII, so the name stays far under 255 bytes.
export const FILE_PREFIX = 100;
// The folder is one a repository and number (state.mjs repoKey), `review-<N>-<owner>--<name>`, whichever remote is
// origin, so two repositories' pull requests of one number never share a pass's findings file; `review-<N>` with none.
// A project run's issue session (`issue`, sessionIssue) writes in `tmp/` only what is named for its issue
// (unattended-write.mjs issueWork), so its folder leads with `@` and the issue key: `@<key>-review-<N>-<owner>--<name>`.
// No issue key starts with `@`, so no session's scratch shares that name, and cleanup removes the folder whole (drafts.mjs).
export function findingsFile(project, n, passId, repo = null, issue = null) {
  const lead = typeof issue === 'string' && ISSUE_TAG.test(issue) ? `@${issue.toLowerCase()}-` : '';
  const dir = path.join(stateDir(project), 'tmp', `${lead}review-${n}${repoKey(repo)}`);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {}
  const id = String(passId);
  const tag = createHash('sha256').update(id).digest('hex').slice(0, 8);
  return path.join(dir, `${id.replace(/[^\w.-]/gu, '-').slice(0, FILE_PREFIX)}-${tag}.findings.json`);
}

// The issue key of the project run's issue session this command runs in (unattended-mark.mjs issueHeld), else null.
export function sessionIssue(env = process.env) {
  try {
    const { session } = sessionIdentity(env);
    const mark = session ? readUnattendedMark(session, { env }) : null;
    return issueHeld(mark) && typeof mark.issue === 'string' ? mark.issue : null;
  } catch {
    return null;
  }
}

// Which text an agent pass reviews: the head's, since the checkout may hold a fix nobody committed yet. `./` reads a path
// from the current folder, so it also fits a project below the repository root.
export const pinnedBrief = (head) => `Read the code at commit ${head}, \`git show ${head}:./<path>\`, never in the working tree, which may hold uncommitted edits.`;

// One agent pass's entry in a `dispatch` result: who runs it, on what, and the command that records it.
export function dispatchFor(s, pass, stage) {
  const { root, n, head, map, isVisual } = s;
  const input = passInput(s, pass, stage);
  const file = findingsFile(s.project, n, pass.id, s.repo, sessionIssue(s.env ?? process.env));
  const prefix = showPrefix(root);
  const briefs = [
    pinnedBrief(head),
    prefix ? belowRootBrief(prefix) : null,
    input.checklist ? 'Review the diff against the checklist, `checklist` in the input, its `path` and `text`, as well as for bugs.' : null,
    input.flows.some((flow) => (flow.invariants ?? []).some((invariant) => invariant.source)) ? 'Judge each invariant against its `source`, the section of the project doc it cites; `text` is only the question.' : null,
    input.flows.length ? VERDICT_MEANING : null,
    earlierVerdictsBrief(input),
    input.flowBase ? flowBaseBrief(input) : null,
    unreleasedBrief(input),
    input.remerge ? remergeBrief(input) : null,
    input.baseMerged ? baseMergedBrief(input) : null,
    input.visual ? 'Review the captures in `visual` (open each `file`), with their measured facts, as well as the diff.' : null,
    pass.fallback ? `${quota.owner(pass.fallback.replaces)} is out of quota, and the Human chose this pass as the second look in its place: review the whole change through your own lens. It is recorded as a fallback, not as an independent review.` : null,
    FINDINGS_FILE_BRIEF,
    input.priorFindings.some((finding) => isFindingId(finding?.id)) ? ID_BRIEF : null,
  ].filter(Boolean);
  return {
    pass: pass.id,
    agent: pass.fallback ? pass.reviewer : map[pass.reviewer]?.agent ?? pass.reviewer,
    ...(pass.fallback ? { fallback: { replaces: pass.fallback.replaces, reason: pass.fallback.reason } } : {}),
    ...(briefs.length ? { brief: briefs.join(' ') } : {}),
    ...input,
    // Every agent pass reports its findings one by one, so the disposition table decides what blocks, and each finding
    // keeps its id and outcome in the finding index. The counts form stays accepted by attest, for a record an older
    // release dispatched.
    // The findings file is the one path the command carries, as one shell argument: a state folder may hold a space
    // or a quote. The pass id and the reviewer are names of the config's name format, and `<file.json>` a placeholder.
    record: `aidrian pr attest ${n} --pass ${pass.id} --head ${head} --reviewer ${pass.reviewer} --findings-file ${shellQuote(file)}${input.flows.length ? ' --verdicts -' : ''}`,
  };
}

// How an agent returns the findings its record command reads. A reviewer is read-only (code-reviewer has no Write or
// Edit, and the Codex reviewer creates no file), so it writes nothing: the session that dispatched it writes the
// `findings` array of its final JSON to the file `record` names, then runs `record`.
export const FINDINGS_FILE_BRIEF = 'Write no file. Return every finding in the `findings` array of your final JSON, one object each: `id`, `title`, `file`, `line`, `body`, `severity`, `likelihood`, `affects`, `cost`, and `state` (`open`, `fixed`, or `accepted`), `cites` with the written project rule it breaks as `<doc>#<section>` when it breaks one, and `security` true for a security problem; `aidrian pr disposition --vocab` lists the words. The dispatching session writes that array to the findings file `record` names and runs `record`. The disposition table, not your count, decides what blocks.';
