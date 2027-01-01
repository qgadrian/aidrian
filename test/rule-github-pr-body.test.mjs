import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import { checkRows } from '../plugins/aidrian/lib/check-runs.mjs';
import { check, fileIdentity, OVERRIDE } from '../plugins/aidrian/lib/rules/github/pr-body.mjs';
import { appearsAfterFirstStat } from './fixtures/fs-faults.mjs';

const GOOD = '## Summary\nShare links expire.\n\n## Tests run\n- `npm test`: pass\n';

// A project folder with `config`, and a body file per entry of `files`.
function project(t, config = { version: 1 }, files = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return (command, env = {}) => check(command, { cwd: dir, env });
}

const heredoc = (body) => `gh pr create --draft --title "[NOISSUE] feat: x" --body "$(cat <<'EOF'\n${body}EOF\n)"`;

test('PR body reads exact and tab-stripped input without trusting multiple stdin sources', async (t) => {
  const run = project(t);
  await t.test('space-prefixed delimiter is body text', () => {
    assert.equal(run("gh pr create -t x -F - <<'EOF'\n EOF\n## Summary\n## Tests run\nEOF"), null);
  });
  await t.test('tab-stripped headings and delimiter', () => {
    assert.equal(run("gh pr create -t x -F - <<-'EOF'\n\t## Summary\n\t## Tests run\n\tEOF"), null);
  });
  await t.test('multiple bodies remain conservatively unreadable', () => {
    assert.match(run("gh pr create -t x -F - <<'A' <<'B'\n## Summary\nA\n## Tests run\nB") ?? '', /cannot read/u);
  });
});

test('a body with every required section passes, in each way gh takes one', (t) => {
  const run = project(t, { version: 1 }, { 'body.md': GOOD });
  assert.equal(run(heredoc(GOOD)), null);
  assert.equal(run(heredoc(GOOD.replace('Share links expire.', 'It says "done" (finally).'))), null, 'quotes and parentheses in the heredoc');
  assert.equal(run(`gh pr create --title x --body '${GOOD}'`), null);
  assert.equal(run('gh pr create -t x -F body.md'), null);
  assert.equal(run(`gh -R acme/notes pr edit 3 --body='${GOOD}'`), null);
  assert.equal(run('gh pr create --title x --body-file=body.md'), null);
});

test('a short option reads as gh reads it: its value attached, or after a cluster of switches', (t) => {
  const run = project(t, { version: 1 }, { 'body.md': GOOD, 'short.md': '## Summary\nonly this\n' });
  for (const command of ['gh pr create -Fshort.md', 'gh pr create -F=short.md', 'gh pr create -dF short.md', `gh pr create -b'## Summary'`]) {
    assert.match(run(command), /^Blocked: the body has no `## Tests run` section/, command);
  }
  const attached = `gh pr create -t x -b"$(cat <<'EOF'\n## Summary\nEOF\n)"`;
  assert.match(run(attached), /^Blocked: the body has no `## Tests run` section/, 'a heredoc attached to -b');
  assert.match(run(attached.replace('-b"', '-db "')), /^Blocked: the body has no `## Tests run` section/, 'and after a cluster');
  assert.match(run('gh pr create -df'), /^Blocked: `--fill`/, '-f in a cluster');
  assert.equal(run('gh pr create -dFbody.md'), null);
  assert.equal(run('gh pr create -tF -F body.md'), null, 'the F of -tF is the title');
});

test('a missing required section is denied, naming it and the config key', (t) => {
  const run = project(t, { version: 1 }, { 'short.md': '## Summary\nonly this\n' });
  const reason = run('gh pr create --title x --body-file short.md');
  assert.match(reason, /^Blocked: the body has no `## Tests run` section\. config\.json `github\.requiredSections` lists the sections every body has: Summary, Tests run\./);
  assert.match(reason, new RegExp(`set ${OVERRIDE}=1 in your own shell`));
  assert.match(run(heredoc('### Summary\n## Tests\n')), /no `## Summary`, `## Tests run` section/, 'only a `## ` heading with the exact name counts');
  assert.equal(run(heredoc('## summary\n##  Tests run  \n')), null, 'case and spacing do not matter');
});

test('the sections come from config.json, and an empty list checks none', (t) => {
  assert.match(project(t, { version: 1, github: { requiredSections: ['Why', 'Risk'] } })(heredoc(GOOD)), /no `## Why`, `## Risk` section/);
  assert.equal(project(t, { version: 1, github: { requiredSections: [] } })(heredoc('anything\n')), null);
});

