import { createHash } from 'node:crypto';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { checkedSha, latestBrief, openStore, readContainedBrief, verifyKept } from '../aidrian/lib/handoff-markers.mjs';
import { stateHeld } from '../aidrian/lib/session-folder.mjs';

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
  for (const path of [directory, state]) {
    if (typeof path !== 'string' || !isAbsolute(path) || /[\p{C}\p{Zl}\p{Zp}]/u.test(path) ||
        realpathSync(path) !== path || !stateHeld(path)) throw new Error();
  }
  const store = openStore(state, { checkouts: [directory] });
  if (store.refused || realpathSync(store.handoffs) !== store.handoffs ||
      !stateHeld(store.handoffs) || !stateHeld(store.dir)) throw new Error();
  const name = latestBrief(store)?.name;
  if (!name) throw new Error();
  const sha = checkedSha(store, name);
  if (!sha) throw new Error();
  const { bytes, path } = readContainedBrief(store, join(store.handoffs, name));
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error();
  const copy = join(state, `continued-${sha}.md`);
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
      // Separate from the continuation store. Exclusive creation also covers other terminals.
      writing = true;
      writeFileSync(next.copy, next.bytes, { flag: 'wx', mode: 0o600 });
      if (!verifyKept(next.copy, next.sha).bytes?.equals(next.bytes)) throw new Error();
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
