// checks-removed: the recorded figure moved out of the marker into its own file, so the withoutShown cases and the
// strip-before-decide case went with the step they proved; the race case below shows the decision's marker untouched.
// The figure's idle ordering, and its case, were removed for last-write-wins: the next idle corrects a stale figure.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULTS, loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { firstCallOf } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';
import { findProject, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { RESUME_FILE } from '../plugins/aidrian/lib/resume-tokens.mjs';
import claudeCode from '../plugins/aidrian/lib/hosts/claude-code.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import {
  BRIEF_CALLS, handoffCost, handoffReason, handoffStatus, nextRatio, planApprovedContext, readMarker, RESUME_TOKENS, sampleReminder, sessionUsage, stopReminder, tokenCeiling,
} from '../plugins/aidrian/lib/session-length.mjs';
import { CACHE_READ_MULT, CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, priceFor } from '../plugins/aidrian/lib/model-prices.mjs';

import { hookCall } from './hook-call.mjs';
import { foldUsage, foldedReminder, newUsageFold, sampleUsage, savedFirst, shownPath, shownStatus } from '../plugins/aidrian/lib/session-length.mjs';
import { openTranscript } from '../plugins/aidrian/lib/transcript-lines.mjs';

test('uncached complete-line reminder folds agree with full text including duplicate usage and compactions', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reminder-fold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.jsonl');
  const text = [call('start', 10_000), call('end', 200_000), '{broken', COMPACTION,
    call('end', 210_000), JSON.stringify({ type: 'system', subtype: 'compact_boundary', boundary: 'current' })].join('\r\n');
  writeFileSync(file, text);
  const reader = openTranscript(file);
  const fold = newUsageFold();
  try {
    for (const { line } of reader.forward()) foldUsage(fold, line);
  } finally { reader.close(); }
  for (const mode of ['off', 'ask', 'auto']) {
    const handoff = { ...DEFAULTS.session.handoff, mode, maxTokens: 100_000 };
    for (const marker of [null, '{}', '{"tokens":1,"compactions":0,"lastRatio":2}']) {
      assert.deepEqual(foldedReminder(fold, handoff, marker, {}, true), stopReminder(text, handoff, marker, {}, true));
    }
  }
});

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');
const PLAN_HOOK = path.join(path.dirname(HOOK), 'hook-plan-exit.mjs');
const OPUS = 'claude-opus-5-5';

// One transcript line: an assistant API request whose context is `context` tokens, written to 1-hour cache unless
// `fiveMinute`, or (no id) a plain entry with a timestamp.
let minute = 0;
const call = (id, context, { model = OPUS, fiveMinute = false } = {}) => {
  const write = Math.min(500, context - 1);
  const created = fiveMinute ? { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 } : { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: write };
  const usage = { input_tokens: 1, cache_read_input_tokens: context - 1 - write, cache_creation_input_tokens: write, cache_creation: created, output_tokens: 50 };
  minute += 1;
  return JSON.stringify({ timestamp: new Date(Date.UTC(2026, 10, 3, 9, minute)).toISOString(), message: { id, model, usage } });
};
const COMPACTION = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 210_000 } });

// Two sessions of the same day, by their first and last call: their baselines W and the context C at which the old
// fixed limit reminded them. Both ran on claude-opus-5-5 with 1-hour cache.
const REVIEW_LOOP = { first: 58_676, last: 155_018 };
const DASHBOARD = { first: 59_754, last: 162_185 };
const usageOf = ({ first, last }, extra = {}) => ({ calls: 2, first, last, model: OPUS, oneHourCache: true, compactions: 0, ...extra });

// N as docs/handoff.md writes it, from priceFor and the transcript multiples, with H = `briefCalls`.
function expectedBreakEven({ first, last }, { model = OPUS, write = CACHE_WRITE_1H_MULT, briefCalls = BRIEF_CALLS } = {}) {
  const read = priceFor(model)?.cacheRead ?? CACHE_READ_MULT;
  const fresh = first + RESUME_TOKENS;
  return (write * fresh + 5 * 3000 + briefCalls * read * last) / (read * (last - fresh));
}

test('the cost model reads the first and last call, the last model, 1-hour cache, and the compactions', () => {
  const text = [call('a', 5000), call('a', 5000), 'not json', COMPACTION, call('b', 7000, { model: 'claude-fable-5-1', fiveMinute: true })].join('\n');
  assert.deepEqual(sessionUsage(text), { calls: 2, first: 5000, last: 7000, model: 'claude-fable-5-1', oneHourCache: true, compactions: 1 });
  assert.deepEqual(sessionUsage(''), { calls: 0, first: 0, last: 0, model: null, oneHourCache: false, compactions: 0 });
  assert.equal(sessionUsage(call('a', 5000, { fiveMinute: true })).oneHourCache, false);
});

test('the two sessions the old limit reminded are under the default ratio, and reach it at twice their fresh cost', () => {
  for (const [session, ratio] of [[REVIEW_LOOP, 1.51], [DASHBOARD, 1.56]]) {
    const cost = handoffCost(usageOf(session));
    assert.equal(Number(cost.ratio.toFixed(2)), ratio);
    assert.ok(Math.abs(cost.breakEven - expectedBreakEven(session)) < 1e-9);
    assert.equal(stopReminder([call('w', session.first), call('c', session.last)].join('\n'), DEFAULTS.session.handoff, null), null);
    const due = { ...session, last: 2 * (session.first + RESUME_TOKENS) };
    assert.equal(handoffCost(usageOf(due)).ratio, 2);
    const reminder = stopReminder([call('w', due.first), call('c', due.last)].join('\n'), DEFAULTS.session.handoff, null);
    assert.match(reminder.reason, new RegExp(`each call costs 2\\.0 times .* about ${Math.round(expectedBreakEven(due))} more model calls`));
  }
});

test('handoff uses the last model’s cache-read rate across providers', () => {
  const cost = (model) => handoffCost(sessionUsage([
    call('a', REVIEW_LOOP.first, { model: 'local/probe', fiveMinute: true }),
    call('b', REVIEW_LOOP.last, { model, fiveMinute: true }),
  ].join('\n')));
  const qualified = cost('anthropic/claude-fable-5-1');
  assert.deepEqual(qualified, cost('claude-fable-5-1'));
  assert.ok(qualified.breakEven > cost('local/probe').breakEven);
});

test('the break-even uses the model cache-read multiple, 0.1 for an unknown model, and the 5-minute write multiple', () => {
  assert.equal(priceFor('claude-fable-5-1').cacheRead, 0.025);
  const fable = usageOf(REVIEW_LOOP, { model: 'claude-fable-5-1' });
  assert.ok(Math.abs(handoffCost(fable).breakEven - expectedBreakEven(REVIEW_LOOP, { model: 'claude-fable-5-1' })) < 1e-9);
  const unknown = handoffCost(usageOf(REVIEW_LOOP, { model: 'some-other-model' })).breakEven;
  const fresh = REVIEW_LOOP.first + RESUME_TOKENS;
  assert.ok(Math.abs(unknown - (2 * fresh + 15_000 + 8 * 0.1 * REVIEW_LOOP.last) / (0.1 * (REVIEW_LOOP.last - fresh))) < 1e-9);
  const fiveMinute = handoffCost(usageOf(REVIEW_LOOP, { oneHourCache: false })).breakEven;
  assert.ok(Math.abs(fiveMinute - expectedBreakEven(REVIEW_LOOP, { write: CACHE_WRITE_5M_MULT })) < 1e-9);
  assert.ok(fiveMinute < handoffCost(usageOf(REVIEW_LOOP)).breakEven, 'a 5-minute cache is cheaper to rebuild');
});

test('the brief-writing calls add H × C / (C − W − B) calls to the break-even', () => {
  const usage = usageOf(DASHBOARD);
  const without = handoffCost(usage, { briefCalls: 0 }).breakEven;
  const fresh = DASHBOARD.first + RESUME_TOKENS;
  assert.ok(Math.abs(handoffCost(usage).breakEven - without - (BRIEF_CALLS * DASHBOARD.last) / (DASHBOARD.last - fresh)) < 1e-9);
  assert.ok(Math.abs(without - expectedBreakEven(DASHBOARD, { briefCalls: 0 })) < 1e-9);
});

test('no usage, or a context no bigger than a fresh session, never fires the cost trigger', () => {
  assert.deepEqual(handoffCost(usageOf(REVIEW_LOOP, { calls: 0 })), { ratio: 0, breakEven: null });
  const small = usageOf({ first: 50_000, last: 94_000 });
  assert.equal(handoffCost(small).breakEven, null);
  const anyRatio = { mode: 'ask', costRatio: 0.5, maxTokens: 0 };
  assert.equal(stopReminder([call('w', 50_000), call('c', 94_000)].join('\n'), anyRatio, null), null);
  assert.equal(stopReminder('', anyRatio, null), null);
});

test('the cost trigger fires first at costRatio, then at twice its last ratio in ask or a step above it in auto; the ceiling doubles', () => {
  assert.deepEqual([0, 2, 2.5].map((last) => nextRatio(2, last)), [2, 4, 5]);
  assert.deepEqual([0, 1.51].map((last) => nextRatio(1.5, last)), [1.5, 3.02]);
  assert.equal(nextRatio(3, 1.2), 3, 'a costRatio raised above twice the last firing holds');
  assert.deepEqual([0, 2, 4.15].map((last) => nextRatio(2, last, 'auto')), [2, 3, 5.15], 'auto comes back in steps');
  assert.equal(nextRatio(3, 2.5, 'auto'), 4.5, 'the step is costRatio − 1');
  assert.equal(nextRatio(1.1, 1.2, 'auto'), 2.2, 'a step of at least one fresh session');
  assert.equal(nextRatio(1.5, 1.6, 'auto'), 2.6, 'a step of at least one fresh session');
  assert.deepEqual([0, 2].map((fired) => tokenCeiling(150_000, fired)), [150_000, 600_000]);
  assert.equal(tokenCeiling(0, 3), 0);
});

