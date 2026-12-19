import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { check, reason } from '../plugins/aidrian/lib/rules/interactive-alias.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-bash.mjs');

// What the rule says of `command` in a shell whose aliases are `table`, as { rm: 'rm -i' }.
const judge = (command, table) =>
  check(command, { env: {}, aliases: (names) => names.filter((name) => name in table).map((name) => ({ name, value: table[name] })) });
const deny = (tool, table, commands) => {
  for (const command of commands) assert.equal(judge(command, table), reason(tool), `expected deny: ${command}`);
};
const allow = (table, commands) => {
  for (const command of commands) assert.equal(judge(command, table), null, `expected allow: ${command}`);
};

test('denies a bare rm wherever the shell looks up the alias', () => {
  deny('rm', { rm: 'rm -i' }, [
    'rm x', 'rm -r dir', 'cd /t && rm x', 'true; rm x', 'ls | rm x', '(rm x)', '( rm x )', '{ rm x; }', 'FOO=1 rm x', '! rm x',
    'time rm x', 'nocorrect rm x', 'coproc rm x', 'coproc JOB { rm x; }', '((rm x); true)', 'time (rm x)', 'time -p ( rm x )', 'time { rm x; }', 'time ! rm x', '(( rm x ); true)', '(true; (rm x))', 'if true; then rm x; fi', 'for f in a b; do rm "$f"; done', 'y=$(rm x)', 'y="$(rm x)"', 'y=`rm x`',
    'f() { rm x; }; f', 'case $v in a) rm x;; esac', 'rm "$f"', 'rm $f', 'rm x 2>/dev/null', 'command rm a; rm b', 'true\nrm x',
  ]);
});

test('reads the flags in order: the last of asking and forcing wins, and none counts after -- or an operand', () => {
  deny('rm', { rm: 'rm -i' }, ['rm -fi x', 'rm -f -i x', 'rm --interactive x', 'rm --force --interactive=always x', 'rm -- -f', 'rm $FLAGS x', 'rm - x', 'rm x -f', 'rm -[if] x', 'rm -f -[i] x']);
  allow({ rm: 'rm -i' }, ['rm -f x', 'rm -rf x', 'rm -r -f x', 'rm -if x', 'rm -f *.log', 'rm -f -- -*', 'rm --force x', 'rm --interactive=never x', 'rm --interactive=no x', 'rm --interactive=none x', '(rm -rf x)']);
});

// zsh reads the whole call before it runs any of it, so the alias still applies to the `rm`. bash reads it line by line, so
// there the newline form does take effect; the rule refuses it in both, and `command rm` runs in both.
test('an unalias in the same call does not lift the refusal', () => {
  deny('rm', { rm: 'rm -i' }, ['unalias rm; rm x', 'unalias rm\nrm x']);
});

test('allows every spelling the alias does not reach', () => {
  allow({ rm: 'rm -i' }, [
    'command rm x', '/bin/rm x', '\\rm x', "'rm' x", '"rm" x', 'r\\m x', '(\\rm x)', 'env rm x', 'sudo rm x', 'exec rm x', 'noglob rm x', 'rtk rm x',
    'xargs rm', 'ls | xargs rm -r', 'find . -exec rm {} \\;', "sh -c 'rm x'", 'bash -c "rm x"', "bash <<'EOF'\nrm x\nEOF", 'bash <<EOF\nrm x\nEOF',
    'git rm x', 'npm rm x', 'rmdir x', 'echo rm x', '# rm x', 'mv a b', 'cp a b',
  ]);
});

test('a word that is no call runs: a case pattern, or an element of an array', () => {
  allow({ rm: 'rm -i', mv: 'mv -i' }, ['rm', 'case $v in rm|mv) echo x;; esac', 'case $v in\n  mv|rm) echo x;;\nesac', 'tools=(cp rm mv)']);
  deny('rm', { rm: 'rm -i', mv: 'mv -i' }, ['case $v in rm|mv) rm x;; esac']);
});

