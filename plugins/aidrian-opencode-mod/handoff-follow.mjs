import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { load } from './load.mjs';

// The gate writes the start record during the Stop hook the idle runs, so it can land a little after the idle the
// terminal sees: re-read it every two seconds, for a minute at most.
export const FOLLOW_EVERY = 2000;
export const FOLLOW_FOR = 60000;
const FULL_ID = /^ses_[A-Za-z0-9]+$/u;

const shown = (context) => {
  const route = context.ui.router.current();
  return route?.type === 'session' ? route.sessionID : undefined;
};

const idleOf = (event) => {
  const data = event?.data ?? event?.properties;
  if (event?.type === 'session.status' && data?.status?.type !== 'idle') return undefined;
  return typeof data?.sessionID === 'string' ? data.sessionID : undefined;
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
// terminal to the session it started. Returns the function that stops every watch and timer. Nothing here throws.
// The store is found from the shown session's own folder: through the configured CLI, `binary`, so one cockpit config
// follows every project, or, without one, through `manualHandoff` when it names that very folder.
export function handoffFollow(context, { now = Date.now, timers = { set: setTimeout, clear: clearTimeout }, importer = load,
  locate = stateOf } = {}) {
  const { binary, manualHandoff: manual } = context.options ?? {};
  const cli = typeof binary === 'string' && isAbsolute(binary) ? binary : undefined;
  if ((!cli && !manual) || typeof context.data?.on !== 'function') return () => {};
  const followed = new Set();
  let watch = null;
  let disposed = false;
  let lib;

  const stop = () => {
    if (watch?.timer !== undefined) timers.clear(watch.timer);
    watch = null;
  };

  async function stateFor(directory) {
    if (cli) return locate(cli, directory);
    if (manual?.directory === directory) return manual.state;
    throw new Error();
  }

  // The record that hands `old` on, or null to keep waiting; throws to give up.
  function successorOf({ old, since, directory, state }) {
    lib.requireTrustedFolder(directory);
    lib.requireTrustedFolder(state);
    const store = lib.openStore(state, { checkouts: [directory] });
    const { value, unread } = lib.lookStarted(store, old, { now: now() });
    if (unread) throw new Error();
    if (!value) return null;
    // A record made long before this idle is an earlier handoff the terminal already left, or one it came back from:
    // the gate of this idle may still replace it, so keep waiting.
    if (value.at < since - FOLLOW_FOR) return null;
    const successor = value.session ?? value.id;
    if (value.cwd !== directory || typeof successor !== 'string' || !FULL_ID.test(successor) || successor === old) {
      throw new Error();
    }
    return { successor, name: value.name };
  }

  async function tick(current) {
    if (watch !== current || disposed) return;
    try {
      if (shown(context) !== current.old) return stop();
      lib ??= { ...await importer('../aidrian/lib/handoff-markers.mjs'), ...await importer('../aidrian/lib/handoff-prepare.mjs') };
      if (watch !== current || disposed) return;
      current.state ??= await stateFor(current.directory);
      if (watch !== current || disposed) return;
      const found = successorOf(current);
      if (found) {
        stop();
        if (shown(context) !== current.old || followed.has(found.successor)) return;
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

  function idle(event) {
    try {
      const old = idleOf(event);
      if (disposed || !old || old !== shown(context) || watch?.old === old) return;
      const session = context.data.session?.get?.(old);
      const directory = session?.location?.directory;
      if (!session || session.parentID != null || !FULL_ID.test(old) || typeof directory !== 'string' || !isAbsolute(directory)) return;
      stop();
      watch = { old, since: now(), directory, state: undefined, timer: undefined };
      void tick(watch);
    } catch {
      stop();
    }
  }

  const off = [];
  for (const type of ['session.idle', 'session.status']) {
    try {
      const unsubscribe = context.data.on(type, idle);
      if (typeof unsubscribe === 'function') off.push(unsubscribe);
    } catch {
      // A host without this event leaves the other one.
    }
  }
  return () => {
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
}