test('a marker holds the last cost ratio and the ceiling count; one an older version wrote counts as one firing of each', () => {
  assert.deepEqual(readMarker(null, 2, 2), { lastRatio: 0, tokens: 0, compactions: 0 });
  assert.deepEqual(readMarker('{"lastRatio": 2.5, "tokens": 1, "compactions": 1}\n', 3, 2), { lastRatio: 2.5, tokens: 1, compactions: 1 });
  assert.deepEqual(readMarker('{"ratio": 2, "tokens": 1, "compactions": 1}\n', 3, 2), { lastRatio: 2, tokens: 1, compactions: 1 }, 'a count from v0.28.0 to v0.47.0: a firing at costRatio');
  assert.deepEqual(readMarker('{"ratio": 0, "tokens": 0, "compactions": 0}\n', 0, 2), { lastRatio: 0, tokens: 0, compactions: 0 }, 'a marker from v0.28.0 to v0.47.0 with no cost firing');
  for (const old of ['ask\n', 'remind\n', '1\n', '3\n']) assert.deepEqual(readMarker(old, 2, 2), { lastRatio: 2, tokens: 1, compactions: 2 }, old);
});

test('both modes let the agent judge the handoff not worth it and say nothing; ask asks, auto writes the brief', () => {
  const cost = handoffCost(usageOf({ first: 58_676, last: 215_620 }));
  for (const mode of ['ask', 'auto']) {
    const reason = handoffReason(mode, { cost, next: ['each call costs 3 times what a fresh session\'s would'] });
    assert.match(reason, /^This session is long: each call costs 2\.1 times what it would in a fresh session started from a handoff brief, and a handoff pays back after about 54 more model calls, an estimate\./);
    assert.match(reason, /Judge first whether a handoff is worth it\. It is not when the task is done or nearly done/);
    assert.match(reason, /the work left takes fewer model calls than the handoff needs to pay back/);
    assert.match(reason, /subagent or background job is still running/);
    assert.match(reason, /the user already said to finish here or that they are not watching/);
    assert.match(reason, /end this turn without mentioning this reminder, which comes back once each call costs 3 times what a fresh session's would\./);
  }
  const ask = handoffReason('ask', { cost, next: ['x'] });
  assert.match(ask, /hand off now, or keep going\?/);
  assert.match(ask, /session-handoff skill/);
  const auto = handoffReason('auto', { cost, next: ['x'] });
  assert.match(auto, /run the session-handoff skill now/);
  assert.match(auto, /session-continue skill/);
  assert.doesNotMatch(auto, /keep going/);
});

test('the default is ask, at a cost ratio of 2, with no token ceiling, no continue route, a chain of 3, and measured resume tokens', () => {
  assert.deepEqual(DEFAULTS.session, { handoff: { mode: 'ask', costRatio: 2, maxTokens: 0, continue: 'none', maxChain: 3, resumeTokens: null, models: {} } });
});

function setup(t, session) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-session-length-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'project');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...(session && { session }) }));
  const transcript = path.join(base, 'session.jsonl');
  // The session's first call, its fresh-start baseline: W + B is 102,676.
  writeFileSync(transcript, call('w', REVIEW_LOOP.first));
  let calls = 0;
  const reach = (...contexts) => appendFileSync(transcript, `\n${contexts.map((each) => (each === COMPACTION ? each : call(`c${(calls += 1)}`, each))).join('\n')}`);
  const temp = path.join(base, 'tmp');
  mkdirSync(temp);
  // The stop hook keeps its marker in the hooks' counts folder of its state root, never the temporary folder.
  const state = path.join(base, 'state');
  const counts = path.join(state, 'aidrian', 'hook-counts');
  const marker = path.join(counts, 'aidrian-session-length-abc-123');
  const markers = () => {
    try {
      return readdirSync(counts).filter((name) => name.startsWith('aidrian-session-length-'));
    } catch {
      return [];
    }
  };
  const stop = async (fields, env = {}) => {
    const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 'abc-123', transcript_path: transcript, cwd: dir, stop_hook_active: false, ...fields });
    const { status, stderr } = await hookCall(HOOK, { input, cwd: dir, env: { ...process.env, TMPDIR: temp, XDG_STATE_HOME: state, ...env } });
    return { status, stderr };
  };
  const plan = async (fields = {}, env = {}) => {
    const input = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', transcript_path: transcript, cwd: dir, ...fields });
    const { status, stdout } = await hookCall(PLAN_HOOK, { input, cwd: dir, env: { ...process.env, ...env } });
    assert.equal(status, 0);
    return stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext : '';
  };
  // The same call of either hook as a program, for the script's own entry, its stdin, and its exit status.
  const program = (script, fields) => {
    const input = JSON.stringify({ transcript_path: transcript, cwd: dir, ...fields });
    // process-proof: the other calls here run in process, so only this shows each script's own entry
    return spawnSync(process.execPath, [script], { input, cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: temp, XDG_STATE_HOME: state } });
  };
  // A temporary repository driven with `git -C`: no test sets GIT_DIR.
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8' });
  // `shown` is the figure an OpenCode stop records beside the marker (shownPath), or null when there is none.
  const shownFile = `${marker}.shown`;
  const shown = () => (markers().includes(path.basename(shownFile)) ? JSON.parse(readFileSync(shownFile, 'utf8')) : null);
  return { stop, plan, program, reach, temp, marker, markers, counts: () => JSON.parse(readFileSync(marker, 'utf8')), shown, shownFile, transcript, dir, git };
}

const QUIET = { status: 0, stderr: '' };

test('current context samples require a positive safe count and a bounded opaque boundary or null', () => {
  const handoff = { mode: 'ask', maxTokens: 1 };
  const sample = { tokens: 1, boundary: null };
  for (const tokens of [0, -1, 1.5, '2', true, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(sampleReminder({ ...sample, tokens }, handoff, null), null);
  }
  for (const boundary of [undefined, '', ' ', 'a\nb', 'a\0b', 'x'.repeat(513), 1, {}, []]) {
    assert.equal(sampleReminder({ ...sample, boundary }, handoff, null), null);
  }
  assert.equal(sampleReminder(sample, { ...handoff, maxTokens: 0 }, null), null);
  assert.equal(sampleReminder(sample, { ...handoff, mode: 'off' }, null), null);
  assert.deepEqual(sampleReminder(sample, handoff, null, { capped: true }), { reason: null, marker: { tokens: 1, boundary: null } });
  const route = { route: 'background', how: 'automatic' };
  assert.match(sampleReminder(sample, { ...handoff, mode: 'auto' }, null, route).reason, /goes on with the work in the background/);
});

// One call as the OpenCode reader projects it (opencode-transcript.mjs append): no 1-hour cache split, a provider-named model.
const OPENCODE_MODEL = 'anthropic/claude-opus-5-5';
const projected = (id, context) => JSON.stringify({ type: 'assistant', message: { id, model: OPENCODE_MODEL,
  usage: { input_tokens: 1_000, output_tokens: 50, cache_read_input_tokens: context - 1_500, cache_creation_input_tokens: 500 } } });

test('a sample priced from the first call gives the ratio and break-even a complete read of the same session gives', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 0, resumeTokens: 30_000 };
  const text = [projected('a', 40_000), projected('b', 120_000), projected('c', 210_000)].join('\n');
  const usage = sessionUsage(text);
  const whole = handoffStatus(usage, handoff, null);
  assert.equal(whole.level, 'due');
  const sample = { tokens: 210_000, boundary: null, model: OPENCODE_MODEL };
  const marker = JSON.stringify({ lastRatio: 0, tokens: 0, compactions: 0, first: 40_000 });
  const fallback = sampleReminder(sample, handoff, marker);
  assert.equal(fallback.marker.lastRatio, whole.ratio, 'the same ratio');
  assert.deepEqual(handoffCost({ calls: 1, first: 40_000, last: 210_000, model: OPENCODE_MODEL, oneHourCache: false }, { resumeTokens: 30_000 }),
    { ratio: whole.ratio, breakEven: whole.breakEven }, 'one call from the first to the last is the whole read`s cost');
  assert.equal(fallback.reason, stopReminder(text, handoff, null, {}, true).reason, 'and the same reminder, break-even included');
  assert.match(fallback.reason, /pays back after about \d+ more model calls/);
  // At the break-even's edge the two agree too: B a little under C − W fires, at or over it nothing does.
  for (const resumeTokens of [169_999, 170_000]) {
    const edge = { ...handoff, costRatio: 1, resumeTokens };
    assert.equal(Boolean(sampleReminder(sample, edge, marker)), Boolean(stopReminder(text, edge, null, {}, true)?.reason), `B ${resumeTokens}`);
  }
  assert.ok(sampleReminder(sample, { ...handoff, costRatio: 1, resumeTokens: 169_999 }, marker).reason);
});

