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
  const { aidrianModels, aidrianFutureModels, aidrianNativeModels } = root.metadata;
  const choices = [aidrianModels, aidrianFutureModels, aidrianNativeModels].find(map => Object.hasOwn(map ?? {}, session.agent));
  if (!choices) return null;
  try {
    // launchPlan omits effort when the child uses its model's default.
    return identity({ variant: 'default', ...reference(choices[session.agent], session.agent) });
  } catch {
    return null;
  }
}

// Compare the recorded options only. A resumed child can reach the same model independently.
function compare(expected, observed, metadata, agent) {
  if (!expected) return 'unknown';
  const same = expected.providerID === observed.providerID && expected.id === observed.id;
  const difference = same ? 'different-variant' : 'different-model';
  if (same && (!expected.variant || !observed.variant)) return 'unknown-variant';
  if (same && expected.variant === observed.variant) return 'match';
  if (metadata?.modelAlternatives && metadata.aidrianEfforts) return difference;
  if (!metadata || !/^aidrian-[a-z][a-z0-9-]{0,79}$/u.test(agent) || agent === coordinator) return difference;
  const model = `${observed.providerID}/${observed.id}`;
  if (observed.providerID.includes('/') || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)+$/u.test(model) ||
      model.length > 256) return difference;
  const alternate = metadata.modelAlternatives?.[agent];
  if (typeof alternate === 'string') {
    if (same) return difference;
    if (!observed.variant && (alternate === model || alternate.startsWith(`${model}#`))) return 'unknown-variant';
    if (!/^[a-zA-Z0-9_-]{1,48}$/u.test(observed.variant ?? '')) return difference;
    const name = observed.variant === 'default' ? model : `${model}#${observed.variant}`;
    return alternate === name ? 'listed-alternative' : difference;
  }
  const options = metadata.aidrianEfforts?.[agent];
  if (same && Array.isArray(options) && options.length >= 2 && options.length <= 3 &&
      new Set(options).size === options.length && options.every(value => ['low', 'medium', 'high'].includes(value)) &&
      options.includes(expected.variant) && options.includes(observed.variant)) return 'listed-variant';
  return difference;
}

// Use Session.Info counters once, independently of how many messages the caller loaded.
export function usage({ tokens, cost }) {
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
  const installed = root !== session && Object.hasOwn(root.metadata.aidrianModels ?? {}, session.agent);
  const options = installed ? root.metadata : null;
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
    const row = observations.get(key) ?? { ...model, comparison: compare(expected, model, options, session.agent), messages: 0 };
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
    } else if (session.fork == null && !session.metadata?.coordinatorProfileApplied && session.agent === coordinator && label(session.metadata?.coordinatorProfile)) {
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
