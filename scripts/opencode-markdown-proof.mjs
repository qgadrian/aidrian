// Opt-in macOS proof using a local Git install and a scripted loopback model.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';

const line = 'A synthetic sentence. '.repeat(8).trim();
const writes = [
  { path: 'long.md', content: `# Heading\n\n${line}\n` },
  { path: 'clean.md', content: '# Heading\n\nA synthetic sentence.\n' },
];

export function nextCall(body, step) {
  const results = body.messages.filter(message => message.role === 'tool');
  assert.equal(results.length, step);
  assert.ok(step <= writes.length);
  for (const [index, result] of results.entries()) {
    assert.equal(result.tool_call_id, `call_${index + 1}`);
    const success = `Created file successfully: ${writes[index].path}`;
    if (index === 1) assert.equal(result.content, success);
    else {
      assert.equal(result.content, `${success}
The write to long.md succeeded; do not repeat it. 1 line(s) you wrote exceed 100 characters:
  long.md:3: ${line.length} characters
Fix those lines with a follow-up edit: break at sentence boundaries, one sentence per line, never inside a backtick span or a link.`);
    }
  }
  return writes[step] ? ['write', writes[step]] : null;
}

function prepare({ dir, file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  // Only the committed package enters the synthetic repository's history.
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  writeFileSync(file('.aidrian/config.json'), '{"version":1,"docs":{"wrapLimit":100}}');
  return {
    call: nextCall,
    verify() {
      const installed = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
      assert.equal(installed.length, 1);
      for (const name of ['package.json', 'opencode/server.mjs', 'scripts/hook-markdown-wrap.mjs']) {
        assert.ok(readFileSync(file(`${installed[0]}/${name}`)).equals(readFileSync(file(`plugins/aidrian/${name}`))));
      }
      for (const write of writes) assert.equal(readFileSync(file(write.path), 'utf8'), write.content);
      console.log('OpenCode 2.6.6: the model received wrap feedback only for the long line. Both writes stayed intact.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare);