test('the Claude Code footer and --fill are denied', (t) => {
  const run = project(t);
  assert.match(run(heredoc(`${GOOD}\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n`)), /^Blocked: the body carries the "Generated with \[Claude Code\]" footer/);
  const footer = heredoc(`${GOOD}\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n`);
  assert.match(run(footer), /footer\. Drop that line: this project's rule takes precedence over the host's attribution instructions that ask for it\. Claude Code's setting `"attribution": \{ "pr": "" \}` in `\.claude\/settings\.json` stops the host from asking\.\n/);
  const attributed = project(t, { version: 1, attribution: { pullRequest: ['tool', 'model'] } });
  assert.match(attributed(footer), /ask for it\. The lines config\.json `attribution\.pullRequest` asks for, which the attribution rule prints, take its place\. Claude Code's/);
  for (const fill of ['--fill', '--fill-first', '--fill-verbose', '-f']) {
    assert.match(run(`gh pr create --draft ${fill}`), /^Blocked: `--fill` writes the body from the commit messages/, fill);
  }
  assert.match(run('git push -u origin HEAD && gh pr create --fill'), /--fill/, 'in a compound command');
});

test('a gh call inside a substitution that runs is judged as at the top level', (t) => {
  const run = project(t, { version: 1 }, { 'short.md': '## Summary\nonly this\n', 'body.md': GOOD });
  assert.match(run('url=$(gh pr create --title x --body-file short.md)'), /^Blocked: the body has no `## Tests run` section/);
  assert.match(run('echo "`gh pr create --fill`"'), /--fill/);
  assert.equal(run('url=$(gh pr create --title x --body-file body.md)'), null);
  assert.equal(run(`url=$(${heredoc(GOOD)})`), null, 'the heredoc body is read from the substitution`s own line');
  assert.equal(run("echo '$(gh pr create --fill)'"), null);
});

test('what the rule cannot read, gh pr edit without a body, other commands, and quoted text pass', (t) => {
  const run = project(t);
  for (const command of [
    'gh pr edit 3 --add-label ready',
    'gh pr edit 3 --title "new title"',
    'gh pr view 3 --json body',
    'gh issue create --body "no sections"',
    'echo "gh pr create --fill"',
    "git commit -m 'gh pr create --fill'",
  ]) {
    assert.equal(run(command), null, command);
  }
  assert.equal(run('gh pr create --fill', { [OVERRIDE]: '1' }), null, 'the override');
});

test('a non-web gh pr create with no body flag is denied when sections are configured', (t) => {
  const run = project(t);
  for (const command of ['gh pr create --title x', 'gh pr create -t x -d', 'gh pr create --title x --editor', 'gh pr create -T bug.md', 'url=$(gh pr create --title x)',
    'gh pr create --title x --web=false', 'gh pr create --title x --help=false', 'gh pr create --web --web=false', 'gh pr create -t x -- --web', 'gh pr create -tw',
    'gh pr create -t x -w=0', 'gh pr create -t x -w=F', 'gh pr create -t x -dw=false', 'gh pr create -t x -h=false',
    'gh pr create -t x --web="$WEB"', 'gh pr create -t x -w="$WEB"']) {
    assert.match(run(command), /^Blocked: `gh pr create` has no --body or --body-file.*2\. run `gh pr create --body-file /, command);
  }
  for (const command of ['gh pr create --web', 'gh pr create -w --title x', 'gh pr create -dw', 'gh pr create --help', 'gh pr create -h', 'gh pr create --web=true', 'gh pr create -w=true',
    'gh --help pr create', 'gh pr --help create', 'gh -h pr create', 'gh pr edit 3 --title y']) {
    assert.equal(run(command), null, command);
  }
  assert.match(project(t, { version: 1, github: { requiredSections: [], pullRequest: { sections: ['Summary'] } } })('gh pr create -t x'), /no --body or --body-file/, 'a closed section list');
  assert.equal(project(t, { version: 1, github: { requiredSections: [] } })('gh pr create --title x'), null, 'no sections configured');
  for (const command of ['gh pr create -t x --body bad --help="$HELP"', 'gh pr create -t x --body bad -h="$HELP"']) {
    assert.match(run(command), /^Blocked: the body has no/, `${command}: an unreadable --help is not help`);
  }
  assert.match(run('gh pr create -bh'), /no `## Summary`/, 'h in -bh is the body, read and checked');
});

test('a body the rule cannot read is denied when sections are configured', (t) => {
  const run = project(t);
  for (const command of [
    `gh pr create --title '[NOISSUE] fix: x' --body "$PR_BODY"`, 'gh pr create -t x --body "$(cat f)"', 'gh pr create -t x -b "$X"',
    'gh pr create -t x --body-file -', 'gh pr create -t x --body-file missing.md', 'gh pr create -t x -F "$F"', 'gh pr edit 3 --body "$B"',
  ]) {
    assert.match(run(command), /^Blocked: the body is one this rule cannot read: [^\n]*, so the sections config\.json `github\.requiredSections` asks for go unchecked\. (?:[^\n]* )?Do this instead: 1\. write the body to /, command);
    assert.doesNotMatch(run(command), /a variable, a command substitution, stdin without a heredoc/, 'the deny names its own cause, not the whole list');
  }
  assert.equal(project(t, { version: 1, github: { requiredSections: [] } })('gh pr create -t x --body "$B"'), null, 'no sections configured');
});

// The public text rule refuses with the same cause, from the same reader: a script that edits the body file before gh.
test('a body file another command on the line changes names that cause, and gh as its own command passes', (t) => {
  const run = project(t, { version: 1 }, { 'b.md': GOOD });
  for (const command of [
    `f=b.md; python3 - "$f" <<'EOF'\nimport sys\nEOF\ngh pr edit 3 --body-file "$f"`,
    `sed -i '' s/a/b/ b.md && gh pr create -t x --body-file b.md`,
  ]) {
    const reason = run(command) ?? '';
    assert.match(reason, /^Blocked: the body is one this rule cannot read: another command on this line changes the body file before gh reads it, such as a script or `sed -i`/, command);
    assert.match(reason, /Run that command first, then gh as its own command\./, command);
  }
  assert.equal(run('gh pr edit 3 --body-file b.md'), null);
});

test('a body file that appears after the rule first looks is refused from one read, without a throw', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, 'b.md'), GOOD);
  appearsAfterFirstStat(t, path.join(dir, 'b.md'));
  assert.match(check('gh pr create -t x --body-file b.md', { cwd: dir, env: {} }) ?? '', /^Blocked: the body is one this rule cannot read: the body file `b\.md` does not exist yet/);
});

test('the unreadable body deny names the literal body path pr-write writes, for the branch gh runs on', (t) => {
  const run = project(t);
  const reason = run('gh pr create -t x -F "$(aidrian state)/tmp/pr-body.md"', { XDG_STATE_HOME: '/state' });
  assert.match(reason, /^Blocked: the body is one this rule cannot read/);
  assert.match(reason, /Do this instead: 1\. write the body to `\/state\/aidrian\/projects\/aidrian-prbody-[a-z0-9-]+\/tmp\/pr-body-<branch>\.md` \(`<branch>` is the branch name/);
  assert.match(reason, /2\. run `gh pr create --body-file \/state\/aidrian\/projects\/aidrian-prbody-[a-z0-9-]+\/tmp\/pr-body-<branch>\.md`, the path written out/);
  assert.match(reason, /Never pass the path through `\$\(…\)` or a variable/);
  assert.doesNotMatch(reason, /Run that command first/, 'the advice for an edit on the line comes only with that cause');
  assert.match(run('gh pr create -t x -H fix/a --body "$(cat f)"', { XDG_STATE_HOME: '/state' }), /\/tmp\/pr-body-fix-a\.md`/);
  assert.match(run('gh pr edit 12 --body "$B"', { XDG_STATE_HOME: '/state' }), /2\. run `gh pr edit 12 --body-file /, 'an edit keeps the pull request it names');
});

test('a body file the same command writes first, from a heredoc or a copy, is read as that command writes it', (t) => {
  const run = project(t, { version: 1 }, { 'draft.md': GOOD });
  const write = (file, body, delimiter = "'EOF'") => `cat > ${file} <<${delimiter}\n${body}EOF\n`;
  const create = (file) => `gh pr create --draft --title x --body-file ${file}`;
  // The shape the samples hold: mkdir, the heredoc write, then gh, in one command.
  assert.equal(run(`mkdir -p out && ${write('out/b.md', GOOD)}${create('out/b.md')}`), null, 'the file does not exist yet, and its heredoc is read');
  assert.match(run(`${write('b.md', '## Summary\nx\n')}${create('b.md')}`), /^Blocked: the body has no `## Tests run` section/, 'and checked');
  assert.match(run(`${write('b.md', `${GOOD}\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n`)}${create('b.md')}`), /footer/);
  assert.equal(run(`cat <<'EOF' > b.md\n${GOOD}EOF\n${create('b.md')}`), null, 'the redirect after the heredoc');
  assert.equal(run(`tee b.md >/dev/null <<'EOF'\n${GOOD}EOF\n${create('b.md')}`), null, 'tee');
  assert.equal(run(`${write('b.md', GOOD.replaceAll('`', ''), 'EOF')}${create('b.md')}`), null, 'a bare delimiter over a body bash leaves alone');
  assert.equal(run(`cp draft.md b.md && ${create('b.md')}`), null, 'a copy of a file the rule reads');
  assert.equal(run(`${write('a.md', GOOD)}cp -f a.md b.md; ${create('b.md')}`), null, 'a copy of a file the line wrote');
  assert.equal(run(`${write('b.md', GOOD)}gh pr edit 3 --body-file b.md`), null, 'an edit too');
  for (const [command, why] of [
    [`${write('b.md', 'has `$(date)`\n', 'EOF')}${create('b.md')}`, 'a bare delimiter over a body bash expands'],
    [`${write('b.md', GOOD)}sed -i '' 's/x/y/' b.md; ${create('b.md')}`, 'another command edits the file after'],
    [`${write('b.md', GOOD)}cat >> b.md <<'EOF'\nmore\nEOF\n${create('b.md')}`, 'an append'],
    [`${write('b.md', GOOD)}${create('other.md')}`, 'gh reads another file'],
    [`${create('b.md')} && ${write('b.md', GOOD)}`, 'the write comes after gh'],
    [`cp missing.md b.md && ${create('b.md')}`, 'a copy of a file the rule cannot read'],
    // A -R names where it posts, so its folder alone is unknown (unreadDestination): the checkout has no remote to tell it apart.
    [`cd .. || true; ${write('b.md', GOOD)}${create('b.md')} -R acme/notes`, 'a folder the rule cannot know'],
    [`sed -i '' 's/^## Testing$/## Tests run/' draft.md; ${create('draft.md')}`, 'a file on disk another command edits first'],
    [`python3 fix.py draft.md && ${create('draft.md')}`, 'a script that names it'],
    [`gh pr view 3 --json body -q .body > draft.md && ${create('draft.md')}`, 'a redirect from a reader still writes'],
  ]) {
    assert.match(run(command), /^Blocked: the body is one this rule cannot read/, why);
  }
  assert.equal(run(`${write('b.md', GOOD)}grep -c Summary b.md && wc -l b.md; ${create('b.md')}`), null, 'a reader leaves the file as written');
  assert.equal(run(`cat draft.md; ${create('draft.md')}`), null, 'and leaves a file on disk as it is');
});

test('a heredoc that another input or a later command can replace is never trusted', (t) => {
  const run = project(t, { version: 1 }, { 'bad.md': 'no sections\n' });
  const create = (file) => `gh pr create --draft --title x --body-file ${file}`;
  const write = (file, after = '') => `cat > ${file} <<'EOF'${after}\n${GOOD}EOF\n`;
  for (const [command, why] of [
    [`gh pr create -t x -F - <<'EOF' < bad.md\n${GOOD}EOF`, 'a < file after the heredoc gives gh its input'],
    [`gh pr create -t x -F - < bad.md <<'EOF'\n${GOOD}EOF`, 'and before it'],
    [`gh pr create -t x -F - <<'EOF' <<< bad\n${GOOD}EOF`, 'a here-string beside it'],
    [`${write('b.md', ' < bad.md')}${create('b.md')}`, 'cat writes the file, not the heredoc'],
    [`${write('b.md')}gh pr view 3 --json body -q .body > b.md; ${create('b.md')}`, 'a gh call rewrites the file'],
    [`${write('b.md')}gh pr create -t y -F b.md > b.md; gh pr edit 3 -F b.md`, 'a checked gh call writes its output over it'],
    [`${write('b.md')}python3 - <<'PY'\nopen('b.md', 'w').write('x')\nPY\n${create('b.md')}`, 'a script fed on stdin'],
    [`${write('b.md')}npm run fmt; ${create('b.md')}`, 'any program that is not a known reader'],
    [`${write('b.md')}git checkout -- .; ${create('b.md')}`, 'a git subcommand that writes work files'],
    [`${write('b.md')}echo x > "$OUT"; ${create('b.md')}`, 'a redirect to a file the rule cannot name'],
  ]) {
    assert.match(run(command) ?? '', /^Blocked: the body is one this rule cannot read/, why);
  }
  assert.equal(run(`${write('b.md')}git -C . push -q origin HEAD 2>&1 | tail -2; ${create('b.md')}`), null, 'git push and a reader leave it');
  const out = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-out-')));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const file = path.join(out, 'b.md');
  const anywhere = project(t, { version: 1, github: { pullRequest: { sharedTempBodyFile: false } } });
  // A real deny's shape: after a cd that is not leading, the folder is unknown, and `2>&1` must not poison the write. A -R
  // names where gh posts, so the unknown folder alone does not refuse it (unreadDestination).
  assert.equal(anywhere(`${write(file)}cd ${out} && gh auth status 2>&1 | head -3 && git push -q 2>&1 | tail -3 && ${create(file)} -R acme/notes`), null,
    'a 2>&1 duplicates a descriptor and writes no file');
  // The shell opens a redirect where it is whenever the command runs: after `cd x &&`, in x; after `cd x;`, unknown.
  assert.equal(anywhere(`${write(file)}cd ${out} && gh auth status 2> err.txt; ${create(file)} -R acme/notes`), null, 'a redirect in the folder the && chain names');
  assert.match(anywhere(`${write(file)}cd ${out}; gh auth status 2> err.txt; ${create(file)} -R acme/notes`) ?? '', /^Blocked: the body is one this rule cannot read/, 'a relative redirect in an unknown folder still does');
});

test('a redirection that names a descriptor is read as bash runs it, failing closed on any but stdin or stdout', (t) => {
  const run = project(t, { version: 1 }, { 'bad.md': 'no sections\n' });
  const create = (file) => `gh pr create --draft --title x --body-file ${file}`;
  for (const [command, why] of [
    [`gh pr create -t x -F - 3<<'EOF'\n${GOOD}EOF`, 'gh reads stdin, the heredoc feeds fd 3'],
    [`gh pr create -t x -F - {fd}<<'EOF'\n${GOOD}EOF`, 'a named descriptor'],
    [`gh pr create -t x -F - <<'EOF' 3<<'END'\n${GOOD}EOF\nx\nEND`, 'two heredocs'],
    [`gh pr create -t x -F - 0<&3 <<'EOF'\n${GOOD}EOF`, 'stdin moved from another descriptor'],
    [`cat 2> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'cat writes stderr to the file, which stays empty'],
    [`cat 3> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'a higher descriptor'],
    [`cat > b.md 3<<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'cat reads no heredoc on stdin'],
    [`cat 1>> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'an append with fd 1'],
    [`cat &>> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'an append of both streams'],
    [`cat > b.md 1>&2 <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'stdout moved off the file after it'],
    [`cat > b.md >&2 <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'and by >&2'],
    [`cat > b.md 2> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'a second write to it'],
    [`tee b.md 4<<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'tee reads no heredoc on stdin'],
    [`tee b.md > b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'tee with its own output on the same file'],
    [`cat <<'EOF' |& tee b.md\n${GOOD}EOF\n${create('b.md')}`, 'tee fed through a pipe'],
  ]) {
    assert.match(run(command) ?? '', /^Blocked: the body is one this rule cannot read/, why);
  }
  for (const [command, why] of [
    [`gh pr create -t x -F - 0<<'EOF'\n${GOOD}EOF`, 'fd 0 is stdin'],
    [`cat 1> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'fd 1 is stdout'],
    [`cat >| b.md 0<<'EOF'\n${GOOD}EOF\n${create('b.md')}`, '>| past noclobber'],
    [`cat &> b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, '&> writes stdout and an empty stderr'],
    [`cat >& b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, '>& file is &>'],
    [`tee b.md 2>/dev/null 0<<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'tee with stderr elsewhere'],
    [`cat 2>&1 > b.md <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'stderr duplicated onto the old stdout, stdout to the file'],
    [`cat > b.md 2>&1 <<'EOF'\n${GOOD}EOF\n${create('b.md')}`, 'both streams to the file, stderr empty'],
  ]) {
    assert.equal(run(command), null, why);
  }
});

// bash truncates a redirect's target before gh reads it, whichever descriptor the redirect names.
test('a gh call that redirects any output onto its own body file has a body this rule cannot read', (t) => {
  const run = project(t, { version: 1 }, { 'good.md': GOOD });
  for (const redirect of ['> good.md', '>> good.md', '2>good.md', '{fd}>good.md']) {
    assert.match(run(`gh pr create -t x -F good.md ${redirect}`) ?? '', /^Blocked: the body is one this rule cannot read/, redirect);
  }
  assert.match(run('gh pr create -t x -F good.md {fd}>"$OUT"') ?? '', /^Blocked: the body is one this rule cannot read/, 'a target it cannot resolve');
  assert.equal(run('gh pr create -t x -F good.md > out.log 2>&1'), null, 'a redirect onto another file');
  assert.equal(run('gh pr create -t x -F good.md 2>/dev/null'), null);
});

// bash passes a quoted '2' or '{fd}' before a redirect as the body, then redirects standard output.
test('a quoted word right before a redirect is the body, and the rule checks it', (t) => {
  const run = project(t);
  for (const command of [
    "gh pr edit 57 --body '2'> /dev/null",
    'gh pr edit 57 --body "2"> /dev/null',
    'gh pr edit 57 --body \\2> /dev/null',
    "gh pr edit 57 --body '{fd}'> /dev/null",
    'gh pr edit 57 --body "{fd}"> /dev/null',
    'gh pr edit 57 --body \\{fd\\}> /dev/null',
  ]) {
    assert.match(run(command) ?? '', /^Blocked: the body has no `## Summary`/u, command);
  }
  assert.equal(run('gh pr edit 57 --title x 2>/dev/null'), null, 'an unquoted 2> keeps its descriptor: a title-only edit');
  assert.equal(run('gh pr edit 57 --title x 2>&1'), null);
});

test('a variable a nested shell or substitution assigns is dropped, and a nested command resolves none', (t) => {
  const run = project(t, { version: 1 }, { 'bad.md': 'no sections\n', 'good.md': GOOD });
  assert.equal(run('F=good.md; gh pr create -t x -F "$F"'), null);
  for (const [command, why] of [
    [`F=bad.md; sh -c 'F=good.md'; gh pr create -t x -F "$F"`, 'sh -c sets its own F'],
    ['F=bad.md; x=$(F=good.md; echo); gh pr create -t x -F "$F"', 'a substitution sets its own F'],
    [`F=good.md; bash -c 'export F=bad.md'; gh pr create -t x -F "$F"`, 'an export inside a nested shell'],
    [`F=good.md; sh -c 'gh pr create -t x -F "$F"'`, 'the nested shell does not see the outer F'],
  ]) {
    assert.match(run(command) ?? '', /^Blocked: the body is one this rule cannot read/, why);
  }
});

test('a variable the line sets to a literal path names the body file', (t) => {
  const run = project(t, { version: 1 }, { 'draft.md': GOOD });
  const create = (file) => `gh pr create --draft --title x --body-file ${file}`;
  const write = (file) => `cat > ${file} <<'EOF'\n${GOOD}EOF\n`;
  assert.equal(run(`F=out.md; ${write('$F')}${create('"$F"')}`), null, 'set, written, and read through $F');
  assert.equal(run(`mkdir -p out && S=out; ${write('$S/b.md')}${create('${S}/b.md')}`), null, 'a folder variable with a literal tail');
  assert.equal(run(`export F=draft.md && ${create('$F')}`), null, 'export, and a file on disk');
  assert.equal(run(`D=out; F=$D/b.md; mkdir -p $D; ${write('$F')}${create('$F')}`), null, 'one variable built from another');
  assert.match(run(`F=out.md; sed -i '' s/a/b/ $F; ${create('$F')}`), /cannot read/, 'an edit through the variable');
  assert.match(run(`F=$(aidrian state)/b.md; ${write('$F')}${create('$F')}`), /cannot read/, 'a value this rule cannot know');
  assert.match(run(`${write('out.md')}${create('$F')}`), /cannot read/, 'a variable the line never sets');
  assert.match(run(`F=out.md; ${write('$F')}${create('$F$G')}`), /cannot read/, 'a word with more than one variable');
});

test('--body-file - reads the heredoc fed to gh itself', (t) => {
  const run = project(t);
  assert.equal(run(`gh pr create --draft --title x --body-file - <<'EOF'\n${GOOD}EOF`), null);
  assert.equal(run(`gh pr edit 3 -F - <<'EOF'\n${GOOD}EOF`), null, '-F');
  assert.match(run(`gh pr create -t x --body-file - <<'EOF'\n## Summary\nEOF`), /^Blocked: the body has no `## Tests run` section/);
  assert.match(run(`gh pr create -t x --body-file - <<'EOF'\n${GOOD}\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\nEOF`), /footer/);
  assert.match(run('gh pr create -t x --body-file - <<EOF\n$BODY\nEOF'), /cannot read/, 'a body bash expands');
  assert.match(run('cat b.md | gh pr create -t x --body-file -'), /cannot read/, 'a pipe');
});

test('outside a project folder nothing is checked', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-none-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check('gh pr create --fill', { cwd: dir, env: {} }), null);
});

test('a cd earlier on the line moves where the body file and the project are read', (t) => {
  const run = project(t, { version: 1 }, { 'short.md': '## Summary\nx\n' });
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-wt-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, 'short.md'), GOOD);
  assert.match(run('gh pr create --title x --body-file short.md'), /^Blocked: the body has no `## Tests run` section/);
  assert.equal(run(`cd ${dir} && gh pr create --title x --body-file short.md`), null, "the worktree's file, not the session's");
  writeFileSync(path.join(dir, 'short.md'), '## Summary\nx\n');
  assert.match(run(`cd ${dir} && gh pr create --title x --body-file short.md`), /^Blocked: the body has no `## Tests run` section/);
  assert.match(run(`cd "${dir}" && gh pr create --title x --body-file short.md`), /^Blocked: the body has no `## Tests run` section/, 'a quoted cd');
  for (const line of [`(cd ${dir}); gh`, `cd ${dir} | cat; gh`, `cd ${dir} || gh`, `cd ${dir}; gh`, `cd /tmp && cd ${dir} && gh`]) {
    assert.match(run(`${line} pr create --title x --body-file short.md`), /cannot read/, `${line}: the folder gh runs in is unknown`);
  }
  for (const moved of ['cd "$WT"', 'cd', 'cd -', 'cd ~/x', 'popd']) {
    assert.match(run(`${moved} && gh pr create --title x --body-file short.md`), /cannot read/, `${moved}: an unknown folder`);
  }
});

test('a directory change after gh leaves the folder gh ran in known', (t) => {
  const run = project(t, { version: 1 }, { 'body.md': GOOD });
  assert.equal(run('gh pr create --title x --body-file body.md && cd ..'), null);
  assert.match(run('cd .. || true; gh pr create --title x --body-file body.md'), /cannot read/);
});

test('a substitution or an inline shell runs gh in the folder of its command', (t) => {
  const run = project(t, { version: 1 }, { 'body.md': GOOD });
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-sub-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, 'body.md'), '## Summary\nx\n');
  assert.equal(run('url=$(gh pr create --title x --body-file body.md)'), null);
  assert.match(run(`cd ${dir} && url=$(gh pr create --title x --body-file body.md)`), /^Blocked: the body has no `## Tests run` section/);
  assert.match(run(`cd ${dir} && bash -c 'gh pr create --title x --body-file body.md'`), /^Blocked: the body has no `## Tests run` section/);
});

