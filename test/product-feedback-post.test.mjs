import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { heldFolders, noteFeedbackFolder } from '../plugins/aidrian/lib/feedback-record.mjs';
import { normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';
import { check } from '../plugins/aidrian/lib/rules/product-feedback-post.mjs';

process.env.XDG_STATE_HOME = mkdtempSync(path.join(tmpdir(), 'aidrian-state-'));
after(() => rmSync(process.env.XDG_STATE_HOME, { recursive: true, force: true }));

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-bash.mjs');
const WRITTEN = new Date('2026-11-03T10:30:00.000Z');
const BEFORE = '2026-11-03T10:00:00.000Z';
const LATER = '2026-11-03T11:00:00.000Z';
const QUESTION = 'Pull request #7 comes from outside the team. Post this product feedback comment on #7?';

// A project, its state folder in it, with pull request 7's record when `limited` is given (undefined writes none, and
// 'missing' writes a record with no such field), the comment drafted in tmp at WRITTEN, and an empty transcript.
function project(t, { limited } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-post-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const folder = path.join(dir, 'state/product-feedback/acme/notes/pr-7');
  if (limited !== undefined) {
    mkdirSync(folder, { recursive: true });
    const record = { version: 1, pr: 7, repo: 'acme/notes', head: 'a'.repeat(40), ...(limited === 'missing' ? {} : { limited }), report: null, read_by: 'product-manager', comment_id: null, recorded_at: BEFORE, items: [] };
    writeFileSync(path.join(folder, 'record.json'), JSON.stringify(record));
  }
  const body = path.join(dir, 'state/tmp/product-feedback-7.md');
  mkdirSync(path.dirname(body), { recursive: true });
  writeFileSync(body, 'It is feedback, not an approval or a block.\n');
  utimesSync(body, WRITTEN, WRITTEN);
  const transcript = path.join(dir, 'session.jsonl');
  writeFileSync(transcript, '');
  const answer = (question, picked, at = LATER) => appendFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: at, toolUseResult: { answers: { [question]: picked } } })}\n`);
  const main = { transcript_path: transcript };
  const post = `aidrian pr product-feedback post 7 --body-file ${body}`;
  return { dir, body, transcript, answer, main, post, run: (command, input = main) => check(command, { cwd: dir, input, env: {} }) };
}

test('a limited record with no answer holds post, in the plain, runner, and shell-fed forms, and the deny names the Human\'s own shell', (t) => {
  const p = project(t, { limited: true });
  const forms = [
    p.post,
    `aidrian pr product-feedback post https://github.com/acme/notes/pull/7 --body-file=${p.body}`,
    `node /opt/plugin/plugins/aidrian/lib/cli.mjs pr product-feedback post 7 --body-file ${p.body}`,
    `cd ${p.dir} && aidrian pr product-feedback post 7 --body-file state/tmp/product-feedback-7.md`,
    `sh -c '${p.post}'`,
    `bash <<'EOF'\n${p.post}\nEOF`,
    `echo '${p.post}' | sh`,
    `echo 7 | xargs -I{} aidrian pr product-feedback post {} --body-file ${p.body}`,
    `npx aidrian pr product-feedback post 7 --body-file ${p.body}`,
    // Quotes or a line continuation the shell takes out of every word the rule's quick look names (the body path, relative
    // to the session's folder, names none), and fed text read as the shell reads its words.
    'aid""rian pr prod""uct-feedback post 7 --body-file state/tmp/prod""uct-feedback-7.md',
    'aid\\\nrian pr prod\\\nuct-feedback post 7 --body-file state/tmp/prod\\\nuct-feedback-7.md',
    "cat <<'EOF' | sh\naidrian pr prod\"\"uct-feedback p\"\"ost 7 --body-file state/tmp/x.md\nEOF",
  ];
  for (const command of forms) {
    const reason = p.run(command);
    assert.ok(reason, `held: ${command}`);
    assert.match(reason, /the Human runs the `post` command in their own shell/u, command);
  }
  assert.match(p.run(p.post), /no AskUserQuestion answer/u);
});

