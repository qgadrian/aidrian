// `aidrian report health`: one page over the other views. Ten signals (the knowledge budget, doc reads, agents, review
// rounds, unreviewed drafts, hook denies, overridden decisions, session cost, model prices, and the lesson inbox), each with its sample size and its
// threshold, mostly from config.json `telemetry.health`; then the problems, worst first, each naming the row of the
// harness-health skill's fix table that answers it. A signal with fewer than `minSample` samples says "not enough data"
// and is never a problem. Every verdict compares unrounded numbers; only what the view prints is rounded.
// docs/dispatch-log.md#health describes the view.

import { summarize, summarizeDenies } from './report-agents.mjs';
import { summarizeDocs } from './report-docs.mjs';
import { NO_BOT } from './report-reviews.mjs';
import { endedSessions, latestRows } from './jsonl.mjs';
import { priceTables } from './hosts/index.mjs';
import { SEND_BACK_CAUSES, sendBackCauses, sendBackStates } from './dispatch-log.mjs';
import { lessonStats } from './lesson-inbox.mjs';
import { agentOwner, denialSignal, formerInbox, heldLesson, keyCauses, roundLimitSignal, sendBackLesson } from './lesson-signals.mjs';
import { priceFor, rowCostUsd, STALE_DAYS, staleTables, unpricedModels } from './model-prices.mjs';
import { summarizeSessions } from './report-sessions.mjs';

// Each kind of problem, worst first, and its fix: the row of the harness-health skill's fix table that answers it.
// What blocks or loses work comes first, then what every session pays, then the cost of one agent, one rule, or one doc.
export const FIXES = {
  'p1-lesson': 'lesson-triage',
  'unreviewed-draft': 'review-loop',
  'always-budget': 'split-doc',
  'tagged-doc': 'split-doc',
  redispatch: 'agent-prompt',
  'sent-back': 'agent-prompt',
  'review-rounds': 'round-cap',
  'late-findings': 'round-cap',
  'decision-override': 'decision-authority',
  'deny-hot-spot': 'deny-rule',
  'fix-recurred': 'lesson-triage',
  'cost-rise': 'cost',
  'price-fallback': 'prices',
  'price-stale': 'prices',
  'top-doc': 'split-doc',
  'never-read': 'split-doc',
  'lesson-backlog': 'lesson-triage',
};
// The view lists this many docs with the most bytes read, and names at most this many tagged docs nobody read.
const TOP_DOCS = 3;
const NAMED_DOCS = 3;

// A problem the plugin already records as an automatic lesson (lesson-signals.mjs) takes that lesson's key and labels,
// so a lesson captured from this report is the same lesson seen again, not a second one.
const labels = ({ tier, kind, target, key }) => ({ tier, kind, target, key });
// The signal that finds each kind of problem a lesson can hold.
const SIGNAL_OF = {
  'always-budget': 'budget', 'tagged-doc': 'budget', redispatch: 'agents', 'sent-back': 'agents', 'review-rounds': 'reviews',
  'late-findings': 'reviews', 'unreviewed-draft': 'drafts', 'deny-hot-spot': 'denies', 'decision-override': 'decisions', 'cost-rise': 'cost', 'top-doc': 'docs',
  'never-read': 'docs', 'price-fallback': 'prices', 'price-stale': 'prices',
};

const OK = 'ok';
const PROBLEM = 'problem';
const NOT_ENOUGH = 'not_enough_data';
const UNAVAILABLE = 'unavailable';

const percentOf = (part, whole) => (whole ? (part / whole) * 100 : null);
const sumOf = (list, valueOf) => list.reduce((total, item) => total + (valueOf(item) ?? 0), 0);
// A signal made of parts is a problem when one part is, ok when one part was judged, and not enough data otherwise.
const overall = (statuses) => (statuses.includes(PROBLEM) ? PROBLEM : statuses.includes(OK) ? OK : NOT_ENOUGH);
// A percent as the view prints it: whole, or to a tenth when a whole number would not show that it is over its threshold.
const shown = (percent, threshold) => {
  const whole = Math.round(percent);
  return percent > threshold && whole <= threshold ? Math.round(percent * 10) / 10 : whole;
};

// { thresholds, problems, signals }. `knowledge` is knowledgeOf's { indexed, always, tags }; `reviews` is reviewRounds'
// result, or its { error }; `lessons` is the project's folded inbox, and `pluginLessons` the plugin's, when it is another
// file: a problem whose lesson targets the plugin finds its lesson there. `pluginRepository` is true in a checkout of the
// plugin's own repository, the one place a stale price table is a problem: only its maintainer can read the pages again.
export function summarizeHealth(input) {
  const { config } = input;
  const judged = judge(input);
  const { signals } = judged;
  const problems = sinceResolution(judged.problems, input);
  resolvedCauses(problems, signals, input);
  const order = Object.keys(FIXES);
  // A problem whose `value` is rounded for display ranks by its unrounded `rank`, which the view never shows.
  const ratio = (item) => (item.threshold > 0 ? (item.rank ?? item.value) / item.threshold : (item.rank ?? item.value));
  problems.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || ratio(b) - ratio(a) || String(a.subject).localeCompare(String(b.subject)) ||
    String(a.cause ?? '').localeCompare(String(b.cause ?? '')));
  for (const problem of problems) delete problem.rank;
  const { maxOpen, maxAgeDays } = config.lessons;
  return { thresholds: { health: config.telemetry.health, budgets: config.knowledge.budgets, lessons: { maxOpen, maxAgeDays } }, problems, signals };
}

