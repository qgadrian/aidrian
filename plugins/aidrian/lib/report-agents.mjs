// The default view of `aidrian report`: per agent type, its dispatches, runs, cost, delivery, and doc reads from the
// dispatch log, then the blocks by the plugin's own rules. docs/dispatch-log.md describes the view.

import { BUDGET_CAUSES } from './deadline.mjs';
import { docsRead, loggedNote, money, rankCauses, SEND_BACK_CAUSES, sendBackCauses, sendBackStates, stopTokens, usageMissing } from './dispatch-log.mjs';
import { endedSessions, latestRows as latest } from './jsonl.mjs';
import { REPEATED_DENIALS } from './lesson-signals.mjs';
import { rowCostUsd } from './model-prices.mjs';

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const sum = (rows, valueOf) => rows.reduce((total, row) => total + (valueOf(row) ?? 0), 0);

// Aggregates rows newer than `sinceMs`. A stop row repeats when its agent was sent back; the last one counts. A run is
// one subagent that stopped. The share sent back leaves out the runs whose send-back is unknown (sendBackStates), which
// `runs_without_send_back` counts; `sent_back_causes` counts the runs sent back per cause, over every stop row of each
// run (sendBackCauses), so a run sent back for two causes counts under each. The averages of docs read leave out the runs
// logged with doc reads off; those of bytes read, also the runs whose docs were logged before sizes; tool calls per
// request, the runs logged before tool counts, which `runs_without_tool_counts` counts. Costs are at today's prices
// (model-prices.mjs rowCostUsd), with `cost_logged_usd` the cost the rows logged; `kept_logged` counts the rows that
// could not be priced again, which keep their logged cost, and their dollars. The rates and dollars are rounded for the
// view; `redispatched` and `sent_back` count exactly.
export function summarize(rows, { sinceMs = 0 } = {}) {
  const fresh = rows.filter((row) => Date.parse(row.ts) >= sinceMs && ['dispatch', 'stop', 'session'].includes(row.event));
  const dispatches = fresh.filter((row) => row.event === 'dispatch');
  const stops = latest(fresh, 'stop', 'agent_id');
  const sessions = endedSessions(fresh);
  const dispatched = new Set(dispatches.map((row) => row.agent_id).filter(Boolean));
  const allStops = fresh.filter((row) => row.event === 'stop');
  const sentBack = sendBackStates(allStops);
  const causes = sendBackCauses(allStops);
  const costs = new Map([...stops, ...sessions].filter((row) => !usageMissing(row)).map((row) => [row, rowCostUsd(row)]));
  const kept = [...costs.values()].filter((cost) => !cost.exact);
  const types = [...new Set([...dispatches, ...stops].map((row) => row.agent_type))].sort();
  const agents = types.map((type) => {
    const sent = dispatches.filter((row) => row.agent_type === type);
    const done = stops.filter((row) => row.agent_type === type);
    const measured = done.filter((row) => costs.has(row));
    const unknownCost = done.length > 0 && measured.length === 0;
    const tokens = done.map(stopTokens).filter(Number.isFinite);
    const tasks = new Set(sent.map((row) => `${row.session_id} ${row.description}`));
    const docs = new Map();
    for (const { path: doc } of measured.flatMap(docsRead)) docs.set(doc, (docs.get(doc) ?? 0) + 1);
    const withDocs = measured.filter((row) => Array.isArray(row.docs_read));
    const sized = withDocs.filter((row) => docsRead(row).every((doc) => Number.isFinite(doc.bytes)));
    const counted = measured.filter((row) => Number.isFinite(row.tool_calls) && Number.isFinite(row.tool_requests));
    const cost = sum(measured, (row) => costs.get(row).usd);
    const toolRequests = sum(counted, (row) => row.tool_requests);
    const toolCalls = sum(counted, (row) => row.tool_calls);
    const known = done.filter((row) => sentBack.get(row.agent_id ?? row) !== null);
    const failed = known.filter((row) => sentBack.get(row.agent_id ?? row));
    return {
      agent_type: type,
      dispatches: sent.length,
      redispatched: sent.length - tasks.size,
      redispatch_rate: sent.length ? round(1 - tasks.size / sent.length) : null,
      median_duration_ms: median(sent.map((row) => row.duration_ms)),
      median_tokens: median(tokens),
      runs_without_tokens: done.length - tokens.length,
      cost_usd: unknownCost ? null : round(cost),
      cost_logged_usd: unknownCost ? null : round(sum(measured, (row) => costs.get(row).logged)),
      delivered: Object.fromEntries(['file', 'chat', 'missing', 'pending'].map((kind) => [kind, done.filter((row) => row.delivered === kind).length])),
      top_docs: [...docs].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5),
      runs: done.length,
      runs_without_usage: done.length - measured.length,
      cost_per_run_usd: measured.length ? round(cost / measured.length) : null,
      sent_back: failed.length,
      sent_back_rate: known.length ? round(failed.length / known.length) : null,
      sent_back_causes: rankCauses(failed.map((row) => causes.get(row.agent_id ?? row))),
      runs_without_send_back: done.length - known.length,
      avg_docs_read: withDocs.length ? round(sum(withDocs, (row) => row.docs_read.length) / withDocs.length, 1) : null,
      avg_doc_bytes: sized.length ? Math.round(sum(sized, (row) => sum(docsRead(row), (doc) => doc.bytes)) / sized.length) : null,
      requests: sum(counted, (row) => row.requests),
      tool_requests: toolRequests,
      tool_calls: toolCalls,
      tool_calls_per_request: toolRequests ? round(toolCalls / toolRequests) : null,
      runs_without_tool_counts: measured.length - counted.length,
    };
  });
  return {
    agents,
    sessions: {
      count: sessions.length, cost_usd: round(sum(sessions, (row) => costs.get(row).usd)), cost_logged_usd: round(sum(sessions, (row) => costs.get(row).logged)),
    },
    kept_logged: { rows: kept.length, cost_usd: round(sum(kept, (cost) => cost.usd)) },
    unjoined_stops: stops.filter((row) => row.agent_id && !dispatched.has(row.agent_id)).length,
    runs_without_tool_counts: sum(agents, (agent) => agent.runs_without_tool_counts),
    hook_denies: summarizeDenies(rows, { sinceMs }),
  };
}

