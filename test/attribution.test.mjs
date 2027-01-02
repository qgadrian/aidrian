import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  agentName, attributionHint, branchCommits, carriedTrailers, currentAuthor, expectedTrailers, prAgents, prLines, prMissing, readTail, runEnv,
} from '../plugins/aidrian/lib/attribution.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { check, OVERRIDE } from '../plugins/aidrian/lib/rules/attribution.mjs';
import { appearsAfterFirstStat } from './fixtures/fs-faults.mjs';

const request = (id, model, effort) => JSON.stringify({ message: { id, model, usage: { input_tokens: 1, output_tokens: 1 } }, ...(effort ? { effort } : {}) });

// A project with `attribution`, a main transcript, a subagent transcript, and a dispatch log in its own state folder.
function setup(t, attribution = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-attr-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  mkdirSync(path.join(dir, 'state'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' }, attribution }));
  const transcript = path.join(dir, 's1.jsonl');
  writeFileSync(transcript, `${request('a', 'claude-sonnet-5-5')}\n${request('b', 'claude-opus-5-5', 'high')}\n`);
  mkdirSync(path.join(dir, 's1/subagents'), { recursive: true });
  writeFileSync(path.join(dir, 's1/subagents/agent-x1.jsonl'), `${request('c', 'claude-haiku-5-5')}\n`);
  const rows = [
    { event: 'dispatch', session_id: 's1', agent_type: 'aidrian:backend-developer' },
    { event: 'stop', session_id: 's1', agent_type: 'aidrian:backend-developer', models: ['claude-sonnet-5-5'] },
    { event: 'dispatch', session_id: 's1', agent_type: 'aidrian:explorer' },
    { event: 'dispatch', session_id: 's1', agent_type: 'aidrian:code-reviewer' },
    { event: 'dispatch', session_id: 'other', agent_type: 'aidrian:designer' },
  ];
  writeFileSync(path.join(dir, 'state/dispatch-log.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const input = { session_id: 's1', transcript_path: transcript };
  const run = (command, { env = { CLAUDECODE: '1' }, payload = input, commits = () => [] } = {}) => check(command, { cwd: dir, env, input: payload, commits });
  return { dir, input, run };
}

test('agentName drops the plugin prefix each host adds', () => {
  assert.equal(agentName('aidrian:backend-developer'), 'backend-developer');
  assert.equal(agentName('aidrian-backend-developer'), 'backend-developer');
  assert.equal(agentName('Explore'), 'Explore');
  assert.equal(agentName(''), null);
});

test('commit and pull request attribution uses the host identity outside tool arguments', (t) => {
  const fields = ['tool', 'version', 'provider', 'model'];
  const attribution = { commit: fields, pullRequest: fields };
  const { run } = setup(t, attribution);
  const payload = { opencode: { version: '2.6.4', provider: 'localprobe', model: 'probe' }, tool_input: { model: 'other' } };
  const invoke = (command) => run(command, { payload, env: {} });
  const trailers = 'Agent-Tool: OpenCode\nAgent-Tool-Version: 2.6.4\nAgent-Provider: localprobe\nAgent-Model: probe';
  const footer = 'Authored-with: OpenCode 2.6.4 — localprobe/probe';
  assert.match(invoke('git commit -m x'), /Agent-Provider: localprobe/u);
  assert.equal(invoke(`git commit -m x -m '${trailers}'`), null);
  assert.match(invoke(`git commit -m x -m '${trailers.replace('2.6.4', '2.0')}'`), /Agent-Tool-Version/u);
  assert.equal(invoke(`gh pr create -t x --body 'body\n\n${footer}'`), null);
  assert.match(invoke(`gh pr create -t x --body 'body'`), /localprobe\/probe/u);
  assert.match(attributionHint(payload, { attribution }, {}), /OpenCode 2.6.4 — CURRENT_PROVIDER\/CURRENT_MODEL/u);
  for (const [commit, pullRequest] of [[fields, ['model']], [['provider'], fields]]) {
    const [trailersHint, footerHint] = attributionHint({ opencode: {} }, { attribution: { commit, pullRequest } }, {}).split('\n');
    assert.match(trailersHint, commit === fields ? /write unknown/u : /omit unavailable/u);
    assert.match(footerHint, pullRequest === fields ? /write unknown/u : /omit unavailable/u);
  }
  assert.equal(attributionHint(payload, { attribution: { commit: [], pullRequest: [] } }, {}), null);
  for (const pullRequest of [['agents'], ['tool', 'agents']]) {
    const hint = attributionHint(payload, { attribution: { commit: [], pullRequest } }, {});
    assert.match(hint, /Assisted-by: .*attribution\.exclude/u);
    assert.equal(hint.includes('Authored-with: OpenCode'), pullRequest.includes('tool'));
  }
  assert.equal(currentAuthor({ turn_id: 't', model: 'codex-model' }, {}).model, 'codex-model');
  assert.match(run('git commit -m x', { env: {}, payload: { turn_id: 't', model: 'codex-model' } }), /Agent-Model: codex-model/u);
  assert.deepEqual(prLines(fields, currentAuthor({ opencode: {}, tool_input: payload }, {})), ['Authored-with: OpenCode unknown — unknown/unknown']);
  const codex = currentAuthor({ turn_id: 't', model: 'codex-model' }, {});
  assert.deepEqual(expectedTrailers(fields, codex), ['Agent-Tool: Codex', 'Agent-Tool-Version: unknown', 'Agent-Provider: unknown', 'Agent-Model: codex-model']);
  assert.deepEqual(expectedTrailers(['tool', 'version'], codex), ['Agent-Tool: Codex']);
});

test('the Claude Code host version belongs to the last model request', (t) => {
  const { input } = setup(t);
  const entry = { ...JSON.parse(request('last', 'model-id')), version: '2.1.351' };
  writeFileSync(input.transcript_path, `${JSON.stringify(entry)}\n{"version":"unrelated"}\n`);
  const author = currentAuthor(input, { CLAUDECODE: '1' });
  assert.deepEqual(prLines(['tool', 'version', 'provider', 'model'], author), ['Authored-with: Claude Code 2.1.351 — unknown/model-id']);
});

test('runEnv tells a cloud session, a CI runner, and a local one apart', () => {
  assert.equal(runEnv({ CLAUDE_CODE_REMOTE: 'true', CI: 'true' }), 'cloud');
  assert.equal(runEnv({ GITHUB_ACTIONS: 'true' }), 'ci');
  assert.equal(runEnv({ CI: '1' }), 'ci');
  assert.equal(runEnv({ CI: 'false' }), 'local');
  assert.equal(runEnv({}), 'local');
});

test('currentAuthor reads the last request; a subagent reads its own transcript and never the session env', (t) => {
  const { input } = setup(t);
  assert.deepEqual(currentAuthor(input, { CLAUDE_EFFORT: 'max' }),
    { agent: 'main', model: 'claude-opus-5-5', effort: 'high', tool: 'Claude Code', env: 'local' });
  const sub = currentAuthor({ ...input, agent_id: 'x1', agent_type: 'aidrian:backend-developer' }, { CLAUDE_EFFORT: 'max', CLAUDE_CODE_AGENT: 'orchestrator' });
  assert.deepEqual(sub, { agent: 'backend-developer', model: 'claude-haiku-5-5', effort: null, tool: 'Claude Code', env: 'local' });
  assert.equal(currentAuthor({ ...input, agent_id: 'nope' }, {}).model, null, 'a missing subagent transcript is unknown, not the parent model');
  assert.equal(currentAuthor(input, { CLAUDE_CODE_AGENT: 'aidrian:orchestrator' }).agent, 'orchestrator');
  assert.equal(currentAuthor(input, { CODEX_THREAD_ID: 't' }).tool, 'Codex');
  assert.equal(currentAuthor({ ...input, turn_id: 't' }, {}).tool, 'Codex', 'a Codex tool hook names itself in its payload');
  assert.equal(currentAuthor(input, { PLUGIN_ROOT: '/p', CLAUDE_PLUGIN_ROOT: '/p' }).tool, 'Codex', 'a Codex plugin hook sets both to one value');
  assert.equal(currentAuthor(input, { CLAUDECODE: '1' }).tool, 'Claude Code');
});

test('readTail starts at a whole line', (t) => {
  const { dir } = setup(t);
  const file = path.join(dir, 'long.jsonl');
  writeFileSync(file, 'first line\nsecond line\n');
  assert.equal(readTail(file, 15), 'second line\n');
  assert.equal(readTail(path.join(dir, 'missing'), 15), null);
});

test('carriedTrailers counts the last paragraph and --trailer values, not a one-paragraph message', () => {
  assert.deepEqual([...carriedTrailers(['fix: x', 'Agent: main\nAgent-Model: m'], [])], ['Agent: main', 'Agent-Model: m']);
  assert.deepEqual([...carriedTrailers(['fix: x Agent: main'], ['Agent=main'])], ['Agent: main']);
  assert.equal(carriedTrailers(['fix: x\n\nAgent: main\n\nmore prose'], []).has('Agent: main'), false, 'not the last paragraph');
});

test('the commit rule asks for each configured trailer, and passes once the commit carries them', (t) => {
  const { dir, run } = setup(t, { commit: ['agent', 'model', 'effort'] });
  const trailers = "--trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5' --trailer 'Agent-Effort: high'";
  assert.match(run('git commit -m "fix: x"') ?? '', /--trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5' --trailer 'Agent-Effort: high'/);
  assert.equal(run(`git commit -m "fix: x" ${trailers}`), null);
  assert.equal(run(`rtk git -C . commit -am "fix: x" ${trailers}`), null, 'through rtk, -C, and a short cluster');
  assert.equal(run(`git commit -m "$(cat <<'EOF'\nfix: x\n\nAgent: main\nAgent-Model: claude-opus-5-5\nAgent-Effort: high\nEOF\n)"`), null, 'a heredoc');
  assert.equal(run('git commit -m "fix: x" -m "Agent: main\nAgent-Model: claude-opus-5-5\nAgent-Effort: high"'), null, 'a second -m');
  writeFileSync(path.join(dir, 'msg.txt'), 'fix: x\n\nAgent: main\nAgent-Model: claude-opus-5-5\nAgent-Effort: high\n');
  assert.equal(run('git commit -F msg.txt'), null);
  assert.match(run('git commit -m "fix: x Agent: main Agent-Model: claude-opus-5-5 Agent-Effort: high"') ?? '', /Blocked/, 'in the subject');
  assert.match(run('git commit -m "fix: x" -m "Agent: maintainer"') ?? '', /found "Agent: maintainer", expected "Agent: main"/, 'a near value');
  assert.match(run('git commit -F - <<<"x"') ?? '', /Blocked/, 'stdin counts only --trailer');
  assert.match(run(`git commit -m a ${trailers} && git commit -m b`) ?? '', /Blocked/, 'each commit on its own');
  assert.equal(run('git status && git log --grep commit'), null, 'not a commit');
});

test('a commit refused for a wrong trailer value names the line found and the line expected', (t) => {
  const { dir, run } = setup(t, { commit: ['agent', 'model', 'effort'] });
  const fix = "--trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5' --trailer 'Agent-Effort: high'";
  const low = run("git commit -m 'fix: x' --trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5' --trailer 'Agent-Effort: low'") ?? '';
  assert.match(low, /^Blocked: /u);
  assert.match(low, /the commit carries different attribution trailer line\(s\): found "Agent-Effort: low", expected "Agent-Effort: high"\./u);
  assert.ok(low.includes(`Delete the found lines and put the expected ones in the message's last paragraph, or delete them and pass: ${fix}\n`),
    'the delete instruction, then the --trailer fix line');
  assert.match(low, new RegExp(`${OVERRIDE}=1`, 'u'), 'the override note stays');
  assert.doesNotMatch(low, /lacks/u, 'nothing is absent');
  // The same key from the message's trailer block, read by git, in another case, beside one that is absent.
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const mixed = run("git commit -m 'fix: x' -m 'agent-effort: low' --trailer 'Agent: main'") ?? '';
  assert.match(mixed, /found "agent-effort: low", expected "Agent-Effort: high"/u);
  assert.match(mixed, /expected "Agent-Effort: high"\. It also lacks the attribution trailer\(s\) `Agent-Model: claude-opus-5-5`\. Delete/u);
  assert.ok(mixed.includes(fix));
  // A line that differs only in its key's case is not the expected line, and is named as found.
  const base = "git commit -m 'fix: x' --trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5'";
  assert.match(run(`${base} --trailer 'agent-effort: high'`) ?? '', /found "agent-effort: high", expected "Agent-Effort: high"/u);
  // Two lines of the same key are both named.
  assert.match(run(`${base} --trailer 'Agent-Effort: low' --trailer 'Agent-Effort: medium'`) ?? '',
    /found "Agent-Effort: low" and "Agent-Effort: medium", expected "Agent-Effort: high"/u);
});

test('a commit refused for an absent trailer keeps the lacks wording', (t) => {
  const { run } = setup(t, { commit: ['agent', 'model', 'effort'] });
  const reason = run("git commit -m 'fix: x' --trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5'");
  assert.equal(reason, 'Blocked: the commit lacks the attribution trailer(s) `Agent-Effort: high`. ' +
    "Add them to the message's last paragraph, or pass: --trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5' --trailer 'Agent-Effort: high'\n" +
    "The values come from this session's hook payload and available transcript (config.json `attribution`). " +
    `To override for an explicit, user-confirmed reason, set ${OVERRIDE}=1 in your own shell before starting the session ` +
    "(agents must never set it on the user's behalf).");
  assert.doesNotMatch(reason, /found/u);
});

test('a heredoc counts only for the commit or pull request that holds it', (t) => {
  const { dir, run } = setup(t, { commit: ['agent'], pullRequest: ['tool'] });
  const signed = `git commit -m "$(cat <<'EOF'\nfix: y\n\nAgent: main\nEOF\n)"`;
  assert.equal(run(signed), null);
  assert.match(run(`git commit -m "$(printf 'fix: unsigned')" && ${signed}`) ?? '', /Blocked/);
  const inline = `bash -c "git commit -m \\"\\$(cat <<'EOF'\nfix: y\n\nAgent: main\nEOF\n)\\""`;
  assert.equal(run(inline), null);
  assert.equal(run(`${inline} && ${inline}`), null, 'the same body run twice');
  assert.match(run(`git commit -m "$(printf unsigned <<'EOF'\nfix: y\n\nAgent: main\nEOF\n)"`) ?? '', /Blocked/, 'printf prints its own text');
  assert.match(run(`git commit -m "$(cat <<'EOF'\nfix: y\n\nAgent: main\nEOF\nprintf '\\n\\nunsigned')"`) ?? '', /Blocked/, 'more output after the heredoc');
  assert.match(run(`git commit -m "$(cat <<'EOF'\nfix: y\n\nAgent: main\nEOF\n) unsigned"`) ?? '', /Blocked/, 'more text after the substitution');
  assert.match(run('git commit -m "$(cat <<EOF\nfix: y\n\nAgent: main\n# $BODY\nEOF\n)"') ?? '', /Blocked/, 'a bare delimiter expands');
  assert.match(run(`git commit -m "$(cat <<'EOF'\nfix: y\n\nAgent: main\nEOF\n)" -m "$(printf unsigned)"`) ?? '', /Blocked/, 'every part must resolve');
  assert.equal(run('git commit -m "$(cat <<EOF\nfix: y\n\nAgent: main\nEOF\n)"'), null, 'nothing to expand');
  assert.match(run('git com\\mit --allow-empty -m unsigned') ?? '', /Blocked/, 'an escaped word');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'trailer.separators', '='], { cwd: dir });
  assert.equal(run("git commit --allow-empty -m subject --trailer 'Agent=main'"), null, 'a configured separator');
  assert.match(run(`gh pr create -t x --body "$(printf x <<'EOF'\nAuthored-with: Claude Code\nEOF\n)"`) ?? '', /Blocked/);
  const pr = (lines) => `gh pr create --title x --body "$(cat <<'EOF'\n## Summary\nx\n${lines}EOF\n)"`;
  assert.equal(run(pr('\nAuthored-with: Claude Code\n')), null);
  assert.match(run(`${pr('\nAuthored-with: Claude Code\n')} && gh pr create --title y --body "$(printf x)"`) ?? '', /Blocked/);
  assert.equal(run(`gh api user && ${pr('\nAuthored-with: Claude Code\n')}`), null, 'another gh call first');
});

test('the PR rule reads a body file the same command writes first, and the heredoc fed to --body-file -', (t) => {
  const { run } = setup(t, { pullRequest: ['tool'] });
  const body = (lines) => `## Summary\nx\n${lines}`;
  const signed = body('\nAuthored-with: Claude Code\n');
  assert.equal(run(`cat > b.md <<'EOF'\n${signed}EOF\ngh pr create -t x --body-file b.md`), null);
  assert.match(run(`cat > b.md <<'EOF'\n${body('')}EOF\ngh pr create -t x --body-file b.md`) ?? '', /Blocked/, 'and checks it');
  assert.equal(run(`gh pr create -t x --body-file - <<'EOF'\n${signed}EOF`), null);
  assert.match(run(`gh pr create -t x --body-file b.md && cat > b.md <<'EOF'\n${signed}EOF`) ?? '', /cannot read/, 'a write after gh');
  assert.match(run(`cat > b.md <<'EOF'\n${signed}EOF\ngh pr view 3 --json body -q .body > b.md; gh pr create -t x --body-file b.md`) ?? '', /cannot read/, 'a gh call rewrites it');
  assert.match(run(`cat > b.md <<'EOF'\n${signed}EOF\ngh pr create -t y --body-file b.md > b.md; gh pr create -t x --body-file b.md`) ?? '', /cannot read/, 'a checked gh call writes over it');
  assert.match(run(`gh pr create -t x --body-file - <<'EOF' < other.md\n${signed}EOF`) ?? '', /cannot read/, 'a competing input');
  assert.match(run(`gh pr create -t x --body-file - 3<<'EOF'\n${signed}EOF`) ?? '', /cannot read/, 'a heredoc on another descriptor');
  assert.match(run(`cat 2> b.md <<'EOF'\n${signed}EOF\ngh pr create -t x --body-file b.md`) ?? '', /cannot read/, 'cat writes stderr to the file');
  for (const redirect of ['> b.md', '2>b.md', '{fd}>b.md', '{fd}>"$OUT"']) {
    assert.match(run(`cat > b.md <<'EOF'\n${signed}EOF\ngh pr create -t x --body-file b.md ${redirect}`) ?? '', /cannot read/, `gh truncates its own body file: ${redirect}`);
  }
  assert.match(run(`tee b.md 3<<'EOF'\n${signed}EOF\ngh pr create -t x --body-file b.md`) ?? '', /cannot read/, 'tee reads no heredoc');
  assert.equal(run(`cat 1> b.md 0<<'EOF'\n${signed}EOF\ngh pr create -t x --body-file b.md`), null, 'stdin and stdout by number');
  assert.match(run(`F=x.md; cat > $F <<'EOF'\n${signed}EOF\nsh -c 'F=y.md'; gh pr create -t x --body-file "$F"`) ?? '', /cannot read/, 'a nested assignment');
});

// The pull request body and public text rules refuse with the same cause, from the same read (pr-body `bodyRead`).
test('the PR rule names the one cause it cannot read a body for, and the step that passes', (t) => {
  const { dir, run } = setup(t, { pullRequest: ['tool'] });
  writeFileSync(path.join(dir, 'b.md'), '## Summary\nx\n\nAuthored-with: Claude Code\n');
  for (const [command, cause] of [
    [`f=b.md; python3 - "$f" <<'EOF'\nimport sys\nEOF\ngh pr create -t x --body-file "$f"`, 'another command on this line changes the body file before gh reads it, such as a script or `sed -i`'],
    ['gh pr create -t x --body "$UNREAD"', 'it is a variable, a command substitution, or a heredoc bash expands'],
    ['gh pr create -t x --body-file gone.md', 'the body file `gone.md` does not exist yet'],
    ['gh pr create -t x --body-file -', '`--body-file -` reads standard input, and that input is not one heredoc bash passes unchanged'],
    ['gh pr create -t x', '`gh pr create` has no --body or --body-file, so gh takes the body from an editor, a prompt, or a template'],
  ]) {
    const reason = run(command) ?? '';
    assert.ok(reason.startsWith(`Blocked: the attribution rule cannot read this pull request body: ${cause}`), `${command}\n${reason}`);
    assert.doesNotMatch(reason, /a variable, a command substitution, stdin, a missing file/, 'never the whole list of causes');
  }
  assert.match(run(`f=b.md; python3 - "$f" <<'EOF'\nimport sys\nEOF\ngh pr create -t x --body-file "$f"`), /Run that command first, then gh as its own command\./);
  assert.equal(run('gh pr create -t x --body-file b.md'), null, 'gh as its own command reads the file');
});

test('a body file that appears after the PR rule first looks is refused from one read, with its own cause', (t) => {
  const { dir, run } = setup(t, { pullRequest: ['tool'] });
  writeFileSync(path.join(dir, 'b.md'), '## Summary\nx\n\nAuthored-with: Claude Code\n');
  appearsAfterFirstStat(t, path.join(dir, 'b.md'));
  assert.match(run('gh pr create -t x --body-file b.md') ?? '', /^Blocked: the attribution rule cannot read this pull request body: the body file `b\.md` does not exist yet/);
});

test('a -F file is read where the commit runs: git -C, cd, and an unknown folder', (t) => {
  const { dir, run } = setup(t, { commit: ['agent'] });
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, 'sub/msg.txt'), 'fix: x\n\nAgent: main\n');
  writeFileSync(path.join(dir, 'msg.txt'), 'fix: x\n');
  assert.equal(run('git -C sub commit -F msg.txt'), null);
  assert.equal(run('cd sub && git commit -F msg.txt'), null);
  assert.match(run('git -C sub commit -F ../msg.txt') ?? '', /Blocked/);
  assert.match(run('cd "$X" && git commit -F msg.txt') ?? '', /Blocked/, 'an unknown folder reads no file');
});

test('only a trailer block git would parse counts', () => {
  assert.equal(carriedTrailers(['fix: x\n\nAgent=main'], []).has('Agent: main'), false, '= is for --trailer only');
  assert.equal(carriedTrailers(['fix: x\n\nSome prose\nAgent: main'], []).has('Agent: main'), false, 'prose in the block');
  assert.equal(carriedTrailers(['fix: x\n\nAgent: main\nCo-Authored-By: A <a@b>\n  folded'], []).has('Agent: main'), true);
  assert.equal(carriedTrailers(['fix: x\n\nAgent: main\n other-agent'], []).has('Agent: main'), false, 'git unfolds the value');
  assert.equal(carriedTrailers(['fix: x\n\nAgent: main\n other-agent'], []).has('Agent: main other-agent'), true);
});

test('a commit or pull request inside sh -c is read', (t) => {
  const { run } = setup(t, { commit: ['agent'], pullRequest: ['tool'] });
  assert.match(run("bash -c 'git commit --allow-empty -m unsigned'") ?? '', /Blocked/);
  assert.equal(run(`bash -c "git commit -m x --trailer 'Agent: main'"`), null);
  assert.match(run("sh -c 'gh pr create -t x -b unsigned'") ?? '', /Blocked/);
});

test('the message is read after the cleanup git applies', (t) => {
  const { dir, run } = setup(t, { commit: ['agent'] });
  writeFileSync(path.join(dir, 'cut.txt'), 'fix: x\n# ------------------------ >8 ------------------------\n\nAgent: main\n');
  assert.match(run('git commit --cleanup=scissors --edit -F cut.txt') ?? '', /Blocked/, 'cut by the scissors');
  assert.match(run('git commit --cleanup=scissors -F cut.txt') ?? '', /Blocked/, 'git reads no trailer below a scissors line');
  writeFileSync(path.join(dir, 'comment.txt'), 'fix: x\n\nAgent: main\n# a comment\n');
  assert.equal(run('git commit --cleanup=strip -F comment.txt'), null, 'strip drops the comment');
  assert.equal(run('git commit -F comment.txt'), null, 'git reads trailers past a kept comment line');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'commit.cleanup', 'scissors'], { cwd: dir });
  assert.match(run('git commit --edit -F cut.txt') ?? '', /Blocked/, 'the repository cleanup');
  execFileSync('git', ['config', 'core.commentChar', ';'], { cwd: dir });
  writeFileSync(path.join(dir, 'semi.txt'), 'fix: x\n; ------------------------ >8 ------------------------\n\nAgent: main\n');
  assert.match(run('git commit --edit -F semi.txt') ?? '', /Blocked/, 'the repository comment character');
});

