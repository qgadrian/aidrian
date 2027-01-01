import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { accountKey, last, legacyRecent, publish, usageState, windows } from '../aidrian/lib/subscription-cache.mjs';
import { unpricedCost, usage } from './profile-outcomes.mjs';
import { atLaunchDirectory } from './snapshot.mjs';

export const usageThresholds = [40, 60, 85];

export function codexEnabled(options) {
  return options.codexLimits === true || (options.codexLimits !== false && Boolean(options.codexBinary));
}

// Whether this cockpit takes a Claude reading of its own, rather than only mirroring one another client left, for the
// account this process is signed in to. Off unless asked for: taking one reads Claude Code's saved login and sends it to
// api.anthropic.com for the account's usage, and only its fallback runs Claude Code for a reply that costs tokens, which
// is a thing to opt into once rather than to discover.
export function claudeEnabled(options) {
  return options.claudeLimits === true && typeof options.binary === 'string';
}

// Whether to take one now. The reading on display is mirrored from the exchange, and no session of this host can write
// it — the provider starts Claude Code with its hooks off — so without this the row only ever ages. One is taken when
// there is no reading or the one there has gone stale, which is the line the row itself is dated by, and the command
// asked refuses to spend when the reading is fresher than it was told, so a poll that races one wastes nothing.
// The attempt this process has in flight, the moment another may be made, and the account both are for. One cockpit,
// or several in one terminal, ask once between them; and a reading that cost a reply and published nothing is not asked
// for again on the next poll, which is what a Claude mod without its own `shareLimits` produces: a reply spent and
// nothing written. The wait belongs to the account it was bought for: once the signed-in account changes it is reset,
// so the new account's first reading is not held off by the old one's quiet. Tests reset it.
export const claudeAttempt = { taking: null, nextAt: 0, key: null };
export const QUIET_AFTER_NOTHING_MS = 1800000;

// The line under the Claude row when an older aidrian published a reading in the last ten minutes that the keyed
// reader ignores: that publisher files nothing this row can show, and updating it is the fix.
export const LEGACY_LINE = 'A Claude reading from an older aidrian was ignored: update aidrian and aidrian-mod in each Claude Code profile';
// The line under the Claude row while the usage endpoint refused the account's organization its plan: the refresh then
// asks neither the endpoint nor for a reply for a day, so the row says why no reading arrives.
export const NO_PLAN_LINE = 'no plan';

export function refreshDue(limits, now) {
  const taken = (limits ?? []).map(item => item.at).filter(Number.isFinite);
  return taken.length === 0 || now - Math.max(...taken) >= 600000;
}

export function sessionUsage(sessions, id, options, family) {
  if (options.enabled === false) return [];
  const root = sessions.root(id);
  const ids = family ? new Set([root, ...sessions.family(root)]) : new Set([id]);
  const totals = new Map();
  for (const sessionID of ids) {
    const messages = sessions.message.list(sessionID);
    const boundary = sessions.get(sessionID)?.revert?.messageID;
    accumulate(totals, messages, boundary);
  }
  return providerRows(totals, options);
}

export function providerUsage(messages, options, boundary) {
  if (options.enabled === false) return [];
  const totals = new Map();
  accumulate(totals, messages, boundary);
  return providerRows(totals, options);
}

function accumulate(totals, messages, boundary) {
  const end = boundary ? messages.findIndex(m => m.id === boundary) : messages.length;
  for (let i = 0; i < end; i++) {
    const { type, model } = messages[i];
    if (type !== 'assistant' || !model?.providerID) continue;
    const { tokens, cost } = usage(messages[i]);
    const id = model.providerID;
    const row = totals.get(id) ?? { id };
    add(row, 'tokens', tokens, Number.isSafeInteger);
    // A zero buys no comparison here either (profile-outcomes.mjs unpricedCost): it leaves the sum and marks it partial.
    add(row, 'cost', unpricedCost(cost) ? null : cost, Number.isFinite);
    totals.set(id, row);
  }
}

function add(row, key, value, valid) {
  if (value === null) {
    row[`${key}Partial`] = true;
    return;
  }
  // Undefined means no sample yet; null means the sum overflowed.
  if (row[key] === null) return;
  const sum = (row[key] ?? 0) + value;
  row[key] = valid(sum) ? sum : null;
}

