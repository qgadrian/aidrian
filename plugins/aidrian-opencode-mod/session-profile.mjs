import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionId } from '../aidrian/lib/hosts/opencode-dispatch.mjs';
import { coordinator, nativeConsent, nativeName, reference } from '../aidrian/opencode/orchestration.mjs';
import { planTable, routingTable } from './assignment-table.mjs';
import { validProfileName } from './rows.mjs';

// The routing half of a profile, which only an assignments-only apply writes and only a non-coordinator root uses.
// It is in the key set below, so a coordinator apply, which rewrites that whole set, removes a stale record.
export const routingKey = 'aidrianRouting';
const choices = ['coordinatorProfile', 'aidrianModels', 'aidrianFutureModels', 'aidrianNativeModels', 'aidrianEfforts', 'modelAlternatives', 'coordinatorProfileApplied', routingKey];
// The authorization half: which specialists may be dispatched at all, and on what consent. Only a coordinator apply
// writes these, so an assignments-only apply proves it left every one of them as it found them.
const authorization = choices.filter(key => key !== routingKey);
const sameModel = (model, ref) => Boolean(model) && nativeName(model) === nativeName(ref);
const providersOf = entries => [...new Set(entries.map(([id, choice]) => reference(choice, id).providerID))].sort();

export function sameChoices(metadata, plan, keys = choices) {
  return keys.every(key => isDeepStrictEqual(metadata?.[key], plan[key]));
}

// The root session on screen, when it belongs to the terminal's own project.
export function openRoot(context, directory) {
  const route = context.ui.router?.current?.();
  if (route?.type !== 'session' || !sessionId(route.sessionID)) return;
  const session = context.data.session?.get(route.sessionID);
  if (session?.id === route.sessionID && session.parentID == null && session.location?.directory === directory) return session.id;
}

// A model or agent picked in the prompt but not sent yet wins over the session's own on the next send.
async function promptFollows(context, ref) {
  for (let i = 0; i < 20; i++) {
    const shown = context.ui.model.current();
    if (sameModel(shown && { providerID: shown.providerID, id: shown.modelID, variant: shown.variant }, ref)) return true;
    await delay(50);
  }
  return false;
}

export async function selectNative(dialog, profile, metadata, directory) {
  const roles = profile.nativeRoles;
  if (!metadata.coordinatorProfile || !roles?.length) return true;
  const selected = new Map();
  for (;;) {
    const id = await dialog.select({ title: 'Optional native specialists · this session only', options: [
      { title: `Review assignments (${selected.size} selected)`, value: ':review' },
      ...roles.map(role => ({ title: `${selected.has(role.id) ? '✓ ' : ''}${role.id}`, value: role.id,
        footer: nativeName(role.ref), description: role.permissions })),
    ] });
    if (id === ':review') break;
    const role = roles.find(role => role.id === id);
    if (!role) return false;
    if (selected.delete(id)) continue;
    const { providerID, id: model, variant } = role.ref;
    selected.set(id, nativeConsent(directory, role, { model: `${providerID}/${model}`, ...(variant && { effort: variant }) }));
  }
  if (selected.size) metadata.aidrianNativeModels = Object.fromEntries(selected);
  return true;
}

