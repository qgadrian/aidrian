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

// `--stale`: the clean round of head A is on record, and then the branch moves. The approval keeps the commit it
// described, and the review step answers for the new head with a fresh pass instead of that approval. `record` is the
// review state file this project's state folder holds, `outcome` what `aidrian pr review` printed after the move.
export function verifyStale({ outcome, approved, moved, record }) {
  for (const sha of [approved, moved]) assert.match(sha, /^[0-9a-f]{40}$/u);
  assert.notEqual(approved, moved);
  // The approval names the head it reviewed, and nothing moved it. The rounds name both commits, in order.
  assert.deepEqual([record.pr, record.repo], [7, 'o/r']);
  const pass = record.passes['agent:code-reviewer'];
  assert.deepEqual([pass.head, pass.reviewer, pass.open, pass.findings], [approved, 'code-reviewer', 0, 0]);
  assert.deepEqual(record.rounds.map(round => round.head), [approved, moved]);
  assert.deepEqual([record.outcome.status, record.outcome.head], ['dispatch', moved]);
  // The step's answer for the new head: round two with a pass to run over it, carrying none of the first round's
  // findings and recording against the new commit, not the approved one.
  const next = passFor(outcome, moved);
  assert.equal(outcome.round, 2);
  assert.deepEqual(next.priorFindings, []);
  assert.ok(next.record.includes(`--head ${moved}`), 'the pass would record against another head');
  assert.ok(!next.brief.includes(approved), 'the brief still points the reviewer at the approved commit');
  return `The approval of ${approved.slice(0, 7)} stayed on it. Head ${moved.slice(0, 7)} opened round 2 with a fresh pass.`;
}

// `roles` are the agents the disposable config registers; the first one's system prompt comes back, by which a
// probe tells that agent's own requests from its dispatcher's. Another probe of the same host passes its own roles.
// The release the run is about to take its reading on, read from the binary. A probe's own result line names this and
// never a version written into it: a line that names a release it did not read is a reading nobody took, and it reads
// the same on the host three releases later (docs/providers/opencode.md#live-probe-readings).
export function hostRelease(run) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  return cliVersion(run(binary, '--version').trim());
}

export function install({ dir, file, run }, roles = [agent]) {
  console.log(`OpenCode ${hostRelease(run)}`);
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
  const stale = process.argv.includes('--stale');
  let id, prompt, answer, moved = 0, after;
  const seen = new Set();
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      const verdict = rounds && !offset ? blocking : clean;
      answer = 'Waiting for review.';
      // `--stale` continues past the receipt: the branch moved once more, and the step is asked again.
      if (moved) {
        if (results.length === moved + 1) {
          after = run('git', 'rev-parse', 'HEAD').trim();
          assert.equal(results[moved].trim(), after);
          assert.equal(run('git', 'rev-parse', 'HEAD^').trim(), head);
          writeFileSync(file('draft.json'), JSON.stringify({ ...change, headRefOid: after }));
          return ['shell', { command: review }];
        }
        answer = verifyStale({ outcome: JSON.parse(results[moved + 1]), approved: head, moved: after,
          record: JSON.parse(read(path.join(state, 'reviews/pr-7-review-o--r.json'))) });
        seen.add('stale');
        return;
      }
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
      if (stale) {
        moved = results.length;
        return ['shell', { command:
          `printf 'export const app = 3;\\n' > src/app.js && git commit -qm after-approval -- src/app.js && git rev-parse HEAD` }];
      }
    },
    reply: () => answer,
    leafSteps: () => seen.size,
    expectedSteps: stale ? 4 : 3,
    verify() {
      assert.doesNotMatch(read(file('forge.log')), /refused/u);
      // In `--stale` the branch holds the commit made after the approval, which the approval never described.
      const current = stale ? after : head;
      assert.deepEqual(JSON.parse(read(file('draft.json'))), { ...change, headRefOid: current });
      assert.equal(head !== initial, rounds);
      assert.equal(run('git', 'rev-parse', 'HEAD').trim(), current);
      assert.equal(run('git', 'diff', 'HEAD'), '');
      if (stale) assert.ok(seen.has('stale'));
      console.log(answer);
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