test('two identical inline shells in different folders are each checked', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  for (const [name, text] of [['good', GOOD], ['bad', 'no sections\n']]) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, 'body.md'), text);
  }
  const run = (command) => check(command, { cwd: dir, env: {}, listOpenPrs: () => [] });
  const inline = (folder) => `env -C ${folder} sh -c 'gh pr create -t x -F body.md'`;
  assert.equal(run(inline('good')), null);
  assert.match(run(`${inline('good')} && ${inline('bad')}`) ?? '', /Blocked/);
});

test('an edit counts as another repository only for a pull request URL, with scheme and host', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  execFileSync('git', ['init', '-q'], { cwd: dir, env });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/notes.git'], { cwd: dir, env });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const run = (command) => check(command, { cwd: dir, env: {} });
  assert.equal(run("gh pr edit https://github.com/other/repo/pull/3 --body 'no sections'"), null);
  for (const target of ['https://github.com/other/repo/issues/3', 'other/repo/pull/3', 'github.com/other/repo/pull/3', 'team/pull/3']) {
    assert.match(run(`gh pr edit ${target} --body 'no sections'`) ?? '', /^Blocked: the body has no/, target);
  }
});

test('a device or a pipe as the body file is one the rule cannot read', (t) => {
  const run = project(t);
  assert.match(run('gh pr create --title x --body-file /dev/null'), /^Blocked: the body is one this rule cannot read/);
});