// The `hook_deny` rows since `sinceMs`: { count, sessions, by_rule }, the rules with the most blocks first. Per rule:
// `count`, `agents` and `reasons` as [name, count] pairs, most first, at most three reasons, and `repeated_runs`, the agent
// runs it blocked REPEATED_DENIALS times or more for the same reason, which is when a block becomes an automatic lesson
// (lesson-signals.mjs noteDenial), leaving out a time budget's refusal (deadline.mjs BUDGET_CAUSES), which files none
// and still counts in `count` and `reasons`. A run is the row's session and `agent_id`, or the main thread for none; a row written
// before `agent_id` counts as its session's main thread.
export function summarizeDenies(rows, { sinceMs = 0 } = {}) {
  const denies = rows.filter((row) => row.event === 'hook_deny' && Date.parse(row.ts) >= sinceMs);
  const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const ranked = (map) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const rules = new Map();
  for (const row of denies) {
    const rule = typeof row.rule === 'string' ? row.rule : 'unknown';
    const entry = rules.get(rule) ?? { agents: new Map(), runs: new Map(), reasons: new Map() };
    add(entry.agents, row.agent_type ?? 'main');
    // An accepted residual, which affects only the report's wording: a run is grouped by the row's display reason, cut to
    // 120 characters (dispatch-rows.mjs REASON_CHARS), while the lesson counts the full cause, so causes that share that
    // prefix can read here as an automatic lesson that never fired; and a legacy row with no agent_id counts with the main thread.
    if (row.session_id && !BUDGET_CAUSES.has(row.reason)) add(entry.runs, JSON.stringify([row.session_id, row.agent_id ?? 'main', row.reason ?? '']));
    if (row.reason) add(entry.reasons, row.reason);
    rules.set(rule, entry);
  }
  const byRule = [...rules].map(([rule, entry]) => ({
    rule,
    count: sum([...entry.agents.values()], (count) => count),
    agents: ranked(entry.agents),
    // An accepted residual: `repeated_runs` counts run-and-cause pairs, so one run blocked repeatedly for two causes
    // counts twice.
    repeated_runs: [...entry.runs.values()].filter((count) => count >= REPEATED_DENIALS).length,
    reasons: ranked(entry.reasons).slice(0, 3),
  }));
  return {
    count: denies.length,
    sessions: new Set(denies.map((row) => row.session_id).filter(Boolean)).size,
    by_rule: byRule.sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)),
  };
}


