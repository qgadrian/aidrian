import assert from 'node:assert/strict';

const prompt = 'Run direct child guards';
const middle = 'Dispatch nested guard probe';
const warmup = 'Finish initial guard turn';
export const completed = 'Initial guard turn complete';

export function planChild(kind, messages, results, calls) {
  const latest = JSON.stringify(messages.findLast((m) => m.role === 'user')?.content) ?? '';
  const dispatch = (text, sessionID) => ({ name: 'subagent',
    arguments: { agent: 'general', description: 'Check child guards', prompt: text, sessionID } });
  if (latest.includes(prompt)) return calls;
  if (latest.includes(warmup)) return [];
  if (latest.includes(middle)) return [dispatch(prompt)];
  if (kind === '--nested') return [dispatch(middle)];
  if (kind !== '--resumed') return [dispatch(prompt)];
  const plan = [dispatch(warmup)];
  const id = /sessionID: (ses_[a-zA-Z0-9]+)/u.exec(results[0])?.[1];
  if (id && latest.includes('<background-result') && latest.includes(completed)) plan.push(dispatch(prompt, id));
  return plan;
}

export function verifyDispatch(events, kind, tools) {
  const root = events[0].sessionID;
  const child = events.at(-1).sessionID;
  const parent = kind === '--nested' ? events[1].sessionID : root;
  const ids = kind === '--nested' ? [root, parent, child] : [root, child];
  for (const id of ids) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set(ids).size, ids.length);
  const dispatch = { sessionID: root, id: root, tool: 'subagent', agent: 'build' };
  const expected = [dispatch];
  if (kind === '--nested') expected.push({ sessionID: parent, id: parent, parentID: root, tool: 'subagent', agent: 'general' });
  if (kind === '--resumed') expected.push({ ...dispatch, resume: child });
  assert.deepEqual(events, [
    ...expected,
    ...tools.map(tool => ({ sessionID: child, id: child, parentID: parent, tool, agent: 'general' })),
  ]);
  return { root, child };
}
