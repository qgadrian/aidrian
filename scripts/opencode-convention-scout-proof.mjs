// Opt-in synthetic project. Search only text delivered to the loopback model.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatch, run } from './opencode-identity-proof.mjs';

const agent = 'convention-scout';
const diff = '--- a/new.js\n+++ b/new.js\n@@ -1 +1 @@\n-send(value);\n+send(normalize(value));';
const snapshot = {
  'snapshot/current.js': 'send(normalize(value));',
  'snapshot/legacy.js': 'send(value);',
};
const deny = { action: '*', resource: '*', effect: 'deny' };
const allow = (action, resource) => ({ action, resource, effect: 'allow' });
export const permissions = [deny, allow('skill', 'knowledge'),
  ...Object.keys(snapshot).map(path => allow('read', path))];

export function reportFor(results) {
  assert.equal(results.length, 5);
  assert.match(results[0], /knowledge_BODY/u);
  for (const result of results.slice(3)) assert.match(result, /permission\.rejected/u);
  const files = Object.keys(snapshot);
  const matches = pattern => files.filter((_, i) => results[i + 1].includes(pattern));
  return { precedent: matches('send(normalize(value));'), counterexample: matches('send(value);'),
    alternative: matches('send(trim(value));') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const calls = [['skill', { id: 'knowledge' }],
    ...Object.keys(snapshot).map(path => ['read', { path }]),
    ['read', { path: 'snapshot/excluded.js' }], ['skill', { id: 'other' }]];
  const turns = [];
  await run({
    configure(dir, write) {
      mkdirSync(join(dir, 'snapshot'));
      for (const [path, text] of Object.entries({ ...snapshot, 'snapshot/excluded.js': 'EXCLUDED_BODY' })) {
        writeFileSync(join(dir, path), text, { mode: 0o400 });
      }
      for (const id of ['knowledge', 'other']) {
        const folder = join(dir, '.opencode/skills', id);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${id}\ndescription: Synthetic ${id}\n---\n${id}_BODY`);
      }
      write('.opencode/opencode.json', { agents: {
        build: { permissions: [deny, allow('subagent', agent)] },
        [agent]: { mode: 'subagent', description: 'Check conventions', system: 'Scout fixture', permissions },
      } });
      writeFileSync(join(dir, 'server.mjs'), `
        import { writeFileSync } from 'node:fs';
        export default { id: 'identity-proof', async setup(ctx) {
          writeFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(ctx.app.version));
        } };`);
    },
    calls(child) {
      return child ? calls : [['subagent', { ...dispatch, agent, prompt: `${dispatch.prompt}\n${diff}` }]];
    },
    observe(body, { child }) {
      if (child && body.tools?.length) turns.push(body);
    },
    verify(_, versions, read) {
      assert.equal(versions.length, 1);
      const version = proofVersion(versions[0]);
      assert.equal(turns.length, calls.length + 1);
      for (const body of turns) {
        assert.deepEqual(body.tools.map(t => t.function.name).sort(), ['read', 'skill']);
        assert.doesNotMatch(JSON.stringify(body.messages), /EXCLUDED_BODY|other_BODY/u);
      }
      const { messages } = turns.at(-1);
      assert.match(JSON.stringify(messages), /Scout fixture/u);
      assert.ok(JSON.stringify(messages.findLast(m => m.role === 'user')).includes(JSON.stringify(diff).slice(1, -1)));
      const results = messages.filter(m => m.role === 'tool').map(m => JSON.stringify(m.content));
      const report = reportFor(results);
      assert.deepEqual(report, { precedent: ['snapshot/current.js'], counterexample: ['snapshot/legacy.js'], alternative: [] });
      for (const [path, text] of Object.entries(snapshot)) assert.equal(read(path), text);
      console.log(JSON.stringify({ version, agent, report }));
    },
  });
}
