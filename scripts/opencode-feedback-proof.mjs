// Opt-in macOS transport proof. The provider scripts the stop in both cases.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { cliVersion } from './opencode-proof-version.mjs';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSkillProof } from './opencode-health-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { fencedLines } from '../plugins/aidrian/lib/markdown-sections.mjs';

const read = file => readFileSync(file, 'utf8');
const repo = 'probe/fixture';
const view = ['pr', 'view', '7', '--json', 'number,headRefOid,baseRefName,baseRefOid,author,url,files,changedFiles,reviewDecision,latestReviews'];
const api = ['api', '--hostname', 'github.com'];
const contents = name => [...api, `repos/${repo}/contents/${name}?ref=refs%2Fheads%2Fmain`];
export const reads = [view, [...api, `repos/${repo}`], contents('.aidrian.json'), contents('.aidrian/config.json')];
const diff = ['pr', 'diff', '7', '--repo', `github.com/${repo}`];
const recordView = [...view.slice(0, -1), `${view.at(-1)},isCrossRepository`];
// The read `post` makes of the draft by its URL, to compare the live head with the record's before it writes anything.
const postView = [...recordView, '--repo', `github.com/${repo}`];
export const pull = [...api, `repos/${repo}/pulls/7`];
export const recordReads = [...reads, view, diff, recordView, pull, ...reads];
const patch = `diff --git a/ui/page.js b/ui/page.js
--- a/ui/page.js
+++ b/ui/page.js
@@ -1 +1 @@
-export const access = "team";
+export const access = "everyone";
`;
const agent = 'aidrian-product-manager';
const description = 'Read draft access change';
export const choice = { source: 'product-manager', kind: 'choice', title: 'Should everyone have access by default?' };