test('a first call measured at 0 is a value on both paths: a whole read and a sample agree with W = 0', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 0, resumeTokens: 30_000 };
  const zero = JSON.stringify({ type: 'assistant', message: { id: 'z', model: OPENCODE_MODEL,
    usage: { input_tokens: 0, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  const text = [zero, projected('c', 70_000)].join('\n');
  const whole = stopReminder(text, handoff, null, {}, true);
  assert.equal(whole.marker.first, 0, 'the whole read saves W = 0');
  assert.equal(whole.marker.lastRatio, 70_000 / 30_000);
  const sample = { tokens: 70_000, boundary: null, model: OPENCODE_MODEL };
  for (const [name, priced] of [['saved', sampleReminder(sample, handoff, JSON.stringify({ ...whole.marker, lastRatio: 0 }))], ['sent', sampleReminder({ ...sample, first: 0 }, handoff, null)]]) {
    assert.equal(priced.marker.lastRatio, whole.marker.lastRatio, `${name}: the same ratio`);
    assert.equal(priced.reason, whole.reason, `${name}: the same reminder, break-even included`);
  }
  assert.equal(firstCallOf(`${zero}\n`), 0, 'the bridge reads a first call measured at 0 as 0');
  assert.equal(firstCallOf(''), null, 'and no call as none');
});

test('a sample prices the cost trigger from the saved first, else its own, and with neither only the ceiling applies', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 0 };
  const sample = { tokens: 300_000, boundary: null, model: OPENCODE_MODEL };
  const saved = JSON.stringify({ lastRatio: 0, tokens: 0, compactions: 0, first: 30_000 });
  const fired = sampleReminder(sample, handoff, saved);
  assert.match(fired.reason, /each call costs .* pays back/);
  assert.doesNotMatch(fired.reason, /tokens of context/, 'the ceiling is off');
  assert.equal(fired.marker.first, 30_000);
  // The marker's first wins over the sample's: a far larger first would keep the ratio under costRatio.
  assert.equal(sampleReminder({ ...sample, first: 290_000 }, handoff, saved).marker.lastRatio, fired.marker.lastRatio);
  // A first-page read's first is used for this stop and never saved.
  const own = sampleReminder({ ...sample, first: 30_000 }, handoff, null);
  assert.equal(own.marker.lastRatio, fired.marker.lastRatio);
  assert.equal('first' in own.marker, false, 'a sample never writes first');
  // No first, or one that is no whole number of 0 or more: with the ceiling off, nothing fires and nothing is written.
  for (const first of [undefined, -1, 1.5, '30000', null]) {
    assert.equal(sampleReminder({ ...sample, first }, handoff, null), null, `first ${first}`);
    assert.equal(sampleReminder({ ...sample, first }, handoff, '{"tokens":0}'), null, `first ${first} beside a marker with none`);
    assert.equal(sampleReminder({ ...sample, first, boundary: 'new' }, handoff, null), null, `first ${first}: not even a new boundary is written`);
  }
  assert.equal(sampleReminder({ ...sample, first: 30_000 }, { ...handoff, mode: 'off' }, null), null);
  // The cost trigger backs off as a complete read's does: twice its last firing in ask mode.
  assert.equal(sampleReminder(sample, handoff, JSON.stringify({ ...JSON.parse(saved), lastRatio: fired.marker.lastRatio })), null);
  assert.ok(sampleReminder({ ...sample, tokens: 600_000 }, handoff, JSON.stringify({ ...JSON.parse(saved), lastRatio: fired.marker.lastRatio })).reason);
  // With the ceiling on, a sample with no first still reminds by the ceiling alone.
  assert.doesNotMatch(sampleReminder(sample, { ...handoff, maxTokens: 100_000 }, null).reason, /each call costs/);
});

test('a new boundary resets a sample`s ceiling count and cost backoff, never the saved first', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 0 };
  const marker = JSON.stringify({ boundary: 'old', tokens: 2, lastRatio: 9, first: 30_000 });
  assert.deepEqual(sampleReminder({ tokens: 40_000, boundary: 'new', model: OPENCODE_MODEL }, handoff, marker),
    { marker: { boundary: 'new', tokens: 0, first: 30_000 }, reason: null });
  // The reset backoff lets the cost trigger fire again at costRatio after the compaction.
  assert.ok(sampleReminder({ tokens: 300_000, boundary: 'new', model: OPENCODE_MODEL }, handoff, marker).reason);
  assert.equal(sampleReminder({ tokens: 300_000, boundary: 'old', model: OPENCODE_MODEL }, handoff, marker), null, 'the same boundary keeps the backoff');
  // A whole read across a compaction resets its counts and keeps the saved first.
  const text = [projected('a', 30_000), COMPACTION, projected('b', 40_000)].join('\n');
  assert.deepEqual(stopReminder(text, handoff, JSON.stringify({ tokens: 1, compactions: 0, lastRatio: 9, first: 30_000 }), {}, true),
    { marker: { lastRatio: 0, tokens: 0, compactions: 1, first: 30_000 }, reason: null });
});

test('only a whole read saves the first call`s context, on a host that sends samples, and only when it changed', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 0 };
  const text = [projected('a', 30_000), projected('b', 40_000)].join('\n');
  assert.deepEqual(stopReminder(text, handoff, null, {}, true), { marker: { lastRatio: 0, tokens: 0, compactions: 0, first: 30_000 }, reason: null });
  assert.equal(stopReminder(text, handoff, JSON.stringify({ lastRatio: 0, tokens: 0, compactions: 0, first: 30_000 }), {}, true), null, 'unchanged, no write');
  assert.equal(stopReminder(text, handoff, JSON.stringify({ lastRatio: 0, tokens: 0, compactions: 0, first: 29_000 }), {}, true).marker.first, 30_000);
  assert.equal(stopReminder(text, handoff, null), null, 'a host without samples writes nothing');
  const due = stopReminder([projected('a', 30_000), projected('b', 300_000)].join('\n'), handoff, null, {}, true);
  assert.equal(due.marker.first, 30_000, 'a firing whole read saves it too');
  assert.equal('first' in stopReminder([projected('a', 30_000), projected('b', 300_000)].join('\n'), handoff, null).marker, false);
  assert.equal(savedFirst(JSON.stringify(due.marker)), 30_000);
  for (const text of [null, '', '{', '[]', '{"first":-1}', '{"first":"1"}', '{"first":1.5}']) assert.equal(savedFirst(text), null, String(text));
  assert.equal(savedFirst('{"first":0}'), 0, 'a first call measured at 0 is saved as 0, not as none');
});

const SHOWN = Object.freeze({ ratio: 2.5, breakEven: 12, level: 'due', nextRatio: 2, context: 250_000, ceiling: null, at: '2026-12-31T10:00:00.000Z' });

test('shownStatus is handoffStatus`s figure with its time, read against the marker, and none with no call or no first', () => {
  const handoff = { ...DEFAULTS.session.handoff, mode: 'ask', maxTokens: 100_000, resumeTokens: 30_000 };
  const usage = usageOf({ first: 40_000, last: 150_000 });
  const marker = JSON.stringify({ lastRatio: 2.5, tokens: 1, compactions: 0 });
  const at = '2026-12-31T10:00:00.000Z';
  const { ratio, breakEven, level, nextRatio: next, context, ceiling } = handoffStatus(usage, handoff, marker);
  assert.deepEqual(shownStatus(usage, handoff, marker, at), { ratio, breakEven, level, nextRatio: next, context, ceiling, at });
  assert.deepEqual([level, ceiling, next], ['reminded', 200_000, 5], 'the marker`s firings reach the level, the ceiling and the next ratio');
  assert.equal(shownStatus(usage, handoff, null, at).level, 'ceiling', 'with no marker the same usage is at the ceiling');
  for (const first of [undefined, null, -1, 1.5, '40000']) assert.equal(shownStatus({ ...usage, first }, handoff, marker, at), null, `first ${first}`);
  assert.equal(shownStatus({ ...usage, calls: 0 }, handoff, marker, at), null, 'no call');
  assert.equal(shownStatus({ ...usage, first: 0 }, handoff, marker, at).ratio, 150_000 / 30_000, 'a first measured at 0 is a value');
  // A fresh session that costs nothing, W 0 and B 0: the ratio is unbounded, returned as null and not Infinity, at due.
  const unbounded = shownStatus({ ...usage, first: 0 }, { ...handoff, resumeTokens: 0, maxTokens: 0 }, null, at);
  assert.deepEqual([unbounded.ratio, unbounded.level], [null, 'due']);
  assert.ok(Number.isFinite(unbounded.breakEven));
  // Zero over that zero baseline is no ratio, NaN: no figure is recorded, rather than one that reads as unbounded.
  assert.equal(shownStatus({ ...usage, first: 0, last: 0 }, { ...handoff, resumeTokens: 0, maxTokens: 0 }, null, at), null);
  // A sample's one call prices as sampleReminder priced the firing it recorded.
  const sample = { tokens: 210_000, boundary: null, model: OPENCODE_MODEL };
  const fired = sampleReminder(sample, { ...handoff, maxTokens: 0 }, JSON.stringify({ first: 40_000 }));
  assert.equal(shownStatus({ ...sampleUsage(sample, 40_000), compactions: 0, boundary: null }, handoff, null, at).ratio, fired.marker.lastRatio);
});

