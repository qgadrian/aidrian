import { coordinator } from '../aidrian/opencode/orchestration.mjs';

// Keep theme lookup in the view so an open cockpit follows theme changes.
function span(text, tone = 'base', bold = false) {
  return { text, tone, bold };
}

export function snapshotLines(data, detail, stale) {
  const lines = detail ? data?.details : data?.summary;
  if (!stale) return lines;
  return lines?.map(line => line.map(part => span(part.text, 'muted')));
}

function hasConflict(pr) {
  return pr.state === 'open' && pr.mergeable === false && !pr.unsupported;
}

function stateTone(pr) {
  if (pr.stale || pr.unsupported) return 'muted';
  if (pr.isDraft || pr.state === 'closed') return 'muted';
  if (pr.state === 'merged') return 'info';
  if (pr.state === 'open') return 'success';
  return 'base';
}

function changeRows(pr, detail) {
  const { passed, failed, pending, skipped } = pr.checks ?? {};
  const tone = stateTone(pr);
  const counts = [
    span(`  ✓${passed}`, passed ? 'success' : 'muted'),
    span(` ✗${failed}`, failed ? 'error' : 'muted', failed > 0),
    span(` …${pending}`, pending ? 'warning' : 'muted'),
    span(` skip ${skipped}`, 'muted'),
  ];
  const checks = pr.checks ? counts : [span('  checks unknown', 'muted')];
  if (pr.stale || pr.unsupported) {
    for (const count of checks) count.tone = 'muted';
  }
  const state = [pr.stale && 'stale', pr.unsupported && 'unsupported', pr.isDraft && 'draft', pr.state].filter(Boolean).join(' ');
  const heading = [span(`#${pr.number}`, pr.stale || pr.unsupported ? 'muted' : 'base', true), span(` ${state}`, tone)];
  if (hasConflict(pr)) heading.push(span(' · ⚠ conflict', pr.stale ? 'muted' : 'error', !pr.stale));
  heading.push(span(` · ${pr.repo}`, 'muted'));
  const rows = [heading, checks];
  if (detail) {
    for (const text of [pr.host, pr.title, pr.reviewDecision].filter(Boolean)) rows.push([span(text)]);
    if (pr.unresolvedThreads) rows.push([span(`${pr.unresolvedThreads} unresolved threads`, 'warning')]);
  }
  return rows;
}

// The session's own plan as the sidebar shows it: the phase word, then how its slices are *marked*, never work left or
// an estimate of it, since what a slice holds is what its caller declared. The fraction never shows without the phase
// word, and a `done` plan shows no percentage: finished plans are kept as the durable record, so a `100%` of one would
// read as a live task that has just finished. With no slice the word stands alone; a phase the snapshot could not name
// shows nothing, so no fraction ever stands by itself. In detail the plan's own file name follows, as a change's
// title does. The count is multiplied before it is divided: `29 / 50 * 100` is the double just below 58, which would
// floor to 57 beside a fraction every reader sees as 58%.
function progressRows(progress, detail) {
  if (!progress?.phase) return [];
  const { total = 0, complete = 0 } = progress.slices ?? {};
  const row = [span(`📋 Plan: ${progress.phase}`)];
  if (total > 0) {
    const marked = `${complete} of ${total} slices marked complete`;
    row.push(span(' · ', 'muted'), span(progress.phase === 'done' ? marked : `${Math.floor((complete * 100) / total)}% (${marked})`));
  }
  const rows = [row];
  if (detail && progress.plan) rows.push([span(progress.plan, 'muted')]);
  return rows;
}

