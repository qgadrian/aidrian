// The Claude usage read (plugins/aidrian/lib/hosts/claude-code-usage.mjs): one GET to api.anthropic.com with Claude
// Code's saved login, whose answer is classified for the refresh's rules and never echoed. The transport is a stub
// throughout: no case sends anything, and the guard fails the file if one tried.
import '../scripts/test-state.mjs';
import { refused } from './claude-usage-guard.mjs';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import { retryAfter, USAGE_URL, usageRequest, usageWindows } from '../plugins/aidrian/lib/hosts/claude-code-usage.mjs';

const BEARER = 'Bearer fake-token-not-real-0001';
// A body text that must never come back in an answer.
const MARKER = 'body-text-never-echoed';
const inAnHour = () => new Date(Date.now() + 3600000).toISOString();

// A credential as readCredential makes one, reduced to what the request reads, counting its reads.
function credential() {
  const made = { reads: 0 };
  made.bearer = () => { made.reads += 1; return BEARER; };
  return made;
}

// A transport that answers `status` with `body`, recording what it was asked.
function reply(status, body = '', headers = {}) {
  const calls = [];
  const send = async (url, options) => {
    calls.push({ url, options });
    return { ok: status >= 200 && status < 300, status, headers, body: Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]) };
  };
  return { send, calls };
}

test('the request goes only to https://api.anthropic.com, refused before any header is made', async () => {
  for (const url of ['http://api.anthropic.com/api/oauth/usage', 'https://api.anthropic.com.evil.example/api/oauth/usage', 'https://evil.example/api/oauth/usage']) {
    const login = credential();
    const { send, calls } = reply(200, {});
    await assert.rejects(usageRequest(login, { send, url }), /only to https:\/\/api\.anthropic\.com/u, url);
    assert.equal(calls.length, 0, `${url}: nothing sent`);
    assert.equal(login.reads, 0, `${url}: the token was not read into a header`);
  }
});

// The right host on another port, or with a user or a password in the address, is another destination all the same.
// Each address trips one guard alone, so a mutation of any one of them fails this case.
test('another port, a user or a password on api.anthropic.com is refused before any header is made', async () => {
  for (const url of ['https://api.anthropic.com:8443/api/oauth/usage', 'https://u@api.anthropic.com/api/oauth/usage', 'https://:p@api.anthropic.com/api/oauth/usage']) {
    const login = credential();
    const { send, calls } = reply(200, {});
    await assert.rejects(usageRequest(login, { send, url }), /only to https:\/\/api\.anthropic\.com/u, url);
    assert.equal(calls.length, 0, `${url}: nothing sent`);
    assert.equal(login.reads, 0, `${url}: the token was not read into a header`);
  }
  // The default port written out is the same destination, which URL reads as no port at all.
  const { send, calls } = reply(200, { five_hour: null, seven_day: null });
  await usageRequest(credential(), { send, url: 'https://api.anthropic.com:443/api/oauth/usage' });
  assert.equal(calls.length, 1);
});

test('the request names itself aidrian, sends the login in Authorization alone, and asks for verified TLS', async () => {
  const { send, calls } = reply(200, { five_hour: null, seven_day: null });
  await usageRequest(credential(), { send });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, USAGE_URL);
  assert.deepEqual(calls[0].options.headers, { Authorization: BEARER, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'aidrian' });
  assert.equal(calls[0].options.headers['User-Agent'], 'aidrian', 'exactly aidrian, never presented as Claude Code');
  assert.deepEqual(calls[0].options.tls, { rejectUnauthorized: true });
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'a deadline');
});

test('a 200 maps five_hour and seven_day to the exchange`s windows, and an absent or null one is absent', async () => {
  const resets = inAnHour();
  const { send } = reply(200, { five_hour: { utilization: 12.5, resets_at: resets }, seven_day: null, seven_day_opus: { utilization: 'x' } });
  assert.deepEqual(await usageRequest(credential(), { send }), { kind: 'ok', status: 200, limits: [{ kind: 'five_hour', percent: 12.5, resetsAt: Date.parse(resets) }] });
  assert.deepEqual(usageWindows('{"five_hour":null}'), { limits: [] }, 'one window named, as null, is a reading of none');
  assert.deepEqual(usageWindows('{"seven_day":{}}'), { limits: [] }, 'one window named, as {}, is a reading of none');
  // What Claude Code's own usage schema allows for a window with nothing to show: each is that window absent.
  for (const window of [{}, { utilization: null, resets_at: resets }, { utilization: 40, resets_at: null }, { utilization: 40 }]) {
    const { send } = reply(200, { five_hour: window, seven_day: { utilization: 20, resets_at: resets } });
    assert.deepEqual(await usageRequest(credential(), { send }), { kind: 'ok', status: 200, limits: [{ kind: 'seven_day', percent: 20, resetsAt: Date.parse(resets) }] },
      JSON.stringify(window));
  }
});