test('each call answers to the project it runs in', (t) => {
  const { dir, input } = setup(t);
  mkdirSync(path.join(dir, 'other/.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, 'other/.aidrian/config.json'), JSON.stringify({ version: 1, attribution: { commit: ['agent'] } }));
  const run = (command) => check(command, { cwd: dir, env: { CLAUDECODE: '1' }, input, commits: () => [] });
  assert.equal(run('git commit -m unsigned'), null, 'this project has it off');
  assert.match(run('cd other && git commit -m unsigned') ?? '', /Agent: main/);
  assert.match(run('git -C other commit -m unsigned') ?? '', /Agent: main/);
});

test('git trailer.ifExists decides which --trailer values the commit keeps', (t) => {
  const { dir, run } = setup(t, { commit: ['agent'] });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.equal(run("git commit -m s --trailer 'Agent: main' --trailer 'Agent: other'"), null, 'the default adds both');
  execFileSync('git', ['config', 'trailer.ifExists', 'replace'], { cwd: dir });
  assert.match(run("git commit -m s --trailer 'Agent: main' --trailer 'Agent: other'") ?? '', /Blocked/, 'replace keeps the last');
  execFileSync('git', ['config', 'trailer.agent.ifExists', 'doNothing'], { cwd: dir });
  assert.match(run("git commit -m s -m 'Agent: other' --trailer 'Agent: main'") ?? '', /Blocked/, 'doNothing keeps the first');
});

test('a subshell cd stays in the subshell, and git -c holds for the commit', (t) => {
  const { dir, run } = setup(t, { commit: ['agent'] });
  mkdirSync(path.join(dir, 'signed'));
  writeFileSync(path.join(dir, 'signed/msg'), 'fix: x\n\nAgent: main\n');
  writeFileSync(path.join(dir, 'msg'), 'fix: x\n');
  assert.match(run('(cd signed && true); git commit --allow-empty -F msg') ?? '', /Blocked/);
  mkdirSync(path.join(dir, 'target/sub'), { recursive: true });
  writeFileSync(path.join(dir, 'target/msg'), 'fix: x\n');
  writeFileSync(path.join(dir, 'msg'), 'fix: x\n\nAgent: main\n');
  symlinkSync(path.join(dir, 'target/sub'), path.join(dir, 'link'));
  assert.match(run('git commit --allow-empty -F link/../msg') ?? '', /Blocked/, 'a symlink resolves before ..');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.match(run("git -c trailer.ifExists=replace commit -m s --trailer 'Agent: main' --trailer 'Agent: other'") ?? '', /Blocked/);
  assert.match(run("bash <<'EOF'\ngit commit -m unsigned\nEOF") ?? '', /Blocked/, 'a script on a shell stdin');
  assert.match(run("git -c core.commentChar=A commit --allow-empty --cleanup=strip -m subject --trailer 'Agent: main'") ?? '', /Blocked/,
    'the cleanup runs after the --trailer values go in');
  assert.match(run('git commit -m "subject\n\nAgent: main\n---\n\nunsigned"') ?? '', /Blocked/, 'a --- line is text');
  assert.equal(run('git commit -m "subject\n\nnotes\n---\n\nAgent: main"'), null);
  assert.match(run("git -c trailer.agent.key=Agent -c 'trailer.agent.command=echo main' commit --allow-empty -m unsigned") ?? '', /Blocked/,
    'no --trailer, so git applies no trailer command');
});

test('help and dry-run commits pass', (t) => {
  const { run } = setup(t, { commit: ['agent'] });
  for (const command of ['git commit -h', 'git commit --help', 'git commit --dry-run -m x', 'git commit --dry -m x', 'git commit --short', 'git commit --porcelain', 'git commit --long', 'git commit --null', 'git commit -z']) assert.equal(run(command), null, command);
  for (const command of ['--short --no-short', '--porcelain --no-porcelain', '--long --no-long', '--null --no-null', '-z --no-null',
    '--short --no-long', '--porcelain --no-short']) {
    assert.match(run(`git commit --allow-empty ${command} -m unsigned`) ?? '', /Blocked/, command);
  }
  assert.match(run('git commit --allow-empty --dry-run --no-dry-run -m unsigned') ?? '', /Blocked/, 'a later --no-dry-run commits');
  assert.match(run("git commit --allow-empty -m '--help'") ?? '', /Blocked/, 'a message, not an option');
  assert.match(run("git commit --author 'A <a@b>' -t tpl -m x") ?? '', /Blocked/, 'option values are skipped');
  assert.match(run('git commit --allow-empty -m "fix: x\n\nAgent: main" --no-message -C HEAD') ?? '', /Blocked/, 'a reused message');
  assert.match(run('git commit -m "fix: x\n\nAgent: main" --no-message -m y') ?? '', /Blocked/, '--no-message drops it');
  assert.equal(run("git commit -C HEAD --trailer 'Agent: main'"), null, 'a --trailer still counts');
  assert.match(run('git commit --allow-empty -m subject -m "Agent: main" -m "$BODY"') ?? '', /Blocked/, 'an unread last part');
  assert.match(run('git commit -m subject -m "Agent: main" -m "$(printf unsigned)"') ?? '', /Blocked/);
  assert.equal(run("git commit --allow-empty --fixup=HEAD -m 'Agent: main'"), null, 'git writes the fixup subject');
  assert.equal(run("git commit --squash HEAD -m 'Agent: main'"), null);
  assert.match(run("git commit --allow-empty --fixup=HEAD --no-fixup -m 'Agent: main'") ?? '', /Blocked/, 'a cancelled fixup');
  assert.match(run("git commit --squash=HEAD --no-squash -m 'Agent: main'") ?? '', /Blocked/);
  assert.equal(run('git commit -C HEAD --no-reuse-message -m "fix: x" -m "Agent: main"'), null, 'a cancelled reuse');
  assert.equal(run('git commit -c HEAD --no-reedit-message -m "fix: x" -m "Agent: main"'), null);
});

test('the PR rule reads the commits of the head and base gh pr create names', (t) => {
  const { run } = setup(t, { pullRequest: ['agents'] });
  const seen = [];
  const commits = (dir, base, head) => {
    seen.push([base, head]);
    return [];
  };
  run("gh pr create --title x --body 'x'", { commits });
  run("gh pr create --head owner:feature -B develop --title x --body 'x'", { commits });
  assert.deepEqual(seen, [['main', 'HEAD'], ['develop', 'owner:feature']]);
});

test('the rule is off by default, outside a transcript, and under its override', (t) => {
  assert.equal(setup(t).run('git commit -m "fix: x"'), null);
  const { run } = setup(t, { commit: ['agent'] });
  assert.equal(run('git commit -m "fix: x"', { payload: {} }), null);
  assert.equal(run('git commit -m "fix: x"', { env: { [OVERRIDE]: '1' } }), null);
  assert.match(run('git commit -m "fix: x"', { payload: { session_id: 's1', transcript_path: '/missing.jsonl' } }) ?? '', /Agent: main/,
    'an unreadable transcript still knows the agent');
});

test('prAgents joins the branch commits and the session dispatches, without main or the excluded', () => {
  const rows = [
    { event: 'dispatch', session_id: 's1', agent_type: 'aidrian:code-reviewer' },
    { event: 'stop', session_id: 's1', agent_type: 'aidrian:code-reviewer', models: ['claude-opus-5-5'] },
    { event: 'dispatch', session_id: 's1', agent_type: 'Explore' },
    { event: 'dispatch', session_id: 's2', agent_type: 'designer' },
  ];
  const commits = [{ agent: 'backend-developer', model: 'claude-sonnet-5-5' }, { agent: 'main', model: 'claude-opus-5-5' }];
  commits.push({ agent: 'backend-developer', model: 'unknown' });
  assert.deepEqual(prAgents({ commits, rows, sessionId: 's1', exclude: ['Explore'] }), [
    { name: 'backend-developer', models: ['claude-sonnet-5-5'] },
    { name: 'code-reviewer', models: ['claude-opus-5-5'] },
  ]);
});

test('branchCommits reads the Agent trailers of the commits past the base', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-attr-git-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'chore: base');
  git('checkout', '-q', '-b', 'topic');
  git('commit', '-q', '--allow-empty', '-m', 'feat: x', '--trailer', 'Agent: backend-developer', '--trailer', 'Agent-Model: m1');
  git('commit', '-q', '--allow-empty', '-m', 'fix: y');
  assert.deepEqual(branchCommits(dir, 'main'), [{ agent: 'backend-developer', model: 'm1' }]);
  git('checkout', '-q', 'main');
  assert.deepEqual(branchCommits(dir, 'main'), [], 'HEAD is main');
  assert.deepEqual(branchCommits(dir, 'main', 'owner:topic'), [{ agent: 'backend-developer', model: 'm1' }], 'a named head');
  assert.deepEqual(branchCommits(dir, 'no-such-branch'), []);
});

