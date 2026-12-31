// `aidrian session snapshot`: what a status line shows about the session it runs for and the project at the current
// folder, as one JSON object or one line of plain text (docs/handoff.md#the-snapshot). Display data only: no hook, gate,
// skill, or agent decides anything from it, and the Stop hook keeps reading the whole transcript.
//   { session: { id, transcript, cwd }, handoff, prs, lessons, worktrees, decisions, audits, tickets, links, progress, review, ticket, errors }
// `ticket` is deprecated and no section: the first entry of `tickets`, or null, computed in snapshotOf alone, so an
// aidrian-mod older than the one that reads `tickets` still shows one ticket (docs/handoff.md#the-snapshot names when
// it goes). `errors` never names it. The caller passes what it needs, `--session` and `--transcript`: the command reads no host variable and no stdin.
// Each section fails open: one that throws is null and its name goes in `errors`, which holds names alone, and the
// command exits 0 whenever its arguments parse. Every process it starts has a time limit: git's (lib/git.mjs), or the
// forge budget its forge calls share; it reaches the forge through lib/forges/index.mjs alone, for a repository the
// adapter serves. Every string from a file name, a cache, the ledger, or a forge passes displayText.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { scanDecisions } from './decisions-cli.mjs';
import { forgeFor, servedRepository } from './forges/index.mjs';
import { isDirectory, samePlace } from './fs.mjs';
import { GIT_TIMEOUT_MS, killingGit, mainRoot } from './git.mjs';
import { latestBrief, MARKER_CAP, readArmed, readFrom, readOwnFile, SESSION_ID } from './handoff-markers.mjs';
import { handoffSegment, isLevel } from './handoff-segment.mjs';
import { HIDDEN } from './hidden-text.mjs';
import { findProject, unreadableKinds } from './project.mjs';
import { resumeTokens, samplesFolder } from './resume-tokens.mjs';
import { cachedValue } from './session-cached-value.mjs';
import { LINKS, LINKS_MAX_BYTES, linksOf, sessionLinks, ticketsOf } from './session-links.mjs';
import { planCheckouts } from './session-plan-checkouts.mjs';
import { isPlanRow, MAX_MEMBERS, PLANS, PLANS_MAX_BYTES } from './session-plan-marks.mjs';
import { changesSummary, headBranchOf, isChangeCache, LEDGER, LEDGER_MAX_BYTES, resolveSelection, sessionRefs, shownChanges } from './session-prs.mjs';
import { reviewSection } from './session-snapshot-review.mjs';
import { auditsSection, KILL, lessonsSection, originOf, ownState, progressSection, snapshotContext } from './session-snapshot-state.mjs';
import { handoffStatus, shownPath, stopMarkerPath } from './session-length.mjs';
import { cachedSessionUsage } from './session-usage-cache.mjs';
import { usageLines } from './usage.mjs';
import { listWorktrees, mergedHeads } from './worktree.mjs';

export const SECTIONS = Object.freeze(['handoff', 'prs', 'lessons', 'worktrees', 'decisions', 'audits', 'tickets', 'links', 'progress', 'review']);
// How long the forge calls of one snapshot may take together, in milliseconds; `--deadline-ms` shortens it.
export const FORGE_BUDGET_MS = 4000;
// The merged heads' and the change requests' caches: each refreshed at most once a minute, and never read past 1 MiB.
export const MERGED_HEADS = Object.freeze({ name: 'merged-heads-cache.json', windowMs: 60_000, cap: 1024 * 1024 });
export const PRS_CACHE = Object.freeze({ name: 'prs-cache.json', windowMs: 60_000, cap: 1024 * 1024 });
// The session files the row reader reads, each with the most of the session's own it reads (lib/session-links.mjs).
const ROW_FILES = Object.freeze({ [LEDGER]: LEDGER_MAX_BYTES, [LINKS]: LINKS_MAX_BYTES, [PLANS]: PLANS_MAX_BYTES });
// The row checks the snapshot adds to the reader's own.
const ROW_CHECKS = Object.freeze({ [PLANS]: isPlanRow });
// The files whose rows name no repository, which an ancestor hands down whole, without the remotes read
// (lib/session-links.mjs rowReader, lib/session-plan-marks.mjs).
const ROW_UNSCOPED = Object.freeze([PLANS]);

// The longest text displayText keeps, in code points: a title, a name (a branch, an owner, a repository, a check, a
// slug, or a ticket key), and a path or URL.
export const DISPLAY_CAPS = Object.freeze({ title: 200, name: 100, path: 1024 });

// `text` without a hidden character (hidden-text.mjs), cut at `cap` code points. lib/feedback-record.mjs cleanTitle is its pattern.
export const displayText = (text, cap = DISPLAY_CAPS.name) => [...String(text).replace(HIDDEN, '')].slice(0, cap).join('');

