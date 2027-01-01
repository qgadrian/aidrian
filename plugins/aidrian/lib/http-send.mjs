// One HTTP request on a connection of its own, and a bounded read of its body: the transport the OpenCode service
// client (hosts/opencode-service.mjs) and the Claude usage read (hosts/claude-code-usage.mjs) share.
//
// The request is node:http's (node:https for an https origin) with an agent of its own, never `fetch` or the global
// agent. Node routes both of those through HTTP_PROXY and HTTPS_PROXY when NODE_USE_ENV_PROXY=1 or --use-env-proxy is
// set, and exempts no loopback address, so a credential header would reach whatever proxy the environment names.
// A request of its own follows no redirect either, by construction.

import http from 'node:http';
import https from 'node:https';

// One request, a GET unless `method` says otherwise, answered in the part of fetch's shape its callers read,
// `{ ok, status, headers, body }`, where `body` is the response stream. `agent: false` is what keeps the environment's
// proxy off it: the global agent is the one Node gives the proxy to. `payload`, a string, is the request's body.
// The headers are set on the request after it is built, never passed in its options: Node's debug logger prints
// those options, the header among them, even when the connection fails. Read with the old options, NODE_DEBUG=http
// printed it on Node 22.18.0 and 24.3.0, and NODE_DEBUG=net on 24.21.0 and 26.13.0, where http alone did not.
// `tls` carries two options and no others, each copied by name and only when given, after the fixed ones: an explicit
// `rejectUnauthorized: true` is what NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment cannot turn off, and no key of
// it can replace the method, the signal or the agent.
export const send = (url, { method = 'GET', headers = {}, signal, payload, tls } = {}) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const options = { method, signal, agent: false };
  if (tls?.rejectUnauthorized !== undefined) options.rejectUnauthorized = tls.rejectUnauthorized;
  if (tls?.ca !== undefined) options.ca = tls.ca;
  const request = (target.protocol === 'https:' ? https : http).request(target, options,
    (response) => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
      headers: response.headers, body: response }));
  request.on('error', reject);
  for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
  request.end(payload);
});

// A body left unread is closed, not drained: a refusal's body is never read, and neither is the rest of one too large.
export const discard = (body) => {
  if (typeof body?.destroy === 'function') body.destroy();
  else body?.cancel?.().catch(() => {});
};

// The body as text, or `null` the moment it passes `limit` bytes, with the stream closed there and nothing decoded.
// The stream is either Node's or a web one, so a test's `fetch` answers the same way; both are async iterables.
export async function bounded(body, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) {
      discard(body);
      return null;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size).toString('utf8');
}