test('mv and cp each have their own flags, and cp -f still asks', () => {
  deny('mv', { mv: 'mv -i' }, ['mv a b', 'mv -v a b', 'mv -fi a b', 'mv -ni a b', 'mv -tfn a', 'mv -S -f a b', 'mv --suffix -f a b', 'mv a b -f', 'mv -[if] a b']);
  allow({ mv: 'mv -i' }, ['mv -f a b', 'mv -n a b', 'mv -vf a b', 'mv -ft dir a', 'mv -t dir -f a', 'mv -S .bak -f a b', 'mv -ftin a', 'mv --force a b', 'mv --no-clobber a b', 'command mv a b', 'rm x']);
  deny('cp', { cp: 'cp -i' }, ['cp a b', 'cp -f a b', 'cp -Rf a b', 'cp --force a b', 'cp -S -n a b']);
  allow({ cp: 'cp -i' }, ['cp -n a b', 'cp -Rn a b', 'cp --no-clobber a b', 'command cp a b']);
});

test('rm -I asks only for a recursive removal or more than three operands, and no forcing flag clears it', () => {
  for (const value of ['rm -I', 'rm --interactive=once']) {
    deny('rm', { rm: value }, ['rm -r d', 'rm -R d', 'rm -vr d', 'rm --recursive d', 'rm d -r', 'rm a b c d', 'rm -- a b c -d', 'rm a b c $more', 'rm $list', 'rm *.log', 'rm {a..z}', 'rm -- a b -r', 'rm -f -I -r d', 'rm -rf d', 'rm -r --force d', 'rm -f a b c d', 'rm -i x']);
    allow({ rm: value }, ['rm x', 'rm -v x', 'rm a b c', 'rm -- a b', 'rm -f x', 'command rm -r d']);
  }
  deny('rm', { rm: 'rm -rI' }, ['rm d']);
  deny('rm', { rm: 'rm -fI' }, ['rm -r d']);
  deny('rm', { rm: 'rm -If' }, ['rm -r d']);
  deny('rm', { rm: 'rm -iI' }, ['rm x']);
  deny('rm', { rm: 'rm -i' }, ['rm -I x']);
});

test('a call with no operand runs, as it acts on nothing', () => {
  allow({ rm: 'rm -i', mv: 'mv -i', cp: 'cp -i' }, ['cp --help', 'cp --version', 'rm --help', 'mv --help | head', 'rm -v', 'rm --']);
  deny('rm', { rm: 'rm -i' }, ['rm -- -x', 'rm "$@"', 'rm -v x']);
});

test('the variable of a loop is no call, and the loop\'s body is', () => {
  allow({ rm: 'rm -i', cp: 'cp -i' }, ['for cp in a b; do echo "$cp"; done', 'for rm in a b\ndo echo "$rm"; done', 'select cp in a b; do echo "$cp"; done', 'rm=0; ((rm += 1))', '((cp = 1))', 'time ((rm += 1))', '(( rm += 1 ))', 'coproc ((rm += 1))']);
  deny('rm', { rm: 'rm -i', cp: 'cp -i' }, ['for cp in a b; do rm "$cp"; done']);
});

test('text inside a double-quoted substitution is no call, and a substitution that runs is', () => {
  allow({ rm: 'rm -i' }, ['git commit -m "$(cat <<\'EOF\'\nfix: say "no" first\n\nthen `rm x` runs\nEOF\n)"', 'echo "$(echo "a; rm b")"']);
  deny('rm', { rm: 'rm -i' }, ['echo "$(rm x)"', 'echo "$(echo "$(rm x)")"', 'git commit -m "$(printf "it\'s")"; rm x', 'git commit -m "$(printf $\'it\\\'s\')"; rm x']);
});