const OPTIONS = Object.fromEntries([...['session', 'transcript', 'ticket-prefixes', 'deadline-ms'].map((name) => [name, { type: 'string' }]),
  ...['json', 'line'].map((name) => [name, { type: 'boolean' }]), ['member', { type: 'string', multiple: true }]]);
// Whether `members`, the `--member` ids, may be read for `session`: none, or each a session id, at most MAX_MEMBERS,
// beside a `--session`, since a member's marks join that session's own.
const validMembers = (members, session) => members.length === 0
  || (session !== undefined && members.length <= MAX_MEMBERS && members.every((id) => SESSION_ID.test(id)));

export const commands = {
  session: {
    usage: 'snapshot [--session ID] [--transcript PATH] [--member ID]... [--ticket-prefixes A|B] [--deadline-ms N] [--json|--line]',
    about: "print the session's status for a status line, as JSON or one plain line: handoff, pull requests, lessons, worktrees, decisions, audits, tickets, links, a plan's progress, and its review",
    run(args) {
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
      const deadline = values['deadline-ms'] ?? String(FORGE_BUDGET_MS);
      const budget = /^\d{1,4}$/u.test(deadline) ? Number(deadline) : 0;
      const members = values.member ?? [];
      if (positionals.join(' ') !== 'snapshot' || (values.json && values.line) || budget < 1 || budget > FORGE_BUDGET_MS || !validMembers(members, values.session)) {
        console.error(usageLines('session', commands.session.usage, 'usage: ').join('\n'));
        return 1;
      }
      const snap = snapshot({
        cwd: process.cwd(), session: values.session ?? null, transcript: values.transcript ?? null, members,
        ticketPrefixes: values['ticket-prefixes'] ?? '', budgetMs: budget,
      });
      process.stdout.write(`${values.line ? snapshotLine(snap) : JSON.stringify(snap)}\n`);
      return 0;
    },
  },
};

// The snapshot of the folder `cwd`, for the session `session` whose transcript is `transcript` (each null when not
// given), whose family's sessions `members` name: their plan marks join the session's own, its id among them ignored. In a folder with no project every section is null, `errors` is empty, and nothing is written. In one whose
// project is not its own, the sections that file could have moved are null and `errors` names them
// (unavailableSections). `io` is for a
// test that counts the reads of lib/session-links.mjs sessionLinks, and of the change requests' cache (`cachedValue`).
export const snapshot = (options) => killingGit(() => snapshotOf(options));

// The only section this machine's own file feeds: `decisions` counts the markers of the indexed knowledge docs, and that
// file both adds knowledge sources (project.mjs localSources) and sets the classes (config.mjs localDecisions). Read
// with it out of force, the count silently leaves those sources' markers out.
const LOCAL_FILE_SECTIONS = Object.freeze(['decisions']);

// The sections the project `found` is no answer for at the folder `cwd`, each unavailable rather than one layer under
// the answer; empty when it answers for all of them. Which kind of root file could not be read decides how far that
// reaches, as the per-cause rows of docs/handoff.md#the-snapshot do; project.mjs unreadableKinds tells the kinds apart,
// since it alone spells the names:
// - `cwd` gone holds no project of its own, since findProject answers with the nearest folder above that does, as a
//   removed worktree's parent checkout (scripts/hook-session-start.mjs startFolder names the same case).
// - An unreadable pointer leaves the default folder and the committed config in the project's place (project.mjs
//   openProject), which may name another state folder, and so another ledger: every section.
// - This machine's own file can move neither the state folder nor the project folder, so it reaches
//   LOCAL_FILE_SECTIONS alone.
// The cockpit shows the names as "Unavailable or partial" (aidrian-opencode-mod/rows.mjs).
function unavailableSections(cwd, found) {
  if (!isDirectory(cwd)) return SECTIONS;
  const { pointer, local } = unreadableKinds(found);
  if (pointer) return SECTIONS;
  return local ? LOCAL_FILE_SECTIONS : [];
}

// Each section of `unavailable` named in `errors` and marked as never read (sectionRunner).
function markUnavailable(unavailable, refused, errors) {
  for (const name of unavailable) {
    refused.add(name);
    errors.add(name);
  }
}

// The runner of a section: `read`'s value in `out[name]`, or, when it throws, the name in `errors`. A section in
// `refused` is named in `errors` already and never read: its own input is the file that could not be read.
const sectionRunner = (out, errors, refused) => (name, read) => {
  if (refused.has(name)) return;
  try {
    out[name] = read();
  } catch {
    errors.add(name);
  }
};

