import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { latestBrief, openStore } from '../aidrian/lib/handoff-markers.mjs';
import { checkedCandidate, requireTrustedFolder, saveCheckedCopy } from '../aidrian/lib/handoff-prepare.mjs';

// A CLI plugin can be connected to a remote server even when the paths agree.
// Keep the checked bytes local. Never put them into a client call or a dialog.
function candidate(context, cwd) {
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

export function manualHandoff(context, cwd = process.cwd, now = Date.now) {
  let busy = false;
  const { dialog } = context.ui;
  async function run() {
    if (busy) return;
    busy = true;
    let writing = false;
    try {
      const before = candidate(context, cwd);
      if (existsSync(before.copy)) {
        await dialog.alert({ title: 'Manual handoff stopped',
          message: `Local copy already exists: ${before.copy}\nVerify it before use. No prompt was sent.` });
        return;
      }
      const started = now();
      const ok = await dialog.confirm({
        title: 'Prepare a local copy for manual handoff?',
        message: `${before.summary}\nNo session will open and no prompt will be sent.`,
        label: { confirm: 'Save local copy', cancel: 'Cancel' },
      });
      if (ok !== true) return;
      const next = candidate(context, cwd);
      const age = now() - started;
      if (age < 0 || age > 60000 || next.summary !== before.summary) throw new Error();
      writing = true;
      saveCheckedCopy(next);
      await dialog.alert({ title: 'Local copy verified', message: `${next.summary}\n` +
        'Run aidrian handoff verify locally with the quoted copy path and SHA-256 above. Stop on failure. ' +
        'Review its printed output before sharing. In a fresh trusted local session in this checkout, ask:\n' +
        `Run session-continue --checked ${next.sha}\nNo prompt was sent.` });
    } catch {
      const message = writing
        ? 'Check for an existing or incomplete local copy. Nothing was replaced. Verify before use.'
        : 'Check the trusted project, active root and newest brief. Run aidrian handoff check again if needed.';
      await dialog.alert({ title: 'Manual handoff stopped', message: `${message} No prompt was sent.` });
    } finally {
      busy = false;
    }
  }
  return { id: 'aidrian.manual-handoff', title: 'Aidrian: Prepare checked brief for manual handoff', palette: true, run };
}
