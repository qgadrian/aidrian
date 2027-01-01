import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS, pluginRepository } from '../plugins/aidrian/lib/config.mjs';
import { coverage } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { parseSince } from '../plugins/aidrian/lib/report.mjs';
import { fold } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { staleTables } from '../plugins/aidrian/lib/model-prices.mjs';
import { FIXES, formatHealth, summarizeHealth } from '../plugins/aidrian/lib/report-health.mjs';
import { reviewRounds } from '../plugins/aidrian/lib/report-reviews.mjs';
import { summarize } from '../plugins/aidrian/lib/report-agents.mjs';
import { summarizeSessions } from '../plugins/aidrian/lib/report-sessions.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian');
const SKILL = path.join(ROOT, 'plugins/aidrian/skills/harness-health/SKILL.md');
const NOW = Date.parse('2026-10-29T12:00:00Z');
const SINCE = parseSince('30d', NOW);

test('sessions and health disclose usage excluded for unsupported writes', () => {
  const model = 'openai/gpt-6.3-astra';
  const rows = [{ event: 'session', ts: at(1), session_id: 'p', models: [model], tokens_by_model: { [model]: { cache_write: 1 } } }];
  assert.deepEqual(summarizeSessions(rows).unknown_models, [model]);
  const health = summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  assert.deepEqual(health.signals.prices.unpriced, [model]);
  assert.deepEqual(health.signals.prices.partial, [model]);
});
const at = (hoursAgo) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

// config.json's defaults, with `health` over telemetry.health.
const configWith = (health = {}) => ({ ...DEFAULTS, telemetry: { ...DEFAULTS.telemetry, health: { ...DEFAULTS.telemetry.health, ...health } } });

// One subagent run: its dispatch row and its stop row, and a first stop row marked `missing` and `sent_back` when the
// delivery check sent it back, for `cause`. `legacy` writes the stop rows as they were before they recorded `sent_back`,
// and `cause: null` as they were before they recorded `sent_back_for`.
let runs = 0;
function run(agentType, session, description, { sentBack = false, legacy = false, docs = [], cause = 'missing_file' } = {}) {
  const id = `agent-${(runs += 1)}`;
  const stop = { event: 'stop', ts: at(48), session_id: session, agent_id: id, agent_type: agentType, docs_read: docs, cost_usd: 0.1 };
  const causes = (sent) => (cause === null ? {} : { sent_back_for: sent ? [cause] : [] });
  const mark = (row, sent) => (legacy ? row : { ...row, sent_back: sent, ...causes(sent) });
  return [
    { event: 'dispatch', ts: at(48), session_id: session, agent_id: id, agent_type: agentType, description },
    ...(sentBack ? [mark({ ...stop, delivered: 'missing' }, true)] : []),
    mark({ ...stop, delivered: 'file' }, false),
  ];
}
const A = { path: 'docs/a.md', bytes: 30000 };
const B = { path: 'docs/b.md', bytes: 2000 };
// aidrian:explorer: 10 dispatches of 6 distinct tasks (40% re-dispatched), 2 of 10 runs sent back (20%), each reading a and b.
// Explore: 3 runs, under the minimum sample. code-reviewer: 6 distinct tasks, none sent back.
const EXPLORER = [['t1', 's1'], ['t1', 's1'], ['t2', 's2'], ['t2', 's2'], ['t3', 's3'], ['t3', 's3'], ['t3', 's3'], ['t4', 's4'], ['t5', 's5'], ['t6', 's5']];
const RUN_ROWS = [
  ...EXPLORER.flatMap(([task, session], i) => run('aidrian:explorer', session, task, { sentBack: i < 2, docs: [A, B] })),
  ...['e1', 'e2', 'e3'].flatMap((task) => run('Explore', 's6', task, { docs: [B] })),
  ...['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].flatMap((task) => run('code-reviewer', 's7', task)),
];
// A session row that logged `usd` for Opus 5.5 input tokens that cost the same at today's $4 a million.
const priced = (usd) => ({
  models: ['claude-opus-5-5'], tokens_by_model: { 'claude-opus-5-5': { input: Math.round(usd * 250_000), output: 0, cache_read: 0, cache_write: 0 } }, cost_usd: usd,
});
// Twelve sessions in the order they ended: the older six at $1, the newer six at $2, but the last at $3. s1 ended twice.
const SESSION_ROWS = [
  { event: 'session', ts: at(300), session_id: 's1', ...priced(50), docs_read: [] },
  ...Array.from({ length: 12 }, (_, i) => ({
    event: 'session', ts: at(240 - i * 10), session_id: `s${i + 1}`, ...priced(i < 6 ? 1 : i === 11 ? 3 : 2),
    main: { cost_usd: 0.5 }, subagents: { cost_usd: 0.5 }, docs_read: [],
  })),
];
const DENY_ROWS = [
  ...Array.from({ length: 6 }, (_, i) => ({ event: 'hook_deny', ts: at(30), session_id: i < 4 ? 's1' : 's2', rule: 'git-amend', agent_type: 'main', reason: 'this rewrites the branch tip.' })),
  { event: 'hook_deny', ts: at(30), session_id: 's3', rule: 'process-kill', agent_type: 'Explore', reason: 'this kills by name.' },
];
const OLD_ROWS = [{ event: 'hook_deny', ts: at(24 * 40), session_id: 'old', rule: 'pr-body', agent_type: 'main' }];
const ROWS = [...OLD_ROWS, ...RUN_ROWS, ...SESSION_ROWS, ...DENY_ROWS];

// a is tagged and over taggedDocBytes; c is tagged and nobody reads it; d is untagged and nobody reads it, which is fine.
const KNOWLEDGE = {
  indexed: [A, B, { path: 'docs/c.md', bytes: 5000 }, { path: 'docs/d.md', bytes: 9000 }],
  always: { bytes: 20000, budget: 16384, buckets: { engineering: 20000 } },
  tags: { 'docs/a.md': ['testing'], 'docs/b.md': ['code_style'], 'docs/c.md': ['review'], 'docs/d.md': [] },
};
const EMPTY_KNOWLEDGE = { indexed: [], always: { bytes: 0, budget: 16384, buckets: {} }, tags: {} };

test('missing usage cannot supply a health sample of zero doc reads', () => {
  const rows = [{ event: 'stop', ts: at(1), agent_id: 'a', agent_type: 'reader', usage_missing: true, docs_read: [] }];
  const knowledge = { ...EMPTY_KNOWLEDGE, indexed: [{ path: 'doc', bytes: 1 }], tags: { doc: ['docs'] } };
  const { signals } = summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge, reviews: null, config: configWith() });
  assert.deepEqual([signals.docs.status, signals.docs.sample.n, signals.docs.never_read_tagged], ['not_enough_data', 0, []]);
  const render = (sample) => {
    const health = summarizeHealth({ rows: sample, sinceMs: SINCE, now: NOW, knowledge, reviews: null, config: configWith() });
    const runsWithoutUsage = coverage(sample, DEFAULTS, { sinceMs: SINCE }).runs_without_usage;
    return formatHealth(health, { file: 'log', since: '30d', runsWithoutUsage }).split('\n').find((line) => line.includes('Doc reads:'));
  };
  const zero = { event: 'stop', ts: at(1), agent_id: 'b', agent_type: 'reader', docs_read: [] };
  assert.match(render(rows), /not enough data .*; doc reads unknown$/);
  assert.match(render([...rows, zero]), /1 indexed docs never read in measured rows, 1 of them tagged$/);
  assert.match(render([zero]), /1 indexed docs never read, 1 of them tagged$/);
});
// Six reviewed pull requests at 3.5 rounds each on average; 2 late findings checked, under the minimum sample.
const REVIEWS = {
  reviewer: 'chatgpt-codex-connector[bot]', merged: 8, reviewed: 6, clean_first_pass: 1, avg_rounds: 3.5, five_or_more: 2,
  rounds: [5, 5, 4, 4, 3, 0].map((count, i) => ({ number: i + 1, rounds: count })),
  findings: 20, findings_rounds: 18, by_round: {}, late_findings: 9, late_checked: 2, late_on_seen_line: 2, late_unchecked: {}, capped: 0, unread: 0,
  truncated: false,
};
// A P1 open 20 days, a P2, and a fix resolved 8 days ago that was seen again 2 days ago, which reopens it.
const LESSONS = fold([
  { event: 'add', id: 'aaaa0001', at: at(24 * 20), tier: 'P1', note: 'A push lost a commit' },
  { event: 'add', id: 'aaaa0002', at: at(24 * 3), tier: 'P2', note: 'Explore reads the same doc twice' },
  { event: 'add', id: 'aaaa0003', at: at(24 * 10), tier: 'P2', note: 'Amend blocked three times' },
  { event: 'resolve', id: 'aaaa0003', at: at(24 * 8), outcome: 'mechanism', link: 'abc1234' },
  { event: 'seen', id: 'aaaa0003', at: at(24 * 2), note: 'blocked again' },
]).lessons;

const mixed = (health) =>
  summarizeHealth({ rows: ROWS, sinceMs: SINCE, now: NOW, knowledge: KNOWLEDGE, reviews: REVIEWS, lessons: LESSONS, config: configWith(health) });