// A snapshot of the folder alone, every section still null: what a folder with no project answers, and what the
// sections fill in from there.
const emptySnapshot = (cwd, session, transcript, validId) => ({
  session: { id: validId ? session : null, transcript: transcript === null ? null : displayText(transcript, DISPLAY_CAPS.path), cwd: displayText(cwd, DISPLAY_CAPS.path) },
  ...Object.fromEntries(SECTIONS.map((name) => [name, null])),
  ticket: null,
  errors: [],
});

function snapshotOf({ cwd, session = null, transcript = null, members = [], ticketPrefixes = '', budgetMs = FORGE_BUDGET_MS, io = {} }) {
  const validId = typeof session === 'string' && SESSION_ID.test(session);
  const out = emptySnapshot(cwd, session, transcript, validId);
  const errors = new Set();
  const refused = new Set();
  const section = sectionRunner(out, errors, refused);
  let ctx;
  try {
    const found = findProject(cwd);
    if (!found) return out;
    const unavailable = unavailableSections(cwd, found);
    // Every section unavailable needs none of the reads below, so it answers before snapshotContext.
    if (unavailable.length === SECTIONS.length) return { ...out, errors: [...SECTIONS] };
    markUnavailable(unavailable, refused, errors);
    ctx = snapshotContext(found, { session, transcript, validId }, errors);
  } catch {
    return { ...out, errors: [...SECTIONS] };
  }
  const { project, state, checkouts, folder } = ctx;
  // What the handoff, prs, and tickets sections share: one store listing, one read of each session file and of the
  // remotes, and one of the change requests, for the prs section before the worktrees section spends the budget.
  const links = validId ? sessionLinks({ state, checkouts, maxChain: ctx.config.session.handoff.maxChain, folder, session, cwd, files: ROW_FILES, checks: ROW_CHECKS, unscoped: ROW_UNSCOPED, forge: forgeFor(cwd), git: KILL, io }) : null;
  if (validId) section('handoff', () => (transcript === null ? recordedSection(ctx, links, session) : handoffSection(ctx, links, session, transcript)));
  const forge = forgeBudget(budgetMs);
  const changes = validId ? once(() => sessionChanges(ctx, links, cwd, forge, io)) : null;
  if (changes) section('prs', () => changes().map(shownChange));
  section('lessons', () => lessonsSection(ctx));
  // The worktree list, read once a snapshot for the worktrees and links sections; a failed read fails each that asks.
  const worktrees = once(() => listWorktrees(needed(mainRoot(project.root, KILL)), { timeoutMs: GIT_TIMEOUT_MS, ...KILL }));
  // Origin's repository, read once a snapshot in the checkout `project.top` names and shared by the worktrees and review sections, plus the one further read the review section spends where the plan resolved through another checkout and its tie needs it (sharedOrigin).
  const home = sharedOrigin(project.root, project.top);
  section('worktrees', () => worktreesSection(ctx, worktrees, validId, forge, errors, home.of));
  section('decisions', () => ({ provisional: unconfirmed(scanDecisions(project, { unindexed: false, config: ctx.config })) }));
  section('audits', () => auditsSection(ctx));
  // Inside the worktree thunk's scope: the candidate checkouts share that one read, `project.top`, git's own answer for this folder, and the rows the `links` section reads through the same memoized reader (planCheckouts), so the section starts no git call and adds no read of its own.
  planSections(ctx, { section, errors, changes, origin: home.repoIn, groups: () => planCheckouts(cwd, project.top, worktrees, links?.rows ?? null, errors, familyOf(members, session), session !== null && !links?.rows) });
  section('tickets', () => ticketsSection(cwd, ticketPrefixes, { links, changes }, errors));
  // Without --session there are no links to read, and so no error, as for prs.
  if (session !== null) section('links', () => shownLink(linksOf(links?.rows ?? null, worktrees)));
  return { ...out, ticket: out.tickets?.[0] ?? null, errors: SECTIONS.filter((name) => errors.has(name)) };
}