test('prLines and prMissing: the configured parts, agents in any order', () => {
  const author = { agent: 'main', model: 'claude-opus-5-5', effort: 'high', tool: 'Claude Code', env: 'cloud' };
  const agents = [{ name: 'backend-developer', models: ['m1'] }, { name: 'code-reviewer', models: [] }];
  const lines = prLines(['tool', 'model', 'effort', 'env', 'agents'], author, agents);
  assert.deepEqual(lines, ['Authored-with: Claude Code — claude-opus-5-5 (high effort, cloud)', 'Assisted-by: backend-developer (m1)', 'Assisted-by: code-reviewer']);
  assert.deepEqual(prLines(['model'], author, agents), ['Authored-with: claude-opus-5-5']);
  const body = 'x\n\nAuthored-with: Claude Code — claude-opus-5-5 (high effort, cloud)\nAssisted-by: code-reviewer (m2)\nAssisted-by: backend-developer\n';
  assert.deepEqual(prMissing(body, lines), []);
  assert.deepEqual(prMissing('x\nAssisted-by: code-reviewer\n', lines), [lines[0], lines[1]]);
});

test('the PR rule checks gh pr create, never gh pr edit, and names the session agents', (t) => {
  const { run } = setup(t, { pullRequest: ['tool', 'model', 'agents'] });
  const commits = () => [{ agent: 'frontend-developer', model: 'm9' }];
  const body = '## Summary\nx\n';
  const reason = run(`gh pr create --title x --body '${body}'`, { commits }) ?? '';
  assert.match(reason, /Authored-with: Claude Code — claude-opus-5-5\nAssisted-by: frontend-developer \(m9\)\nAssisted-by: backend-developer \(claude-sonnet-5-5\)\nAssisted-by: code-reviewer\n/);
  assert.doesNotMatch(reason, /explorer|designer/, 'excluded by default, and another session');
  const signed = `${body}\nAuthored-with: Claude Code — claude-opus-5-5\nAssisted-by: code-reviewer\nAssisted-by: backend-developer\nAssisted-by: frontend-developer\n`;
  assert.equal(run(`gh pr create --title x --body '${signed}'`, { commits }), null);
  assert.equal(run(`gh pr edit 3 --body '${body}'`, { commits }), null);
  assert.equal(run('gh pr create --web', { commits }), null);
  assert.equal(run(`gh pr create --dry-run --title x --body '${body}'`, { commits }), null, 'a preview');
  assert.match(run(`gh pr new --title x --body '${body}'`, { commits }) ?? '', /Blocked/, 'the new alias');
});