test('summarizeHealth ranks the problems worst first, each with its value, threshold, sample, fix, and lesson labels', () => {
  const { problems, thresholds } = mixed();
  assert.deepEqual(thresholds, { health: DEFAULTS.telemetry.health, budgets: DEFAULTS.knowledge.budgets, lessons: { maxOpen: 20, maxAgeDays: 14 } });
  assert.deepEqual(problems.map((item) => [item.kind, item.subject, item.value, item.threshold, item.sample.n, item.fix]), [
    ['p1-lesson', null, 1, 0, 3, 'lesson-triage'],
    ['always-budget', null, 20000, 16384, 4, 'split-doc'],
    ['tagged-doc', 'docs/a.md', 30000, 24576, 4, 'split-doc'],
    ['redispatch', 'aidrian:explorer', 40, 20, 10, 'agent-prompt'],
    ['sent-back', 'aidrian:explorer', 20, 10, 10, 'agent-prompt'],
    ['review-rounds', null, 3.5, 3, 6, 'round-cap'],
    ['deny-hot-spot', 'git-amend', 6, 5, 12, 'deny-rule'],
    ['fix-recurred', null, 1, 0, 1, 'lesson-triage'],
    ['cost-rise', null, 117, 50, 12, 'cost'],
    ['top-doc', 'docs/a.md', 92, 50, 31, 'split-doc'],
    ['never-read', null, 1, 0, 31, 'split-doc'],
    ['lesson-backlog', null, 20, 14, 3, 'lesson-triage'],
  ]);
  const byKind = Object.fromEntries(problems.map((item) => [item.kind, item]));
  assert.deepEqual(byKind.redispatch.lesson, { tier: 'P2', kind: 'improvement', target: 'plugin', key: 'health:redispatch:aidrian:explorer' });
  // The problems the plugin already records as automatic lessons take those lessons' keys and labels.
  assert.deepEqual(byKind['sent-back'].lesson, { tier: 'P2', kind: 'bug', target: 'plugin', key: 'sent-back:missing_file:aidrian:explorer' });
  assert.deepEqual(byKind['deny-hot-spot'].lesson, { tier: 'P2', kind: 'gap', target: 'plugin', key: 'hook-deny:git-amend' });
  assert.deepEqual(byKind['review-rounds'].lesson, { tier: 'P2', kind: null, target: 'project', key: 'review-rounds' });
  assert.equal(byKind['p1-lesson'].lesson, null, 'a lesson problem is a lesson already');
  assert.deepEqual([byKind.redispatch.resolved, byKind.redispatch.since_resolution], [null, null], 'no resolved lesson holds its key');
  assert.equal(byKind['never-read'].summary, '1 tagged doc never read in 31 rows with doc reads: docs/c.md.');
  assert.equal(byKind['cost-rise'].summary,
    'The newer 6 sessions cost $2.17 a session against $1.00 for the older 6, up 117%, over 50%; the most costly was s12 at $3.00.');
});

test('summarizeHealth: each signal carries its sample, and a part under minSample is not enough data, never a problem', () => {
  const { signals } = mixed();
  assert.deepEqual(Object.fromEntries(Object.entries(signals).map(([name, signal]) => [name, signal.status])), {
    budget: 'problem', docs: 'problem', agents: 'problem', reviews: 'problem', drafts: 'not_enough_data', denies: 'problem', decisions: 'not_enough_data', cost: 'problem',
    prices: 'ok', lessons: 'problem',
  });
  assert.deepEqual(signals.agents.agents.map((agent) => [agent.agent_type, agent.redispatch, agent.sent_back]), [
    ['Explore', { n: 3, percent: 0, status: 'not_enough_data' }, { n: 3, percent: 0, status: 'not_enough_data', unknown: 0, leading: null }],
    ['aidrian:explorer', { n: 10, percent: 40, status: 'problem' }, { n: 10, percent: 20, status: 'problem', unknown: 0, leading: { cause: 'missing_file', runs: 2 } }],
    ['code-reviewer', { n: 6, percent: 0, status: 'ok' }, { n: 6, percent: 0, status: 'ok', unknown: 0, leading: null }],
  ]);
  assert.deepEqual(signals.reviews.late, { n: 2, on_seen_line: 2, percent: 100, status: 'not_enough_data' }, '100% of 2 is not judged');
  assert.deepEqual(signals.denies.rules.map((rule) => [rule.rule, rule.count]), [['git-amend', 6], ['process-kill', 1]], 'pr-body is older than the window');
  assert.deepEqual(signals.docs.top.map((doc) => [doc.path, doc.percent]), [['docs/a.md', 92], ['docs/b.md', 8]]);
  assert.deepEqual([signals.docs.never_read, signals.docs.never_read_tagged], [2, ['docs/c.md']]);
  assert.deepEqual([signals.cost.older, signals.cost.newer, signals.cost.change_percent], [{ n: 6, avg_usd: 1 }, { n: 6, avg_usd: 13 / 6 }, 117]);
  assert.deepEqual([signals.lessons.p1, signals.lessons.oldest_days, signals.lessons.recurred], [1, 20, ['aaaa0003']]);
});

test('summarizeHealth: every signal says not enough data, or unavailable, with no rows, no index, no gh, and no lessons', () => {
  const health = summarizeHealth({ rows: [], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: { reviewer: 'bot', error: 'gh: not found' }, config: configWith() });
  assert.deepEqual(health.problems, []);
  assert.deepEqual(Object.fromEntries(Object.entries(health.signals).map(([name, signal]) => [name, signal.status])), {
    budget: 'not_enough_data', docs: 'not_enough_data', agents: 'not_enough_data', reviews: 'unavailable', drafts: 'not_enough_data',
    denies: 'not_enough_data', decisions: 'not_enough_data', cost: 'not_enough_data', prices: 'ok', lessons: 'ok',
  });
  assert.equal(health.signals.reviews.error, 'gh: not found');
  assert.match(formatHealth(health, { file: 'log', since: '30d' }), /Reviews: unavailable; gh could not read the pull requests/);
  const noBot = summarizeHealth({ rows: [], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: reviewRounds(20, null), config: configWith() });
  assert.match(formatHealth(noBot, { file: 'log', since: '30d' }), /Reviews: unavailable; no review bot is set \(github\.reviewer is null\)/);
});

test('summarizeHealth: a sample under minSample in each windowed signal hides a problem the same rows show at a lower minimum', () => {
  // The same rows at minSample 13: every windowed signal has fewer samples than that, so none judges.
  const strict = mixed({ minSample: 13 });
  // The doc reads have 31 rows: still judged.
  assert.deepEqual(strict.problems.map((item) => item.kind),
    ['p1-lesson', 'always-budget', 'tagged-doc', 'fix-recurred', 'top-doc', 'never-read', 'lesson-backlog']);
  for (const name of ['agents', 'reviews', 'denies', 'cost']) assert.equal(strict.signals[name].status, 'not_enough_data', name);
  // At minSample 2 the two late findings are judged: both on a seen line, 100%, over 50%.
  assert.ok(mixed({ minSample: 2 }).problems.some((item) => item.kind === 'late-findings' && item.value === 100 && item.sample.n === 2));
  // Docs under the minimum: no top-doc and no never-read problem.
  const docs = summarizeHealth({ rows: SESSION_ROWS.slice(0, 3), sinceMs: SINCE, now: NOW, knowledge: KNOWLEDGE, reviews: REVIEWS, config: configWith() });
  assert.deepEqual([docs.signals.docs.status, docs.signals.docs.sample.n], ['not_enough_data', 2]);
});

test('summarizeHealth: a run that named a missing file before stop rows recorded sent_back is unknown, out of the sample and the rate', () => {
  // planner: 3 runs none sent back, and 2 written before `sent_back` that named a missing file. Counting `delivered: missing`
  // would make it 2 of 5 runs, 40%.
  const rows = [
    ...['p1', 'p2', 'p3'].flatMap((task) => run('planner', 's8', task)),
    ...['p4', 'p5'].flatMap((task) => run('planner', 's8', task, { sentBack: true, legacy: true })),
  ];
  const health = (more = []) =>
    summarizeHealth({ rows: [...rows, ...more], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: { error: 'gh: not found' }, config: configWith() });
  const few = health();
  assert.deepEqual(few.signals.agents.agents.map((agent) => [agent.agent_type, agent.sent_back]), [
    ['planner', { n: 3, percent: 0, status: 'not_enough_data', unknown: 2, leading: null }],
  ], '3 known runs are under minSample 5');
  assert.deepEqual(few.problems, []);
  assert.match(formatHealth(few, { file: 'f', since: '30d', skipped: 0 }), /\n {4}planner: .*, sent back not enough data \(n=3, needs 5, 2 unknown\)\n/);
  // Two more runs with sent_back reach the minimum: 1 of 5 known runs sent back, 20%, over 10%.
  const enough = health([...run('planner', 's8', 'p6', { sentBack: true }), ...run('planner', 's8', 'p7')]);
  assert.deepEqual(enough.signals.agents.agents[0].sent_back, { n: 5, percent: 20, status: 'problem', unknown: 2, leading: { cause: 'missing_file', runs: 1 } });
  const [problem] = enough.problems.filter((item) => item.kind === 'sent-back');
  assert.deepEqual([problem.value, problem.sample], [20, { n: 5, of: 'runs with a known send-back' }]);
  assert.equal(problem.summary, 'planner: the stop hook sent back 1 of 5 runs (20%); the leading cause, in 1 run (20%), over 10%: missing file, from the delivery check.');
  assert.match(formatHealth(enough, { file: 'f', since: '30d', skipped: 0 }), /\n {4}planner: .*, 20% sent back \(n=5, 2 unknown; most often missing file\)\n/);
});

