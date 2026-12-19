// Exercise the production post-hook in a private project with a scripted loopback model.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const commands = ['node --test pass.test.mjs', 'node --test pass.test.mjs && exit 1'];

export function verifyChecks(rows) {
  assert.deepEqual(rows.map(({ command, pass, fail, status, agentId }) => ({ command, pass, fail, status, agentId })),
    ['passed', 'unjudged'].map(status => ({ command: commands[0], pass: 1, fail: 0, status, agentId: null })));
}

function checks({ run, dir, file }) {
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../probe-state' } }));
  writeFileSync(file('pass.test.mjs'), "import test from 'node:test';\ntest('probe', () => {});\n");
  run('git', 'add', '.aidrian/config.json', 'pass.test.mjs');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'fixture');
  const cli = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
  const state = run(cli, 'state').trim();
  assert.ok(path.resolve(state).startsWith(`${path.dirname(dir)}/probe-state`));
  return {
    call(body, step) {
      const results = body.messages.filter(message => message.role === 'tool');
      assert.equal(results.length, step);
      if (step) assert.match(results.at(-1).content, /pass 1/u);
      return step < commands.length ? ['shell', { command: commands[step] }] : null;
    },
    verify() {
      const sessions = path.join(state, 'sessions');
      const ids = readdirSync(sessions).filter(id => id.startsWith('ses_'));
      assert.equal(ids.length, 1);
      const log = readFileSync(path.join(sessions, ids[0], 'checks.jsonl'), 'utf8');
      verifyChecks(log.trim().split('\n').map(JSON.parse));
      console.log('The shared post-hook recorded a pass and withheld a pass after a later step failed.');
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSkillProof(checks, { separateCheckout: true });