test('an OpenCode stop records the figure it priced, a Claude Code stop records none, and a failed record leaves the decision', async (t) => {
  const fields = { opencode: {}, transcript_path: undefined };
  const sample = { tokens: 200_000, boundary: null, model: OPENCODE_MODEL, first: 40_000 };
  const run = setup(t, { handoff: { maxTokens: 0 } });
  const due = await run.stop({ ...fields, context_sample: sample });
  assert.equal(due.status, 2);
  const cost = handoffCost(sampleUsage(sample, 40_000));
  assert.deepEqual([run.shown().ratio, run.shown().breakEven, run.shown().level], [cost.ratio, cost.breakEven, 'reminded'],
    'the decision`s cost, at the level the marker it just wrote gives');
  assert.deepEqual(run.shown().resume, { tokens: RESUME_TOKENS, source: 'default', samples: 0 }, 'and the B it priced with, with its source');
  assert.equal(run.shownFile, shownPath('abc-123', { env: { XDG_STATE_HOME: path.dirname(path.dirname(path.dirname(run.marker))) } }), 'beside the marker');
  assert.deepEqual(run.counts(), { boundary: null, tokens: 0, lastRatio: cost.ratio }, 'the marker holds the decision`s keys alone');
  const claude = setup(t);
  claude.reach(205_352);
  assert.equal((await claude.stop()).status, 2);
  assert.equal(claude.shown(), null, 'a Claude Code stop records no figure');
  // The record's own write fails; the decision's write before it does not.
  const failing = setup(t, { handoff: { maxTokens: 0 } });
  const real = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, ...rest) => {
    if (String(file).includes('.shown')) throw new Error('disk full');
    return real(file, data, ...rest);
  });
  syncBuiltinESMExports();
  let kept;
  try {
    kept = await failing.stop({ ...fields, context_sample: sample });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(kept, due, 'the same send-back');
  assert.deepEqual(failing.counts(), run.counts(), 'and the same decision`s marker');
  assert.equal(failing.shown(), null, 'with no figure');
});

// Two stops of one session can overlap: a quiet one reads the marker, a firing one records a newer decision, then the
// quiet one writes its figure. The figure goes to its own file, so the newer decision is what the marker still holds.
test('a display write after a newer decision leaves the decision`s marker as that decision wrote it', async (t) => {
  const fields = { opencode: {}, transcript_path: undefined };
  const run = setup(t, { handoff: { maxTokens: 0 } });
  assert.deepEqual(await run.stop({ ...fields, usage_lines: projected('w', 40_000) }), QUIET, 'a whole read saves the first');
  const newer = { lastRatio: 3.1, tokens: 2, compactions: 0, first: 40_000, boundary: 'later' };
  const real = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, ...rest) => {
    // The other stop's decision lands between this stop's read of the marker and its figure's write.
    if (String(file).includes('.shown')) real(run.marker, `${JSON.stringify(newer)}\n`);
    return real(file, data, ...rest);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await run.stop({ ...fields, context_sample: { tokens: 60_000, boundary: null, model: OPENCODE_MODEL } }), QUIET);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(run.counts(), newer, 'the firing count, the backoff, the boundary and the saved first stay');
  assert.equal(run.shown().context, 60_000, 'and the figure was still recorded');
});

test('with maxTokens 0 a failed history read still fires the cost trigger from the sample, with the project`s B', async (t) => {
  const fields = { opencode: {}, transcript_path: undefined };
  const sample = { tokens: 200_000, boundary: null, model: OPENCODE_MODEL };
  const run = setup(t, { handoff: { maxTokens: 0 } });
  assert.deepEqual(await run.stop({ ...fields, context_sample: sample }), QUIET, 'no first yet: nothing fires');
  assert.deepEqual(run.markers(), []);
  assert.deepEqual(await run.stop({ ...fields, usage_lines: projected('w', 40_000) }), QUIET, 'a whole read saves the first');
  const due = await run.stop({ ...fields, context_sample: sample });
  assert.equal(due.status, 2, 'W 40,000 and C 200,000: r 2.38 with the default B');
  assert.match(due.stderr, /each call costs 2\.4 times .* pays back after about \d+ more model calls/);
  assert.equal(run.counts().first, 40_000, 'the firing keeps the saved first');
  assert.ok(run.counts().lastRatio > 2);
  // A complete read that fires keeps the first through the hook's second, routed pass too.
  const lines = setup(t, { handoff: { maxTokens: 0 } });
  assert.equal((await lines.stop({ ...fields, usage_lines: [projected('w', 40_000), projected('c', 200_000)].join('\n') })).status, 2);
  assert.equal(lines.counts().first, 40_000);
  // A measured B of 70,000 puts r at 1.82: the sample is priced with the same B a whole read is.
  const measured = setup(t, { handoff: { maxTokens: 0 } });
  const project = findProject(measured.dir);
  const state = stateDir(project, { config: loadConfig(project).config, env: { ...process.env, XDG_STATE_HOME: path.join(measured.temp, '..', 'state') } });
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, RESUME_FILE), JSON.stringify({ samples: [0, 1, 2, 3, 4].map((n) => ({ session: `p-${n}`, tokens: 70_000, at: Date.now() - 1000 })) }));
  assert.deepEqual(await measured.stop({ ...fields, usage_lines: projected('w', 40_000) }), QUIET);
  assert.deepEqual(await measured.stop({ ...fields, context_sample: sample }), QUIET);
  assert.equal((await measured.stop({ ...fields, context_sample: { ...sample, tokens: 230_000 } })).status, 2, 'r 2.09 with that B');
});

test('sample ceilings skip reached doublings and reset only on a new known boundary', async (t) => {
  const { stop, counts } = setup(t, { handoff: { maxTokens: 100_000 } });
  const sample = (tokens, boundary) => stop({ opencode: {}, transcript_path: undefined, context_sample: { tokens, boundary } });
  const first = await sample(100_000, null);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /100k tokens of context.*200k tokens.*hand off now, or keep going/);
  assert.doesNotMatch(first.stderr, /each call costs|pay back/);
  assert.deepEqual(counts(), { tokens: 1, boundary: null });
  assert.deepEqual(await sample(199_999, null), QUIET);
  assert.equal((await sample(200_000, null)).status, 2);
  assert.equal((await sample(100_000, 'first')).status, 2);
  assert.deepEqual(await sample(100_000, 'first'), QUIET);
  assert.deepEqual(await sample(100_000, null), QUIET);
  assert.equal((await sample(450_000, null)).status, 2);
  assert.deepEqual(counts(), { tokens: 3, boundary: 'first' });
  assert.deepEqual(await sample(799_999, 'first'), QUIET);
  assert.deepEqual(await sample(50_000, 'second'), QUIET);
  assert.deepEqual(counts(), { tokens: 0, boundary: 'second' });
  assert.equal((await sample(100_000, null)).status, 2);
  assert.deepEqual(counts(), { tokens: 1, boundary: 'second' });
});

test('switching between history and samples learns each compaction baseline without repeating a reminder', async (t) => {
  const { stop, counts } = setup(t, { handoff: { maxTokens: 100_000 } });
  const fields = { opencode: {}, transcript_path: undefined };
  const sample = boundary => stop({ ...fields, context_sample: { tokens: 100_000, boundary } });
  const history = (n, tokens = 100_000) => stop({ ...fields, usage_lines: `${COMPACTION}\n`.repeat(n) + call('last', tokens) });
  assert.equal((await sample('a')).status, 2);
  assert.deepEqual(await history(1), QUIET);
  assert.equal(counts().compactions, 1);
  assert.equal((await history(1, 200_000)).status, 2);
  assert.equal(counts().boundary, 'a');
  assert.deepEqual(await sample('a'), QUIET);
  assert.equal((await history(2)).status, 2);
  assert.deepEqual(await sample('b'), QUIET);
  assert.equal(counts().boundary, 'b');
  assert.equal((await sample('c')).status, 2);
  assert.deepEqual(await history(3), QUIET);
  assert.equal((await history(4)).status, 2);
});

test('completed IDs distinguish genuine compactions across source changes and quiet history resets persist', async (t) => {
  const { stop, counts } = setup(t, { handoff: { maxTokens: 100_000 } });
  const fields = { opencode: {}, transcript_path: undefined };
  const sample = boundary => stop({ ...fields, context_sample: { tokens: 100_000, boundary } });
  const history = (ids, tokens = 100_000) => stop({ ...fields, usage_lines: [
    ...ids.map(boundary => JSON.stringify({ type: 'system', subtype: 'compact_boundary', boundary })),
    call('last', tokens),
  ].join('\n') });
  assert.equal((await history(['a'])).status, 2);
  assert.deepEqual(await sample('a'), QUIET);
  assert.equal((await sample('b')).status, 2);
  assert.equal((await history(['a', 'b', 'c'])).status, 2);
  assert.deepEqual(await sample('c'), QUIET);
  assert.deepEqual(await history(['a', 'b', 'c', 'd'], 50_000), QUIET);
  assert.equal(counts().tokens, 0);
  assert.equal((await sample(null)).status, 2);
  const legacy = setup(t, { handoff: { maxTokens: 100_000 } });
  assert.equal((await legacy.stop({ ...fields, usage_lines: call('first', 100_000) })).status, 2);
  assert.deepEqual(await legacy.stop({ ...fields, usage_lines: `${COMPACTION}\n${call('next', 50_000)}` }), QUIET);
  assert.equal(legacy.counts().tokens, 0);
});

test('only opted-in settled stops use samples, behind transcripts and complete usage lines', async (t) => {
  const fields = { opencode: {}, transcript_path: undefined, context_sample: { tokens: 300_000, boundary: 'opaque' } };
  const { stop, markers, counts } = setup(t, { handoff: { mode: 'auto', maxTokens: 100_000 } });
  assert.deepEqual(await stop({ ...fields, opencode: undefined }, { CLAUDECODE: '1' }), QUIET);
  assert.deepEqual(await stop({ ...fields, opencode: undefined, turn_id: 'codex' }), QUIET);
  assert.deepEqual(await stop({ ...fields, stop_hook_active: true }), QUIET);
  assert.deepEqual(await stop({ ...fields, stop_hook_active: undefined }), QUIET);
  assert.deepEqual(await stop({ ...fields, context_sample: { tokens: 300_000 } }), QUIET);
  assert.deepEqual(markers(), []);
  // A transcript and complete lines each win over the sample; their quiet read saves only the first call's context.
  const read = setup(t, { handoff: { mode: 'auto', maxTokens: 100_000 } });
  assert.deepEqual(await read.stop({ ...fields, transcript_path: read.transcript }), QUIET);
  assert.deepEqual(read.counts(), { lastRatio: 0, tokens: 0, compactions: 0, first: REVIEW_LOOP.first });
  const lines = setup(t, { handoff: { mode: 'auto', maxTokens: 100_000 } });
  assert.deepEqual(await lines.stop({ ...fields, usage_lines: call('small', 50_000) }), QUIET);
  assert.deepEqual(lines.counts(), { lastRatio: 0, tokens: 0, compactions: 0, first: 50_000 });
  const auto = await stop(fields);
  assert.equal(auto.status, 2);
  assert.match(auto.stderr, /run the session-handoff skill now/);
  assert.doesNotMatch(auto.stderr, /opaque|each call costs/);
  assert.deepEqual(counts(), { tokens: 2, boundary: 'opaque' });
  const off = setup(t, { handoff: { mode: 'off', maxTokens: 100_000 } });
  assert.deepEqual(await off.stop(fields), QUIET);
  assert.deepEqual(off.markers(), []);
});

