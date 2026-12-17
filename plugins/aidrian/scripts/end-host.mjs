// Ends the host process of a session that handed its terminal to a background session (docs/handoff.md#replacing-the-terminal).
// The Stop hook starts it detached; lib/terminal-replace.mjs endHost waits, checks the process or session is still the
// one it names, and ends it. It prints nothing.

import { endHost } from '../lib/terminal-replace.mjs';

// `end-host.mjs <host id> pid <pid> <shell pid> <delay ms>` ends a host process; `end-host.mjs <host id> own <id>
// <session> <delay ms> [<project root> <token> <request time ms>]` ends the background session the helper's own session
// is, and with a project root and its request's token and time, the last hop of a chain, only once its last check, right
// before the stop, still says so (lib/handoff-continue.mjs lastHopFinal, docs/handoff.md#ending-the-last-hop).
const [host, way, first, second, delay, last, token, at] = process.argv.slice(2);
const target = way === 'own' ? { own: first, session: second } : { pid: Number(first), shell: Number(second) };
const final = way === 'own' && last !== undefined
  ? async () => {
    const { lastHopFinal } = await import('../lib/handoff-continue.mjs');
    const { HOSTS } = await import('../lib/hosts/index.mjs');
    return lastHopFinal({ root: last, host: HOSTS.find((each) => each.id === host), session: second, token, at: Number(at) });
  }
  : undefined;
try {
  await endHost({ host, ...target, delay: Number(delay), ...(final ? { final } : {}) });
} catch {
  // Nothing to report to: the session that started it has ended its turn.
}