function providerRows(totals, options) {
  for (const row of totals.values()) {
    for (const key of ['tokens', 'cost']) {
      row[key] ??= null;
      if (row[key] === null) delete row[`${key}Partial`];
    }
  }
  const always = options.alwaysShowProviders;
  const pins = new Set(Array.isArray(always) ? always : []);
  if (options.codexLimits === true) pins.add('openai');
  // A cockpit that takes its own Claude reading shows it, however the provider list reads.
  if (claudeEnabled(options)) pins.add('anthropic');
  if (always === true) {
    if (codexEnabled(options)) pins.add('openai');
    if (options.shareLimits === true) pins.add('anthropic');
    if (options.goLimits !== false) pins.add('opencode-go');
  }
  for (const id of pins) {
    if (typeof id === 'string' && id && !totals.has(id)) totals.set(id, { id });
  }
  return [...totals.values()];
}

// What a session spent, and nothing else. A token total answers no question this sidebar is asked:
// the account limits below say what is left, and spending says what an API key cost. A provider with
// no priced reply therefore has no label, and its group drops out unless a limit reading holds it.
// The row keeps its counters for every other reader of these totals.
export function usageLabel(row, showNoSessionUsage = true) {
  if (row.discovered || row.tokens === undefined) return showNoSessionUsage ? 'No session usage' : '';
  if (!(row.cost > 0)) return '';
  const spent = row.cost < 0.00005 ? '<$0.0001' : `$${row.cost.toFixed(4)}`;
  const partial = row.costPartial ? ' (partial)' : '';
  return `${spent} spent${partial}`;
}

// How long ago a reading was taken, in the coarsest unit that still says it. A reading from the
// future, which a clock change can leave behind, has no age.
export function ageLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// The age dates the measurement the account answered with, not this sidebar's read of it. For a source read live the
// two are the same moment, but the shared Claude reading is taken by another client and only mirrored here, so its
// label would otherwise claim a read that is minutes old for a measurement that is hours old.
export function readingLabel(age, stale) {
  const prefix = stale ? 'Stale · last' : 'Last';
  return `${prefix} measured ${age} ago`;
}

// A refresh replaces the readings it got and keeps the ones it did not: a source that failed, timed
// out or had nothing to say leaves its last reading on display, where its age tells the reader how
// old it is. `limitRefresh` clears them for a new location, limit setting or enabled source, and
// drops the reading of a source that left the eligible list, since nothing follows it any more.
// The Claude reading is the signed-in account's: a change of account sends the new account's group, empty or not, so
// it takes the old account's place, and the one reading this keeps across polls is never another account's.
export function mergeGroups(previous, next) {
  const kept = previous.filter(group => !next.some(fresh => fresh.id === group.id));
  return [...next, ...kept];
}

// What one source's reading comes to on screen: the windows that still lie ahead, and the age that
// dates them. A reading is dated once it is stale, and at once when no window is left, where the age
// is the only thing left to say the source ever answered. A source that never answered has neither.
export function readingState(limits, now) {
  const answered = limits ?? [];
  const live = answered.filter(item => item.resetsAt > now);
  const read = answered.length ? Math.max(...answered.map(item => item.at)) : undefined;
  if (read === undefined) return { limits: live, stale: false };
  const stale = now - read >= 600000;
  return { limits: live, stale, age: stale || !live.length ? ageLabel(now - read) : undefined };
}

// Every provider row the sidebar shows, and what each one says. A reading ages on screen rather than
// at the next read: the clock ticks every five seconds and nothing asks the account again until the
// next poll, so `readingState` is applied here, on each tick. An enabled source that holds no reading
// at all says so, because an absent measurement is not a zero; a provider with neither spending, a
// window nor an age drops out entirely.
export function providerGroups({ usage, groups, providers, options, showEmpty, loaded, now }) {
  const rows = [
    ...usage.map(row => ({ ...row, discovered: false })),
    ...groups.filter(group => !usage.some(row => row.id === group.id))
      .map(group => ({ id: group.id, tokens: 0, cost: 0, discovered: true })),
  ];
  return rows.map(row => {
    const group = groups.find(item => item.id === row.id);
    const { limits, stale, age } = readingState(group?.limits, now);
    const provider = providers?.find(item => item.id === row.id);
    const name = group ? group.name : provider?.name;
    const configured = row.id === 'openai' && codexEnabled(options)
      || row.id === 'anthropic' && (options.shareLimits || claudeEnabled(options))
      || row.id === 'opencode-go' && options.goLimits !== false;
    // A group that holds no window and no age is no reading either: an account with none of its own, after a change.
    const answered = Boolean(group) && (group.limits.length > 0 || age !== undefined);
    const shown = {
      name: name ?? row.id,
      usage: usageLabel(row, showEmpty && !row.discovered),
      limits,
      unavailable: Boolean(loaded && configured && !answered),
      stale,
      age,
    };
    // Why the Claude account cannot be read, and that an older aidrian wrote a reading nobody reads: each its own line.
    if (group?.problem) shown.problem = group.problem;
    if (group?.legacy) shown.legacy = group.legacy;
    if (group?.noPlan) shown.noPlan = group.noPlan;
    return shown;
  }).filter(group => group.usage || group.limits.length || group.unavailable || group.age || group.problem || group.legacy || group.noPlan);
}