test('an alias counts when it runs the tool with a flag that asks, in any spelling', () => {
  for (const value of ['rm -i', 'nocorrect rm -i', 'command rm -iv', '/bin/rm -i', 'grm -i', 'rm -vi', 'rm --interactive', 'rm -f -i', 'rm -i --', 'true; rm -i']) {
    deny('rm', { rm: value }, ['rm x']);
  }
  for (const value of ['trash', 'trash -i', 'rm -v', 'rm -if', 'rm -- -i', 'rm', 'echo rm -i']) allow({ rm: value }, ['rm x']);
  deny('mv', { mv: 'gmv -i' }, ['mv a b']);
  deny('cp', { rm: 'trash', cp: 'cp -i' }, ['rm x; cp a b']);
});

test('an alias that ends its flags with -- leaves the command none', () => {
  deny('rm', { rm: 'rm -i --' }, ['rm -f x', 'rm -rf x', 'rm -x']);
  deny('mv', { mv: 'mv -i --' }, ['mv -f a b']);
  deny('cp', { cp: 'cp -i --' }, ['cp -n a b']);
});

test('a shell with no such alias, an unknown answer, and a host that gives none let the command run', () => {
  assert.equal(check('rm x', { env: {}, aliases: () => [] }), null);
  assert.equal(check('rm x', { env: {}, aliases: () => null }), null);
  assert.equal(check('rm x', { env: {} }), null, 'no host detected');
  assert.equal(check('rm x', { env: { CODEX_THREAD_ID: 't' } }), null, 'a host with no such capability');
});

test('the aliases are read once, for the tools a command calls, and for no other command', () => {
  const asked = [];
  const env = { A: '1' };
  const input = { session_id: 's' };
  const aliases = (names, context) => {
    asked.push([names, context]);
    return [];
  };
  for (const command of ['git status', 'command rm x', "sh -c 'rm x'", 'git rm x', 'echo mv a b']) check(command, { env, input, aliases });
  assert.deepEqual(asked, []);
  check('rm a; mv b c; rm d', { env, input, aliases });
  assert.deepEqual(asked, [[['rm', 'mv'], { env, input }]]);
});

test('the deny names the command that skips the alias, and quotes neither the alias nor the command', () => {
  for (const [tool, action] of [['rm', 'removal'], ['mv', 'move'], ['cp', 'copy']]) {
    const text = judge(`${tool} secret-name other`, { [tool]: `${tool} -i --planted` });
    assert.ok(text.startsWith(`Blocked: \`${tool}\` is an alias that asks for confirmation in this session's shell, and an agent's command has no terminal to answer it. `), 'the first sentence groups the denies of a tool');
    assert.ok(text.includes(`The ${action} is skipped, often with no error, or the call hangs until the host stops it.`));
    assert.ok(text.includes(`Run \`command ${tool}\` with the same arguments`));
    assert.doesNotMatch(text, /secret-name|planted/u);
  }
});

test('the Bash hook reads the alias from the session shell\'s own snapshot', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-alias-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'config');
  mkdirSync(path.join(config, 'shell-snapshots'), { recursive: true });
  writeFileSync(path.join(config, 'shell-snapshots/snapshot-zsh-1-a.sh'), "# Snapshot file\nunalias -a 2>/dev/null || true\n# Aliases\nalias -- rm='rm -i'\n");
  const run = (command, folder) => hookCall(HOOK, {
    input: JSON.stringify({ session_id: 'alias', tool_name: 'Bash', tool_input: { command }, cwd: dir }),
    cwd: dir,
    env: { ...process.env, CLAUDECODE: '1', CLAUDE_CONFIG_DIR: folder },
  });
  const refused = await run('rm x', config);
  assert.equal(refused.status, 2);
  assert.ok(refused.stderr.includes(reason('rm')));
  assert.equal((await run('command rm x', config)).status, 0);
  assert.equal((await run('rm x', path.join(dir, 'none'))).status, 0, 'no snapshot folder: unknown');
});