export function formatReport(summary, { file, since, skipped, notes = [] }) {
  const lines = [`Dispatch log ${file}, since ${since}${skipped ? ` (${skipped} unreadable rows skipped)` : ''}; costs at today's list prices`, ...notes];
  const denies = summary.hook_denies ?? { count: 0, sessions: 0, by_rule: [] };
  if (!summary.agents.length && !summary.sessions.count && !denies.count) return [...lines, 'No rows yet.'].join('\n');
  if (summary.runs_without_tool_counts) {
    lines.push(`Partial: ${summary.runs_without_tool_counts} agent runs were logged before tool counts; tool calls per request leave them out.`);
  }
  if (summary.kept_logged?.rows) {
    lines.push(`Partial: ${summary.kept_logged.rows} agent and session rows were logged without the tokens to price them again, ` +
      `and keep their logged cost, ${money(summary.kept_logged.cost_usd)}.`);
  }
  const seconds = (msValue) => (msValue === null ? '-' : `${Math.round(msValue / 1000)}s`);
  const tokenCount = value => value < 1000 ? String(value) : `${Math.round(value / 1000)}k`;
  const percent = (rate) => (rate === null ? '-' : `${Math.round(rate * 100)}%`);
  for (const agent of summary.agents) {
    const { file: written, chat, missing, pending = 0 } = agent.delivered;
    const unknown = agent.runs > 0 && agent.runs_without_usage === agent.runs;
    const partial = agent.runs_without_usage ? ` (partial; ${agent.runs_without_usage} runs without usage)` : '';
    const cost = unknown ? 'cost unknown' : `${money(agent.cost_usd)}${loggedNote(agent.cost_usd, agent.cost_logged_usd)}${partial}`;
    const tokenFallback = agent.runs ? 'unknown' : '-';
    const tokens = agent.median_tokens === null ? tokenFallback : tokenCount(agent.median_tokens);
    lines.push(
      `${agent.agent_type}: ${agent.dispatches} dispatches, ${percent(agent.redispatch_rate)} re-dispatched, ` +
        `median ${seconds(agent.median_duration_ms)} and ${tokens} tokens, ${cost}, ` +
        `delivered ${written} file / ${chat} chat / ${missing} missing${pending ? ` / ${pending} pending` : ''}`,
    );
    if (agent.runs) {
      const missingTokens = agent.runs_without_tokens;
      if (missingTokens) lines.push(`  ${missingTokens} run${missingTokens === 1 ? '' : 's'} without token counts`);
      const causes = (agent.sent_back_causes ?? []).map(([cause, runs]) => `${runs} ${SEND_BACK_CAUSES[cause].words}`).join(', ');
      lines.push(
        `  ${agent.runs} runs, ${unknown ? 'unknown' : money(agent.cost_per_run_usd)} a run, ` +
          `${agent.tool_calls_per_request === null ? '-' : agent.tool_calls_per_request.toFixed(2)} tool calls per request that made one; ` +
          `${percent(agent.sent_back_rate)} sent back${causes ? `: ${causes}` : ''}`,
      );
    }
    if (agent.avg_docs_read !== null) {
      const bytes = agent.avg_doc_bytes === null ? '' : ` and ${(agent.avg_doc_bytes / 1024).toFixed(1)} KB`;
      const top = agent.top_docs.map(([doc, count]) => `${doc} (${count})`).join(', ');
      lines.push(`  docs read: ${agent.avg_docs_read.toFixed(1)} docs${bytes} a run${top ? `; ${top}` : ''}`);
    }
  }
  const { sessions } = summary;
  lines.push(`Sessions: ${sessions.count}, ${money(sessions.cost_usd)} estimated${loggedNote(sessions.cost_usd, sessions.cost_logged_usd)}, ` +
    'main conversation and subagents together');
  if (summary.unjoined_stops) lines.push(`${summary.unjoined_stops} stop rows have no dispatch row (a background dispatch, or a host change)`);
  lines.push(...formatDenies(denies));
  return lines.join('\n');
}

// The hook-deny lines of the default view: per rule, its blocks, the agents it blocked, and what it matched most often.
function formatDenies(denies) {
  if (!denies.count) return ['Hook denies: none'];
  const sessions = `${denies.sessions} session${denies.sessions === 1 ? '' : 's'}`;
  return [`Hook denies: ${denies.count} in ${sessions}`, ...denies.by_rule.flatMap((rule) => {
    const repeated = rule.repeated_runs
      ? `; ${rule.repeated_runs} agent run${rule.repeated_runs === 1 ? '' : 's'} blocked ${REPEATED_DENIALS} times or more for the same reason, an automatic lesson`
      : '';
    const line = `  ${rule.rule}: ${rule.count}, by ${rule.agents.map(([agent, count]) => `${agent} ${count}`).join(', ')}${repeated}`;
    return rule.reasons.length ? [line, `    most often: ${rule.reasons[0][0]}`] : [line];
  })];
}