export function windowLabel(kind) {
  if (kind === 'five_hour') return '⏳ 5h';
  if (kind === 'seven_day') return '📅 7d';
}

export function codexWindows(result, now) {
  const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const values = [];
  for (const item of [limits?.primary, limits?.secondary]) {
    if (![300, 10080].includes(item?.windowDurationMins)) continue;
    const kind = item.windowDurationMins === 300 ? 'five_hour' : 'seven_day';
    values.push({ kind, percent: item.usedPercent, resetsAt: item.resetsAt * 1000 });
  }
  return windows(values, now);
}

// Only the documented account read. Keep stdout private and stop the process after the reply.
export function readCodex(binary, signal) {
  return new Promise((resolve, reject) => {
    if (!isAbsolute(binary) || signal.aborted) return reject(new Error('Codex unavailable'));
    const child = spawn(binary, ['app-server'], { cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], signal });
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.once('close', () => {
      clearTimeout(timer);
      reject(new Error('No Codex response'));
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1048576) return child.kill();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        try {
          const message = JSON.parse(line);
          if (message.id === 1 && message.result) {
            send({ method: 'initialized', params: {} });
            send({ id: 2, method: 'account/rateLimits/read', params: {} });
          } else if (message.id === 2 && message.result) {
            resolve(codexWindows(message.result, Date.now()));
            child.kill();
          } else if (message.error) child.kill();
        } catch {
          child.kill();
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'aidrian', version: '1' } } });
  });
}