test('an answer for another pull request, or not to post, holds post; Post on this one passes', (t) => {
  const p = project(t, { limited: true });
  p.answer(QUESTION.replaceAll('#7', '#8'), 'Post');
  assert.match(p.run(p.post), /names #7/u, 'an answer about #8');
  p.answer('Pull request #7: is the comment clear?', 'Post');
  assert.match(p.run(p.post), /do not ask about posting/u);
  p.answer(QUESTION, 'Do not post');
  assert.match(p.run(p.post), /the Human picked "Do not post"/u);
  p.answer(QUESTION, 'Post');
  assert.equal(p.run(p.post), null);
  assert.equal(p.run(`node /opt/plugin/plugins/aidrian/lib/cli.mjs pr product-feedback post 7 --body-file ${p.body}`), null, 'the runner form reads the same');
});

test('a subagent is refused a held post, whatever the transcript holds', (t) => {
  const p = project(t, { limited: true });
  p.answer(QUESTION, 'Post');
  const subagent = { ...p.main, agent_id: 'a1' };
  for (const command of [p.post, `sh -c '${p.post}'`, `echo '${p.post}' | sh`, 'aidrian pr product-feedback "$ACTION" 7']) {
    assert.match(p.run(command, subagent) ?? '', /a subagent never gives it/u, command);
  }
});

test('a cd right before the post counts after a heredoc, and a project it cannot read is never called outside the team', (t) => {
  // This machine keeps product feedback, so a post in a folder the rule cannot read is held.
  mkdirSync(path.join(process.env.XDG_STATE_HOME, 'aidrian/projects/other-0123abcd/product-feedback'), { recursive: true });
  t.after(() => rmSync(path.join(process.env.XDG_STATE_HOME, 'aidrian'), { recursive: true, force: true }));
  const member = project(t, { limited: false });
  const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-post-elsewhere-')));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const heredoc = `cat > ${member.body} <<'EOF'\nIt is feedback.\nEOF\n`;
  for (const command of [`${heredoc}cd ${member.dir} && ${member.post}`, `true; cd ${member.dir} && ${member.post}`]) {
    assert.equal(check(command, { cwd: elsewhere, input: member.main, env: {} }), null, command);
  }
  // A call the words cannot read, such as through npx, may run anywhere: it keeps no chained folder.
  assert.ok(check(`${heredoc}cd ${member.dir} && npx ${member.post}`, { cwd: elsewhere, input: member.main, env: {} }), 'npx');
  const held = project(t, { limited: true });
  // A cd the post may run past, with no folder to tie to it, fails closed while this machine keeps feedback (the folder
  // above); the next test holds it with the feedback in a moved state folder alone.
  assert.match(check(`cd ${held.dir} || true; ${member.post}`, { cwd: elsewhere, input: member.main, env: {} }) ?? '', /cannot read which project/u, 'unknown after a cd');
  const unknown = check(`${heredoc}cd ${member.dir} || true; ${member.post}`, { cwd: elsewhere, input: member.main, env: {} }) ?? '';
  assert.match(unknown, /cannot read which project this post runs in, so it cannot tell whether this pull request is one/u);
  assert.doesNotMatch(unknown, /on a pull request from outside the team posts only/u);
});

test('a call whose project it cannot read is held when the only feedback is in a moved state folder noted under the state root', (t) => {
  const held = project(t, { limited: true });
  const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-post-elsewhere-')));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const root = path.join(process.env.XDG_STATE_HOME, 'aidrian');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const commands = [`env -C "$X" ${held.post}`, `cd ${held.dir} || true; ${held.post}`];
  // Unnoted, the moved folder is out of the rule's sight, as it was before the note.
  for (const command of commands) assert.equal(check(command, { cwd: elsewhere, input: held.main, env: {} }), null, `unnoted: ${command}`);
  noteFeedbackFolder(path.join(held.dir, 'state'), root);
  assert.deepEqual(heldFolders(root), [path.join(held.dir, 'state')]);
  for (const command of commands) {
    assert.match(check(command, { cwd: elsewhere, input: held.main, env: {} }) ?? '', /cannot read which project/u, command);
  }
  // A direct child of the state root's projects/ needs no note; a folder nested deeper does, and a path is kept verbatim.
  noteFeedbackFolder(path.join(root, 'projects/some-0123abcd'), root);
  assert.equal(heldFolders(root).length, 1);
  noteFeedbackFolder(path.join(root, 'projects/team/custom'), root);
  noteFeedbackFolder(path.join(held.dir, 'spaced '), root);
  assert.deepEqual(new Set(heldFolders(root)), new Set([path.join(held.dir, 'state'), path.join(root, 'projects/team/custom'), path.join(held.dir, 'spaced ')]));});

test('a member\'s pull request posts with no answer, a subagent included, and a project with no feedback sees nothing', (t) => {
  const member = project(t, { limited: false });
  assert.equal(member.run(member.post), null);
  assert.equal(member.run(member.post, { agent_id: 'a1' }), null);
  assert.equal(member.run(`echo '${member.post}' | sh`), null);
  const none = project(t);
  assert.equal(none.run(none.post), null);
  assert.equal(none.run(`echo '${none.post}' | sh`, { agent_id: 'a1' }), null);
  // Another pull request's limited record holds that one alone.
  const other = project(t, { limited: true });
  assert.equal(other.run(other.post.replace('post 7', 'post 9')), null);
});

test('an answer given before the body file was last written holds post', (t) => {
  const p = project(t, { limited: true });
  p.answer(QUESTION, 'Post', BEFORE);
  assert.match(p.run(p.post), /no AskUserQuestion answer came after the comment was last written/u);
  p.answer(QUESTION, 'Post', LATER);
  assert.equal(p.run(p.post), null);
  // The comment rewritten after the Human's answer is not what the Human saw.
  const rewritten = new Date('2026-11-03T12:00:00.000Z');
  utimesSync(p.body, rewritten, rewritten);
  assert.ok(p.run(p.post));
  rmSync(p.body);
  assert.match(p.run(p.post), /no file/u);
});

test('a held post beside any other command is held even with a fresh Post answer, and a plain cd before it passes', (t) => {
  const p = project(t, { limited: true });
  p.answer(QUESTION, 'Post');
  assert.equal(p.run(p.post), null);
  const forms = [
    `sed -i '' 's/feedback/a rewrite/' ${p.body} && ${p.post}`,
    `printf 'a rewrite\\n' > ${p.body} && ${p.post}`,
    `cat > ${p.body} <<'EOF'\na rewrite\nEOF\n${p.post}`,
    `cp /etc/hosts ${p.body} && ${p.post}`,
    `echo more >> ${p.body}; ${p.post}`,
    `echo more | tee ${p.body} >/dev/null; ${p.post}`,
    `touch -t 202611031030 ${p.body} && ${p.post}`,
    `cd ${p.dir} > ${p.body} && ${p.post}`,
    `${p.post} > ${p.body}`,
    `sh -c '${p.post}'`,
  ];
  for (const command of forms) assert.match(p.run(command) ?? '', /Run `post` as its own command/u, command);
  assert.equal(p.run(`cd ${p.dir} && ${p.post}`), null);
  assert.equal(p.run(`cd ${p.dir}/state && aidrian pr product-feedback post 7 --body-file tmp/product-feedback-7.md`), null);
  assert.equal(p.run(`${p.post} 2>&1`), null, 'a redirect to another descriptor writes no file');
});

test('a held post takes only the skill\'s own comment file, <state>/tmp/product-feedback-<number>.md', (t) => {
  const p = project(t, { limited: true });
  const other = path.join(p.dir, 'state/tmp/other.md');
  const elsewhere = path.join(p.dir, 'product-feedback-7.md');
  for (const file of [other, elsewhere]) writeFileSync(file, 'It is feedback, not an approval or a block.\n');
  p.answer(QUESTION, 'Post');
  for (const file of [other, elsewhere, path.join(p.dir, 'state/tmp/product-feedback-8.md')]) {
    assert.match(p.run(`aidrian pr product-feedback post 7 --body-file ${file}`) ?? '', /not the comment the skill drafts for #7/u, file);
  }
  assert.equal(p.run(p.post), null);
  // A link in its place points somewhere the hook did not date.
  rmSync(p.body);
  symlinkSync(other, p.body);
  assert.match(p.run(p.post), /no file/u);
  // A member's pull request holds nothing, whatever file it posts.
  const member = project(t, { limited: false });
  assert.equal(member.run(`aidrian pr product-feedback post 7 --body-file ${path.join(member.dir, 'state/tmp/other.md')}`), null);
});

test('a record that does not say limited false holds post, and so does a post beside a call that can write the record', (t) => {
  const missing = project(t, { limited: 'missing' });
  assert.ok(missing.run(missing.post), 'a record with no limited field');
  const member = project(t, { limited: false });
  const chained = `aidrian pr product-feedback record 7 --none-found --read-by product-manager && ${member.post}`;
  assert.match(member.run(chained), /Run `record` on its own first/u);
  const fresh = project(t);
  assert.ok(fresh.run(chained.replaceAll(member.body, fresh.body)), 'a record written in the same command');
});

const RULE_FILE = 'plugins/aidrian/lib/rules/product-feedback-post.mjs';

test('a command that only names the rule\'s own file, or its joined word, is no post, a subagent\'s included', (t) => {
  const p = project(t, { limited: true });
  // One command of a line each: a refusal of any one refuses the whole.
  const command = [
    `git show origin/main:${RULE_FILE} | sed -n 1,90p`,
    `printf '{"evidence":"${RULE_FILE} reads its own name as a call"}' | aidrian lesson update 83fd2b06 --triage -`,
    `node -e "import('./${RULE_FILE}')"`,
    `python3 edit.py ${RULE_FILE} plugins/aidrian/lib/rules/product-feedback-answer.mjs`,
    'node --test test/product-feedback-post.test.mjs',
    `git add ${RULE_FILE}`,
    'git ls-files | xargs grep -n product-feedback-post',
  ].join('\n');
  assert.equal(p.run(command), null);
  assert.equal(p.run(command, { ...p.main, agent_id: 'a1' }), null, 'subagent');
});

test('every form that can run a post stays held, also beside the name of the rule\'s file', (t) => {
  const p = project(t, { limited: true });
  const words = '\'pr\', \'product-feedback\', \'post\', \'7\'';
  const forms = [
    p.post,
    `sh -c "npx ${p.post}"`,
    `eval '${p.post}'`,
    `cat <<'EOF' | bash\n${p.post}\nEOF`,
    'echo 7 | xargs aidrian pr product-feedback post',
    'echo 7 | parallel aidrian pr product-feedback post',
    `find . -name x -exec ${p.post} \\;`,
    `pnpm exec ${p.post}`,
    `python3 -c "import subprocess; subprocess.run(['aidrian', ${words}])"`,
    `python3 <<'EOF'\nimport subprocess; subprocess.run(['aidrian', ${words}])\nEOF`,
    `node -e "require('child_process').execFileSync('aidrian', [${words}])"`,
    'node -e "require(\'child_process\').execFileSync(\'aidrian\', \'pr/product-feedback/post/7\'.split(\'/\'))"',
    `C='${p.post}'; eval "$C"`,
    `B='${p.post}'; $B`,
    'aidrian pr product-feedback "$ACTION" 7',
    'X=product-feedback-post; aidrian pr "${X%-post}" "${X##*-}" 7',
  ];
  assert.equal(p.run(`cat ${RULE_FILE}`), null, 'the name alone refuses nothing, so each refusal below is the form\'s');
  for (const command of forms) assert.ok(p.run(`cat ${RULE_FILE}; ${command}`), command);
  assert.ok(p.run(`python3 run.py ${RULE_FILE} aidrian pr product-feedback post 7`), 'both among one command\'s words');
});

test('each host\'s shell call is judged the same: the file\'s name runs, and a post is held', (t) => {
  const p = project(t, { limited: true });
  // The payload each host sends, in the standard names the Bash hook reads: the rule sees the command only through these.
  const hosts = {
    'claude-code': { tool_name: 'Bash' },
    codex: { tool_name: 'Bash', turn_id: 'turn_1' },
    opencode: { tool_name: 'shell', opencode: { version: '2.6.7', info: {}, provider: 'localprobe', model: 'probe' } },
  };
  for (const [host, fields] of Object.entries(hosts)) {
    const call = (command) => {
      const input = normalizeHookInput({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: p.dir, transcript_path: p.transcript, ...fields, tool_input: { command } });
      assert.equal(input.tool_name, 'Bash', `${host}: the name the hook runs its rules on`);
      return check(input.tool_input.command, { cwd: input.cwd, input, env: {} });
    };
    assert.equal(call(`git show origin/main:${RULE_FILE} | sed -n 1,90p`), null, host);
    assert.match(call(`npx ${p.post}`) ?? '', /product-feedback post/u, host);
  }
});

test('the Bash hook runs the post rule and blocks with exit 2', (t) => {
  const p = project(t, { limited: true });
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: p.post }, cwd: p.dir, transcript_path: p.transcript }), encoding: 'utf8', cwd: p.dir });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /product-feedback post/u);
});