test('ask mode fires once at the cost ratio with the question, then again only once the ratio doubles', async (t) => {
  const { stop, reach, temp, counts, markers } = setup(t);
  reach(REVIEW_LOOP.last);
  assert.deepEqual(await stop(), QUIET, 'r 1.51 is under the default 2');
  reach(205_352);
  const first = await stop();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^This session is long: each call costs 2\.0 times .* about 59 more model calls.*hand off now, or keep going\?/s);
  assert.match(first.stderr, /comes back once each call costs 4 times/);
  assert.deepEqual(markers(), ['aidrian-session-length-abc-123']);
  assert.deepEqual(readdirSync(temp), [], 'never in the temporary folder');
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 0, compactions: 0 });
  assert.deepEqual(await stop(), QUIET, 'a later turn of the same session, under double');
  assert.equal((await stop({ session_id: 'other' })).status, 2, 'another session counts on its own');
  reach(256_690);
  assert.deepEqual(await stop(), QUIET, 'r 2.5 is under twice the last firing');
  reach(308_028);
  assert.deepEqual(await stop(), QUIET, 'r 3.0 is under twice the last firing');
  reach(410_000);
  assert.deepEqual(await stop(), QUIET, 'r 3.99 is under twice the last firing');
  reach(410_704);
  const again = await stop();
  assert.match(again.stderr, /^This session is long: each call costs 4\.0 times/);
  assert.match(again.stderr, /comes back once each call costs 8 times/);
  assert.deepEqual(counts(), { lastRatio: 4, tokens: 0, compactions: 0 });
});

test('the Stop and the plan hook remind when run as programs, as a host runs them', async (t) => {
  const { program, reach, counts } = setup(t);
  reach(205_352);
  const stop = program(HOOK, { hook_event_name: 'Stop', session_id: 'abc-123', stop_hook_active: false });
  assert.equal(stop.status, 2);
  assert.match(stop.stderr, /^This session is long: each call costs 2\.0 times/);
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 0, compactions: 0 });
  const plan = program(PLAN_HOOK, { hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode' });
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(JSON.parse(plan.stdout).hookSpecificOutput.additionalContext, /^The plan is approved, and each call costs 2\.0 times/);
});

test('a costRatio of 1.5 fires at 1.5 and re-arms at twice the ratio it fired at', async (t) => {
  const { stop, reach, counts } = setup(t, { handoff: { costRatio: 1.5 } });
  reach(REVIEW_LOOP.last);
  assert.match((await stop()).stderr, /each call costs 1\.5 times.*comes back once each call costs 3\.02 times/s);
  assert.deepEqual(counts(), { lastRatio: REVIEW_LOOP.last / 102_676, tokens: 0, compactions: 0 });
  reach(200_000);
  assert.deepEqual(await stop(), QUIET, 'r 1.95');
  reach(205_352);
  assert.deepEqual(await stop(), QUIET, 'r 2.0 is under twice 1.51');
  reach(2 * REVIEW_LOOP.last);
  assert.equal((await stop()).status, 2, 'exactly twice the ratio of the last firing');
  assert.deepEqual(counts(), { lastRatio: (2 * REVIEW_LOOP.last) / 102_676, tokens: 0, compactions: 0 });
});

test('the token ceiling fires on its own, with no cost in its message, and leaves the last cost ratio at 0', async (t) => {
  const { stop, reach, counts } = setup(t, { handoff: { maxTokens: 100_000 } });
  reach(110_000);
  const { status, stderr } = await stop();
  assert.equal(status, 2);
  assert.match(stderr, /^This session is long: 110k tokens of context\. A fresh session started from a handoff brief works from a smaller context\./);
  assert.match(stderr, /comes back once the context reaches 200k tokens\./);
  assert.doesNotMatch(stderr, /times|pays back|fewer model calls/);
  assert.deepEqual(counts(), { lastRatio: 0, tokens: 1, compactions: 0 });
  reach(150_000);
  assert.deepEqual(await stop(), QUIET, 'under twice the ceiling');
  reach(205_352);
  assert.match((await stop()).stderr, /^This session is long: 205k tokens of context, and each call costs 2\.0 times/);
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 2, compactions: 0 });
});

test('a compaction after a firing resets both triggers, so costRatio fires again', async (t) => {
  const { stop, reach, counts } = setup(t, { handoff: { maxTokens: 200_000 } });
  reach(205_352);
  assert.equal((await stop()).status, 2);
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 1, compactions: 0 });
  reach(206_000);
  assert.deepEqual(await stop(), QUIET, 'no compaction: the next thresholds are r 4 and 400k');
  reach(COMPACTION, 205_352);
  assert.equal((await stop()).status, 2);
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 1, compactions: 1 });
  assert.deepEqual(await stop(), QUIET, 'the same compaction resets nothing again');
});

test('a marker an older version wrote counts as one firing of each trigger, the cost one at costRatio', async (t) => {
  for (const old of ['ask\n', '2\n', '{"ratio":1,"tokens":1,"compactions":0}\n']) {
    const { stop, reach, marker, counts } = setup(t, { handoff: { maxTokens: 110_000 } });
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, old);
    reach(205_352);
    assert.deepEqual(await stop(), QUIET, `${JSON.stringify(old)}: r 2.0 is under 4, and 205k under 220k`);
    reach(308_028);
    const ceiling = await stop();
    assert.equal(ceiling.status, 2, `${JSON.stringify(old)}: the ceiling at 220k`);
    assert.doesNotMatch(ceiling.stderr, /times/, `${JSON.stringify(old)}: r 3.0 is under 4, so the ceiling fires alone`);
    assert.deepEqual(counts(), { lastRatio: 2, tokens: 2, compactions: 0 });
    reach(410_704);
    assert.match((await stop()).stderr, /each call costs 4\.0 times/, `${JSON.stringify(old)}: r 4.0`);
    assert.deepEqual(counts(), { lastRatio: 4, tokens: 2, compactions: 0 });
  }
});

test('auto mode, and a legacy "auto" string, send the agent back to write the brief', async (t) => {
  for (const handoff of [{ mode: 'auto' }, 'auto']) {
    const { stop, reach } = setup(t, { handoff });
    reach(205_352);
    const { status, stderr } = await stop();
    assert.equal(status, 2);
    assert.match(stderr, /^This session is long: each call costs 2\.0 times.*Otherwise run the session-handoff skill now/s);
  }
});

test('auto mode comes back one step above its last firing, 2, 3, 4 by default, not at double', async (t) => {
  const { stop, reach, counts } = setup(t, { handoff: { mode: 'auto' } });
  reach(205_352);
  const first = await stop();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /comes back once each call costs 3 times/);
  assert.deepEqual(counts(), { lastRatio: 2, tokens: 0, compactions: 0 });
  reach(308_000);
  assert.deepEqual(await stop(), QUIET, 'r 2.9997 is under one step above 2');
  reach(308_028);
  const again = await stop();
  assert.equal(again.status, 2, 'r 3.0, under twice 2 but one step above it');
  assert.match(again.stderr, /each call costs 3\.0 times.*comes back once each call costs 4 times/s);
  assert.ok(Math.abs(counts().lastRatio - 3) < 1e-9);
});

test('auto mode at a costRatio of 1.1 steps by one fresh session, so a stop shortly after a firing stays quiet', async (t) => {
  const { stop, reach, counts } = setup(t, { handoff: { mode: 'auto', costRatio: 1.1 } });
  reach(REVIEW_LOOP.last);
  assert.match((await stop()).stderr, /each call costs 1\.5 times.*comes back once each call costs 2\.51 times/s);
  assert.equal(counts().lastRatio, REVIEW_LOOP.last / 102_676);
  reach(170_000);
  assert.deepEqual(await stop(), QUIET, 'r 1.66 is past a step of 0.1 but under a step of 1');
  reach(250_000);
  assert.deepEqual(await stop(), QUIET, 'r 2.43');
  reach(257_700);
  assert.match((await stop()).stderr, /each call costs 2\.5 times.*comes back once each call costs 3\.51 times/s);
});

test('nothing happens when off, under costRatio, on the stop it caused, on another host, or outside a project', async (t) => {
  for (const handoff of [{ mode: 'off' }, 'off']) {
    const off = setup(t, { handoff });
    off.reach(400_000);
    assert.deepEqual(await off.stop(), QUIET, `off as ${JSON.stringify(handoff)}`);
    assert.equal(await off.plan(), '', `the plan offer, off as ${JSON.stringify(handoff)}`);
  }
  const { stop, reach, temp, transcript, markers } = setup(t);
  assert.deepEqual(await stop(), QUIET, 'under the default costRatio');
  reach(205_352);
  assert.deepEqual(await stop({ stop_hook_active: true }), QUIET, 'the stop this hook caused');
  assert.deepEqual(await stop({ stop_hook_active: undefined }), QUIET, 'a payload without stop_hook_active');
  assert.deepEqual(await stop({ session_id: '../escape' }), QUIET, 'a session id that is not a plain name');
  assert.deepEqual(await stop({ cwd: temp }), QUIET, 'outside a project');
  writeFileSync(transcript, `${JSON.stringify({ timestamp: '2026-11-03T09:00:00Z' })}\n`);
  assert.deepEqual(await stop(), QUIET, 'a transcript with no Claude Code usage');
  assert.deepEqual(markers(), []);
});