test('a 200 the read does not know is a changed shape: not JSON, not an object, or a window out of range', async () => {
  const resets = inAnHour();
  for (const body of ['not json', '[]', 'null', { five_hour: { utilization: 150, resets_at: resets } }, { five_hour: { utilization: -1, resets_at: resets } },
    { seven_day: { resets_at: resets } }, { seven_day: { utilization: true, resets_at: resets } }, { seven_day: { utilization: '50', resets_at: resets } },
    { seven_day: { utilization: 10, resets_at: 'soon' } }, { seven_day: { utilization: 10, resets_at: 12 } }, { seven_day: 'full' }]) {
    const { send } = reply(200, body);
    assert.deepEqual(await usageRequest(credential(), { send }), { kind: 'shape', status: 200 }, JSON.stringify(body));
  }
});

// An answer of none keeps the fallback from running, so it is given only by a body that names a window: one naming
// neither, an empty object included, is an endpoint that changed what it sends.
test('a 200 that names neither window is a changed shape, not a reading of none', async () => {
  for (const body of [{}, { extra_usage: { is_enabled: false } }, { limits: [] }, { fiveHour: { utilization: 10 } }]) {
    const { send } = reply(200, body);
    assert.deepEqual(await usageRequest(credential(), { send }), { kind: 'shape', status: 200 }, JSON.stringify(body));
  }
});

test('each refusal is classified by its status, and a 403 is no-plan only for the one error code', async () => {
  const noPlan = { error: { details: { error_code: 'oauth_not_allowed_for_organization' }, message: MARKER } };
  const cases = [
    [429, '', { 'retry-after': '120' }, { kind: 'rate', status: 429, retryAfter: 120 }],
    [429, '', {}, { kind: 'rate', status: 429, retryAfter: null }],
    [403, noPlan, {}, { kind: 'no-plan', status: 403 }],
    [403, { error: { details: { error_code: 'permission_error' }, message: MARKER } }, {}, { kind: 'auth', status: 403 }],
    [403, MARKER, {}, { kind: 'auth', status: 403 }],
    [401, MARKER, {}, { kind: 'auth', status: 401 }],
    [404, MARKER, {}, { kind: 'client', status: 404 }],
    [302, MARKER, { location: 'https://evil.example/' }, { kind: 'server', status: 302 }],
    [500, MARKER, {}, { kind: 'server', status: 500 }],
  ];
  for (const [status, body, headers, expected] of cases) {
    const { send } = reply(status, body, headers);
    const answer = await usageRequest(credential(), { send });
    assert.deepEqual(answer, expected, `${status} ${JSON.stringify(body)}`);
    assert.equal(JSON.stringify(answer).includes(MARKER), false, 'no body text comes back');
  }
  const unreachable = await usageRequest(credential(), { send: async () => { throw new Error(`connect ECONNREFUSED ${MARKER}`); } });
  assert.deepEqual(unreachable, { kind: 'network' });
});

test('a 403 body is read only as far as 4096 bytes', async () => {
  const long = JSON.stringify({ error: { details: { error_code: 'oauth_not_allowed_for_organization' } }, pad: 'x'.repeat(5000) });
  const { send } = reply(403, long);
  assert.deepEqual(await usageRequest(credential(), { send }), { kind: 'auth', status: 403 }, 'past the cap it is no plan refusal');
});

test('Retry-After counts only as whole seconds', () => {
  assert.equal(retryAfter('120'), 120);
  assert.equal(retryAfter('0'), 0);
  assert.equal(retryAfter(' 9999 '), 9999);
  assert.equal(retryAfter('Wed, 21 Oct 2015 07:28:00 GMT'), null);
  assert.equal(retryAfter('1.5'), null);
  assert.equal(retryAfter('-3'), null);
  assert.equal(retryAfter(undefined), null);
  assert.deepEqual(refused, []);
});
