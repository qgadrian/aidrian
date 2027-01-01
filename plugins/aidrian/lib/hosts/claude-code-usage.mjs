// The Claude account's usage, read from the endpoint Claude Code itself reads it from, with Claude Code's own saved
// login (claude-code-account.mjs readCredential): one GET, free, in place of a reply that costs tokens. The endpoint is
// not documented, so any answer this cannot read is classified rather than guessed at, and the caller falls back to
// the reply (limits-refresh.mjs).
//
// Sending that login from aidrian is a choice the docs disclose (docs/providers/opencode.md#the-shared-claude-reading):
// the request names itself `aidrian` and never presents as Claude Code. The token goes into the Authorization header
// and nowhere else, and only after the URL is checked to be https to api.anthropic.com. No body text or header value
// of the answer is kept, returned or printed: only its status class and the fields the rules name.

import { bounded, discard, send as httpSend } from '../http-send.mjs';

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const HOST = 'api.anthropic.com';
const TIMEOUT_MS = 5000;
const BODY_CAP = 64 * 1024;
// A refusal's body is read only to tell a plan without this access from any other refusal, and only this much of it.
const REFUSAL_CAP = 4096;
const NO_PLAN = 'oauth_not_allowed_for_organization';
const KINDS = { five_hour: 'five_hour', seven_day: 'seven_day' };

// One window of the answer as the exchange takes it; `undefined` for one with nothing to show; or `null` for one that is
// there and is not a window, a shape this read does not know. Claude Code's own usage schema allows a window that is
// null or `{}` (a limit the account does not have), a `utilization` of null (unavailable, never zero) and a null or
// missing `resets_at`: each is a window with nothing to show, since a percentage with no reset time is none the exchange
// keeps. A missing `utilization`, one that is no number, or one outside 0-100 is a changed shape: dropping that window
// would pass the other off as a whole reading.
function windowOf(value, kind) {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).length === 0) return undefined;
  const { utilization, resets_at: resets } = value;
  if (utilization === null) return undefined;
  if (!Number.isFinite(utilization) || utilization < 0 || utilization > 100) return null;
  if (resets === null || resets === undefined) return undefined;
  const resetsAt = typeof resets === 'string' ? Date.parse(resets) : NaN;
  if (!Number.isFinite(resetsAt)) return null;
  return { kind, percent: utilization, resetsAt };
}

// What a 200's body comes to: { limits }, possibly empty, or { shape: true } when it is not the shape this reads. A
// body naming neither window, `{}` included, is a changed shape rather than an account with none: the endpoint names
// each, as null for a limit the account does not have, so an answer of none without them would hide the fallback.
export function usageWindows(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { shape: true };
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { shape: true };
  if (!Object.keys(KINDS).some((field) => Object.hasOwn(body, field))) return { shape: true };
  const limits = [];
  for (const [field, kind] of Object.entries(KINDS)) {
    const window = windowOf(body[field], kind);
    if (window === null) return { shape: true };
    if (window) limits.push(window);
  }
  return { limits };
}

// The variable whose proxy Claude Code's own https request to api.anthropic.com goes through, or undefined where none
// applies. The variables are the ones Claude Code documents, in its order (code.claude.com/docs/en/network-config):
// https_proxy, HTTPS_PROXY, then http_proxy and HTTP_PROXY as its fallback for an https request; ALL_PROXY is not one,
// as Claude Code takes no SOCKS proxy. NO_PROXY lifts it for the host by an entry naming the host, a domain it is under
// with or without a leading dot or `*.`, or `*`, each with an optional port that must be 443; entries are separated by
// commas or spaces, lower case read first. The usage read uses no proxy, so where Claude Code would use one the reply,
// which is Claude Code's own request, reads the account instead.
const PROXIES = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'];
const nonempty = (value) => typeof value === 'string' && value !== '';
function exempt(entry) {
  const match = /^(.*?)(?::(\d+))?$/u.exec(entry.toLowerCase());
  const [, name, port] = match;
  if (port !== undefined && port !== '443') return false;
  if (name === '*') return true;
  const domain = name.replace(/^\*?\./u, '');
  return domain !== '' && (HOST === domain || HOST.endsWith(`.${domain}`));
}
export function proxyNamed(env = process.env) {
  const proxy = PROXIES.find((name) => nonempty(env[name]));
  if (proxy === undefined) return undefined;
  const list = [env.no_proxy, env.NO_PROXY].find(nonempty) ?? '';
  return list.split(/[\s,]+/u).some((entry) => entry !== '' && exempt(entry)) ? undefined : proxy;
}

// A Retry-After of whole seconds, or null for anything else, an HTTP date and a fraction included.
export function retryAfter(value) {
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === 'string' && /^\d{1,9}$/u.test(text.trim()) ? Number(text.trim()) : null;
}

// Whether a 403's body names the organization's plan as the refusal: only body.error.details.error_code is read.
async function noPlan(body) {
  try {
    const text = await bounded(body, REFUSAL_CAP);
    return text !== null && JSON.parse(text)?.error?.details?.error_code === NO_PLAN;
  } catch {
    return false;
  }
}

// The classified answer of one usage request: { kind, status?, limits?, retryAfter? }, where `kind` is
//   ok       a 200 whose windows were read (`limits`, possibly empty)
//   shape    a 200 this cannot read
//   rate     a 429, with `retryAfter` in seconds or null
//   no-plan  a 403 naming the organization's plan
//   auth     any other 401 or 403
//   client   any other 4xx
//   server   a 3xx, which is never followed, a 5xx, or any other status
//   network  no answer: a connection, TLS or timeout failure
// `send` is http-send.mjs's, the test seam, and `url` the endpoint, which is refused unless it is https to
// api.anthropic.com on its default port with no user or password in it, before any header is set.
export async function usageRequest(credential, { send = httpSend, url = USAGE_URL, timeoutMs = TIMEOUT_MS } = {}) {
  const target = new URL(url);
  const elsewhere = target.protocol !== 'https:' || target.hostname !== HOST || target.port !== '';
  if (elsewhere || target.username !== '' || target.password !== '') throw new Error('the usage read goes only to https://api.anthropic.com');
  const headers = { Authorization: credential.bearer(), 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'aidrian' };
  let response;
  try {
    response = await send(target.href, { headers, signal: AbortSignal.timeout(timeoutMs), tls: { rejectUnauthorized: true } });
  } catch {
    return { kind: 'network' };
  }
  const { status, body } = response;
  if (status === 200) {
    let text;
    try {
      text = await bounded(body, BODY_CAP);
    } catch {
      return { kind: 'network' };
    }
    const read = text === null ? { shape: true } : usageWindows(text);
    return read.shape ? { kind: 'shape', status } : { kind: 'ok', status, limits: read.limits };
  }
  if (status === 403 && await noPlan(body)) return { kind: 'no-plan', status };
  discard(body);
  if (status === 429) return { kind: 'rate', status, retryAfter: retryAfter(response.headers?.['retry-after']) };
  if (status === 401 || status === 403) return { kind: 'auth', status };
  if (status >= 400 && status < 500) return { kind: 'client', status };
  return { kind: 'server', status };
}