// Every signal over the rows since `sinceMs`, and the problems they found, unranked.
function judge({ rows, sinceMs = 0, now = Date.now(), knowledge, reviews, lessons = [], config, prices = priceTables(), pluginRepository = false, definedAgents = null }) {
  const limits = config.telemetry.health;
  const problems = [];
  const add = (kind, fields) => problems.push({ kind, fix: FIXES[kind], subject: null, lesson: null, ...fields });
  const signals = {
    budget: budgetSignal(knowledge, config.knowledge.budgets, add),
    docs: docsSignal(rows, sinceMs, knowledge, limits, add),
    agents: agentsSignal(rows, sinceMs, limits, add, { defined: definedAgents }),
    reviews: reviewsSignal(reviews, limits, add),
    drafts: draftsSignal(rows, sinceMs, add),
    denies: deniesSignal(rows, sinceMs, limits, config.telemetry.hookDenies, add),
    decisions: decisionsSignal(rows, sinceMs, limits, add),
    cost: costSignal(rows, sinceMs, limits, add),
    prices: pricesSignal(rows, sinceMs, now, { tables: prices, pluginRepository }, add),
    lessons: lessonsSignal(lessons, sinceMs, now, config.lessons, add),
  };
  return { problems, signals };
}

// The project's and the plugin's folded inboxes; a problem whose lesson targets the plugin reads the second.
const inboxesOf = (input) => ({ project: input.lessons ?? [], plugin: input.pluginLessons ?? input.lessons ?? [] });
const inboxFor = (inboxes, target) => inboxes[target === 'plugin' ? 'plugin' : 'project'];

// The lesson that holds `key` in `lessons`: the first with the key, or the lesson it was merged into; null for none.
function holderOf(lessons, key) {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  let holder = lessons.find((lesson) => lesson.key === key) ?? null;
  for (let hops = 0; holder?.mergedInto && hops < 100; hops += 1) holder = byId.get(holder.mergedInto) ?? null;
  return holder;
}
const lastResolution = (holder) => (holder?.status === 'resolved' ? holder.resolutions.at(-1) : null);

// Sets each problem's `resolved` and `since_resolution`, both null unless a resolved lesson holds its lesson key, and
// returns the problems kept. `resolved` is that lesson's { id, at, outcome }. `since_resolution` is { n, status }: the
// same problem judged on the rows dated after the resolution alone, so that capturing it reopens the fix only on
// evidence the fix could have changed, never on the failures that led to it. A problem first takes the inbox and key
// that hold its lesson (heldLesson: a sent-back problem's cause's own key, or the old one a lesson holds; for an agent's
// lesson, the inbox an earlier plugin filed it in, formerInbox, while only that one holds it), so a capture joins that lesson, and a later sent-back problem of the same
// agent whose key an earlier one carries is dropped: one a key.
function sinceResolution(problems, input) {
  const inboxes = inboxesOf(input);
  const later = new Map();
  const carried = new Set();
  const kept = [];
  for (const problem of problems) {
    if (problem.lesson) {
      const owners = { defined: input.definedAgents ?? null };
      const { old = null, was = null } = problem.kind === 'sent-back' ? sendBackLesson(problem.cause, problem.subject, owners)
        : problem.kind === 'redispatch' ? formerInbox(problem.subject, owners) : {};
      Object.assign(problem.lesson, heldLesson(inboxes, { ...problem.lesson, old, was }));
    }
    const lessons = inboxFor(inboxes, problem.lesson?.target);
    if (problem.kind === 'sent-back') {
      const carries = JSON.stringify([problem.subject, problem.lesson.key]);
      if (carried.has(carries)) continue;
      carried.add(carries);
    }
    kept.push(problem);
    const holder = problem.lesson && holderOf(lessons, problem.lesson.key);
    const last = lastResolution(holder);
    problem.resolved = last ? { id: holder.id, at: last.at, outcome: last.outcome } : null;
    problem.since_resolution = last ? judgedAfter(problem, Date.parse(last.at), input, later) : null;
  }
  return kept;
}

// A sent-back lesson is judged by the causes its key covers alone, on every run since its resolution, so the verdict
// is the same wherever the window starts and whichever cause leads in it. For any other kind, a resolution before the
// window predates every row, so the problem stands as judged; the reviews cannot be split by time, so after a
// resolution inside the window they are `unavailable`.
function judgedAfter({ kind, subject, sample, lesson }, resolvedMs, input, later) {
  if (!Number.isFinite(resolvedMs)) return { n: null, status: UNAVAILABLE };
  // Strictly after, as an occurrence must be to count against a fix.
  if (kind === 'sent-back') {
    const { n, status } = sentBackSince(input, subject, keyCauses(lesson.key, subject), resolvedMs + 1);
    return { n, status };
  }
  if (resolvedMs < (input.sinceMs ?? 0)) return { n: sample.n, status: PROBLEM };
  if (!later.has(resolvedMs)) later.set(resolvedMs, judge({ ...input, sinceMs: resolvedMs + 1, reviews: null, lessons: [] }));
  const { problems, signals } = later.get(resolvedMs);
  const again = problems.find((item) => item.kind === kind && item.subject === subject);
  if (again) return { n: again.sample.n, status: PROBLEM };
  // Not found again: not enough data or unavailable as the signal says, else judged and within its threshold.
  const signal = signals[SIGNAL_OF[kind]];
  const agent = signal.agents?.find((item) => item.agent_type === subject);
  const part = signal.agents ? (agent?.redispatch ?? { n: 0, status: NOT_ENOUGH }) : { n: signal.sample?.n ?? null, status: signal.status };
  return { n: part.n, status: part.status === NOT_ENOUGH || part.status === UNAVAILABLE ? part.status : OK };
}

// An agent's runs since `fromMs` with a known send-back (sendBackStates), over the whole log and never clamped to the
// window, and those sent back for one of `causes` (sendBackCauses): { n, hit, percent, status }.
function sentBackSince({ rows, config }, agentType, causes, fromMs) {
  const { minSample, sentBackPercent } = config.telemetry.health;
  const stops = rows.filter((row) => row.event === 'stop' && row.agent_type === agentType && Date.parse(row.ts) >= fromMs);
  const ofCause = sendBackCauses(stops);
  const known = [...sendBackStates(stops)].filter(([, state]) => state !== null);
  const hit = known.filter(([run, state]) => state && [...ofCause.get(run)].some((cause) => causes.includes(cause))).length;
  const percent = percentOf(hit, known.length);
  const status = known.length < minSample || percent === null ? NOT_ENOUGH : percent > sentBackPercent ? PROBLEM : OK;
  return { n: known.length, hit, percent, status };
}

