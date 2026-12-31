import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';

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

// At each idle of the root session this terminal shows, asks once who owns its work now and moves the terminal there.
// A busy status of that session, or a route away from it, before the answer leaves the terminal where it is. Failures
// are silent. Returns the function that stops listening and cancels a pending ask.
export function handoffFollow(context, { ask = ownerOf } = {}) {
  const binary = context.options?.binary;
  if (typeof binary !== 'string' || !isAbsolute(binary) || typeof context.data?.on !== 'function') return () => {};
  const pending = new Map();
  const controller = new AbortController();
  let disposed = false;

  function status(event) {
    try {
      const data = event?.data ?? event?.properties;
      const old = data?.sessionID;
      if (disposed || typeof old !== 'string') return;
      const kind = event.type === 'session.idle' ? 'idle' : data?.status?.type;
      if (kind === 'busy') pending.delete(old);
      if (kind !== 'idle' || pending.has(old) || shown(context) !== old) return;
      const session = context.data.session.get(old);
      const directory = session?.location?.directory;
      if (!session || session.parentID != null || typeof directory !== 'string' || !isAbsolute(directory)) return;
      const token = {};
      pending.set(old, token);
      ask(binary, directory, old, controller.signal).then((id) => {
        if (pending.get(old) !== token) return;
        pending.delete(old);
        if (disposed || shown(context) !== old || id === old) return;
        followSuccessor(context, id);
      }, () => {
        if (pending.get(old) === token) pending.delete(old);
      }).catch(() => {});
    } catch {
      // A hook never breaks the terminal.
    }
  }

  const off = [];
  for (const type of ['session.idle', 'session.status']) {
    try {
      const unsubscribe = context.data.on(type, status);
      if (typeof unsubscribe === 'function') off.push(unsubscribe);
    } catch {
      // A host without this event leaves the other one.
    }
  }
  return () => {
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
}