test('a heredoc of another command never stands in for an unread body', (t) => {
  const run = project(t);
  const reason = run(`python3 -c "$(cat <<'EOF'\nprint(1)\nEOF\n)" && gh pr edit 3 --body "$UNREAD"`);
  assert.match(reason, /^Blocked: the body is one this rule cannot read: it is a variable, a command substitution, or a heredoc bash expands/);
  assert.equal(run(`python3 -c "$(cat <<'EOF'\nprint(1)\nEOF\n)" && ${heredoc(GOOD)}`), null, 'its own heredoc is read');
});

test('a title pattern that runs out of time checks nothing', (t) => {
  const run = project(t, { version: 1, github: { pullRequest: { title: '^(a+)+$' } } });
  const start = performance.now();
  assert.equal(run(`gh pr edit 3 --title '${'a'.repeat(40)}!'`), null);
  assert.ok(performance.now() - start < 1500);
  assert.match(run("gh pr edit 3 --title 'b'"), /^Blocked: the title "b" does not match/);
});

test('a target URL names the repository before -R does', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  execFileSync('git', ['init', '-q'], { cwd: dir, env });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/notes.git'], { cwd: dir, env });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const run = (command) => check(command, { cwd: dir, env: {} });
  assert.equal(run("gh pr edit https://github.com/other/repo/pull/3 -R acme/notes --body 'no sections'"), null);
  assert.match(run("gh pr edit https://github.com/acme/notes/pull/3 -R other/repo --body 'no sections'") ?? '', /^Blocked: the body has no/);
});

