// Plain text only. Consumers supply the existing session snapshot, never host events.
function changeRows(pr, detail) {
  const { passed, failed, pending, skipped } = pr.checks ?? {};
  const counts = [`✓${passed}`, `✗${failed}`, `…${pending}`, `skip ${skipped}`];
  const checks = pr.checks ? counts.join(' ') : 'checks unknown';
  const state = [pr.stale && 'stale', pr.unsupported && 'unsupported', pr.isDraft && 'draft', pr.state].filter(Boolean).join(' ');
  const rows = [`#${pr.number} ${state} · ${pr.repo}`, `  ${checks}`];
  if (detail) {
    rows.push(pr.host, pr.title, pr.reviewDecision);
    if (pr.unresolvedThreads) rows.push(`${pr.unresolvedThreads} unresolved threads`);
  }
  return rows.filter(Boolean);
}

export function rows(snapshot, detail = false) {
  const { links, tickets, prs, lessons, decisions, audits, worktrees, errors } = snapshot;
  const result = [];
  if (errors?.length) result.push(`Unavailable or partial: ${errors.join(', ')}`);
  if (links) result.push(`Worktree: ${links.branch}`);
  if (tickets?.length) result.push(`Tickets: ${tickets.map(t => t.key).join(', ')}`);
  const changes = prs?.filter(pr => detail || !['merged', 'closed'].includes(pr.state)) ?? [];
  // Keep failed checks visible even when the session has touched many changes.
  if (!detail) changes.sort((a, b) => Number(b.checks?.failed > 0) - Number(a.checks?.failed > 0));
  const visible = detail ? changes : changes.slice(0, 3);
  for (const pr of visible) result.push(...changeRows(pr, detail));
  if (visible.length < changes.length) result.push(`+${changes.length - visible.length} more · /cockpit`);
  if (lessons?.open) {
    const { P1, P2, P3 } = lessons.byTier;
    result.push(`Lessons ${lessons.open} · P1 ${P1} P2 ${P2} P3 ${P3}`);
  }
  if (worktrees?.mergedNotCleaned || worktrees?.stale) {
    const age = worktrees.stale ? ' (stale)' : '';
    result.push(`Merged worktrees: ${worktrees.mergedNotCleaned ?? '?'}${age}`);
  }
  if (decisions?.provisional) result.push(`Provisional decisions: ${decisions.provisional}`);
  if (audits?.untriaged) result.push(`Untriaged findings: ${audits.untriaged}`);
  return result;
}
