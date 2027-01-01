// `aidrian report`: the views of the dispatch log (dispatch-log.mjs) and of the review bot's pull requests. The default
// view is per agent type (report-agents.mjs); `docs`, `sessions`, `reviews`, and `health` each have a module of their
// own. docs/dispatch-log.md describes every view.

import path from 'node:path';
import { parseArgs } from 'node:util';

import { commandConfig } from './config.mjs';
import { coverage, coverageLines, readLog } from './dispatch-log.mjs';
import { forgeFor } from './forges/index.mjs';
import { isPluginRepository, projectAt, recordsFolder, stateDir } from './project.mjs';
import { formatReport, summarize } from './report-agents.mjs';
import { formatDocs, knowledgeOf, summarizeDocs } from './report-docs.mjs';
import { formatSessions, summarizeSessions } from './report-sessions.mjs';

// `7d`, `24h`, `30m`, or a date (YYYY-MM-DD, midnight UTC): the earliest time to report, in ms.
export function parseSince(value, now = Date.now()) {
  const span = /^(\d+)([dhm])$/u.exec(value);
  if (span) return now - Number(span[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[span[2]];
  const date = /^\d{4}-\d{2}-\d{2}$/u.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  // Date.parse rolls 2026-02-31 over to March 3; a date that does not read back the same is not a date.
  if (Number.isNaN(date) || new Date(date).toISOString().slice(0, 10) !== value) throw new Error(`--since takes 7d, 24h, 30m, or YYYY-MM-DD, not ${value}`);
  return date;
}

// The views of `aidrian report`; the first is the default.
const VIEWS = ['agents', 'docs', 'sessions', 'dispatches', 'reviews', 'findings', 'health'];
// The views that read the review bot's pull requests, and so take --prs.
const PR_VIEWS = ['agents', 'reviews', 'health'];
// `aidrian report reviews` and `health` read this many merged pull requests unless --prs says otherwise.
const DEFAULT_PRS = 20;
// The window a view reads with no --since, where it is not the 7d the others take.
const DEFAULT_SINCE = Object.freeze({ health: '30d', dispatches: '6h' });

export const commands = {
  report: {
    usage: '[agents|docs|sessions|dispatches|reviews|findings|health] [--since 7d] [--prs N] [--session ID] [--json]\n        [--project DIR]',
    about: 'summarize the dispatch log per agent type with hook denies, per knowledge doc read (docs), or per session ' +
      '(sessions), reconcile each dispatch of the window against the branch, pull request and commits it left behind ' +
      '(dispatches, since 6h by default, --session ID for one session\'s own), the bot reviews of the last N merged pull requests (reviews), each review specialist\'s precision from the ' +
      'review manifests (findings), or every signal against its threshold ' +
      '(health, since 30d by default); --prs N on the default view adds reviews',
    async run(args) {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { since: { type: 'string' }, prs: { type: 'string' }, session: { type: 'string' }, json: { type: 'boolean' }, project: { type: 'string' } },
      });
      const view = positionals[0] ?? VIEWS[0];
      if (positionals.length > 1 || !VIEWS.includes(view)) {
        console.error(`unknown report: ${positionals.join(' ')}; use aidrian report, or aidrian report ${VIEWS.slice(1).join(', ')}`);
        return 1;
      }
      if (!PR_VIEWS.includes(view) && values.prs !== undefined) {
        console.error(`--prs belongs to aidrian report, aidrian report reviews, and aidrian report health, not aidrian report ${view}`);
        return 1;
      }
      if (view !== 'dispatches' && values.session !== undefined) {
        console.error(`--session belongs to aidrian report dispatches, not aidrian report ${view}`);
        return 1;
      }
      const prs = Number(values.prs ?? DEFAULT_PRS);
      if (!Number.isInteger(prs) || prs < 1) {
        console.error('--prs takes a whole number above 0');
        return 1;
      }
      const project = projectAt(path.resolve(values.project ?? '.'));
      const config = commandConfig(project);
      // Health judges each signal on a sample, so it reads a month by default; the dispatches view reconciles the work
      // in flight, so it reads the hours a dispatcher's own turn covers.
      const since = values.since ?? DEFAULT_SINCE[view] ?? '7d';
      let sinceMs;
      try {
        sinceMs = parseSince(since);
      } catch (error) {
        console.error(error.message);
        return 1;
      }
      if (view === 'findings') {
        // Every manifest by default: they hold no times of their own, so --since reads a manifest's modification time.
        const { formatFindings, readManifests, summarizeFindings } = await import('./report-findings.mjs');
        const dir = recordsFolder(stateDir(project));
        const label = values.since ?? null;
        const summary = summarizeFindings(readManifests(dir, { sinceMs: label === null ? null : sinceMs }));
        console.log(values.json ? JSON.stringify({ dir, since: label, ...summary }) : formatFindings(summary, { dir, since: label }));
        return 0;
      }
      if (view === 'reviews') {
        // The pull requests are the last N merged, or those merged since --since when it is given. The log adds only the
        // checks at the round cap, since --since (7d by default).
        const { extensionSummary, formatExtensions, formatReviews, reviewRounds } = await import('./report-reviews.mjs');
        const reviews = reviewRounds(prs, config.github.reviewer, forgeFor(project.root), { sinceMs: values.since === undefined ? null : sinceMs });
        const extensions = extensionSummary(readLog(project, config).rows, { sinceMs });
        const label = values.since ?? null;
        const extra = formatExtensions(extensions, { since });
        console.log(values.json ? JSON.stringify({ since: label, prs, ...reviews, extensions }) : [formatReviews(reviews, { since: label }), ...(extra ? [extra] : [])].join('\n'));
        return 0;
      }
      const { file, rotated, rows, skipped } = readLog(project, config);
      const cover = coverage(rows, config, { sinceMs });
      if (view === 'health') {
        // Every other view's numbers, each against its threshold; the reviews are those merged in the same window.
        const { formatHealth, summarizeHealth } = await import('./report-health.mjs');
        const { reviewRounds } = await import('./report-reviews.mjs');
        const { inboxPath, lessons, pluginInboxPath } = await import('./lesson-inbox.mjs');
        const { definedAgents } = await import('./lesson-signals.mjs');
        const own = inboxPath(project, config);
        const plugin = pluginInboxPath() ?? own;
        const health = summarizeHealth({
          rows,
          sinceMs,
          knowledge: knowledgeOf(project, config),
          reviews: reviewRounds(prs, config.github.reviewer, forgeFor(project.root), { sinceMs }),
          lessons: lessons(own),
          pluginLessons: plugin === own ? null : lessons(plugin),
          pluginRepository: isPluginRepository(project),
          // The project's own agent IDs: a packaged one it defines is its agent, whose lesson is its own (agentOwner).
          definedAgents: definedAgents(project.root),
          config,
        });
        const notes = coverageLines(cover, { hookDenies: true, sendBacks: true });
        const options = { file, since, skipped, notes, runsWithoutUsage: cover.runs_without_usage };
        console.log(values.json ? JSON.stringify({ file, rotated, since, skipped, coverage: cover, ...health }) : formatHealth(health, options));
        return 0;
      }
      if (view === 'dispatches') {
        // The log says what was dispatched; the ledger, git, and the forge say what each dispatch left in the
        // repository. Every read answers null when it fails, and the view names what it could not read.
        const { summarizeDispatches } = await import('./report-dispatches.mjs');
        const { formatDispatches } = await import('./report-dispatches-text.mjs');
        const { branchReader, changesReader, ledgerReader, worktreeReader } = await import('./report-dispatch-reads.mjs');
        let state = null;
        try {
          state = stateDir(project, { config });
        } catch {
          // The ledger reader answers null without it, and the view says a ledger could not be read.
        }
        const read = {
          ledger: ledgerReader(project, state),
          worktrees: worktreeReader(project, state),
          branch: branchReader(project),
          changes: changesReader(forgeFor(project.root)),
        };
        const summary = summarizeDispatches(rows, { sinceMs, session: values.session ?? null, read });
        const notes = coverageLines(cover, { docReads: false });
        console.log(values.json ? JSON.stringify({ file, rotated, since, skipped, coverage: cover, ...summary }) : formatDispatches(summary, { file, since, notes }));
        return 0;
      }
      if (view === 'sessions') {
        const sessions = summarizeSessions(rows, { sinceMs });
        const notes = coverageLines(cover, { docReads: false });
        console.log(values.json ? JSON.stringify({ file, rotated, since, skipped, coverage: cover, ...sessions }) : formatSessions(sessions, { file, since, skipped, notes }));
        return 0;
      }
      if (view === 'docs') {
        const { indexed, always } = knowledgeOf(project, config);
        const docs = summarizeDocs(rows, { sinceMs, indexed });
        const notes = coverageLines(cover);
        const options = { file, since, skipped, notes, always, runsWithoutUsage: cover.runs_without_usage };
        console.log(values.json ? JSON.stringify({ file, rotated, since, skipped, coverage: cover, always, ...docs }) : formatDocs(docs, options));
        return 0;
      }
      const summary = summarize(rows, { sinceMs });
      const text = () => formatReport(summary, { file, since, skipped, notes: coverageLines(cover, { hookDenies: true, sendBacks: true }) });
      if (values.prs !== undefined) {
        // The alias the reviews view grew from: the default view, then the reviews of the last N merged pull requests.
        const { formatReviews, reviewRounds } = await import('./report-reviews.mjs');
        summary.reviews = reviewRounds(prs, config.github.reviewer, forgeFor(project.root));
        if (!values.json) console.log(`${text()}\n${formatReviews(summary.reviews)}`);
      } else if (!values.json) {
        console.log(text());
      }
      if (values.json) console.log(JSON.stringify({ file, rotated, since, skipped, coverage: cover, ...summary }));
      return 0;
    },
  },
};
