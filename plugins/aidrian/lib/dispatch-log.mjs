// The dispatch log: `dispatch-log.jsonl` in the state folder, one row per subagent dispatch, per subagent stop, per
// stop of an agent the host ran for itself, per session end, per block by one of the plugin's own hooks, per answer of `aidrian decisions`, and per residual judge's
// brief issued (review/residual-filed.mjs, review/judge-row.mjs), appended unless config.json `telemetry` turns them off;
// `aidrian report` reads it. A row holds names, counts, durations, costs, and file paths; never a prompt, a command, or
// tool output. docs/dispatch-log.md describes every field. Row keys are snake_case and config.json keys camelCase:
// each layer keeps its own convention.
// This file writes, rotates, and reads the log, and holds what more than one view needs to read its rows.
// dispatch-rows.mjs builds the rows the hooks write; report.mjs is the `aidrian report` command, and report-*.mjs its views.

import { existsSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

import { fileBytes } from './fs.mjs';
import { appendRow, endedSessions, latestRows as latest, LOCKED, readRows, withLocks } from './jsonl.mjs';
import { stateDir } from './project.mjs';

// `config` is the project's config when the caller has it; stateDir reads it otherwise.
// `read` gives each git read that finds the folder its options, such as a hook's bounded `timeout`.
export const logPath = (project, config, read) => path.join(stateDir(project, { config, read }), 'dispatch-log.jsonl');
// The log's previous part, which rotation keeps beside it.
const rotatedPath = (file) => file.replace(/\.jsonl$/u, '.1.jsonl');

// Appends `row`, unless `config.telemetry.enabled` is false, or `unsure()`, asked once the log's folder is found, says that
// folder may be another project's. A log of `telemetry.maxMb` or more rotates first.
export function appendEvent(project, config, row, { unsure = () => false } = {}) {
  if (!config.telemetry.enabled) return;
  const file = logPath(project, config);
  if (unsure()) return;
  rotate(file, config.telemetry.maxMb * 1024 * 1024);
  appendRow(file, row);
}

// Moves a log of `maxBytes` or more to `dispatch-log.1.jsonl`, replacing the one there, and starts the new log with a
// `rotate` row whose `dropped` says whether older rows were lost. One process rotates at a time, holding the log's lock
// (jsonl.mjs withLocks); a process that finds it held appends to whichever log is there, without waiting.
function rotate(file, maxBytes) {
  if ((fileBytes(file) ?? 0) < maxBytes) return;
  try {
    withLocks([file], () => {
      // Another process may have rotated between the size check and the lock.
      if ((fileBytes(file) ?? 0) < maxBytes) return;
      const rotated = rotatedPath(file);
      const dropped = existsSync(rotated);
      renameSync(file, rotated);
      appendRow(file, { event: 'rotate', ts: stamp(Date.now()), session_id: null, dropped });
    }, { waitMs: 0 });
  } catch (error) {
    if (error.code !== LOCKED) throw error;
  }
}

// How many times readLog reads a log that rotates under it.
const READS = 3;

// Every row of the log, its rotated part first: { file, rotated, rows, skipped, torn }. `rotated` is null when there is
// none. `read` as logPath's. A rotation between the two reads would drop every row of the part that moved, so a rotated
// part that changed meanwhile has both read again, with no lock taken and no wait. `torn` is true when it changed on each
// of READS tries: rows may be missing, which a report shows as it is and a proof of what is not there must refuse.
export function readLog(project, config, read) {
  const file = logPath(project, config, read);
  const rotated = rotatedPath(file);
  for (let tries = 1; ; tries += 1) {
    const before = partId(rotated);
    const older = readRows(rotated);
    const newer = readRows(file);
    const torn = partId(rotated) !== before;
    if (torn && tries < READS) continue;
    return { file, rotated: existsSync(rotated) ? rotated : null, rows: [...older.rows, ...newer.rows], skipped: older.skipped + newer.skipped, torn };
  }
}

// What tells one rotated part from the next: its device and inode, size, and times, since a filesystem may give an inode
// again. Null when there is none. The stat is asked for `{ bigint: true }`, so the inode is the whole 64-bit identifier:
// a `Number` holds 53 bits of one exactly, and two parts whose identifiers round to the same `Number` would read as one
// part. The times come with it to the nanosecond, where a `BigInt` stat's `mtimeMs` holds only whole milliseconds: two
// parts of one size written inside a millisecond still differ here.
function partId(file) {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(' ') : null;
}

export const stamp = (now) => new Date(now).toISOString();

// Only an explicit marker distinguishes placeholder zeros from measured or historical zeros.
export const usageMissing = (row) => row?.event === 'stop' && row.usage_missing === true;

export const validTokenCount = value => Number.isSafeInteger(value) && value >= 0;

// Missing transcripts leave zero placeholders. Only an explicit snapshot measures such a run.
export function stopTokens(row) {
  if (usageMissing(row)) return validTokenCount(row.child_token_total) ? row.child_token_total : null;
  const tokens = row.tokens;
  const parts = [tokens?.input, tokens?.output, tokens?.cache_read, tokens?.cache_write];
  if (!parts.every(validTokenCount)) return null;
  const total = parts.reduce((sum, n) => sum + n, 0);
  return validTokenCount(total) ? total : null;
}

// A row's `docs_read` as { path, bytes }. A row written before sizes were logged holds bare paths, of unknown size.
export const docsRead = (row) =>
  (Array.isArray(row.docs_read) ? row.docs_read : []).map((entry) => (typeof entry === 'string' ? { path: entry, bytes: null } : entry));

// Whether each run among `stops` was sent back by the stop hook, for any cause: true, false, or null for unknown, keyed by
// agent_id. A stop row without an agent_id is a run of its own, so it is its own key here as in latestRows. A row says
// so in `sent_back`; a row from before that field is unknown when its `delivered` is `missing`, and was never sent back
// otherwise. A run is sent back when any of its rows was, else unknown when any is.
export function sendBackStates(stops) {
  const runs = new Map();
  for (const row of stops) {
    const key = row.agent_id ?? row;
    const states = [runs.get(key), typeof row.sent_back === 'boolean' ? row.sent_back : row.delivered === 'missing' ? null : false];
    runs.set(key, states.includes(true) ? true : states.includes(null) ? null : false);
  }
  return runs;
}

// Why the stop hook sent a subagent back, as a `stop` row's `sent_back_for` names it, in the order the hook lists them:
// the words the reports use for each, and the check of docs/hooks.md it comes from. `unrecorded` is never written: it
// stands for a run sent back by a row from before `sent_back_for`, or one that names no cause this list holds.
export const SEND_BACK_CAUSES = {
  background: { words: 'background task', check: 'the background check' },
  missing_file: { words: 'missing file', check: 'the delivery check' },
  handoff: { words: 'handoff file', check: 'the delivery check' },
  marker: { words: 'handoff marker', check: 'the marker check' },
  evidence: { words: 'test claim with no run', check: 'the evidence check' },
  unrecorded: { words: 'cause not recorded', check: null },
};
const CAUSE_ORDER = Object.keys(SEND_BACK_CAUSES);

// The causes each run among `stops` was sent back for, over every one of its rows, as a Set keyed as sendBackStates keys
// its runs. A row with `sent_back: true` adds its `sent_back_for`, or `unrecorded` when it names none this file knows.
export function sendBackCauses(stops) {
  const runs = new Map();
  for (const row of stops) {
    const key = row.agent_id ?? row;
    const causes = runs.get(key) ?? new Set();
    if (row.sent_back === true) {
      const named = (Array.isArray(row.sent_back_for) ? row.sent_back_for : [])
        .filter((cause) => cause !== 'unrecorded' && Object.hasOwn(SEND_BACK_CAUSES, cause));
      for (const cause of named.length ? named : ['unrecorded']) causes.add(cause);
    }
    runs.set(key, causes);
  }
  return runs;
}

// The causes of `causeSets`, one Set a run, as [cause, runs] pairs: the most runs first, then in SEND_BACK_CAUSES order.
export const rankCauses = (causeSets) => {
  const counts = new Map();
  for (const causes of causeSets) for (const cause of causes) counts.set(cause, (counts.get(cause) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || CAUSE_ORDER.indexOf(a[0]) - CAUSE_ORDER.indexOf(b[0]));
};

// Dollars as the agents and sessions views print them, to the cent: `$3.08`.
export const money = (usd) => `$${usd.toFixed(2)}`;
// `logged $X` for a cost at today's prices whose rows logged another, as the views print dollars; else ''.
// loggedNote puts it in parentheses, ` (logged $X)`.
export const loggedCost = (usd, logged) => (Number.isFinite(logged) && money(usd) !== money(logged) ? `logged ${money(logged)}` : '');
export const loggedNote = (usd, logged) => (loggedCost(usd, logged) ? ` (${loggedCost(usd, logged)})` : '');

// What a report over `rows` cannot see: { enabled, doc_reads, hook_denies, rows_without_doc_reads, runs_without_send_back,
// rotated_out_before }. `enabled`, `doc_reads`, and `hook_denies` are the switches now. `rows_without_doc_reads` counts
// the stop and session rows since `sinceMs` written while doc reads were off; `runs_without_send_back`, the runs since
// then whose send-back is unknown (sendBackStates). `rotated_out_before` is the oldest row's time when rotation dropped
// older rows and the window starts before it; else null. A time telemetry was off leaves no rows, so no report can see it.
export function coverage(rows, config, { sinceMs = 0 } = {}) {
  const fresh = rows.filter((row) => Date.parse(row.ts) >= sinceMs);
  const stops = latest(fresh, 'stop', 'agent_id');
  const counted = [...stops, ...endedSessions(fresh)];
  const sendBacks = sendBackStates(fresh.filter((row) => row.event === 'stop'));
  const oldest = rows.reduce((min, row) => Math.min(min, Date.parse(row.ts) || Infinity), Infinity);
  const lost = rows.some((row) => row.event === 'rotate' && row.dropped === true);
  return {
    enabled: config.telemetry.enabled,
    doc_reads: config.telemetry.docReads,
    hook_denies: config.telemetry.hookDenies,
    rows_without_doc_reads: counted.filter((row) => row.docs_read === null).length,
    runs_without_usage: counted.filter(usageMissing).length,
    runs_without_tokens: stops.filter(row => stopTokens(row) === null).length,
    runs_without_send_back: [...sendBacks.values()].filter((state) => state === null).length,
    rotated_out_before: lost && oldest > sinceMs && oldest !== Infinity ? new Date(oldest).toISOString() : null,
  };
}

// The lines that tell a reader the report is incomplete, and why. `docReads: false` leaves out the doc-read lines, for a
// view that shows no doc reads; `hookDenies: true` adds the hook-deny line, and `sendBacks: true` the send-back line, for
// the view that shows them.
export function coverageLines(cover, { docReads = true, hookDenies = false, sendBacks = false } = {}) {
  const lines = [];
  if (docReads && cover.runs_without_usage) {
    const n = cover.runs_without_usage;
    lines.push(`Partial: usage unknown for ${n} agent run${n === 1 ? '' : 's'} without transcripts: cost, requests, tool calls and doc reads.`);
  }
  if (docReads && cover.runs_without_tokens) {
    const n = cover.runs_without_tokens;
    lines.push(`Partial: tokens unknown for ${n} agent run${n === 1 ? '' : 's'}.`);
  }
  if (!cover.enabled) lines.push('Telemetry is off (telemetry.enabled is false): the hooks write no rows, so this shows only older ones.');
  else {
    if (docReads && !cover.doc_reads) lines.push('Doc reads are off (telemetry.docReads is false): new rows do not record them.');
    if (hookDenies && !cover.hook_denies) lines.push('Hook denies are off (telemetry.hookDenies is false): the hooks still block, and log no hook_deny rows.');
  }
  if (docReads && cover.rows_without_doc_reads) {
    lines.push(`Partial: ${cover.rows_without_doc_reads} agent and session rows in the window were written with doc reads off.`);
  }
  if (sendBacks && cover.runs_without_send_back) {
    lines.push(
      `Partial: ${cover.runs_without_send_back} agent runs named a missing file before stop rows recorded send-backs; ` +
        'the share sent back leaves them out.',
    );
  }
  if (cover.rotated_out_before) {
    lines.push(`Partial: the log starts at ${cover.rotated_out_before}; older rows were rotated out at telemetry.maxMb.`);
  }
  return lines;
}
