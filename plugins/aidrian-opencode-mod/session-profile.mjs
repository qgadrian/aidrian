import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionId } from '../aidrian/lib/hosts/opencode-dispatch.mjs';
import { nativeName } from '../aidrian/opencode/orchestration.mjs';

const choices = ['coordinatorProfile', 'aidrianModels', 'aidrianEfforts', 'modelAlternatives'];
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

export async function applyToSession(context, plan, { id, directory, name, checkPins }) {
  const { session } = context.client;
  const { dialog } = context.ui;
  const check = () => {
    if (openRoot(context, directory) !== id) throw new Error('The open session changed. Preview the profile again.');
    if (context.data.session.status(id) !== 'idle') throw new Error('This session is working. Apply the profile when it is idle.');
    checkPins();
  };
  check();
  const before = await session.get({ sessionID: id });
  const message = [`Orchestrator: ${nativeName(plan.model)}`];
  if (before.agent !== plan.agent) message.push(`Agent: ${before.agent ?? 'default'} → ${plan.agent}. Its instructions and permissions apply from the next reply.`);
  message.push(
    'New specialists use this profile. Specialists already started keep their model.',
    'The next reply can cost more: a different model starts without a prompt cache.',
    'The conversation so far is sent to the new model\'s provider. Other sessions and saved defaults stay as they are.',
  );
  const title = name === 'inherit' ? 'Use native inheritance in this session?' : `Apply ${name} to this session?`;
  if (await dialog.confirm({ title, message: message.join('\n') }) !== true) return;
  check();
  // An update replaces the whole metadata, so keep what other plugins stored.
  const { metadata } = await session.get({ sessionID: id });
  const kept = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => !choices.includes(key)));
  check();
  let stored;
  try {
    await session.switchAgent({ sessionID: id, agent: plan.agent });
    await session.switchModel({ sessionID: id, model: plan.model });
    // Last, so the profile label never names a profile whose model was not set.
    await session.update({ sessionID: id, metadata: { ...kept, ...plan.metadata } });
    stored = await session.get({ sessionID: id });
  } catch {
    stored = undefined;
  }
  if (stored?.agent !== plan.agent || !sameModel(stored.model, plan.model) || !sameChoices(stored.metadata, plan.metadata)) {
    throw new Error('The profile may be only partly applied. Apply it again, or check the agent and model before the next prompt.');
  }
  if (await promptFollows(context, plan.model)) return;
  await dialog.alert({ title: 'Check the prompt selection', message:
    `The session uses the profile, but the prompt holds an earlier model or agent choice that would replace it. Select ${plan.agent} and ${nativeName(plan.model)} before sending.` });
}