// bash opens a redirect in its own folder before `env -C` moves the program, which reads its body file in the new one.
test("a redirect resolves in the shell's folder, and the body file in the folder env -C gives gh", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, 'good.md'), GOOD);
  writeFileSync(path.join(dir, 'sub/good.md'), GOOD);
  const run = (command) => check(command, { cwd: dir, env: {} });
  assert.equal(run('env -C sub gh pr create -t x -F good.md > good.md'), null, 'gh reads sub/good.md, and bash empties good.md beside the session');
  assert.match(run('env -C sub gh pr create -t x -F ../good.md > good.md') ?? '', /^Blocked: the body is one this rule cannot read/u,
    'gh reads the very good.md bash empties first');
  // A heredoc a wrapped cat writes lands in the shell's folder, where a later gh reads it.
  assert.equal(run(`env -C sub cat > b.md <<'EOF'\n${GOOD}EOF\ngh pr create -t x -F b.md`), null);
  // After a leading cd that a `;` ends, the shell may still be where it was, so the heredoc may never reach sub/b.md:
  // the write is one the rule cannot place, whatever folder env -C gives gh.
  assert.match(run(`cd sub && true; cat > b.md <<'EOF'\n${GOOD}EOF\nenv -C ${path.join(dir, 'sub')} gh pr create -t x -F b.md`) ?? '', /^Blocked: the body is one this rule cannot read/u);
  // A tee whose file env -C places, with a redirect the rule cannot place, may race its own write.
  assert.match(run(`cd sub && true; env -C ${path.join(dir, 'sub')} tee b.md > b.md <<'EOF'\n${GOOD}EOF\nenv -C ${path.join(dir, 'sub')} gh pr create -t x -F b.md`) ?? '', /^Blocked: the body is one this rule cannot read/u);
});