// A resolved send-back cause no sent-back problem carries, as when another cause leads the window, is its own problem
// when the runs since its lesson's last resolution put the causes its key covers over sentBackPercent again; one
// problem a held key, named for a cause that sent a run back since.
function resolvedCauses(problems, signals, input) {
  const inboxes = inboxesOf(input);
  const { sentBackPercent } = input.config.telemetry.health;
  for (const { agent_type: agent } of signals.agents.agents) {
    const carried = new Set(problems.filter((item) => item.kind === 'sent-back' && item.subject === agent).map((item) => item.lesson.key));
    for (const cause of Object.keys(SEND_BACK_CAUSES).filter((name) => name !== 'unrecorded')) {
      const lesson = sendBackLesson(cause, agent, { defined: input.definedAgents ?? null });
      const { target, key } = heldLesson(inboxes, lesson);
      const lessons = inboxFor(inboxes, target);
      if (carried.has(key)) continue;
      const holder = holderOf(lessons, key);
      const last = lastResolution(holder);
      const resolvedMs = last ? Date.parse(last.at) : NaN;
      // The problem names a cause that sent a run back since the fix, not merely the first its key covers.
      if (!Number.isFinite(resolvedMs) || !sentBackSince(input, agent, [cause], resolvedMs + 1).hit) continue;
      const covered = keyCauses(key, agent);
      const since = sentBackSince(input, agent, covered, resolvedMs + 1);
      if (since.status !== PROBLEM) continue;
      carried.add(key);
      const percent = shown(since.percent, sentBackPercent);
      const words = covered.filter((name) => name !== 'unrecorded').map((name) => SEND_BACK_CAUSES[name].words).join(', ');
      problems.push({
        kind: 'sent-back', fix: FIXES['sent-back'], subject: agent, cause, value: percent, rank: since.percent, threshold: sentBackPercent,
        sample: { n: since.n, of: 'runs with a known send-back' },
        summary: `${agent}: since its lesson was resolved on ${last.at.slice(0, 10)}, the stop hook sent back ${since.hit} of ${since.n} runs ` +
          `for ${words} (${percent}%), over ${sentBackPercent}%.`,
        lesson: { ...labels(lesson), target, key },
        resolved: { id: holder.id, at: last.at, outcome: last.outcome },
        since_resolution: { n: since.n, status: since.status },
      });
    }
  }
}

// The `always` docs against knowledge.budgets.alwaysBytes and each tagged doc against taggedDocBytes, as on disk now.
function budgetSignal({ indexed, always, tags }, { alwaysBytes, taggedDocBytes }, add) {
  const sample = { n: indexed.length, of: 'indexed docs' };
  const oversized = indexed.filter((doc) => tags[doc.path]?.length && doc.bytes > taggedDocBytes).map((doc) => ({ ...doc, tags: tags[doc.path] }));
  const base = { sample, always_bytes: always.bytes, oversized };
  if (!indexed.length && !always.bytes) return { status: NOT_ENOUGH, ...base };
  const over = always.bytes > alwaysBytes;
  if (over) {
    add('always-budget', {
      value: always.bytes, threshold: alwaysBytes, sample,
      summary: `The always docs are ${always.bytes} bytes, over knowledge.budgets.alwaysBytes (${alwaysBytes}); every session and subagent reads them.`,
      lesson: { tier: 'P2', kind: 'improvement', target: 'project', key: 'health:always-budget' },
    });
  }
  for (const doc of oversized) {
    add('tagged-doc', {
      subject: doc.path, value: doc.bytes, threshold: taggedDocBytes, sample,
      summary: `${doc.path} is ${doc.bytes} bytes, over knowledge.budgets.taggedDocBytes (${taggedDocBytes}); ` +
        `every route to ${doc.tags.join(', ')} reads it whole.`,
      lesson: { tier: 'P2', kind: 'improvement', target: 'project', key: `health:tagged-doc:${doc.path}` },
    });
  }
  return { status: over || oversized.length ? PROBLEM : OK, ...base };
}

// The docs with the most bytes read, and the tagged docs nobody read: a route reaches them and no agent opens them.
function docsSignal(rows, sinceMs, { indexed, tags }, { minSample, topDocPercent }, add) {
  const { docs, totals, never_read: neverRead } = summarizeDocs(rows, { sinceMs, indexed });
  const sample = { n: totals.rows, of: 'agent and session rows that recorded doc reads' };
  const top = docs.slice(0, TOP_DOCS).map((doc) => {
    const share = doc.read_bytes === null ? null : percentOf(doc.read_bytes, totals.read_bytes);
    return { path: doc.path, reads: doc.reads, bytes: doc.bytes, read_bytes: doc.read_bytes, percent: share === null ? null : shown(share, topDocPercent) };
  });
  const unread = neverRead.filter((doc) => tags[doc.path]?.length).map((doc) => doc.path);
  const base = { sample, read_bytes: totals.read_bytes, top, never_read: neverRead.length, never_read_tagged: unread };
  if (sample.n < minSample) return { status: NOT_ENOUGH, ...base };
  const first = docs[0];
  const share = first && first.read_bytes !== null ? percentOf(first.read_bytes, totals.read_bytes) : null;
  // One doc read alone takes all the bytes read, which says nothing about its cost.
  const heavy = docs.length > 1 && share !== null && share > topDocPercent;
  if (heavy) {
    add('top-doc', {
      subject: first.path, value: shown(share, topDocPercent), threshold: topDocPercent, sample,
      summary: `${first.path} takes ${shown(share, topDocPercent)}% of the ${kb(totals.read_bytes)} of knowledge docs read, over ${topDocPercent}%: ` +
        `${first.reads} reads of ${kb(first.bytes)}.`,
      lesson: { tier: 'P2', kind: 'improvement', target: 'project', key: `health:top-doc:${first.path}` },
    });
  }
  if (unread.length) {
    add('never-read', {
      value: unread.length, threshold: 0, sample,
      summary: `${plural(unread.length, 'tagged doc')} never read in ${sample.n} rows with doc reads: ${unread.slice(0, NAMED_DOCS).join(', ')}` +
        `${unread.length > NAMED_DOCS ? `, and ${unread.length - NAMED_DOCS} more` : ''}.`,
      lesson: { tier: 'P3', kind: 'improvement', target: 'project', key: 'health:never-read' },
    });
  }
  return { status: heavy || unread.length ? PROBLEM : OK, ...base };
}