test('summarizeHealth names the leading cause of the send-backs, and gives the sent-back problem the lesson of its leading cause', () => {
  // aidrian:harness-mechanic: 5 runs, 3 sent back for a background task, 1 for a handoff marker, and 1 before rows named causes.
  const rows = [
    ...['f1', 'f2', 'f3'].flatMap((task) => run('aidrian:harness-mechanic', 's9', task, { sentBack: true, cause: 'background' })),
    ...run('aidrian:harness-mechanic', 's9', 'f4', { sentBack: true, cause: 'marker' }),
    ...run('aidrian:harness-mechanic', 's9', 'f5', { sentBack: true, cause: null }),
  ];
  const health = (list) => summarizeHealth({ rows: list, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  const [background] = health(rows).problems.filter((item) => item.kind === 'sent-back');
  assert.equal(background.summary, 'aidrian:harness-mechanic: the stop hook sent back 5 of 5 runs (100%); the leading cause, in 3 runs (60%), over 10%: background task, from the background check.');
  assert.doesNotMatch(background.summary, /delivery check/u);
  assert.match(formatHealth(health(rows), { file: 'f', since: '30d' }), /\n {4}aidrian:harness-mechanic: .*, 100% sent back \(n=5; most often background task\)\n/);
  const marker = [...rows.slice(6), ...['f6', 'f7'].flatMap((task) => run('aidrian:harness-mechanic', 's9', task, { sentBack: true, cause: 'marker' }))];
  const [byMarker] = health(marker).problems.filter((item) => item.kind === 'sent-back');
  assert.match(byMarker.summary, /the leading cause, in 3 runs \(60%\), over 10%: handoff marker, from the marker check\.$/u);
  const legacy = ['f8', 'f9'].flatMap((task) => run('code-reviewer', 's9', task, { sentBack: true, cause: null }));
  const [unrecorded] = health([...legacy, ...['g1', 'g2', 'g3'].flatMap((task) => run('code-reviewer', 's9', task))]).problems;
  assert.equal(unrecorded.summary, 'code-reviewer: the stop hook sent back 2 of 5 runs (40%); the leading cause, in 2 runs (40%), over 10%: cause not recorded.');
  // Each cause leading, for a plugin agent and a project agent: the problem carries that cause and that cause's lesson.
  // Background stays the stop hook's own background lesson, in the plugin's inbox whoever the agent.
  const expected = (cause, agent) => {
    const owner = agent.startsWith('aidrian:') ? 'plugin' : 'project';
    return {
      background: { tier: 'P2', kind: 'gap', target: 'plugin', key: `idle-with-children:${agent}` },
      missing_file: { tier: 'P2', kind: 'bug', target: owner, key: `sent-back:missing_file:${agent}` },
      handoff: { tier: 'P2', kind: 'bug', target: owner, key: `sent-back:handoff:${agent}` },
      marker: { tier: 'P2', kind: 'bug', target: owner, key: `sent-back:marker:${agent}` },
      evidence: { tier: 'P2', kind: 'bug', target: owner, key: `sent-back:evidence:${agent}` },
      unrecorded: { tier: 'P2', kind: 'bug', target: owner, key: `delivery-check:${agent}` },
    }[cause];
  };
  const causes = ['background', 'missing_file', 'handoff', 'marker', 'evidence', 'unrecorded'];
  for (const agent of ['aidrian:harness-mechanic', 'fixer']) {
    for (const cause of causes) {
      const led = ['a', 'b', 'c', 'd', 'e'].flatMap((task) => run(agent, 's9', `${cause}-${task}`, { sentBack: task !== 'e', cause: cause === 'unrecorded' ? null : cause }));
      const found = health(led).problems.filter((item) => item.kind === 'sent-back');
      assert.deepEqual(found.map((item) => [item.cause, item.lesson]), [[cause, expected(cause, agent)]], `${agent} led by ${cause}`);
    }
  }
});

// The runs of `agentType` dated `hoursAgo`, one a cause: sent back for it, `false` for a run never sent back, `null`
// for one sent back before rows named causes.
let batch = 0;
const runsAt = (agentType, hoursAgo, causes) => {
  batch += 1;
  return causes.flatMap((cause, i) => run(agentType, `b${batch}`, `b${batch}-${i}`, cause === false ? {} : { sentBack: true, cause }))
    .map((row) => ({ ...row, ts: at(hoursAgo) }));
};
// A folded inbox that holds one lesson a key, each added 20 days ago and resolved `hoursAgo`.
const resolvedInbox = (hoursAgo, ...keys) => fold(keys.flatMap((key, i) => [
  { event: 'add', id: `cccc000${i}`, at: at(24 * 20), tier: 'P2', note: `Seen as ${key}`, key },
  { event: 'resolve', id: `cccc000${i}`, at: at(hoursAgo), outcome: 'mechanism', link: 'abc1234' },
])).lessons;
// The read of a project that defines no agent of its own (lesson-signals.mjs definedAgents).
const NONE = Object.freeze({ ids: new Set(), problem: null });
const sentBackOf = (rows, lessons, { sinceMs = SINCE, pluginLessons, definedAgents = NONE } = {}) => summarizeHealth({
  rows, sinceMs, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, lessons, pluginLessons, definedAgents, config: configWith(),
}).problems.filter((item) => item.kind === 'sent-back');
const byKey = (problems) => Object.fromEntries(problems.map((item) => [item.lesson.key, item]));
const RESOLVED = 24 * 5;
const BEFORE = 24 * 10;
const AFTER = 48;

// A problem offers its cause's lesson, so its cause's share, not the agent's combined one, decides the offer and the rank.
test('summarizeHealth qualifies and ranks a sent-back problem by its own cause`s share; the signal keeps the combined share', () => {
  // 15 runs: one sent back for a marker and one for a test claim, 13.3% combined and 6.7% each, at a 10% threshold.
  const split = runsAt('planner', AFTER, ['marker', 'evidence', ...Array(13).fill(false)]);
  const health = (rows) => summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  const under = health(split);
  assert.deepEqual(under.signals.agents.agents[0].sent_back, { n: 15, percent: 13, status: 'problem', unknown: 0, leading: { cause: 'marker', runs: 1 } });
  assert.deepEqual(under.problems.filter((item) => item.kind === 'sent-back'), [], 'no cause is over 10%, so no cause`s lesson is offered');
  // 10 runs: 2 missing files and 1 marker, 30% combined: the missing-file problem is 20%, and ranks under a 25% agent's.
  const led = [...runsAt('planner', AFTER, ['missing_file', 'missing_file', 'marker', ...Array(7).fill(false)]),
    ...runsAt('Explore', AFTER, ['evidence', 'evidence', false, false, false, false, false, false])];
  const found = health(led).problems.filter((item) => item.kind === 'sent-back');
  assert.deepEqual(found.map((item) => [item.subject, item.cause, item.value]), [['Explore', 'evidence', 25], ['planner', 'missing_file', 20]]);
  assert.equal(found[1].summary, 'planner: the stop hook sent back 3 of 10 runs (30%); the leading cause, in 2 runs (20%), over 10%: missing file, from the delivery check.');
});

// Codex and OpenCode spell this plugin's agents `aidrian-<name>`: their problems take the plugin's inbox, and a lesson an
// earlier plugin filed for one in the project's inbox still holds its problem there.
test('summarizeHealth gives a plugin agent`s problems the plugin`s inbox in every host`s spelling, and finds a lesson filed in the project`s before', () => {
  const rows = (agent) => [...runsAt(agent, BEFORE, ['missing_file', 'missing_file', false, false, false]), ...runsAt(agent, AFTER, ['missing_file', false, false, false, false])];
  for (const agent of ['aidrian:code-reviewer', 'aidrian-code-reviewer']) {
    const [problem] = sentBackOf(rows(agent), []);
    assert.deepEqual([problem.lesson.target, problem.lesson.key], ['plugin', `sent-back:missing_file:${agent}`], agent);
  }
  assert.equal(sentBackOf(rows('aidrian-my-helper'), [])[0].lesson.target, 'project', 'a project agent that only starts like a plugin one');
  const legacy = resolvedInbox(RESOLVED, 'delivery-check:aidrian-code-reviewer');
  const [kept] = sentBackOf(rows('aidrian-code-reviewer'), legacy, { pluginLessons: [] });
  assert.deepEqual([kept.lesson.target, kept.lesson.key, kept.resolved?.id], ['project', 'delivery-check:aidrian-code-reviewer', 'cccc0000']);
  assert.deepEqual(kept.since_resolution, { n: 5, status: 'problem' });
  const [claude] = sentBackOf(rows('aidrian:code-reviewer'), resolvedInbox(RESOLVED, 'delivery-check:aidrian:code-reviewer'), { pluginLessons: [] });
  assert.deepEqual([claude.lesson.target, claude.resolved], ['plugin', null], 'a Claude Code plugin agent`s lesson was always the plugin`s');
});

// A project may define an agent under a packaged ID, which its host then loads in place of the plugin's: its problems'
// lessons stay in the project's inbox, as they do when the project's definitions could not be read or none were given.
test('summarizeHealth keeps the lessons of a packaged ID the project defines itself in the project`s inbox', () => {
  const rows = [...runsAt('aidrian-explorer', AFTER, ['missing_file', 'missing_file', false, false, false]),
    ...['r1', 'r1', 'r1', 'r1', 'r2', 'r2', 'r2', 'r2', 'r3', 'r4'].flatMap((task) => run('aidrian-explorer', 'rd', task))];
  const targets = (definedAgents) => summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, definedAgents, config: configWith() })
    .problems.filter((item) => ['sent-back', 'redispatch'].includes(item.kind)).map((item) => [item.kind, item.lesson.target]);
  assert.deepEqual(targets(NONE), [['redispatch', 'plugin'], ['sent-back', 'plugin']]);
  const own = [['redispatch', 'project'], ['sent-back', 'project']];
  assert.deepEqual(targets({ ids: new Set(['aidrian-explorer']), problem: null }), own, 'the project defines it');
  assert.deepEqual(targets({ ids: new Set(), problem: 'opencode.json: invalid JSON' }), own, 'a read that failed');
  assert.deepEqual(targets(undefined), own, 'no read given');
});

// Two rates that round to the same display value still rank by what they are: 7 of 23 is over 3 of 10.
test('summarizeHealth ranks problems by their unrounded rates and shows them rounded', () => {
  const window = (agent, sent, clean) => runsAt(agent, AFTER, [...Array(sent).fill('missing_file'), ...Array(clean).fill(false)]);
  const ranked = (problems) => problems.map((item) => [item.subject, item.value, Object.hasOwn(item, 'rank')]);
  assert.deepEqual(ranked(sentBackOf([...window('alpha', 3, 7), ...window('zeta', 7, 16)], [])), [['zeta', 30, false], ['alpha', 30, false]]);
  // The same two rates, judged since each agent's resolved lesson, when the window itself is too small to judge.
  const lessons = resolvedInbox(RESOLVED, 'sent-back:missing_file:alpha', 'sent-back:missing_file:zeta');
  const late = (agent) => runsAt(agent, 12, [false]);
  const since = sentBackOf([...window('alpha', 3, 6), ...late('alpha'), ...window('zeta', 7, 15), ...late('zeta')], lessons, { sinceMs: Date.parse(at(24)) });
  assert.deepEqual(ranked(since), [['zeta', 30, false], ['alpha', 30, false]]);
  // Repeated tasks: 7 of 23 dispatches over 3 of 10.
  const repeats = (agent, distinct, again) => [...Array(distinct).keys()].flatMap((i) => run(agent, `rd-${agent}`, `t${i}`))
    .concat([...Array(again).keys()].flatMap((i) => run(agent, `rd-${agent}`, `t${i}`)));
  const redispatch = summarizeHealth({ rows: [...repeats('alpha', 7, 3), ...repeats('zeta', 16, 7)], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() })
    .problems.filter((item) => item.kind === 'redispatch');
  assert.deepEqual(ranked(redispatch), [['zeta', 30, false], ['alpha', 30, false]]);
});

test('summarizeHealth judges a resolved send-back lesson by its own cause alone', () => {
  const lessons = resolvedInbox(RESOLVED, 'sent-back:missing_file:planner');
  // Before the fix, 2 of 5 runs named a missing file. After it, 3 of 5 made a test claim with no run, and none named a missing file.
  const before = runsAt('planner', BEFORE, ['missing_file', 'missing_file', false, false, false]);
  const evidence = sentBackOf([...before, ...runsAt('planner', AFTER, ['evidence', 'evidence', 'evidence', false, false])], lessons);
  const keys = byKey(evidence);
  assert.deepEqual(Object.keys(keys).sort(), ['sent-back:evidence:planner', 'sent-back:missing_file:planner']);
  assert.equal(keys['sent-back:evidence:planner'].cause, 'evidence');
  assert.equal(keys['sent-back:evidence:planner'].resolved, null, 'the evidence cause has no lesson yet');
  assert.deepEqual(keys['sent-back:missing_file:planner'].resolved, { id: 'cccc0000', at: at(RESOLVED), outcome: 'mechanism' });
  assert.deepEqual(keys['sent-back:missing_file:planner'].since_resolution, { n: 5, status: 'ok' }, 'test-claim send-backs never judge the missing-file fix');
  // Missing files again after the fix: the fix did not hold.
  const again = sentBackOf([...before, ...runsAt('planner', AFTER, ['missing_file', 'missing_file', 'evidence', false, false])], lessons);
  assert.deepEqual(byKey(again)['sent-back:missing_file:planner'].since_resolution, { n: 5, status: 'problem' });
});