test('SessionEnd deletes the reminder marker the Stop hook wrote for the session', (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), 'aidrian-end-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const session = 'end-marker-1';
  const counts = path.join(temp, 'aidrian', 'hook-counts');
  mkdirSync(counts, { recursive: true });
  writeFileSync(path.join(counts, `aidrian-session-length-${session}`), '{"ratio":1,"tokens":0,"compactions":0}\n');
  writeFileSync(path.join(counts, 'aidrian-session-length-other'), 'remind\n');
  writeFileSync(path.join(counts, `aidrian-session-length-${session}.shown`), '{}\n');
  const end = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-session-end.mjs');
  const env = { ...process.env, TMPDIR: temp, XDG_STATE_HOME: temp };
  spawnSync(process.execPath, [end], { input: JSON.stringify({ session_id: session, cwd: temp }), cwd: temp, env, encoding: 'utf8' });
  assert.deepEqual(readdirSync(counts).filter((name) => name.startsWith('aidrian-session-length-')), ['aidrian-session-length-other']);
});

test('an approved plan offers a handoff from a cost ratio of 1.5, not below; a subagent gets nothing', async (t) => {
  const { plan, reach } = setup(t);
  reach(154_000);
  assert.equal(await plan(), '', 'r 1.4999');
  reach(154_014);
  const offer = await plan();
  assert.match(offer, /^The plan is approved, and each call costs 1\.5 times what it would in a fresh session.*hand off now, or build here\?/s);
  assert.match(offer, /Skip the question when the rest takes a few calls, or when the user already said to finish here or that they are not watching\./);
  assert.equal(await plan({ agent_id: 'sub' }), '', 'a subagent');
  const auto = setup(t, { handoff: { mode: 'auto', costRatio: 3 } });
  auto.reach(205_352);
  assert.match(await auto.plan(), /each call costs 2\.0 times.*run the session-handoff skill.*Build here instead when the rest takes a few calls, or when the user already said to finish here/s);
});

test('with a token ceiling, an approved plan offers a handoff from half of it', async (t) => {
  const { plan, reach } = setup(t, { handoff: { maxTokens: 120_000 } });
  reach(59_999);
  assert.equal(await plan(), '');
  reach(60_000);
  assert.match(await plan(), /^The plan is approved, and this session already carries 60k tokens of context\. /);
  assert.equal(planApprovedContext({ mode: 'ask', costRatio: 2, maxTokens: 0 }, usageOf({ first: 58_676, last: 60_000 })), null, 'no ceiling');
});

test('a firing far past costRatio re-arms at twice its own ratio, so the next turn is not reminded again', () => {
  // A 50k baseline is a 94k fresh session; 300.8k is 3.2 times that, so the cost trigger comes back at 6.4, and it is past three ceilings of 100k.
  const text = [call('w', 50_000), call('c', 300_800)].join('\n');
  const handoff = { ...DEFAULTS.session.handoff, maxTokens: 100_000 };
  const first = stopReminder(text, handoff, null);
  assert.deepEqual(first.marker, { lastRatio: 300_800 / 94_000, tokens: 2, compactions: 0 });
  assert.match(first.reason, /comes back once the context reaches 400k tokens or each call costs 6\.4 times/);
  assert.equal(stopReminder(text, handoff, JSON.stringify(first.marker)), null, 'the next turn at the same size');
});

test('a large jump at the smallest costRatio re-arms at twice the ratio it fired at', () => {
  // A 50k baseline is 94k fresh, and 935.3k is a ratio of 9.95: the cost trigger comes back at 19.9.
  const handoff = { ...DEFAULTS.session.handoff, costRatio: 1.1 };
  const text = [call('w', 50_000), call('c', 935_300)].join('\n');
  const reminder = stopReminder(text, handoff, null);
  assert.equal(reminder.marker.lastRatio, 935_300 / 94_000);
  assert.equal(stopReminder(text, handoff, JSON.stringify(reminder.marker)), null, 'the next turn at the same size');
});

test('a costRatio raised mid-session above twice the last firing holds: no firing below it', () => {
  // A 50k baseline is 94k fresh. The marker's last firing was at 1.2, under an earlier costRatio; costRatio is now 3.
  const handoff = { ...DEFAULTS.session.handoff, costRatio: 3 };
  const marker = JSON.stringify({ lastRatio: 1.2, tokens: 0, compactions: 0 });
  assert.equal(stopReminder([call('w', 50_000), call('c', 235_000)].join('\n'), handoff, marker), null, 'r 2.5 is past twice 1.2 but under 3');
  const fired = stopReminder([call('w', 50_000), call('c', 282_000)].join('\n'), handoff, marker);
  assert.equal(fired.marker.lastRatio, 3);
  assert.match(fired.reason, /comes back once each call costs 6 times/);
});

test('a running job defers only the first firing: from the second it is no reason to wait, on every route, and the skill settles it', () => {
  // A 50k baseline is 94k fresh: 200k is r 2.1, the first firing, and 450k is r 4.8, past both ask's 4.3 and auto's 3.1.
  const DEFERS = /when a subagent or background job is still running and its result comes back to this session/;
  const LATER = /A subagent or background job still running is no reason to wait any more; the session-handoff skill's first step settles it\. /;
  // No route-specific drain: the skill's first step owns what happens to running work.
  const DRAIN = /dispatch no new work|wait for every running|stop any that never ends|no reason to wait any more:/;
  for (const mode of ['ask', 'auto']) {
    const handoff = { ...DEFAULTS.session.handoff, mode };
    const first = stopReminder([call('w', 50_000), call('c', 200_000)].join('\n'), handoff, null);
    assert.match(first.reason, DEFERS, `${mode}: the first firing keeps the exception`);
    assert.doesNotMatch(first.reason, DRAIN, mode);
    const second = stopReminder([call('w', 50_000), call('c', 450_000)].join('\n'), handoff, JSON.stringify(first.marker));
    assert.doesNotMatch(second.reason, DEFERS, `${mode}: the second firing drops it`);
    assert.match(second.reason, LATER, mode);
    assert.doesNotMatch(second.reason, DRAIN, mode);
    assert.match(second.reason, /It is not when the task is done or nearly done, or the work left takes fewer model calls than the handoff needs to pay back, or when the user already said to finish here/, `${mode}: the other cases stay`);
    assert.match(second.reason, /run the session-handoff skill|hand off now, or keep going\?/, mode);
    // A compaction resets the marker, so the next firing is a first again.
    const compacted = [call('w', 50_000), JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), call('c', 300_000)].join('\n');
    assert.match(stopReminder(compacted, handoff, JSON.stringify(first.marker)).reason, DEFERS, `${mode}: after a compaction`);
  }
  // A sample reads the same marker, and the ceiling's count is a firing too.
  const handoff = { ...DEFAULTS.session.handoff, maxTokens: 100_000 };
  const sample = { tokens: 150_000, boundary: null, model: null, first: 50_000 };
  assert.match(sampleReminder(sample, handoff, '{}').reason, DEFERS, 'a sample\'s first firing');
  const later = sampleReminder({ ...sample, tokens: 250_000 }, handoff, JSON.stringify({ tokens: 1 })).reason;
  assert.match(later, LATER, 'a sample\'s second firing');
  assert.doesNotMatch(later, DEFERS, 'a sample\'s second firing');
  // Every route gets the same sentence; the hook does not branch on the route for it.
  const cost = handoffCost(usageOf({ first: 58_676, last: 215_620 }));
  for (const mode of ['ask', 'auto']) {
    for (const route of ['clear', 'background', 'compact', 'none']) {
      const reason = handoffReason(mode, { cost, next: ['x'], route, how: route === 'none' ? null : 'automatic', again: true });
      assert.doesNotMatch(reason, DEFERS, `${mode} ${route}`);
      assert.match(reason, LATER, `${mode} ${route}`);
      assert.doesNotMatch(reason, DRAIN, `${mode} ${route}: no drain wording`);
      assert.equal(reason.match(new RegExp(LATER.source, 'g')).length, 1, `${mode} ${route}: once`);
      const first = handoffReason(mode, { cost, next: ['x'], route, how: route === 'none' ? null : 'automatic' });
      assert.match(first, DEFERS, `${mode} ${route}: the first firing defers`);
      assert.doesNotMatch(first, LATER, `${mode} ${route}: the first firing`);
    }
  }
});