// Each refusal says what to write instead and where it goes, so an agent refused once passes on its next try
// (lesson 317bac04): the trailers and the --trailer form for a commit, the exact lines at the body's end for a pull
// request, the body forms the rule reads, and the written-out folder.
test('every attribution refusal names the allowed form and where it goes', (t) => {
  const { dir, run } = setup(t, { commit: ['agent', 'model'], pullRequest: ['tool', 'model'] });
  const fix = "--trailer 'Agent: main' --trailer 'Agent-Model: claude-opus-5-5'";
  assert.ok(run("git commit -m 'fix: x'").includes(`Add them to the message's last paragraph, or pass: ${fix}\n`), 'an absent trailer');
  assert.ok(run("git commit -m 'fix: x' --trailer 'Agent: other'")
    .includes(`Delete the found lines and put the expected ones in the message's last paragraph, or delete them and pass: ${fix}\n`), 'a different trailer');
  // A message the rule cannot read counts only --trailer values, so the refusal never says to add the lines to it.
  const signed = 'fix: x\n\nAgent: main\nAgent-Model: claude-opus-5-5';
  for (const [command, cause] of [
    [`git commit -F - <<'EOF'\n${signed}\nEOF`, '`-F -` reads it from standard input'],
    ['git commit -F "$MSG"', 'its -F file is named by a variable or a command substitution'],
    [`printf '${signed}' > m.txt && git commit -F m.txt`, 'the -F file `m.txt` does not exist yet, as when the same command writes it: write it first, in a command of its own'],
    ['cd "$X" && git commit -F m.txt', 'its -F file is relative to a folder the rule cannot know'],
    ['git commit -C HEAD', "it reuses another commit's message (-C, -c, --reuse-message, or --reedit-message)"],
    ['git commit', 'it has no -m or -F, so git takes the message from an editor'],
    ['git commit -m "$(printf a)" -m "$(printf b)"', 'more than one -m is a command substitution'],
    [`git commit -m "$(printf x <<'EOF'\n${signed}\nEOF\n)"`, 'its -m command substitution is not one heredoc that cat prints unchanged'],
  ]) {
    const reason = run(command) ?? '';
    assert.ok(reason.startsWith(`Blocked: the attribution rule cannot read this commit's message: ${cause}, so only --trailer values count, ` +
      'and the commit lacks `Agent: main`, `Agent-Model: claude-opus-5-5`. ' +
      `Pass: ${fix}, or write the message with -m, a heredoc (-m "$(cat <<'EOF' … EOF)"), or -F with a file that exists, and end its last paragraph with the trailers.\n`), `${command}\n${reason}`);
    assert.doesNotMatch(reason, /Add them to the message/u, command);
  }
  assert.ok(run("gh pr create -t x --body 'x'").includes('End the body with these lines, as written:\n\nAuthored-with: Claude Code — claude-opus-5-5\n'), 'an unsigned body');
  writeFileSync(path.join(dir, 'b.md'), 'x\n');
  for (const command of ['gh pr create -t x --body "$UNREAD"', 'gh pr create -t x --body-file gone.md', 'gh pr create -t x --body-file -', 'gh pr create -t x',
    `f=b.md; python3 - "$f" <<'EOF'\nimport sys\nEOF\ngh pr create -t x --body-file "$f"`]) {
    assert.ok(run(command).includes("Pass a literal --body, a heredoc (--body \"$(cat <<'EOF' … EOF)\"), or a --body-file that exists."), command);
  }
  assert.match(run(`cd "$W" && gh pr create -t x --body 'x'`), /Write the folder out, as `env -C <the folder, written out> gh …` or `cd <the folder, written out> && gh …`\./u);
});

test('config rejects an unknown attribution field and keeps the default', (t) => {
  const { dir } = setup(t, { commit: ['agent', 'host'] });
  const { config, errors } = loadConfig(findProject(dir));
  assert.deepEqual(config.attribution.commit, []);
  assert.match(errors.join('\n'), /attribution\.commit/);
  assert.ok(config.attribution.exclude.includes('explorer'));
});

test('a pull request from a folder whose project cannot be read is refused, though its body carries every line', (t) => {
  const { run } = setup(t, { pullRequest: ['tool'] });
  const signed = "## Summary\nx\n\nAuthored-with: Claude Code\n";
  assert.equal(run(`gh pr create -t x --body-file - <<'EOF'\n${signed}EOF`), null, 'its own folder: judged, and it passes');
  const reason = run(`cd "$W" && gh pr create -t x --body-file - <<'EOF'\n${signed}EOF`) ?? '';
  assert.match(reason, /^Blocked: gh runs in a folder this hook cannot read/u);
  assert.match(reason, /Write the folder out, as `env -C <the folder, written out> gh …`/u);
  assert.equal(run(`cd "$W" && gh pr create -R acme/x -t x --body-file - <<'EOF'\n${signed}EOF`), null, 'a -R says where it posts');
});
