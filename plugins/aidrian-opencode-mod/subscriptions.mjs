import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { publish, recent, windows } from '../aidrian/lib/subscription-cache.mjs';

export const usageThresholds = [40, 60, 85];

export function codexEnabled(options) {
  return options.codexLimits === true || (options.codexLimits !== false && Boolean(options.codexBinary));
}

export function sessionUsage(sessions, id, options, family) {
  const root = sessions.root(id);
  const ids = family ? new Set([root, ...sessions.family(root)]) : new Set([id]);
  const totals = new Map();
  for (const sessionID of ids) {
    const messages = sessions.message.list(sessionID);
    const boundary = sessions.get(sessionID)?.revert?.messageID;
    for (const row of providerUsage(messages, options, boundary)) {
      const current = totals.get(row.id);
      if (!current) totals.set(row.id, row);
      else {
        current.tokens += row.tokens;
        current.cost += row.cost;
      }
    }
  }
  return [...totals.values()];
}

export function providerUsage(messages, options, boundary) {
  const usage = new Map();
  const end = boundary ? messages.findIndex(m => m.id === boundary) : messages.length;
  for (let i = 0; i < end; i++) {
    const { type, model, tokens, cost } = messages[i];
    if (type !== 'assistant' || !model?.providerID) continue;
    const count = tokens ? tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write : 0;
    if (!count && !(cost > 0)) continue;
    const id = model.providerID;
    const row = usage.get(id) ?? { id, tokens: 0, cost: 0 };
    row.tokens += count;
    if (cost > 0) row.cost += cost;
    usage.set(id, row);
  }
  const always = options.alwaysShowProviders;
  const pins = new Set(Array.isArray(always) ? always : []);
  if (options.codexLimits === true) pins.add('openai');
  if (always === true) {
    if (codexEnabled(options)) pins.add('openai');
    if (options.shareLimits === true) pins.add('anthropic');
    if (options.goLimits !== false) pins.add('opencode-go');
  }
  for (const id of pins) {
    if (typeof id === 'string' && id && !usage.has(id)) usage.set(id, { id, tokens: 0, cost: 0 });
  }
  return [...usage.values()];
}

export function usageLabel(row, showNoSessionUsage = true) {
  if (!row.tokens && !row.cost) return showNoSessionUsage ? 'No session usage' : '';
  const cost = row.cost > 0 ? ` · $${row.cost.toFixed(4)}` : '';
  return `${row.tokens.toLocaleString('en')} tokens${cost}`;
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

export async function subscriptions(options, go, signal, ids) {
  const jobs = [];
  if (ids.includes('openai') && codexEnabled(options)) jobs.push(async () => {
    const binary = options.codexBinary ?? await findCodex();
    if (!binary) return { id: 'openai', name: 'OpenAI · Codex', limits: [] };
    const limits = await readCodex(binary, signal);
    const at = Date.now();
    if (options.shareLimits === true && !signal.aborted) await publish('openai', limits, at).catch(() => {});
    return { id: 'openai', name: 'OpenAI · Codex', limits: limits.map(item => ({ ...item, at })) };
  });
  if (ids.includes('anthropic') && options.shareLimits === true) jobs.push(async () => ({
    id: 'anthropic', name: 'Anthropic · Claude', limits: await recent('anthropic', Date.now()),
  }));
  if (options.goLimits !== false) jobs.push(async () => {
    const info = await go();
    const at = Date.now();
    const limits = windows([{ ...info?.rolling, kind: 'five_hour' }, { ...info?.weekly, kind: 'seven_day' }], at);
    return { id: 'opencode-go', name: 'OpenCode Go', limits: limits.map(item => ({ ...item, at })) };
  });
  const results = await Promise.allSettled(jobs.map(job => job()));
  return results.flatMap(result => result.status === 'fulfilled' && result.value.limits.length ? [result.value] : []);
}

export function countdown(ms) {
  const minutes = Math.ceil(ms / 60000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d${hours % 24}h`;
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
}