// Per agent type: the share of dispatches that repeat a task, over its dispatches, and the share of runs the stop hook
// sent back, over its runs whose stop rows say so, with `leading`, the cause that sent the most runs back, as
// { cause, runs }, or null. Over sentBackPercent, each cause whose own share is over it too, leading or other recorded
// one, is a problem that names it in `cause` and its summary, takes that cause's lesson (lesson-signals.mjs
// sendBackLesson), and ranks by that share; the agent's combined share stays on the signal. A run that named a missing file before stop rows recorded `sent_back` is unknown: it leaves
// the sample as it leaves the rate, and counts in `unknown`. The shares come from the counts, since summarize() rounds its rates.
function agentsSignal(rows, sinceMs, { minSample, redispatchPercent, sentBackPercent }, add, owners) {
  const rate = (n, count, threshold) => {
    const percent = percentOf(count, n);
    const status = n < minSample || percent === null ? NOT_ENOUGH : percent > threshold ? PROBLEM : OK;
    return { n, percent: percent === null ? null : shown(percent, threshold), status };
  };
  const agents = summarize(rows, { sinceMs }).agents.map((agent) => {
    const redispatch = rate(agent.dispatches, agent.redispatched, redispatchPercent);
    const unknown = agent.runs_without_send_back;
    const [cause, runs] = agent.sent_back_causes[0] ?? [];
    const leading = cause ? { cause, runs } : null;
    const sentBack = { ...rate(agent.runs - unknown, agent.sent_back, sentBackPercent), unknown, leading };
    if (redispatch.status === PROBLEM) {
      add('redispatch', {
        subject: agent.agent_type, value: redispatch.percent, rank: percentOf(agent.redispatched, agent.dispatches), threshold: redispatchPercent, sample: { n: redispatch.n, of: 'dispatches' },
        summary: `${agent.agent_type}: ${redispatch.percent}% of ${redispatch.n} dispatches repeated a task already dispatched in the same session, ` +
          `over ${redispatchPercent}%.`,
        lesson: { tier: 'P2', kind: 'improvement', target: agentOwner(agent.agent_type, owners), key: `health:redispatch:${agent.agent_type}` },
      });
    }
    if (sentBack.status === PROBLEM) {
      const sample = { n: sentBack.n, of: 'runs with a known send-back' };
      // A problem carries its cause's lesson, so its cause's own share qualifies and ranks it: two causes under the
      // threshold whose sum is over it offer no lesson, and the signal alone shows the sum.
      agent.sent_back_causes.forEach(([cause, runs], i) => {
        const share = percentOf(runs, sentBack.n);
        if ((i && cause === 'unrecorded') || !(share > sentBackPercent)) return;
        const percent = shown(share, sentBackPercent);
        const { words, check } = SEND_BACK_CAUSES[cause];
        const from = check ? `, from ${check}` : '';
        add('sent-back', {
          subject: agent.agent_type, cause, value: percent, rank: share, threshold: sentBackPercent, sample,
          summary: i
            ? `${agent.agent_type}: the stop hook sent back ${plural(runs, 'run')} of ${sentBack.n} for ${words}${from} (${percent}%), ` +
              `over ${sentBackPercent}%, while another cause leads.`
            : `${agent.agent_type}: the stop hook sent back ${agent.sent_back} of ${sentBack.n} runs (${sentBack.percent}%); ` +
              `the leading cause, in ${plural(runs, 'run')} (${percent}%), over ${sentBackPercent}%: ${words}${from}.`,
          lesson: labels(sendBackLesson(cause, agent.agent_type, owners)),
        });
      });
    }
    return { agent_type: agent.agent_type, redispatch, sent_back: sentBack };
  });
  return { status: overall(agents.flatMap((agent) => [agent.redispatch.status, agent.sent_back.status])), agents };
}

// The review bot's rounds per reviewed pull request, and its late findings that sat on a line it had already reviewed.
// The average comes from each pull request's rounds, since reviewRounds() rounds its own; the view prints it to the hundredth.
// Why reviews were not read when the caller passed none; any other error is gh's own.
const NOT_READ = 'not read';
// What the text view says for a gh error, which is most often a project with no GitHub remote or a gh that is missing
// or signed out; --json keeps gh's own message.
const GH_UNAVAILABLE = 'gh could not read the pull requests: no GitHub remote, or gh is missing or not signed in (--json has its error)';

