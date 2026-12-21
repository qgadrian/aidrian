import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './load.mjs';

// A CLI plugin can be connected to a remote server even when the paths agree.
// Keep the checked bytes local. Never put them into a client call or a dialog.
function candidate(context, cwd, { latestBrief, openStore, checkedCandidate, requireTrustedFolder }) {
  const { directory, state } = context.options.manualHandoff;
  const route = context.ui.router.current();
  const location = context.location ?? context.data.location.default();
  const session = route?.type === 'session' && context.data.session.get(route.sessionID);
  if (!session || session.parentID != null || session.id !== route.sessionID ||
      !/^ses_[A-Za-z0-9]+$/u.test(session.id) || location?.directory !== directory ||
      session.location?.directory !== directory || cwd() !== directory) throw new Error();
  requireTrustedFolder(directory);
  requireTrustedFolder(state);
  const store = openStore(state, { checkouts: [directory] });
  const { bytes, path, sha, copy } = checkedCandidate(store, () => {
    const name = latestBrief(store)?.name;
    return name && join(store.handoffs, name);
  });
  const summary = `Active session: ${session.id}\nNewest project brief: ${path}\nSHA-256: ${sha}\nLocal copy: ${copy}\nIntended new local session: ${directory}`;
  return { summary, bytes, copy, sha };
}

function existingCopy(copy, { matchesCheckedCopy, verificationGuidance }) {
  const message = matchesCheckedCopy(copy, { requirePrivate: true })
    ? `An identical local copy already exists.\n${verificationGuidance(copy)}`
    : `Local copy already exists: ${copy.copy}\nDo not use it.`;
  return { title: 'Manual handoff stopped', message: `${message}\nNothing was replaced. No prompt was sent.` };
}

export function manualHandoff(context, cwd = process.cwd, now = Date.now) {
  let busy = false;
  const { dialog } = context.ui;
  async function run() {
    if (busy) return;
    busy = true;
    let writing = false;
    try {
      const [markers, prepare] = await Promise.all([
        load('../aidrian/lib/handoff-markers.mjs'), load('../aidrian/lib/handoff-prepare.mjs'),
      ]);
      const lib = { ...markers, ...prepare };
      const before = candidate(context, cwd, lib);
      if (existsSync(before.copy)) {
        await dialog.alert(existingCopy(before, lib));
        return;
      }
      const started = now();
      const ok = await dialog.confirm({
        title: 'Prepare a local copy for manual handoff?',
        message: `${before.summary}\nNo session will open and no prompt will be sent.`,
        label: { confirm: 'Save local copy', cancel: 'Cancel' },
      });
      if (ok !== true) return;
      const next = candidate(context, cwd, lib);
      const age = now() - started;
      if (age < 0 || age > 60000 || next.summary !== before.summary) throw new Error();
      writing = true;
      try {
        lib.saveCheckedCopy(next);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        await dialog.alert(existingCopy(next, lib));
        return;
      }
      await dialog.alert({ title: 'Local copy verified', message: `${next.summary}\n` +
        `${lib.verificationGuidance(next)} In a fresh trusted local session in this checkout, ask:\n` +
        `Run session-continue --checked ${next.sha}\nNo prompt was sent.` });
    } catch {
      const message = writing
        ? 'Check for an existing or incomplete local copy. Nothing was replaced. Do not use it.'
        : 'Check the trusted project, active root and newest brief. Run aidrian handoff check again if needed.';
      await dialog.alert({ title: 'Manual handoff stopped', message: `${message} No prompt was sent.` });
    } finally {
      busy = false;
    }
  }
  return { id: 'aidrian.manual-handoff', title: 'Aidrian: Prepare checked brief for manual handoff', palette: true, run };
}