test('summarizeHealth matches an old delivery-check lesson to the causes it stood for, and never to the background', () => {
  const lessons = resolvedInbox(RESOLVED, 'delivery-check:planner');
  const before = runsAt('planner', BEFORE, ['missing_file', 'missing_file', false, false, false]);
  // After the fix, 3 of 5 runs were sent back for a background task: a cause the old key never covered.
  const background = byKey(sentBackOf([...before, ...runsAt('planner', AFTER, ['background', 'background', 'background', false, false])], lessons));
  assert.deepEqual(Object.keys(background).sort(), ['delivery-check:planner', 'idle-with-children:planner']);
  assert.equal(background['idle-with-children:planner'].resolved, null, 'a background problem never finds the old delivery-check lesson');
  assert.equal(background['delivery-check:planner'].cause, 'missing_file', 'the missing-file cause joins the old lesson');
  assert.deepEqual(background['delivery-check:planner'].since_resolution, { n: 5, status: 'ok' });
  // After the fix, 3 of 5 made a test claim with no run: the old lesson covered it, so the fix did not hold. The
  // missing-file cause, over the threshold in the window too, holds the same key: one problem for it, the leading one.
  const evidence = sentBackOf([...before, ...runsAt('planner', AFTER, ['evidence', 'evidence', 'evidence', false, false])], lessons);
  assert.deepEqual(evidence.map((item) => [item.cause, item.lesson.key, item.resolved?.id, item.since_resolution]),
    [['evidence', 'delivery-check:planner', 'cccc0000', { n: 5, status: 'problem' }]]);
});

test('summarizeHealth gives a resolved send-back lesson the same verdict wherever the window starts and whichever cause leads', () => {
  const lessons = resolvedInbox(RESOLVED, 'sent-back:marker:planner');
  // Before the fix, 2 of 5 runs; after it, 1 of 2 runs four days ago, before the last window starts, so a count clamped
  // to that window would miss them.
  const before = [...runsAt('planner', BEFORE, ['marker', 'marker', false, false, false]), ...runsAt('planner', 24 * 4, ['marker', false])];
  // Two days ago, 2 of 8 runs hit the marker check again, with 1 test claim (the marker leads) or 5 (the test claim leads).
  const after = {
    marker: runsAt('planner', AFTER, ['marker', 'marker', 'evidence', false, false, false, false, false]),
    evidence: runsAt('planner', AFTER, ['marker', 'marker', 'evidence', 'evidence', 'evidence', 'evidence', 'evidence', false]),
  };
  const windows = { before: SINCE, at: Date.parse(at(RESOLVED)), after: Date.parse(at(72)) };
  const leaders = [];
  for (const [lead, rows] of Object.entries(after)) {
    for (const [name, sinceMs] of Object.entries(windows)) {
      const problems = sentBackOf([...before, ...rows], lessons, { sinceMs });
      leaders.push(problems[0].cause);
      const marker = byKey(problems)['sent-back:marker:planner'];
      assert.deepEqual([marker.resolved?.id, marker.since_resolution], ['cccc0000', { n: 10, status: 'problem' }], `${lead} leading, window ${name}`);
    }
  }
  assert.ok(leaders.includes('marker') && leaders.includes('evidence'), `both causes led a window: ${leaders}`);
});

test('summarizeHealth reports a cause other than the leading one as its own problem', () => {
  // A resolved test-claim lesson, over the threshold since its fix, while a handoff marker leads the window.
  const evidenceFix = resolvedInbox(RESOLVED, 'sent-back:evidence:planner');
  const rows = [...runsAt('planner', BEFORE, ['marker', 'marker', 'marker', 'marker', false]), ...runsAt('planner', AFTER, ['evidence', false, false, false, false])];
  const since = sentBackOf(rows, evidenceFix);
  assert.deepEqual(since.map((item) => [item.cause, item.lesson.key]), [['marker', 'sent-back:marker:planner'], ['evidence', 'sent-back:evidence:planner']]);
  const [, evidence] = since;
  assert.deepEqual([evidence.value, evidence.threshold, evidence.sample, evidence.resolved?.id, evidence.since_resolution],
    [20, 10, { n: 5, of: 'runs with a known send-back' }, 'cccc0000', { n: 5, status: 'problem' }]);
  assert.equal(evidence.summary, `planner: since its lesson was resolved on ${at(RESOLVED).slice(0, 10)}, the stop hook sent back 1 of 5 runs for test claim with no run (20%), over 10%.`);
  assert.deepEqual(evidence.lesson, { tier: 'P2', kind: 'bug', target: 'project', key: 'sent-back:evidence:planner' });
  // An unresolved test-claim cause over the threshold in the window, after a resolved marker fix.
  const markerFix = resolvedInbox(RESOLVED, 'sent-back:marker:planner');
  const unresolved = sentBackOf([...runsAt('planner', BEFORE, ['marker', 'marker', 'marker', false, false]), ...runsAt('planner', AFTER, ['evidence', 'evidence', false, false, false])], markerFix);
  assert.deepEqual(unresolved.map((item) => [item.cause, item.lesson.key, item.resolved?.id ?? null, item.since_resolution]), [
    ['marker', 'sent-back:marker:planner', 'cccc0000', { n: 5, status: 'ok' }],
    ['evidence', 'sent-back:evidence:planner', null, null],
  ]);
  assert.equal(unresolved[1].summary, 'planner: the stop hook sent back 2 runs of 10 for test claim with no run, from the evidence check (20%), over 10%, while another cause leads.');
  // Two causes that share the old delivery-check lesson, over the threshold since its fix together: one problem for the key.
  const shared = sentBackOf([...runsAt('planner', BEFORE, ['background', 'background', 'background', 'background', false]),
    ...runsAt('planner', AFTER, ['marker', 'evidence', false, false, false])], resolvedInbox(RESOLVED, 'delivery-check:planner'));
  assert.deepEqual(shared.map((item) => [item.cause, item.lesson.key, item.since_resolution]), [
    ['background', 'idle-with-children:planner', null],
    ['marker', 'delivery-check:planner', { n: 5, status: 'problem' }],
  ]);
  assert.equal(shared[1].summary, `planner: since its lesson was resolved on ${at(RESOLVED).slice(0, 10)}, the stop hook sent back 2 of 5 runs ` +
    'for missing file, handoff file, handoff marker, test claim with no run (40%), over 10%.');
});

test('summarizeHealth reads a send-back lesson in its owner`s inbox: the plugin`s for a plugin agent and for the background', () => {
  const rows = (agent, cause) => [...runsAt(agent, BEFORE, [cause, cause, false, false, false]), ...runsAt(agent, AFTER, [false, false, false, false, false])];
  const found = (agent, cause, key, inbox) => {
    const lessons = resolvedInbox(RESOLVED, key);
    const problems = sentBackOf(rows(agent, cause), inbox === 'plugin' ? [] : lessons, { pluginLessons: inbox === 'plugin' ? lessons : [] });
    return byKey(problems)[key]?.resolved?.id ?? null;
  };
  assert.deepEqual([
    found('aidrian:harness-mechanic', 'missing_file', 'sent-back:missing_file:aidrian:harness-mechanic', 'plugin'),
    found('aidrian:harness-mechanic', 'missing_file', 'sent-back:missing_file:aidrian:harness-mechanic', 'project'),
    found('planner', 'missing_file', 'sent-back:missing_file:planner', 'project'),
    found('planner', 'missing_file', 'sent-back:missing_file:planner', 'plugin'),
    found('planner', 'background', 'idle-with-children:planner', 'plugin'),
    found('planner', 'background', 'idle-with-children:planner', 'project'),
  ], ['cccc0000', null, 'cccc0000', null, 'cccc0000', null]);
});

test('the session cost trend excludes incomplete estimates separately from logged fallback but totals keep priced siblings', () => {
  const session = (i, fields) => ({ event: 'session', ts: at(100 - i), session_id: `p${i}`, ...fields });
  const rows = Array.from({ length: 10 }, (_, i) => session(i, priced(1)));
  const model = 'openai/gpt-5.5';
  rows.push(session(10, { tokens_by_model: { ...priced(100).tokens_by_model, [model]: { cache_write: 5 } } }),
    session(11, { tokens_by_model: { unknown: { input: 20 } } }),
    session(12, { models: [model], tokens: { input: 20 }, cost_usd: 2 }));
  const health = summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  const { cost } = health.signals;
  assert.deepEqual([cost.sessions, cost.sample.n, cost.incomplete, cost.kept_logged, cost.cost_usd], [13, 10, 2, 1, 112]);
  assert.deepEqual([cost.older.avg_usd, cost.newer.avg_usd, cost.change_percent, cost.top.cost_usd], [1, 1, 0, 1]);
  assert.match(formatHealth(health, { file: 'f', since: '30d' }), /2 with unpriced usage left out of the halves/u);
});

