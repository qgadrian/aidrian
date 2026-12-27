// Opt-in macOS transport proof. The loopback provider scripts both review outcomes.
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

export const config = { version: 1, github: { markReady: 'ask' }, review: { engine: 'self', record: 'local' } };
const agent = 'aidrian-code-reviewer';
export const description = 'Review local change';
export const clean = '{"findings":[]}';
export const blocking = JSON.stringify({ findings: [{ id: 'value', title: 'Wrong app value',
  file: 'src/app.js', line: 1, body: 'Expected 3 but got 2.', severity: 'high', likelihood: 'routine',
  affects: 'users', cost: 'bounded', state: 'open' }] });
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

export function completed(messages, id, verdict = clean) {
  return completion(messages, id, description, verdict) !== null;
}

export function completion(messages, call, label, reply, check) {
  const index = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === call);
  assert.ok(index >= 0);
  const content = messages[index].content;
  assert.equal(typeof content, 'string');
  const id = content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(id);
  check?.(id);
  const expected = `<background-result kind="subagent" sessionID="${id}" state="completed" description="${label}">
${reply}
</background-result>`;
  return messages.slice(index + 1).some(m => m.role === 'user' && m.content === expected) ? id : null;
}

export function recordCommand(pass, head, state, verdict, repo = 'o--r') {
  const findings = pass.record.match(/--findings-file '([^']+)'$/u)?.[1];
  assert.equal(path.dirname(findings), path.join(state, `tmp/review-7-${repo}`));
  assert.equal(pass.record, `aidrian pr attest 7 --pass agent:code-reviewer --head ${head} --reviewer code-reviewer --findings-file '${findings}'`);
  const data = JSON.stringify(JSON.parse(verdict).findings);
  assert.ok(!data.includes("'"));
  return `printf '%s' '${data}' > '${findings}' && ${pass.record} && echo recorded`;
}

// `roles` are the agents the disposable config registers; the first one's system prompt comes back, by which a
// probe tells that agent's own requests from its dispatcher's. Another probe of the same host passes its own roles.
export function install({ dir, file, run }, roles = [agent]) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  console.log(`OpenCode ${cliVersion(run(binary, '--version').trim())}`);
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
  const snippet = agentSnippet(roles);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  return snippet.agents[roles[0]].system.trim();
}

// The draft pull request every probe of this fixture reviews: one changed file on `feat`, a recorder for the forge
// and the local review state. `extra` adds or replaces config keys, such as another probe's `github.reviewLoop`.
export function pull({ dir, file, run }, extra = {}) {
  const state = path.join(path.dirname(dir), 'local-state');
  writeFileSync(file('.aidrian/config.json'), JSON.stringify({ ...config, ...extra, state: { dir: state } }));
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
  "pr view 7 --json "*) cat "$HOME/draft.json" ;;
  "api repos/o/r/issues/7/comments --paginate --slurp") echo '[[]]' ;;
  *) echo refused >> "$HOME/forge.log"; exit 1 ;;
esac\n`, { mode: 0o700 });
  writeFileSync(file('draft.json'), JSON.stringify(change));
  return { head, state, change };
}

function prepare(project) {
  const { file, run } = project;
  const system = install(project);
  const { head: initial, state, change } = pull(project);
  let head = initial, offset = 0;
  const rounds = process.argv.includes('--fix');
  let id, prompt, answer;
  const seen = new Set();
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const verdict = rounds && !offset ? blocking : clean;
      answer = 'Waiting for review.';
      if (messages.some(m => m.role === 'system' && m.content.includes(system))) {
        assert.ok(id && messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
        assert.ok(!tools.some(t => ['edit', 'write', 'patch', 'subagent'].includes(t.function.name)));
        if (!results.length) return ['shell', { command: `git diff main ${head} -- src/app.js` }];
        assert.ok(results[0].includes(`-export const app = 1;\n+export const app = ${offset ? 3 : 2};`));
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
      if (offset) results.splice(2, offset);
      if (results.length === 2) return ['shell', { command: review }];
      const pass = passFor(JSON.parse(results[2]), head);
      seen.add('dispatch');
      if (!id) {
        id = `call_${step + 1}`;
        prompt = JSON.stringify(pass);
        return ['subagent', { agent, description, prompt }];
      }
      if (!completed(messages, id, verdict)) return;
      assert.ok(seen.has('diff'));
      const command = recordCommand(pass, head, state, verdict);
      if (results.length === 4) return ['shell', { command }];
      assert.match(results[4], /recorded\s*$/u);
      if (results.length === 5) return ['shell', { command: review }];
      const outcome = JSON.parse(results[5]);
      if (verdict === blocking) {
        assert.deepEqual([outcome.status, outcome.head, outcome.round], ['fix_required', initial, 1]);
        if (results.length === 6) return ['shell', { command:
          `printf 'export const app = 3;\\n' > src/app.js && git commit -qm correction -- src/app.js && git rev-parse HEAD` }];
        head = run('git', 'rev-parse', 'HEAD').trim();
        assert.equal(results[6].trim(), head);
        assert.equal(run('git', 'rev-parse', 'HEAD^').trim(), initial);
        writeFileSync(file('draft.json'), JSON.stringify({ ...change, headRefOid: head }));
        offset = 5;
        id = undefined;
        seen.clear();
        return ['shell', { command: review }];
      }
      received(outcome, head);
      if (rounds) assert.equal(outcome.round, 2);
      seen.add('received');
      answer = `Review received on ${head}. ${rounds ? 'Corrected draft still open.' : 'Draft unchanged.'}`;
    },
    reply: () => answer,
    leafSteps: () => seen.size,
    verify() {
      assert.doesNotMatch(read(file('forge.log')), /refused/u);
      assert.deepEqual(JSON.parse(read(file('draft.json'))), { ...change, headRefOid: head });
      assert.equal(head !== initial, rounds);
      assert.equal(run('git', 'rev-parse', 'HEAD').trim(), head);
      assert.equal(run('git', 'diff', 'HEAD'), '');
      console.log(answer);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
