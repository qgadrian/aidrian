import assert from 'node:assert/strict';
import { runEmbedded } from './opencode-embedded-history-proof.mjs';
import { prepareProject } from './opencode-embedded-stop-proof.mjs';
import { forward, legacyEntry, trial } from './opencode-embedded-readiness-proof.mjs';

export function correlationProbe() {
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
      for (const { sessionID, text } of expected) {
        await host.sessions.prompt({ sessionID, text });
        for (let attempt = 0; attempt < 100; attempt++) {
          const { data } = await host.message.list({ sessionID, order: 'asc', limit: 20 });
          if (data.at(-1)?.type === 'idle' && result.idle.includes(sessionID)) {
            stored.push({ sessionID, ids: data.filter(m => m.type === 'user').map(m => m.id), outcome: data.at(-1).outcome });
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (stored.at(-1)?.sessionID !== sessionID || stored.at(-1).outcome !== 'succeeded') {
          throw Error('Missing successful final idle');
        }
      }
      return Object.assign(result, { expected, prompts, contexts, http, stored });
    },
  };
}

export function verify(result, requests) {
  const { expected, prompts, contexts, http, stored } = result;
  assert.equal(result.ready, true);
  assert.equal(result.events.at(-1), 'closed');
  const roots = expected.map(e => e.sessionID);
  assert.equal(roots.length, 2);
  assert.equal(roots[0], result.id);
  assert.equal(new Set(roots).size, 2);
  assert.deepEqual(expected.map(e => e.text), ['Amber probe', 'Blue probe']);
  for (const rows of [prompts, contexts, http, stored]) {
    assert.deepEqual(rows.map(row => row.sessionID), roots);
  }
  assert.deepEqual(result.idle, roots);
  assert.deepEqual(result.reads, roots);
  assert.equal(new Set(prompts.map(p => p.messageID)).size, 2);
  assert.equal(new Set(http.map(h => h.correlation)).size, 2);
  const primary = requests.filter(r => r.kind === 'primary');
  assert.equal(primary.length, 2);
  for (const [i, { sessionID, text }] of expected.entries()) {
    assert.match(sessionID, /^ses_[a-zA-Z0-9]+$/u);
    const { messageID } = prompts[i];
    assert.match(messageID, /^msg_[a-zA-Z0-9]+$/u);
    assert.equal(prompts[i].text, text);
    assert.deepEqual(contexts[i].users, [[{ type: 'text', text }]]);
    assert.deepEqual(stored[i], { sessionID, ids: [messageID], outcome: 'succeeded' });
    assert.match(http[i].correlation, /^\S+$/u);
    assert.equal(primary[i].correlation, http[i].correlation);
    assert.deepEqual(primary[i].messages.filter(m => m.role === 'user'), [{ role: 'user', content: text }]);
  }
}

if (import.meta.main ?? legacyEntry(process.argv[1], import.meta.filename, process.execArgv)) {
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
      console.log(JSON.stringify(await trial(OpenCode, createEmbeddedPlugin, 'positive', 10000, correlationProbe())));
    `;
    return { program, check(result, requests) {
      verify(result, requests);
      console.log('SDK 2.6.6: two roots matched prompt, context, primary receipt, stored message and successful idle.');
    }};
  });
}