// Two names of one file, through a link or a second hard link, are one file to every write and read the rule tracks.
test('a write through a link or a hard link to a body file is a write to it', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  for (const name of ['b.md', 'c.md']) writeFileSync(path.join(dir, name), GOOD);
  symlinkSync('b.md', path.join(dir, 'link.md'));
  linkSync(path.join(dir, 'c.md'), path.join(dir, 'hard.md'));
  symlinkSync('new.md', path.join(dir, 'ahead.md'));
  const run = (command) => check(command, { cwd: dir, env: {} });
  const unread = /^Blocked: the body is one this rule cannot read/u;
  assert.match(run('gh pr create -t x -F b.md > link.md') ?? '', unread, 'bash empties b.md through the link before gh reads it');
  assert.match(run(`tee b.md > link.md <<'EOF'\n${GOOD}EOF\ngh pr create -t x -F b.md`) ?? '', unread, 'tee races its own output through the link');
  assert.match(run(`cat > c.md <<'EOF'\n${GOOD}EOF\necho x > hard.md\ngh pr create -t x -F c.md`) ?? '', unread, 'the echo rewrites c.md through its hard link');
  // A `..` after a link climbs from where the link leads, as the system opens the path: sub/up/../b.md is b.md here.
  mkdirSync(path.join(dir, 'sub'));
  mkdirSync(path.join(dir, 'deep', 'other'), { recursive: true });
  symlinkSync('../deep/other', path.join(dir, 'sub', 'up'));
  writeFileSync(path.join(dir, 'deep', 'b.md'), GOOD);
  assert.match(run('gh pr create -t x -F deep/b.md > sub/up/../b.md') ?? '', unread, 'the redirect lands on deep/b.md');
  assert.equal(run('gh pr create -t x -F b.md > sub/up/../other.md'), null, 'and only there');
  // Whether the disk folds case is not told, so two spellings of a name the line writes are neither one file nor two:
  // a write to one makes the other unknown, and gh reading one never gets the other's heredoc, on any disk.
  assert.match(run(`cat > New.md <<'EOF'\n${GOOD}EOF\ngh pr create -t x -F new.md`) ?? '', unread, 'the heredoc may be another file');
  assert.match(run(`cat > a.md <<'EOF'\n${GOOD}EOF\ncat > A.md <<'EOF'\nno sections\nEOF\ngh pr create -t x -F a.md`) ?? '', unread, 'the second write may be the first file');
  assert.equal(run(`cat > a.md <<'EOF'\n${GOOD}EOF\ngh pr create -t x -F a.md`), null, 'one spelling is read as written');
  assert.equal(run(`cat > a.md <<'EOF'\n${GOOD}EOF\nmkdir -p r && echo x > r/a.md\ngh pr create -t x -F a.md`), null, 'a name in another folder is another file');
  mkdirSync(path.join(dir, 'r'));
  assert.equal(run(`cat > r\uff0fa.md <<'EOF'\n${GOOD}EOF\necho x > r/a.md\ngh pr create -t x -F r\uff0fa.md`), null, 'a fullwidth slash in a name is no folder');
  // A folder the line makes is reached through `.` and `..` as the shell reaches it.
  assert.match(run(`mkdir -p new && cat > new/body.md <<'EOF'\n${GOOD}EOF\necho x > new/./body.md\ngh pr create -t x -F new/body.md`) ?? '', unread, 'new/./body.md is new/body.md');
  assert.match(run(`mkdir -p new/in && cat > new/body.md <<'EOF'\n${GOOD}EOF\necho x > new/in/../body.md\ngh pr create -t x -F new/body.md`) ?? '', unread, 'and so is new/in/../body.md');
  // A `..` out of a folder the line makes may reach a file that is there already: it is that file.
  assert.match(run(`cat > c.md <<'EOF'\n${GOOD}EOF\nmkdir -p made && echo x > made/../c.md\ngh pr create -t x -F c.md`) ?? '', unread, 'made/../c.md is the existing c.md');
  // A folder that exists is one folder however it is spelled, and two folders that exist are never one.
  mkdirSync(path.join(dir, 'caf\u00e9'));
  assert.equal(run(`cat > caf\u00e9/n.md <<'EOF'\n${GOOD}EOF\necho x > r/n.md\ngh pr create -t x -F caf\u00e9/n.md`), null, 'n.md in two existing folders');
  symlinkSync('r', path.join(dir, 'also-r'));
  assert.match(run(`cat > r/m.md <<'EOF'\n${GOOD}EOF\necho x > also-r/M.md\ngh pr create -t x -F r/m.md`) ?? '', unread, 'the same folder by a link, the name in another case');
  // So is a name with any character past ASCII against another in its folder, as a disk may fold Unicode spellings,
  // and drop ignorable characters, in ways the rule never tries to match: é composed and decomposed, ß against SS,
  // the capital ẞ against ss, a zero-width joiner.
  for (const [first, second] of [['caf\u00e9.md', 'cafe\u0301.md'], ['stra\u00dfe.md', 'STRASSE.md'], ['\u1e9e.md', 'ss.md'], ['a\u200d.md', 'a.md']]) {
    assert.match(run(`cat > ${first} <<'EOF'\n${GOOD}EOF\ncat > ${second} <<'EOF'\nno sections\nEOF\ngh pr create -t x -F ${first}`) ?? '', unread, `${first} and ${second}`);
  }
  // A heredoc written through a link whose target is not there yet is the body gh then reads by the target's name.
  assert.equal(run(`cat > ahead.md <<'EOF'\n${GOOD}EOF\ngh pr create -t x -F new.md`), null);
  assert.match(run(`cat > ahead.md <<'EOF'\n## Summary\nEOF\ngh pr create -t x -F new.md`) ?? '', /^Blocked: the body has no `## Tests run` section/u);
});

