import { coordinator, reference } from '../aidrian/opencode/orchestration.mjs';

const label = value => typeof value === 'string' && /^[\w.@:/-]{1,256}$/u.test(value) ? value : null;

function identity(model) {
  const providerID = label(model?.providerID);
  const id = label(model?.id);
  if (!providerID || !id) return null;
  return { providerID, id, variant: label(model.variant) };
}

function requested(root, session) {
  if (root === session) return identity(root.model);
  const choices = root.metadata.aidrianModels;
  if (!choices || !Object.hasOwn(choices, session.agent)) return null;
  try {
    return identity(reference(choices[session.agent], session.agent));
  } catch {
    return null;
  }
}

function compare(expected, observed) {
  if (!expected) return 'unknown';
  if (expected.providerID !== observed.providerID || expected.id !== observed.id) return 'different-model';
  if (!expected.variant || !observed.variant) return 'unknown-variant';
  return expected.variant === observed.variant ? 'match' : 'different-variant';
}

// Use Session.Info counters once, independently of how many messages the caller loaded.
function usage({ tokens, cost }) {
  const counts = [tokens?.input, tokens?.output, tokens?.reasoning, tokens?.cache?.read, tokens?.cache?.write];
  let total = null;
  if (counts.every(n => Number.isSafeInteger(n) && n >= 0)) {
    const count = counts.reduce((sum, n) => sum + n, 0);
    if (Number.isSafeInteger(count)) total = count;
  }
  return { tokens: total, cost: Number.isFinite(cost) && cost >= 0 ? cost : null };
}

function describe(root, { session, messages }) {
  const expected = requested(root, session);
  const observations = new Map();
  const boundary = session.revert?.messageID;
  const end = boundary ? messages?.findIndex(m => m.id === boundary) : messages?.length;
  const available = Array.isArray(messages) && end >= 0;
  let unidentified = 0;
  for (const message of available ? messages.slice(0, end) : []) {
    if (message.type !== 'assistant') continue;
    const model = identity(message.model);
    if (!model) {
      unidentified++;
      continue;
    }
    const key = JSON.stringify(model);
    const row = observations.get(key) ?? { ...model, comparison: compare(expected, model), messages: 0 };
    row.messages++;
    observations.set(key, row);
  }
  const outcome = ['succeeded', 'failed', 'interrupted'].includes(session.outcome) ? session.outcome : null;
  return {
    agent: label(session.agent), outcome, ...usage(session), requested: expected,
    observed: [...observations.values()], unidentified: available ? unidentified : null,
  };
}

// Explicit snapshots only. Restrict attribution to direct children of the selected roots.
export function profileOutcomes(records) {
  const seen = new Set();
  const children = new Map();
  const roots = [];
  for (const record of records) {
    const { session } = record;
    if (!label(session.id) || seen.has(session.id)) throw new Error('Expected unique session IDs.');
    seen.add(session.id);
    if (session.parentID) {
      if (!children.has(session.parentID)) children.set(session.parentID, []);
      children.get(session.parentID).push(record);
    } else if (session.agent === coordinator && label(session.metadata?.coordinatorProfile)) {
      roots.push(record);
    }
  }
  const profiles = new Map();
  for (const record of roots) {
    const root = record.session;
    const profile = root.metadata.coordinatorProfile;
    const group = profiles.get(profile) ?? {
      profile, outcomes: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 }, runs: [],
    };
    const summary = describe(root, record);
    group.outcomes[summary.outcome ?? 'unknown']++;
    group.runs.push({
      root: summary,
      children: (children.get(root.id) ?? []).map(child => describe(root, child)),
    });
    profiles.set(profile, group);
  }
  return [...profiles.values()];
}
