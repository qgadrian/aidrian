// Opt-in macOS proof using a local Git install and a scripted loopback model.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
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

const wrapped = line.replaceAll('. ', '.\n');
const edit = { path: 'long.md', oldString: line, newString: wrapped };
const replies = [
  `Created file successfully: long.md
The write to long.md succeeded; do not repeat it. 1 line(s) you wrote exceed 100 characters:
  long.md:3: ${line.length} characters
Fix those lines with a follow-up edit: break at sentence boundaries, one sentence per line, never inside a backtick span or a link.`,
  'Created file successfully: clean.md',
  'Edited long.md (1 replacement)',
];

export function nextCall(body, step) {
  const results = body.messages.filter(message => message.role === 'tool');
  assert.equal(results.length, step);
  assert.ok(step <= replies.length);
  for (const [index, result] of results.entries()) {
    assert.equal(result.tool_call_id, `call_${index + 1}`);
    assert.equal(result.content, replies[index]);
  }
  if (writes[step]) return ['write', writes[step]];
  return step === writes.length ? ['edit', edit] : null;
}

export function verifyFiles(file, fixed) {
  for (const write of writes) {
    const expected = fixed ? write.content.replace(line, wrapped) : write.content;
    assert.deepEqual(readFileSync(file(write.path)), Buffer.from(expected));
  }
}

function prepare({ dir, file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  const version = cliVersion(run(binary, '--version').trim());
  // Only the committed package enters the synthetic repository's history.
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  const config = JSON.parse(readFileSync(file('opencode.json'), 'utf8'));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  writeFileSync(file('.aidrian/config.json'), '{"version":1,"docs":{"wrapLimit":100}}');
  let checked = 0;
  return {
    call(body, step) {
      const call = nextCall(body, step);
      if (step === writes.length) verifyFiles(file, false);
      checked = step;
      return call;
    },
    leafSteps: () => checked,
    verify() {
      const installed = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
      assert.equal(installed.length, 1);
      for (const name of ['package.json', 'opencode/server.mjs', 'scripts/hook-markdown-wrap.mjs']) {
        assert.ok(readFileSync(file(`${installed[0]}/${name}`)).equals(readFileSync(file(`plugins/aidrian/${name}`))));
      }
      verifyFiles(file, true);
      console.log(`OpenCode ${version}: both writes verified. One scripted edit wrapped long.md:3 without another warning.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare);