test('a folder identity keeps an inode past 2^53 exact, so two folders never share one', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['a', 'b']) mkdirSync(path.join(dir, name));
  const big = { [path.join(dir, 'a')]: 2n ** 60n, [path.join(dir, 'b')]: 2n ** 60n + 1n };
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (file, options) => {
    if (!(file in big)) return real(file, options);
    // A plain number rounds both to one value, as on a disk with inodes that large.
    return { isDirectory: () => true, dev: options?.bigint ? 1n : 1, ino: options?.bigint ? big[file] : Number(big[file]) };
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.notEqual(fileIdentity(path.join(dir, 'a', 'x.md')), fileIdentity(path.join(dir, 'b', 'x.md')));
});

test('a Tests run deny states the nearest recorded run, and a claim written from those facts clears it', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-prbody-runs-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('init', '-q', '-b', 'feat/x');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const first = git('rev-parse', 'HEAD');
  const firstTree = git('rev-parse', 'HEAD^{tree}');
  writeFileSync(path.join(dir, 'a.txt'), 'b\n');
  git('commit', '-q', '-am', 'second');
  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const judge = (line, runs) => {
    writeFileSync(path.join(dir, 'body.md'), `## Summary\n\n- x\n\n## Tests run\n\n${line}\n`);
    return check('gh pr create --draft --title "fix: x" --body-file body.md', { cwd: dir, env: {}, listOpenPrs: () => [], readRuns: () => runs });
  };
  const run = (fields) => ({ command: 'npm test', status: 'passed', pass: 12, fail: 0, tree, trackedTree: tree, untrackedCode: [], ...fields });
  const older = run({ tree: firstTree, trackedTree: firstTree });
  // A commit HEAD's history does not hold, so the log search cannot find it.
  const side = git('commit-tree', git('mktree'), '-m', 'side');
  const sideTree = git('rev-parse', `${side}^{tree}`);
  const atSide = run({ tree: sideTree, trackedTree: sideTree });
  // Another commit of HEAD's tree: the one the claim names is stated, not the one the log search finds.
  const twin = git('commit-tree', tree, '-m', 'twin');
  const noCite = 'Report that outcome, or get a passing run.';
  const cite = 'Cite one finished run: its command as written in the call that ran it, its counts, and its commit.';
  const citeUncounted = 'Cite it with no count: its command as written in the call that ran it, and its commit.';

  // [the line, the record, the command as the call wrote it, the counts and the commit the deny must state]
  const spaced = "node --test 'test with space.js'";
  const key = checkRows({ command: spaced, cwd: dir, output: 'ℹ pass 12\nℹ fail 0\n', exitZero: true, tree: () => ({ tree, trackedTree: tree, untrackedCode: [] }) })[0].command;
  for (const [line, runs, command, commit] of [
    ['- `npm test`: 11 pass', [run({})], 'npm test', head],
    ['- `npm test`: 12 pass', [older], 'npm test', first],
    [`- \`npm test\` at ${first.slice(0, 12)}: 11 pass`, [older], 'npm test', first],
    [`- \`npm test\` at ${head}: 12 pass`, [older], 'npm test', first],
    ['- `aidrian test changed`: 12 pass', [run({ command: 'aidrian test changed --base origin/main' })], 'aidrian test changed --base origin/main', head],
    ['- `node --test`: 12 pass', [run({ command: key })], spaced, head],
    [`- \`npm test\` at ${side.slice(0, 12)}: 11 pass`, [atSide], 'npm test', side],
    [`- \`npm test\` at ${twin}: 11 pass`, [run({})], 'npm test', twin],
  ]) {
    const reason = judge(line, runs);
    const facts = /What the record shows: For `[^`]+`, the nearest recorded run is of `([^`]+)`: passed, (\d+) pass, (\d+) fail; at commit ([0-9a-f]{40})\. (.+)$/mu.exec(reason);
    assert.ok(facts, `${line}\n${reason}`);
    assert.deepEqual([facts[1], facts[4], facts[5]], [runs[0].command, commit, cite], line);
    const written = `- \`${command}\` at ${facts[4]}: ${facts[2]} pass, ${facts[3]} fail`;
    assert.equal(judge(written, runs), null, `a claim written from the facts clears the rule: ${written}`);
  }

  // A run whose record holds no counts supports a pass that states none, and no stated count: the deny names both ways on.
  const uncounted = [run({ pass: null, fail: null, tree: firstTree, trackedTree: firstTree })];
  assert.ok(judge('- `npm test`: pass', uncounted).includes(`passed, no counts; at commit ${first}. ${citeUncounted}`));
  assert.equal(judge(`- \`npm test\` at ${first}: pass`, uncounted), null);
  const stated = judge(`- \`npm test\` at ${first}: 12 pass`, uncounted) ?? '';
  assert.match(stated, /^Blocked: the `## Tests run` section says `npm test` passed, but no run of it.*Run it again as the only test run of its call, with the runner's summary visible/su);
  assert.ok(stated.includes(`passed, no counts; at commit ${first}. ${citeUncounted}`), stated);

  // A passing run whose commit is not found: how to get one to cite.
  const unfound = judge('- `npm test`: 12 pass', [run({ tree: 'f'.repeat(40), trackedTree: 'e'.repeat(40) })]);
  assert.ok(unfound.includes("passed, 12 pass, 0 fail; its files' commit not found among HEAD's last 100, or git could not list them. "
    + 'Commit the files it ran on and cite that commit, or run it at the commit you cite.'), unfound);
  // A line that names a tree id, which is no commit, is still judged at that tree.
  assert.match(judge(`- \`npm test\` at ${firstTree}: 11 pass`, [older]) ?? '', /^Blocked/u);
  assert.equal(judge(`- \`npm test\` at ${firstTree}: 12 pass`, [older]), null);

  // Runs that support no pass claim: the facts, and no instruction to cite them.
  for (const [runs, said] of [
    [[], 'the record holds no finished run of it: a run in the background with no `aidrian test run --` before it, inside `sh -c` or `$( )`, or in another session leaves no row.'],
    [[run({ pass: 0 })], `passed, 0 pass, 0 fail; at commit ${head}; it recorded zero passes, which supports no pass.`],
    [[run({ status: 'failed', pass: 0 })], `failed, 0 pass, 0 fail; at commit ${head}; it recorded zero passes, which supports no pass.`],
    [[run({ status: 'failed', pass: 11, fail: 1 })], `failed, 11 pass, 1 fail; at commit ${head}.`],
    [[run({ status: 'unjudged', pass: 7, fail: 0 })], `unjudged, 7 pass, 0 fail; at commit ${head}; the command exited nonzero despite passing counts.`],
  ]) {
    const reason = judge('- `npm test`: 12 pass', runs);
    assert.match(reason, /^Blocked: the `## Tests run` section says `npm test` passed, but no run of it/u, 'the first sentence the dispatch log keys on stays');
    assert.ok(reason.includes(`${said} ${noCite}`), reason);
    assert.ok(!reason.includes(cite), reason);
  }

  // A call that came back before its run ended, as one the host moved to the background at its time limit, leaves a row
  // at HEAD's tree with no counts and no exit 0: the deny says that run may still be going, and names the wait for a run
  // that records its own end beside the usual steps. The same gh command passes once that run's own passing row lands.
  const noResult = "no counts or exit 0 establish a pass, and its call may have come back before its run ended, as one does when the host moves a run to the background at the call's time limit";
  const wait = 'If the host says that run is still going, wait until the host reports it finished, then write the claim from the result it recorded, or report that it recorded none. ' +
    'Otherwise: Report that outcome, or get a passing run.';
  // The usual steps stay, for a run the host did not say is going: the record cannot tell.
  const lead = 'To get a result, run the command in the foreground to its end';
  const outlasts = 'start `aidrian test run -- <command>`, with any `NAME=value` setting before `aidrian`, as `CI=1 aidrian test run -- npm test`, in the background';
  for (const command of ['npm test', 'aidrian test changed']) {
    const line = `- \`${command}\`: 12 pass`;
    const going = [run({ command, status: 'unjudged', pass: null, fail: null })];
    const reason = judge(line, going) ?? '';
    assert.match(reason, new RegExp(`^Blocked: the \`## Tests run\` section says \`${command}\` passed, but no run of it`, 'u'), 'the first sentence the dispatch log keys on stays');
    assert.ok(reason.includes(`unjudged, no counts; at commit ${head}; ${noResult}. ${wait}`), reason);
    assert.ok(!reason.includes(cite), reason);
    assert.ok(reason.includes(lead) && reason.includes(outlasts), `${command}: the usual steps stay: ${reason}`);
    assert.equal(judge(line, [...going, run({ command })]), null, `${command}: the same gh command passes once the run's passing row lands`);
  }
  // No older row of the claimed command, at any tree, and no pass of other words at HEAD's hides its newest row at HEAD.
  const pending = run({ status: 'unjudged', pass: null, fail: null });
  for (const other of [older, run({ command: 'npm test -- smoke' }), run({ pass: 11 }), run({ pass: null, fail: null })]) {
    const reason = judge('- `npm test`: 12 pass', [other, pending]) ?? '';
    // An older pass at HEAD's files is named after it, as the earlier run below.
    assert.ok(reason.includes(`the nearest recorded run is of \`npm test\`: unjudged, no counts; at commit ${head}; `) && reason.includes(`; ${noResult}. ${wait}`), reason);
  }
  // A newer row that supports no pass still names the pass of the same command at HEAD's files before it, whose counts a
  // claim may cite: after a failed rerun, and after a wrapped run whose hook row, with no exit status, came after its own.
  for (const [line, runs, said, fixed] of [
    ['- `npm test`: 13 pass', [run({}), run({ status: 'failed', pass: 11, fail: 1 })], `failed, 11 pass, 1 fail; at commit ${head}; an earlier run of it at the same files passed, 12 pass, 0 fail`, '- `npm test`: 12 pass'],
    ['- `npm test`: 12 pass', [run({ pass: null, fail: null }), pending], `unjudged, no counts; at commit ${head}; an earlier run of it at the same files passed, no counts`, '- `npm test`: pass'],
  ]) {
    const reason = judge(line, runs) ?? '';
    assert.ok(reason.includes(said), reason);
    assert.equal(judge(fixed, runs), null, `a claim of what the earlier pass recorded clears it: ${fixed}`);
  }
  // A run at another tree is told no wait: its end clears no claim at HEAD.
  const elsewhere = judge('- `npm test`: 12 pass', [run({ status: 'unjudged', pass: null, fail: null, tree: firstTree, trackedTree: firstTree })]) ?? '';
  assert.ok(elsewhere.includes(`unjudged, no counts; at commit ${first}; no counts or confirmed successful exit establish a pass. ${noCite}`), elsewhere);
  assert.ok(!elsewhere.includes('still going'), elsewhere);
});
