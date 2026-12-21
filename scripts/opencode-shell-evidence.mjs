// One collector per disposable OpenCode context. Kept outside the installed plugin.
import path from 'node:path';

const session = id => typeof id === 'string' && /^ses_[a-zA-Z0-9]{1,124}$/u.test(id);
const shell = id => typeof id === 'string' && /^sh_[a-zA-Z0-9]{1,125}$/u.test(id);
const message = id => typeof id === 'string' && /^msg_[a-zA-Z0-9]{1,124}$/u.test(id);
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim() !== '' && !value.includes('\0');

function launch(agent, callID, pid, cwd, command) {
  if (!session(agent) || typeof callID !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/u.test(callID)) return;
  if (!Number.isSafeInteger(pid) || pid <= 0 || !bounded(cwd, 4096) || !path.isAbsolute(cwd)) return;
  if (!bounded(command, 16384)) return;
  return { agent, callID, pid, cwd, command };
}

function created(info) {
  const meta = info?.metadata;
  if (info?.status !== 'running' || meta?.background !== true) return;
  return launch(meta.sessionID, meta.callID, info.pid, info.cwd, info.command);
}

// Accept the bridge's resolved callOf result only. Its turn comes from childTurn at execute.after;
// a later wake or resume must never supply a replacement turn or directory.
function running({ event, root, agent, turn, cwd, skip }) {
  const { input, result, id, messageID } = event;
  const meta = result?.metadata;
  const output = result?.output;
  if (skip || !session(root) || root === agent || event.sessionID !== agent ||
      !message(turn) || !message(messageID) || turn === messageID) return;
  if (event.status !== 'completed' || input?.background !== true || meta?.status !== 'running' ||
      output?.exitCode !== null || meta.pid !== output.pid || meta.shellID !== output.shellID) return;
  const fields = launch(agent, id, meta.pid, cwd, input.command);
  if (fields) return { ...fields, root, turn, messageID };
}

// Tombstones prevent replay. Saturation stops admission instead of evicting an ambiguous
// or consumed ID. Only pending launches keep a bounded command; no result text is copied.
export function shellEvidence() {
  const slots = new Map();
  const deleted = new Set();
  const calls = new Map();
  const limit = 256;

  function add(id, key, value) {
    if (!shell(id) || deleted.size >= limit) return;
    if (!slots.has(id) && slots.size >= limit) return;
    const slot = slots.get(id) ?? {};
    if (!value || slots.get(id) === null || Object.hasOwn(slot, key) ||
        deleted.has(value.agent) || deleted.has(value.root)) {
      slots.set(id, null);
      return;
    }
    slot[key] = value;
    slots.set(id, slot);
    const { start, after, end } = slot;
    if (!start || !after) return;
    if (Object.keys(start).some(field => start[field] !== after[field])) {
      slots.set(id, null);
      return;
    }
    if (!end) return;
    slots.set(id, null);
    return { ...after, shellID: id, exitCode: end.exit };
  }

  function observe(event) {
    const data = event?.data;
    if (event?.type === 'shell.created') return add(data?.info?.id, 'start', created(data?.info));
    if (event?.type === 'shell.exited') {
      // The observed exit has no owner. Do not ignore a different schema's attribution.
      const valid = data?.status === 'exited' && Number.isSafeInteger(data.exit) && data.exit >= 0 &&
        Object.keys(data).every(key => ['id', 'status', 'exit'].includes(key));
      return add(data?.id, 'end', valid && { exit: data.exit });
    }
    if (event?.type !== 'session.deleted' || !session(data?.sessionID) || deleted.size >= limit) return;
    const id = data.sessionID;
    deleted.add(id);
    for (const [key, slot] of slots) {
      if (deleted.size === limit || slot?.start?.agent === id || slot?.after?.agent === id ||
          slot?.after?.root === id) slots.set(key, null);
    }
  }

  function after(call) {
    if (call?.event?.tool !== 'shell') return;
    const { result, sessionID, messageID, id: callID } = call.event;
    const id = result?.metadata?.shellID;
    const other = result?.output?.shellID;
    // Reject a repeated tool identity even if its second shell cannot enter the map.
    if (session(sessionID) && message(messageID) && bounded(callID, 128)) {
      const key = JSON.stringify([sessionID, messageID, callID]);
      if (calls.has(key) || calls.size >= limit) {
        const prior = calls.get(key);
        if (slots.has(prior)) slots.set(prior, null);
        add(other, 'after', null);
        return add(id, 'after', null);
      }
      calls.set(key, shell(id) ? id : null);
    }
    if (id !== other) add(other, 'after', null);
    return add(id, 'after', running(call));
  }

  function pending(id) {
    const slot = slots.get(id);
    if (slot?.start && slot.after && !slot.end) return { ...slot.after, shellID: id };
  }
  return { observe, after, pending };
}