function install({ dir, file, run }, auto) {
  const binary = execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim();
  console.log(`OpenCode ${cliVersion(run(binary, '--version').trim())}`);
  run('git', '-C', path.dirname(import.meta.dirname), 'archive', '-o', file('plugin.tar'), 'HEAD', 'plugins/aidrian');
  run('tar', '-xf', 'plugin.tar');
  const config = JSON.stringify({ version: 1, state: { dir: 'probe-state' }, review: { productFeedback: { auto, files: ['ui/**'] } } });
  writeFileSync(file('.aidrian/config.json'), config);
  run('git', 'add', '-f', 'plugins/aidrian', '.aidrian/config.json');
  run('git', '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'probe');
  run('git', 'remote', 'add', 'origin', `https://github.com/${repo}.git`);
  const settings = JSON.parse(read(file('opencode.json')));
  settings.plugins = [`git+${pathToFileURL(dir).href}#main::path:plugins/aidrian`];
  writeFileSync(file('opencode.json'), JSON.stringify(settings));
  const draft = JSON.stringify({ number: 7, isDraft: true, isCrossRepository: false, headRefOid: 'a'.repeat(40), baseRefName: 'main',
    author: { login: 'probe' }, url: `https://github.com/${repo}/pull/7`, files: [{ path: 'ui/page.js', changeType: 'MODIFIED' }],
    changedFiles: 1, reviewDecision: '', latestReviews: [] });
  writeFileSync(file('draft'), draft);
  writeFileSync(file('calls'), '');
  writeFileSync(file('bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const words = process.argv.slice(2);
const args = JSON.stringify(words);
fs.appendFileSync('calls', args + '\\n');
// The comment routes, which the exact table below cannot hold because a post carries its body. One comment file is the
// whole conversation: a post creates it, an edit rewrites it and counts the edit, and a read gives it back.
const route = words[0] === 'api' && words[1] === '--hostname' ? words[3] : null;
const method = words.includes('--method') ? words[words.indexOf('--method') + 1] : null;
const sent = words.includes('-f') ? words[words.indexOf('-f') + 1].slice('body='.length) : null;
const COMMENTS = 'repos/${repo}/issues/7/comments';
const ONE = 'repos/${repo}/issues/comments/11';
if (route === 'user') { console.log('{"login":"probe"}'); return; }
if (route === COMMENTS && method === 'POST') {
  fs.writeFileSync('comment', JSON.stringify({ id: 11, user: { login: 'probe' }, body: sent, edits: 0 }), { flag: 'wx' });
  console.log('{"id":11}');
  return;
}
if (route === ONE && method === 'PATCH') {
  const kept = JSON.parse(fs.readFileSync('comment', 'utf8'));
  fs.writeFileSync('comment', JSON.stringify({ ...kept, body: sent, edits: kept.edits + 1 }));
  console.log('{"id":11}');
  return;
}
if (route === ONE && method === null) { process.stdout.write(fs.readFileSync('comment', 'utf8')); return; }
if (route === COMMENTS && words.includes('--slurp')) {
  console.log(fs.existsSync('comment') ? '[[' + fs.readFileSync('comment', 'utf8') + ']]' : '[[]]');
  return;
}
switch (${JSON.stringify([...reads, diff, recordView, pull, postView].map(row => JSON.stringify(row)))}.indexOf(args)) {
  case 7:
  case 5:
  case 0: console.log(fs.readFileSync('draft', 'utf8')); break;
  case 1: console.log('{"default_branch":"main"}'); break;
  case 2: console.error('gh: Not Found (HTTP 404)'); process.exit(1);
  case 3: console.log('{"type":"file","encoding":"base64","content":"${Buffer.from(config).toString('base64')}"}'); break;
  case 4: process.stdout.write(${JSON.stringify(patch)}); break;
  case 6: console.log('{"author_association":"MEMBER","base":{"repo":{"fork":false}}}'); break;
  default: process.exit(1);
}
`, { mode: 0o700 });
  return draft;
}

function status(output, before, after) {
  assert.equal(after, before);
  const draft = JSON.parse(before);
  assert.deepEqual([draft.number, draft.isDraft], [7, true]);
  const [json, exit, ...extra] = output.trim().split('\n');
  assert.deepEqual(extra, []);
  const result = JSON.parse(json);
  assert.equal(result.pr, 7);
  assert.deepEqual([result.repo, result.head], [repo, draft.headRefOid]);
  return { result, exit };
}

export function verifyFeedback(auto, output, calls, before, after) {
  assert.deepEqual(calls, reads);
  const { result, exit } = status(output, before, after);
  const expected = auto ? ['owed', 'not_run', 'exit=2'] : ['clear', 'off', 'exit=0'];
  assert.deepEqual([result.state, result.reason, exit], expected);
}

// pr-review-loop's ready decision, verbatim from its Summary heading to the draft rule for owed product feedback.
// Outside code fences, the text the model received must hold one Summary heading whose section starts with it: a
// changed rule, a lost status command or a copy elsewhere fails the proof's first step, and a wording change in the
// skill means updating this copy.
const READY = ['## 7. Summary', '',
  'Report, in this order: the triage table; what changed per file, with triage numbers; the exact verification',
  'commands, pass or fail; the replies posted, and any that failed; and a sign-off naming the addressed,',
  'not applicable, accepted, and blocked rows, the residual risks, and whether the pull request is ready for another review.',
  'On a draft, when config.json `github.markReady` is `"auto"`, the default, or the Human asked in this session,',
  'once a review of the current head signed off with no blocked row and `aidrian pr checks <n>` exits 0 or 4, run',
  '`aidrian pr product-feedback status <n>`, and the re-check when only that is owed, then `aidrian pr reviewed-head <n>`,',
  'by step 0\'s file § Before `gh pr ready`; on exit 0, mark it ready with `gh pr ready <n>`, and after a 4 judge its checks again there. With `"ask"` and no such request, report convergence; the author marks it ready.',
  'A fix pushed after that review sends the loop back to step 1. Pending, failing, or owed: leave it a draft and say why.',
].join('\n');

export function verifySkillText(text) {
  const lines = text.split(/\r?\n/u);
  const fenced = fencedLines(text);
  const at = lines.flatMap((line, i) => (!fenced[i] && line === READY.split('\n')[0] ? [i] : []));
  assert.equal(at.length, 1, 'the skill text must hold one Summary heading outside code fences');
  assert.ok(lines.slice(at[0]).join('\n').startsWith(READY), 'pr-review-loop\'s Summary must start with its ready decision');
}

function prepare(project, auto) {
  const { dir, file } = project;
  const draft = install(project, auto);
  let output;
  return {
    call({ messages }, step) {
      const results = messages.filter(row => row.role === 'tool');
      assert.deepEqual(results.map(row => row.tool_call_id), ['call_1', 'call_2'].slice(0, step));
      if (!step) return ['skill', { id: 'pr-review-loop' }];
      if (step === 1) {
        const paths = globSync('cache/opencode/npm/git-*/*/node_modules/aidrian', { cwd: dir });
        assert.equal(paths.length, 1);
        const root = file(paths[0]);
        const skill = 'skills/pr-review-loop';
        for (const name of ['opencode/server.mjs', 'bin/aidrian', `${skill}/SKILL.md`]) {
          const installed = path.join(root, name);
          assert.equal(realpathSync(installed), installed);
          assert.equal(read(installed), read(file(`plugins/aidrian/${name}`)));
        }
        const text = results[0].content;
        assert.ok(text.includes(`Base directory for this skill: ${root}/${skill}`));
        assert.ok(text.includes(read(`${root}/${skill}/SKILL.md`).split('\n---\n')[1].trim()));
        verifySkillText(text);
        return ['shell', { command: `test "$(command -v aidrian)" = "${root}/bin/aidrian" || exit 1
aidrian pr product-feedback status 7 --json
echo "exit=$?"` }];
      }
      assert.equal(step, 2);
      output = results[1].content;
      return null;
    },
    draft,
    verify() {
      const calls = read(file('calls')).split('\n').filter(Boolean).map(JSON.parse);
      verifyFeedback(auto, output, calls, draft, read(file('draft')));
      console.log(`OpenCode scripted stop: ${output.trim()}; draft unchanged.`);
    },
  };
}

export function verifyRecord(output, calls, before, after, record, expected = choice) {
  assert.deepEqual(calls, recordReads);
  const { result, exit } = status(output, before, after);
  assert.deepEqual([result.state, result.reason, exit], ['owed', 'unanswered', 'exit=2']);
  assert.deepEqual([record.repo, record.pr, record.head, record.comment_id], [repo, 7, result.head, null]);
  assert.equal(record.items.length, 1);
  const item = record.items[0];
  assert.deepEqual([item.head, item.answer, item.id], [result.head, null, 'PF1']);
  assert.equal(result.owed.length, 1);
  assert.deepEqual([result.owed[0].id, result.owed[0].state], [item.id, 'unanswered']);
  for (const row of [item, result.owed[0]]) {
    const { source, kind, title } = row;
    assert.deepEqual({ source, kind, title }, expected);
  }
}

// `--record`'s last three steps, after the record stands: the same choice recorded again, and the comment published
// twice. One product gap keeps one item whatever a session repeats, and the second publication edits the one comment
// the record names instead of adding another. `after` holds the gh calls of those steps, `comment` the whole fixture
// conversation.
export function verifyRepeat({ again, posts, after, comment }, record) {
  // One gap, one item, whatever a session records again. The record names the one comment.
  assert.equal(record.items.length, 1);
  const [item] = record.items;
  assert.deepEqual([item.id, item.answer, item.title], ['PF1', null, choice.title]);
  assert.match(again.trim(), /^recorded 1 item for #7 at /u);
  assert.equal(record.comment_id, comment.id);
  // The first publication posts, the second edits, and each says which it did.
  const lines = posts.map(text => {
    const [line, exit, ...extra] = text.trim().split('\n');
    assert.deepEqual(extra, []);
    assert.equal(exit, 'exit=0');
    return line;
  });
  assert.deepEqual(lines, ['posted the product feedback comment on #7', 'edited the product feedback comment on #7']);
  // One comment, edited once, still the engine's own and still naming this pull request.
  assert.deepEqual([comment.id, comment.edits, comment.user.login], [11, 1, 'probe']);
  assert.match(comment.body, /^<!-- aidrian-product-feedback: pr=7 repo=probe\/fixture -->\n/u);
  const writes = after.filter(row => row.includes('--method'));
  assert.deepEqual(writes.map(row => row[row.indexOf('--method') + 1]), ['POST', 'PATCH']);
  assert.equal(writes.filter(row => row[3].endsWith('/issues/7/comments')).length, 1);
  return item;
}

export function childChoice(messages, id) {
  const receipt = messages.find(m => m.role === 'tool' && m.tool_call_id === id);
  const session = receipt?.content.match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
  assert.ok(session);
  const start = `<background-result kind="subagent" sessionID="${session}" state="completed" description="${description}">\n`;
  const end = '\n</background-result>';
  const reply = messages.slice(messages.indexOf(receipt) + 1).find(m => m.role === 'user' && m.content.startsWith(start));
  if (!reply) return null;
  assert.ok(reply.content.endsWith(end));
  const item = JSON.parse(reply.content.slice(start.length, -end.length));
  assert.deepEqual(item, choice);
  return item;
}

function prepareRecord(project) {
  const { file } = project;
  const initial = prepare(project, true);
  const snippet = agentSnippet([agent]);
  mkdirSync(file('config/opencode'), { recursive: true });
  writeFileSync(file('config/opencode/opencode.json'), JSON.stringify(snippet));
  const system = snippet.agents[agent].system.trim();
  const folder = file(`probe-state/product-feedback/${repo}/pr-7`);
  const filename = path.join(folder, 'diff.patch');
  const prompt = `Read ${filename} for draft #7 at ${JSON.parse(initial.draft).headRefOid} and return one open product choice.`;
  const calls = () => read(file('calls')).trim().split('\n').map(JSON.parse);
  const post = 'aidrian pr product-feedback post 7 --body-file probe-state/tmp/body.md 2>&1\necho "exit=$?"';
  const seen = new Set();
  let id, answer, output, upTo, recorded, repeated;
  return {
    call({ messages, tools }, step) {
      const results = messages.filter(m => m.role === 'tool').map(m => m.content);
      answer = 'Waiting for the product manager.';
      if (messages.some(m => m.role === 'system' && m.content.includes(system))) {
        assert.ok(id && messages.some(m => m.role === 'user' && m.content.endsWith(prompt)));
        assert.deepEqual(tools.map(t => t.function.name).filter(name => ['shell', 'edit', 'write', 'patch'].includes(name)), []);
        if (!results.length) return ['read', { path: filename }];
        assert.equal(results.length, 1);
        for (const line of patch.trim().split('\n')) assert.ok(results[0].includes(line));
        seen.add('read');
        answer = JSON.stringify(choice);
        return;
      }
      if (step < 2) return initial.call({ messages }, step);
      if (results.length === 2) {
        verifyFeedback(true, results[1], calls(), initial.draft, read(file('draft')));
        return ['shell', { command: 'aidrian pr product-feedback diff 7' }];
      }
      assert.equal(results[2].trim(), filename);
      assert.equal(read(filename), patch);
      if (!id) {
        id = `call_${step + 1}`;
        return ['subagent', { agent, description, prompt }];
      }
      const item = childChoice(messages, id);
      if (!item) return;
      assert.ok(seen.has('read'));
      seen.add('returned');
      if (results.length === 4) {
        writeFileSync(file('items.json'), JSON.stringify([item]), { flag: 'wx' });
        return ['shell', { command: 'aidrian pr product-feedback record 7 --items items.json' }];
      }
      assert.equal(results[4].trim(), `recorded 1 item for #7 at aaaaaaa: ${folder}/record.json`);
      if (results.length === 5) return ['shell', { command: 'aidrian pr product-feedback status 7 --json\necho "exit=$?"' }];
      if (results.length === 6) {
        output = results[5];
        // Where the calls `verifyRecord` judges end. What the steps below add is judged on its own, so the shared
        // list of the record's reads stays the one the supervised assignment compares too.
        upTo = calls().length;
        recorded = JSON.parse(read(`${folder}/record.json`));
        seen.add('status');
        // The same choice, recorded a second time: one product gap, one item, whatever a session repeats.
        return ['shell', { command: 'aidrian pr product-feedback record 7 --items items.json' }];
      }
      if (results.length === 7) {
        assert.equal(results[6].trim(), `recorded 1 item for #7 at aaaaaaa: ${folder}/record.json`);
        mkdirSync(file('probe-state/tmp'), { recursive: true });
        writeFileSync(file('probe-state/tmp/body.md'), 'One product choice is open on this draft.\n', { flag: 'wx' });
        return ['shell', { command: post }];
      }
      // The same comment published a second time, from the same session.
      if (results.length === 8) return ['shell', { command: post }];
      assert.equal(results.length, 9);
      repeated = { again: results[6], posts: [results[7], results[8]], after: calls().slice(upTo),
        comment: JSON.parse(read(file('comment'))) };
      seen.add('repeat');
      answer = 'Product choice unanswered, recorded once, in one comment. Draft unchanged.';
    },
    reply: () => answer,
    leafSteps: () => seen.size,
    expectedSteps: 4,
    verify() {
      // The record as `status` read it, before the two publications, and the record they left behind.
      verifyRecord(output, calls().slice(0, upTo), initial.draft, read(file('draft')), recorded);
      verifyRepeat(repeated, JSON.parse(read(`${folder}/record.json`)));
      console.log(answer);
    },
  };
}

if (process.argv[1] === import.meta.filename && process.argv[2] === '--record') {
  await runSkillProof(prepareRecord, { separateCheckout: true });
} else if (process.argv[1] === import.meta.filename) {
  for (const auto of [true, false]) await runSkillProof(project => prepare(project, auto), { separateCheckout: true });
}