// Today's texts, before any continue route: with no route, or route none, both hooks keep them word for word.
const NOT_WORTH = 'Judge first whether a handoff is worth it. It is not when the task is done or nearly done, or the work left takes fewer model calls than the handoff needs to pay back, when a subagent or background job is still running and its result comes back to this session, or when the user already said to finish here or that they are not watching: then end this turn without mentioning this reminder, which comes back once x. ';
const LONG = 'This session is long: each call costs 2.1 times what it would in a fresh session started from a handoff brief, and a handoff pays back after about 54 more model calls, an estimate. ';
const APPROVED = 'The plan is approved, and each call costs 2.1 times what it would in a fresh session started from a handoff brief, and a handoff pays back after about 54 more model calls, an estimate. Building in a fresh session that reads the plan costs less per turn, and now no worktree, branch, or running agent needs a brief. ';
const TODAY = {
  reminder: {
    ask: `${LONG}${NOT_WORTH}Otherwise end this turn with one short question to the user: hand off now, or keep going? If they choose to hand off, run the session-handoff skill; if they keep going, carry on.`,
    auto: `${LONG}${NOT_WORTH}Otherwise run the session-handoff skill now to write the brief, then tell the user in one line that you wrote it, its path, and that the session-continue skill resumes it.`,
  },
  plan: {
    ask: `${APPROVED}Before the first build step, ask the user one short question: hand off now, or build here? Skip the question when the rest takes a few calls, or when the user already said to finish here or that they are not watching.`,
    auto: `${APPROVED}Before the first build step, run the session-handoff skill to write the brief, then tell the user its path and that the session-continue skill resumes it. Build here instead when the rest takes a few calls, or when the user already said to finish here or that they are not watching.`,
  },
};
const LONG_USAGE = usageOf({ first: 58_676, last: 215_620 });
const HOW = 'do the host step, then any message';

test('with no continue route, or route none, the reminder and the plan offer keep their text word for word', () => {
  const cost = handoffCost(LONG_USAGE);
  for (const mode of ['ask', 'auto']) {
    for (const continuation of [undefined, { route: 'none' }, { route: 'none', how: HOW }]) {
      assert.equal(handoffReason(mode, { cost, next: ['x'], ...continuation }), TODAY.reminder[mode], `${mode} ${JSON.stringify(continuation)}`);
      assert.equal(planApprovedContext({ mode, costRatio: 2, maxTokens: 0 }, LONG_USAGE, continuation), TODAY.plan[mode], `${mode} ${JSON.stringify(continuation)}`);
    }
  }
});

test('with the clear route, auto runs the continue step and ends the turn, and ask names what a yes takes', () => {
  const cost = handoffCost(LONG_USAGE);
  const clear = { route: 'clear', how: HOW };
  const auto = handoffReason('auto', { cost, next: ['x'], ...clear });
  assert.ok(auto.startsWith(`${LONG}${NOT_WORTH}`), 'the reasons a handoff is not worth it stay');
  assert.match(auto, /Otherwise run the session-handoff skill now to write the brief and set up the continuation: its continue step prints what to tell the user\. Say that in one line, then end this turn\.$/);
  assert.doesNotMatch(auto, /resumes it|keep going/);
  const ask = handoffReason('ask', { cost, next: ['x'], ...clear });
  assert.ok(ask.startsWith(`${LONG}${NOT_WORTH}`));
  assert.match(ask, /hand off now, or keep going\? Say in it what a handoff takes from them: do the host step, then any message\. If they choose to hand off, run the session-handoff skill; if they keep going, carry on\.$/);

  const offer = planApprovedContext({ mode: 'auto', costRatio: 2, maxTokens: 0 }, LONG_USAGE, clear);
  assert.ok(offer.startsWith(APPROVED));
  assert.match(offer, /Build here when the rest takes a few calls, or when the user already said to finish here or that they are not watching\. Otherwise, before the first build step, run the session-handoff skill to write the brief and set up the continuation: its continue step prints what to tell the user\. Say that in one line, end this turn, and do not start the build here\.$/);
  const question = planApprovedContext({ mode: 'ask', costRatio: 2, maxTokens: 0 }, LONG_USAGE, clear);
  assert.match(question, /hand off now, or build here\? Say in it what a handoff takes from them: do the host step, then any message\. Skip the question when the rest takes a few calls/);
  assert.equal(planApprovedContext({ mode: 'off', costRatio: 2, maxTokens: 0 }, LONG_USAGE, clear), null, 'off is off');
});

test('with the background route, nothing is typed: auto ends the turn for good, and not watching is no reason to stay; ask still asks someone there', () => {
  const cost = handoffCost(LONG_USAGE);
  const how = claudeCode.capabilities.handoffContinue.steps.background;
  assert.match(how, /^nothing to type\b/u);
  const background = { route: 'background', how };
  const watching = NOT_WORTH.replace(' or that they are not watching', '');
  const auto = handoffReason('auto', { cost, next: ['x'], ...background });
  assert.ok(auto.startsWith(`${LONG}${watching}`), 'a session that starts itself needs nobody watching');
  assert.match(auto, /its continue step prints what to tell the user\. Say that in one line, then end this turn: a new session goes on with the work in the background, and this one does nothing more\.$/u);
  const ask = handoffReason('ask', { cost, next: ['x'], ...background });
  assert.match(ask, /hand off now, or keep going\? Say in it what a handoff takes from them: nothing to type, since a new session starts in the background and resumes from the brief by itself\. /u);
  assert.ok(ask.startsWith(`${LONG}${NOT_WORTH}`), 'ask asks the Human, so a Human who is not watching is still a reason to stay');
  assert.doesNotMatch(`${auto}${ask}`, /\/clear/u);
  assert.doesNotMatch(auto, /not watching/u);

  const offer = planApprovedContext({ mode: 'auto', costRatio: 2, maxTokens: 0 }, LONG_USAGE, background);
  assert.match(offer, /or when the user already said to finish here\. Otherwise, before the first build step, run the session-handoff skill to write the brief and set up the continuation: .* end this turn, and do not start the build here: a new session goes on with the work in the background, and this one does nothing more\.$/u);
  const question = planApprovedContext({ mode: 'ask', costRatio: 2, maxTokens: 0 }, LONG_USAGE, background);
  assert.match(question, /Say in it what a handoff takes from them: nothing to type/u);
  assert.match(question, /or when the user already said to finish here or that they are not watching\.$/u, 'the plan question keeps not watching');
});

test('with the compact route, nothing is typed: auto ends the turn only when the session may compact, and keeps working when nothing compacts; ask still asks someone there', () => {
  const cost = handoffCost(LONG_USAGE);
  const how = opencode.capabilities.handoffContinue.steps.compact;
  assert.match(how, /^nothing to type\b/u);
  const compact = { route: 'compact', how };
  const watching = NOT_WORTH.replace(' or that they are not watching', '');
  const auto = handoffReason('auto', { cost, next: ['x'], ...compact });
  assert.ok(auto.startsWith(`${LONG}${watching}`), 'a compaction needs nobody to start anything, so nobody watching is no reason to stay');
  // The route needs the machine's managed service: the reminder carries the host's step, which says so. A `continue: none`
  // goes to the skill's continue step, which ends the turn on the gate's stop lines (test/handoff-continue.test.mjs), and
  // any other `continue: none` keeps the session working, since nobody resumes an ended turn.
  const ending = (end, stay) => `When it prints \`continue: compact\`, ${end}: ${how}. ` +
    'When it prints `continue: none`, follow that step: it ends this turn when the session may still compact or another session may own the work. ' +
    `On any other \`continue: none\`, nothing compacts this session and nobody resumes the brief: say so in one line, and ${stay}.`;
  assert.ok(auto.endsWith(`its continue step prints what to tell the user. Say that in one line. ${ending('end this turn', 'keep working here, in this turn')}`), auto);
  assert.doesNotMatch(auto, /promise no compaction/u);
  assert.match(how, /a session the machine's managed OpenCode service serves, never one started with --standalone or --server, compacts in place/u);
  assert.doesNotMatch(auto, /a new session|session-continue skill resumes it/u, 'the route is the session going on, not a fresh one');
  const ask = handoffReason('ask', { cost, next: ['x'], ...compact });
  assert.ok(ask.includes(`Say in it what a handoff takes from them: ${how}. `));
  assert.ok(ask.startsWith(`${LONG}${NOT_WORTH}`), 'ask asks the Human, so a Human who is not watching is still a reason to stay');

  const offer = planApprovedContext({ mode: 'auto', costRatio: 2, maxTokens: 0 }, LONG_USAGE, compact);
  assert.match(offer, /or when the user already said to finish here\. Otherwise, before the first build step, run the session-handoff skill to write the brief and set up the continuation: /u);
  assert.ok(offer.endsWith(`Say that in one line. ${ending('end this turn, and do not start the build here', 'start the build here, in this turn')}`), offer);
  assert.doesNotMatch(offer, /promise no compaction/u);
  const question = planApprovedContext({ mode: 'ask', costRatio: 2, maxTokens: 0 }, LONG_USAGE, compact);
  assert.ok(question.includes(`Say in it what a handoff takes from them: ${how}. `));
  assert.match(question, /or when the user already said to finish here or that they are not watching\.$/u, 'the plan question keeps not watching');
  // A route listed with no step is worded as none, as before.
  assert.match(handoffReason('auto', { cost, next: ['x'], route: 'compact', how: null }), /the session-continue skill resumes it\.$/u);
});

test('the Stop hook and the plan hook word the route of the session host, and a host without it gets the none text', async (t) => {
  const CLAUDE = { CLAUDECODE: '1' };
  const how = claudeCode.capabilities.handoffContinue.steps.clear;
  for (const mode of ['ask', 'auto']) {
    const { stop, plan, reach } = setup(t, { handoff: { mode, continue: 'clear' } });
    reach(205_352);
    const clear = (await stop({}, CLAUDE)).stderr;
    assert.match(clear, mode === 'ask' ? /Say in it what a handoff takes from them: / : /its continue step prints what to tell the user/, `${mode}: the Stop hook on Claude Code`);
    if (mode === 'ask') assert.ok(clear.includes(how), 'the phrase comes from the adapter');
    const offer = await plan({}, CLAUDE);
    assert.match(offer, mode === 'ask' ? /Say in it what a handoff takes from them/ : /do not start the build here\.$/, `${mode}: the plan hook on Claude Code`);
    // No host the adapters know: no route, so today's text.
    const other = setup(t, { handoff: { mode, continue: 'clear' } });
    other.reach(205_352);
    assert.doesNotMatch((await other.stop()).stderr, /continue step|takes from them/, `${mode}: an unknown host`);
    assert.doesNotMatch(await other.plan(), /continue step|takes from them/, `${mode}: the plan offer on an unknown host`);
  }
  // A route this host does not list yet falls back to none.
  const compact = setup(t, { handoff: { mode: 'auto', continue: 'compact' } });
  compact.reach(205_352);
  assert.match((await compact.stop({}, CLAUDE)).stderr, /then tell the user in one line that you wrote it, its path, and that the session-continue skill resumes it\.\n$/);
  assert.match(await compact.plan({}, CLAUDE), /tell the user its path and that the session-continue skill resumes it/);
  // Mode auto with no continue is the background route, but only with this machine's switch on and the base branch
  // agreeing: without the switch the hooks word the clear route the gate falls back to.
  const unswitched = setup(t, { handoff: { mode: 'auto' } });
  unswitched.reach(205_352);
  const fellBack = (await unswitched.stop({}, CLAUDE)).stderr;
  assert.match(fellBack, /its continue step prints what to tell the user\. Say that in one line, then end this turn\.\n$/u);
  assert.match(fellBack, /or that they are not watching/u, 'the clear route still needs someone to type');
  // With no state.dir, the store is under the XDG_STATE_HOME this run sets, which is not the one the host's own
  // environment names, so the route falls back to the clear one; a committed state.dir holds the store in place.
  const moved = setup(t, { handoff: { mode: 'auto' } });
  moved.git('init', '-q', '-b', 'main');
  moved.git('add', '.aidrian/config.json');
  moved.git('commit', '-q', '-m', 'config');
  writeFileSync(path.join(moved.dir, '.aidrian.local.json'), JSON.stringify({ handoff: { background: 'on' } }));
  moved.reach(205_352);
  assert.match((await moved.stop({}, CLAUDE)).stderr, /its continue step prints what to tell the user\. Say that in one line, then end this turn\.\n$/u);
  const background = setup(t, { handoff: { mode: 'auto' } });
  writeFileSync(path.join(background.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: path.join(path.dirname(background.dir), 'state') }, session: { handoff: { mode: 'auto' } } }));
  background.git('init', '-q', '-b', 'main');
  background.git('add', '.aidrian/config.json');
  background.git('commit', '-q', '-m', 'config');
  writeFileSync(path.join(background.dir, '.aidrian.local.json'), JSON.stringify({ handoff: { background: 'on' } }));
  background.reach(205_352);
  const automatic = (await background.stop({}, CLAUDE)).stderr;
  assert.match(automatic, /then end this turn: a new session goes on with the work in the background, and this one does nothing more\.\n$/u);
  assert.doesNotMatch(automatic, /not watching/u);
});

