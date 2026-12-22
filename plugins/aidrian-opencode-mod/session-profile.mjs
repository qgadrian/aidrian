import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionId } from '../aidrian/lib/hosts/opencode-dispatch.mjs';
import { nativeName, reference } from '../aidrian/opencode/orchestration.mjs';
import { planTable } from './assignment-table.mjs';

const choices = ['coordinatorProfile', 'aidrianModels', 'aidrianFutureModels', 'aidrianEfforts', 'modelAlternatives', 'coordinatorProfileApplied'];
const sameModel = (model, ref) => Boolean(model) && nativeName(model) === nativeName(ref);

export function sameChoices(metadata, plan) {
  return choices.every(key => isDeepStrictEqual(metadata?.[key], plan[key]));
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

export function profileNotice({ missingProductRoles, projectProductRoles }, { coordinatorProfile: named, aidrianFutureModels: future }) {
  const lines = [];
  if (missingProductRoles?.length) {
    lines.push(`Product quorum incomplete. Missing roles: ${missingProductRoles.join(', ')}.`,
      'Enable matching packaged roles before product quorum.');
    if (named && missingProductRoles.some(id => !future?.[id])) {
      lines.push('For roles not covered below, preview and reapply the profile while idle after installation.');
    }
  }
  if (projectProductRoles?.length) {
    lines.push(`Product quorum project roles: ${projectProductRoles.join(', ')}.`);
    if (named) lines.push('Named profiles do not support project roles. Use native inheritance and verify availability in OpenCode.');
    else lines.push('Availability unverified. Check these roles in OpenCode before product quorum.');
  }
  if (lines.length) lines.push('Other work can continue.', '');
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

export async function applyToSession(context, plan, { id, directory, name, checkPins, profile = {} }) {
  const { session } = context.client;
  const { dialog } = context.ui;
  const check = () => {
    if (openRoot(context, directory) !== id) throw new Error('The open session changed. Preview the profile again.');
    if (context.data.session.status(id) !== 'idle') throw new Error('This session is working. Apply the profile when it is idle.');
    checkPins();
  };
  check();
  const before = await session.get({ sessionID: id });
  // The plan was read again after the preview, so show exactly what gets stored.
  const message = [...profileNotice(profile, plan.metadata), planTable(plan), ''];
  if (before.agent !== plan.agent) message.push(`Agent: ${before.agent ?? 'default'} → ${plan.agent}. Its instructions and permissions apply from the next reply.`);
  if (plan.metadata.coordinatorProfile) message.push('Only listed specialists can receive new direct calls.');
  else message.push('Specialists not listed use the orchestrator model.');
  message.push('Specialists already started keep their model.');
  if (!sameModel(before.model, plan.model)) message.push('The next reply can cost more: the new model starts without a prompt cache.');
  if (before.model?.providerID !== plan.model.providerID) message.push(`The conversation so far is sent to ${plan.model.providerID}.`);
  message.push('Other sessions and saved defaults stay as they are.');
  const title = name === 'inherit' ? 'Use native inheritance in this session?' : `Apply ${name} to this session?`;
  if (await dialog.confirm({ title, message: message.join('\n') }) !== true) return;
  check();
  // Usage before this point belongs to other models, so profile outcomes leave the session out.
  const assigned = { ...plan.metadata, ...(plan.metadata.coordinatorProfile && { coordinatorProfileApplied: true }) };
  let stored;
  try {
    await session.switchAgent({ sessionID: id, agent: plan.agent });
    await session.switchModel({ sessionID: id, model: plan.model });
    // An update replaces the whole metadata, so read what other plugins stored just before it.
    const { metadata } = await session.get({ sessionID: id });
    const kept = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => !choices.includes(key)));
    // Last, so the profile label never names a profile whose model was not set.
    await session.update({ sessionID: id, metadata: { ...kept, ...assigned } });
    stored = await session.get({ sessionID: id });
  } catch {
    stored = undefined;
  }
  if (stored?.agent !== plan.agent || !sameModel(stored.model, plan.model) || !sameChoices(stored.metadata, assigned)) {
    throw new Error('The profile may be only partly applied. Apply it again, or check the agent and model before the next prompt.');
  }
  if (await promptFollows(context, plan.model)) {
    const applied = name === 'inherit' ? 'Native inheritance' : `Profile ${name}`;
    return context.ui.toast.show({ message: `${applied} applied to this session. Check that the prompt shows ${plan.agent}.`, variant: 'success' });
  }
  await dialog.alert({ title: 'Check the prompt selection', message:
    `The session has the new assignments, but the prompt still shows another model. An unsent choice there replaces the session's on the next send. Select ${plan.agent} and ${nativeName(plan.model)} before sending.` });
}