test('the session cost trend compares only sessions priced at today`s tables, and counts those that kept their logged price', () => {
  // Ten older sessions, each $0.10 of Opus 5.5 at today's price. Six newer ones are Haiku 5.5 rows written before the
  // split's cutoff was kept: they keep the $0.50 they logged. With the same use, mixing them in reads as a rise.
  const opus = { input: 25_000, output: 0, cache_read: 0, cache_write: 0, cache_write_5m: 0, cache_write_1h: 0 };
  const session = (i, fields) => ({ event: 'session', ts: at(300 - i * 10), session_id: `t${i}`, docs_read: [], ...fields });
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => session(i, { models: ['claude-opus-5-5'], tokens_by_model: { 'claude-opus-5-5': opus }, cost_usd: 0.1 })),
    ...Array.from({ length: 6 }, (_, i) => session(10 + i, { models: ['claude-haiku-5-5'], tokens_by_model: { 'claude-haiku-5-5': { ...opus, input: 1_000_000 } }, cost_usd: 0.5 })),
  ];
  const health = summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  const { cost } = health.signals;
  assert.deepEqual([cost.status, cost.sample.n, cost.sessions, cost.kept_logged, cost.change_percent], ['ok', 10, 16, 6, 0]);
  assert.deepEqual([cost.older, cost.newer], [{ n: 5, avg_usd: 0.1 }, { n: 5, avg_usd: 0.1 }]);
  assert.equal(cost.top.cost_usd, 0.1, 'the most costly session is one priced today');
  assert.deepEqual(health.problems.filter((item) => item.kind === 'cost-rise'), []);
  assert.match(formatHealth(health, { file: 'f', since: '30d' }),
    /\n {2}Session cost: ok \(n=5 sessions a half\); 16 sessions, \$4\.00, 6 of them at the price they logged and left out of the halves; /u);
  // The oldest rows name no model and hold no tokens: a cost they logged is kept too, never compared with today's.
  const legacy = [...rows.slice(0, 10), ...Array.from({ length: 6 }, (_, i) => session(10 + i, { cost_usd: 0.5 }))];
  const old = summarizeHealth({ rows: legacy, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() }).signals.cost;
  assert.deepEqual([old.status, old.sample.n, old.kept_logged, old.change_percent, old.top.cost_usd], ['ok', 10, 6, 0, 0.1]);
  // A row that logged $0 and names no model is priced at $0, not kept.
  const free = summarizeHealth({ rows: [...rows.slice(0, 10), session(10, { cost_usd: 0 })], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  assert.deepEqual([free.signals.cost.sample.n, free.signals.cost.kept_logged], [11, 0]);
});

// Every number a view prints as dollars, by its key, with the cost the rows logged left out.
function dollarsOf(value, key = '') {
  if (Array.isArray(value)) return value.flatMap((item) => dollarsOf(item, key));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([name, item]) => dollarsOf(item, name));
  return typeof value === 'number' && /usd/u.test(key) && !/logged/u.test(key) ? [value] : [];
}

test('every report view prices a row through rowCostUsd: a logged cost the tokens contradict never reaches a figure', () => {
  // Each row logged $5000, but its tokens cost $4 at today's Opus 5.5 price: one million input tokens.
  const LOGGED = 5000;
  const tokens = { input: 1_000_000, output: 0, cache_read: 0, cache_write: 0, cache_write_5m: 0, cache_write_1h: 0 };
  const byModel = { 'claude-opus-5-5': { ...tokens, over: { ...tokens, input: 0 } } };
  const side = { tokens, tokens_by_model: byModel, cost_usd: LOGGED, requests: 1, tool_requests: 0, tool_calls: 0 };
  const rows = [
    ...Array.from({ length: 12 }, (_, i) => ({
      event: 'session', ts: at(200 - i * 10), session_id: `c${i}`, models: ['claude-opus-5-5'], tokens_by_model: byModel,
      cost_usd: LOGGED, cost_by_model: { 'claude-opus-5-5': LOGGED }, main: side, subagents: side, docs_read: [],
    })),
    ...Array.from({ length: 6 }, (_, i) => [
      { event: 'dispatch', ts: at(48), session_id: 'c0', agent_id: `r${i}`, agent_type: 'aidrian:explorer', description: `t${i}` },
      { event: 'stop', ts: at(48), session_id: 'c0', agent_id: `r${i}`, agent_type: 'aidrian:explorer', models: ['claude-opus-5-5'], tokens, tokens_by_model: byModel, cost_usd: LOGGED },
    ]).flat(),
  ];
  const views = {
    agents: summarize(rows, { sinceMs: SINCE }),
    sessions: summarizeSessions(rows, { sinceMs: SINCE }),
    health: summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() }).signals.cost,
  };
  for (const [name, view] of Object.entries(views)) {
    const dollars = dollarsOf(view);
    assert.ok(dollars.length > 0, `${name} prints dollars`);
    assert.deepEqual(dollars.filter((usd) => usd >= LOGGED), [], `${name} read a logged cost: ${JSON.stringify(view)}`);
  }
  assert.deepEqual([views.agents.agents[0].cost_usd, views.agents.agents[0].cost_logged_usd], [24, 30000]);
  assert.deepEqual([views.sessions.cost_usd, views.sessions.cost_logged_usd, views.sessions.by_model[0].cost_usd], [48, 60000, 48]);
  assert.deepEqual([views.health.older.avg_usd, views.health.top.cost_usd], [4, 4]);
});

// The names the report views give their own sums and summaries, which hold costs rowCostUsd already priced. A log row,
// or a side of one, goes by another name, such as `row` or `side`, so reading its `cost_usd` here fails the scan below.
const VIEW_TOTALS = new Set(['summary', 'agent', 'sessions', 'top', 'cost', 'sum', 'entry', 'a', 'b', 'kept', 'keptSides', 'main', 'subagents',
  'day', 'model', 'effort', 'session', 'total', 'line']);

