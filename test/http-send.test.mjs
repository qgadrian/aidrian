// The transport the Claude usage read sends Claude Code's login through (plugins/aidrian/lib/http-send.mjs): TLS is
// verified however the environment says otherwise, and the caller's `tls` options reach the request by name alone, so
// none of them can turn off the agent that keeps the request off a proxy, or send it to another host.
import '../scripts/test-state.mjs';
import { refused } from './claude-usage-guard.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import https from 'node:https';
import test from 'node:test';

import { bounded, send } from '../plugins/aidrian/lib/http-send.mjs';

// A certificate made for these tests alone, for 127.0.0.1 and localhost, signed by itself and trusted by nothing:
// `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500
// -subj /CN=aidrian-test-localhost -addext subjectAltName=IP:127.0.0.1,DNS:localhost`. It guards nothing.
const CERT = `-----BEGIN CERTIFICATE-----
MIIBlDCCATqgAwIBAgIUQoP9KQ8aQXcyc51eGueWYkHy3LIwCgYIKoZIzj0EAwIw
ITEfMB0GA1UEAwwWYWlkcmlhbi10ZXN0LWxvY2FsaG9zdDAgFw0yNzAxMDExMzU1
MDdaGA8yMTI2MTIwODEzNTUwN1owITEfMB0GA1UEAwwWYWlkcmlhbi10ZXN0LWxv
Y2FsaG9zdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABKUnmkxAFSEl6a0+5m/5
nPEqrHr2VGnaihYcMVjFgWykQElOThJ8z8o4DABE5j6lyd+mtE0O9nYB00XwIbl2
Fa2jTjBMMB0GA1UdDgQWBBScuOS5lLYjicqXluqar2ea1qbrYTAPBgNVHRMBAf8E
BTADAQH/MBoGA1UdEQQTMBGHBH8AAAGCCWxvY2FsaG9zdDAKBggqhkjOPQQDAgNI
ADBFAiEAi4W0W1Vl7l3U6nmwqja8T6N/H8O83A1I/diaLh2uLu8CIHIC+riR3W2j
UaunXkLOp6AJ+od8fp9IE3jGE3fXq2qU
-----END CERTIFICATE-----
`;
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgiPDOuGD0atq8Eec8
kN6N96XFRlnPzPrPtyONXuHM5xKhRANCAASlJ5pMQBUhJemtPuZv+ZzxKqx69lRp
2ooWHDFYxYFspEBJTk4SfM/KOAwAROY+pcnfprRNDvZ2AdNF8CG5dhWt
-----END PRIVATE KEY-----
`;
const FAKE = 'Bearer fake-token-not-real-0001';

// A loopback HTTPS server with the certificate above, which records the Authorization of every request it is sent.
async function server(t) {
  const seen = [];
  const listening = createServer({ cert: CERT, key: KEY }, (request, response) => {
    seen.push(request.headers.authorization ?? null);
    response.end('{}');
  });
  await new Promise((resolve) => listening.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => listening.close(resolve)));
  return { url: `https://127.0.0.1:${listening.address().port}/api/oauth/usage`, seen };
}

test('send with rejectUnauthorized refuses a certificate nothing trusts, whatever NODE_TLS_REJECT_UNAUTHORIZED says', async (t) => {
  const { url, seen } = await server(t);
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  t.after(() => {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  });

  await assert.rejects(send(url, { headers: { Authorization: FAKE }, tls: { rejectUnauthorized: true } }), (error) => {
    assert.equal(String(error.message).includes('fake-token'), false, 'the error names no token');
    return /self.signed|certificate/iu.test(`${error.code} ${error.message}`);
  });
  assert.deepEqual(seen, [], 'the server saw no request, so no Authorization reached it');

  // The environment does turn verification off for a request that does not ask for it, which is what the option is for.
  const unchecked = await send(url, { headers: { Authorization: FAKE } });
  assert.equal(unchecked.status, 200);
  assert.equal(await bounded(unchecked.body, 1024), '{}');
  // And the certificate, once trusted by name, is answered: the refusal above was the verification, not the server.
  const trusted = await send(url, { headers: { Authorization: FAKE }, tls: { rejectUnauthorized: true, ca: CERT } });
  assert.equal(trusted.status, 200);
  await bounded(trusted.body, 1024);
  assert.deepEqual(seen, [FAKE, FAKE]);
});

// A stub request records the options send builds; nothing is sent.
function recording(t) {
  const calls = [];
  t.mock.method(https, 'request', (target, options, answer) => {
    calls.push({ target, options });
    const request = { on() {}, setHeader() {}, end() { answer({ statusCode: 204, headers: {} }); } };
    return request;
  });
  return calls;
}

test('send copies only rejectUnauthorized and ca from tls, by name, and no fixed option can be replaced through it', async (t) => {
  const calls = recording(t);
  await send('https://api.example.invalid/api/oauth/usage', { tls: { rejectUnauthorized: false, agent: { keepAlive: true }, host: 'evil', method: 'POST' } });
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].options).sort(), ['agent', 'method', 'rejectUnauthorized', 'signal']);
  assert.equal(calls[0].options.agent, false, 'the agent stays one of its own');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.rejectUnauthorized, false);
  assert.equal(calls[0].target.hostname, 'api.example.invalid', 'the host comes from the URL');
  assert.equal('host' in calls[0].options, false);

  await send('https://api.example.invalid/', { tls: { ca: 'PEM' } });
  assert.deepEqual(Object.keys(calls[1].options).sort(), ['agent', 'ca', 'method', 'signal']);
  assert.equal(calls[1].options.ca, 'PEM');
  await send('https://api.example.invalid/', {});
  assert.deepEqual(Object.keys(calls[2].options).sort(), ['agent', 'method', 'signal'], 'no tls, no TLS option');
  assert.deepEqual(refused, [], 'the stub stood in for every request');
});