function reviewsSignal(reviews, { minSample, reviewRounds, lateFindingPercent }, add) {
  if (!reviews || reviews.error) return { status: UNAVAILABLE, error: reviews?.error ?? NOT_READ };
  const avg = reviews.rounds.length ? sumOf(reviews.rounds, (pr) => pr.rounds) / reviews.rounds.length : null;
  const rounds = { n: reviews.rounds.length, avg, five_or_more: reviews.five_or_more, merged: reviews.merged, truncated: reviews.truncated };
  rounds.status = rounds.n < minSample ? NOT_ENOUGH : avg > reviewRounds ? PROBLEM : OK;
  const share = percentOf(reviews.late_on_seen_line ?? 0, reviews.late_checked ?? 0);
  const late = { n: reviews.late_checked ?? 0, on_seen_line: reviews.late_on_seen_line ?? 0, percent: share === null ? null : shown(share, lateFindingPercent) };
  late.status = late.n < minSample || share === null ? NOT_ENOUGH : share > lateFindingPercent ? PROBLEM : OK;
  if (rounds.status === PROBLEM) {
    add('review-rounds', {
      value: hundredths(avg), threshold: reviewRounds, sample: { n: rounds.n, of: 'reviewed pull requests' },
      summary: `The review bot took ${hundredths(avg)} rounds a pull request on ${rounds.n} reviewed, over ${reviewRounds}; ` +
        `${rounds.five_or_more} needed 5 or more.`,
      lesson: labels(roundLimitSignal({ pr: null, maxRounds: reviewRounds, rounds: null })),
    });
  }
  if (late.status === PROBLEM) {
    add('late-findings', {
      value: late.percent, threshold: lateFindingPercent, sample: { n: late.n, of: 'late findings checked' },
      summary: `${late.on_seen_line} of ${late.n} late findings checked (${late.percent}%) sat on a line the bot had already reviewed, ` +
        `over ${lateFindingPercent}%.`,
      lesson: { tier: 'P2', kind: 'improvement', target: 'project', key: 'health:late-findings' },
    });
  }
  return { status: overall([rounds.status, late.status]), rounds, late };
}

// The sessions that ran the orchestrator or the autopilot skill and opened a draft pull request, and those of them that
// ran no review round: both flows end in a review loop, so each such session skipped it. A count, not a rate, so no
// minimum sample applies; a session row written before it recorded `drafts_opened` is left out. The orchestrator is the
// session's --agent, or the dispatcher of one of its dispatches when it ran as a subagent.
const ORCHESTRATOR = /(?:^|[:-])orchestrator$/u;
const AUTOPILOT = /(?:^|:)autopilot$/u;
const NAMED_SESSIONS = 3;

function draftsSignal(rows, sinceMs, add) {
  const inWindow = rows.filter((row) => Date.parse(row.ts) >= sinceMs);
  const dispatched = new Set(inWindow.filter((row) => row.event === 'dispatch' && ORCHESTRATOR.test(row.dispatcher ?? '')).map((row) => row.session_id));
  const flow = (row) => ORCHESTRATOR.test(row.agent ?? '') || dispatched.has(row.session_id) || (row.skills ?? []).some((name) => AUTOPILOT.test(name));
  const sessions = endedSessions(inWindow).filter((row) => row.drafts_opened > 0 && flow(row));
  const unreviewed = sessions.filter((row) => !row.review_runs).map((row) => row.session_id);
  const sample = { n: sessions.length, of: 'orchestrator or autopilot sessions that opened a draft' };
  const base = { sample, unreviewed };
  if (!sessions.length) return { status: NOT_ENOUGH, ...base };
  if (unreviewed.length) {
    add('unreviewed-draft', {
      value: unreviewed.length, threshold: 0, sample,
      summary: `${unreviewed.length} of ${plural(sessions.length, 'orchestrator or autopilot session')} that opened a draft pull request ` +
        `ran no review round: ${unreviewed.slice(0, NAMED_SESSIONS).join(', ')}` +
        `${unreviewed.length > NAMED_SESSIONS ? `, and ${unreviewed.length - NAMED_SESSIONS} more` : ''}.`,
      lesson: { tier: 'P2', kind: 'bug', target: 'plugin', key: 'health:unreviewed-draft' },
    });
  }
  return { status: unreviewed.length ? PROBLEM : OK, ...base };
}

// The plugin's rules that blocked denyHotSpot calls or more, over the sessions the log saw in the window.
function deniesSignal(rows, sinceMs, { minSample, denyHotSpot }, recorded, add) {
  if (!recorded) return { status: UNAVAILABLE, error: 'telemetry.hookDenies is off' };
  const denies = summarizeDenies(rows, { sinceMs });
  const seen = new Set(rows.filter((row) => row.event !== 'rotate' && Date.parse(row.ts) >= sinceMs && row.session_id).map((row) => row.session_id));
  const sample = { n: seen.size, of: 'sessions' };
  const rules = denies.by_rule.map((rule) => ({ rule: rule.rule, count: rule.count, agents: rule.agents, reason: rule.reasons[0]?.[0] ?? null }));
  const base = { sample, count: denies.count, rules };
  if (sample.n < minSample) return { status: NOT_ENOUGH, ...base };
  const hot = rules.filter((rule) => rule.count >= denyHotSpot);
  for (const rule of hot) {
    const agents = rule.agents.map(([agent, count]) => `${agent} ${count}`).join(', ');
    add('deny-hot-spot', {
      subject: rule.rule, value: rule.count, threshold: denyHotSpot, sample,
      summary: `The ${rule.rule} rule blocked ${rule.count} calls in ${sample.n} sessions, ${denyHotSpot} or more: by ${agents}` +
        `${rule.reason ? `; most often: ${rule.reason}` : '.'}`,
      lesson: labels(denialSignal({ rule: rule.rule })),
    });
  }
  return { status: hot.length ? PROBLEM : OK, ...base };
}

