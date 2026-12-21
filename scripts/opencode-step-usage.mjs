import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';

export function projectStep({ type, data }) {
  if (type !== 'session.step.started' && type !== 'session.step.ended') return;
  const { sessionID, assistantMessageID, model, tokens, cost } = data;
  const identity = { type, sessionID, assistantMessageID };
  if (type === 'session.step.started') return { ...identity, model: `${model.providerID}/${model.id}` };
  const { input, output, reasoning, cache } = tokens;
  return { ...identity, input, output, reasoning, read: cache.read, write: cache.write, cost };
}

export async function observeSteps(ctx, file) {
  for await (const event of ctx.event.subscribe()) {
    const row = projectStep(event);
    if (row) appendFileSync(file, JSON.stringify(row) + '\n');
  }
}

export function verifySteps(steps, idle) {
  assert.equal(new Set(idle.map(row => row.id)).size, 3);
  const expected = [idle[0], idle[2]].flatMap(({ sessionID, id }, index) => {
    const identity = { sessionID, assistantMessageID: id };
    const usage = index ? { input: 11, output: 5, read: 6 } : { input: 30, output: 3, read: 12 };
    return [
      { ...identity, type: 'session.step.started', model: 'localprobe/probe' },
      { ...identity, type: 'session.step.ended', ...usage, reasoning: 0, write: 0, cost: 0 },
    ];
  });
  assert.deepEqual(steps, expected);
}
