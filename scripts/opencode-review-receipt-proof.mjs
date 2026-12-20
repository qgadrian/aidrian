// Opt-in macOS transport proof. The loopback provider scripts the clean verdict.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

export const config = { version: 1, github: { markReady: 'ask' }, review: { engine: 'self', record: 'local' } };
const agent = 'aidrian-code-reviewer';
const description = 'Review local change';
const verdict = '{"findings":[]}';
const review = 'aidrian pr review 7';
const read = file => readFileSync(file, 'utf8');

export function passFor(out, head) {
  assert.deepEqual([out.status, out.pr, out.head, out.dispatch?.length], ['dispatch', 7, head, 1]);
  const [pass] = out.dispatch;
  assert.deepEqual([pass.agent, pass.head, pass.flows], ['code-reviewer', head, []]);
  assert.ok(pass.brief.includes(head));
  return pass;
}

export function received(out, head) {
  assert.deepEqual([out.status, out.pr, out.head], ['received', 7, head]);
}

export function completed(messages, id) {
  const index = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === id);
  const session = messages[index]?.content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(session);
  const expected = `<background-result kind="subagent" sessionID="${session}" state="completed" description="${description}">
${verdict}
</background-result>`;
  return messages.slice(index + 1).some(m => m.role === 'user' && m.content === expected);
}

function install({ dir, file, run }) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  assert.equal(run(binary, '--version').trim(), 'opencode v2.6.6');
  const source = path.join(path.dirname(dir), 'source');
  mkdirSync(source);
  const archive = path.join(source, 'plugin.tar');
  run('git', '-C', path.resolve(import.meta.dirname, '..'), 'archive', '-o', archive, 'HEAD', 'plugins/aidrian');
  run('tar', '-C', source, '-xf', archive);
  const git = (...args) => run('git', '-C', source, ...args);
  git('init', '-q', '-b', 'main');
  git('add', 'plugins/aidrian');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  const plugin = `git+${pathToFileURL(source).href}#main::path:plugins/aidrian`;
  const settings = file('opencode.json');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), plugins: [plugin] }));
  const snippet = agentSnippet([agent]);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  return snippet.agents[agent].system.trim();
}

function pull({ dir, file, run }) {
  const state = path.join(path.dirname(dir), 'local-state');
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ ...config, state: { dir: state } }));
  const git = (...args) => run('git', ...args).trim();
  git('config', 'user.name', 'probe');
  git('config', 'user.email', 'probe@example.invalid');
  mkdirSync(file('src'));
  writeFileSync(file('src/app.js'), 'export const app = 1;\n');
  git('add', '.aidrian/config.json', 'src/app.js');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'feat');
  writeFileSync(file('src/app.js'), 'export const app = 2;\n');
  git('commit', '-qam', 'change');
  const head = git('rev-parse', 'HEAD');
  const change = { number: 7, headRefOid: head, baseRefName: 'main', url: 'https://github.com/o/r/pull/7',
    isCrossRepository: false, isDraft: true };
  writeFileSync(file('bin/gh'), `#!/bin/sh
echo "$@" >> "$HOME/forge.log"
case "$*" in
  "repo view --json nameWithOwner") echo '{"nameWithOwner":"o/r"}' ;;
  "pr view 7 --json "*) echo '${JSON.stringify(change)}' ;;
  "api repos/o/r/issues/7/comments --paginate --slurp") echo '[[]]' ;;
  *) echo refused >> "$HOME/forge.log"; exit 1 ;;
esac\n`, { mode: 0o700 });
  return { head, state };
}

function prepare(project) {
  const { file, run } = project;
  const system = install(project);
  const { head, state } = pull(project);
  let id, prompt, answer;
  const seen = new Set();
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      answer = 'Waiting for review.';
      if (messages.some(m => m.role === 'system' && m.content.includes(system))) {
        assert.ok(id && messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
        assert.ok(!tools.some(t => ['edit', 'write', 'patch', 'subagent'].includes(t.function.name)));
        if (!results.length) return ['shell', { command: `git diff main ${head} -- src/app.js` }];
        assert.match(results[0], /-export const app = 1;\n\+export const app = 2;/u);
        seen.add('diff');
        answer = verdict;
        return;
      }
      if (!results.length) return ['skill', { id: 'pr-review-loop' }];
      assert.match(results[0], /# pr-review-loop/u);
      if (results.length === 1) return ['shell', { command: 'command -v aidrian' }];
      assert.match(results[1].trim(), /\/cache\/opencode\/npm\/git-source-[a-f0-9]+\/\d+\/node_modules\/aidrian\/bin\/aidrian$/u);
      const skills = path.resolve(path.dirname(results[1].trim()), '../skills');
      for (const reference of ['orchestration/references/review-rules.md', 'pr-product-feedback/references/in-a-flow.md']) {
        assert.ok(results[0].includes(reference.split('/')[0]) && results[0].includes(path.basename(reference)));
        assert.equal(read(path.join(skills, reference)), read(path.resolve(import.meta.dirname, '../plugins/aidrian/skills', reference)));
      }
      if (results.length === 2) return ['shell', { command: review }];
      const pass = passFor(JSON.parse(results[2]), head);
      seen.add('dispatch');
      if (!id) {
        id = `call_${step + 1}`;
        prompt = JSON.stringify(pass);
        return ['subagent', { agent, description, prompt }];
      }
      if (!completed(messages, id)) return;
      assert.ok(seen.has('diff'));
      const findings = pass.record.match(/--findings-file '([^']+)'$/u)?.[1];
      assert.equal(path.dirname(findings), path.join(state, 'tmp/review-7-o--r'));
      assert.equal(pass.record, `aidrian pr attest 7 --pass agent:code-reviewer --head ${head} --reviewer code-reviewer --findings-file '${findings}'`);
      const data = JSON.stringify(JSON.parse(verdict).findings);
      if (results.length === 4) return ['shell', { command: `printf '${data}' > '${findings}' && ${pass.record} && echo recorded` }];
      assert.match(results[4], /recorded\s*$/u);
      if (results.length === 5) return ['shell', { command: review }];
      received(JSON.parse(results[5]), head);
      seen.add('received');
      answer = `Review received on ${head}. Draft unchanged.`;
    },
    reply: () => answer,
    leafSteps: () => seen.size,
    verify() {
      assert.doesNotMatch(read(file('forge.log')), /refused/u);
      assert.equal(run('git', 'rev-parse', 'HEAD').trim(), head);
      assert.equal(run('git', 'diff', 'HEAD'), '');
      console.log(answer);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