// The `progress` and `review` sections, which run in that order and share one thing: the checkout the plan resolved
// through, its branch and its path, which `review` ties its pull request to that plan by (session-snapshot-review.mjs
// tiedTo). Neither is a key of the `progress` section itself, and both are read only here, so the two sections stay
// independent reads of independent sources — a plan of a checkout, the newest pull request of the ledger — with the one
// thing that says whether they are the same task passed between them.
// A progress read that failed, or a plan resolved through a checkout on no branch, leaves it null, and `tied` is then
// false: no review is ever tied to a plan the section could not finish reading.
// The tie's other half is the repository **that checkout** fetches from, since a branch name alone names a branch in
// every repository. So the second value the sections share is the checkout the plan resolved through, and what the
// review section gets is a **reader** of `origin(checkout)`: the answer the worktrees section's own read left where the
// plan resolved through the checkout that read was made in, and otherwise one `git remote get-url origin` in the
// checkout itself, asked once a snapshot and for that one checkout (sharedOrigin). Null for a checkout with no origin
// and for a read that failed, and `tied` is false for a repository the snapshot could not establish.
// It is a reader rather than the value because reading it costs that call: the section asks it at the one point the
// tie needs it and not before (session-snapshot-review.mjs tiedTo), so a session with no pull request to read a record
// for pays nothing on every refresh, and a lookup that could time out, and so stop this run's later git calls —
// the `tickets` section's branch read among them — is never spent on an answer no tie would use.
function planSections(ctx, { section, errors, changes, origin, groups }) {
  let plan = null;
  section('progress', () => {
    const found = progressSection(ctx, groups(), errors);
    plan = found;
    return shownProgress(found);
  });
  if (changes) section('review', () => shownReview(reviewSection(ctx, changes(), { branch: plan?.branch ?? null, origin: () => origin(plan?.checkout ?? null) })));
}

// The tickets ticketsOf gives (lib/session-links.mjs), each key through displayText, from the change requests the prs
// section read, none with no session or when that read failed (`prs` names it), and origin as links.origin() reads it,
// when a `#N` needs it, spelled as the rows it is compared with record it: no `url.<base>.insteadOf` rewrite, unlike the
// worktrees section's originOf, which asks the forge as git fetches. An own session file that cannot be read names
// `tickets` in `errors`, the other keys kept; a bad prefix list throws.
function ticketsSection(cwd, prefixes, { links, changes }, errors) {
  let read = null;
  try {
    read = changes?.() ?? null;
  } catch { /* the prs section names the failure */ }
  const { tickets, unread } = ticketsOf(cwd, prefixes, { rows: links?.rows ?? null, changes: read, origin: links?.origin, git: KILL });
  if (unread) errors.add('tickets');
  return tickets.map(({ key, source }) => ({ key: displayText(key), source }));
}

const shownLink = (link) => link && { branch: displayText(link.branch), worktree: displayText(link.worktree, DISPLAY_CAPS.path), source: link.source };

// A plan's progress as shown: its file name through displayText, as every name from a file is. The checkout the plan
// resolved through, its branch and its path, is not among them: the `review` section reads the pair to tie a pull
// request to this plan, and the `links` section already reports the session's own worktree and branch.
const shownProgress = (progress) => progress && { plan: displayText(progress.plan), phase: progress.phase, slices: progress.slices };

// The review record as shown: its documented keys in order, with `outcome`, the one string a record file supplies,
// through displayText, as every string from a file is. `stage` is the plugin's own word, and the rest are numbers,
// booleans, or null.
// The section runs inside the memoized `changes` thunk's scope, so it reads the record of a pull request the prs
// section already read and adds no read but the one record file; a failed prs read throws there too, which names
// `review` in `errors`, since this section has one source and a bare null would read as "no pull request".
const shownReview = (review) => review && {
  pr: review.pr, repo: displayText(review.repo, DISPLAY_CAPS.path), tied: review.tied,
  stage: review.stage, round: review.round, maxRounds: review.maxRounds, open: review.open,
  owed: review.owed, outcome: review.outcome === null ? null : displayText(review.outcome), headMoved: review.headMoved,
  fresh: review.fresh,
};

// `read`'s value, or what it threw, read once and given again.
function once(read) {
  let done = null;
  return () => {
    if (done === null) {
      try {
        done = { value: read() };
      } catch (error) {
        done = { error };
      }
    }
    if (done.error) throw done.error;
    return done.value;
  };
}

// The family's sessions as `members` name them, each once and the session's own id left out.
const familyOf = (members, session) => [...new Set(members)].filter((id) => id !== session);

const needed = (value) => {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
};

const unconfirmed = ({ decisions, unlisted }) => [...decisions, ...unlisted].filter(({ status }) => status === 'unconfirmed').length;

// The handoff numbers of the session, from its transcript through the usage cache, and the Stop hook's marker, at the
// hook's own path, with the project's B (lib/resume-tokens.mjs resumeTokens), which `resume` shows, read where the hooks
// read it (samplesFolder). Under `mode: off` the hook never reminds, so the level is quiet and the numbers stay. The
// continuation store is opened at the state folder's real path the context resolved, the same path the session folder was
// made under.
function handoffSection({ config, folder, state, checkouts }, links, session, transcript) {
  const usage = cachedSessionUsage({ transcript, cacheFile: path.join(needed(folder), 'usage.json') });
  const resume = resumeTokens(config.session.handoff, samplesFolder(state, checkouts));
  const handoff = { ...config.session.handoff, resumeTokens: resume.tokens };
  const status = handoffStatus(needed(usage), handoff, stopMarkerText(session));
  const { ratio, breakEven, nextRatio, context: tokens, ceiling } = status;
  return {
    ratio, breakEven, level: handoff.mode === 'off' ? 'quiet' : status.level, nextRatio, context: tokens, ceiling, resume,
    ...continuationOf(links, session, handoff.maxChain),
  };
}