export function profileNotice({ missingProductRoles, projectProductRoles, nativeRoles, emptyRoles }, { coordinatorProfile: named, aidrianFutureModels: future, aidrianNativeModels: native }, fork = false) {
  const lines = [];
  if (named && fork) lines.push('Native specialists are unavailable under named profiles on forks. Start a new orchestrator session to select them.');
  if (named && emptyRoles?.length) lines.push(`Not offered, empty prompt: ${emptyRoles.join(', ')}. Check the system text or {file:...} path.`);
  if (missingProductRoles?.length) {
    lines.push(`Product quorum incomplete. Missing roles: ${missingProductRoles.join(', ')}.`,
      'Enable matching packaged roles before product quorum.');
    if (named && missingProductRoles.some(id => !future?.[id])) {
      lines.push('For roles not covered below, preview and reapply the profile while idle after installation.');
    }
  }
  if (projectProductRoles?.length) {
    lines.push(`Product quorum project roles: ${projectProductRoles.join(', ')}.`);
    const missing = projectProductRoles.filter(id => !Object.hasOwn(native ?? {}, id));
    if (!named) lines.push('Availability unverified. Check these roles in OpenCode before product quorum.');
    else if (!fork && missing.length) lines.push(`Not authorized: ${missing.join(', ')}. Check installation and native model conflicts, then select explicitly.`);
  }
  if (lines.length) lines.push('Other work can continue.', '');
  if (native) {
    const groups = new Map();
    for (const [id, choice] of Object.entries(native)) {
      const permissions = nativeRoles.find(role => role.id === id).permissions;
      const key = `${nativeName(reference(choice, id))} · ${permissions}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    }
    lines.push('Authorize native specialists for this session only (fixed model · permission rules in order, scopes omitted):');
    for (const [key, ids] of groups) lines.push(`${ids.join(', ')}: ${key}`);
    lines.push('');
  }
  if (future) {
    const groups = new Map();
    for (const [id, choice] of Object.entries(future)) {
      const model = nativeName(reference(choice, id));
      if (!groups.has(model)) groups.set(model, []);
      groups.get(model).push(id);
    }
    lines.push('Also authorize these fixed models if matching packaged roles are installed later:');
    for (const [model, ids] of groups) lines.push(`${model}: ${ids.join(', ')}`);
    lines.push('');
  }
  return lines;
}

// The confirmation's lines: what the apply changes, what it leaves, and what it can cost. Each line that names an
// agent or a model is gated on the plan carrying one, so an assignments-only plan, which carries neither, never
// reads `Agent: build → undefined` on a path whose whole point is to change no agent.
function applyMessage(plan, before, profile, routed, entries) {
  const recorded = entries.length ? routingTable(entries) : 'No specialist model stays recorded for this session.';
  const message = [...profileNotice(profile, plan.metadata, before.fork), routed ? recorded : planTable(plan), ''];
  if (plan.agent !== undefined && before.agent !== plan.agent) message.push(`Agent: ${before.agent ?? 'default'} → ${plan.agent}. Its instructions and permissions apply from the next reply.`);
  // Nothing is listed on the clear path, so the line that speaks of the listed specialists is gated on there being
  // some: an empty record names what it returns the session to instead of describing a table it just said is absent.
  if (routed && entries.length) message.push('The listed specialists this session spawns take these models. No dispatch is restricted.');
  else if (routed) message.push('The specialists this session spawns go back to native inheritance. No dispatch was restricted, and none becomes restricted.');
  else if (plan.metadata.coordinatorProfile) message.push('Only listed specialists can receive new direct calls.');
  else message.push('Specialists not listed use the orchestrator model.');
  message.push('Specialists already started keep their model.');
  if (plan.model && !sameModel(before.model, plan.model)) message.push('The next reply can cost more: the new model starts without a prompt cache.');
  if (plan.model && before.model?.providerID !== plan.model.providerID) message.push(`The conversation so far is sent to ${plan.model.providerID}.`);
  // The table names each provider without saying what reaching it means, and every listed specialist sends its
  // context somewhere whether or not that provider is the session's own, so this line is unconditional here.
  if (entries.length) message.push(`Those specialists' context is sent to ${providersOf(entries).join(', ')} and may incur charges.`);
  message.push('Other sessions and saved defaults stay as they are.');
  return message.join('\n');
}

// What a failed apply tells the operator, which is not one sentence for both paths. The coordinator apply switched an
// agent and a model, so the prompt is where to look and applying again is the way through. The assignments-only apply
// switches neither: there is no agent or model to check there, and which of its three outcomes happened decides what
// the session now holds. A refusal before the write sent nothing; a write that went out without answering leaves the
// record unknown; and a write that landed on a root which became the coordinator is in the session and inert, since a
// coordinator root reads its confirmed choices and never a record beside them, so applying again changes nothing.
function failure(routed, reached, stored) {
  if (!routed) return 'The profile may be only partly applied. Apply it again, or check the agent and model before the next prompt.';
  if (reached === 'refused') return 'The specialist models were not recorded, and this session is exactly as it was. Apply the profile again while the session is idle.';
  if (reached === 'sent') return 'The specialist models may or may not have been recorded: the write went out and did not answer. Read this session in the cockpit, then apply the profile again while it is idle.';
  if (stored?.agent === coordinator) {
    return `The specialist models were recorded, but this session is now on ${coordinator}, which reads its own confirmed choices and ignores that record, so nothing routes from it. Switch this session back to the primary it had, or apply the profile on ${coordinator} to restrict its dispatches instead.`;
  }
  return 'The specialist models may be only partly recorded. Apply the profile again while the session is idle, or apply native inheritance to it to clear the record.';
}

function applyTitle(name, routed, entries) {
  if (!routed) return name === 'inherit' ? 'Use native inheritance in this session?' : `Apply ${name} to this session?`;
  if (!entries.length) return "Clear this session's specialist models?";
  return `Apply ${name} to this session's specialists?`;
}

// What the apply stores. A coordinator apply stores the plan's whole metadata and marks it applied. An
// assignments-only apply stores the routing key alone, never another key of the plan, so this path writes no
// authorization whatever a caller put in that plan, and the post-write assertion stays the backstop it was meant to
// be rather than the only thing keeping the promise. An empty record carries no key at all, so the key-preserving
// filter drops it and nothing re-adds it.
function assignedMetadata(plan, routed, entries) {
  if (!routed) return { ...plan.metadata, ...(plan.metadata.coordinatorProfile && { coordinatorProfileApplied: true }) };
  return entries.length ? { [routingKey]: plan.metadata[routingKey] } : {};
}

// A plan that carries no agent is an assignments-only apply: it records the models of the specialists this root
// spawns, writes the routing record alone, and calls neither switchAgent nor switchModel. That one signal, derived
// once here, decides the dialog, the key list, what is written, whether the native picker opens, and the assertions.
// So no caller can pair a routing write with the authorization keys' key list, a coordinator write with the routing
// key's, or a routing plan with an authorization key the write would carry.
export async function applyToSession(context, plan, { id, directory, name, checkPins, profile = {} }) {
  const { session } = context.client;
  const { dialog } = context.ui;
  const routed = plan.agent === undefined;
  const entries = Object.entries((routed && plan.metadata[routingKey]?.models) || {});
  // The status row reads the record's `profile` while the dispatch hook routes from its `models` and never reads the
  // name, so a record that routed under a name no surface can read would route every listed dispatch while the row
  // said no profile governs the session. Both halves go in together, or an empty record clears the key.
  if (entries.length && !validProfileName(plan.metadata[routingKey].profile)) {
    throw new Error('This profile has no name the session can record. Rename the profile, then apply it again.');
  }
  const keys = routed ? [routingKey] : choices;
  const check = () => {
    if (openRoot(context, directory) !== id) throw new Error('The open session changed. Preview the profile again.');
    if (context.data.session.status(id) !== 'idle') throw new Error('This session is working. Apply the profile when it is idle.');
    checkPins();
  };
  check();
  const before = await session.get({ sessionID: id });
  // The native picker authorizes specialists, which only a coordinator apply may do, so the path decides whether it
  // opens at all, rather than the contents of the plan it was handed.
  if (!routed && !before.fork && !await selectNative(dialog, profile, plan.metadata, directory)) return;
  // The plan was read again after the preview, so show exactly what gets stored.
  const message = applyMessage(plan, before, profile, routed, entries);
  if (await dialog.confirm({ title: applyTitle(name, routed, entries), message }) !== true) return;
  check();
  // Usage before this point belongs to other models, so profile outcomes leave the session out.
  const assigned = assignedMetadata(plan, routed, entries);
  let pre;
  let stored;
  // Where an assignments-only apply stopped, which decides what its failure message may claim about the session. The
  // coordinator path switches an agent and a model before any of this, so it never reads this value.
  let reached = 'refused';
  try {
    if (!routed) {
      await session.switchAgent({ sessionID: id, agent: plan.agent });
      await session.switchModel({ sessionID: id, model: plan.model });
    }
    // An update replaces the whole metadata, so read what other plugins stored just before it.
    const { metadata } = await session.get({ sessionID: id });
    pre = metadata ?? {};
    // Fail closed before the write: this path has switched neither agent nor model, so a read that came back without
    // an authorization key the confirmation was computed from leaves the session exactly as it was.
    if (routed && !sameChoices(pre, before.metadata ?? {}, authorization)) throw new Error('the authorization keys moved');
    const kept = Object.fromEntries(Object.entries(pre).filter(([key]) => !keys.includes(key)));
    // Last, so the profile label never names a profile whose model was not set.
    reached = 'sent';
    await session.update({ sessionID: id, metadata: { ...kept, ...assigned } });
    reached = 'written';
    stored = await session.get({ sessionID: id });
  } catch {
    stored = undefined;
  }
  // The update submits the whole metadata, so any key is droppable and not only a named one: compare the two reads
  // this path already took over every key either of them carried, minus the record the apply is there to change.
  const preserved = [...new Set([...Object.keys(pre ?? {}), ...Object.keys(stored?.metadata ?? {})])].filter(key => key !== routingKey);
  const switched = plan.model && (stored?.agent !== plan.agent || !sameModel(stored.model, plan.model));
  // A root that became the coordinator during the apply reads its confirmed choices and ignores the record, so no
  // success message may name a profile for a root where what was just written is inert. The read itself is required:
  // clearing a record stores no key, so every comparison below would hold vacuously against a failed read, and the
  // success toast would then read the agent off nothing.
  const intact = !routed ||
    (stored !== undefined && stored.agent !== coordinator && sameChoices(stored.metadata, pre ?? {}, preserved));
  if (switched || !intact || !sameChoices(stored?.metadata, assigned, keys)) {
    throw new Error(failure(routed, reached, stored));
  }
  if (routed) {
    const applied = entries.length ? `Profile ${name}` : 'Native inheritance';
    return context.ui.toast.show({ variant: 'success', message:
      `${applied} applied to the specialists this session spawns. It stays on ${stored.agent ?? 'default'} with its own model.` });
  }
  if (await promptFollows(context, plan.model)) {
    const applied = name === 'inherit' ? 'Native inheritance' : `Profile ${name}`;
    return context.ui.toast.show({ message: `${applied} applied to this session. Check that the prompt shows ${plan.agent}.`, variant: 'success' });
  }
  await dialog.alert({ title: 'Check the prompt selection', message:
    `The session has the new assignments, but the prompt still shows another model. An unsent choice there replaces the session's on the next send. Select ${plan.agent} and ${nativeName(plan.model)} before sending.` });
}