export function rows(snapshot, detail = false, settings = {}) {
  const { links, tickets, prs, lessons, decisions, audits, worktrees, progress, errors } = snapshot;
  const result = [];
  if (errors?.length) result.push([span(`Unavailable or partial: ${errors.join(', ')}`, 'warning')]);
  if (settings.worktrees !== false && links) result.push([span('⎇  Worktree: '), span(links.branch, 'warning', true)]);
  if (settings.tickets !== false && tickets?.length) result.push([span('Tickets: '), span(tickets.map(t => t.key).join(', '), 'ticket')]);
  const changes = prs?.filter(pr => settings.prs !== false && (detail || !['merged', 'closed'].includes(pr.state))) ?? [];
  // Keep conflicts and failed checks visible even when the session has touched many changes.
  if (!detail) changes.sort((a, b) => Number(hasConflict(b) || b.checks?.failed > 0) - Number(hasConflict(a) || a.checks?.failed > 0));
  const visible = detail ? changes : changes.slice(0, settings.maximum ?? 3);
  for (const pr of visible) result.push(...changeRows(pr, detail));
  if (visible.length < changes.length) result.push([span(`+${changes.length - visible.length} more · /cockpit`, 'muted')]);
  if (settings.lessons !== false && lessons?.open) {
    const { P1, P2, P3 } = lessons.byTier;
    const priority = P1 ? 'warning' : 'muted';
    result.push([span(`📥 Lessons ${lessons.open}`), span(' · ', 'muted'), span(`P1 ${P1}`, priority), span(` P2 ${P2} P3 ${P3}`, 'muted')]);
  }
  if (settings.worktrees !== false && (worktrees?.mergedNotCleaned || worktrees?.stale)) {
    const age = worktrees.stale ? ' (stale)' : '';
    result.push([span(`🧹 Merged worktrees: ${worktrees.mergedNotCleaned ?? '?'}`), span(age, 'muted')]);
  }
  if (settings.decisions !== false && decisions?.provisional) result.push([span(`⚖️ Provisional decisions: ${decisions.provisional}`)]);
  if (settings.audits !== false && audits?.untriaged) result.push([span(`🔎 Untriaged findings: ${audits.untriaged}`)]);
  if (settings.progress !== false) result.push(...progressRows(progress, detail));
  return result;
}

export function validProfileName(name) {
  return typeof name === 'string' && /^[a-z][a-z0-9-]{0,47}$/u.test(name);
}

// Which half of a profile governs a root is the root's own agent: a dispatch from another primary is routed from the
// root's routing record, and only a coordinator root is restricted by `coordinatorProfile` (`applyChoices` in
// orchestration.mjs). A name recorded under the key the other half reads governs no dispatch there, so it is no answer
// to what this session is using. ` · subagents` says a routed profile governs the agents the session spawns, not its
// own model, and names the tool that dispatch gates on rather than a count of running agents.
//
// This label reads the record's `profile`, while `routeFromRecord` routes from its `models` and never reads `profile`,
// so the two halves of one record have to be written together: a record whose models route but whose name is missing
// or rejected would route dispatches while this row named no profile, or named it unavailable. `applyToSession`
// (session-profile.mjs) is the writer that holds it: it refuses before any dialog when a record with routable models
// carries a name `validProfileName` rejects, and stores no key at all for one with nothing to route.
//
// A root started from the configured default agent records no agent at all, and which half governs it then depends on
// the caller the hook pairs with that unset value: the coordinator under `"default_agent": "aidrian-coordinator"`,
// where the pair never matches and neither half governs anything, and the primary itself under any other default,
// where the record routes. Both halves cannot be read as the one in force, so a root carrying either name reports
// `unknown` rather than half a record; where neither half carries a name, every reading agrees that no profile
// governs it, and the row says so.
function governing(session) {
  if (session.agent === coordinator) return { recorded: session.metadata?.coordinatorProfile, scope: '' };
  const routed = session.metadata?.aidrianRouting?.profile;
  if (session.agent != null) return { recorded: routed, scope: ' · subagents' };
  if (routed === undefined && session.metadata?.coordinatorProfile === undefined) return { recorded: undefined, scope: '' };
  return { unknown: true };
}

// The profile the root session launched with or had applied, and the note its label adds. A saved default does not
// reach sessions already open. No `name` means no profile governs that root; `(unavailable)` means the cockpit cannot
// read the root, cannot read the name of the profile that governs it, or cannot tell which half of a profile governs
// it at all.
export function rootProfile(sessions, id) {
  const root = id && sessions?.root(id);
  const session = root && sessions.get(root);
  if (!session || session.parentID) return { name: '(unavailable)', scope: '' };
  const { recorded, scope, unknown } = governing(session);
  if (unknown) return { name: '(unavailable)', scope: '' };
  if (recorded === undefined) return { scope: '' };
  if (!validProfileName(recorded)) return { name: '(unavailable)', scope: '' };
  return { name: recorded, scope };
}

export function profileLabel(sessions, id) {
  if (!id) return;
  const { name, scope } = rootProfile(sessions, id);
  if (!name) return 'no named profile';
  return `profile ${name}${scope}`;
}