// How often the Human overrode a decision agents made alone: the share of the decisions the Human reviewed that were
// rejected, undone, or changed. A problem when it reaches decisionOverridePercent, over at least decisionMinSample reviewed; its own
// minimum, since a project reviews far fewer decisions than it dispatches agents. One decision counts once, by its last
// answer in the window, and a resolve asked again in a session once, by its key.
function decisionsSignal(rows, sinceMs, { decisionMinSample, decisionOverridePercent }, add) {
  const inWindow = rows.filter((row) => Date.parse(row.ts) >= sinceMs);
  const answers = new Map(inWindow.filter((row) => ['decision_confirmed', 'decision_overridden'].includes(row.event)).map((row) => [row.id ?? Symbol('answer'), row]));
  const reviewed = [...answers.values()];
  const overridden = reviewed.filter((row) => row.event === 'decision_overridden');
  const share = percentOf(overridden.length, reviewed.length);
  const reached = share !== null && share >= decisionOverridePercent;
  // The share as the view prints it: a whole number, or a tenth where rounding up would read as reaching the threshold.
  const percent = share === null ? null : !reached && Math.round(share) >= decisionOverridePercent ? Math.floor(share * 10) / 10 : Math.round(share);
  const sample = { n: reviewed.length, of: 'decisions the Human reviewed' };
  const base = {
    coverage: { source: 'dispatch-log', excludes: ['confined-issue-session-decisions'] },
    sample, overridden: overridden.length, percent, made: latestRows(inWindow, 'decision_made', 'key').length,
    past_pause: latestRows(inWindow.filter((row) => row.past_pause === true), 'decision_made', 'key').length,
    escalated: latestRows(inWindow, 'decision_escalated', 'key').length,
  };
  if (sample.n < decisionMinSample) return { status: NOT_ENOUGH, ...base };
  if (!reached) return { status: OK, ...base };
  const byClass = new Map();
  for (const { class: kind } of overridden) byClass.set(kind, (byClass.get(kind) ?? 0) + 1);
  const [top, topCount] = [...byClass].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0];
  add('decision-override', {
    value: percent, threshold: decisionOverridePercent, sample,
    summary: `The Human overrode ${overridden.length} of ${plural(reviewed.length, 'decision')} agents made alone (${percent}%), at or over ${decisionOverridePercent}%; most often ${top} (${topCount}).`,
    lesson: { tier: 'P2', kind: 'improvement', target: 'project', key: 'health:decision-override' },
  });
  return { status: PROBLEM, ...base };
}

// The cost a session of the newer half of the window's sessions against the older half, in the order they ended, each
// at today's prices (model-prices.mjs rowCostUsd), so a price change moves no half against the other. Only the
// sessions priced at today's tables compare: one that keeps the price it logged (`exact: false`) would read a price
// change as a change in use, so it is left out of the halves, the sample, and the most costly session, and
// `kept_logged` counts it; `sessions` and `cost_usd` are every session's, at the price each figure could take. The
// averages are compared unrounded: rounded to the cent, $0.014 against $0.016 reads as a 100% rise, and $0.004 as nothing.
function costSignal(rows, sinceMs, { minSample, costRisePercent }, add) {
  const summary = summarizeSessions(rows, { sinceMs });
  const ended = endedSessions(rows.filter((row) => row.event === 'session' && Date.parse(row.ts) >= sinceMs))
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  // Repricing can succeed while omitting a model. Only complete estimates belong in either half.
  const repriced = ended.map((row) => ({ row, cost: rowCostUsd(row) })).filter(({ cost }) => cost.exact);
  const comparable = repriced.filter(({ row }) => !unpricedModels([row]).length);
  const half = Math.floor(comparable.length / 2);
  const average = (list) => (list.length ? sumOf(list, ({ cost }) => cost.usd) / list.length : null);
  const older = average(comparable.slice(0, half));
  const newer = average(comparable.slice(half));
  const top = comparable.reduce((best, item) => (!best || item.cost.usd > best.cost.usd ? item : best), null);
  const kept = ended.length - repriced.length;
  const incomplete = repriced.length - comparable.length;
  const base = {
    sample: { n: comparable.length, of: 'sessions priced at today\'s list prices' }, sessions: ended.length, kept_logged: kept,
    incomplete, cost_usd: summary.cost_usd, main_cost_usd: summary.main.cost_usd,
    subagents_cost_usd: summary.subagents.cost_usd, older: { n: half, avg_usd: older }, newer: { n: comparable.length - half, avg_usd: newer },
    change_percent: null, top: top && { session_id: top.row.session_id, ts: top.row.ts, cost_usd: top.cost.usd },
  };
  if (half < minSample || !older) return { status: NOT_ENOUGH, ...base };
  const change = percentOf(newer - older, older);
  base.change_percent = shown(change, costRisePercent);
  if (change <= costRisePercent) return { status: OK, ...base };
  add('cost-rise', {
    value: base.change_percent, threshold: costRisePercent, sample: base.sample,
    summary: `The newer ${plural(base.newer.n, 'session')} cost ${money(newer)} a session against ${money(older)} for the older ${half}, ` +
      `up ${base.change_percent}%, over ${costRisePercent}%; the most costly was ${top.row.session_id} at ${money(top.cost.usd)}` +
      `${kept ? `; ${plural(kept, 'session')} kept the price ${kept === 1 ? 'it' : 'they'} logged, left out` : ''}` +
      `${incomplete ? `; ${incomplete} incomplete estimates left out` : ''}.`,
    lesson: { tier: 'P2', kind: 'improvement', target: null, key: 'health:cost-rise' },
  });
  return { status: PROBLEM, ...base };
}