// Without a transcript, the figure the Stop hook recorded at the session's last settled idle, on a host that sends
// context samples, in its own file beside the marker (scripts/hook-stop.mjs recordShown, session-length.mjs shownPath):
// the same keys as handoffSection's, `resume` the B the figure was priced with as the record keeps it, and `recordedAt`,
// its time. No file, or a record that fails its checks, is null and no error: nothing recorded yet is no failed read. A
// file that is no regular file this user owns throws, as the marker's read does. The continuation store is read only
// once a record is there, so a session with none pays for no read beyond the file's.
function recordedSection({ config }, links, session) {
  const shown = recordedFigure(ownText(shownPath(session)));
  if (shown === null) return null;
  const handoff = config.session.handoff;
  const { at, ...numbers } = shown;
  return {
    ...numbers, level: handoff.mode === 'off' ? 'quiet' : shown.level, recordedAt: at,
    ...continuationOf(links, session, handoff.maxChain),
  };
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;
const RESUME_SOURCES = new Set(['config', 'measured', 'default']);

// A recorded B as resumeTokens gives it, { tokens, source, samples }, checked, or null. A measured B may be 0, the
// median of samples that each measured 0; a configured or default one is positive, as resumeTokens gives them.
function recordedResume(resume) {
  if (resume === null || typeof resume !== 'object' || Array.isArray(resume)) return null;
  const { tokens, source, samples } = resume;
  const valid = Number.isSafeInteger(tokens) && (tokens > 0 || (tokens === 0 && source === 'measured')) && typeof source === 'string' && RESUME_SOURCES.has(source) &&
    (source === 'config' ? samples === null : count(samples));
  return valid ? { tokens, source, samples } : null;
}

// The record in its documented keys and order, each checked, or null: { ratio, breakEven, level, nextRatio, context,
// ceiling, resume, at }.
function recordedFigure(text) {
  let shown;
  try {
    shown = JSON.parse(text);
  } catch {
    return null;
  }
  if (shown === null || typeof shown !== 'object' || Array.isArray(shown)) return null;
  const { ratio, breakEven, level, nextRatio, context, ceiling, at } = shown;
  const resume = recordedResume(shown.resume);
  // A null ratio is an unbounded one (session-length.mjs shownStatus).
  const valid = (ratio === null || (finite(ratio) && ratio >= 0)) && (breakEven === null || finite(breakEven)) && isLevel(level) &&
    finite(nextRatio) && finite(context) && (ceiling === null || finite(ceiling)) && resume !== null &&
    typeof at === 'string' && ISO_TIME.test(at);
  return valid ? { ratio, breakEven, level, nextRatio, context, ceiling, resume, at } : null;
}

// The marker's text, or null when there is none (ownText).
const stopMarkerText = (session) => ownText(stopMarkerPath(session));

// The text of the hook's file `file`, or null when there is none. One that is there but no regular file this user owns,
// under the marker's cap, such as a FIFO or a symlink, throws: the section cannot tell what the hook recorded.
function ownText(file) {
  const at = needed(file);
  if (!lstatSync(at, { throwIfNoEntry: false })) return null;
  return needed(readOwnFile(at, { cap: MARKER_CAP })).text;
}

// The continuation store's part, through its read-only readers: { chain, maxChain, continueArmed, lastBrief }. A store
// refused leaves the first, third, and fourth null. `lastBrief` is the slug of the newest brief, any session's.
function continuationOf(links, session, maxChain) {
  const store = links.store();
  if (store.refused) return { chain: null, maxChain, continueArmed: null, lastBrief: null };
  const armed = readArmed(store, session);
  const brief = latestBrief(store);
  return {
    chain: armed?.chain ?? readFrom(store, session, { names: links.names() })?.chain ?? 0, maxChain, continueArmed: armed !== null,
    lastBrief: brief ? displayText(brief.slug) : null,
  };
}

// The change requests the session's ledger names (lib/session-prs.mjs), newest first: those on a host the forge adapter
// declares from its one batched read, cached with its refs, as shownChanges shows them, then the rest, each
// `unsupported: true`, which start no forge call. The forge runs in the session's folder `cwd`, never in one a row names.
// After the session's own refs come those of the sessions a handoff came from, read only while there are places left.
// A state folder not the user's own (ownState), a ledger that cannot be read, or a failed read with no cache throws.
// The rows are whole, `closes` and all: the prs section cuts each to its documented keys (shownChange).
function sessionChanges(ctx, links, cwd, forge, io) {
  const folder = needed(ownState(ctx) && ctx.folder);
  const { refs, unsupported } = sessionRefs(needed(links.rows.own(LEDGER)), forgeFor(cwd), links.rows.inherited(LEDGER));
  const refresh = () => forge((timeoutMs) => resolveSelection(forgeFor(cwd, { timeoutMs, ...KILL }), refs));
  const cached = refs.length ? needed((io.cachedValue ?? cachedValue)({ folder, ...PRS_CACHE, isValue: isChangeCache, refresh })) : { value: { refs: [], rows: [] }, stale: false };
  return shownChanges({ forge: forgeFor(cwd), refs, unsupported, cache: cached.value, stale: cached.stale });
}

// A change request's row as shown: its documented keys alone, in order, strings through displayText, flags as booleans.
const same = (value) => value;
const flag = (value) => value === true;
const capped = (cap) => (value) => (typeof value === 'string' ? displayText(value, cap) : value);
// The row's `headBranch` as shown: the branch where a reader may compare it (lib/session-prs.mjs headBranchOf) and
// displayText leaves it whole, and **null** for every other value. It is the one shown key a reader can look a ref up
// by, and displayText spells a hidden character out rather than refusing the text, which is right for a title or a path
// and wrong for a ref: `feat/👩‍💻` would go out as `feat/👩💻`, which git takes as a **distinct** ref, so a consumer of
// `--json` would look up a branch this pull request is not on. headBranchOf refuses that spelling too, so the tie reads
// it as unknown and the shown row says the same.
// **The display cap is on this shown field alone.** A name past it would go out cut, which is another distinct ref
// again, so the field carries none of it; but the tie compares the ref headBranchOf validated, **whole**, since
// comparing a cut name would tie a plan to another branch. So a branch git takes that is longer than the cap gives
// `headBranch: null` with `review.tied: true` in one snapshot where the tie itself holds — the name fits the
// comparison's own 255-byte cap too, and the entry's repository is the checkout's own — and `tied: false` where either
// of those fails. Where both hold that pair is no contradiction: null here says this
// field reports no name, not that the snapshot could not read one (docs/handoff.md#the-snapshot).
// The two caps are separate limits from separate places, and **neither of them is git's**: the compared ref is held to
// the 255 UTF-8 bytes isRefName takes (REF_NAME_MAX_BYTES, this plugin's own, which keeps a ledger row a fixed size),
// and this field to 100 code points. Git's ref-format check names no such length — it takes a branch of two 140-byte
// parts — so a name past either cap can be a branch a checkout really sits on, and the names this cap costs are the
// real branches between the two. It stays all the same, because displayText is the one gate every string this command
// prints passes and this key would be its one exception; what settles it is that the cap never **cuts** a ref: it nulls
// it, so no ref that resolves elsewhere ever leaves this command, whichever reader asked.
// The rest of the row stays: a numbered pull request resolves by its number, never by its branch.
const shownBranch = (value) => {
  const branch = headBranchOf({ headBranch: value });
  return branch !== null && displayText(branch) === branch ? branch : null;
};
const SHOWN = Object.entries({ forge: capped(DISPLAY_CAPS.name), host: capped(DISPLAY_CAPS.name), repo: capped(DISPLAY_CAPS.path), number: same, title: capped(DISPLAY_CAPS.title), url: capped(DISPLAY_CAPS.path), isDraft: same, state: same,
  mergeable: same, reviewDecision: same, unresolvedThreads: same, checks: (checks) => checks && { passed: checks.passed, failed: checks.failed, pending: checks.pending, skipped: checks.skipped },
  head: capped(DISPLAY_CAPS.name), headBranch: shownBranch, stale: flag, unsupported: flag, inherited: flag });
const shownChange = (row) => Object.fromEntries(SHOWN.filter(([key]) => Object.hasOwn(row, key)).map(([key, shape]) => [key, shape(row[key])]));

// Origin's repository as one snapshot's two readers share it: `of()` reads it once (originOf), in the project folder
// `root`, and answers every later caller with that same read; `repoIn(place)` gives the `{ host, path }` origin names
// for the folder `place` — the shared read's own answer for `checkout`, the checkout that read was made in, and one
// further read, in `place` itself, for any other. Null for a checkout with no origin, for a read that failed, for a
// value that is no path, and for `checkout` before the shared read happened, each of which establishes no repository,
// which is a tie that cannot be established, and so no tie.
// **One read answers for one checkout.** Git resolves origin per checkout — a worktree's own config, a
// `url.<base>.insteadOf` rewrite in it, an `includeIf "onbranch:"` — so a main checkout that fetches from `acme/notes`
// and a linked worktree that fetches from `acme/fork` give one branch name two source repositories. `checkout` is the
// checkout the shared read was made in, `project.top`, git's own answer for the folder the project was opened from,
// which holds `root`. So the one read cannot answer for another checkout, and the second read is what the review
// section spends where the plan resolved through one: an orchestrating session runs in the main checkout while its
// plan resolves to a linked worktree, and without it the tie could never hold for the very session the plan row exists
// for, not even where both checkouts fetch from the one repository (docs/handoff.md#the-tie).
// It is **one** further read, for the one checkout a plan actually resolved through, never one per candidate: `repoIn`
// is asked once a snapshot, with that checkout alone, and a repeat ask for the same folder is answered from the kept
// read. It is asked at all only where the tie has every other half (session-snapshot-review.mjs tiedTo), so a snapshot
// with no review to tie leaves it unasked and spends the worktrees section's one read alone.
function sharedOrigin(root, checkout) {
  let answer = null;
  let other = null;
  const repoIn = (place) => {
    if (typeof place !== 'string') return null;
    if (samePlace(place, checkout)) return answer?.repo ?? null;
    if (other?.place !== place) other = { place, read: originOf(place) };
    return other.read.repo ?? null;
  };
  return { of: () => (answer ??= originOf(root)), repoIn };
}

// { owned, mergedNotCleaned }, and `stale: true` when the merged count is a cached value past its window. `owned` counts
// the worktrees other than the main checkout. `mergedNotCleaned` counts those whose HEAD is the head commit of a merged
// pull request of their branch, without cleanup's tree and age checks; null without a session, with no origin, or for
// an origin the forge does not serve, and null, naming the section in `errors`, when origin cannot be read (`origin`,
// sharedOrigin's one read) or the merged heads' read fails with no cached value.
function worktreesSection({ project, folder }, list, validId, forge, errors, origin) {
  const main = needed(mainRoot(project.root, KILL));
  const worktrees = list().filter((each) => !each.main);
  const out = { owned: worktrees.length, mergedNotCleaned: null };
  if (!validId) return out;
  const home = origin();
  if (home.failed) {
    errors.add('worktrees');
    return out;
  }
  const repo = servedRepository(home.repo);
  if (repo === null) return out;
  const heads = mergedHeadsOf(main, repo, folder, forge);
  if (heads === null) {
    errors.add('worktrees');
    return out;
  }
  const merged = new Set(heads.value.pairs.map(([branch, head]) => `${branch}\n${head}`));
  out.mergedNotCleaned = worktrees.filter(({ branch, head }) => branch && head && merged.has(`${branch}\n${head}`)).length;
  return heads.stale ? { ...out, stale: true } : out;
}

// The merged pull requests' [branch, head] pairs of `repo`, as the forge's repository check named it, cached with the
// repository: { value: { repo, pairs }, stale }, or null. A cache of another repository, as after origin moved, is none.
function mergedHeadsOf(main, repo, folder, forge) {
  const refresh = () => forge((timeoutMs) => {
    const heads = mergedHeads(main, { repo, timeoutMs, ...KILL });
    return heads && { repo, pairs: [...heads].flatMap(([branch, oids]) => oids.map((oid) => [branch, oid])) };
  });
  return cachedValue({ folder, ...MERGED_HEADS, isValue: (value) => value?.repo === repo && isPairs(value.pairs), refresh });
}

const isPairs = (value) => Array.isArray(value) && value.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === 'string'));