// When the work a row is showing began: the message that asked for it, the last of the session's own user messages, since
// a session asked again is working on the newer ask. A prompt still queued is not an ask yet — the host keeps queued
// prompts in the same cache as user messages, and counting from one would restart the clock on work that never paused —
// so `queued` names those to leave out.
//
// An ask is the only thing this dates work from. The cache a row reads is whatever the host has: filled from history,
// or a page of it, or from live events alone, and nothing in it says which. So a cache holding no ask of the session's
// own dates nothing, and the row shows no duration rather than one counted from the oldest reply the host happened to
// keep, which would read as the age of the work without being it.
export function runStart(messages, queued = new Set()) {
  if (!Array.isArray(messages)) return null;
  const asked = messages.filter(message => (message?.type === 'user' || message?.role === 'user')
    && Number.isFinite(message?.time?.created) && !queued.has(message?.id));
  return asked.length ? asked.at(-1).time.created : null;
}

// What every session of a family has spent with everything below it, in one walk: a view showing many rows pays for the
// family once rather than once a row, and nothing rebuilds the same index for each sibling. The host sums a family's
// cost for a root session alone, and every row here is a descendant, so a row asking the host would get its own cost and
// nothing of the agents it dispatched — an agent that spent a little and delegated a lot would read as the little.
//
// `entries` are the family's sessions as `{ id, parentID, cost }`, each cost the session's own. A session the host
// prices nothing for counts as nothing rather than stopping the sum, and a parent link that leads back into the family
// is followed once rather than for ever.
export function familySpends(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter(entry => typeof entry?.id === 'string');
  const below = new Map();
  for (const entry of list) {
    const siblings = below.get(entry.parentID);
    if (siblings === undefined) below.set(entry.parentID, [entry]);
    else siblings.push(entry);
  }
  const totals = new Map();
  const walk = (entry, path) => {
    const done = totals.get(entry.id);
    if (done !== undefined) return done;
    if (path.has(entry.id)) return 0;
    path.add(entry.id);
    let total = Number.isFinite(entry.cost) ? entry.cost : 0;
    for (const child of below.get(entry.id) ?? []) total += walk(child, path);
    path.delete(entry.id);
    totals.set(entry.id, total);
    return total;
  };
  for (const entry of list) walk(entry, new Set());
  return totals;
}

// One session's share of that, for a caller holding a single row.
export function familySpend(entries, id) {
  const total = familySpends(entries).get(id);
  return total === undefined ? null : total;
}

// The family's sessions as `familySpend` reads them, each carrying its own cost, from the host's session data.
export function familyEntries(sessions, root) {
  const ids = new Set([root, ...sessions.family(root)]);
  return [...ids].map(id => ({ id, parentID: sessions.get(id)?.parentID, cost: sessions.get(id)?.cost }));
}

// What an agent has spent, as money, or nothing to show. The host reports zero both for a model it has no price for and
// for a run that cost nothing, so a zero buys no comparison and is left out rather than shown as `$0.0000` (the cockpit's
// provider rows leave it out for the same reason). A figure too small to write at this precision says so rather than
// rounding to nothing.
export function spendLabel(cost) {
  if (!Number.isFinite(cost) || cost <= 0) return null;
  // At least this much. The sum covers the sessions the host has loaded, and a family it holds only part of grows as the
  // rest arrives, so the figure can rise and never fall; an amount too small to write already reads as a bound.
  return cost < 0.00005 ? '<$0.0001' : `$${cost.toFixed(4)}+`;
}

// How long that work has been going, in the units a reader of a sidebar needs: seconds under a minute, minutes and
// seconds under an hour, hours and minutes above it. A start in the future, which a clock change can leave behind, and
// a start that is not there, have no duration.
export function elapsedLabel(startedAt, now) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return null;
  const ms = now - startedAt;
  if (ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

export function agentEntries(data, root, detail = false) {
  const owners = new Set();
  try {
    for (const job of data.job?.list(root) ?? []) {
      if (job?.kind === 'shell' && job.status === 'running') owners.add(job.sessionID);
    }
  } catch {
    // The experimental job cache can be unavailable. Keep showing running sessions.
    owners.clear();
  }
  const active = [];
  const waiting = [];
  const idle = [];
  for (const id of new Set(data.session.family(root))) {
    if (id === root) continue;
    const status = data.session.status(id);
    if (status === 'running') active.push({ id, state: 'running' });
    else if (status === 'idle' && owners.has(id)) waiting.push({ id, state: 'waiting' });
    else if (detail && status === 'idle') idle.push({ id, state: 'idle' });
  }
  return active.concat(waiting, idle);
}

// The active ID list is also used by the live host proof.
export function agentRows(data, root) {
  return agentEntries(data, root).map(row => row.id);
}