async function localProject(directory) {
  for (let dir = directory; dir !== dirname(dir); dir = dirname(dir)) {
    try {
      await stat(join(dir, '.git'));
      return dir;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (directory !== await realpath(homedir())) return directory;
}

function isWithin(directory, path) {
  if (!directory) return false;
  const rel = relative(directory, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function findCodex(path = process.env.PATH ?? '', directory = process.cwd()) {
  const project = await localProject(await realpath(directory));
  for (const dir of path.split(delimiter).filter(isAbsolute)) {
    const binary = join(dir, 'codex');
    try {
      const target = await realpath(binary);
      if (isWithin(project, await realpath(dir)) || isWithin(project, target)) continue;
      const info = await stat(target);
      if (!info.isFile() || (info.mode & 0o022) !== 0 || ![0, process.getuid?.()].includes(info.uid)) continue;
      await access(target, constants.X_OK);
      return target;
    } catch {
      // Continue through PATH in the shell's search order.
    }
  }
}

// One reading taken, through the installed command, which finds a checked `claude` and refuses to spend on a reading
// that is already fresh. The reading itself lands in the exchange, where the next poll finds it; what comes back here is
// only whether a reply was spent, which is what decides the wait. A command that spent nothing — no checked `claude`, a
// key that would be billed, a reading it could not read — is a state that can clear on its own, so it buys no wait.
export function refreshClaude(binary, run = spawn) {
  return new Promise((resolve, reject) => {
    if (typeof binary !== 'string' || !isAbsolute(binary)) return reject(new Error('No aidrian command'));
    let child;
    try {
      child = run(binary, ['limits', 'refresh'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 150000 });
    } catch (error) {
      // Thrown where the start is refused outright, which spends nothing either.
      return reject(Object.assign(error, { spent: false }));
    }
    let answer = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      answer += chunk;
      if (answer.length > 65536) child.kill();
    });
    // A command that never started spent nothing, and the state that stopped it — a path that is gone, a mode that
    // refuses — is one an operator repairs and then asks again, so it buys no wait.
    child.once('error', error => reject(Object.assign(error, { spent: false })));
    child.once('close', (code) => {
      if (code === 0) return resolve({ spent: false });
      // Spent unless the command says otherwise. A run killed after the reply and before the answer leaves nothing to
      // read, and reading that as nothing spent would ask for another reply on the next poll, every few minutes.
      let spent = true;
      try {
        spent = JSON.parse(answer.split('\n').filter(Boolean).at(-1) ?? '').spent !== false;
      } catch {
        spent = true;
      }
      reject(Object.assign(new Error(`limits refresh: ${code}`), { spent }));
    });
  });
}

const localSources = { findCodex, readCodex, last, publish, refresh: refreshClaude, account: () => accountKey(process.env), legacyRecent: now => legacyRecent(now), usageState: (key, now) => usageState(key, now) };

// The sources a refresh would read for these ids and settings. A reading from a source that is no
// longer among them answers for a provider this sidebar no longer follows, so it is dropped rather
// than kept and dated.
export function eligibleSources(options, ids) {
  const eligible = new Set();
  if (options.enabled === false) return eligible;
  if (ids.includes('openai') && codexEnabled(options)) eligible.add('openai');
  // `claudeLimits` is enough on its own: a session here records its usage under the provider it ran through, never under
  // `anthropic`, so waiting for that id to appear in the list would wait for ever.
  if (claudeEnabled(options) || (ids.includes('anthropic') && options.shareLimits === true)) eligible.add('anthropic');
  if (options.goLimits !== false) eligible.add('opencode-go');
  return eligible;
}

export async function subscriptions(options, go, signal, ids, sources = localSources) {
  if (options.enabled === false || signal.aborted) return [];
  const eligible = eligibleSources(options, ids);
  const jobs = [];
  if (eligible.has('openai')) jobs.push(async () => {
    const binary = options.codexBinary ?? await sources.findCodex();
    if (!binary || signal.aborted) return { id: 'openai', name: 'OpenAI · Codex', limits: [] };
    const limits = await sources.readCodex(binary, signal);
    signal.throwIfAborted();
    const at = Date.now();
    if (options.shareLimits === true) void sources.publish('openai', limits, at).catch(() => {});
    return { id: 'openai', name: 'OpenAI · Codex', limits: limits.map(item => ({ ...item, at })) };
  });
  // The last reading on disk of the account this process is signed in to, however old: the sidebar shows it with its
  // age rather than nothing, and never another account's. With `claudeLimits` this also takes one when that reading has
  // aged out, since no session of this host can write it; the taking is left running rather than awaited, so the row
  // shows what is there now and the next poll shows what arrives. The group comes back even when it holds nothing, with
  // its key, so `limitRefresh` can tell an account that has no reading from one that was not read.
  if (eligible.has('anthropic')) jobs.push(async () => {
    // The exchange loads the module that reads the account on first use, so its answer can be a promise; an answer
    // given at once is read at once, so a poll still starts every source's read in the same turn.
    const asked = sources.account();
    const { key = null, problem } = typeof asked?.then === 'function' ? await asked : asked;
    signal.throwIfAborted();
    const limits = key ? await sources.last('anthropic', Date.now(), undefined, key) : [];
    const legacy = !limits.length && await sources.legacyRecent(Date.now()) ? LEGACY_LINE : undefined;
    // Read from the account's own state file, the one the refresh writes: a file read, never a request.
    const noPlan = key && sources.usageState && sources.usageState(key, Date.now()).noPlanUntil > Date.now() ? NO_PLAN_LINE : undefined;
    signal.throwIfAborted();
    const at = Date.now();
    if (claudeAttempt.key !== key) Object.assign(claudeAttempt, { nextAt: 0, key });
    if (key && claudeEnabled(options) && claudeAttempt.taking === null && at >= claudeAttempt.nextAt && refreshDue(limits, at)) {
      claudeAttempt.taking = sources.refresh(options.binary)
        .then(() => { if (claudeAttempt.key === key) claudeAttempt.nextAt = 0; })
        // Only a reply that was spent and published nothing buys the wait, and only for the account it was spent on: a
        // command that spent nothing can succeed on the next poll, as soon as whatever stopped it is gone.
        .catch(error => { if (error?.spent !== false && claudeAttempt.key === key) claudeAttempt.nextAt = Date.now() + QUIET_AFTER_NOTHING_MS; })
        .finally(() => { claudeAttempt.taking = null; });
    }
    return { id: 'anthropic', name: 'Anthropic · Claude', key, problem, legacy, noPlan, limits };
  });
  if (eligible.has('opencode-go')) jobs.push(async () => {
    const info = await go();
    signal.throwIfAborted();
    const at = Date.now();
    const limits = windows([{ ...info?.rolling, kind: 'five_hour' }, { ...info?.weekly, kind: 'seven_day' }], at);
    return { id: 'opencode-go', name: 'OpenCode Go', limits: limits.map(item => ({ ...item, at })) };
  });
  // Discovery and cache reads can outlive cancellation. Keep timely groups in source order.
  const groups = [];
  const aborted = Promise.withResolvers();
  signal.addEventListener('abort', aborted.resolve, { once: true });
  const reads = jobs.map(async (job, index) => {
    const group = await job();
    // A source with nothing to say is left out, so the reading before it stays; the Claude group never is (above).
    if (!signal.aborted && (group.limits.length || group.id === 'anthropic')) groups[index] = group;
  });
  await Promise.race([Promise.allSettled(reads), aborted.promise]);
  signal.removeEventListener('abort', aborted.resolve);
  return groups.filter(Boolean);
}

// One owner per mount. Reactive reruns can supply new objects for the same read.
export function limitRefresh(show, go, sources) {
  let previous;
  let stop;
  let readings = [];
  // The Claude account whose reading is on display.
  let shownKey;
  function update(options, revision, location, ids) {
    const local = options.enabled !== false && atLaunchDirectory(location?.directory, location?.workspaceID);
    const codex = codexEnabled(options);
    const binary = codex ? options.codexBinary : undefined;
    // What a reading is about. A change here means every reading answers for a different thing, so
    // they all go. The explicit refresh and the provider list restart a refresh without that: a
    // manual refresh whose read then fails must not empty the sidebar, and a reordered list answers
    // for the same accounts. Only a provider that left the list loses its own reading, below.
    const identity = [local, { ...location }, options.goLimits !== false, codex, binary, options.shareLimits === true,
      claudeEnabled(options), options.binary];
    const inputs = [identity, revision, [...ids]];
    if (isDeepStrictEqual(previous, inputs)) return;
    const invalidated = !isDeepStrictEqual(previous?.[0], identity);
    previous = inputs;
    stop?.();
    if (invalidated) {
      readings = [];
      show([], false);
    } else {
      // The list changed without changing what a reading is about, so only a source that left it
      // loses its reading: nothing else follows that provider any more.
      const eligible = eligibleSources(options, ids);
      const kept = readings.filter(group => eligible.has(group.id));
      if (kept.length !== readings.length) {
        readings = kept;
        show(readings, true);
      }
    }
    if (!local) return;

    // The Claude group of a poll, settled against the account on display. A new account's group is kept even when it
    // holds nothing, so mergeGroups puts it in place of the old account's and a row never shows the old numbers under
    // the new account. The same account with nothing to say leaves its reading on display, as every other source does.
    function accountGroups(groups) {
      const account = groups.find(group => group.id === 'anthropic');
      if (!account) return groups;
      const changed = account.key !== shownKey;
      shownKey = account.key;
      // A line on display that this poll no longer gives, such as the older-aidrian line once its file aged out, goes.
      const shown = readings.find(group => group.id === 'anthropic');
      const cleared = ['problem', 'legacy', 'noPlan'].some(line => shown?.[line] && !account[line]);
      const said = changed || cleared || account.limits.length || account.problem || account.legacy || account.noPlan;
      return said ? groups : groups.filter(group => group !== account);
    }

    const controller = new AbortController();
    let timer;
    stop = () => {
      controller.abort();
      clearTimeout(timer);
    };
    // The launch directory can disappear between polls, and a same-path workspace can replace it.
    function current() {
      if (controller.signal.aborted) return false;
      if (atLaunchDirectory(location?.directory, location?.workspaceID)) return true;
      show([], false);
      return false;
    }
    async function refresh() {
      if (!current()) return;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      const groups = await subscriptions(options, () => go(location, signal), signal, ids, sources);
      // A timeout drops only late sources. A replaced or disposed mount drops the whole batch.
      if (!current()) return;
      readings = mergeGroups(readings, accountGroups(groups));
      show(readings, true);
      if (!controller.signal.aborted) timer = setTimeout(refresh, 120000);
    }
    void refresh();
  }
  return { update, dispose: () => stop?.() };
}

export function countdown(ms) {
  const minutes = Math.ceil(ms / 60000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d${hours % 24}h`;
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
}