test('no report module reads a row`s cost but through rowCostUsd: a source scan of every view', () => {
  const lib = path.join(ROOT, 'plugins/aidrian/lib');
  const files = readdirSync(lib).filter((name) => /^report.*\.mjs$/u.test(name) || name === 'dispatch-log.mjs');
  assert.ok(files.length >= 7, files.join(', '));
  const found = [];
  for (const name of files) {
    readFileSync(path.join(lib, name), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*\/\//u.test(line)) return;
      const at = `${name}:${i + 1}`;
      // A member read, `x.cost_usd` or `x?.y.cost_usd`, named by the first name of its chain; a bracket read or a
      // logged cost per model is never a view's own.
      for (const match of line.matchAll(/([A-Za-z_$][\w$]*)((?:\??\.[\w$]+|\([^()]*\))*)\??\.cost_usd\b/gu)) {
        if (!VIEW_TOTALS.has(match[1])) found.push(`${at}: ${match[0]}`);
      }
      for (const match of line.matchAll(/\[\s*['"`]cost_usd['"`]\s*\]|\bcost_by_model\b/gu)) found.push(`${at}: ${match[0]}`);
    });
  }
  assert.deepEqual(found, [], 'read a row`s cost through rowCostUsd (lib/model-prices.mjs)');
  // The scan sees a read it must refuse.
  assert.match('const usd = row.cost_usd;', /([A-Za-z_$][\w$]*)((?:\??\.[\w$]+|\([^()]*\))*)\??\.cost_usd\b/u);
  assert.ok(!VIEW_TOTALS.has('row') && !VIEW_TOTALS.has('side'));
});

test('summarizeHealth compares the session cost unrounded: $0.014 against $0.016 is up 14%, and $0.004 a session is judged', () => {
  const cost = (costs) => summarizeHealth({
    rows: costs.map((usd, i) => ({ event: 'session', ts: at(200 - i * 10), session_id: `c${i + 1}`, ...priced(usd), docs_read: [] })),
    sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: { error: 'gh: not found' }, config: configWith(),
  });
  // Rounded to the cent first, this read as $0.01 against $0.02: up 100%, over 50%.
  const small = cost([...Array(5).fill(0.014), ...Array(5).fill(0.016)]);
  assert.deepEqual([small.signals.cost.status, small.signals.cost.change_percent, small.problems], ['ok', 14, []]);
  assert.match(formatHealth(small, { file: 'f', since: '30d', skipped: 0 }),
    /\n {2}Session cost: ok \(n=5 sessions a half\); 10 sessions, \$0\.15; \$0\.016 a session in the newer half against \$0\.014, up 14% \(threshold 50%\)\n/);
  // Rounded to the cent first, the older half cost $0.00 a session, which read as not enough data.
  const tiny = cost([...Array(5).fill(0.004), 0.01, 0.01, 0.01, 0.01, 0.012]);
  assert.deepEqual([tiny.signals.cost.status, tiny.signals.cost.older.avg_usd], ['problem', 0.004]);
  assert.deepEqual(tiny.problems.map((item) => [item.kind, item.value, item.summary]), [['cost-rise', 160,
    'The newer 5 sessions cost $0.01 a session against $0.004 for the older 5, up 160%, over 50%; the most costly was c10 at $0.012.']]);
});

test('summarizeHealth judges rates and averages unrounded, and prints a tenth where a whole number would read as the threshold', () => {
  // planner: 2 of 6 dispatches repeat a task and 2 of 6 runs were sent back, 33.3% each; rounded first, each read as 33%, not over 33%.
  const rows = [['t1', true], ['t1', true], ['t2', false], ['t2', false], ['t3', false], ['t4', false]]
    .flatMap(([task, sentBack]) => run('planner', 's8', task, { sentBack }));
  // 24 pull requests at 3 rounds and one at 4: 3.04 rounds, which reviewRounds() prints as 3.
  const reviews = { ...REVIEWS, reviewed: 25, avg_rounds: 3, five_or_more: 0, rounds: Array.from({ length: 25 }, (_, i) => ({ number: i + 1, rounds: i ? 3 : 4 })) };
  const health = summarizeHealth({
    rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews, config: configWith({ redispatchPercent: 33, sentBackPercent: 33 }),
  });
  assert.deepEqual(health.problems.map((item) => [item.kind, item.value, item.threshold]), [['redispatch', 33.3, 33], ['sent-back', 33.3, 33], ['review-rounds', 3.04, 3]]);
  assert.equal(health.problems[1].summary, 'planner: the stop hook sent back 2 of 6 runs (33.3%); the leading cause, in 2 runs (33.3%), over 33%: missing file, from the delivery check.');
  assert.equal(health.problems[2].summary, 'The review bot took 3.04 rounds a pull request on 25 reviewed, over 3; 0 needed 5 or more.');
});

test('summarizeHealth judges a problem whose lesson was resolved again on the rows dated after the resolution alone', () => {
  const block = (session, hoursAgo) => ({ event: 'hook_deny', ts: at(hoursAgo), session_id: session, rule: 'git-amend', agent_type: 'main', reason: 'x' });
  // Ten days ago, before the fix: git-amend blocked 6 calls in 6 sessions, and the delivery check sent back 2 of 5 explorer runs.
  const older = [
    ...['o1', 'o2', 'o3', 'o4', 'o5', 'o6'].map((session) => block(session, 24 * 10)),
    ...['x1', 'x2', 'x3', 'x4', 'x5'].flatMap((task, i) => run('aidrian:explorer', 'o1', task, { sentBack: i < 2 })).map((row) => ({ ...row, ts: at(24 * 10) })),
  ];
  // Two days ago, after the fix: `sessions` sessions, the first `blocks` of them with one git-amend block each.
  const newer = (sessions, blocks) => Array.from({ length: sessions }, (_, i) => [
    { event: 'session', ts: at(48), session_id: `n${i}`, cost_usd: 1, docs_read: [] },
    ...(i < blocks ? [block(`n${i}`, 48)] : []),
  ]).flat();
  // A lesson for each of the three problems, resolved `hoursAgo`; `more` adds rows to the inbox.
  const keys = ['hook-deny:git-amend', 'delivery-check:aidrian:explorer', 'review-rounds'];
  const inbox = (hoursAgo, more = []) => fold([
    ...keys.flatMap((key, i) => [
      { event: 'add', id: `bbbb000${i}`, at: at(24 * 20), tier: 'P2', note: `Seen as ${key}`, key },
      { event: 'resolve', id: `bbbb000${i}`, at: at(hoursAgo), outcome: 'mechanism', link: 'abc1234' },
    ]),
    ...more,
  ]).lessons;
  const health = (rows, lessons) =>
    summarizeHealth({ rows: [...older, ...rows], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: REVIEWS, lessons, config: configWith() });
  const verdicts = ({ problems }) => Object.fromEntries(problems.filter((item) => item.lesson).map((item) => [item.kind, item.since_resolution]));
  // Resolved five days ago. Two sessions since are under minSample; the explorer has not run since; the reviews cannot be
  // split by time. Each is a problem over the whole window, and none is evidence the fix failed.
  const recheck = health(newer(2, 2), inbox(24 * 5));
  assert.deepEqual(recheck.problems.find((item) => item.kind === 'deny-hot-spot').resolved, { id: 'bbbb0000', at: at(24 * 5), outcome: 'mechanism' });
  assert.deepEqual(verdicts(recheck), {
    'sent-back': { n: 0, status: 'not_enough_data' },
    'review-rounds': { n: null, status: 'unavailable' },
    'deny-hot-spot': { n: 2, status: 'not_enough_data' },
  });
  // Five sessions since: one block is within the threshold, five are the problem again.
  assert.deepEqual(verdicts(health(newer(5, 1), inbox(24 * 5)))['deny-hot-spot'], { n: 5, status: 'ok' });
  assert.deepEqual(verdicts(health(newer(5, 5), inbox(24 * 5)))['deny-hot-spot'], { n: 5, status: 'problem' });
  // Resolved before the window: every row came after the fix, so each problem stands as judged.
  assert.deepEqual(verdicts(health(newer(2, 2), inbox(24 * 40))), {
    'sent-back': { n: 5, status: 'problem' },
    'review-rounds': { n: 6, status: 'problem' },
    'deny-hot-spot': { n: 8, status: 'problem' },
  });
  // A lesson seen again after its fix is open, which the skill skips: it reports no resolution.
  const reopened = health(newer(2, 2), inbox(24 * 5, [{ event: 'seen', id: 'bbbb0000', at: at(24), note: 'blocked again' }]));
  assert.deepEqual(reopened.problems.find((item) => item.kind === 'deny-hot-spot').resolved, null);
  // A plugin lesson lives in the plugin's inbox: a problem whose lesson targets the plugin finds it there, and the
  // review rounds, a project lesson, in the project's own.
  const all = inbox(24 * 5);
  const split = (lessons, pluginLessons) => summarizeHealth({
    rows: [...older, ...newer(2, 2)], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: REVIEWS, lessons, pluginLessons, config: configWith(),
  });
  const ownOnly = all.filter((lesson) => lesson.key === 'review-rounds');
  assert.deepEqual(verdicts(split(ownOnly, all.filter((lesson) => lesson.key !== 'review-rounds'))), verdicts(recheck));
  const resolvedIds = ({ problems }) => Object.fromEntries(problems.filter((item) => item.lesson).map((item) => [item.kind, item.resolved?.id ?? null]));
  assert.deepEqual(resolvedIds(split(all, [])), { 'sent-back': null, 'review-rounds': 'bbbb0002', 'deny-hot-spot': null }, 'a plugin problem never reads the project\'s inbox');
});

test('summarizeHealth flags a draft that an orchestrator or autopilot session opened and no review round in that session saw', () => {
  const session = (id, fields, hoursAgo = 24) => ({ event: 'session', ts: at(hoursAgo), session_id: id, cost_usd: 1, docs_read: [], ...fields });
  const draft = { drafts_opened: 1, review_runs: 0, skills: [] };
  const rows = [
    // Hits: the orchestrator as the session's agent; the autopilot skill run as a slash command; the orchestrator as a subagent.
    session('o1', { ...draft, agent: 'aidrian:orchestrator' }),
    session('a1', { ...draft, agent: null, skills: ['aidrian:autopilot', 'aidrian:issue-implement'] }),
    session('d1', { ...draft, agent: null }),
    { event: 'dispatch', ts: at(25), session_id: 'd1', dispatcher: 'aidrian:orchestrator', agent_type: 'aidrian:explorer', description: 'map' },
    // No hit: an orchestrator session that ran a review round after its draft.
    session('o2', { ...draft, agent: 'aidrian:orchestrator', review_runs: 2, skills: ['aidrian:pr-review-loop'] }),
    // Not flagged: a session the Human ran, without the orchestrator or autopilot, that opened a draft and ran no review.
    session('h1', { ...draft, agent: null, skills: ['aidrian:pr-write'] }),
    // Left out: an orchestrator session that opened no draft, and one logged before session rows recorded drafts.
    session('o3', { agent: 'aidrian:orchestrator', drafts_opened: 0, review_runs: 0, skills: [] }),
    session('o4', { agent: 'aidrian:orchestrator' }),
    // Left out: older than the window.
    session('o5', { ...draft, agent: 'aidrian:orchestrator' }, 24 * 40),
  ];
  const health = (list) => summarizeHealth({ rows: list, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, lessons: [], config: configWith() });
  const hit = health(rows);
  assert.deepEqual(hit.signals.drafts, {
    status: 'problem', sample: { n: 4, of: 'orchestrator or autopilot sessions that opened a draft' }, unreviewed: ['o1', 'a1', 'd1'],
  });
  const [problem] = hit.problems.filter((item) => item.kind === 'unreviewed-draft');
  assert.deepEqual([problem.value, problem.threshold, problem.fix, problem.subject], [3, 0, 'review-loop', null]);
  assert.equal(problem.summary, '3 of 4 orchestrator or autopilot sessions that opened a draft pull request ran no review round: o1, a1, d1.');
  assert.deepEqual(problem.lesson, { tier: 'P2', kind: 'bug', target: 'plugin', key: 'health:unreviewed-draft' });
  assert.match(formatHealth(hit, { file: 'f', since: '30d', skipped: 0 }),
    /\n {2}Drafts: problem; 4 orchestrator or autopilot sessions opened a draft pull request, 3 with no review round\n/);

  // The review round present: ok, and the Human's own session is never in the sample.
  const reviewed = health(rows.filter((row) => !['o1', 'a1', 'd1'].includes(row.session_id)));
  assert.deepEqual([reviewed.signals.drafts.status, reviewed.signals.drafts.sample.n, reviewed.problems], ['ok', 1, []]);
  const human = health(rows.filter((row) => row.session_id === 'h1'));
  assert.deepEqual([human.signals.drafts.status, human.signals.drafts.sample.n, human.problems], ['not_enough_data', 0, []]);
  // A resumed session counts at its last end: a review round in the resumed part clears it.
  const resumed = health([session('o1', { ...draft, agent: 'aidrian:orchestrator' }, 30), session('o1', { ...draft, agent: 'aidrian:orchestrator', review_runs: 1 })]);
  assert.deepEqual([resumed.signals.drafts.status, resumed.problems], ['ok', []]);
  // It ranks right after a P1 lesson: a skipped review loop ships what no review saw.
  assert.equal(Object.keys(FIXES)[1], 'unreviewed-draft');
});

test('summarizeHealth: telemetry.health thresholds move the verdicts; hook denies off leave that signal unavailable', () => {
  const loose = mixed({ redispatchPercent: 50, sentBackPercent: 25, reviewRounds: 4, denyHotSpot: 7, costRisePercent: 200, topDocPercent: 95 });
  assert.deepEqual(loose.problems.map((item) => item.kind), ['p1-lesson', 'always-budget', 'tagged-doc', 'fix-recurred', 'never-read', 'lesson-backlog']);
  assert.deepEqual(Object.fromEntries(['agents', 'reviews', 'denies', 'cost'].map((name) => [name, loose.signals[name].status])),
    { agents: 'ok', reviews: 'ok', denies: 'ok', cost: 'ok' });
  const config = configWith();
  const off = summarizeHealth({ rows: ROWS, sinceMs: SINCE, now: NOW, knowledge: KNOWLEDGE, reviews: REVIEWS, config: { ...config, telemetry: { ...config.telemetry, hookDenies: false } } });
  assert.deepEqual(off.signals.denies, { status: 'unavailable', error: 'telemetry.hookDenies is off' });
});

test('summarizeHealth names a model priced by its family or not at all, and a price table read over 60 days ago', () => {
  const prices = [{ host: 'fake', models: [], rows: [
    { match: 'opus-5-5', input: 4, output: 20, source: 'https://example.test', readOn: '2026-08-01' },
    { match: 'opus', fallback: true, input: 4, output: 20, source: 'https://example.test', readOn: '2026-08-01' },
  ] }];
  const rows = [
    { event: 'session', ts: at(10), session_id: 'p1', models: ['claude-opus-5-5', 'claude-opus-9'] },
    { event: 'stop', ts: at(10), session_id: 'p1', agent_type: 'x', models: ['gpt-x'] },
    { event: 'session', ts: at(24 * 40), session_id: 'p0', models: ['claude-opus-8'] },
  ];
  const health = summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith(), prices, pluginRepository: true });
  const { prices: signal } = health.signals;
  assert.deepEqual([signal.status, signal.sample.n, signal.fallback, signal.unpriced], ['problem', 3, ['claude-opus-9'], ['gpt-x']], 'the old row is out of the window');
  assert.deepEqual(signal.stale, [{ host: 'fake', read_on: '2026-08-01', days: 89 }]);
  const byKind = Object.fromEntries(health.problems.map((item) => [item.kind, item]));
  assert.equal(byKind['price-fallback'].summary,
    "2 models in the window have no price row of their own, so the cost is an estimate: claude-opus-9 (at its family's price), gpt-x (unpriced, $0).");
  assert.equal(byKind['price-stale'].summary, 'The model prices were last read over 60 days ago: fake on 2026-08-01, 89 days.');
  assert.deepEqual([byKind['price-fallback'].fix, byKind['price-stale'].lesson.target], ['prices', 'plugin']);
  assert.match(formatHealth(health, { file: 'f', since: '30d' }),
    /\n {2}Model prices: problem; 3 models in the window, 2 without a price row of its own: claude-opus-9, gpt-x; tables read over 60 days ago: fake on 2026-08-01\n/);
});

test('summarizeHealth ranks a stale price table only in the plugin`s own repository; elsewhere the line shows its date', () => {
  const prices = [{ host: 'fake', models: [], rows: [{ match: 'opus-5-5', input: 4, output: 20, source: 'https://example.test', readOn: '2026-08-01' }] }];
  const rows = [{ event: 'session', ts: at(10), session_id: 'p1', models: ['claude-opus-5-5'] }];
  const input = { rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith(), prices };
  const project = summarizeHealth(input);
  assert.deepEqual(project.problems.map((item) => item.kind), []);
  assert.deepEqual([project.signals.prices.status, project.signals.prices.stale], ['ok', [{ host: 'fake', read_on: '2026-08-01', days: 89 }]]);
  assert.match(formatHealth(project, { file: 'f', since: '30d' }),
    /\n {2}Model prices: ok; 1 model in the window, 0 without a price row of its own; tables read over 60 days ago: fake on 2026-08-01 \(the plugin's to update; not a problem here\)\n/);
  const plugin = summarizeHealth({ ...input, pluginRepository: true });
  assert.deepEqual([plugin.signals.prices.status, plugin.problems.map((item) => item.kind)], ['problem', ['price-stale']]);
  assert.equal(plugin.problems[0].lesson.target, 'plugin');
});

test('formatHealth prints the problems worst first, then each signal with its sample and threshold', () => {
  const text = formatHealth(mixed(), { file: '/s/dispatch-log.jsonl', since: '30d', skipped: 0, notes: ['Doc reads are off.'] });
  assert.equal(text, [
    'Harness health, from /s/dispatch-log.jsonl, since 30d',
    'Doc reads are off.',
    'Problems, worst first: 12',
    '  1. 1 P1 lesson open: each blocked or lost work. Fix: lesson-triage.',
    '  2. The always docs are 20000 bytes, over knowledge.budgets.alwaysBytes (16384); every session and subagent reads them. Fix: split-doc.',
    '  3. docs/a.md is 30000 bytes, over knowledge.budgets.taggedDocBytes (24576); every route to testing reads it whole. Fix: split-doc.',
    '  4. aidrian:explorer: 40% of 10 dispatches repeated a task already dispatched in the same session, over 20%. Fix: agent-prompt.',
    '  5. aidrian:explorer: the stop hook sent back 2 of 10 runs (20%); the leading cause, in 2 runs (20%), over 10%: missing file, from the delivery check. Fix: agent-prompt.',
    '  6. The review bot took 3.5 rounds a pull request on 6 reviewed, over 3; 2 needed 5 or more. Fix: round-cap.',
    '  7. The git-amend rule blocked 6 calls in 12 sessions, 5 or more: by main 6; most often: this rewrites the branch tip. Fix: deny-rule.',
    '  8. 1 of 1 fix in the window recurred, so the problem came back: aaaa0003. Fix: lesson-triage.',
    '  9. The newer 6 sessions cost $2.17 a session against $1.00 for the older 6, up 117%, over 50%; the most costly was s12 at $3.00. Fix: cost.',
    '  10. docs/a.md takes 92% of the 318.4 KB of knowledge docs read, over 50%: 10 reads of 29.3 KB. Fix: split-doc.',
    '  11. 1 tagged doc never read in 31 rows with doc reads: docs/c.md. Fix: split-doc.',
    '  12. The lesson inbox needs triage: the oldest is 20 days old, over lessons.maxAgeDays (14). Fix: lesson-triage.',
    'Signals; n is the sample, and a signal under 5 (telemetry.health.minSample) is not judged:',
    '  Knowledge budget: problem; always docs 20000 of 16384 bytes, 1 of 4 indexed docs tagged and over 24576 bytes',
    '  Doc reads: problem (n=31 rows); most bytes read: docs/a.md 92%, docs/b.md 8% of 318.4 KB (over 50% is a problem); ' +
      '2 indexed docs never read, 1 of them tagged',
    '  Agents: problem (thresholds: 20% re-dispatched, 10% sent back)',
    '    Explore: re-dispatched not enough data (n=3, needs 5), sent back not enough data (n=3, needs 5)',
    '    aidrian:explorer: 40% re-dispatched (n=10), 20% sent back (n=10; most often missing file)',
    '    code-reviewer: 0% re-dispatched (n=6), 0% sent back (n=6)',
    '  Reviews: problem; 3.5 rounds a pull request (n=6 reviewed, threshold 3); late findings not enough data (n=2, needs 5 checked)',
    '  Drafts: not enough data; no orchestrator or autopilot session opened a draft pull request',
    '  Hook denies: problem (n=12 sessions); 7 blocks: git-amend 6, process-kill 1 (5 or more by one rule is a hot spot)',
    '  Decisions: not enough data (n=0, needs 5 reviewed); 0 made alone, 0 escalated (20% overridden or more is a problem)',
    '    Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log.',
    '  Session cost: problem (n=6 sessions a half); 12 sessions, $19.00; $2.17 a session in the newer half against $1.00, up 117% (threshold 50%)',
    '  Model prices: ok; 1 model in the window, 0 without a price row of its own; every table read within 60 days',
    '  Lessons: problem; 3 open, 1 P1, the oldest 20 days; 1 fix in the window, 1 recurred',
  ].join('\n'));
});

test('formatHealth with no data says so on every signal', () => {
  const health = summarizeHealth({ rows: [], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: { error: 'gh: not found' }, config: configWith() });
  assert.equal(formatHealth(health, { file: 'f', since: '30d', skipped: 1 }), [
    'Harness health, from f, since 30d (1 unreadable rows skipped)',
    'Problems: none at these thresholds.',
    'Signals; n is the sample, and a signal under 5 (telemetry.health.minSample) is not judged:',
    '  Knowledge budget: not enough data; always docs 0 of 16384 bytes, 0 of 0 indexed docs tagged and over 24576 bytes',
    '  Doc reads: not enough data (n=0, needs 5 rows); 0 indexed docs never read, 0 of them tagged',
    '  Agents: not enough data; no dispatches (thresholds: 20% re-dispatched, 10% sent back)',
    '  Reviews: unavailable; gh could not read the pull requests: no GitHub remote, or gh is missing or not signed in (--json has its error)',
    '  Drafts: not enough data; no orchestrator or autopilot session opened a draft pull request',
    '  Hook denies: not enough data (n=0, needs 5 sessions); 0 blocks (5 or more by one rule is a hot spot)',
    '  Decisions: not enough data (n=0, needs 5 reviewed); 0 made alone, 0 escalated (20% overridden or more is a problem)',
    '    Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log.',
    '  Session cost: not enough data (n=0, needs 5 sessions a half); 0 sessions, $0.00',
    '  Model prices: ok; 0 models in the window, 0 without a price row of its own; every table read within 60 days',
    '  Lessons: ok; 0 open, 0 P1; 0 fixes in the window, 0 recurred',
  ].join('\n'));
});

test('formatHealth says reviews were not read when none were asked for, and the JSON keeps gh`s own error', () => {
  const unread = summarizeHealth({ rows: [], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith() });
  assert.match(formatHealth(unread, { file: 'f', since: '30d', skipped: 0 }), /\n {2}Reviews: unavailable; not read\n/);
  const failed = summarizeHealth({ rows: [], sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, config: configWith(), reviews: {
    reviewer: 'bot', error: 'Command failed: gh pr list --state merged --limit 20 --json number,reviews',
  } });
  assert.equal(failed.signals.reviews.error, 'Command failed: gh pr list --state merged --limit 20 --json number,reviews');
  assert.doesNotMatch(formatHealth(failed, { file: 'f', since: '30d', skipped: 0 }), /Command failed/);
});

// The Human's answers: `kept` confirmed, `undone` overridden, each as its own decision.
const answered = (kept, undone) => [
  ...Array.from({ length: kept }, (_, i) => ({ event: 'decision_confirmed', ts: at(10), session_id: 's1', id: `kept-${i}`, class: 'copy', domain: 'ux', action: 'confirmed', was: 'unconfirmed' })),
  ...Array.from({ length: undone }, (_, i) => ({ event: 'decision_overridden', ts: at(10), session_id: 's1', id: `undone-${i}`, class: i ? 'layout' : 'naming', domain: 'ux', action: i % 2 ? 'undo' : 'rejected', was: 'unconfirmed' })),
];
const judged = (rows, health) => summarizeHealth({ rows, sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, config: configWith(health) });
const overrideProblem = ({ problems }) => problems.find(({ kind }) => kind === 'decision-override');

test('decision coverage discloses confined issue-session omissions for every status without changing logged counts', () => {
  const made = { event: 'decision_made', ts: at(10), key: 'made', past_pause: true };
  const escalated = { event: 'decision_escalated', ts: at(10), key: 'asked' };
  for (const [rows, status, counts] of [
    [[], 'not_enough_data', [0, 0, 0, 0, 0, null]],
    [[made, escalated, ...answered(1, 0)], 'not_enough_data', [1, 1, 1, 1, 0, 0]],
    [[made, escalated, ...answered(5, 0)], 'ok', [1, 1, 1, 5, 0, 0]],
    [[made, escalated, ...answered(4, 1)], 'problem', [1, 1, 1, 5, 1, 20]],
  ]) {
    const health = judged(rows);
    const signal = health.signals.decisions;
    assert.equal(signal.status, status);
    assert.deepEqual(signal.coverage, { source: 'dispatch-log', excludes: ['confined-issue-session-decisions'] });
    assert.deepEqual([signal.made, signal.past_pause, signal.escalated, signal.sample.n, signal.overridden, signal.percent], counts);
    assert.match(formatHealth(health, { file: 'f', since: '30d' }),
      /Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log\./u);
  }
});

test('summarizeHealth ranks the override rate once it reaches its threshold, over at least decisionMinSample reviewed decisions', () => {
  const reached = judged(answered(4, 1));
  const problem = overrideProblem(reached);
  assert.deepEqual([problem.value, problem.threshold, problem.sample, problem.fix, problem.subject], [20, 20, { n: 5, of: 'decisions the Human reviewed' }, 'decision-authority', null], 'reaching it counts');
  assert.deepEqual(problem.lesson, { tier: 'P2', kind: 'improvement', target: 'project', key: 'health:decision-override' });
  assert.equal(problem.summary, 'The Human overrode 1 of 5 decisions agents made alone (20%), at or over 20%; most often naming (1).');
  assert.equal(reached.signals.decisions.status, 'problem');

  assert.equal(judged(answered(3, 1)).signals.decisions.status, 'not_enough_data', '25% of 4 is not judged');
  assert.equal(overrideProblem(judged(answered(3, 1))), undefined);
  assert.equal(judged(answered(3, 1), { decisionMinSample: 4 }).signals.decisions.status, 'problem', 'its own minimum, not minSample');
  assert.equal(judged(answered(3, 1), { minSample: 100, decisionMinSample: 4 }).signals.decisions.status, 'problem');
  assert.equal(judged(answered(5, 1)).signals.decisions.status, 'ok', '17% is under it');
  assert.equal(judged(answered(1, 1), { decisionMinSample: 2, decisionOverridePercent: 60 }).signals.decisions.status, 'ok');
  const near = judged(answered(41, 10));
  assert.deepEqual([near.signals.decisions.status, near.signals.decisions.percent], ['ok', 19.6], 'unrounded, and printed so it does not read as 20');
});

test('summarizeHealth counts a change of the agent\'s wording as an override, though its marker reads confirmed', () => {
  const change = (id, kind) => ({ event: 'decision_overridden', ts: at(10), session_id: 's1', id, class: kind, domain: 'ux', action: 'changed', was: 'unconfirmed' });
  const health = judged([...answered(3, 0), change('a', 'copy'), change('b', 'layout')]);
  const { sample, overridden, percent } = health.signals.decisions;
  assert.deepEqual([sample.n, overridden, percent, health.signals.decisions.status], [5, 2, 40, 'problem']);
  assert.match(overrideProblem(health).summary, /^The Human overrode 2 of 5 decisions agents made alone \(40%\)/u);
});

test('summarizeHealth counts one decision once: a repeated resolve by its key, and a decision reviewed twice by its last answer', () => {
  const asked = (event, key) => ({ event, ts: at(10), session_id: 's1', rule: 'mode', domain: 'ux', class: 'copy', key });
  const repeats = [asked('decision_made', 'a'), asked('decision_made', 'a'), asked('decision_made', 'b'), asked('decision_escalated', 'c'), asked('decision_escalated', 'c')];
  const { made, escalated } = judged(repeats).signals.decisions;
  assert.deepEqual([made, escalated], [2, 1]);

  const review = (event, id, action) => ({ event, ts: at(10), session_id: 's1', id, class: 'copy', domain: 'ux', action, was: 'unconfirmed' });
  const twice = [...answered(4, 0), review('decision_confirmed', 'x', 'confirmed'), review('decision_overridden', 'x', 'undo'), review('decision_overridden', 'y', 'rejected'), review('decision_confirmed', 'y', 'confirmed'), review('decision_overridden', 'z', 'rejected'), review('decision_overridden', 'z', 'undo')];
  const { sample, overridden } = judged(twice).signals.decisions;
  assert.deepEqual([sample.n, overridden], [7, 2], 'x kept then undone, y rejected then kept, z rejected then undone');
  const old = answered(4, 4).map((row) => ({ ...row, ts: at(24 * 40) }));
  assert.equal(judged(old).signals.decisions.sample.n, 0, 'older than the window');
});

test('formatHealth counts the decisions full autonomy let past a paused domain, each once though a later answer met no pause, and is silent with none', () => {
  const made = (key, more = {}) => ({ event: 'decision_made', ts: at(10), session_id: 's1', rule: 'mode', domain: 'ux', class: 'copy', key, ...more });
  const health = judged([made('a'), made('b', { past_pause: true }), made('b', { past_pause: true }), made('b')]);
  assert.equal(health.signals.decisions.past_pause, 1);
  assert.match(formatHealth(health, { file: 'f', since: '30d', skipped: 0 }), /; 2 made alone \(1 past a domain's pause, under full autonomy\), 0 escalated/u);
  assert.doesNotMatch(formatHealth(judged([made('a')]), { file: 'f', since: '30d', skipped: 0 }), /past a domain/u);
});

test('formatHealth prints the override rate, its sample, and its threshold', () => {
  const text = formatHealth(judged(answered(3, 2)), { file: 'f', since: '30d', skipped: 0 });
  assert.match(text, /\n {2}1\. The Human overrode 2 of 5 decisions agents made alone \(40%\), at or over 20%; most often layout \(1\)\. Fix: decision-authority\.\n/u);
  assert.match(text, /\n {2}Decisions: problem \(n=5 reviewed\); 40% overridden, 0 made alone, 0 escalated \(20% overridden or more is a problem\)\n/u);
});

test('a resolved override lesson is judged again on the answers after it alone', () => {
  const resolvedAt = at(5);
  const { lessons } = fold([
    { event: 'add', id: 'cccc0001', at: at(100), tier: 'P2', note: 'Too many overrides', key: 'health:decision-override' },
    { event: 'resolve', id: 'cccc0001', at: resolvedAt, outcome: 'rule', link: 'abc1234' },
  ]);
  const health = summarizeHealth({ rows: answered(3, 2), sinceMs: SINCE, now: NOW, knowledge: EMPTY_KNOWLEDGE, reviews: null, lessons, config: configWith() });
  const problem = overrideProblem(health);
  assert.equal(problem.resolved.id, 'cccc0001');
  assert.deepEqual(problem.since_resolution, { n: 0, status: 'not_enough_data' });
});

test('every fix the report names is a row of the harness-health skill`s fix table, and the table has no other', () => {
  const rows = [...readFileSync(SKILL, 'utf8').matchAll(/^\| `([a-z-]+)` \|/gmu)].map((match) => match[1]);
  assert.deepEqual([...new Set(rows)].sort(), [...new Set(Object.values(FIXES))].sort());
});

test('aidrian report health prints the page since 30d, --json all of it, takes --prs, and runs gh in the project', (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-health-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'repo');
  spawnSync('git', ['init', '-q', dir]);
  for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(ROOT, 'examples/consumer', entry), path.join(dir, entry), { recursive: true });
  // A fake gh that answers only in the project folder: no merged pull requests there, a failure anywhere else.
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    `[ "$(pwd -P)" = "${dir}" ] || { echo "gh ran in $(pwd -P)" >&2; exit 1; }`,
    'case "$1" in pr) echo "[]";; repo) echo \'{"nameWithOwner":"acme/notes"}\';; *) exit 1;; esac',
  ].join('\n'), { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, XDG_STATE_HOME: path.join(base, 'state') };
  const report = (args) => spawnSync(CLI, ['report', 'health', ...args, '--project', dir], { cwd: base, env, encoding: 'utf8' });
  const empty = report([]);
  assert.equal(empty.status, 0, empty.stderr);
  // The shipped price tables age with the clock, but a stale one is a problem only in the plugin's own repository.
  assert.match(empty.stdout, /^Harness health, from .*dispatch-log\.jsonl, since 30d\nProblems: none at these thresholds\.\n/u);
  assert.match(empty.stdout, /\n {2}Reviews: not enough data; rounds not enough data \(n=0, needs 5 reviewed\)/);
  const disclosure = /Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log\./u;
  assert.match(empty.stdout, disclosure);
  // process-proof: the real JSON CLI must disclose omissions even before any decision row exists.
  const emptyJson = report(['--json']);
  assert.equal(emptyJson.status, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout).signals.decisions.coverage,
    { source: 'dispatch-log', excludes: ['confined-issue-session-decisions'] });
  assert.equal(JSON.parse(emptyJson.stdout).signals.decisions.sample.n, 0);
  const state = spawnSync(CLI, ['state'], { cwd: dir, env, encoding: 'utf8' }).stdout.trim();
  mkdirSync(state, { recursive: true });
  // The fixture rows and a run written before stop rows recorded `sent_back`, moved into the last day so that they fall in any window.
  const legacy = run('planner', 's8', 'p1', { sentBack: true, legacy: true });
  const decisions = [...answered(5, 0), { event: 'decision_made', ts: at(10), key: 'logged', past_pause: true }];
  const recent = [...RUN_ROWS, ...SESSION_ROWS, ...DENY_ROWS, ...legacy, ...decisions].map((row) => ({ ...row, ts: new Date(Date.now() - (NOW - Date.parse(row.ts)) / 20).toISOString() }));
  writeFileSync(path.join(state, 'dispatch-log.jsonl'), `${recent.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const text = report(['--prs', '5']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /\nPartial: 1 agent runs named a missing file before stop rows recorded send-backs; the share sent back leaves them out\.\n/);
  assert.match(text.stdout, /\n {2}1\. aidrian:explorer: 40% of 10 dispatches repeated a task/);
  assert.match(text.stdout, disclosure);
  assert.match(text.stdout, /Decisions: ok \(n=5 reviewed\); 0% overridden, 1 made alone \(1 past a domain's pause, under full autonomy\), 0 escalated/u);
  // process-proof: the populated JSON CLI must preserve logged counts and match the text view's exclusion.
  const jsonResult = report(['--json', '--since', '7d']);
  assert.equal(jsonResult.status, 0, jsonResult.stderr);
  const json = JSON.parse(jsonResult.stdout);
  assert.deepEqual(json.signals.decisions.coverage, { source: 'dispatch-log', excludes: ['confined-issue-session-decisions'] });
  assert.deepEqual([json.signals.decisions.made, json.signals.decisions.past_pause, json.signals.decisions.sample.n], [1, 1, 5]);
  assert.equal(readFileSync(path.join(state, 'dispatch-log.jsonl'), 'utf8'), `${recent.map((row) => JSON.stringify(row)).join('\n')}\n`,
    'reporting adds no synthetic decisions or other log rows');
  assert.deepEqual(Object.keys(json), ['file', 'rotated', 'since', 'skipped', 'coverage', 'thresholds', 'problems', 'signals']);
  assert.equal(json.coverage.runs_without_send_back, 1);
  assert.equal(json.since, '7d');
  assert.deepEqual(Object.keys(json.signals), ['budget', 'docs', 'agents', 'reviews', 'drafts', 'denies', 'decisions', 'cost', 'prices', 'lessons']);
  assert.equal(json.signals.reviews.rounds.n, 0);
  assert.equal(json.signals.prices.stale_ranked, false, 'a project other than the plugin\'s repository never ranks a stale price table');
  // The same folder as a checkout of the plugin's own repository: the project id its lessons inbox matches on.
  spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', pluginRepository()]);
  const own = report(['--json']);
  assert.equal(own.status, 0, own.stderr);
  assert.equal(JSON.parse(own.stdout).signals.prices.stale_ranked, true);
  assert.equal(JSON.parse(own.stdout).problems.some((item) => item.kind === 'price-stale'), staleTables().length > 0);
});
