import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { runSkillProof } from './opencode-health-proof.mjs';

// The shared terms rule emits PreToolUse context. Bash rules only allow or deny.
const write = { path: 'sample.md', content: 'guest\n' };
const warning = `The write adds 1 term(s) the project's terms file warns about; use the replacements in a follow-up edit:
  sample.md:1: "guest" -> use "visitor" [probe]`;

export function nextCall({ messages }, step) {
  const results = messages.filter(message => message.role === 'tool');
  assert.equal(results.length, step);
  assert.ok(step <= 2);
  assert.equal(JSON.stringify(messages).split('terms file warns about').length, step ? 2 : 1);
  if (!step) return ['write', write];
  assert.equal(results[0].tool_call_id, 'call_1');
  assert.equal(results[0].content, `Created file successfully: sample.md\n${warning}`);
  if (step === 1) return ['shell', { command: 'printf control' }];
  assert.equal(results[1].tool_call_id, 'call_2');
  assert.equal(results[1].content, 'control');
  return null;
}

function prepare({ file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  console.log(`OpenCode ${cliVersion(run(binary, '--version').trim())}`);
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [{ package: config.plugins[0], options: { sessionGuards: true } }];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  writeFileSync(file('.aidrian/config.json'), '{"version":1,"terms":{"file":".aidrian/terms.json"}}');
  writeFileSync(file('.aidrian/terms.json'), JSON.stringify({
    version: 1, rules: [{ id: 'probe', severity: 'warn', terms: { guest: 'visitor' } }],
  }));
  return {
    call: nextCall,
    verify() {
      assert.equal(readFileSync(file(write.path), 'utf8'), write.content);
      console.log('The model received one terms warning on the successful write and a clean shell result.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare);