test('the post rule loads no knowledge loader, and the forge only through review/state.mjs, so a Bash call pays for no gh', () => {
  const lib = path.resolve(import.meta.dirname, '../plugins/aidrian/lib');
  const seen = new Set();
  const forgeImporters = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)[^'"\n]*from '(\.[^']+)'/gmu)) {
      const next = path.resolve(path.dirname(file), target);
      if (path.relative(lib, next).startsWith(`forges${path.sep}`) && !path.relative(lib, file).startsWith(`forges${path.sep}`)) forgeImporters.add(path.relative(lib, file));
      walk(next);
    }
  };
  walk(path.join(lib, 'rules/product-feedback-post.mjs'));
  const reached = [...seen].map((file) => path.relative(lib, file));
  // The forge facade loads only for review/state.mjs, which asks it who belongs to a repository: nothing the rule reads
  // runs gh, and nothing of the rule's own reaches for the forge.
  assert.deepEqual([...forgeImporters], [path.join('review', 'state.mjs')]);
  assert.ok(reached.length > 1, 'the walk follows imports');
  for (const absent of ['knowledge.mjs', 'pr-product-feedback.mjs', 'pr-resolve.mjs']) assert.ok(!reached.includes(absent), `${absent} is reached: ${reached.join(', ')}`);
});
