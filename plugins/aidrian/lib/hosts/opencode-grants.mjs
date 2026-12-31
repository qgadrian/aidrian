// What a single-use write grant (lib/write-grant.mjs) is issued for, for each write the handoff gate's two routes make
// over the running OpenCode service: the one copy of that mapping, which the service module checks a grant against
// (opencode-service.mjs serviceCall) and the background route's adapter asks the gate for (opencode-background.mjs).
// A leaf with no import, so the service module, which starts no process, and the adapter, which a hook loads, both can.
//
// A grant names a session and a key. The compaction's key is its message id, as the compact route issues it
// (opencode.mjs compactSession); every other write's key starts with the call's name, so no grant for one write makes
// another. `null` for a call that is no write: the reads `session` and `active` need no grant.
const KEYS = {
  compact: ({ session, message }) => ({ session, message }),
  create: ({ id }) => ({ session: id, message: 'create' }),
  prompt: ({ session, message }) => ({ session, message: `prompt:${message}` }),
  interrupt: ({ session }) => ({ session, message: 'interrupt' }),
};

// The writes, by name.
export const WRITES = Object.freeze(Object.keys(KEYS));

// `{ session, message }` the grant for the write `op` with `request` must be issued for, or null for a call that is no
// write or a request that is no object. It checks no shape: the service module checks the request before it takes a grant.
export function grantKey(op, request) {
  if (!Object.hasOwn(KEYS, op) || request === null || typeof request !== 'object') return null;
  return KEYS[op](request);
}