// The models the window's session and stop rows ran that no price row of their own prices, from the host adapters' tables
// (lib/model-prices.mjs) as they are now, and the tables read more than STALE_DAYS ago. Counts and dates, so no minimum
// sample applies. The tables are the plugin's, so each problem's lesson targets the plugin. A stale table is a problem
// only in the plugin's own repository, whose maintainer reads the pages again; elsewhere the line shows its date, unranked.
function pricesSignal(rows, sinceMs, now, { tables, pluginRepository }, add) {
  const ran = rows.filter((row) => (row.event === 'session' || row.event === 'stop') && Date.parse(row.ts) >= sinceMs);
  const models = [...new Set(ran.flatMap((row) => [...(Array.isArray(row.models) ? row.models : []), ...Object.keys(row.tokens_by_model ?? {})]))].sort();
  const priced = models.map((model) => [model, priceFor(model, tables)]);
  const fallback = priced.filter(([, price]) => price?.fallback).map(([model]) => model);
  const unpriced = unpricedModels(ran, tables);
  const partial = unpriced.filter((model) => priceFor(model, tables));
  const stale = staleTables(now, tables);
  const sample = { n: models.length, of: 'models' };
  if (fallback.length || unpriced.length) {
    const named = [...fallback.map((model) => `${model} (at its family's price)`),
      ...unpriced.map((model) => partial.includes(model) ? `${model} (unsupported cache writes)` : `${model} (unpriced, $0)`)];
    const verb = named.length === 1 ? 'has no price row of its own' : 'have no price row of their own';
    add('price-fallback', {
      value: named.length, threshold: 0, sample,
      summary: partial.length ? `Incomplete pricing in the window: ${named.join(', ')}.` :
        `${plural(named.length, 'model')} in the window ${verb}, so the cost is an estimate: ${named.join(', ')}.`,
      lesson: { tier: 'P3', kind: 'improvement', target: 'plugin', key: 'health:price-fallback' },
    });
  }
  if (stale.length && pluginRepository) {
    add('price-stale', {
      value: stale[0].days, threshold: STALE_DAYS, sample: { n: stale.length, of: 'price tables' },
      summary: `The model prices were last read over ${STALE_DAYS} days ago: ${stale.map((table) => `${table.host} on ${table.read_on}, ${table.days} days`).join('; ')}.`,
      lesson: { tier: 'P3', kind: 'improvement', target: 'plugin', key: 'health:price-stale' },
    });
  }
  const status = fallback.length || unpriced.length || (stale.length && pluginRepository) ? PROBLEM : OK;
  return { status, sample, fallback, unpriced, ...(partial.length && { partial }), stale, stale_ranked: pluginRepository };
}

// The lesson inbox: P1 lessons, the backlog against lessons.maxOpen and lessons.maxAgeDays, and fixes since `sinceMs`
// that recurred. These are counts, not rates, so no minimum sample applies; each is already a lesson.
function lessonsSignal(lessons, sinceMs, now, { maxOpen, maxAgeDays }, add) {
  const { open, fixes } = lessonStats(lessons, { sinceMs, now });
  const recurred = fixes.filter((fix) => fix.recurred);
  const sample = { n: open.count, of: 'open lessons' };
  const base = { sample, p1: open.tiers.P1, tiers: open.tiers, oldest_days: open.oldest_days, fixes: fixes.length, recurred: recurred.map((fix) => fix.id) };
  if (open.tiers.P1) {
    add('p1-lesson', { value: open.tiers.P1, threshold: 0, sample, summary: `${plural(open.tiers.P1, 'P1 lesson')} open: each blocked or lost work.` });
  }
  if (recurred.length) {
    add('fix-recurred', {
      value: recurred.length, threshold: 0, sample: { n: fixes.length, of: 'fixes in the window' },
      summary: `${recurred.length} of ${plural(fixes.length, 'fix', 'fixes')} in the window recurred, so the problem came back: ` +
        `${recurred.map((fix) => fix.id).join(', ')}.`,
    });
  }
  // Each reason as [value, threshold, words]; the problem carries the first one's numbers.
  const reasons = [];
  if (maxOpen && open.count > maxOpen) reasons.push([open.count, maxOpen, `${open.count} open, over lessons.maxOpen (${maxOpen})`]);
  if (maxAgeDays && open.oldest_days > maxAgeDays) {
    reasons.push([open.oldest_days, maxAgeDays, `the oldest is ${open.oldest_days} days old, over lessons.maxAgeDays (${maxAgeDays})`]);
  }
  if (reasons.length) {
    const [[value, threshold]] = reasons;
    add('lesson-backlog', { value, threshold, sample, summary: `The lesson inbox needs triage: ${reasons.map((reason) => reason[2]).join('; ')}.` });
  }
  return { status: open.tiers.P1 || recurred.length || reasons.length ? PROBLEM : OK, ...base };
}

const kb = (bytes) => (bytes === null ? '?' : `${(bytes / 1024).toFixed(1)} KB`);
// To the cent, or to two significant digits under ten cents, so that a cheap session never reads as $0.00.
const money = (usd) => `$${usd > 0 && usd < 0.1 ? Number(usd.toPrecision(2)) : usd.toFixed(2)}`;
const hundredths = (value) => Math.round(value * 100) / 100;
const plural = (count, word, words = `${word}s`) => `${count} ${count === 1 ? word : words}`;
const LABELS = { [OK]: 'ok', [PROBLEM]: 'problem', [NOT_ENOUGH]: 'not enough data', [UNAVAILABLE]: 'unavailable' };
// "n=3 of 5": a sample below the minimum names both.
const n = (count, minSample) => (count < minSample ? `n=${count}, needs ${minSample}` : `n=${count}`);

