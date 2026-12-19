// Exercise the production post-hook in a private project with a scripted loopback model.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';
import { completed, planChild, verifyDispatch } from './opencode-child-plan.mjs';

const commands = ['node --test pass.test.mjs', 'node --test pass.test.mjs && exit 1'];

export function verifyChecks(rows, agent = null) {
  assert.deepEqual(rows.map(({ command, pass, fail, status, agentId }) => ({ command, pass, fail, status, agentId })),
    ['passed', 'unjudged'].map(status => ({ command: commands[0], pass: 1, fail: 0, status, agentId: agent })));
}

function observe(file, dir) {
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins.push(dir);
  config.model = 'localprobe/probe';
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  writeFileSync(file('package.json'), JSON.stringify({ name: 'check-observer', type: 'module', exports: { '.': './server.mjs' } }));
  writeFileSync(file('server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'check-observer', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const { id, parentID } = await ctx.session.get({ sessionID });
        const event = { sessionID, id, parentID, tool, agent, resume: input.sessionID };
        appendFileSync(${JSON.stringify(file('events'))}, JSON.stringify(event) + '\\n');
      });
    } };
  `);
}

function checks({ run, dir, file }) {
  const kind = process.argv[2];
  assert.ok([undefined, '--child', '--nested', '--resumed'].includes(kind));
  if (kind) observe(file, dir);
  const calls = commands.map(command => ({ name: 'shell', arguments: { command } }));
  let reply;
  let leafSteps = 0;
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../probe-state' } }));
  writeFileSync(file('pass.test.mjs'), "import test from 'node:test';\ntest('probe', () => {});\n");
  run('git', 'add', '.aidrian/config.json', 'pass.test.mjs');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  const cli = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
  const state = run(cli, 'state').trim();
  assert.ok(path.resolve(state).startsWith(`${path.dirname(dir)}/probe-state`));
  return {
    reply: kind ? () => reply : undefined,
    leafSteps: kind ? () => leafSteps : undefined,
    call(body) {
      const results = body.messages.filter(message => message.role === 'tool').map(message => message.content);
      const plan = kind ? planChild(kind, body.messages, results, calls) : calls;
      reply = plan.length ? 'done' : completed;
      if (plan === calls) {
        assert.equal(results.length, leafSteps++);
        for (const result of results) assert.match(result, /pass 1/u);
      }
      const call = plan[results.length];
      return call ? [call.name, call.arguments] : null;
    },
    verify() {
      const sessions = path.join(state, 'sessions');
      const ids = readdirSync(sessions).filter(id => id.startsWith('ses_'));
      if (!kind) assert.equal(ids.length, 1);
      assert.equal(leafSteps, 3);
      const observed = kind && verifyDispatch(readFileSync(file('events'), 'utf8').trim().split('\n').map(JSON.parse),
        kind, calls.map(call => call.name));
      const writers = ids.filter(id => readdirSync(path.join(sessions, id)).includes('checks.jsonl'));
      assert.equal(writers.length, 1);
      if (observed) assert.equal(writers[0], observed.root);
      const log = readFileSync(path.join(sessions, writers[0], 'checks.jsonl'), 'utf8');
      verifyChecks(log.trim().split('\n').map(JSON.parse), observed?.child);
      console.log('The shared post-hook recorded a pass and withheld a pass after a later step failed.');
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSkillProof(checks, { separateCheckout: true });
