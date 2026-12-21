import { sessionId } from '../aidrian/lib/hosts/opencode-dispatch.mjs';
import { load } from './load.mjs';

function idleRoot(ctx) {
  const route = ctx.ui.router.current();
  const id = route?.sessionID;
  if (route?.type !== 'session' || !sessionId(id)) return;
  const sessions = ctx.data.session;
  const root = sessions.get(id);
  if (root?.id !== id || root.parentID != null || root.fork != null || root.revert != null) return;
  if (sessions.status(id) === 'idle') return id;
}

function recordedCost(perModel, { priceFor, estimateCostUsd }) {
  for (const model of Object.keys(perModel)) {
    const price = priceFor(model);
    // History joins two IDs. Extra separators lose that boundary; lookup also strips variants.
    if (model.split('/').length !== 2 || !price?.exactIdentity || price.match !== model) return '';
  }
  const { total, unknownModels } = estimateCostUsd(perModel);
  if (unknownModels.length || !Number.isFinite(total)) return '';
  const amount = total === 0 ? '<0.0001' : total.toFixed(4);
  return ` Est. USD ${amount}`;
}

async function estimate(ctx) {
  const id = idleRoot(ctx);
  if (!id) return;
  const [{ readClientUsage }, { priceFor }, { aggregateUsage, estimateCostUsd, sumTokens }, session] = await Promise.all([
    load('../aidrian/lib/hosts/opencode-transcript.mjs'), load('../aidrian/lib/model-prices.mjs'),
    load('../aidrian/lib/transcript.mjs'), load('../aidrian/lib/session-length.mjs'),
  ]);
  const { BRIEF_CALLS, RESUME_TOKENS, handoffCost, sessionUsage } = session;
  const text = await readClientUsage(ctx.client, id);
  if (!text || idleRoot(ctx) !== id) return;
  const usage = sessionUsage(text);
  const { first, last, calls, compactions } = usage;
  if (![first, last].every(n => Number.isSafeInteger(n) && n > 0)) return;
  const { perModel } = aggregateUsage(text);
  const { input, output, cache_read, cache_write } = sumTokens(perModel);
  if (![input, output, cache_read, cache_write].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const { ratio, breakEven } = handoffCost(usage);
  const payoff = breakEven == null ? 'none' : `~${Math.ceil(breakEven)} more calls`;
  return [
    `Context tokens: first ${first}, latest ${last}`,
    `Calls: ${calls} · Compactions: ${compactions}`,
    `Recorded root replies (tokens):${recordedCost(perModel, { priceFor, estimateCostUsd })}`,
    `Uncached input: ${input} · Output incl. reasoning: ${output}`,
    `Cache read: ${cache_read} · Cache write: ${cache_write}`,
    `Current vs fresh: ~${ratio.toPrecision(3)}× · Break-even: ${payoff}`,
    `Defaults: ${BRIEF_CALLS} brief calls, ${RESUME_TOKENS} resume tokens`,
  ].join('\n');
}

export function handoffEstimate(ctx) {
  return {
    id: 'aidrian.handoff-estimate', title: 'Aidrian: Estimate handoff cost', palette: true,
    async run() {
      const message = await estimate(ctx).catch(() => null);
      await ctx.ui.dialog.alert({
        title: 'Handoff estimate',
        message: message ?? 'Unavailable. Stay on an idle root with recorded usage and no fork or revert.',
      });
    },
  };
}