// The synthetic transcripts in test/fixtures/transcripts/handoff-*.jsonl, each with the config it is walked at and the
// level each turn ends at in ask mode. Every one starts from a 30k baseline, a 74k fresh session, on claude-opus-5-5.
const FIXTURES = path.resolve(import.meta.dirname, 'fixtures/transcripts');
const HANDOFF_FIXTURES = {
  'handoff-cost': { handoff: { costRatio: 2 }, levels: ['quiet', 'quiet', 'quiet', 'offer', 'due', 'reminded', 'reminded'] },
  'handoff-doubling': { handoff: { costRatio: 2 }, levels: ['quiet', 'offer', 'due', 'reminded', 'due', 'reminded', 'due'] },
  'handoff-compaction': { handoff: { costRatio: 2 }, levels: ['quiet', 'due', 'reminded', 'quiet', 'offer', 'due'] },
  'handoff-ceiling': { handoff: { costRatio: 2, maxTokens: 120_000 }, levels: ['quiet', 'quiet', 'offer', 'ceiling', 'reminded', 'ceiling', 'due'] },
  // The same transcript at a costRatio of 3: the ceiling fires alone at 150k, so the 160k turn is reminded by the token
  // trigger only, while its ratio of 2.16 is still under costRatio.
  'handoff-ceiling at costRatio 3': {
    file: 'handoff-ceiling', handoff: { costRatio: 3, maxTokens: 120_000 }, levels: ['quiet', 'quiet', 'offer', 'ceiling', 'reminded', 'ceiling', 'reminded'],
  },
};
const fileOf = (name) => HANDOFF_FIXTURES[name].file ?? name;

// Each turn of a fixture: the transcript up to its assistant call, a turn's end.
function turnsOf(name) {
  const lines = readFileSync(path.join(FIXTURES, `${name}.jsonl`), 'utf8').trimEnd().split('\n');
  return lines.flatMap((line, index) => (JSON.parse(line).type === 'assistant' ? [lines.slice(0, index + 1).join('\n')] : []));
}

// Walks a fixture as the Stop hook would, feeding the marker each firing returns forward: the status and the reminder of
// each turn.
function walk(name, mode) {
  const handoff = { ...DEFAULTS.session.handoff, ...HANDOFF_FIXTURES[name].handoff, mode };
  let markerText = null;
  return turnsOf(fileOf(name)).map((text) => {
    const status = handoffStatus(sessionUsage(text), handoff, markerText);
    const reminder = stopReminder(text, handoff, markerText);
    if (reminder) markerText = JSON.stringify(reminder.marker);
    return { text, status, reminder, handoff };
  });
}

test('the handoff fixtures cover a cost firing, a doubling, a compaction reset, and a token ceiling', () => {
  assert.deepEqual(readdirSync(FIXTURES).filter((name) => name.startsWith('handoff-')).sort(),
    [...new Set(Object.keys(HANDOFF_FIXTURES).map((name) => `${fileOf(name)}.jsonl`))].sort());
  for (const [name, { levels }] of Object.entries(HANDOFF_FIXTURES)) {
    assert.deepEqual(walk(name, 'ask').map(({ status }) => status.level), levels, name);
  }
});

test('handoffStatus is due or ceiling on exactly the turns the Stop hook reminds, in ask and auto mode', () => {
  for (const name of Object.keys(HANDOFF_FIXTURES)) {
    for (const mode of ['ask', 'auto']) {
      walk(name, mode).forEach(({ status, reminder }, turn) => {
        assert.equal(['due', 'ceiling'].includes(status.level), reminder !== null, `${name} ${mode} turn ${turn + 1}: ${status.level}`);
      });
    }
  }
});

test('handoffStatus is quiet on exactly the turns an approved plan in ask mode offers nothing', () => {
  for (const name of Object.keys(HANDOFF_FIXTURES)) {
    for (const mode of ['ask', 'auto']) {
      walk(name, mode).forEach(({ text, status, handoff }, turn) => {
        const offer = planApprovedContext({ ...handoff, mode: 'ask' }, sessionUsage(text));
        assert.equal(status.level === 'quiet', offer === null, `${name} ${mode} turn ${turn + 1}: ${status.level}`);
      });
    }
  }
});

test('when both triggers fire, handoffStatus is ceiling, and says each fires, with the counts after the compaction reset', () => {
  const both = walk('handoff-ceiling', 'ask')[3];
  assert.equal(both.status.level, 'ceiling');
  assert.deepEqual([both.status.byCost, both.status.byTokens], [true, true]);
  assert.deepEqual(both.reminder.marker, { lastRatio: 150_000 / 74_000, tokens: 1, compactions: 0 });
  const { ratio, breakEven, level, nextRatio: next, context, ceiling, counts } = both.status;
  assert.deepEqual({ ratio, level, next, context, ceiling, counts },
    { ratio: 150_000 / 74_000, level: 'ceiling', next: 2, context: 150_000, ceiling: 120_000, counts: { lastRatio: 0, tokens: 0, compactions: 0 } });
  assert.ok(Math.abs(breakEven - handoffCost(sessionUsage(both.text)).breakEven) < 1e-9);
  assert.equal(handoffStatus(sessionUsage(both.text), { ...both.handoff, maxTokens: 0 }, null).ceiling, null, 'no ceiling when off');
  const reset = walk('handoff-compaction', 'ask')[3];
  const fired = JSON.stringify({ lastRatio: 155_000 / 74_000, tokens: 0, compactions: 0 });
  assert.deepEqual(handoffStatus(sessionUsage(reset.text), reset.handoff, fired).counts, { lastRatio: 0, tokens: 0, compactions: 1 });
  assert.equal(handoffStatus(sessionUsage(reset.text), reset.handoff, fired).level, 'quiet', 'a compaction resets the firing');
});

test('right after a firing, the status read with the marker it returned is reminded, not due', () => {
  for (const [name, turn] of [['handoff-cost', 4], ['handoff-ceiling', 3], ['handoff-ceiling', 5], ['handoff-ceiling at costRatio 3', 3]]) {
    const { text, handoff, reminder } = walk(name, 'ask')[turn];
    assert.ok(reminder, `${name} turn ${turn + 1} fires`);
    const status = handoffStatus(sessionUsage(text), handoff, JSON.stringify(reminder.marker));
    assert.equal(status.level, 'reminded', `${name} turn ${turn + 1}`);
    assert.deepEqual([status.byCost, status.byTokens], [false, false]);
  }
  const usage = sessionUsage(turnsOf('handoff-cost')[4]);
  const legacy = handoffStatus(usage, { ...DEFAULTS.session.handoff, maxTokens: 0 }, 'ask\n');
  assert.equal(legacy.level, 'reminded', 'a legacy marker counts as a cost firing at costRatio');
  assert.equal(handoffStatus({ ...usage, last: 120_000 }, { ...DEFAULTS.session.handoff }, 'ask\n').level, 'offer', 'under costRatio again');
});