// One snapshot's forge budget: the calls share `ms`, each gets what is left as its time limit, and none starts once spent.
function forgeBudget(ms) {
  let left = ms;
  return (call) => {
    if (left <= 0) return null;
    const start = Date.now();
    try {
      return call(left);
    } finally {
      left -= Date.now() - start;
    }
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

// The sections `errors` names, as the line's first segment: the form the cockpit's "Unavailable or partial" row carries
// (aidrian-opencode-mod/rows.mjs). Without it a section whose read was refused shows the same as one that is genuinely
// empty, and a snapshot whose every section is out shows the same as a clean session with nothing to report. A cause
// reaches a section set rather than all of them (unavailableSections), so the names are the refusal's own, and only a
// refusal of every one of them, where no name is left to lose, is named as such. '' when nothing was refused, and for a
// caller that passes no `errors` at all.
const unavailableSegment = (errors) => {
  const names = Array.isArray(errors) ? errors : [];
  if (names.length === 0) return '';
  return `⚠️ unavailable: ${names.length === SECTIONS.length ? 'every section' : names.join(', ')}`;
};

// What each review stage adds behind `round N`, the one trailing fact a compact surface shows at `in review`
// (docs/handoff.md#review-stage). A stage word the table does not name, and a count that is no count, add nothing: the
// round was read and the fact was not, which is what the ladder's own `null` row shows.
const STAGE_WORDS = Object.freeze({
  head_moved: () => 'head moved',
  open: ({ open }) => (isCount(open) ? `${open} open` : ''),
  owed: ({ owed }) => (isCount(owed) ? `${owed} owed` : ''),
  stopped: () => 'stopped',
  reviewed: () => 'reviewed',
});

// The review loop's own measure, `round 2 · 3 open`, for the `in review` phase alone. [] where no round was read —
// `review` null, its read failed, or a record with no round yet — so the row falls back to the fraction, and no surface
// ever prints a round or a finding count it did not read.
// [] too where `tied` is not true: the record is then some other task's measure, and a measure may only be shown
// against a task the snapshot proved it belongs to (docs/handoff.md#review-stage). The record still shows in the
// cockpit's detail panel, named by its own repository and number.
function reviewMeasure(review) {
  const round = review?.round;
  if (review?.tied !== true) return [];
  if (!isCount(round) || round < 1) return [];
  const stage = typeof review.stage === 'string' && Object.hasOwn(STAGE_WORDS, review.stage) ? STAGE_WORDS[review.stage](review) : '';
  return stage === '' ? [`round ${round}`] : [`round ${round}`, stage];
}

// Whether the phase word itself fixes the fraction, so showing it would restate the word and carry nothing: `not
// started` holds only while every slice is `pending`, so it is always 0/N, and `done` is N/N wherever the plan's own
// `complete` agrees with its slices. Where a `done` plan's completed count differs from its total it does **not**: the
// frontmatter can stay `complete` after `aidrian plan set` reopens a slice, phaseOf still gives `done`, and the
// fraction is then the one place that discrepancy shows. The wording ruling that dropped the count where the phase
// forces it does not reach a count the phase does not force.
const forcesFraction = (phase, total, complete) => phase === 'not started' || (phase === 'done' && complete === total);

// The measure behind the phase word: the most informative measured fact for the stage the session is in
// (docs/handoff.md#plan-progress). Where the phase forces the fraction the row shows something else — `not started` is
// always 0/N and `done` N/N, so both show the task's size, and `in review` is always N/N, so it shows the review
// loop's own numbers, the thing actually left. Where the fraction is free, at `implementing`, `blocked`, and
// `planning`, it is the measure. No compact surface draws a percentage: it encodes the fraction's own number a second
// time, and at the three to six slices a real plan holds it moves in 25% jumps while reading as continuous; the
// cockpit's detail panel keeps the full sentence, where there is room to say what it counts.
// [] with no countable slice, so the phase word stands alone and no surface shows a measure by itself.
function planMeasure(phase, slices, review) {
  const { total, complete } = slices ?? {};
  if (!isCount(total) || !isCount(complete) || total === 0) return [];
  if (forcesFraction(phase, total, complete)) return [plural(total, 'slice')];
  if (phase === 'in review') {
    const measure = reviewMeasure(review);
    if (measure.length > 0) return measure;
  }
  return [`${complete}/${total} complete`];
}

// The resolved plan's progress, the line's last segment: the phase word, then the measure that phase calls for,
// `📋 implementing · 2/4 complete`, `📋 in review · round 2 · 3 open`, `📋 done · 4 slices`. The measure never shows
// without the phase word, and with no phase word nothing shows, so no surface shows one by itself.
function progressSegment(progress, review) {
  const phase = typeof progress?.phase === 'string' ? progress.phase : '';
  if (phase === '') return '';
  return [`📋 ${phase}`, ...planMeasure(phase, progress.slices, review)].join(' · ');
}

// The snapshot as one line of plain text for a status line: its segments that hold something, joined by ` · `, or ''.
export function snapshotLine({ handoff, prs, lessons: inbox, decisions, worktrees, audits, progress, review, errors }) {
  const segments = [];
  const unavailable = unavailableSegment(errors);
  if (unavailable) segments.push(unavailable);
  const shown = handoffSegment(handoff);
  if (shown) segments.push(shown);
  const changes = Array.isArray(prs) ? changesSummary(prs) : '';
  if (changes) segments.push(changes);
  const harness = [
    [inbox?.byTier?.P1, (n) => `📥 ${n} P1`],
    [decisions?.provisional, (n) => `⚖️ ${plural(n, 'decision')}`],
    [worktrees?.mergedNotCleaned, (n) => `🧹 ${plural(n, 'worktree')}`],
    [audits?.untriaged, (n) => `🔎 ${plural(n, 'finding')}`],
  ].filter(([n]) => n > 0).map(([n, words]) => words(n));
  if (harness.length) segments.push(harness.join(' · '));
  // Last, after the harness counts, so the band's documented ordering is untouched: the check counts still come first,
  // and a narrow terminal still cuts numbers and never a failure.
  const plan = progressSegment(progress, review);
  if (plan) segments.push(plan);
  return segments.join(' · ');
}
