import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { atLaunchDirectory } from './snapshot.mjs';

const OWNER = /^owner: (ses_[A-Za-z0-9]+)$/u;

const shown = (context) => {
  const route = context.ui.router.current();
  return route?.type === 'session' ? route.sessionID : undefined;
};

// The session that owns the work `session` handed off, as the configured CLI names it from that session's own start
// record in its project's continuation store (`aidrian handoff owner --from`). Rejects on any other answer.
export function ownerOf(binary, directory, session, signal) {
  return new Promise((resolve, reject) => {
    execFile(binary, ['handoff', 'owner', '--from', session], { cwd: directory, timeout: 5000, maxBuffer: 64 * 1024, signal }, (error, stdout) => {
      const id = error ? undefined : String(stdout).split('\n').map((line) => OWNER.exec(line)?.[1]).find(Boolean);
      if (id) resolve(id);
      else reject(new Error('no owner'));
    });
  });
}

// The one step a later choice may change: what the terminal does once it knows the session that owns the work now.
export function followSuccessor(context, id) {
  context.ui.router.navigate({ type: 'session', sessionID: id });
  const name = context.data.session.get(id)?.title || id;
  context.ui.toast.show({ variant: 'info', message: `Handed off: now showing ${name}.` });
}

// OpenCode v2.7.0 publishes a turn's end as one of these, each with `data.sessionID`, and its start as
// `session.execution.started`; its own TUI reads running and idle from them (packages/tui, notifications.ts).
// `session.idle` and `session.status` are declared in its schema but not published.
export const ENDED = ['session.execution.succeeded', 'session.execution.interrupted', 'session.execution.failed'];
export const STARTED = 'session.execution.started';

const routeKey = (route) => (route?.type === 'session' ? `session:${route.sessionID}` : String(route?.type));

// At the end of each turn of the root session this terminal shows, asks once who owns its work now and moves the
// terminal there. Once moved, the terminal shows that session, so its own next end is the same path; and since it may
// have ended already, before the terminal arrived, one lookup for it runs at once, by that same path. A start of the
// session's next turn, or any route change, before the answer moves nothing. Only a session in this terminal's own
// launch folder, with no workspace, is looked up: the same local boundary as the snapshot (atLaunchDirectory).
// Failures are silent. Returns the function that stops listening and cancels a pending ask, with `routed(route)`,
// which the view calls with the route whenever it changes.
export function handoffFollow(context, { ask = ownerOf, local = atLaunchDirectory } = {}) {
  const none = Object.assign(() => {}, { routed: () => {} });
  const binary = context.options?.binary;
  if (typeof binary !== 'string' || !isAbsolute(binary) || typeof context.data?.on !== 'function') return none;
  const pending = new Map();
  const controller = new AbortController();
  let disposed = false;
  let seen;
  try {
    seen = routeKey(context.ui.router.current());
  } catch {
    seen = undefined;
  }

  // One lookup for the shown root session `old`, then the move.
  function lookup(old) {
    if (disposed || typeof old !== 'string' || pending.has(old) || shown(context) !== old) return;
    const session = context.data.session.get(old);
    const where = session?.location;
    if (!session || session.parentID != null || !local(where?.directory, where?.workspaceID)) return;
    const token = {};
    pending.set(old, token);
    ask(binary, where.directory, old, controller.signal).then((id) => {
      if (pending.get(old) !== token) return;
      pending.delete(old);
      if (disposed || shown(context) !== old || id === old) return;
      // The move is this follow's own: the route watch hears of it as already seen.
      seen = routeKey({ type: 'session', sessionID: id });
      followSuccessor(context, id);
      lookup(id);
    }, () => {
      if (pending.get(old) === token) pending.delete(old);
    }).catch(() => {});
  }

  function ended(event) {
    try {
      lookup(event?.data?.sessionID);
    } catch {
      // A hook never breaks the terminal.
    }
  }

  function started(event) {
    const old = event?.data?.sessionID;
    if (typeof old === 'string') pending.delete(old);
  }

  const off = [];
  for (const [type, handler] of [...ENDED.map((type) => [type, ended]), [STARTED, started]]) {
    try {
      const unsubscribe = context.data.on(type, handler);
      if (typeof unsubscribe === 'function') off.push(unsubscribe);
    } catch {
      // A host without this event leaves the others.
    }
  }
  const dispose = () => {
    disposed = true;
    controller.abort();
    for (const unsubscribe of off.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // Nothing to undo.
      }
    }
  };
  // Any route change, away and back included, ends every pending ask.
  dispose.routed = (route) => {
    const key = routeKey(route);
    if (key !== seen) pending.clear();
    seen = key;
  };
  return dispose;
}

// Tells `follow` of every route change, through the reactive read OpenCode's own plugins use, since the v2.7.0 TUI API
// has no route event. The effect lives in a root of its own, because the host runs plugin setup under no owner: the
// returned function disposes that root, so a reload leaves no watcher behind. `solid` is { createRoot, createEffect }.
export function routeWatch(context, follow, { createRoot, createEffect }) {
  return createRoot((dispose) => {
    createEffect(() => follow.routed(context.ui.router.current()));
    return dispose;
  });
}
