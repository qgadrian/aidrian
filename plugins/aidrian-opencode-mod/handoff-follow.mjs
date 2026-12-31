import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { load } from './load.mjs';
import { runStart } from './rows.mjs';

// The gate writes the start record during the turn, in its `aidrian handoff continue` call, and the Stop hook the idle
// runs may write it later still, so it can land after the idle the terminal sees: re-read it every two seconds, for a
// minute at most. A record counts when it was made during the turn that just ended, however long that turn's last
// reply took.
export const FOLLOW_EVERY = 2000;
export const FOLLOW_FOR = 60000;
const FULL_ID = /^ses_[A-Za-z0-9]+$/u;

const shown = (context) => {
  const route = context.ui.router.current();
  return route?.type === 'session' ? route.sessionID : undefined;
};

const statusOf = (event) => {
  const data = event?.data ?? event?.properties;
  const sessionID = typeof data?.sessionID === 'string' ? data.sessionID : undefined;
  if (event?.type === 'session.idle') return { sessionID, idle: true };
  return { sessionID, idle: data?.status?.type === 'idle', busy: data?.status?.type === 'busy' };
};

// The state folder of the project at `directory`, as the configured CLI prints it: the folder whose continuation store
// holds that project's start records. Rejects on any failure, an empty answer, or one that is not one absolute path.
export function stateOf(binary, directory) {
  return new Promise((resolve, reject) => {
    execFile(binary, ['state', '--project', directory], { cwd: directory, timeout: 5000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      const state = String(stdout ?? '').trim();
      if (error || !state || state.includes('\n') || !isAbsolute(state)) reject(new Error('no state folder'));
      else resolve(state);
    });
  });
}

// The one step a later choice may change: what the terminal does once a background successor is found.
export function followSuccessor(context, { successor, name }) {
  context.ui.router.navigate({ type: 'session', sessionID: successor });
  context.ui.toast.show({ variant: 'info', message: `Handed off: now showing ${name || successor}.` });
}

// After an idle of the root session this terminal shows, waits for that session's background start record and moves the
// terminal to the session it started. Returns the function that stops every watch and timer, with `routed(route)`,
// which the view calls on every route change: any route but the watched session's ends the watch. Nothing here throws.
// The store is found from the shown session's own folder: through the configured CLI, `binary`, so one cockpit config
// follows every project, or, without one, through `manualHandoff` when it names that very folder. It is opened as the
// handoff gate opens it, refused inside any checkout of the session's repository, and read only past the manual
// handoff's folder checks.
export function handoffFollow(context, { now = Date.now, timers = { set: setTimeout, clear: clearTimeout }, importer = load,
  locate = stateOf } = {}) {
  const { binary, manualHandoff: manual } = context.options ?? {};
  const cli = typeof binary === 'string' && isAbsolute(binary) ? binary : undefined;
  const none = Object.assign(() => {}, { routed: () => {} });
  if ((!cli && !manual) || typeof context.data?.on !== 'function') return none;
  const followed = new Set();
  const busySince = new Map();
  let watch = null;
  let disposed = false;
  let lib;

  const stop = () => {
    if (watch?.timer !== undefined) timers.clear(watch.timer);
    watch = null;
  };
  const live = (current) => watch === current && !disposed;
  const late = (current) => now() - current.since > FOLLOW_FOR;

  async function stateFor(directory) {
    if (cli) return locate(cli, directory);
    if (manual?.directory === directory) return manual.state;
    throw new Error();
  }

  // When the turn that just ended started: its last ask, else the last time the host said the session was busy, else a
  // minute before the idle. A record from before it is an earlier handoff, one the terminal may have come back from.
  function turnStart(old, since) {
    let asked = null;
    try {
      asked = runStart(context.data.session?.message?.list?.(old));
    } catch {
      // The cache cannot say; the status events may.
    }
    return asked ?? busySince.get(old) ?? since - FOLLOW_FOR;
  }

  // The record that hands `old` on, or null to keep waiting; throws to give up.
  function successorOf({ old, from, directory, state, checkouts }) {
    lib.requireTrustedFolder(directory);
    lib.requireTrustedFolder(state);
    const store = lib.openStore(state, { checkouts });
    if (store.refused) throw new Error();
    // A project that never handed off has no continuation folder yet; this turn's gate may make it.
    if (!existsSync(store.dir)) return null;
    lib.requireTrustedStore(store);
    const { value, unread } = lib.lookStarted(store, old, { now: now() });
    if (unread) throw new Error();
    // An older record may still be replaced by this turn's gate, so keep waiting.
    if (!value || value.at < from) return null;
    const successor = value.session ?? value.id;
    if (value.cwd !== directory || typeof successor !== 'string' || !FULL_ID.test(successor) || successor === old) {
      throw new Error();
    }
    return { successor, name: value.name };
  }

  async function tick(current) {
    if (!live(current)) return;
    try {
      if (shown(context) !== current.old || late(current)) return stop();
      lib ??= {
        ...await importer('../aidrian/lib/handoff-markers.mjs'), ...await importer('../aidrian/lib/handoff-prepare.mjs'),
        ...await importer('../aidrian/lib/project.mjs'),
      };
      if (!live(current)) return;
      current.state ??= await stateFor(current.directory);
      if (!live(current)) return;
      // Every checkout of the repository, as the gate excludes them; null when git cannot list them, which refuses.
      current.checkouts ??= lib.projectCheckouts(lib.projectAt(current.directory)) ?? null;
      if (!live(current) || late(current) || shown(context) !== current.old) return stop();
      const found = successorOf(current);
      if (found) {
        stop();
        if (followed.has(found.successor)) return;
        followed.add(found.successor);
        followSuccessor(context, found);
        return;
      }
      if (now() - current.since >= FOLLOW_FOR) return stop();
      current.timer = timers.set(() => { void tick(current); }, FOLLOW_EVERY);
    } catch {
      if (watch === current) stop();
    }
  }

  function status(event) {
    try {
      const { sessionID: old, idle, busy } = statusOf(event);
      if (disposed || !old) return;
      if (busy) busySince.set(old, now());
      if (!idle || old !== shown(context) || watch?.old === old) return;
      const session = context.data.session?.get?.(old);
      const directory = session?.location?.directory;
      if (!session || session.parentID != null || !FULL_ID.test(old) || typeof directory !== 'string' || !isAbsolute(directory)) return;
      stop();
      const since = now();
      watch = { old, since, from: turnStart(old, since), directory, timer: undefined };
      void tick(watch);
    } catch {
      stop();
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
  const dispose = () => {
    disposed = true;
    stop();
    for (const unsubscribe of off.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // Nothing to undo.
      }
    }
  };
  // A route away from the watched session ends the watch, even when the terminal comes back before the next read.
  dispose.routed = (route) => {
    if (watch && (route?.type !== 'session' || route.sessionID !== watch.old)) stop();
  };
  return dispose;
}
