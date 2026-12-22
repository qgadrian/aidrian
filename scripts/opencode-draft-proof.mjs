// Opt-in macOS transport proof using a disposable Git snapshot.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion, proofVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';
import { prLines } from '../plugins/aidrian/lib/attribution.mjs';

export function draftFooter(version) {
  const author = { tool: 'OpenCode', version: proofVersion(version), provider: 'localprobe', model: 'probe' };
  return prLines(['tool', 'version', 'provider', 'model'], author).join('\n');
}

const read = file => readFileSync(file, 'utf8');
const title = 'docs: explain CSV export';
const draftBody = version => `## Summary
Explain how to export rows as CSV.

## Tests run
No automated tests run for this documentation example.

${draftFooter(version)}
`;
const url = 'https://example.invalid/probe/fixture/pull/7';
const view = ['pr', 'view', '7', '--json', 'number,title,body,isDraft,baseRefName'];
const create = file => ['pr', 'create', '--draft', '--base', 'main', '--title', title, '--body-file', file];

// Persist the actual arguments and body bytes. A view has no canned draft to fall back on.
const recorder = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('calls', JSON.stringify(args) + '\\n');
if (args[0] !== 'pr') process.exit(1);
if (args[1] === 'create') {
  const value = flag => args[args.indexOf(flag) + 1];
  const draft = { number: 7, title: value('--title'), body: fs.readFileSync(value('--body-file'), 'utf8'),
    isDraft: args.includes('--draft'), baseRefName: value('--base') };
  fs.writeFileSync('draft', JSON.stringify(draft), { flag: 'wx' });
  console.log('${url}');
} else if (args[1] === 'view' && args[2] === '7') {
  console.log(fs.readFileSync('draft', 'utf8'));
} else process.exit(1);
`;

export function verifyDraft(calls, file, result, version) {
  assert.deepEqual(calls, [create(file), view]);
  assert.deepEqual(JSON.parse(result), { number: 7, title, body: draftBody(version), isDraft: true, baseRefName: 'main' });
}

export function install({ dir, file, run, binary }) {
  const cli = binary ?? execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  const version = cliVersion(run(cli, '--version').trim());
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  run('git', 'add', '-f', 'plugins/aidrian');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  run('git', 'switch', '-qc', 'docs/export');
  const config = JSON.parse(read(file('opencode.json')));
  config.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(config));
  return version;
}

export function installedSkill({ dir, file }, skill = 'pr-write') {
  const paths = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
  assert.equal(paths.length, 1);
  const root = file(paths[0]);
  for (const name of ['opencode/server.mjs', 'opencode/install.mjs', `skills/${skill}/SKILL.md`]) {
    const installed = path.join(root, name);
    assert.equal(realpathSync(installed), installed);
    assert.equal(read(installed), read(file(`plugins/aidrian/${name}`)));
  }
  return path.join(root, 'skills', skill);
}

export function prepare(project) {
  const version = install(project);
  const { file } = project;
  const state = file('probe-state');
  mkdirSync(path.join(state, 'tmp'), { recursive: true });
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  writeFileSync(file('bin/gh'), recorder, { mode: 0o700 });
  const filename = path.join(state, 'tmp/pr-body-docs-export.md');
  const publish = `test "$(aidrian state)" = "$HOME/probe-state" || exit 1
cat > "$HOME/probe-state/tmp/pr-body-docs-export.md" <<'BODY'
${draftBody(version)}BODY
./bin/gh pr create --draft --base main --title "${title}" --body-file "$HOME/probe-state/tmp/pr-body-docs-export.md"`;
  let observed = [];
  return {
    call({ messages }, step) {
      const results = messages.filter(message => message.role === 'tool');
      assert.deepEqual(results.map(row => row.tool_call_id), ['call_1', 'call_2', 'call_3'].slice(0, step));
      if (!step) return ['skill', { id: 'pr-write' }];
      if (step === 1) {
        const base = installedSkill(project);
        assert.ok(results[0].content.includes(`Base directory for this skill: ${base}`));
        assert.ok(results[0].content.includes(read(path.join(base, 'SKILL.md')).split('\n---\n')[1].trim()));
        return ['shell', { command: publish }];
      }
      if (step === 2) {
        assert.equal(results[1].content.trim(), url);
        return ['shell', { command: `./bin/gh ${view.join(' ')}` }];
      }
      assert.equal(step, 3);
      observed = results;
      return null;
    },
    leafSteps: () => observed.length,
    verify() {
      verifyDraft(read(file('calls')).trim().split('\n').map(JSON.parse), filename, observed[2].content, version);
      console.log(`OpenCode ${version} loaded pr-write, created one simulated draft and read back its title and attributed body.`);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