export function formatHealth({ thresholds, problems, signals }, { file, since, skipped, notes = [], runsWithoutUsage = 0 }) {
  const { minSample } = thresholds.health;
  const lines = [`Harness health, from ${file}, since ${since}${skipped ? ` (${skipped} unreadable rows skipped)` : ''}`, ...notes];
  if (problems.length) {
    lines.push(`Problems, worst first: ${problems.length}`, ...problems.map((item, index) => `  ${index + 1}. ${item.summary} Fix: ${item.fix}.`));
  } else {
    lines.push('Problems: none at these thresholds.');
  }
  lines.push(`Signals; n is the sample, and a signal under ${minSample} (telemetry.health.minSample) is not judged:`);
  const { budget, docs, agents, reviews, drafts, denies, decisions, cost, prices, lessons } = signals;
  const head = (name, signal) => `  ${name}: ${LABELS[signal.status]}`;
  lines.push(`${head('Knowledge budget', budget)}; always docs ${budget.always_bytes} of ${thresholds.budgets.alwaysBytes} bytes, ` +
    `${budget.oversized.length} of ${budget.sample.n} indexed docs tagged and over ${thresholds.budgets.taggedDocBytes} bytes`);
  const topDocs = docs.top.map((doc) => `${doc.path} ${doc.percent === null ? '?' : `${doc.percent}%`}`).join(', ');
  const scope = runsWithoutUsage ? ' in measured rows' : '';
  const unread = runsWithoutUsage && !docs.sample.n
    ? 'doc reads unknown'
    : `${docs.never_read} indexed docs never read${scope}, ${docs.never_read_tagged.length} of them tagged`;
  lines.push(`${head('Doc reads', docs)} (${n(docs.sample.n, minSample)} rows); ` +
    `${topDocs ? `most bytes read: ${topDocs} of ${kb(docs.read_bytes)} (over ${thresholds.health.topDocPercent}% is a problem); ` : ''}` +
    unread);
  const agentLines = agents.agents.map((agent) => {
    const part = (label, judged) => {
      const sample = `${n(judged.n, minSample)}${judged.unknown ? `, ${judged.unknown} unknown` : ''}`;
      const lead = judged.leading ? `; most often ${SEND_BACK_CAUSES[judged.leading.cause].words}` : '';
      return judged.status === NOT_ENOUGH ? `${label} not enough data (${sample})` : `${judged.percent}% ${label} (${sample}${lead})`;
    };
    return `    ${agent.agent_type}: ${part('re-dispatched', agent.redispatch)}, ${part('sent back', agent.sent_back)}`;
  });
  lines.push(`${head('Agents', agents)}${agents.agents.length ? '' : '; no dispatches'} ` +
    `(thresholds: ${thresholds.health.redispatchPercent}% re-dispatched, ${thresholds.health.sentBackPercent}% sent back)`.trimEnd(), ...agentLines);
  if (reviews.status === UNAVAILABLE) lines.push(`${head('Reviews', reviews)}; ${[NOT_READ, NO_BOT].includes(reviews.error) ? reviews.error : GH_UNAVAILABLE}`);
  else {
    const rounds = reviews.rounds.status === NOT_ENOUGH ? `rounds not enough data (${n(reviews.rounds.n, minSample)} reviewed)`
      : `${hundredths(reviews.rounds.avg)} rounds a pull request (n=${reviews.rounds.n} reviewed, threshold ${thresholds.health.reviewRounds})`;
    const late = reviews.late.status === NOT_ENOUGH ? `late findings not enough data (${n(reviews.late.n, minSample)} checked)`
      : `${reviews.late.percent}% of late findings on a line already reviewed (n=${reviews.late.n}, threshold ${thresholds.health.lateFindingPercent}%)`;
    lines.push(`${head('Reviews', reviews)}; ${rounds}; ${late}${reviews.rounds.truncated ? `; only the last ${reviews.rounds.merged} merged, the --prs limit` : ''}`);
  }
  lines.push(drafts.status === NOT_ENOUGH ? `${head('Drafts', drafts)}; no orchestrator or autopilot session opened a draft pull request`
    : `${head('Drafts', drafts)}; ${plural(drafts.sample.n, 'orchestrator or autopilot session')} opened a draft pull request, ` +
      `${drafts.unreviewed.length} with no review round`);
  if (denies.status === UNAVAILABLE) lines.push(`${head('Hook denies', denies)}; ${denies.error}`);
  else {
    const rules = denies.rules.map((rule) => `${rule.rule} ${rule.count}`).join(', ');
    lines.push(`${head('Hook denies', denies)} (${n(denies.sample.n, minSample)} sessions); ${denies.count} blocks${rules ? `: ${rules}` : ''} ` +
      `(${thresholds.health.denyHotSpot} or more by one rule is a hot spot)`);
  }
  const overrides = decisions.status === NOT_ENOUGH ? '' : `${decisions.percent}% overridden, `;
  const past = decisions.past_pause ? ` (${decisions.past_pause} past a domain's pause, under full autonomy)` : '';
  lines.push(`${head('Decisions', decisions)} (${n(decisions.sample.n, thresholds.health.decisionMinSample)} reviewed); ${overrides}${decisions.made} made alone${past}, ` +
    `${decisions.escalated} escalated (${thresholds.health.decisionOverridePercent}% overridden or more is a problem)`);
  lines.push('    Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log.');
  const trend = cost.change_percent === null ? '' : `; ${money(cost.newer.avg_usd)} a session in the newer half against ${money(cost.older.avg_usd)}, ` +
    `${cost.change_percent >= 0 ? 'up' : 'down'} ${Math.abs(cost.change_percent)}% (threshold ${thresholds.health.costRisePercent}%)`;
  const keptLogged = cost.kept_logged ? `, ${cost.kept_logged} of them at the price they logged and left out of the halves` : '';
  const partial = cost.incomplete ? `, ${cost.incomplete} with unpriced usage left out of the halves` : '';
  lines.push(`${head('Session cost', cost)} (${n(cost.older.n, minSample)} sessions a half); ` +
    `${plural(cost.sessions, 'session')}, ${money(cost.cost_usd)}${keptLogged}${partial}${trend}`);
  const without = [...prices.fallback, ...prices.unpriced];
  const listed = without.length ? `: ${without.join(', ')}` : '';
  const dates = prices.stale.map((table) => `${table.host} on ${table.read_on}`).join(', ');
  const owner = prices.stale_ranked ? '' : " (the plugin's to update; not a problem here)";
  const read = prices.stale.length ? `tables read over ${STALE_DAYS} days ago: ${dates}${owner}` : `every table read within ${STALE_DAYS} days`;
  const gap = prices.partial?.length ? 'with incomplete pricing' : 'without a price row of its own';
  lines.push(`${head('Model prices', prices)}; ${plural(prices.sample.n, 'model')} in the window, ${without.length} ${gap}${listed}; ${read}`);
  const oldest = lessons.oldest_days === null ? '' : `, the oldest ${lessons.oldest_days} days`;
  lines.push(`${head('Lessons', lessons)}; ${lessons.sample.n} open, ${lessons.p1} P1${oldest}; ` +
    `${plural(lessons.fixes, 'fix', 'fixes')} in the window, ${lessons.recurred.length} recurred`);
  return lines.join('\n');
}
