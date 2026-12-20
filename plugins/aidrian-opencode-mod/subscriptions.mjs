import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { publish, recent, windows } from '../aidrian/lib/subscription-cache.mjs';

export const usageThresholds = [40, 60, 85];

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

export async function subscriptions(options, go, signal) {
  const jobs = [];
  if (options.codexBinary) jobs.push(async () => {
    const limits = await readCodex(options.codexBinary, signal);
    const at = Date.now();
    if (options.shareLimits === true && !signal.aborted) await publish('openai', limits, at).catch(() => {});
    return { name: 'OpenAI · Codex', limits: limits.map(item => ({ ...item, at })) };
  });
  if (options.shareLimits === true) jobs.push(async () => ({
    name: 'Anthropic · Claude', limits: await recent('anthropic', Date.now()),
  }));
  if (options.goLimits === true) jobs.push(async () => {
    const info = await go();
    const at = Date.now();
    const limits = windows([{ ...info?.rolling, kind: 'five_hour' }, { ...info?.weekly, kind: 'seven_day' }], at);
    return { name: 'OpenCode Go', limits: limits.map(item => ({ ...item, at })) };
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
