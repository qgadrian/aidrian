import assert from 'node:assert/strict';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';
import { prepareProject } from './opencode-embedded-stop-proof.mjs';
import { forward, legacyEntry, trial } from './opencode-embedded-readiness-proof.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function overlapGate() {
  const held = [];
  let timer, pair, failure, deadline;
  function clear() {
    clearTimeout(timer);
    for (const { res } of held) res.off('close', disconnected);
    return held.splice(0);
  }
  function fail(reason) {
    failure ??= Error(reason);
    for (const { res } of clear()) res.destroy();
    return true;
  }
  const disconnected = () => fail('Primary disconnected');
  const expired = () => fail('Primary overlap timeout');
  return {
    withhold(kind, requests, res, resume) {
      if (kind !== 'primary') return false;
      const { correlation } = requests.at(-1);
      held.push({ correlation, res, resume });
      if (failure || pair || !uuid.test(correlation) || res === held[0].res && held.length > 1) {
        return fail('Invalid or extra primary');
      }
      if (held.some(({ res }) => res.destroyed || res.socket?.destroyed || !res.writable ||
        res.headersSent || res.writableEnded)) return fail('Primary unavailable');
      if (held.length === 1) {
        res.once('close', disconnected);
        deadline = performance.now() + 10000;
        timer = setTimeout(expired, 10000);
        return true;
      }
      if (performance.now() >= deadline) return expired();
      if (held[0].correlation === correlation) return fail('Repeated primary');
      pair = held.map(row => row.correlation);
      for (const row of clear()) row.resume();
      return true;
    },
    evidence() {
      if (failure) throw failure;
      assert.ok(pair, 'Missing overlap');
      return pair;
    },
    close() { fail('Closed'); },
  };
}

export function correlationProbe(concurrent = false) {
  const expected = [], prompts = [], contexts = [], http = [], stored = [];
  return {
    async observe(session) {
      await session.hook('prompt', ({ sessionID, messageID, prompt }) => {
        prompts.push({ sessionID, messageID, text: prompt.text });
      });
      await session.hook('context', ({ sessionID, messages }) => {
        const users = messages.filter(m => m.role === 'user').map(m => m.content);
        contexts.push({ sessionID, users: structuredClone(users) });
      });
    },
    primary({ sessionID, request }) {
      const correlation = crypto.randomUUID();
      http.push({ sessionID, correlation });
      request.headers.set('x-proof-correlation', correlation);
    },
    async run(host, first, result) {
      const location = { directory: process.cwd() };
      const second = await host.sessions.create({ location });
      if (second.parentID != null || second.location?.directory !== location.directory || second.id === first.id) {
        throw Error('Expected another root in the same project');
      }
      expected.push({ sessionID: first.id, text: 'Amber probe' }, { sessionID: second.id, text: 'Blue probe' });
      for (const { sessionID } of expected) {
        assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
      }
      async function submit({ sessionID, text }) {
        await host.sessions.prompt({ sessionID, text });
        for (let attempt = 0; attempt < 100; attempt++) {
          const { data } = await host.message.list({ sessionID, order: 'asc', limit: 20 });
          if (data.at(-1)?.type === 'idle' && result.idle.includes(sessionID)) {
            if (data.at(-1).outcome !== 'succeeded') throw Error('Failed idle');
            stored.push({ sessionID, ids: data.filter(m => m.type === 'user').map(m => m.id), outcome: data.at(-1).outcome });
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Missing successful final idle');
      }
      if (concurrent) await Promise.all(expected.map(submit));
      else for (const root of expected) await submit(root);
      return Object.assign(result, { expected, prompts, contexts, http, stored });
    },
  };
}

export function verify(result, requests, { concurrent = false, overlap } = {}) {
  const { expected, prompts, contexts, http, stored } = result;
  assert.equal(result.ready, true);
  assert.equal(result.events.at(-1), 'closed');
  const roots = expected.map(e => e.sessionID);
  assert.equal(roots.length, 2);
  assert.equal(roots[0], result.id);
  assert.equal(new Set(roots).size, 2);
  assert.deepEqual(expected.map(e => e.text), ['Amber probe', 'Blue probe']);
  function match(actual, wanted) {
    if (concurrent) assert.deepEqual(actual.toSorted(), wanted.toSorted());
    else assert.deepEqual(actual, wanted);
  }
  for (const rows of [prompts, contexts, http, stored]) match(rows.map(row => row.sessionID), roots);
  match(result.idle, roots);
  match(result.reads, roots);
  assert.equal(new Set(prompts.map(p => p.messageID)).size, 2);
  assert.equal(new Set(http.map(h => h.correlation)).size, 2);
  const primary = requests.filter(r => r.kind === 'primary');
  assert.equal(primary.length, 2);
  const correlations = roots.map(id => http.find(row => row.sessionID === id).correlation);
  match(primary.map(row => row.correlation), correlations);
  if (concurrent) match(overlap ?? [], correlations);
  for (const { sessionID, text } of expected) {
    assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
    const byRoot = row => row.sessionID === sessionID;
    const { messageID, text: prompt } = prompts.find(byRoot);
    assert.match(messageID, /^msg_[a-zA-Z0-9]+$/u);
    assert.equal(prompt, text);
    assert.deepEqual(contexts.find(byRoot).users, [[{ type: 'text', text }]]);
    assert.deepEqual(stored.find(byRoot), { sessionID, ids: [messageID], outcome: 'succeeded' });
    const { correlation } = http.find(byRoot);
    assert.match(correlation, uuid);
    const receipt = primary.find(row => row.correlation === correlation);
    assert.deepEqual(receipt.messages.filter(m => m.role === 'user'), [{ role: 'user', content: text }]);
  }
}

if (import.meta.main ?? legacyEntry(process.argv[1], import.meta.filename, process.execArgv)) {
  const concurrent = process.argv.includes('--concurrent');
  const gate = concurrent ? overlapGate() : undefined;
  await runEmbedded((dir, cwd) => {
    prepareProject(dir, cwd, { mode: 'off' });
    const program = `
      import { OpenCode } from '@opencode/sdk';
      import assert from 'node:assert/strict';
      import { createEmbeddedPlugin } from 'aidrian/embedded';
      process.env.AIDRIAN_NODE = ${JSON.stringify(process.execPath)};
      ${forward}
      ${trial}
      ${correlationProbe}
      console.log(JSON.stringify(await trial(OpenCode, createEmbeddedPlugin, 'positive', 10000, correlationProbe(${concurrent}))));
    `;
    return { program, withhold: gate?.withhold, check(result, requests) {
      verify(result, requests, { concurrent, overlap: gate?.evidence() });
      if (concurrent) console.log('Both primary responses overlapped.');
      console.log('SDK 2.6.6: two roots matched prompt, context, primary receipt, stored message and successful idle.');
    }};
  }).finally(() => gate?.close());
}
